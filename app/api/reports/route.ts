import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { logApiError } from '@/lib/logger'
import { isCommercePlatform } from '@/lib/commerce/sync'
import { getActiveStore } from '@/lib/stores/active'
import { STORE_PLAN_COLUMNS, type PlanStore } from '@/lib/campaigns/context'
import { todayIn } from '@/lib/campaigns/groups'
import { figureWindows } from '@/lib/campaigns/figures'
import { storeAdsAccount } from '@/lib/google/accounts'
import { offersByItems } from '@/lib/campaigns/plan-store'
import { CAMPAIGN_COLUMNS, parseCampaign } from '@/lib/ads/listing'
import { readAll } from '@/lib/ads/read-all'
import { lastFiguresDay } from '@/lib/ads/schedule'
import { getT } from '@/lib/i18n/server'
import { storeDisplayName } from '@/lib/commerce/platforms'
import { salesSource } from '@/lib/commerce/attribution'
import { localToUtcIso, ROMANIA_TZ } from '@/lib/commerce/time'
import { mergeStoreSales, storeSalesByCampaignDay, storeSalesByItem, storeSalesByOffer, type DaySales } from '@/lib/ads/store-sales'
import type { StoreSales } from '@/lib/ads/optimizer'
import { addDays, daysOf, periodFromParams, readPeriod } from '@/lib/period'

// =============================================
// GET /api/reports?period=today|yesterday|7|30|month|last_month|90|365
//     sau ?period=custom&from=AAAA-LL-ZZ&to=AAAA-LL-ZZ (vechiul ?days=7|30|90 merge mai departe)
// Rapoartele pe perioada aleasă, ca la Prezentarea generală: cheltuiala și
// valoarea din Google Ads (din cronul zilnic și, cât rulează campaniile, din
// citirea din oră în oră), pe zi, campanie, produs și termen de căutare, față
// de tot atâtea zile chiar dinainte; plus vânzările de pe site pe sursă.
// Cifrele Google se opresc la ultima zi citită (o zi necitită nu e o zi fără
// vânzări); căutările vin din trecerea zilnică, pe ultimele 30 de zile.
// Verdictul pe produs e regula pilotului: fără vânzări, sau vânzări sub
// costul reclamei (ROAS sub 1). La campaniile Hontrio, unde Google a numărat
// mai puține vânzări decât magazinul, conversiile și valoarea vin din magazin
// (lib/ads/store-sales.ts), la fel ca la pilot; căutările rămân ale Google.
// =============================================

const ROUTE = '/api/reports'
const TOP_PRODUCTS = 50
const TOP_TERMS = 30

type Sum = { cost: number; clicks: number; impressions: number; conversions: number; value: number }
const ZERO: Sum = { cost: 0, clicks: 0, impressions: 0, conversions: 0, value: 0 }
const add = (a: Sum, r: { cost: unknown; clicks: unknown; impressions?: unknown; conversions: unknown; conversions_value?: unknown; value?: unknown }): Sum => ({
  cost: a.cost + (Number(r.cost) || 0),
  clicks: a.clicks + (Number(r.clicks) || 0),
  impressions: a.impressions + (Number(r.impressions) || 0),
  conversions: a.conversions + (Number(r.conversions) || 0),
  value: a.value + (Number(r.conversions_value ?? r.value) || 0),
})
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }
const round2 = (n: number) => Math.round(n * 100) / 100
const roasOf = (s: Sum) => (s.cost > 0 ? Math.round((s.value / s.cost) * 100) / 100 : null)
const kpi = (s: Sum) => ({ ...s, cost: round2(s.cost), value: round2(s.value), conversions: round2(s.conversions), roas: roasOf(s) })

type MetricRow = { google_campaign_id: string; date: string; campaign_name: string | null; channel_type: string | null; cost: number; clicks: number; impressions: number; conversions: number; conversions_value: number }

export async function GET(request: Request) {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: t('api.unauthorized') }, { status: 401 })
  const userId = session.user.id

  const supabase = createAdminClient()
  const { data: store, error } = await getActiveStore<PlanStore & { ads_synced_at: string | null; ads_sync_error: string | null; ads_today_at: string | null }>(supabase, userId, `${STORE_PLAN_COLUMNS}, ads_synced_at, ads_sync_error, ads_today_at`)
  if (error) {
    logApiError(ROUTE, 500, 'Eroare la citirea magazinului', { userId, error: error.message })
    return NextResponse.json({ error: t('sync.store_read_failed') }, { status: 500 })
  }
  if (!store) return NextResponse.json({ store: null })
  if (!isCommercePlatform(store.platform)) return NextResponse.json({ store: { platform: store.platform, supported: false } })

  // Perioada, pe zilele magazinului; cea a cifrelor Google se oprește la ultima zi citită
  const tz = store.timezone || ROMANIA_TZ
  const period = periodFromParams(new URL(request.url).searchParams, todayIn(tz))
  const adsPeriod = readPeriod(period, lastFiguresDay(store.ads_synced_at, store.ads_today_at, Date.now()))
  const span = adsPeriod ? figureWindows(adsPeriod) : null
  // Cifrele contului ales acum (un cont ales înainte își păstrează rândurile, dar nu se mai arată)
  const customerId = store.google_ads_customer_id

  try {
    const [google, salesRes, campaignsRes, metrics, termsRes] = await Promise.all([
      // Doar contul Google: planul întreg (tot catalogul) nu e necesar pentru rapoarte
      googleAccountOf(supabase, userId, customerId),
      supabase.rpc('commerce_sales_report_range', { p_store_id: store.id, p_from: period.from, p_to: period.to, p_tz: tz, p_daily_from: period.window_from }),
      supabase.from('ad_campaigns').select(CAMPAIGN_COLUMNS).eq('store_id', store.id).not('google_campaign_id', 'is', null),
      adsPeriod && span ? readAll<MetricRow>((a, b) => {
        let q = supabase.from('ad_metrics_daily').select('google_campaign_id, date, campaign_name, channel_type, cost, clicks, impressions, conversions, conversions_value')
          .eq('store_id', store.id).gte('date', span.start).lte('date', adsPeriod.to)
        if (customerId) q = q.eq('customer_id', customerId)
        // O ordine întreagă (zi, campanie): altfel paginile pot repeta sau sări rânduri
        return q.order('date').order('google_campaign_id').range(a, b)
      }) : Promise.resolve([] as MetricRow[]),
      // Toate căutările campaniilor (același termen poate fi în mai multe campanii: se adună mai jos)
      readAll<{ search_term: string; cost: unknown; clicks: unknown; conversions: unknown; conversions_value: unknown; period_end: string | null }>((a, b) =>
        supabase.from('ad_search_terms').select('search_term, cost, clicks, conversions, conversions_value, period_end')
          .eq('store_id', store.id).order('cost', { ascending: false }).order('search_term').order('google_campaign_id').range(a, b)),
    ])
    if (salesRes.error) logApiError(ROUTE, 500, 'Eroare la commerce_sales_report_range', { userId, error: salesRes.error.message })

    const campaignRows = (campaignsRes.data ?? []).map(r => parseCampaign(r as Record<string, unknown>))
    const ours = new Set(campaignRows.map(c => String(c.google_campaign_id)))
    const kindOf = new Map(campaignRows.map(c => [String(c.google_campaign_id), { type: c.type, segment: c.segment }]))

    let adsOut: Record<string, unknown> | null = null
    let storeCounted = false
    if (adsPeriod && span && metrics.length) {
      // Produsele: doar ale campaniilor din contul de acum, adunate pe perioadă în baza de date
      // (migrations/044; înainte se citea fiecare rând zilnic al perioadei, câte 1.000 deodată)
      const accountCampaigns = [...new Set(metrics.map(m => m.google_campaign_id))]
      const { data: productTotals, error: productError } = await supabase.rpc('ad_product_period_totals', {
        p_store_id: store.id, p_from: adsPeriod.from, p_to: adsPeriod.to, p_campaign_ids: customerId ? accountCampaigns : null,
      })
      if (productError) logApiError(ROUTE, 500, 'Eroare la ad_product_period_totals', { userId, error: productError.message })
      const productRows = ((productTotals ?? []) as { item_id: string; cost: unknown; clicks: unknown; impressions: unknown; conversions: unknown; conversions_value: unknown }[])
        .map(r => ({ item_id: r.item_id, cost: num(r.cost), clicks: num(r.clicks), impressions: num(r.impressions), conversions: num(r.conversions), conversions_value: num(r.conversions_value) }))

      // Comenzile din magazin aduse de campaniile Hontrio, pe zi și pe produs (nu și la Gomag, fără sursa comenzii)
      let storeDays = new Map<string, DaySales>()
      let storeItems = new Map<string, StoreSales>()
      if (ours.size && salesSource(store.platform) === 'store_orders') {
        try {
          storeDays = await storeSalesByCampaignDay(supabase, store.id, tz, span.start, adsPeriod.to)
          if (storeDays.size) {
            const byOffer = await storeSalesByOffer(supabase, store.id, localToUtcIso(`${adsPeriod.from} 00:00:00`, tz) ?? `${adsPeriod.from}T00:00:00Z`,
              localToUtcIso(`${addDays(adsPeriod.to, 1)} 00:00:00`, tz) ?? `${addDays(adsPeriod.to, 1)}T00:00:00Z`, [...ours])
            storeItems = await storeSalesByItem(supabase, store.id, byOffer)
          }
        } catch (err) {
          logApiError(ROUTE, 500, 'Eroare la citirea comenzilor din campanii', { userId, error: err instanceof Error ? err.message : String(err) })
        }
      }
      const nameOf = new Map(metrics.map(m => [m.google_campaign_id, { campaign_name: m.campaign_name, channel_type: m.channel_type }]))
      // Valoarea stă doar în `value`: vânzările din magazin o înlocuiesc acolo, iar `conversions_value` (a Google)
      // ar trece înaintea ei la adunare
      const merged = mergeStoreSales(
        metrics.map(({ conversions_value: googleValue, ...m }) => ({ ...m, cost: num(m.cost), clicks: num(m.clicks), impressions: num(m.impressions), conversions: num(m.conversions), value: num(googleValue) })),
        [...ours], span.windows, storeDays,
        (id, date) => {
          const c = campaignRows.find(x => String(x.google_campaign_id) === id)
          return {
            google_campaign_id: id, date, cost: 0, clicks: 0, impressions: 0, conversions: 0, value: 0,
            campaign_name: nameOf.get(id)?.campaign_name ?? c?.name ?? id,
            channel_type: nameOf.get(id)?.channel_type ?? (c?.type === 'performance_max' ? 'PERFORMANCE_MAX' : 'SHOPPING'),
          }
        },
      )

      // ── Google Ads: perioada, cea de dinainte, pe zi (graficul) și pe campanie ──
      let total = ZERO
      let previous = ZERO
      let hontrio = ZERO
      const byDay = new Map<string, Sum>()
      const byCampaign = new Map<string, Sum & { name: string; channel: string }>()
      for (const m of merged.rows) {
        byDay.set(m.date, add(byDay.get(m.date) ?? ZERO, m))
        if (m.date < adsPeriod.from) {
          if (m.date >= adsPeriod.prev_from) previous = add(previous, m)
          continue
        }
        total = add(total, m)
        if (ours.has(m.google_campaign_id)) hontrio = add(hontrio, m)
        const prev = byCampaign.get(m.google_campaign_id)
        byCampaign.set(m.google_campaign_id, { ...add(prev ?? ZERO, m), name: m.campaign_name || m.google_campaign_id, channel: m.channel_type || 'UNKNOWN' })
      }
      const byItem = new Map<string, Sum>()
      for (const r of productRows) byItem.set(r.item_id, add(byItem.get(r.item_id) ?? ZERO, r))
      // Pe produs, comenzile din magazin când sunt mai multe decât conversiile Google (ca pilotul)
      let productsFromStore = false
      for (const [item, g] of byItem) {
        const st = storeItems.get(item.trim().toLowerCase())
        if (!st || (st.orders <= g.conversions && st.value <= g.value)) continue
        productsFromStore = true
        byItem.set(item, { ...g, conversions: Math.max(g.conversions, st.orders), value: Math.max(g.value, st.value) })
      }
      // Doar produsele cu clicuri, cheltuială sau vânzări: într-o perioadă scurtă, cele doar afișate ar umple lista
      const top = [...byItem.entries()].filter(([, s]) => s.clicks > 0 || s.cost > 0 || s.conversions > 0)
        .sort((a, b) => b[1].cost - a[1].cost).slice(0, TOP_PRODUCTS)
      // Produsele: legate de ofertele magazinului prin ID-ul din Merchant Center (doar cele din listă)
      const { offers, error: offersError } = await offersByItems(supabase, store.id, top.map(([item]) => item))
      if (offersError) logApiError(ROUTE, 500, 'Eroare la numele produselor', { userId, error: offersError })
      const products = top.map(([item, s]) => {
        const o = offers.get(item.trim().toLowerCase())
        const roas = roasOf(s)
        return {
          item_id: item,
          offer_id: o?.offer_id ?? null,
          title: o ? (o.variant_title ? `${o.title} · ${o.variant_title}` : o.title) : item,
          image_url: o?.image_url ?? null,
          cost: round2(s.cost), clicks: s.clicks, conversions: round2(s.conversions), value: round2(s.value), roas,
          // Ca pilotul: fără vânzări, sau vânzări sub costul reclamei
          verdict: s.conversions === 0 ? (s.cost > 0 ? 'no_sales' : 'none') : roas !== null && roas < 1 ? 'below_cost' : 'sells',
        }
      })
      // Căutările, pe termen: același termen din mai multe campanii e o singură căutare
      const byTerm = new Map<string, Sum>()
      for (const r of termsRes) byTerm.set(r.search_term, add(byTerm.get(r.search_term) ?? ZERO, r))
      const terms = [...byTerm].sort((a, b) => b[1].cost - a[1].cost || a[0].localeCompare(b[0])).slice(0, TOP_TERMS)
      adsOut = {
        total: kpi(total),
        previous: kpi(previous),
        hontrio: ours.size ? kpi(hontrio) : null,
        // Fiecare zi citită (perioada dinainte și graficul), și cele fără cifre
        daily: daysOf(span.start, adsPeriod.to).map(date => {
          const s = byDay.get(date) ?? ZERO
          return { date, cost: round2(s.cost), value: round2(s.value), conversions: round2(s.conversions) }
        }),
        campaigns: [...byCampaign.entries()].sort((a, b) => b[1].cost - a[1].cost).map(([id, s]) => ({
          id, name: s.name, channel: s.channel, hontrio: ours.has(id), kind: kindOf.get(id) ?? null,
          cost: round2(s.cost), clicks: s.clicks, conversions: round2(s.conversions), value: round2(s.value), roas: roasOf(s),
        })),
        products,
        search_terms: terms.map(([term, s]) => ({ term, cost: round2(s.cost), clicks: s.clicks, conversions: round2(s.conversions), value: round2(s.value) })),
        // Căutările nu țin de perioada aleasă: ultimele 30 de zile ale trecerii zilnice
        terms_to: termsRes[0]?.period_end ?? null,
      }
      storeCounted = merged.used || productsFromStore
    }

    return NextResponse.json({
      store: { platform: store.platform, supported: true, store_name: storeDisplayName(store), currency: store.currency || 'RON' },
      // Gomag nu dă sursa comenzii: vânzările aduse de Hontrio se văd din conversiile Google Ads (ads.hontrio)
      sales_source: salesSource(store.platform),
      period,
      // Perioada cifrelor Google: până la ultima zi citită; null = nicio zi a perioadei nu e citită încă
      ads_period: adsPeriod,
      // Când s-au citit cifrele de azi, dacă perioada se termină azi (citirea din oră în oră)
      live_at: adsPeriod && store.ads_today_at && store.ads_today_at.slice(0, 10) === adsPeriod.to ? store.ads_today_at : null,
      google: {
        connected: google.connected,
        account: google.account ? { id: google.account.customer_id, name: google.account.descriptive_name } : null,
        // Prima citire a contului nu s-a încheiat încă (null) sau ultima n-a reușit (sync_error): cifrele vin
        synced_at: store.ads_synced_at,
        sync_error: store.ads_sync_error,
      },
      ads: adsOut,
      sales: salesRes.data ?? null,
      // Cifrele de vânzări au luat comenzile din magazin acolo unde Google a numărat mai puține
      store_counted: storeCounted,
    })
  } catch (err) {
    logApiError(ROUTE, 500, 'Eroare la citirea rapoartelor', { userId, error: err instanceof Error ? err.message : String(err) })
    return NextResponse.json({ error: t('reports.load_error') }, { status: 500 })
  }
}

/** Contul Google al magazinului, ca în planul campaniei: legătura Google activă și contul ales, dacă e încă al omului. */
async function googleAccountOf(supabase: ReturnType<typeof createAdminClient>, userId: string, customerId: string | null) {
  const { data } = await supabase.from('google_connections').select('status').eq('user_id', userId).maybeSingle()
  const connected = data?.status === 'active'
  return { connected, account: connected ? await storeAdsAccount(supabase, userId, customerId) : null }
}
