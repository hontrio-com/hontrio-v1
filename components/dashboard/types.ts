import type { Period } from '@/lib/dashboard/period'

// =============================================
// Ce primește Dashboard-ul de la GET /api/overview.
// =============================================

export type Totals = { revenue: number; orders: number; google_ads_orders: number; google_ads_revenue: number }

/** O zi de vânzări pe site, cu partea venită din Google Ads. */
export type DayTotals = { day: string; revenue: number; orders: number; google_ads_revenue: number; google_ads_orders: number }

export type Overview = {
  current: Totals
  previous: Totals
  /** De la începutul barelor (`period.window_from`) până la capătul perioadei; zilele fără vânzări lipsesc. */
  daily: DayTotals[]
  sources: { source: string; orders: number; revenue: number }[]
}

export type StoreInfo = {
  id: string; platform: string; platform_name: string; store_name: string | null; store_url: string; currency: string; timezone: string
  connection_status: string | null; sync_status: string | null; last_sync_at: string | null; last_error: string | null
  offers_count: number; orders_count: number; supported: boolean
}

export type TopProduct = {
  offer_id: string; title: string; variant_title: string | null; image_url: string | null
  price: number | null; units: number; revenue: number
}

export type AdsSum = { cost: number; value: number; conversions: number }

export type OverviewData = {
  days: number
  /** Zilele perioadei alese, cele cu care se compară și de unde încep barele (null fără magazin). */
  period: Period | null
  store: StoreInfo | null
  google: { connected: boolean; status: string | null; account: { id: string; name: string | null; currency: string | null } | null }
  /** `unverified`: un plugin pe care Hontrio nu-l poate întreba (se verifică la lansare); `variant`: platforma. */
  checklist: { id: string; done: boolean; href: string; external: boolean; unverified?: boolean; variant?: string | null; via?: string | null }[]
  /** Cifrele din Google Ads ale perioadei (null = nicio cheltuială încă). */
  ads: (AdsSum & { roas: number | null }) | null
  /** Cifrele din Google Ads ale perioadei dinainte. */
  ads_previous: AdsSum | null
  /** Pe zi, de la începutul barelor; zilele fără cifre lipsesc. */
  ads_daily: (AdsSum & { date: string })[]
  overview: Overview | null
  top_products: TopProduct[]
}
