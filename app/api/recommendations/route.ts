import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { logApiError } from '@/lib/logger'
import { isCommercePlatform } from '@/lib/commerce/sync'
import { getActiveStore } from '@/lib/stores/active'
import { buildRecommendations, CSS_COUNTRIES } from '@/lib/recommendations/engine'
import { loadPlanContext, STORE_PLAN_COLUMNS, statusesKnown, type PlanStore } from '@/lib/campaigns/context'
import { merchantIdForStore, type BestSellerRow, type PriceCompetitivenessRow, type PriceInsightRow } from '@/lib/merchant/sync'
import { getT } from '@/lib/i18n/server'
import { storeDisplayName } from '@/lib/commerce/platforms'
import { campaignSalesCheck } from '@/lib/ads/campaign-sales'
import { planInputsKey, readPlanCache, writePlanCache } from '@/lib/campaigns/plan-cache'

// =============================================
// GET /api/recommendations
// Recomandările magazinului, calculate acum din modelul comun: setările care
// blochează campaniile, contul Google Ads (auditul), ofertele care nu pot rula
// la Google, stocul și piața (rapoartele din Merchant Center). Se socotesc doar
// când s-a schimbat ceva din ce folosesc (lib/campaigns/plan-cache).
// =============================================

const ROUTE = '/api/recommendations'

export async function GET() {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: t('api.unauthorized') }, { status: 401 })
  const userId = session.user.id

  const supabase = createAdminClient()
  const storeRes = await getActiveStore<PlanStore>(supabase, userId, STORE_PLAN_COLUMNS)
  if (storeRes.error) {
    logApiError(ROUTE, 500, 'Eroare la citirea magazinului', { userId, error: storeRes.error.message })
    return NextResponse.json({ error: t('sync.store_read_failed') }, { status: 500 })
  }
  const store = storeRes.data
  if (!store) return NextResponse.json({ store: null, recommendations: [] })
  if (!isCommercePlatform(store.platform)) {
    return NextResponse.json({ store: { platform: store.platform, supported: false }, recommendations: [] })
  }

  // Cheia intrărilor se citește înainte de calcul: un rezultat socotit pe date schimbate între timp nu trece drept proaspăt
  const key = await planInputsKey(supabase, store.id, store.timezone)
  const cached = await readPlanCache<{ store: Record<string, unknown>; recommendations: unknown[] }>(supabase, store.id, 'recommendations', key)
  // Ultima sincronizare se schimbă la fiecare trecere, fără ca recomandările să se schimbe
  if (cached) return NextResponse.json({ ...cached, store: { ...cached.store, last_sync_at: store.last_sync_at } })
  let failed = false

  const [{ context, errors }, insightsRes, campaignSales] = await Promise.all([
    loadPlanContext(supabase, userId, store),
    supabase.from('merchant_insights').select('kind, rows').eq('store_id', store.id),
    campaignSalesCheck(supabase, store).catch(err => {
      logApiError(ROUTE, 500, 'Eroare la citirea vânzărilor din campanii', { userId, error: err instanceof Error ? err.message : String(err) })
      failed = true
      return null
    }),
  ])
  for (const error of errors) logApiError(ROUTE, 500, 'Eroare la citirea datelor magazinului', { userId, error })
  if (!context) return NextResponse.json({ error: t('sync.products_read_failed') }, { status: 500 })

  const rows = (kind: string) => ((insightsRes.data ?? []).find(r => r.kind === kind)?.rows ?? []) as unknown[]
  const country = (context.setup.feed.country || store.country || '').toUpperCase()

  const recommendations = buildRecommendations({
    store: { connection_status: store.connection_status },
    setup: context.setup,
    google: { connected: context.googleConnected, account_selected: !!context.account },
    offers: context.data.offers,
    sales90: context.data.sales90,
    orders90: context.data.orders90,
    audit: context.audit?.result ?? null,
    campaign_sales: context.googleConnected && context.account ? campaignSales : null,
    merchant: {
      id: merchantIdForStore(store, context.audit?.result?.merchant_id ?? null),
      from_merchant: store.platform !== 'edinio' && statusesKnown(context.setup, store),
      css_region: CSS_COUNTRIES.has(country),
    },
    insights: {
      price_competitiveness: rows('price_competitiveness') as PriceCompetitivenessRow[],
      price_insights: rows('price_insights') as PriceInsightRow[],
      best_sellers: rows('best_sellers') as BestSellerRow[],
    },
  })

  const body = {
    store: {
      platform: store.platform,
      supported: true,
      store_name: storeDisplayName(store),
      currency: store.currency || 'RON',
      last_sync_at: store.last_sync_at,
      // Fără vânzări în ultimele 90 de zile, recomandările de stoc n-au pe ce se sprijini
      has_recent_sales: context.data.sales90.size > 0,
    },
    recommendations,
  }
  // Un rezultat socotit cu o citire eșuată nu se păstrează
  if (!errors.length && !failed && !insightsRes.error) await writePlanCache(supabase, store.id, 'recommendations', key, body)
  return NextResponse.json(body)
}
