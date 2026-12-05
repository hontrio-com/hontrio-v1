import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { logApiError } from '@/lib/logger'
import { storeSetup } from '@/lib/commerce/setup'
import { getActiveStore } from '@/lib/stores/active'
import { STORE_PLAN_COLUMNS, type PlanStore } from '@/lib/campaigns/context'
import { todayIn } from '@/lib/campaigns/groups'
import { storeAdsAccount } from '@/lib/google/accounts'
import { readAllSoft } from '@/lib/ads/read-all'
import { getT } from '@/lib/i18n/server'
import { storeDisplayName } from '@/lib/commerce/platforms'
import { resolvePeriod, type Period } from '@/lib/period'
import { refreshIfStale } from '@/lib/commerce/refresh'

type StoreRow = PlanStore & {
  sync_status: string | null; last_error: string | null; products_count: number | null; orders_count: number | null
  sync_failures: number | null; next_sync_at: string | null
}

// =============================================
// GET /api/overview?period=today|yesterday|7|30|month|last_month|90|365
//     sau ?period=custom&from=AAAA-LL-ZZ&to=AAAA-LL-ZZ (vechiul ?days=7|30|90|365 merge mai departe)
// Prezentarea generală: cât e de gata contul pentru campanii și ce vinde
// magazinul pe site în perioada aleasă, comparată cu tot atâtea zile chiar
// dinainte, din modelul comun. Zilele sunt ale fusului magazinului
// (lib/dashboard/period.ts). Pe zi vin și zilele dinaintea unei perioade
// scurte, pentru barele cardurilor. `store.last_error` e un mesaj salvat ca
// cheie de traducere (translateStored).
// =============================================

const ROUTE = '/api/overview'
const TOP_PRODUSE = 5

type AdsSum = { cost: number; value: number; conversions: number }
const round2 = (n: number) => Math.round(n * 100) / 100
const rounded = (s: AdsSum): AdsSum => ({ cost: round2(s.cost), value: round2(s.value), conversions: Math.round(s.conversions * 10) / 10 })

export async function GET(request: Request) {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: (await getT())('api.unauthorized') }, { status: 401 })
  const userId = session.user.id
  const params = new URL(request.url).searchParams

  const supabase = createAdminClient()
  const [storeRes, googleRes] = await Promise.all([
    getActiveStore<StoreRow>(supabase, userId,
      `${STORE_PLAN_COLUMNS}, sync_status, last_error, products_count, orders_count, sync_failures, next_sync_at`),
    supabase.from('google_connections').select('status, google_email').eq('user_id', userId).maybeSingle(),
  ])
  if (storeRes.error) {
    logApiError(ROUTE, 500, 'Eroare la citirea magazinului', { userId, error: storeRes.error.message })
    return NextResponse.json({ error: (await getT())('sync.store_read_failed') }, { status: 500 })
  }

  const store = storeRes.data
  const setup = store ? storeSetup(store) : null
  const supported = !!setup
  // Magazinul liniștit e întrebat rar: când omul deschide Hontrio, se citește în fundal
  if (store && supported) refreshIfStale(store)

  let period: Period | null = null
  let overview: Record<string, unknown> | null = null
  let topProducts: unknown[] = []
  // Cifrele din Google Ads ale perioadei (din cronul zilnic și, cât rulează campaniile, din citirea din oră în oră)
  let googleAds: (AdsSum & { roas: number | null }) | null = null
  let adsPrevious: AdsSum | null = null
  let adsDaily: (AdsSum & { date: string })[] = []
  const googleConnected = googleRes.data?.status === 'active'
  // Contul Google Ads e al magazinului (fiecare magazin își alege contul)
  const account = googleConnected && store ? await storeAdsAccount(supabase, userId, store.google_ads_customer_id) : null

  if (store && setup) {
    const tz = store.timezone || 'Europe/Bucharest'
    const p = resolvePeriod(params.get('period') ?? params.get('days'), todayIn(tz), params.get('from'), params.get('to'))
    period = p
    const readFrom = p.prev_from < p.window_from ? p.prev_from : p.window_from
    const customerId = store.google_ads_customer_id

    const [ovRes, adsRes] = await Promise.all([
      supabase.rpc('commerce_overview_range', {
        p_store_id: store.id, p_from: p.from, p_to: p.to, p_tz: tz, p_daily_from: p.window_from, p_top: TOP_PRODUSE,
      }),
      // Ordinea întreagă (zi, campanie) ține paginile stabile: niciun rând numărat de două ori sau sărit
      readAllSoft<{ date: string; cost: unknown; conversions: unknown; conversions_value: unknown }>((a, b) => {
        let q = supabase.from('ad_metrics_daily').select('date, cost, conversions, conversions_value')
          .eq('store_id', store.id).gte('date', readFrom).lte('date', p.to)
        // Doar contul ales acum: un cont ales înainte își păstrează rândurile, dar nu se mai arată (ca în Rapoarte)
        if (customerId) q = q.eq('customer_id', customerId)
        return q.order('date').order('google_campaign_id').range(a, b)
      }),
    ])
    if (ovRes.error) logApiError(ROUTE, 500, 'Eroare la commerce_overview_range', { userId, error: ovRes.error.message })
    if (adsRes.error) logApiError(ROUTE, 500, 'Eroare la citirea cifrelor Google Ads', { userId, error: adsRes.error })

    // Ce a cheltuit și ce a adus Google Ads: în perioadă, în cea dinainte și pe fiecare zi a barelor
    const cur: AdsSum = { cost: 0, value: 0, conversions: 0 }
    const prev: AdsSum = { cost: 0, value: 0, conversions: 0 }
    const byDay = new Map<string, AdsSum>()
    const add = (into: AdsSum, x: AdsSum) => { into.cost += x.cost; into.value += x.value; into.conversions += x.conversions }
    for (const r of adsRes.data) {
      const date = String(r.date).slice(0, 10)
      const x = { cost: Number(r.cost) || 0, value: Number(r.conversions_value) || 0, conversions: Number(r.conversions) || 0 }
      if (date >= p.from && date <= p.to) add(cur, x)
      else if (date >= p.prev_from && date <= p.prev_to) add(prev, x)
      if (date >= p.window_from) {
        const d = byDay.get(date) ?? { cost: 0, value: 0, conversions: 0 }
        add(d, x)
        byDay.set(date, d)
      }
    }
    if (cur.cost > 0 || cur.value > 0) {
      googleAds = { ...rounded(cur), roas: cur.cost > 0 ? Math.round((cur.value / cur.cost) * 100) / 100 : null }
    }
    adsPrevious = rounded(prev)
    adsDaily = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, s]) => ({ date, ...rounded(s) }))

    const ov = ovRes.data as { current: unknown; previous: unknown; daily: unknown; sources: unknown; top?: unknown } | null
    // Perioada de dinainte trece de cele 400 de zile păstrate: fără comparație (vezi lib/period)
    if (ov) overview = { current: ov.current, previous: p.compare ? ov.previous : null, daily: ov.daily, sources: ov.sources }

    const top = (Array.isArray(ov?.top) ? ov.top : []) as { offer_id: string; units: number; revenue: number }[]
    if (top.length) {
      const { data: offers } = await supabase.from('commerce_offers')
        .select('offer_id, title, product_name, variant_title, image_url, price')
        .eq('store_id', store.id)
        .in('offer_id', top.map(t => t.offer_id))
      const byId = new Map((offers ?? []).map(o => [o.offer_id as string, o]))
      topProducts = top.map(t => {
        const o = byId.get(t.offer_id)
        return {
          offer_id: t.offer_id,
          title: o?.product_name || o?.title || t.offer_id,
          variant_title: o?.variant_title ?? null,
          image_url: o?.image_url ?? null,
          price: o ? Number(o.price) : null,
          units: Number(t.units) || 0,
          revenue: Number(t.revenue) || 0,
        }
      })
    }
  }

  // Pașii până la prima campanie, în ordinea în care se fac
  const checklist = [
    { id: 'store', done: !!store && supported && store.connection_status === 'active', href: '/settings?tab=integrations', external: false },
    { id: 'google_ads', done: googleConnected, href: '/settings?tab=integrations&open=google_ads', external: false },
    { id: 'ads_account', done: !!account, href: '/settings?tab=integrations&open=google_ads', external: false },
    // „De verificat" (un plugin pe care Hontrio nu-l poate întreba) trece, dar se spune
    ...(['merchant', 'conversion'] as const).map(id => {
      const step = setup?.[id]
      return {
        id, done: !!step && step.status !== 'missing', unverified: step?.status === 'unverified',
        variant: setup?.platform ?? null, via: step?.via ?? null,
        href: step?.href ?? '/settings?tab=integrations', external: !!step,
      }
    }),
  ]

  return NextResponse.json({
    days: period?.days ?? 30,
    period,
    store: store ? {
      id: store.id,
      platform: store.platform,
      platform_name: setup?.platformName ?? store.platform,
      store_name: storeDisplayName(store),
      store_url: store.store_url,
      currency: store.currency || 'RON',
      timezone: store.timezone || 'Europe/Bucharest',
      connection_status: store.connection_status,
      sync_status: store.sync_status,
      last_sync_at: store.last_sync_at,
      last_error: store.last_error,
      offers_count: store.products_count ?? 0,
      orders_count: store.orders_count ?? 0,
      supported,
    } : null,
    google: {
      connected: googleConnected,
      status: googleRes.data?.status ?? null,
      account: account ? { id: account.customer_id, name: account.descriptive_name, currency: account.currency_code } : null,
    },
    checklist,
    ads: googleAds,
    ads_previous: adsPrevious,
    ads_daily: adsDaily,
    overview,
    top_products: topProducts,
  })
}
