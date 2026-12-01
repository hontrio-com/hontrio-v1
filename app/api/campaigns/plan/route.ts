import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { logApiError } from '@/lib/logger'
import { isCommercePlatform } from '@/lib/commerce/sync'
import { getActiveStore } from '@/lib/stores/active'
import { MAIN_TYPES, MODES, planForPage, type MainType, type Mode } from '@/lib/campaigns/plan'
import { groupPlanForPage } from '@/lib/campaigns/groups'
import { loadPlanContext, STORE_PLAN_COLUMNS, type PlanStore, type StoredAudit } from '@/lib/campaigns/context'
import { planInputsKey, readPlanCache, writePlanCache } from '@/lib/campaigns/plan-cache'
import { CAMPAIGN_COLUMNS, parseCampaign } from '@/lib/ads/listing'
import { isExpired } from '@/lib/ads/schedule'
import { AUDIT_FRESH_MS } from '@/lib/google/audit'
import { getT } from '@/lib/i18n/server'
import { pilotPausedFor } from '@/lib/admin/pilot-pause'
import { storeDisplayName } from '@/lib/commerce/platforms'

// =============================================
// GET   /api/campaigns/plan — planul, socotit din datele magazinului, cu
//       auditul contului, campaniile lansate, propunerile pilotului și jurnalul.
//       Planul se socotește doar când s-a schimbat ceva din ce folosește; altfel
//       vine gata calculat (lib/campaigns/plan-cache), dintr-un singur rând.
//       Fără lista ofertelor (la un catalog mare, zeci de MB): cifrele sunt în
//       `plan.summary`, iar ofertele se cer pe pagini (POST /api/campaigns/plan/offers).
//       Fără cifrele campaniilor: ele țin de perioada aleasă în pagină
//       (GET /api/campaigns/figures)
// PATCH /api/campaigns/plan — bugetul zilnic, modul pilotului, bugetul maxim și tipul
//       campaniei principale (ciorna din ad_campaigns, una pe magazin)
// =============================================

const ROUTE = '/api/campaigns/plan'
const MAX_DAILY_BUDGET = 1_000_000
const JOURNAL = 30

type Supabase = ReturnType<typeof createAdminClient>

/** Ce din plan ține de catalog (partea scumpă), păstrat între deschideri. */
type PlanView = { plan: ReturnType<typeof planForPage>; audit: StoredAudit | null; groups: ReturnType<typeof groupPlanForPage>[]; today: string }

/** Planul e al magazinului activ al contului; eroarea ultimei treceri spune de ce pilotul n-a putut lucra. */
function readStore(supabase: Supabase, userId: string) {
  return getActiveStore<PlanStore & { ads_synced_at: string | null; ads_sync_error: string | null }>(supabase, userId, `${STORE_PLAN_COLUMNS}, ads_synced_at, ads_sync_error`)
}

export async function GET() {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: t('api.unauthorized') }, { status: 401 })
  const userId = session.user.id

  const supabase = createAdminClient()
  const storeRes = await readStore(supabase, userId)
  if (storeRes.error) {
    logApiError(ROUTE, 500, 'Eroare la citirea magazinului', { userId, error: storeRes.error.message })
    return NextResponse.json({ error: t('sync.store_read_failed') }, { status: 500 })
  }
  const store = storeRes.data
  if (!store) return NextResponse.json({ store: null, plan: null })
  if (!isCommercePlatform(store.platform)) {
    return NextResponse.json({ store: { platform: store.platform, supported: false }, plan: null })
  }

  // Cheia intrărilor se citește înainte de calcul: un plan socotit pe date schimbate între timp nu trece drept proaspăt
  const key = await planInputsKey(supabase, store.id, store.timezone)
  const [cached, campaignsRes, actionsRes] = await Promise.all([
    readPlanCache<PlanView>(supabase, store.id, 'plan', key),
    supabase.from('ad_campaigns').select(`${CAMPAIGN_COLUMNS}, paused_reason, updated_at`).eq('store_id', store.id).in('status', ['active', 'paused', 'ended']).not('google_campaign_id', 'is', null).order('launched_at', { ascending: false }),
    supabase.from('ad_actions').select('id, ad_campaign_id, kind, params, reason, status, source, error, created_at, decided_at, applied_at')
      .eq('store_id', store.id).order('created_at', { ascending: false }).limit(JOURNAL + 20),
  ])
  let view = cached
  if (!view) {
    const { context, errors } = await loadPlanContext(supabase, userId, store)
    for (const error of errors) logApiError(ROUTE, 500, 'Eroare la citirea datelor magazinului', { userId, error })
    if (!context) return NextResponse.json({ error: t('sync.products_read_failed') }, { status: 500 })
    view = { plan: planForPage(context.plan), audit: context.audit, groups: context.groupPlans.map(groupPlanForPage), today: context.today }
    // Un plan socotit cu o citire eșuată (ex. vânzările) nu se păstrează
    if (!errors.length) await writePlanCache(supabase, store.id, 'plan', key, view)
  }

  // Campaniile Hontrio lansate. Cifrele lor pe perioada aleasă vin din GET /api/campaigns/figures
  const campaignRows = (campaignsRes.data ?? []) as Record<string, unknown>[]
  const campaigns = campaignRows.map(r => parseCampaign(r))
  // De ce e oprită sau încheiată o campanie, și de când
  const stateOf = new Map(campaignRows.map(r => [String(r.id), { paused_reason: (r.paused_reason as string | null) ?? null, updated_at: (r.updated_at as string | null) ?? null }]))

  const actions = actionsRes.data ?? []
  const audit = view.audit

  return NextResponse.json({
    store: {
      platform: store.platform,
      supported: true,
      store_name: storeDisplayName(store),
      currency: store.currency || 'RON',
      connection_status: store.connection_status,
      last_sync_at: store.last_sync_at,
      // Ultima trecere a pilotului și, dacă n-a putut lucra, de ce (cheie de traducere salvată)
      pilot: { synced_at: store.ads_synced_at, error: store.ads_sync_error, paused: await pilotPausedFor(supabase, userId) },
    },
    plan: view.plan,
    audit: audit ? {
      checked_at: audit.checked_at,
      fresh: Date.now() - Date.parse(audit.checked_at) < AUDIT_FRESH_MS,
      error: audit.error,
      result: audit.result,
    } : null,
    campaigns: campaigns.map(c => ({
      id: c.id, name: c.name, type: c.type, status: c.status, stage: c.stage, segment: c.segment, group_id: c.product_group_id,
      google_campaign_id: c.google_campaign_id, daily_budget: c.daily_budget, target_roas: c.target_roas,
      cpc_ceiling: c.cpc_ceiling, launched_at: c.launched_at, excluded: c.excluded_item_ids.length,
      included: c.included_item_ids?.length ?? null,
      paused_reason: c.status === 'active' ? null : stateOf.get(c.id)?.paused_reason ?? null,
      ended_at: c.status === 'ended' ? stateOf.get(c.id)?.updated_at ?? null : null,
    })),
    // O propunere mai veche de 7 zile a expirat, chiar dacă pilotul n-a apucat s-o treacă așa
    proposals: actions.filter(a => a.status === 'proposed' && !isExpired(a.created_at)),
    journal: actions.filter(a => a.status !== 'proposed').slice(0, JOURNAL),
    // Grupele omului, cu planul fiecăreia; ziua de azi a magazinului, pentru perioadele lor
    groups: view.groups,
    today: view.today,
  })
}

export async function PATCH(request: Request) {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: t('api.unauthorized') }, { status: 401 })
  const userId = session.user.id

  let body: { daily_budget?: unknown; mode?: unknown; max_daily_budget?: unknown; campaign_type?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
  }

  const amount = (v: unknown): number | null | 'invalid' => {
    if (v === null) return null
    const n = Number(v)
    if (typeof v !== 'number' || !Number.isFinite(n) || n <= 0 || n > MAX_DAILY_BUDGET) return 'invalid'
    return Math.round(n * 100) / 100
  }

  const fields: { daily_budget?: number | null; mode?: Mode; max_daily_budget?: number | null; chosen_type?: MainType } = {}
  if (body.daily_budget !== undefined) {
    // null = bugetul propus de Hontrio
    const v = amount(body.daily_budget)
    if (v === 'invalid') return NextResponse.json({ error: t('campaigns.budget_invalid') }, { status: 400 })
    fields.daily_budget = v
  }
  if (body.mode !== undefined) {
    if (!MODES.includes(body.mode as Mode)) return NextResponse.json({ error: t('sync.mode_invalid') }, { status: 400 })
    fields.mode = body.mode as Mode
  }
  if (body.max_daily_budget !== undefined) {
    // null = fără plafon pentru propunerile de creștere a bugetului
    const v = amount(body.max_daily_budget)
    if (v === 'invalid') return NextResponse.json({ error: t('campaigns.budget_invalid') }, { status: 400 })
    fields.max_daily_budget = v
  }
  if (body.campaign_type !== undefined) {
    // Tipul campaniei principale, pentru lansare: „auto" = după conversii, sau Performance Max de la început
    if (!MAIN_TYPES.includes(body.campaign_type as MainType)) return NextResponse.json({ error: t('campaigns.group_type_invalid') }, { status: 400 })
    fields.chosen_type = body.campaign_type as MainType
  }
  if (!Object.keys(fields).length) return NextResponse.json({ error: t('sync.nothing_to_save') }, { status: 400 })

  const supabase = createAdminClient()
  const { data: store, error: storeError } = await readStore(supabase, userId)
  if (storeError) {
    logApiError(ROUTE, 500, 'Eroare la citirea magazinului', { userId, error: storeError.message })
    return NextResponse.json({ error: t('sync.store_read_failed') }, { status: 500 })
  }
  if (!store || !isCommercePlatform(store.platform)) return NextResponse.json({ error: t('sync.platform_unsupported') }, { status: 400 })

  const now = new Date().toISOString()
  const columns = 'daily_budget, mode, max_daily_budget, chosen_type'
  const update = () => supabase.from('ad_campaigns')
    .update({ ...fields, updated_at: now })
    .eq('store_id', store.id).eq('status', 'draft')
    .select(columns)

  let { data: rows, error } = await update()
  if (!error && !rows?.length) {
    // Prima alegere: planul nu are încă ciornă
    const inserted = await supabase.from('ad_campaigns')
      .insert({ user_id: userId, store_id: store.id, currency: store.currency || 'RON', ...fields })
      .select(columns)
    // Două salvări deodată: cealaltă a creat ciorna între timp
    if (inserted.error?.code === '23505') ({ data: rows, error } = await update())
    else ({ data: rows, error } = inserted)
  }
  if (error || !rows?.length) {
    logApiError(ROUTE, 500, 'Eroare la salvarea planului', { userId, error: error?.message ?? 'niciun rând' })
    return NextResponse.json({ error: t('api.save_failed') }, { status: 500 })
  }

  const saved = rows[0]
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v))
  return NextResponse.json({ daily_budget: n(saved.daily_budget), mode: saved.mode, max_daily_budget: n(saved.max_daily_budget), campaign_type: saved.chosen_type })
}
