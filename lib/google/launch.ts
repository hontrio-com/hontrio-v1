import { createAdminClient } from '@/lib/supabase/admin'
import { storedMessage } from '@/lib/i18n/stored'
import { logError } from '@/lib/logger'
import {
  billableUnitMicros, GoogleAdsApiError, idFromResourceName, mutate, search,
  type GoogleAdsErrorDetail, type MutateOperationResponse,
} from '@/lib/google/ads'
import { getAccessTokenForUser, googleAuthMessage, GoogleAuthError } from '@/lib/google/oauth'
import { ensureRoom, hoursUntil, retryHours, QuotaWait } from '@/lib/google/quota'
import { fetchBrandItems } from '@/lib/google/reporting'
import {
  buildLaunchOperations, campaignStatusOp, endOfDay, euDeclarationOps, normalizeItemId, startOfDay, EXCLUDE_LABEL, FINAL_URL_SUFFIX, MAX_LISTING_ITEMS,
  type LaunchIds, type LaunchSpec, type ListingSpec,
} from '@/lib/google/operations'
import { logAction, notify } from '@/lib/ads/journal'
import { CAMPAIGN_COLUMNS, exactBrandListing, groupCoverage, groupItems, groupListing, listingSize, mainListing, merchantLabels, parseCampaign, type BrandRecipe } from '@/lib/ads/listing'
import { syncMerchant } from '@/lib/merchant/sync'
import type { PlanContext, PlanStore } from '@/lib/campaigns/context'
import type { Plan } from '@/lib/campaigns/plan'
import { accountBlockers, brandRule } from '@/lib/campaigns/groups'
import type { AuditResult } from '@/lib/google/audit'

// =============================================
// Lansarea unei campanii în contul Google Ads al omului. Întâi aceeași
// cerere cu `validateOnly: true` (Google întoarce erorile fără să creeze
// nimic), apoi cea adevărată, atomică. Vezi docs/campanii/SPECIFICATIE.md §3.
// =============================================

type Supabase = ReturnType<typeof createAdminClient>

export type Account = { customer_id: string; login_customer_id: string | null }

/** Eticheta Hontrio (definită lângă arborii de produse); rămâne și aici pentru cei care o importau de aici. */
export { EXCLUDE_LABEL }

const geoCache = new Map<string, string>()
const langCache = new Map<string, string | null>()

/** Țara și limba campaniei, ca resurse Google (căutate o dată, apoi ținute minte). */
export async function resolveTargeting(token: string, account: Account, country: string, language: string | null) {
  const cc = country.toUpperCase().replace(/[^A-Z]/g, '')
  let geo = geoCache.get(cc)
  if (!geo) {
    // i18n-ignore: interogare tehnică (GAQL / Merchant Reports)
    const rows = await search<{ geoTargetConstant?: { resourceName?: string } }>(token, account.customer_id, `
      SELECT geo_target_constant.resource_name, geo_target_constant.country_code, geo_target_constant.target_type
      FROM geo_target_constant
      WHERE geo_target_constant.country_code = '${cc}'
        AND geo_target_constant.target_type = 'Country'
        AND geo_target_constant.status = 'ENABLED'`, account.login_customer_id)
    geo = rows[0]?.geoTargetConstant?.resourceName
    if (!geo) throw new LaunchError('geo_unknown', storedMessage('sync.launch_geo_unknown', { country: cc }))
    geoCache.set(cc, geo)
  }

  let lang: string | null = null
  if (language) {
    const code = language.toLowerCase().replace(/[^a-z_-]/g, '')
    if (langCache.has(code)) lang = langCache.get(code)!
    else {
      // i18n-ignore: interogare tehnică (GAQL / Merchant Reports)
      const rows = await search<{ languageConstant?: { resourceName?: string } }>(token, account.customer_id, `
        SELECT language_constant.resource_name, language_constant.code
        FROM language_constant
        WHERE language_constant.code = '${code}'`, account.login_customer_id)
      lang = rows[0]?.languageConstant?.resourceName ?? null
      langCache.set(code, lang)
    }
  }
  return { geo, language: lang }
}

export class LaunchError extends Error {
  constructor(public reason: string, public stored: string, public details: GoogleAdsErrorDetail[] = []) {
    super(reason)
  }
}

function idsOf(responses: MutateOperationResponse[]): LaunchIds {
  const find = (key: string) => idFromResourceName(responses.find(r => r[key]?.resourceName)?.[key]?.resourceName)
  return {
    budget: find('campaignBudgetResult'),
    campaign: find('campaignResult'),
    group: find('assetGroupResult') ?? find('adGroupResult'),
  }
}

/** Crearea propriu-zisă așteaptă mai mult decât o cerere obișnuită: un răspuns întârziat ar lăsa lansarea fără rezultat. */
const CREATE_TIMEOUT_MS = 60_000

/**
 * Cât se așteaptă crearea: un minut, plus timp pentru arborii mari (o grupă cu mii de produse are câte o
 * unitate pentru fiecare), cel mult 200 de secunde, ca lansarea să încapă în cele 300 ale rutei.
 */
export function createTimeoutMs(operations: number): number {
  return Math.min(200_000, CREATE_TIMEOUT_MS + operations * 15)
}

/**
 * Până la atâtea operații, lansarea se verifică întâi (validateOnly). Peste ele, verificarea se sare: și ea
 * poate număra în limita zilnică de operații a lui Google, comună pentru toți clienții, iar cererea reală
 * este oricum atomică (un refuz nu creează nimic în cont).
 */
export const CHECK_FIRST_MAX_OPS = 1_000

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** Google a răspuns cu o eroare a lui, după care nu se știe dacă cererea a fost aplicată (server, timp depășit). */
function outcomeUnknown(err: GoogleAdsApiError): boolean {
  return err.httpStatus >= 500 || /DEADLINE_EXCEEDED|TRANSIENT_ERROR|^internalError\.|^databaseError\./.test(err.errorCode ?? '')
}

/**
 * Campania cu numele acesta, dacă există în cont (numele e unic: are data și ora lansării). Pentru când Google
 * nu a răspuns la creare, deși cererea poate să fi fost aplicată. Crearea e atomică, deci campania găsită are
 * tot ce i-am cerut. `null` = nu există; `undefined` = nici căutarea nu a reușit.
 */
async function findCreated(token: string, account: Account, spec: LaunchSpec): Promise<LaunchIds | null | undefined> {
  const name = spec.name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  let failed = false
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(4000)
    try {
      // i18n-ignore: interogare tehnică (GAQL / Merchant Reports)
      const rows = await search<{ campaign?: { id?: string; campaignBudget?: string } }>(token, account.customer_id, `
        SELECT campaign.id, campaign.campaign_budget
        FROM campaign
        WHERE campaign.name = '${name}' AND campaign.status != 'REMOVED'`, account.login_customer_id)
      failed = false
      const id = rows[0]?.campaign?.id ? String(rows[0].campaign.id) : null
      if (!id) continue
      // i18n-ignore: interogare tehnică (GAQL / Merchant Reports)
      const groupQuery = spec.kind === 'shopping' ? `SELECT ad_group.id FROM ad_group WHERE campaign.id = ${id}` : `SELECT asset_group.id FROM asset_group WHERE campaign.id = ${id}`
      const groups = await search<{ adGroup?: { id?: string }; assetGroup?: { id?: string } }>(token, account.customer_id, groupQuery, account.login_customer_id)
      const group = groups[0]?.adGroup?.id ?? groups[0]?.assetGroup?.id
      return { budget: idFromResourceName(rows[0].campaign?.campaignBudget), campaign: id, group: group ? String(group) : null }
    } catch {
      failed = true
    }
  }
  return failed ? undefined : null
}

/**
 * Verifică (până la CHECK_FIRST_MAX_OPS operații), apoi creează. O eroare Google devine LaunchError cu detaliile lui. Când Google nu răspunde la
 * creare (timp depășit, conexiune căzută, eroare de server), campania e căutată după nume: dacă a fost creată
 * totuși, lansarea merge mai departe cu ea; altfel omul află că trebuie să verifice în Google Ads.
 */
export async function createCampaign(token: string, account: Account, spec: LaunchSpec): Promise<LaunchIds> {
  const ops = buildLaunchOperations(spec)
  const refused = (err: GoogleAdsApiError) => err.errorCode === 'quotaError.RESOURCE_EXHAUSTED'
    ? new LaunchError('quota', storedMessage('sync.launch_quota_wait', { count: retryHours(err.message) }), err.details)
    : new LaunchError('google_error', storedMessage('sync.launch_google_error', { code: err.errorCode || String(err.httpStatus), detail: err.message.slice(0, 300) }), err.details)
  // O lansare mare (o grupă cu mii de produse) întreabă întâi dacă mai încape azi în limita zilnică a lui Google
  try {
    await ensureRoom(createAdminClient(), ops.length)
  } catch (err) {
    if (err instanceof QuotaWait) throw new LaunchError('quota', storedMessage('sync.launch_quota_wait', { count: hoursUntil(err.room.resetAt) }))
    throw err
  }
  if (ops.length <= CHECK_FIRST_MAX_OPS) {
    try {
      await mutate(token, account.customer_id, ops, { loginCustomerId: account.login_customer_id, validateOnly: true })
    } catch (err) {
      throw err instanceof GoogleAdsApiError ? refused(err) : err
    }
  }

  let unanswered: GoogleAdsApiError | null = null
  try {
    const ids = idsOf(await mutate(token, account.customer_id, ops, { loginCustomerId: account.login_customer_id, timeoutMs: createTimeoutMs(ops.length) }))
    if (ids.campaign) return ids
  } catch (err) {
    if (err instanceof GoogleAdsApiError) {
      if (!outcomeUnknown(err)) throw refused(err)
      unanswered = err
    }
  }
  const found = await findCreated(token, account, spec)
  if (found?.campaign) return found
  // Eroarea lui Google rămâne răspunsul când campania sigur nu există
  if (unanswered && found === null) throw refused(unanswered)
  throw new LaunchError('unknown_outcome', storedMessage('sync.launch_unknown_outcome', { name: spec.name }))
}

/** Data și ora (UTC) la minut: două lansări ale aceleiași campanii în aceeași zi nu primesc același nume. */
const stamp = () => new Date().toISOString().slice(0, 16).replace('T', ' ')

/** Numele din Google Ads: unic în cont (data și ora), ușor de recunoscut. */
export function campaignName(kind: 'shopping' | 'performance_max', storeName: string | null, segment?: string) {
  const what = kind === 'shopping' ? 'Shopping' : 'PMax'
  const seg = segment && segment !== 'all' ? ` · ${segment}` : ''
  return `Hontrio · ${what}${seg} · ${(storeName || 'store').slice(0, 60)} · ${stamp()}` // i18n-ignore: numele campaniei în contul Google Ads
}

export type LaunchOptions = {
  overlap: 'pause' | 'keep' | null
  declareEu: boolean
  /**
   * Tipul pe care l-a văzut omul în pagină când a apăsat lansarea. Dacă planul de acum spune altul (alegerea s-a
   * schimbat între timp, sau auditul proaspăt a mutat treapta), nu se creează nimic: tipul nu se mai schimbă după lansare.
   */
  expectedType?: Plan['structure']['type'] | null
}

export type LaunchResult =
  | { ok: true; ad_campaign_id: string; google_campaign_id: string; warnings: string[] }
  | { ok: false; reason: string; error: string; details?: GoogleAdsErrorDetail[] }

/**
 * Arborele de produse al campaniei principale: lista de ID-uri sau eticheta Hontrio. `taken` = produsele
 * grupelor lansate (ID-ul din Merchant Center), care au campaniile lor; eticheta nu le ține, deci atunci
 * merge doar lista.
 */
export function listingFromPlan(plan: Plan, labelIndex: number | null, taken: string[] = []): ListingSpec {
  if (!taken.length && plan.exclusions.mode === 'label' && labelIndex !== null) return { kind: 'exclude_label', index: labelIndex, value: EXCLUDE_LABEL }
  const ids = [...new Set([...plan.exclusions.item_ids.map(normalizeItemId), ...taken.map(normalizeItemId)])].sort()
  return ids.length ? { kind: 'exclude_items', item_ids: ids } : { kind: 'all' }
}

/** Produsele grupelor lansate, cum le-a împărțit planul (ID-ul din Merchant Center). */
function liveGroupItems(ctx: PlanContext): string[] {
  const live = new Set(ctx.groups.filter(g => g.status === 'live').map(g => g.id))
  return ctx.plan.offers.filter(o => o.item_id && live.has(ctx.assigned.get(o.offer_id) ?? '')).map(o => normalizeItemId(o.item_id!))
}

/** Brandurile grupelor pe branduri întregi care rulează (și ale grupei `launching`, care se lansează acum). */
function liveBrands(ctx: PlanContext, launching: string | null = null): string[] {
  const live = ctx.groups.filter(g => g.status === 'live' || g.id === launching)
  return [...new Set(live.flatMap(g => brandRule(g.rules) ?? []))].sort()
}

/**
 * Arborele campaniei principale la lansare: ca în listingFromPlan, iar cu grupe pe branduri întregi lansate,
 * brandurile lor ies întregi, dacă arborele iese mai mic (aceeași regulă ca pilotul, mainListing). `taken` =
 * produsele grupelor. `excluded` = tot ce iese din campanie (lista pe care pilotul o compară apoi).
 */
function mainLaunchListing(plan: Plan, labelIndex: number | null, taken: string[], brands: string[]): { listing: ListingSpec; excluded: string[]; recipe: BrandRecipe | null; key: string | null } {
  const excluded = [...new Set([...plan.exclusions.item_ids, ...taken].map(normalizeItemId))].sort()
  const base = listingFromPlan(plan, labelIndex, taken)
  if (base.kind === 'exclude_label' || !brands.length) return { listing: base, excluded, recipe: null, key: null }
  return { ...mainListing(plan, excluded, brands), excluded }
}

/** Arborele trimis: cel pe branduri se calculează cu brandurile din Google (o operație), ca la pilot. */
async function sentListing(token: string, acc: Account, merchantId: string, planned: { listing: ListingSpec; recipe: BrandRecipe | null }): Promise<ListingSpec> {
  return planned.recipe ? exactBrandListing(planned.recipe, await fetchBrandItems(token, acc, planned.recipe.brands, merchantId)) : planned.listing
}

type Fail = (reason: string, error: string, details?: GoogleAdsErrorDetail[]) => LaunchResult
const failWith: Fail = (reason, error, details) => ({ ok: false, reason, error, details })

/** Alegerile omului pe care le cere auditul înainte de orice lansare: declarația UE și campaniile care se suprapun. */
function choicesMissing(audit: AuditResult | null, opts: LaunchOptions): LaunchResult | null {
  if (!audit) return failWith('audit_missing', storedMessage('sync.launch_audit_missing'))
  if (audit.eu_undeclared.length && !opts.declareEu) return failWith('eu_confirm', storedMessage('sync.launch_eu_confirm'))
  if (audit.overlap.length && !opts.overlap) return failWith('overlap_choice', storedMessage('sync.launch_overlap_choice'))
  return null
}

type Session = { supabase: Supabase; userId: string; storeId: string; token: string; acc: Account }

/** Declarația UE pe campaniile omului: altfel Google blochează orice modificare în cont. */
async function declareEu(s: Session, campaigns: string[]) {
  if (!campaigns.length) return
  await mutate(s.token, s.acc.customer_id, euDeclarationOps(s.acc.customer_id, campaigns), { loginCustomerId: s.acc.login_customer_id })
  await logAction(s.supabase, { user_id: s.userId, store_id: s.storeId, kind: 'declare_eu', params: { campaigns }, status: 'applied', source: 'user' })
}

/** Campaniile omului care vând aceleași produse: pe pauză, dacă a ales asta. O eroare rămâne avertisment. */
async function pauseOverlap(s: Session, campaigns: string[], adCampaignId: string, warnings: string[]) {
  if (!campaigns.length) return
  try {
    await mutate(s.token, s.acc.customer_id, campaigns.map(id => campaignStatusOp(s.acc.customer_id, id, 'PAUSED')), { loginCustomerId: s.acc.login_customer_id })
    await logAction(s.supabase, { user_id: s.userId, store_id: s.storeId, ad_campaign_id: adCampaignId, kind: 'pause_existing', params: { campaigns }, status: 'applied', source: 'user' })
  } catch (err) {
    if (!(err instanceof GoogleAdsApiError)) throw err
    warnings.push(storedMessage('sync.launch_pause_existing_failed', { detail: err.message.slice(0, 200) }))
    await logAction(s.supabase, { user_id: s.userId, store_id: s.storeId, ad_campaign_id: adCampaignId, kind: 'pause_existing', params: { campaigns }, status: 'failed', source: 'user', error: err.message.slice(0, 500) })
  }
}

async function tokenFor(userId: string): Promise<string | LaunchResult> {
  try {
    return await getAccessTokenForUser(userId)
  } catch (err) {
    if (err instanceof GoogleAuthError) return failWith('google_auth', googleAuthMessage(err))
    throw err
  }
}

/** O eroare Google sau de autorizare, ca rezultat al lansării; celelalte se aruncă mai departe. */
function launchFailure(err: unknown): LaunchResult {
  if (err instanceof LaunchError) return failWith(err.reason, err.stored, err.details)
  if (err instanceof GoogleAdsApiError) {
    return failWith('google_error', storedMessage('sync.launch_google_error', { code: err.errorCode || String(err.httpStatus), detail: err.message.slice(0, 300) }), err.details)
  }
  if (err instanceof GoogleAuthError) return failWith('google_auth', googleAuthMessage(err))
  throw err
}

/** Lansarea nereușită, ca rezultat. Când nu se știe dacă Google a creat campania, rămâne și în jurnal, cu numele ei. */
async function failedLaunch(s: Session, err: unknown): Promise<LaunchResult> {
  const result = launchFailure(err)
  if (!result.ok && result.reason === 'unknown_outcome') {
    try {
      await logAction(s.supabase, { user_id: s.userId, store_id: s.storeId, kind: 'launch', status: 'failed', source: 'user', error: result.error })
    } catch {}
  }
  return result
}

/**
 * Campania creată în Google, dar nesalvată. Fără rând în platformă pilotul nu o vede și ar cheltui
 * nesupravegheată, așa că o oprim în Google (o singură scriere, doar pe campania creată adineauri) și o
 * scriem în jurnal cu ID-ul ei.
 */
async function lostCampaign(s: Session, campaign: string | null, error: string | undefined): Promise<LaunchResult> {
  let paused = false
  if (campaign) {
    try {
      await mutate(s.token, s.acc.customer_id, [campaignStatusOp(s.acc.customer_id, campaign, 'PAUSED')], { loginCustomerId: s.acc.login_customer_id })
      paused = true
    } catch {
      // Rămâne pornită: o spun mesajul către om și jurnalul
    }
  }
  logError('launch', 'Campania creată nu s-a salvat', { storeId: s.storeId, userId: s.userId, campaign, paused, error })
  try {
    await logAction(s.supabase, { user_id: s.userId, store_id: s.storeId, kind: 'launch', params: { google_campaign_id: campaign, paused }, status: 'failed', source: 'user', error: error ?? 'insert' })
  } catch {}
  return failWith('save_failed', storedMessage(paused ? 'sync.launch_save_failed_paused' : 'sync.launch_save_failed_running', { campaign: campaign ?? '' }))
}

/**
 * Scrie în platformă campania creată în Google. O scriere nereușită se mai încearcă o dată (prima poate să fi
 * reușit fără ca răspunsul să mai ajungă); dacă nici atunci nu merge, campania e oprită (lostCampaign).
 */
async function saveCampaign(s: Session, campaign: string | null, values: Record<string, unknown>): Promise<{ id: string } | LaunchResult> {
  let message: string | undefined
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (attempt && campaign) {
        const { data: existing } = await s.supabase.from('ad_campaigns').select('id').eq('store_id', s.storeId).eq('google_campaign_id', campaign).maybeSingle()
        if (existing) return { id: String(existing.id) }
      }
      const { data, error } = await s.supabase.from('ad_campaigns').insert(values).select('id').single()
      if (data && !error) return { id: String(data.id) }
      message = error?.message
    } catch (err) {
      message = err instanceof Error ? err.message : String(err)
    }
  }
  return lostCampaign(s, campaign, message)
}

/**
 * Pașii de după ce campania e creată și salvată (jurnalul, anunțul, campaniile omului puse pe pauză). Dacă unul
 * cade, lansarea rămâne reușită: campania rulează și e supravegheată. Urma rămâne în erori.
 */
async function afterSave(s: Session, adCampaignId: string, steps: () => Promise<void>) {
  try {
    await steps()
  } catch (err) {
    logError('launch', 'Un pas de după lansare nu s-a încheiat', { storeId: s.storeId, userId: s.userId, adCampaignId, error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * Lansarea cerută de om din pagina Campanii: tipul din plan (după treaptă sau ales de el), cu
 * alegerea lui pentru campaniile existente și confirmarea declarației UE.
 */
export async function launchFromPlan(supabase: Supabase, userId: string, store: PlanStore, ctx: PlanContext, opts: LaunchOptions): Promise<LaunchResult> {
  const { plan, account, audit } = ctx

  // Fără setările omului, tipul și bugetul ar fi cele implicite, nu cele alese
  if (!ctx.draftLoaded) return failWith('settings_unreadable', storedMessage('sync.launch_settings_unreadable'))
  if (opts.expectedType && opts.expectedType !== plan.structure.type) return failWith('type_changed', storedMessage('sync.launch_type_changed'))
  if (plan.blockers.length) return failWith('blocked', storedMessage('sync.launch_blocked'))
  if (!account) return failWith('audit_missing', storedMessage('sync.launch_audit_missing'))
  const missing = choicesMissing(audit?.result ?? null, opts)
  if (missing) return missing
  const a = audit!.result!
  const merchantId = plan.structure.merchant_id
  if (!merchantId) return failWith('no_merchant', storedMessage('sync.launch_no_merchant'))
  // Fără buget nu trimitem nimic (Google ar primi cea mai mică unitate facturabilă)
  const daily = plan.budget.daily
  if (!daily || daily <= 0) return failWith('no_budget', storedMessage('sync.launch_no_budget'))

  // Campaniile grupelor nu țin locul campaniei principale
  const { data: live } = await supabase.from('ad_campaigns').select('id').eq('store_id', store.id).in('status', ['active', 'paused']).is('product_group_id', null).limit(1)
  if (live?.length) return failWith('already_active', storedMessage('sync.launch_already_active'))

  // Arborele de produse: excluderile planului și produsele grupelor lansate (au campaniile lor)
  const planned = mainLaunchListing(plan, store.merchant_label_index, liveGroupItems(ctx), liveBrands(ctx))
  if (plan.structure.type === 'performance_max' && listingSize(planned.listing) > MAX_LISTING_ITEMS) {
    return failWith('too_many_exclusions', storedMessage('sync.launch_too_many_exclusions', { count: listingSize(planned.listing) }))
  }

  const token = await tokenFor(userId)
  if (typeof token !== 'string') return token
  const acc: Account = { customer_id: account.customer_id, login_customer_id: account.login_customer_id }
  const s: Session = { supabase, userId, storeId: store.id, token, acc }
  const warnings: string[] = []

  try {
    // 1. Declarația UE pe campaniile omului
    await declareEu(s, a.eu_undeclared)

    // 2. Eticheta Hontrio în Merchant Center, dacă arborele filtrează după ea (aceeași regulă ca pilotul)
    const listing = await sentListing(token, acc, merchantId, planned)
    if (listing.kind === 'exclude_label') {
      const { data: rows } = await supabase.from('ad_campaigns').select(CAMPAIGN_COLUMNS)
        .eq('store_id', store.id).in('status', ['active', 'paused']).not('google_campaign_id', 'is', null)
      const labels = merchantLabels(plan, (rows ?? []).map(r => parseCampaign(r as Record<string, unknown>)), store.merchant_label_index, listing)
      const r = await syncMerchant(store.id, { auditMerchantId: a.merchant_id, labels })
      if (!r.ok) return failWith('merchant_labels', storedMessage('sync.launch_labels_failed'))
    }

    // 3. Campania
    const currency = plan.campaign.currency
    const unit = await billableUnitMicros(token, acc.customer_id, currency, acc.login_customer_id)
    const country = plan.campaign.country || store.country
    if (!country) return failWith('geo_unknown', storedMessage('sync.launch_geo_unknown', { country: '?' }))
    const targeting = await resolveTargeting(token, acc, country, plan.campaign.language)
    const kind = plan.structure.type
    // Treapta campaniei e tipul ei: un Performance Max ales de om cu puține conversii nu mai are în ce „trece"
    const stage = kind === 'shopping' ? 'starter' : 'growth'
    const name = campaignName(kind, store.store_name)
    const common = {
      customerId: acc.customer_id,
      name,
      merchantId,
      feedLabel: plan.structure.feed_label,
      dailyBudget: daily,
      billableUnitMicros: unit,
      geoTargetConstant: targeting.geo,
      finalUrlSuffix: FINAL_URL_SUFFIX,
      listing,
      negatives: plan.structure.brand_negatives.map(text => ({ text, match: 'PHRASE' as const })),
      // Campania licitează doar pe cumpărarea de pe site, oricare ar fi tipul ei
      goals: a.goals.map(g => ({ category: g.category, origin: g.origin })),
    }
    const spec: LaunchSpec = kind === 'shopping'
      ? { ...common, kind, campaignPriority: opts.overlap === 'keep' ? 0 : 1 }
      : { ...common, kind, languageConstant: targeting.language, finalUrl: store.store_url }
    const ids = await createCampaign(token, acc, spec)

    const now = new Date().toISOString()
    const row = await saveCampaign(s, ids.campaign, {
      user_id: userId,
      store_id: store.id,
      type: kind,
      status: 'active',
      daily_budget: daily,
      currency,
      customer_id: acc.customer_id,
      google_campaign_id: ids.campaign,
      launched_at: now,
      stage,
      segment: 'all',
      name,
      merchant_center_id: merchantId,
      feed_label: plan.structure.feed_label,
      google_budget_id: ids.budget,
      ...(kind === 'shopping' ? { google_ad_group_id: ids.group } : { google_asset_group_id: ids.group }),
      target_roas: null,
      // Fără plafon pe click: campaniile licitează pe valoarea vânzărilor
      cpc_ceiling: null,
      excluded_item_ids: planned.excluded,
      listing_key: planned.key,
      loss_check_from: now,
      budget_changed_at: now,
    })
    if ('ok' in row) return row

    await afterSave(s, row.id, async () => {
      // 4. Campaniile omului care vând aceleași produse: pe pauză, dacă a ales asta
      if (opts.overlap === 'pause') await pauseOverlap(s, a.overlap, row.id, warnings)

      await logAction(supabase, {
        user_id: userId, store_id: store.id, ad_campaign_id: row.id, kind: 'launch', status: 'applied', source: 'user',
        params: {
          type: kind, stage, chosen: plan.settings.campaign_type, daily_budget: daily,
          bidding: 'maximize_conversion_value', excluded: plan.exclusions.item_ids.length, google_campaign_id: ids.campaign,
        },
      })
      await notify(supabase, userId, 'success', storedMessage('notifications.campaign_launched_title'),
        storedMessage(kind === 'shopping' ? 'notifications.campaign_launched_starter' : 'notifications.campaign_launched_growth', { name }))
    })

    return { ok: true, ad_campaign_id: row.id, google_campaign_id: ids.campaign!, warnings }
  } catch (err) {
    return failedLaunch(s, err)
  }
}

/**
 * Lansarea campaniei unei grupe: produsele ei (lista de ID-uri), treapta ei (Shopping standard sau
 * Performance Max), bugetul ei, perioada aleasă. Campania principală care rulează le lasă apoi
 * afară (apelantul îi reface arborele).
 */
export async function launchGroup(supabase: Supabase, userId: string, store: PlanStore, ctx: PlanContext, groupId: string, opts: LaunchOptions): Promise<LaunchResult> {
  const { plan, account, audit } = ctx
  const gp = ctx.groupPlans.find(p => p.group.id === groupId)
  if (!gp) return failWith('group_missing', storedMessage('sync.group_missing'))
  const group = gp.group
  if (group.status === 'live') return failWith('already_active', storedMessage('sync.launch_group_live'))
  // Starea grupei poate să fi rămas în urmă (scrierea ei a căzut după o lansare): campania ei care rulează spune adevărul
  const { data: running } = await supabase.from('ad_campaigns').select('id').eq('store_id', store.id).eq('product_group_id', group.id).in('status', ['active', 'paused']).limit(1)
  if (running?.length) {
    await supabase.from('ad_product_groups').update({ status: 'live', updated_at: new Date().toISOString() }).eq('id', group.id).eq('status', 'draft')
    return failWith('already_active', storedMessage('sync.launch_group_live'))
  }

  const noValue = !!audit?.result?.checks.some(c => c.id === 'purchase_no_value')
  if (accountBlockers(plan, noValue).length) return failWith('blocked', storedMessage('sync.launch_blocked'))
  if (gp.blockers.length) return failWith('group_blocked', storedMessage('sync.launch_group_blocked'))
  if (!account) return failWith('audit_missing', storedMessage('sync.launch_audit_missing'))
  const missing = choicesMissing(audit?.result ?? null, opts)
  if (missing) return missing
  const a = audit!.result!
  const merchantId = plan.structure.merchant_id
  if (!merchantId) return failWith('no_merchant', storedMessage('sync.launch_no_merchant'))
  const daily = gp.budget.daily
  if (!daily || daily <= 0) return failWith('no_budget', storedMessage('sync.launch_no_budget'))

  // Campania principală Performance Max trebuie să poată lăsa afară și produsele grupei (cel mult 1.000 de noduri)
  const { data: mains } = await supabase.from('ad_campaigns').select('type').eq('store_id', store.id).in('status', ['active', 'paused']).is('product_group_id', null).is('included_item_ids', null)
  const afterLaunch = mainLaunchListing(plan, store.merchant_label_index, [...liveGroupItems(ctx), ...groupItems(plan, ctx.assigned, group.id)], liveBrands(ctx, group.id)).listing
  if ((mains ?? []).some(m => m.type === 'performance_max') && listingSize(afterLaunch) > MAX_LISTING_ITEMS) {
    return failWith('too_many_exclusions', storedMessage('sync.launch_too_many_exclusions', { count: listingSize(afterLaunch) }))
  }

  const token = await tokenFor(userId)
  if (typeof token !== 'string') return token
  const acc: Account = { customer_id: account.customer_id, login_customer_id: account.login_customer_id }
  const s: Session = { supabase, userId, storeId: store.id, token, acc }
  const warnings: string[] = []

  try {
    await declareEu(s, a.eu_undeclared)

    const currency = plan.campaign.currency
    const unit = await billableUnitMicros(token, acc.customer_id, currency, acc.login_customer_id)
    const country = plan.campaign.country || store.country
    if (!country) return failWith('geo_unknown', storedMessage('sync.launch_geo_unknown', { country: '?' }))
    const targeting = await resolveTargeting(token, acc, country, plan.campaign.language)
    const kind = gp.type
    const name = campaignName(kind, store.store_name, group.name)
    // O grupă pe branduri întregi filtrează după brand: câteva noduri în loc de unul pe produs. Arborele ei acoperă
    // produsele pe care le pune și pilotul (și pe cele fără stoc acum), ca prima lui trecere să nu mai aibă ce schimba
    const brands = brandRule(group.rules)
    const byBrand = brands ? groupListing(plan, groupCoverage(plan, ctx.assigned, group.id), brands) : null
    const planned = byBrand?.recipe ? byBrand : groupListing(plan, gp.item_ids.map(normalizeItemId), null)
    const items = planned.recipe ? planned.recipe.items : gp.item_ids.map(normalizeItemId)
    const listing = await sentListing(token, acc, merchantId, planned)
    // Pornește azi sau la începutul perioadei; se oprește singură la sfârșitul ei
    const later = group.starts_on && group.starts_on > ctx.today ? group.starts_on : null
    const common = {
      customerId: acc.customer_id,
      name,
      merchantId,
      feedLabel: plan.structure.feed_label,
      dailyBudget: daily,
      billableUnitMicros: unit,
      geoTargetConstant: targeting.geo,
      finalUrlSuffix: FINAL_URL_SUFFIX,
      listing,
      negatives: plan.structure.brand_negatives.map(text => ({ text, match: 'PHRASE' as const })),
      startDateTime: later ? startOfDay(later) : null,
      endDateTime: group.ends_on ? endOfDay(group.ends_on) : null,
      // Campania licitează doar pe cumpărarea de pe site, oricare ar fi tipul ei
      goals: a.goals.map(g => ({ category: g.category, origin: g.origin })),
    }
    const spec: LaunchSpec = kind === 'shopping'
      ? { ...common, kind, campaignPriority: opts.overlap === 'keep' ? 0 : 1 }
      : { ...common, kind, languageConstant: targeting.language, finalUrl: store.store_url }
    const ids = await createCampaign(token, acc, spec)

    const now = new Date().toISOString()
    const start = later ? `${later}T00:00:00.000Z` : now
    const row = await saveCampaign(s, ids.campaign, {
      user_id: userId,
      store_id: store.id,
      product_group_id: group.id,
      type: kind,
      status: 'active',
      daily_budget: daily,
      currency,
      customer_id: acc.customer_id,
      google_campaign_id: ids.campaign,
      launched_at: start,
      stage: gp.stage,
      segment: 'group',
      name,
      merchant_center_id: merchantId,
      feed_label: plan.structure.feed_label,
      google_budget_id: ids.budget,
      ...(kind === 'shopping' ? { google_ad_group_id: ids.group } : { google_asset_group_id: ids.group }),
      target_roas: null,
      cpc_ceiling: null,
      included_item_ids: items,
      excluded_item_ids: [],
      listing_key: planned.key,
      loss_check_from: start,
      budget_changed_at: start,
    })
    if ('ok' in row) return row

    await afterSave(s, row.id, async () => {
      // Grupa e lansată. Dacă scrierea nu reușește nici a doua oară, planul o socotește oricum lansată cât îi
      // rulează campania (lib/campaigns/context.ts), iar lansarea următoare o pune la zi.
      const live = { status: 'live', launched_at: now, updated_at: now }
      let { error: groupError } = await supabase.from('ad_product_groups').update(live).eq('id', group.id)
      if (groupError) ({ error: groupError } = await supabase.from('ad_product_groups').update(live).eq('id', group.id))
      if (groupError) logError('launch', 'Grupa lansată nu a putut fi marcată', { storeId: store.id, userId, groupId: group.id, error: groupError.message })

      if (opts.overlap === 'pause') await pauseOverlap(s, a.overlap, row.id, warnings)

      await logAction(supabase, {
        user_id: userId, store_id: store.id, ad_campaign_id: row.id, kind: 'launch', status: 'applied', source: 'user',
        params: {
          type: kind, stage: gp.stage, daily_budget: daily,
          bidding: 'maximize_conversion_value', included: items.length, google_campaign_id: ids.campaign,
          group_id: group.id, group: group.name, starts_on: later, ends_on: group.ends_on,
        },
      })
      await notify(supabase, userId, 'success', storedMessage('notifications.campaign_launched_title'),
        storedMessage('notifications.campaign_launched_group', { name: group.name, count: items.length }))
    })

    return { ok: true, ad_campaign_id: row.id, google_campaign_id: ids.campaign!, warnings }
  } catch (err) {
    return failedLaunch(s, err)
  }
}

