import { createAdminClient } from '@/lib/supabase/admin'
import type { OrderTotals } from '@/lib/ads/economics'
import type { MerchantIssue } from '@/lib/merchant/match'

// =============================================
// Datele magazinului din care se socotesc recomandările și planul de
// campanie: toate ofertele, vânzările de pe site pe ofertă și cifrele
// comenzilor din ultimele 90 de zile.
// =============================================

type Supabase = ReturnType<typeof createAdminClient>

export type AdsMode = 'auto' | 'include' | 'exclude'

export type Offer = {
  offer_id: string
  title: string
  product_name: string | null
  variant_title: string | null
  image_url: string | null
  /** Categoria din magazin (la WooCommerce, prima; la Shopify, tipul produsului). */
  category: string | null
  price: number
  /** Prețul de dinainte de reducere, când produsul e la reducere. */
  compare_at_price: number | null
  available: boolean
  stock: number | null
  gtin: string | null
  mpn: string | null
  brand: string | null
  google_status: string | null
  ads_mode: AdsMode
  /** ID-ul ofertei în Merchant Center (la Edinio e chiar offer_id). */
  merchant_offer_id: string | null
  /** Problemele raportate de Merchant Center pentru reclamele Shopping. */
  merchant_issues: MerchantIssue[] | null
  /** Scoasă din campanii de pilot, după cifrele din Google Ads. */
  ads_auto_reason: 'no_sales' | 'unprofitable' | null
  /**
   * Ce a hotărât ultima socotire a planului (lib/campaigns/plan-store.ts): motivul (`included` = intră în campania
   * principală), grupa și ID-ul din Merchant Center. Din ele, paginile cer ofertele pe pagini, din baza de date.
   */
  plan_reason?: string | null
  plan_group?: string | null
  plan_item_id?: string | null
}

export type Sales = Map<string, { units: number; revenue: number; orders?: number }>

/** Cifrele Google pe produs (ID-ul din Merchant Center, cu litere mici), din toate campaniile Shopping și PMax. */
export type ProductTotals = Map<string, { cost: number; clicks: number; conversions: number; value: number }>

export type AdsData = {
  offers: Offer[]
  sales90: Sales
  orders90: OrderTotals
  /** Comenzile aduse de Google Ads (gclid sau UTM), în aceleași 90 de zile. */
  googleAds90: { orders: number; total: number }
  /** La fel, pe ultimele 30 de zile: treapta campaniei când auditul Google lipsește. */
  googleAds30: { orders: number; total: number }
  /** Vânzările aduse de Google Ads în 30 de zile, pe ofertă: conversiile unei grupe înainte să ruleze. */
  googleSales30: Sales
  /** Ce a raportat Google pe produs în 30 de zile; gol până la prima trecere a pilotului. */
  products30: ProductTotals
}

export const SALES_DAYS = 90
const PAGE = 1000
/** Câte pagini de oferte se citesc deodată (fără să încarce baza de date peste măsură). */
const PARALLEL = 6
const OFFER_COLUMNS = 'offer_id, title, product_name, variant_title, image_url, category, price, compare_at_price, available, stock, gtin, mpn, brand, google_status, ads_mode, merchant_offer_id, merchant_issues, ads_auto_reason, plan_reason, plan_group, plan_item_id'

/**
 * Citește tot. Fără oferte nu se poate socoti nimic, deci `data` e null; fără
 * vânzări sau comenzi se merge mai departe pe zero. Erorile le scrie apelantul.
 */
export async function loadAdsData(supabase: Supabase, storeId: string): Promise<{ data: AdsData | null; errors: string[] }> {
  const errors: string[] = []

  // Paginile se citesc pe chei (offer_id după ultima cheie citită), direct din index. Cu OFFSET, pagina a 45-a a unui
  // catalog de 44.000 de oferte trecea întâi prin toate cele de dinainte (4 s, față de 0,1 s), iar o citire întreagă
  // ținea baza de date ocupată zeci de secunde și încetinea toate paginile. Cheile de început ale paginilor vin dintr-o
  // singură cerere (migrations/059), deci paginile se citesc tot câte PARALLEL deodată
  async function readOffers(): Promise<Offer[] | null> {
    const pageOf = (after: string | null, upTo: string | null) => {
      let q = supabase.from('commerce_offers').select(OFFER_COLUMNS).eq('store_id', storeId)
      if (after !== null) q = q.gt('offer_id', after)
      if (upTo !== null) q = q.lte('offer_id', upTo)
      return q.order('offer_id', { ascending: true }).limit(PAGE)
    }
    // Intervalul (after, upTo]: o pagină, mai multe doar dacă o sincronizare a adăugat oferte între timp
    async function readRange(after: string | null, upTo: string | null): Promise<Offer[]> {
      const rows: Offer[] = []
      for (let from = after; ;) {
        const { data, error } = await pageOf(from, upTo)
        if (error) throw new Error(`commerce_offers: ${error.message}`)
        const page = (data ?? []) as unknown as Offer[]
        rows.push(...page)
        const last = page.length ? page[page.length - 1].offer_id : null
        if (page.length < PAGE || last === upTo) return rows
        from = last
      }
    }
    // Fără chei (funcția a căzut): un singur interval, citit pagină cu pagină, tot pe chei
    const bounds = await supabase.rpc('offer_page_bounds', { p_store_id: storeId, p_every: PAGE })
    const keys = !bounds.error && Array.isArray(bounds.data) ? (bounds.data as string[]) : []
    const ranges = [...keys, null].map((upTo, i) => [i === 0 ? null : keys[i - 1], upTo] as const)
    const pages: Offer[][] = []
    try {
      for (let i = 0; i < ranges.length; i += PARALLEL) {
        pages.push(...await Promise.all(ranges.slice(i, i + PARALLEL).map(([after, upTo]) => readRange(after, upTo))))
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err))
      return null
    }

    // Intervalele nu se suprapun; o ofertă scrisă din nou în timpul citirii tot nu trece de două ori
    const seen = new Set<string>()
    const all: Offer[] = []
    for (const o of pages.flat()) {
      if (seen.has(o.offer_id)) continue
      seen.add(o.offer_id)
      all.push({
        ...o,
        price: Number(o.price),
        compare_at_price: o.compare_at_price === null ? null : Number(o.compare_at_price),
      })
    }
    return all
  }

  const since = new Date(Date.now() - SALES_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const since30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
  // Vânzările pe ofertă, comenzile din Google și cifrele pe produs, dintr-o singură cerere (migrations/045):
  // înainte, fiecare pagină de 1.000 de rânduri refăcea toată adunarea
  const [offers, aggRes, econRes, econ30Res] = await Promise.all([
    readOffers(),
    supabase.rpc('plan_aggregates', { p_store_id: storeId, p_since: since, p_since30: since30, p_day30: since30.slice(0, 10) }),
    supabase.rpc('commerce_order_economics', { p_store_id: storeId, p_since: since }),
    supabase.rpc('commerce_order_economics', { p_store_id: storeId, p_since: since30 }),
  ])
  const agg = (aggRes.data ?? {}) as { sales?: unknown[]; google?: unknown[]; products?: unknown[] }
  if (aggRes.error) errors.push(`plan_aggregates: ${aggRes.error.message}`)
  if (econRes.error) errors.push(`commerce_order_economics: ${econRes.error.message}`)
  if (econ30Res.error) errors.push(`commerce_order_economics (30): ${econ30Res.error.message}`)
  const salesRes = { data: agg.sales ?? [] }
  const google30Res = { data: agg.google ?? [] }
  const productsRes = { data: agg.products ?? [] }
  if (!offers) return { data: null, errors }

  type SalesRow = { offer_id: string; units: number; revenue: number; orders: number }
  const salesOf = (rows: unknown): Sales => new Map(((rows ?? []) as SalesRow[])
    .map(s => [s.offer_id, { units: Number(s.units) || 0, revenue: Number(s.revenue) || 0, orders: Number(s.orders) || 0 }]))
  const sales90 = salesOf(salesRes.data)
  const products30: ProductTotals = new Map(
    ((productsRes.data ?? []) as { item_id: string; cost: number; clicks: number; conversions: number; conversions_value: number }[])
      .map(r => [r.item_id.toLowerCase(), { cost: Number(r.cost) || 0, clicks: Number(r.clicks) || 0, conversions: Number(r.conversions) || 0, value: Number(r.conversions_value) || 0 }]),
  )
  const e = (econRes.data ?? {}) as Record<string, number | undefined>
  const n = (k: string) => Number(e[k]) || 0
  const e30 = (econ30Res.data ?? {}) as Record<string, number | undefined>

  return {
    data: {
      offers,
      sales90,
      orders90: { orders: n('orders'), total: n('total'), items: n('items'), discount: n('discount'), tax: n('tax') },
      googleAds90: { orders: n('google_ads_orders'), total: n('google_ads_total') },
      googleAds30: { orders: Number(e30.google_ads_orders) || 0, total: Number(e30.google_ads_total) || 0 },
      googleSales30: salesOf(google30Res.data),
      products30,
    },
    errors,
  }
}
