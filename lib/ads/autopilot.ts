import { createAdminClient } from '@/lib/supabase/admin'
import { storedMessage } from '@/lib/i18n/stored'
import { logError, logWarn } from '@/lib/logger'
import { formatCustomerId, GoogleAdsApiError } from '@/lib/google/ads'
import { QuotaWait } from '@/lib/google/quota'
import { storeAdsAccount } from '@/lib/google/accounts'
import { getAccessTokenForUser, googleAuthMessage, GoogleAuthError } from '@/lib/google/oauth'
import { needsPurchaseGoals, normalizeItemId, MAX_LISTING_ITEMS } from '@/lib/google/operations'
import { fetchCampaignDays, fetchCampaignGoals, fetchCampaignStates, fetchProductDays, fetchSearchTerms, type CampaignDay, type CampaignState, type ProductDay } from '@/lib/google/reporting'
import type { Account } from '@/lib/google/launch'
import { AUDIT_FRESH_MS, purchaseConversions30 } from '@/lib/google/audit'
import { runAudit } from '@/lib/ads/audit-run'
import { logAction, notify, type ActionKind } from '@/lib/ads/journal'
import { applyAction, ApplyError, closeGroupIfDone, graduateListing, syncCampaignProducts } from '@/lib/ads/apply'
import { CAMPAIGN_COLUMNS, groupItems, listingSize, merchantLabels, parseCampaign, type CampaignRow } from '@/lib/ads/listing'
import { lossStops, optimize, sumWindows, windowOf, withStoreSales, EMPTY, type OptCampaign, type OptimizerInput, type OptProduct, type Proposal, type Window } from '@/lib/ads/optimizer'
import { hontrioOrders, salesByCampaign, storeSalesByOffer } from '@/lib/ads/store-sales'
import { localToUtcIso, ROMANIA_TZ } from '@/lib/commerce/time'
import { readAll } from '@/lib/ads/read-all'
import { addDays, dayStr, daysBetween, isTransientGoogleError, refreshFrom, todayWindow, DAY_MS, MISSED_PASS_MS, PROPOSAL_TTL_DAYS } from '@/lib/ads/schedule'
import { alertBudgetSpent, alertLossStop, alertPilotBlocked, alertProposals, alertProtectionFailed } from '@/lib/ads/alerts'
import { loadPlanContext, planReadErrors, STORE_PLAN_COLUMNS, type PlanContext, type PlanStore } from '@/lib/campaigns/context'
import { brandGroups } from '@/lib/campaigns/groups'
import { brandTerms } from '@/lib/campaigns/plan'
import { readLossLimits, writeLossLimits } from '@/lib/campaigns/plan-cache'
import { syncMerchant, type MerchantLabels } from '@/lib/merchant/sync'
import { pilotPausedFor } from '@/lib/admin/pilot-pause'

// =============================================
// Pilotul, o trecere pe magazin (cronul, o dată pe zi pe magazin):
//   1. protecția întâi: cifrele campaniilor din Google, starea lor și oprirea
//      de siguranță (§5), ca nimic de după să n-o poată întârzia;
//   2. restul datelor: auditul contului, cifrele pe produs, termenii de
//      căutare, Merchant Center;
//   3. bucla de optimizare (§6): ce propune se aplică singur în modul automat
//      (bugetul, niciodată), altfel așteaptă aprobarea omului; apoi arborii
//      de produse se pun la zi cu planul.
// O eroare care trece singură (Google ocupat, limită de cereri) se reia la
// ora următoare; una care rămâne se scrie pe magazin (pagina Campanii o
// arată), iar omul află, o dată, că pilotul nu-i poate proteja campaniile.
// =============================================

type Supabase = ReturnType<typeof createAdminClient>
/** Magazinul, cu ultima trecere a pilotului și eroarea ei. */
type PilotStore = PlanStore & { ads_synced_at: string | null; ads_sync_error: string | null; billing_suspended_at: string | null }

/** Felurile de propuneri de când Hontrio lucra cu marje (ținta, împărțirea): nu se mai aplică. */
const RETIRED_KINDS = ['set_target', 'segment']

const daysSince = (iso: string | null, now: number) => (iso ? Math.floor((now - Date.parse(iso)) / DAY_MS) : null)

export type AutopilotResult = { ok: boolean; note: string }

export async function loadCampaigns(supabase: Supabase, storeId: string): Promise<CampaignRow[]> {
  const { data } = await supabase.from('ad_campaigns').select(CAMPAIGN_COLUMNS)
    .eq('store_id', storeId).in('status', ['active', 'paused']).not('google_campaign_id', 'is', null)
  return (data ?? []).map(r => parseCampaign(r as Record<string, unknown>))
}

/**
 * Campania e în contul Google Ads dat. Una lansată în alt cont decât cel folosit acum de magazin nu primește
 * nicio cerere: ar merge în contul greșit, iar Google ar refuza-o (RESOURCE_NOT_FOUND), zi de zi.
 */
export const inAccount = (c: Pick<CampaignRow, 'customer_id'>, customerId: string) => !c.customer_id || c.customer_id === customerId

/** O propunere deschisă de același fel se reîmprospătează, nu se dublează. */
async function propose(supabase: Supabase, store: PlanStore, p: Proposal) {
  const reason = storedMessage(p.reason.key, p.reason.params)
  let q = supabase.from('ad_actions').select('id').eq('store_id', store.id).eq('kind', p.kind).eq('status', 'proposed')
  q = p.campaign_id ? q.eq('ad_campaign_id', p.campaign_id) : q.is('ad_campaign_id', null)
  const { data: open } = await q.maybeSingle()
  if (open) {
    await supabase.from('ad_actions').update({ params: p.params, reason, created_at: new Date().toISOString() }).eq('id', open.id)
    return false
  }
  await logAction(supabase, { user_id: store.user_id, store_id: store.id, ad_campaign_id: p.campaign_id, kind: p.kind, params: p.params, reason, status: 'proposed', source: 'autopilot' })
  return true
}

export type ApplyEnv = {
  supabase: Supabase; store: PlanStore; ctx: PlanContext; token: string; acc: Account; campaigns: CampaignRow[]
  /** Planul s-a citit cu erori (vânzări, grupe…): arborii de produse nu se refac pe el. */
  degraded?: boolean
}

/**
 * Pune arborii de produse ai campaniilor la zi cu planul (alegerile omului, stocul, pilotul)
 * și cu grupele omului: întâi campaniile grupelor (regulile lor pot prinde produse noi), apoi
 * celelalte, care le lasă produsele afară.
 */
export async function reconcileProducts(env: ApplyEnv): Promise<number> {
  // Pe un plan citit cu erori (de pildă fără grupe) arborii s-ar reface greșit: rămân cum sunt până la o citire bună
  if (env.degraded) return 0
  let changed = 0
  const running = env.campaigns.filter(x => (x.status === 'active' || x.status === 'paused') && inAccount(x, env.acc.customer_id))
  const ordered = [...running.filter(c => c.product_group_id), ...running.filter(c => !c.product_group_id)]
  // Grupele pe branduri întregi: campaniile lor, și cea principală, filtrează după brand (câteva noduri, nu mii)
  const brands = brandGroups(env.ctx.groups)
  for (const c of ordered) {
    const members = c.product_group_id ? groupItems(env.ctx.plan, env.ctx.assigned, c.product_group_id) : null
    try {
      const r = await syncCampaignProducts(env.supabase, env.token, env.acc, c, env.ctx.plan, env.campaigns, env.store.merchant_label_index, members, brands)
      if (!r) continue
      changed++
      // Campaniile de după văd lista nouă
      env.campaigns = env.campaigns.map(x => (x.id === c.id ? { ...x, included_item_ids: r.included ?? x.included_item_ids, excluded_item_ids: r.excluded } : x))
      await logAction(env.supabase, {
        user_id: env.store.user_id, store_id: env.store.id, ad_campaign_id: c.id, kind: 'sync_products', status: 'applied', source: 'autopilot',
        params: r.included ? { included: r.included.length } : { excluded: r.excluded.length },
        reason: r.included
          ? storedMessage('campaigns.reason_sync_group', { count: r.included.length })
          : storedMessage('campaigns.reason_sync_products', { count: r.excluded.length }),
      })
    } catch (err) {
      // Nu mai încape azi în limita zilnică a lui Google: arborele rămâne cum este, iar trecerea următoare îl pune la zi
      if (err instanceof QuotaWait) {
        logWarn('autopilot', 'Arborele de produse rămâne pe trecerea următoare (limita zilnică Google Ads)', { storeId: env.store.id, campaignId: c.id, operations: err.needed, left: err.room.left })
        continue
      }
      if (!(err instanceof ApplyError)) throw err
      await logAction(env.supabase, { user_id: env.store.user_id, store_id: env.store.id, ad_campaign_id: c.id, kind: 'sync_products', status: 'failed', source: 'autopilot', error: err.stored })
    }
  }
  return changed
}

/** Aplică o acțiune și o trece în jurnal (aplicată sau eșuată). */
export async function applyAndLog(env: ApplyEnv, kind: ActionKind, campaignId: string | null, params: Record<string, unknown>, opts: { source: 'autopilot' | 'user'; reason?: string | null; actionId?: string }): Promise<{ ok: boolean; error?: string }> {
  try {
    const result = await applyAction({
      supabase: env.supabase, token: env.token, acc: env.acc, store: env.store, plan: env.ctx.plan, audit: env.ctx.audit?.result ?? null,
      campaigns: env.campaigns, groups: env.ctx.groups, assigned: env.ctx.assigned,
    }, kind, campaignId, params)
    const now = new Date().toISOString()
    if (opts.actionId) await env.supabase.from('ad_actions').update({ status: 'applied', params: result, decided_at: now, applied_at: now }).eq('id', opts.actionId)
    else await logAction(env.supabase, { user_id: env.store.user_id, store_id: env.store.id, ad_campaign_id: campaignId, kind, params: result, reason: opts.reason ?? null, status: 'applied', source: opts.source })
    return { ok: true }
  } catch (err) {
    const error = err instanceof ApplyError ? err.stored
      : err instanceof GoogleAdsApiError ? storedMessage('sync.apply_google_error', { code: err.errorCode || String(err.httpStatus), detail: err.message.slice(0, 300) })
      : err instanceof GoogleAuthError ? googleAuthMessage(err)
      : null
    if (error === null) throw err
    const now = new Date().toISOString()
    if (opts.actionId) await env.supabase.from('ad_actions').update({ status: 'failed', error, decided_at: now }).eq('id', opts.actionId)
    else await logAction(env.supabase, { user_id: env.store.user_id, store_id: env.store.id, ad_campaign_id: campaignId, kind, params, reason: opts.reason ?? null, status: 'failed', source: opts.source, error })
    return { ok: false, error }
  }
}

/** Contextul complet pentru a schimba ceva în contul unui magazin (aprobare, pauză, cron). */
export async function loadApplyEnv(supabase: Supabase, storeId: string): Promise<ApplyEnv | { error: string }> {
  const { data: store } = await supabase.from('stores').select(STORE_PLAN_COLUMNS).eq('id', storeId).maybeSingle<PlanStore>()
  if (!store) return { error: storedMessage('sync.store_read_failed') }
  const { context, errors } = await loadPlanContext(supabase, store.user_id, store)
  if (!context || !context.account) return { error: storedMessage('sync.apply_no_account') }
  // Oprirea sau repornirea unei campanii merge și pe un plan citit cu erori; arborii de produse, nu
  const failedReads = planReadErrors(errors)
  if (failedReads.length) logError('autopilot', 'Planul s-a citit cu erori; arborii de produse nu se refac pe el', { storeId, errors: failedReads.slice(0, 5) })
  let token: string
  try {
    token = await getAccessTokenForUser(store.user_id)
  } catch (err) {
    if (err instanceof GoogleAuthError) return { error: googleAuthMessage(err) }
    throw err
  }
  const acc: Account = { customer_id: context.account.customer_id, login_customer_id: context.account.login_customer_id }
  return { supabase, store, ctx: context, token, acc, campaigns: await loadCampaigns(supabase, storeId), degraded: failedReads.length > 0 }
}

// ─── Un singur lucrător pe magazin ──────────────────────────────────────────

/** Cât ține rezervarea unui magazin dacă trecerea moare fără s-o elibereze (o funcție rulează cel mult 300 de secunde). */
const PASS_LEASE_MS = 6 * 60_000
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Rezervă magazinul pentru o trecere a pilotului sau pentru refacerea arborilor de produse (migrations/054).
 * Condiția e atomică: din două porniri în același minut (cronul și butonul din Admin, o aprobare în timpul
 * trecerii) exact una primește magazinul. Întoarce marca rezervării; `null` = lucrează altcineva (sau magazinul
 * nu există); `undefined` = rezervarea n-a putut fi scrisă, iar atunci se lucrează fără ea, ca înainte.
 */
async function claimStore(supabase: Supabase, storeId: string): Promise<string | null | undefined> {
  const at = new Date()
  const stale = new Date(at.getTime() - PASS_LEASE_MS).toISOString()
  const { data, error } = await supabase.from('stores').update({ ads_pass_started_at: at.toISOString() })
    .eq('id', storeId).or(`ads_pass_started_at.is.null,ads_pass_started_at.lt."${stale}"`).select('id')
  if (error) {
    logError('autopilot', 'Magazinul nu s-a putut rezerva pentru pilot', { storeId, error: error.message })
    return undefined
  }
  return data?.length ? at.toISOString() : null
}

/** Eliberează doar rezervarea proprie: una expirată și luată între timp de altcineva rămâne a lui. */
async function releaseStore(supabase: Supabase, storeId: string, lease: string | undefined) {
  if (!lease) return
  const { error } = await supabase.from('stores').update({ ads_pass_started_at: null }).eq('id', storeId).eq('ads_pass_started_at', lease)
  if (error) logError('autopilot', 'Rezervarea magazinului nu s-a putut elibera', { storeId, error: error.message })
}

/**
 * Arborii de produse puși la zi după o schimbare făcută de om (repornire, aprobare, regulile unei grupe).
 * Schimbarea e deja făcută: o eroare aici n-o anulează și nu ajunge la om ca eșec; rămâne în erori, iar
 * următoarea trecere a pilotului reface arborii. Cât lucrează pilotul pe magazin se așteaptă puțin: două
 * refaceri deodată s-ar călca (fiecare șterge și recreează aceleași noduri).
 */
export async function reconcileAfterChange(env: ApplyEnv, route: string): Promise<'done' | 'busy' | 'failed'> {
  const storeId = env.store.id
  let lease = await claimStore(env.supabase, storeId)
  for (let i = 0; lease === null && i < 10; i++) {
    await sleep(2000)
    lease = await claimStore(env.supabase, storeId)
  }
  if (lease === null) {
    logError(route, 'Arborii de produse au rămas pentru următoarea trecere: pilotul lucra pe magazin', { storeId, userId: env.store.user_id })
    return 'busy'
  }
  try {
    await reconcileProducts(env)
    return 'done'
  } catch (err) {
    logError(route, 'Arborii de produse n-au putut fi puși la zi', { storeId, userId: env.store.user_id, error: err instanceof Error ? err.message : String(err) })
    return 'failed'
  } finally {
    await releaseStore(env.supabase, storeId, lease)
  }
}

/**
 * Etichetele Hontrio de ținut în Merchant Center, după campaniile care rulează (lib/ads/listing.ts): aceeași
 * regulă pentru pilot și pentru butonul din Setări. Fără plan (citirea a eșuat), etichetele rămân cum sunt.
 */
export async function labelsForStore(supabase: Supabase, store: PlanStore, context?: PlanContext | null, campaigns?: CampaignRow[] | null): Promise<MerchantLabels> {
  const ctx = context ?? (await loadPlanContext(supabase, store.user_id, store)).context
  if (!ctx) return 'keep'
  return merchantLabels(ctx.plan, campaigns ?? await loadCampaigns(supabase, store.id), store.merchant_label_index)
}

// ─── Trecerea zilnică ───────────────────────────────────────────────────────

/**
 * `deadline`: până când are voie să lucreze (cronul are 300 de secunde pentru toate magazinele).
 * `first`: magazinul e primul din rularea cronului; dacă nici așa nu încape, trecerea lui se socotește
 * făcută (oprirea de siguranță a rulat), ca să nu se reia la nesfârșit în fiecare oră.
 */
export async function runAutopilot(storeId: string, opts: { deadline?: number; first?: boolean } = {}): Promise<AutopilotResult> {
  const supabase = createAdminClient()
  // O singură trecere pe magazin: cronul și butonul din Admin pot porni în același minut
  const lease = await claimStore(supabase, storeId)
  if (lease === null) {
    const { data } = await supabase.from('stores').select('id').eq('id', storeId).maybeSingle()
    return data ? { ok: true, note: 'locked' } : { ok: false, note: 'no_store' }
  }
  try {
    return await runPass(supabase, storeId, opts)
  } finally {
    await releaseStore(supabase, storeId, lease)
  }
}

/** Cât timp rămân campanii pornite pe care Hontrio nu le poate citi, omul primește din nou avertismentul doar după atât. */
const UNMANAGED_ALERT_GAP_MS = 7 * DAY_MS

async function runPass(supabase: Supabase, storeId: string, opts: { deadline?: number; first?: boolean }): Promise<AutopilotResult> {
  const nowMs = Date.now()
  const now = new Date(nowMs)
  const { data: store } = await supabase.from('stores').select(`${STORE_PLAN_COLUMNS}, ads_synced_at, ads_sync_error, billing_suspended_at`).eq('id', storeId).maybeSingle<PilotStore>()
  if (!store) return { ok: false, note: 'no_store' }
  const storeName = store.store_name || store.store_url
  // Factură neplătită (Termeni, art. 13): pilotul nu rulează deloc până la plată; campaniile rămân în Google Ads
  if (store.billing_suspended_at) {
    await supabase.from('stores').update({ ads_synced_at: now.toISOString(), ads_sync_error: storedMessage('billing.pilot_suspended') }).eq('id', storeId)
    return { ok: false, note: 'billing_suspended' }
  }

  // Campanii pornite într-un cont Google Ads pe care magazinul nu-l mai folosește: Hontrio nu le poate citi sau
  // opri. Rămâne scris pe magazin la sfârșitul oricărei treceri, chiar dacă restul ei a mers bine
  let unmanaged: string | null = null
  /** Trecerea zilei s-a făcut (și cu o eroare care nu trece singură): următoarea, peste ~20 de ore. */
  const finish = async (note: string, error: string | null = null) => {
    const shown = error ?? unmanaged
    await supabase.from('stores').update({ ads_synced_at: now.toISOString(), ads_sync_error: shown }).eq('id', storeId)
    return { ok: shown === null, note: error === null && unmanaged ? `${note} other_account` : note }
  }
  /** Trecerea se reia la ora următoare (cronul ia întâi magazinele netrecute de cel mai mult timp). */
  const retry = async (note: string, error: string | null) => {
    if (error !== null) await supabase.from('stores').update({ ads_sync_error: error }).eq('id', storeId)
    return { ok: false, note }
  }
  /**
   * Pilotul n-a putut citi contul: eroarea rămâne pe magazin (pagina Campanii o arată), iar omul află, o dată
   * pe întâmplare, că oprirea de siguranță n-a rulat. O oră pierdută nu contează (oprirea rulează o dată pe zi);
   * o zi întreagă, da.
   */
  const blocked = async (note: string, error: string, transient: boolean) => {
    const lastPass = store.ads_synced_at
    if (!transient || !lastPass || nowMs - Date.parse(lastPass) >= MISSED_PASS_MS) {
      const { data: live } = await supabase.from('ad_campaigns').select('id').eq('store_id', storeId).eq('status', 'active').not('google_campaign_id', 'is', null).limit(1)
      if (live?.length) await alertPilotBlocked(supabase, store.user_id, storeName, lastPass ?? new Date(nowMs - 7 * DAY_MS).toISOString())
    }
    return transient ? retry(note, error) : finish(note, error)
  }
  /**
   * Planul, doar dacă s-a citit întreg. Pe unul cu citiri căzute (vânzările, grupele) limita de pierdere și
   * listele de produse ies altele decât cele adevărate: pilotul nu oprește și nu reface nimic pe el, ci reia
   * trecerea la ora următoare.
   */
  const readPlan = async (): Promise<PlanContext | AutopilotResult> => {
    const { context, errors } = await loadPlanContext(supabase, store.user_id, store)
    const failed = planReadErrors(errors)
    if (failed.length) {
      logError('autopilot', 'Planul s-a citit cu erori; trecerea se reia la ora următoare', { storeId, errors: failed.slice(0, 5) })
      return blocked('plan_read', storedMessage('campaigns.pilot_error_plan'), true)
    }
    return context ?? retry('no_plan', null)
  }

  // Oprirea de urgență (pentru toți, pentru acest cont sau cont suspendat): pilotul doar citește cifrele,
  // fără nicio schimbare în Google Ads sau în Merchant Center (lib/admin/pilot-pause.ts)
  const paused = (await pilotPausedFor(supabase, store.user_id)) !== null

  const account = await storeAdsAccount(supabase, store.user_id, store.google_ads_customer_id)
  // Merchant Center merge și fără cont Google Ads ales (stările ofertelor ajută și înainte de lansare)
  if (!account) {
    if (!paused) await runMerchant(supabase, store, null, null, opts.deadline)
    // Campanii pornite, dar magazinul nu mai are un cont Google Ads pe care Hontrio îl poate citi: merg fără
    // oprirea de siguranță. Omul află, iar trecerea nu se încheie cu bine
    const orphaned = (await loadCampaigns(supabase, storeId)).filter(c => c.status === 'active')
    if (orphaned.length) {
      await alertPilotBlocked(supabase, store.user_id, storeName, new Date(nowMs - UNMANAGED_ALERT_GAP_MS).toISOString())
      const lost = orphaned[0].customer_id
      return finish('no_account_live', storedMessage('campaigns.pilot_error_no_account', { account: lost ? formatCustomerId(lost) : '—' }))
    }
    return finish(paused ? 'paused' : 'no_account')
  }

  let token: string
  try {
    token = await getAccessTokenForUser(store.user_id)
  } catch (err) {
    if (!(err instanceof GoogleAuthError)) throw err
    // Accesul retras: omul a aflat chiar atunci (lib/google/oauth.ts), iar cronul nu mai trece pe aici până la reconectare
    if (err.code === 'invalid_grant') return finish('google_auth', storedMessage('sync.google_access_revoked'))
    return blocked('google_auth', storedMessage('campaigns.pilot_error_token', { code: err.code }), true)
  }
  const acc: Account = { customer_id: account.customer_id, login_customer_id: account.login_customer_id }
  const yesterday = addDays(dayStr(now), -1)
  // Cel puțin ultimele 33 de zile, la fiecare trecere: o vânzare raportată târziu ajunge pe ziua clicului
  const from = refreshFrom(store.ads_synced_at, yesterday)
  const syncedAt = now.toISOString()

  try {
    // ── 1. Protecția întâi: cifrele campaniilor, starea lor din Google, oprirea de siguranță ──
    const days = await fetchCampaignDays(token, acc, from, yesterday)
    await saveCampaignDays(supabase, storeId, acc, days, syncedAt)

    // Doar campaniile din contul magazinului. Cele lansate în alt cont (magazinul a trecut la alt cont Google Ads)
    // nu primesc nicio cerere; dacă sunt pornite, merg fără oprirea de siguranță, iar omul află
    const ownCampaigns = async () => (await loadCampaigns(supabase, storeId)).filter(c => inAccount(c, acc.customer_id))
    const everything = await loadCampaigns(supabase, storeId)
    let campaigns = everything.filter(c => inAccount(c, acc.customer_id))
    const strays = everything.filter(c => c.status === 'active' && !inAccount(c, acc.customer_id))
    if (strays.length) {
      unmanaged = storedMessage('campaigns.pilot_error_other_account', { account: formatCustomerId(strays[0].customer_id!) })
      await alertPilotBlocked(supabase, store.user_id, storeName, new Date(nowMs - UNMANAGED_ALERT_GAP_MS).toISOString())
    }
    const google = new Map<string, CampaignState>()
    if (campaigns.length) {
      const states = await fetchCampaignStates(token, acc, campaigns.map(c => c.google_campaign_id!))
      for (const s of states) google.set(s.id, s)
      await syncStates(supabase, store, campaigns, states, syncedAt)
      campaigns = await ownCampaigns()
    }

    const firstPlan = await readPlan()
    if ('note' in firstPlan) return firstPlan
    let context = firstPlan
    // Limitele opririi de siguranță, pentru oprirea din oră în oră (refreshToday), care nu citește planul
    await writeLossLimits(supabase, storeId, {
      store: context.plan.structure.loss_limit,
      groups: Object.fromEntries(context.groupPlans.map(p => [p.group.id, p.loss_limit])),
    })
    const env: ApplyEnv = { supabase, store, ctx: context, token, acc, campaigns }

    const flagged = new Set<string>()
    const stops = paused ? [] : lossStops(await campaignInputs(supabase, store, context, campaigns, google, yesterday, nowMs), context.plan.structure.loss_limit)
    for (const p of stops) {
      flagged.add(p.campaign_id!)
      await protect(env, p, storeName)
    }
    if (flagged.size) env.campaigns = campaigns = await ownCampaigns()

    // Licitarea pe vânzări (08.12.2026): o campanie Shopping lansată pe „Maximizează clicurile" trece pe
    // „Maximizează valoarea conversiilor", fără ROAS țintă; și pe pauză, ca la repornire să liciteze deja pe vânzări
    // O eroare neașteptată aici nu oprește restul trecerii: se reîncearcă mâine
    if (!paused) {
      try {
        if (await toValueBidding(env, google)) env.campaigns = campaigns = await ownCampaigns()
      } catch (err) {
        logError('autopilot', 'Trecerea pe licitarea pe vânzări n-a mers', { storeId, error: err instanceof Error ? err.message : String(err) })
      }
      // Apoi obiectivele: cumpărarea de pe site, singura licitabilă, ca la lansare (10.12.2026)
      try {
        await toPurchaseGoals(env, google)
      } catch (err) {
        logError('autopilot', 'Obiectivele campaniilor n-au putut fi puse la zi', { storeId, error: err instanceof Error ? err.message : String(err) })
      }
    }

    // ── 2. Restul datelor zilei: auditul, cifrele pe produs, termenii de căutare, Merchant Center ──
    // Proaspăt = un rezultat bun recent al contului de acum. O citire nereușită nu îl ține loc: se încearcă din nou
    const { data: auditRow } = await supabase.from('google_audits').select('checked_at, customer_id, version:result->version').eq('store_id', storeId).maybeSingle()
    const auditFresh = !!auditRow && Number((auditRow as { version?: unknown }).version) === 1
      && nowMs - Date.parse(auditRow.checked_at) < AUDIT_FRESH_MS * 0.8 && auditRow.customer_id === account.customer_id
    if (!auditFresh) await runAudit(supabase, store)

    // Contul fără buget: campaniile noastre sunt pornite, dar Google nu le arată, iar doar omul poate adăuga bani.
    // Un audit păstrat de ieri care o spune se reface întâi: omul poate să fi plătit între timp
    if (campaigns.some(c => c.status === 'active')) {
      const budgetSpent = async () => {
        const { data: latest } = await supabase.from('google_audits').select('result').eq('store_id', storeId).maybeSingle()
        return ((latest?.result as { checks?: { id?: string }[] } | null)?.checks ?? []).some(c => c.id === 'account_budget_spent')
      }
      let spent = await budgetSpent()
      if (spent && auditFresh) {
        await runAudit(supabase, store)
        spent = await budgetSpent()
      }
      if (spent) await alertBudgetSpent(supabase, store.user_id, storeName)
    }

    const productDays = await fetchProductDays(token, acc, from, yesterday)
    await saveProductDays(supabase, storeId, productDays)

    // Termenii de căutare ai campaniilor noastre (30 de zile), înlocuiți la fiecare trecere
    const live = campaigns.filter(c => c.status === 'active')
    if (live.length) {
      const termFrom = addDays(yesterday, -29)
      const terms = await fetchSearchTerms(token, acc, live.map(c => ({ id: c.google_campaign_id!, type: c.type })), termFrom, yesterday)
      await supabase.from('ad_search_terms').delete().eq('store_id', storeId)
      for (let i = 0; i < terms.length; i += 1000) {
        const { error } = await supabase.from('ad_search_terms').insert(terms.slice(i, i + 1000).map(t => ({
          store_id: storeId, google_campaign_id: t.campaign_id, search_term: t.term.slice(0, 500), clicks: t.clicks,
          impressions: t.impressions, cost: t.cost, conversions: t.conversions, conversions_value: t.value,
          period_start: termFrom, period_end: yesterday,
        })))
        if (error) logError('autopilot', 'Termenii de căutare nu s-au salvat', { storeId, error: error.message })
      }
    }

    // Pilotul oprit de echipă: cifrele zilei s-au citit; Merchant Center și bucla nu schimbă nimic
    if (paused) return finish(`paused days=${days.length} products=${productDays.length}`) // i18n-ignore (rezumat tehnic)

    // Planul se socotește din nou doar dacă Merchant Center a schimbat ceva (stări, probleme): motivele
    // produselor depind de ele; cifrele pe produs le citește bucla direct din bază
    const merchantChanged = await runMerchant(supabase, store, context, campaigns, opts.deadline)
    if (merchantChanged !== 0) {
      const again = await readPlan()
      if ('note' in again) return again
      env.ctx = context = again
    }
    if (opts.deadline && Date.now() > opts.deadline) {
      // Oprirea de siguranță a rulat; bucla se reia la ora următoare
      return opts.first ? finish('deadline_full') : retry('deadline', null)
    }

    // Perioada unei grupe s-a încheiat, dar campania încă rulează (data schimbată după lansare): o încheiem noi
    const today = context.today
    const expired = new Set(context.groups.filter(g => g.status === 'live' && g.ends_on && g.ends_on < today).map(g => g.id))
    const overdue = campaigns.filter(c => c.product_group_id && expired.has(c.product_group_id))
    for (const c of overdue) {
      await applyAndLog(env, 'end', c.id, { scheduled: true }, { source: 'autopilot', reason: storedMessage('campaigns.reason_end_scheduled') })
    }
    if (overdue.length) {
      const again = await readPlan()
      if ('note' in again) return again
      env.ctx = context = again
      env.campaigns = campaigns = await ownCampaigns()
    }

    // ── 3. Bucla de optimizare ─────────────────────────────────────────────
    await supabase.from('ad_actions').update({ status: 'expired', decided_at: syncedAt })
      .eq('store_id', storeId).eq('status', 'proposed').lt('created_at', new Date(nowMs - PROPOSAL_TTL_DAYS * DAY_MS).toISOString())
    await supabase.from('ad_actions').update({ status: 'expired', decided_at: syncedAt })
      .eq('store_id', storeId).eq('status', 'proposed').in('kind', RETIRED_KINDS)

    let proposedNew = 0
    let applied = 0
    const mode = context.draft.mode
    if (campaigns.length) {
      const input = await optimizerInput(supabase, store, context, campaigns, google, yesterday, nowMs)
      // Ce a judecat deja oprirea de siguranță (oprită sau cu oprirea eșuată) nu mai primește nimic azi
      const proposals = optimize({ ...input, skip: flagged })
      for (const p of proposals) {
        if (p.kind === 'pause_loss_limit') { await protect(env, p, storeName); continue }
        const auto = p.protective || (mode === 'auto' && !p.needs_approval)
        if (!auto) { if (await propose(supabase, store, p)) proposedNew++; continue }
        const r = await applyAndLog(env, p.kind, p.campaign_id, p.params, { source: 'autopilot', reason: storedMessage(p.reason.key, p.reason.params) })
        if (r.ok) applied++
      }
      // Produsele scoase de pilot și campaniile trecute la PMax schimbă planul: arborii se refac pe planul nou
      if (applied) {
        const again = await readPlan()
        if ('note' in again) return again
        env.ctx = context = again
        env.campaigns = await ownCampaigns()
      }
      await reconcileProducts(env)
    }

    if (proposedNew) await alertProposals(supabase, store.user_id, storeName, proposedNew)
    if (applied && mode === 'auto') {
      await notify(supabase, store.user_id, 'info', storedMessage('notifications.applied_title'), storedMessage('notifications.applied_body', { count: applied }))
    }
    // i18n-ignore: rezumat tehnic pentru jurnalul cronului
    return finish(`ok days=${days.length} products=${productDays.length} stopped=${flagged.size} proposed=${proposedNew} applied=${applied}`)
  } catch (err) {
    if (err instanceof GoogleAdsApiError) {
      logError('autopilot', 'Google Ads API a refuzat trecerea', { storeId, code: err.errorCode, error: err.message })
      const error = storedMessage('sync.autopilot_google_error', { code: err.errorCode || String(err.httpStatus), detail: err.message.slice(0, 300) })
      return blocked('google_error', error, isTransientGoogleError(err))
    }
    if (err instanceof GoogleAuthError) {
      if (err.code === 'invalid_grant') return finish('google_auth', storedMessage('sync.google_access_revoked'))
      return blocked('google_auth', storedMessage('campaigns.pilot_error_token', { code: err.code }), true)
    }
    // O eroare neașteptată rămâne și pe magazin (pagina Campanii și lista din Admin o arată), nu doar în jurnal;
    // trecerea se reia la ora următoare, iar după o zi fără nicio trecere omul află că oprirea de siguranță n-a rulat
    const message = err instanceof Error ? err.message : String(err)
    logError('autopilot', 'Trecerea pilotului a aruncat o eroare', { storeId, userId: store.user_id, error: message })
    return blocked(`error ${message.slice(0, 140)}`, storedMessage('campaigns.pilot_error_unexpected'), true)
  }
}

// ─── Cifrele de azi, din oră în oră ─────────────────────────────────────────

/**
 * Cifrele campaniilor unui magazin cu campanii pornite, de la ultima trecere zilnică până azi (și pe produs, pentru
 * ieri și azi), cu două cereri la Google: paginile arată ziua de azi fără să aștepte trecerea de mâine. Bucla pilotului
 * judecă tot doar zilele încheiate, dar oprirea de siguranță se uită și la ziua de azi (todayLossStops), ca o campanie
 * fără vânzări să nu cheltuie până la trecerea de a doua zi. O eroare nu se scrie pe magazin: o spune trecerea
 * zilnică, dacă rămâne; aici se reîncearcă la ora următoare.
 */
export async function refreshToday(storeId: string): Promise<string> {
  const supabase = createAdminClient()
  const nowMs = Date.now()
  const { data: store } = await supabase.from('stores').select('id, user_id, google_ads_customer_id, ads_synced_at, billing_suspended_at')
    .eq('id', storeId).maybeSingle<{ id: string; user_id: string; google_ads_customer_id: string | null; ads_synced_at: string | null; billing_suspended_at: string | null }>()
  if (!store) return 'no_store'
  // Factură neplătită (Termeni, art. 13): ca pilotul, nici cifrele nu se mai citesc până la plată
  if (store.billing_suspended_at) return 'billing_suspended'
  // Prima trecere citește istoricul (90 de zile) și vine prima la rând: până atunci nu e nimic de completat
  if (!store.ads_synced_at) return 'no_pass'
  const account = await storeAdsAccount(supabase, store.user_id, store.google_ads_customer_id)
  if (!account) return 'no_account'
  let token: string
  try {
    token = await getAccessTokenForUser(store.user_id)
  } catch (err) {
    if (err instanceof GoogleAuthError) return 'google_auth'
    throw err
  }
  const acc: Account = { customer_id: account.customer_id, login_customer_id: account.login_customer_id }
  const { from, to } = todayWindow(store.ads_synced_at, nowMs)
  // Pe produs (fișa campaniei), doar ieri și azi: zilele mai vechi le citește trecerea zilnică
  const productFrom = addDays(dayStr(new Date(nowMs)), -1) > from ? addDays(dayStr(new Date(nowMs)), -1) : from
  let days: CampaignDay[]
  let products: ProductDay[] | null = null
  try {
    days = await fetchCampaignDays(token, acc, from, to)
    // Pe produs, doar când s-a mișcat ceva la campanii în zilele acelea (altfel ar fi o operație Google irosită)
    if (await campaignDaysChanged(supabase, storeId, days, productFrom, to)) products = await fetchProductDays(token, acc, productFrom, to)
  } catch (err) {
    if (!(err instanceof GoogleAdsApiError)) throw err
    logError('autopilot', 'Cifrele de azi nu s-au putut citi', { storeId, code: err.errorCode, error: err.message })
    return 'google_error'
  }
  const syncedAt = new Date(nowMs).toISOString()
  await saveCampaignDays(supabase, storeId, acc, days, syncedAt)
  if (products) await saveProductDays(supabase, storeId, products)
  await supabase.from('stores').update({ ads_today_at: syncedAt }).eq('id', storeId)
  // Oprirea de siguranță și pe ziua de azi, cu cheltuiala de până acum (§5)
  const stopped = await todayLossStops(supabase, store, acc, nowMs)
  // i18n-ignore: rezumat tehnic pentru jurnalul cronului
  return `ok days=${days.length} products=${products ? products.length : 'same'}${stopped ? ` stopped=${stopped}` : ''}`
}

/**
 * S-a schimbat ceva la campanii în zilele [from, to] față de ce ține baza? Cifrele pe produs se adună în cele
 * ale campaniei, deci fără nicio afișare, clic, cost sau conversie nouă nici ele nu s-au schimbat, iar citirea
 * lor ar fi o operație Google irosită (noaptea, de pildă). Comparația este la cent, cum le ține baza.
 */
export async function campaignDaysChanged(supabase: Supabase, storeId: string, days: CampaignDay[], from: string, to: string): Promise<boolean> {
  const { data, error } = await supabase.from('ad_metrics_daily')
    .select('google_campaign_id, date, cost, clicks, impressions, conversions, conversions_value')
    .eq('store_id', storeId).gte('date', from).lte('date', to)
  if (error) return true
  return daysDiffer((data ?? []).map(r => ({
    campaign_id: String(r.google_campaign_id), date: String(r.date), cost: Number(r.cost), clicks: Number(r.clicks),
    impressions: Number(r.impressions), conversions: Number(r.conversions), value: Number(r.conversions_value),
  })), days.filter(d => d.date >= from && d.date <= to))
}

type DayFigures = Pick<CampaignDay, 'campaign_id' | 'date' | 'cost' | 'clicks' | 'impressions' | 'conversions' | 'value'>

/** Două liste de zile pe campanie diferă (alt set de zile sau alte cifre, la cent)? */
export function daysDiffer(stored: DayFigures[], fresh: DayFigures[]): boolean {
  if (stored.length !== fresh.length) return true
  const cents = (n: number) => Math.round(n * 100)
  const byKey = new Map(stored.map(s => [`${s.campaign_id}|${s.date}`, s]))
  return fresh.some(d => {
    const s = byKey.get(`${d.campaign_id}|${d.date}`)
    return !s || cents(s.cost) !== cents(d.cost) || s.clicks !== d.clicks || s.impressions !== d.impressions
      || cents(s.conversions) !== cents(d.conversions) || cents(s.value) !== cents(d.value)
  })
}

/** Fereastra opririi de siguranță a fiecărei campanii, de la lansare sau ultima repornire până în ziua `to`, cu vânzările din magazin. */
async function lossWindows(supabase: Supabase, storeId: string, campaigns: CampaignRow[], to: string): Promise<Map<string, Window>> {
  const startOf = (c: CampaignRow) => c.loss_check_from ?? c.launched_at ?? `${to}T00:00:00Z`
  const since = campaigns.map(c => startOf(c).slice(0, 10)).reduce((a, b) => (b < a ? b : a), to)
  const lossStartOf = new Map(campaigns.map(c => [c.google_campaign_id!, startOf(c)]))
  const earliest = Math.min(...[...lossStartOf.values()].map(v => Date.parse(v)).filter(Number.isFinite))
  const ordersFrom = Number.isFinite(earliest) ? new Date(earliest).toISOString() : `${since}T00:00:00Z`
  const [rows, orders] = await Promise.all([
    readAll<DayRow>((a, b) => supabase.from('ad_metrics_daily')
      .select('google_campaign_id, date, cost, clicks, conversions, conversions_value')
      .eq('store_id', storeId).in('google_campaign_id', campaigns.map(c => c.google_campaign_id!)).gte('date', since).lte('date', to)
      .order('google_campaign_id').order('date').range(a, b)),
    hontrioOrders(supabase, storeId, ordersFrom),
  ])
  const sales = salesByCampaign(orders, lossStartOf)
  const out = new Map<string, Window>()
  for (const c of campaigns) {
    const own = rows.filter(r => r.google_campaign_id === c.google_campaign_id).map(toDay)
    out.set(c.id, withStoreSales(windowOf(own, startOf(c).slice(0, 10), to), sales.get(c.google_campaign_id!)))
  }
  return out
}

/**
 * Oprirea de siguranță din oră în oră, cu ziua de azi: aceeași regulă ca la trecerea zilnică (lossStops), pe
 * cheltuiala de la lansare sau ultima repornire până acum, cu vânzările din magazin. Limitele vin din planul
 * trecerii zilnice (readLossLimits), ca ora să nu citească tot catalogul; contextul întreg se încarcă doar când
 * chiar e ceva de oprit. Întoarce câte campanii a oprit.
 */
async function todayLossStops(supabase: Supabase, store: { id: string; user_id: string }, acc: Account, nowMs: number): Promise<number> {
  // Oprirea de urgență a pilotului: nicio schimbare în Google Ads, ca la trecerea zilnică
  if ((await pilotPausedFor(supabase, store.user_id)) !== null) return 0
  const live = (await loadCampaigns(supabase, store.id)).filter(c => c.status === 'active' && inAccount(c, acc.customer_id))
  if (!live.length) return 0
  const limits = await readLossLimits(supabase, store.id)
  if (!limits) return 0
  // Google socotește zilele în fusul orar al contului, unde poate fi deja mâine; o zi fără cifre nu adaugă nimic
  const windows = await lossWindows(supabase, store.id, live, addDays(dayStr(new Date(nowMs)), 1))
  const stops = lossStops(live.map((c): OptCampaign => ({
    id: c.id, google_campaign_id: c.google_campaign_id!, type: c.type, stage: c.stage ?? 'growth', segment: c.segment ?? 'all',
    status: 'active', days_live: daysSince(c.launched_at, nowMs) ?? 0, daily_budget: c.daily_budget ?? 0, group: !!c.product_group_id,
    days_since_budget_change: null, google: null, since_loss_check: windows.get(c.id) ?? EMPTY, eval30: EMPTY, recent14: EMPTY,
    // Campania unei grupe are limita grupei (null = fără limită); celelalte, pe a magazinului
    ...(c.product_group_id && c.product_group_id in limits.groups ? { loss_limit: limits.groups[c.product_group_id] } : {}),
  })), limits.store)
  if (!stops.length) return 0
  // Ceva de oprit: cu magazinul rezervat, ca trecerea zilnică să nu oprească aceeași campanie în același timp
  const lease = await claimStore(supabase, store.id)
  if (lease === null) return 0
  try {
    const env = await loadApplyEnv(supabase, store.id)
    if ('error' in env) {
      logError('autopilot', 'Oprirea de siguranță de azi n-a putut citi magazinul', { storeId: store.id, error: env.error })
      return 0
    }
    const storeName = env.store.store_name || env.store.store_url
    let stopped = 0
    for (const p of stops) {
      // Între timp campania poate să se fi oprit (omul, trecerea zilnică)
      if (env.campaigns.find(x => x.id === p.campaign_id)?.status !== 'active') continue
      if (await protect(env, p, storeName)) stopped++
    }
    return stopped
  } finally {
    await releaseStore(supabase, store.id, lease)
  }
}

/** Strategiile pe clicuri: o campanie Shopping de-a noastră care licitează așa trece pe vânzări. */
const CLICK_BIDDING = new Set(['TARGET_SPEND', 'MANUAL_CPC', 'ENHANCED_CPC'])
const VALUE_BIDDING = new Set(['MAXIMIZE_CONVERSION_VALUE', 'TARGET_ROAS'])

/**
 * Campaniile Shopping lansate pe clicuri trec pe licitarea pe vânzări, o singură dată fiecare: dacă omul o pune
 * apoi din nou pe clicuri, din Google Ads, alegerea lui rămâne (ca bugetul sau starea, pe care pilotul le preia).
 * Una trecută deja pe vânzări din Google își pierde doar plafonul vechi pe click. O strategie necunoscută (sau
 * necitită) rămâne cum e. Întoarce câte campanii s-au schimbat.
 */
async function toValueBidding(env: ApplyEnv, google: Map<string, CampaignState>): Promise<number> {
  const shopping = env.campaigns.filter(c => c.type === 'shopping' && (c.status === 'active' || c.status === 'paused') && inAccount(c, env.acc.customer_id))
  if (!shopping.length) return 0
  const { data: done, error } = await env.supabase.from('ad_actions').select('ad_campaign_id')
    .eq('store_id', env.store.id).eq('kind', 'set_bidding').eq('status', 'applied')
  if (error) {
    logError('autopilot', 'Trecerea pe licitarea pe vânzări a rămas pentru trecerea următoare', { storeId: env.store.id, error: error.message })
    return 0
  }
  const switched = new Set((done ?? []).map(r => r.ad_campaign_id as string))
  let changed = 0
  for (const c of shopping) {
    const bidding = google.get(c.google_campaign_id!)?.bidding ?? null
    if (bidding && VALUE_BIDDING.has(bidding)) {
      if (c.cpc_ceiling !== null) {
        const { error: clearError } = await env.supabase.from('ad_campaigns').update({ cpc_ceiling: null }).eq('id', c.id)
        if (!clearError) changed++
      }
      continue
    }
    if (!bidding || !CLICK_BIDDING.has(bidding) || switched.has(c.id)) continue
    const r = await applyAndLog(env, 'set_bidding', c.id, { from: bidding.toLowerCase(), to: 'maximize_conversion_value' }, {
      source: 'autopilot', reason: storedMessage('campaigns.reason_set_bidding'),
    })
    if (r.ok) changed++
  }
  return changed
}

/**
 * Campaniile care licitează pe vânzări licitează doar pe cumpărarea de pe site, ca la lansare. Cele trecute pe
 * vânzări de set_bidding au rămas pe obiectivele contului: la MNY AROMA cumpărarea nu era licitabilă acolo, deci
 * Google licita pe valoarea vânzărilor fără nicio vânzare de urmărit. O singură dată fiecare: dacă omul schimbă
 * apoi obiectivele din Google Ads, alegerea lui rămâne. Un cont fără cumpărare pe site rămâne cum este.
 * Întoarce câte campanii s-au schimbat.
 */
export async function toPurchaseGoals(env: ApplyEnv, google: Map<string, CampaignState>): Promise<number> {
  const own = env.campaigns.filter(c => (c.status === 'active' || c.status === 'paused') && c.google_campaign_id && inAccount(c, env.acc.customer_id))
  if (!own.length) return 0
  const { data: done, error } = await env.supabase.from('ad_actions').select('ad_campaign_id, kind')
    .eq('store_id', env.store.id).in('kind', ['set_bidding', 'set_goals']).eq('status', 'applied')
  if (error) {
    logError('autopilot', 'Obiectivele campaniilor au rămas pentru trecerea următoare', { storeId: env.store.id, error: error.message })
    return 0
  }
  const switched = new Set((done ?? []).filter(r => r.kind === 'set_bidding').map(r => r.ad_campaign_id as string))
  const fixed = new Set((done ?? []).filter(r => r.kind === 'set_goals').map(r => r.ad_campaign_id as string))
  // Pe vânzări: după strategia citită din Google sau, la cele trecute chiar acum, după jurnal (harta are strategia veche)
  const onValue = own.filter(c => !fixed.has(c.id) && (VALUE_BIDDING.has(google.get(c.google_campaign_id!)?.bidding ?? '') || switched.has(c.id)))
  if (!onValue.length) return 0
  const goals = await fetchCampaignGoals(env.token, env.acc, onValue.map(c => c.google_campaign_id!))
  let changed = 0
  const key = (g: { category: string; origin: string }) => `${g.category}~${g.origin}`
  for (const c of onValue) {
    const list = goals.get(c.google_campaign_id!) ?? []
    if (!needsPurchaseGoals(list)) continue
    const r = await applyAndLog(env, 'set_goals', c.id, { goals: list.map(key), biddable_before: list.filter(g => g.biddable).map(key) }, {
      source: 'autopilot', reason: storedMessage('campaigns.reason_set_goals'),
    })
    if (r.ok) changed++
  }
  return changed
}

/**
 * Oprirea de siguranță pe o campanie: protecție, se aplică în ambele moduri. Omul află mereu, fie că
 * campania s-a oprit, fie că Google a refuzat oprirea (atunci campania pierde mai departe).
 */
async function protect(env: ApplyEnv, p: Proposal, storeName: string): Promise<boolean> {
  const c = env.campaigns.find(x => x.id === p.campaign_id)
  const r = await applyAndLog(env, 'pause_loss_limit', p.campaign_id, p.params, { source: 'autopilot', reason: storedMessage(p.reason.key, p.reason.params) })
  const campaign = c?.name || c?.google_campaign_id || ''
  if (r.ok) {
    await alertLossStop(env.supabase, env.store.user_id, {
      store: storeName, campaign, spend: Number(p.params.spend) || 0, currency: c?.currency || env.ctx.plan.campaign.currency, reason: p.reason,
    })
  } else {
    await alertProtectionFailed(env.supabase, env.store.user_id, { store: storeName, campaign })
  }
  return r.ok
}

async function saveCampaignDays(supabase: Supabase, storeId: string, acc: Account, days: CampaignDay[], syncedAt: string) {
  for (let i = 0; i < days.length; i += 1000) {
    const { error } = await supabase.from('ad_metrics_daily').upsert(days.slice(i, i + 1000).map(d => ({
      store_id: storeId, customer_id: acc.customer_id, google_campaign_id: d.campaign_id, date: d.date,
      campaign_name: d.name, channel_type: d.channel, cost: d.cost, clicks: d.clicks, impressions: d.impressions,
      conversions: d.conversions, conversions_value: d.value, synced_at: syncedAt,
    })), { onConflict: 'store_id,google_campaign_id,date' })
    if (error) throw new Error(`ad_metrics_daily: ${error.message}`)
  }
}

/**
 * Cifrele pe produs: baza scrie doar rândurile noi sau schimbate (migrations/044). Trecerea zilnică
 * recitește 33 de zile, iar cifrele de azi vin din oră în oră; de obicei se schimbă doar ieri și azi.
 */
async function saveProductDays(supabase: Supabase, storeId: string, rows: ProductDay[]) {
  for (let i = 0; i < rows.length; i += 2000) {
    const { error } = await supabase.rpc('ad_write_product_days', {
      p_store_id: storeId,
      p_rows: rows.slice(i, i + 2000).map(d => ({
        google_campaign_id: d.campaign_id, date: d.date, item_id: d.item_id,
        cost: d.cost, clicks: d.clicks, impressions: d.impressions, conversions: d.conversions, conversions_value: d.value,
      })),
    })
    if (error) throw new Error(`ad_write_product_days: ${error.message}`)
  }
}

/** Campaniile Hontrio: starea din Google (omul le poate opri sau schimba și din Google Ads). */
async function syncStates(supabase: Supabase, store: PlanStore, campaigns: CampaignRow[], states: CampaignState[], syncedAt: string) {
  const ended: CampaignRow[] = []
  for (const s of states) {
    const c = campaigns.find(x => x.google_campaign_id === s.id)
    if (!c) continue
    const patch: Record<string, unknown> = {}
    if (s.status === 'REMOVED') patch.status = 'removed'
    // Perioada aleasă de om s-a încheiat: Google a oprit-o singur
    else if (s.primary_status === 'ENDED') { patch.status = 'ended'; patch.paused_reason = 'scheduled'; ended.push(c) }
    else if (s.status === 'PAUSED' && c.status === 'active') { patch.status = 'paused'; patch.paused_reason = 'google' }
    else if (s.status === 'ENABLED' && c.status === 'paused') { patch.status = 'active'; patch.paused_reason = null; patch.loss_check_from = syncedAt }
    // Ținta unei campanii vechi (de dinainte să renunțăm la marje) rămâne a lui Google: doar o urmărim
    if (s.target_roas !== null && c.target_roas !== null && Math.abs(s.target_roas - c.target_roas) >= 0.05) { patch.target_roas = s.target_roas; patch.target_changed_at = syncedAt }
    if (s.budget !== null && c.daily_budget !== null && Math.abs(s.budget - c.daily_budget) >= 0.01) { patch.daily_budget = s.budget; patch.budget_changed_at = syncedAt }
    patch.last_synced_at = syncedAt
    await supabase.from('ad_campaigns').update(patch).eq('id', c.id)
  }
  for (const c of ended) {
    if (c.product_group_id) await closeGroupIfDone(supabase, c.product_group_id, syncedAt)
    await logAction(supabase, {
      user_id: store.user_id, store_id: store.id, ad_campaign_id: c.id, kind: 'end', status: 'applied', source: 'autopilot',
      params: { scheduled: true }, reason: storedMessage('campaigns.reason_end_scheduled'),
    })
  }
}

/** Câte oferte și-au schimbat datele din Merchant Center (-1 = nu știm: sincronizarea s-a oprit pe drum). */
async function runMerchant(supabase: Supabase, store: PlanStore, context: PlanContext | null, campaigns: CampaignRow[] | null, deadline?: number): Promise<number> {
  try {
    // Eticheta Hontrio doar cât timp un arbore filtrează după ea (cataloage peste limita listei de ID-uri)
    const labels = await labelsForStore(supabase, store, context, campaigns)
    const r = await syncMerchant(store.id, { auditMerchantId: context?.audit?.result?.merchant_id ?? null, labels, deadline })
    // Lista tăiată de timp: ce s-a scris schimbă planul, iar restul rămâne pe trecerea următoare
    return r.ok ? (r.complete ? r.changed : -1) : 0
  } catch (err) {
    logError('autopilot', 'Sincronizarea Merchant Center a eșuat', { storeId: store.id, error: err instanceof Error ? err.message : String(err) })
    return -1
  }
}

type DayRow = { google_campaign_id: string; date: string; cost: unknown; clicks: unknown; conversions: unknown; conversions_value: unknown }
const toDay = (r: { date: string; cost: unknown; clicks: unknown; conversions: unknown; conversions_value: unknown }) => ({
  date: r.date, cost: Number(r.cost) || 0, clicks: Number(r.clicks) || 0, conversions: Number(r.conversions) || 0, value: Number(r.conversions_value) || 0,
})

/** Fereastra de evaluare a buclei (30 de zile, fără ultimele 2), ca momente UTC în fusul magazinului, pentru comenzi. */
function evalBounds(store: PlanStore, evalFrom: string, evalTo: string): { fromIso: string; toIso: string } {
  const tz = store.timezone || ROMANIA_TZ
  return {
    fromIso: localToUtcIso(`${evalFrom} 00:00:00`, tz) ?? `${evalFrom}T00:00:00Z`,
    toIso: localToUtcIso(`${addDays(evalTo, 1)} 00:00:00`, tz) ?? `${addDays(evalTo, 1)}T00:00:00Z`,
  }
}

/**
 * Campaniile, cum le vede bucla: ferestrele de cifre (de la lansare sau ultima repornire pentru oprirea de
 * siguranță, oricât de demult; 30 de zile fără ultimele 2; ultimele 14), limita de pierdere a fiecăreia
 * (a grupei, din comanda medie a produselor ei) și dacă pornirea ar încăpea ca Performance Max.
 */
async function campaignInputs(supabase: Supabase, store: PlanStore, ctx: PlanContext, campaigns: CampaignRow[], google: Map<string, CampaignState>, yesterday: string, nowMs: number): Promise<OptCampaign[]> {
  if (!campaigns.length) return []
  const evalTo = addDays(yesterday, -2)
  const evalFrom = addDays(evalTo, -29)
  const recentFrom = addDays(yesterday, -13)
  const lossFromOf = (c: CampaignRow) => (c.loss_check_from ?? c.launched_at ?? evalFrom).slice(0, 10)
  const since = campaigns.map(lossFromOf).reduce((a, b) => (b < a ? b : a), evalFrom < recentFrom ? evalFrom : recentFrom)
  // Comenzile din magazin aduse de campanii: oprirea de siguranță le numără de la momentul exact al lansării sau al
  // repornirii, bugetul și căutările în fereastra de evaluare
  const lossStartOf = new Map(campaigns.filter(c => c.status === 'active').map(c => [c.google_campaign_id!, c.loss_check_from ?? c.launched_at ?? `${evalFrom}T00:00:00Z`]))
  const { fromIso: evalFromIso, toIso: evalToIso } = evalBounds(store, evalFrom, evalTo)
  const ordersFrom = new Date(Math.min(Date.parse(evalFromIso), ...[...lossStartOf.values()].map(v => Date.parse(v)).filter(Number.isFinite))).toISOString()
  const [rows, orders] = await Promise.all([
    readAll<DayRow>((a, b) => supabase.from('ad_metrics_daily')
      .select('google_campaign_id, date, cost, clicks, conversions, conversions_value')
      .eq('store_id', store.id).in('google_campaign_id', campaigns.map(c => c.google_campaign_id!)).gte('date', since).lte('date', yesterday)
      .order('google_campaign_id').order('date').range(a, b)),
    hontrioOrders(supabase, store.id, ordersFrom),
  ])
  const lossSales = salesByCampaign(orders, lossStartOf)
  const evalSales = salesByCampaign(orders, new Map(campaigns.map(c => [c.google_campaign_id!, evalFromIso])), Date.parse(evalToIso))
  const byCampaign = new Map<string, ReturnType<typeof toDay>[]>()
  for (const r of rows) {
    const list = byCampaign.get(r.google_campaign_id)
    if (list) list.push(toDay(r))
    else byCampaign.set(r.google_campaign_id, [toDay(r)])
  }

  const groupLimit = new Map(ctx.groupPlans.map(p => [p.group.id, p.loss_limit]))
  return campaigns.map(c => {
    const own = byCampaign.get(c.google_campaign_id!) ?? []
    const state = google.get(c.google_campaign_id!)
    const opt: OptCampaign = {
      id: c.id,
      google_campaign_id: c.google_campaign_id!,
      type: c.type,
      stage: c.stage ?? 'growth',
      segment: c.segment ?? 'all',
      status: c.status === 'active' ? 'active' : 'paused',
      days_live: daysSince(c.launched_at, nowMs) ?? 0,
      daily_budget: c.daily_budget ?? 0,
      group: !!c.product_group_id,
      days_since_budget_change: daysSince(c.budget_changed_at, nowMs),
      google: state ? { reasons: state.reasons, recommended_budget: state.recommended_budget } : null,
      since_loss_check: withStoreSales(windowOf(own, lossFromOf(c), yesterday), lossSales.get(c.google_campaign_id!)),
      eval30: windowOf(own, evalFrom, evalTo),
      recent14: windowOf(own, recentFrom, yesterday),
      store30: evalSales.get(c.google_campaign_id!),
    }
    // Campania unei grupe: oprirea de siguranță din comanda medie a produselor ei (§13)
    if (c.product_group_id && groupLimit.has(c.product_group_id)) opt.loss_limit = groupLimit.get(c.product_group_id)!
    // Performance Max duce cel mult 1.000 de filtre pe grup: altfel pornirea rămâne pornire
    if (c.stage === 'starter') opt.can_graduate = listingSize(graduateListing(c, ctx.plan, campaigns, store.merchant_label_index, ctx.assigned, brandGroups(ctx.groups)).listing) <= MAX_LISTING_ITEMS
    return opt
  })
}

/** Datele pentru buclă: campaniile, cifrele pe produs, termenii, istoricul deciziilor. */
async function optimizerInput(supabase: Supabase, store: PlanStore, ctx: PlanContext, campaigns: CampaignRow[], google: Map<string, CampaignState>, yesterday: string, nowMs: number): Promise<OptimizerInput> {
  const plan = ctx.plan
  const storeId = store.id
  const ids = campaigns.map(c => c.google_campaign_id!)
  const evalTo = addDays(yesterday, -2)
  const evalFrom = addDays(evalTo, -29)
  const productFrom = addDays(yesterday, -31)
  const aov = plan.economics.aov
  const liveIds = campaigns.filter(c => c.status === 'active').map(c => c.google_campaign_id!)
  const recentIso = new Date(nowMs - 30 * DAY_MS).toISOString()

  type ProductRow = DayRow & { item_id: string }
  type TermRow = { google_campaign_id: string; search_term: string; cost: unknown; conversions: unknown; clicks: unknown }
  type ActionRow = { kind: string; params: unknown; ad_campaign_id: string | null }
  const { fromIso: evalFromIso, toIso: evalToIso } = evalBounds(store, evalFrom, evalTo)
  const [optCampaigns, productRows, termRows, appliedNegatives, rejectedRows, offerSales] = await Promise.all([
    campaignInputs(supabase, store, ctx, campaigns, google, yesterday, nowMs),
    readAll<ProductRow>((a, b) => supabase.from('ad_product_metrics_daily')
      .select('google_campaign_id, date, item_id, cost, clicks, conversions, conversions_value')
      .eq('store_id', storeId).in('google_campaign_id', ids).gte('date', productFrom).lte('date', yesterday)
      .order('item_id').order('date').order('google_campaign_id').range(a, b)),
    // Doar termenii care pot deveni negativi: fără vânzări și cu cost de cel puțin o comandă medie
    aov !== null && aov > 0 && liveIds.length
      ? readAll<TermRow>((a, b) => supabase.from('ad_search_terms')
        .select('google_campaign_id, search_term, cost, conversions, clicks')
        .eq('store_id', storeId).in('google_campaign_id', liveIds).eq('conversions', 0).gte('cost', aov)
        .order('cost', { ascending: false }).order('google_campaign_id').order('search_term').range(a, b))
      : Promise.resolve([] as TermRow[]),
    readAll<ActionRow>((a, b) => supabase.from('ad_actions').select('kind, params, ad_campaign_id')
      .eq('store_id', storeId).eq('kind', 'add_negatives').eq('status', 'applied').order('created_at').order('id').range(a, b)),
    readAll<ActionRow>((a, b) => supabase.from('ad_actions').select('kind, params, ad_campaign_id')
      .eq('store_id', storeId).eq('status', 'rejected').gte('decided_at', recentIso).order('decided_at').order('id').range(a, b)),
    // Pe produs, comenzile din magazin aduse de campanii în aceeași fereastră: un produs care se vinde nu iese din campanii
    storeSalesByOffer(supabase, storeId, evalFromIso, evalToIso),
  ])

  // Produsele: cât au cheltuit și adus în campaniile noastre (fereastra de evaluare) și de când au cifre
  const byItem = new Map<string, Window>()
  const firstSeen = new Map<string, string>()
  for (const r of productRows) {
    const first = firstSeen.get(r.item_id)
    if (!first || r.date < first) firstSeen.set(r.item_id, r.date)
    if (r.date < evalFrom || r.date > evalTo) continue
    byItem.set(r.item_id, sumWindows([byItem.get(r.item_id) ?? EMPTY, toDay(r)]))
  }
  const products: OptProduct[] = plan.offers.filter(o => o.item_id && byItem.has(normalizeItemId(o.item_id))).map(o => {
    const id = normalizeItemId(o.item_id!)
    const first = firstSeen.get(id)
    return {
      item_id: id,
      offer_id: o.offer_id,
      title: o.variant_title ? `${o.title} · ${o.variant_title}` : o.title,
      price: o.price,
      included_by_user: o.mode === 'include',
      // Produsele grupelor rulează, în campaniile lor: pilotul le judecă la fel
      excluded: o.reason !== null && o.reason !== 'in_group',
      window: byItem.get(id)!,
      store: offerSales.get(o.offer_id),
      // Zilele cu cifre ale produsului (de la prima zi citită; cele mai vechi decât fereastra au oricum destule)
      days: first ? daysBetween(first, yesterday) + 1 : 0,
    }
  })

  const rowOf = new Map(campaigns.map(c => [c.google_campaign_id!, c.id]))
  const searchTerms = termRows.filter(t => rowOf.has(t.google_campaign_id)).map(t => ({
    campaign_id: rowOf.get(t.google_campaign_id)!, term: t.search_term, cost: Number(t.cost) || 0, conversions: Number(t.conversions) || 0, clicks: Number(t.clicks) || 0,
  }))

  // Ce s-a hotărât deja: negativele puse (oricând), ce a respins omul (30 de zile)
  const negatives = new Map<string, Set<string>>()
  for (const a of appliedNegatives) {
    if (!a.ad_campaign_id) continue
    const set = negatives.get(a.ad_campaign_id) ?? new Set<string>()
    for (const t of (a.params as { terms?: { term: string }[] } | null)?.terms ?? []) set.add(t.term.toLowerCase())
    negatives.set(a.ad_campaign_id, set)
  }
  const rejected = { items: new Set<string>(), terms: new Set<string>(), kinds: new Set<string>() }
  for (const a of rejectedRows) {
    const params = (a.params ?? {}) as { terms?: { term: string }[]; products?: { item_id: string }[] }
    for (const t of params.terms ?? []) rejected.terms.add(t.term.toLowerCase())
    for (const p of params.products ?? []) rejected.items.add(normalizeItemId(p.item_id))
    // Trecerea la PMax respinsă ține doar pentru campania ei
    rejected.kinds.add(a.kind === 'graduate' && a.ad_campaign_id ? `graduate:${a.ad_campaign_id}` : a.kind)
  }

  return {
    economics: { aov },
    account: { conversions30: ctx.audit?.result ? purchaseConversions30(ctx.audit.result) : 0 },
    max_daily_budget: ctx.draft.max_daily_budget,
    loss_limit: plan.structure.loss_limit,
    campaigns: optCampaigns,
    products,
    searchTerms,
    negatives,
    brand: brandTerms(store.store_name, store.store_url),
    rejected,
  }
}
