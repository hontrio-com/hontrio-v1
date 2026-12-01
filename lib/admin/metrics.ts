import type { createAdminClient } from '@/lib/supabase/admin'
import { storeSetup } from '@/lib/commerce/setup'
import { monthlyFee } from '@/lib/pricing'
import { todayRo } from '@/lib/billing/schedule'
import { readAll } from '@/lib/ads/read-all'
import { storeSales } from './accounts'
import { addMoney, type Money } from './money'

// =============================================
// Cifrele paginii Statistici (prioritatea 3 a panoului):
// - creșterea: înscrieri pe săptămână, utilizatori activi (azi, 7 și 30 de
//   zile, din user_active_days, care se adună de la 1 decembrie 2026);
// - pâlnia de activare, pe o cohortă de înscriere aleasă;
// - retenția pe cohorte (luna înscrierii și lunile de după);
// - conturile pierdute (șterse, din account_deletions, și adormite);
// - venitul după grila de prețuri: vânzările aduse de Hontrio și taxa pe care
//   ai factura-o (fiecare magazin, fiecare lună), plus proiecția lunii;
// - reclamele, doar agregate pe platformă și doar cu cel puțin 3 magazine în
//   spate (altfel cifra ar fi a unui singur client).
// =============================================

type Supabase = ReturnType<typeof createAdminClient>

export const FUNNEL_STEPS = ['signed_up', 'verified', 'store', 'google', 'ads_account', 'merchant', 'conversion', 'campaign', 'sale'] as const
export type FunnelStep = typeof FUNNEL_STEPS[number]
export type Cohort = 'all' | 'd30' | 'd90'
/** Sub atâtea magazine, cifrele de reclame nu se arată (ar fi ale unui client anume). */
export const MIN_ADS_STORES = 3

export type Metrics = {
  totals: { users: number; verified: number; stores: number; google: number; campaigns_live: number }
  active: { d1: number; d7: number; d30: number; since: string }
  dau: { day: string; users: number }[]
  signups: { week: string; count: number }[]
  funnel: { step: FunnelStep; count: number }[]
  cohorts: { month: string; users: number; store: number; campaign: number; retention: (number | null)[] }[]
  churn: { deleted_30d: number; deleted_90d: number; deleted_total: number; deleted_after_campaigns_90d: number; dormant: number; stores_revoked: number }
  revenue: { months: { month: string; orders: number; sales: Money; fees: Money; paying: number }[]; projection: { sales: Money; fees: Money } } | null
  ads: { months: { month: string; currency: string; spend: number; value: number; conversions: number; clicks: number; roas: number | null }[]; hidden: boolean } | null
}

const DAY = 86_400_000
/** Ziua de la care se adună zilele de activitate (migrations/049). */
export const ACTIVITY_SINCE = '2026-12-01'

const iso = (ms: number) => new Date(ms).toISOString()
const monthKey = (d: string) => d.slice(0, 7)
/** Prima zi a săptămânii (luni), pentru o dată ISO. */
function weekStart(isoDate: string): string {
  const d = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`)
  const offset = (d.getUTCDay() + 6) % 7
  return new Date(d.getTime() - offset * DAY).toISOString().slice(0, 10)
}
/** Luni întregi între două luni „AAAA-LL”. */
function monthsBetween(a: string, b: string): number {
  const [ya, ma] = a.split('-').map(Number)
  const [yb, mb] = b.split('-').map(Number)
  return (yb - ya) * 12 + (mb - ma)
}
const pricingCurrency = (c: string | null) => (c === 'RON' || !c ? 'RON' : 'EUR') as 'RON' | 'EUR'

export async function platformMetrics(supabase: Supabase, opts: { cohort: Cohort; money: boolean }, nowMs: number = Date.now()): Promise<Metrics> {
  const today = todayRo(nowMs)
  const [users, stores, connections, campaigns] = await Promise.all([
    readAll<Record<string, unknown>>((a, b) => supabase.from('users').select('id, role, created_at, last_seen_at, email_verified_at').order('id').range(a, b)),
    readAll<Record<string, unknown>>((a, b) => supabase.from('stores')
      .select('id, user_id, platform, store_url, country, language, platform_data, google_ads_customer_id, merchant_center_id, connection_status').order('id').range(a, b)),
    readAll<Record<string, unknown>>((a, b) => supabase.from('google_connections').select('user_id, status').order('user_id').range(a, b)),
    readAll<Record<string, unknown>>((a, b) => supabase.from('ad_campaigns').select('user_id, status').not('google_campaign_id', 'is', null).order('id').range(a, b)),
  ])
  const clients = users.filter(u => u.role !== 'admin')
  const storesOf = new Map<string, Record<string, unknown>[]>()
  for (const s of stores) storesOf.set(String(s.user_id), [...(storesOf.get(String(s.user_id)) ?? []), s])
  const googleUsers = new Set(connections.filter(c => c.status === 'active').map(c => String(c.user_id)))
  const campaignUsers = new Set(campaigns.map(c => String(c.user_id)))
  const liveCampaigns = campaigns.filter(c => c.status === 'active').length

  // ── Activitatea ──
  const [active1, active7, active30, dauRes] = await Promise.all([
    supabase.rpc('admin_active_window', { p_since: today }),
    supabase.rpc('admin_active_window', { p_since: iso(nowMs - 6 * DAY).slice(0, 10) }),
    supabase.rpc('admin_active_window', { p_since: iso(nowMs - 29 * DAY).slice(0, 10) }),
    supabase.rpc('admin_active_days', { p_since: iso(nowMs - 29 * DAY).slice(0, 10) }),
  ])
  const dau = ((dauRes.data ?? []) as { day: string; users: number }[]).map(d => ({ day: String(d.day), users: Number(d.users) })).sort((a, b) => a.day.localeCompare(b.day))

  // ── Înscrieri pe săptămână (12 săptămâni) ──
  const firstWeek = weekStart(iso(nowMs - 11 * 7 * DAY))
  const weekly = new Map<string, number>()
  for (let i = 0; i < 12; i++) weekly.set(new Date(Date.parse(`${firstWeek}T00:00:00Z`) + i * 7 * DAY).toISOString().slice(0, 10), 0)
  for (const u of clients) {
    const w = weekStart(String(u.created_at))
    if (weekly.has(w)) weekly.set(w, (weekly.get(w) ?? 0) + 1)
  }

  // ── Pâlnia, pe cohorta aleasă ──
  const cohortSince = opts.cohort === 'd30' ? iso(nowMs - 30 * DAY) : opts.cohort === 'd90' ? iso(nowMs - 90 * DAY) : null
  const cohort = clients.filter(u => !cohortSince || String(u.created_at) >= cohortSince)
  const sales = await storeSales(supabase, '2020-01-01T00:00:00Z')
  const reached = (u: Record<string, unknown>, step: FunnelStep): boolean => {
    const id = String(u.id)
    const own = storesOf.get(id) ?? []
    switch (step) {
      case 'signed_up': return true
      case 'verified': return !!u.email_verified_at
      case 'store': return own.length > 0
      case 'google': return googleUsers.has(id)
      case 'ads_account': return own.some(s => !!s.google_ads_customer_id)
      case 'merchant': return own.some(s => !!s.merchant_center_id || storeSetup(s as Parameters<typeof storeSetup>[0])?.merchant.status === 'ok')
      case 'conversion': return own.some(s => { const st = storeSetup(s as Parameters<typeof storeSetup>[0]); return !!st && st.conversion.status !== 'missing' })
      case 'campaign': return campaignUsers.has(id)
      case 'sale': return own.some(s => (sales.get(String(s.id))?.orders ?? 0) > 0)
    }
  }
  const funnel = FUNNEL_STEPS.map(step => ({ step, count: cohort.filter(u => reached(u, step)).length }))

  // ── Retenția pe cohorte (ultimele 6 luni de înscriere) ──
  const cohortStart = `${monthKey(iso(nowMs - 150 * DAY))}-01T00:00:00Z`
  const { data: retention } = await supabase.rpc('admin_cohort_retention', { p_since: cohortStart })
  const thisMonth = monthKey(today)
  const byMonth = new Map<string, Record<string, unknown>[]>()
  for (const u of clients.filter(x => String(x.created_at) >= cohortStart)) {
    const m = monthKey(String(u.created_at))
    byMonth.set(m, [...(byMonth.get(m) ?? []), u])
  }
  const cohorts = [...byMonth.keys()].sort().reverse().map(month => {
    const members = byMonth.get(month) ?? []
    const rows = ((retention ?? []) as { cohort: string; offset_months: number; active: number }[]).filter(r => monthKey(String(r.cohort)) === month)
    const span = monthsBetween(month, thisMonth)
    return {
      month, users: members.length,
      store: members.filter(u => (storesOf.get(String(u.id)) ?? []).length > 0).length,
      campaign: members.filter(u => campaignUsers.has(String(u.id))).length,
      // Luna 0 (a înscrierii) și cele 5 de după; viitorul rămâne gol
      retention: Array.from({ length: 6 }, (_, k) => (k > span ? null : Number(rows.find(r => r.offset_months === k)?.active ?? 0))),
    }
  })

  // ── Conturile pierdute ──
  const [d30, d90, dAll, d90c] = await Promise.all([
    supabase.from('account_deletions').select('id', { count: 'exact', head: true }).gte('deleted_at', iso(nowMs - 30 * DAY)),
    supabase.from('account_deletions').select('id', { count: 'exact', head: true }).gte('deleted_at', iso(nowMs - 90 * DAY)),
    supabase.from('account_deletions').select('id', { count: 'exact', head: true }),
    supabase.from('account_deletions').select('id', { count: 'exact', head: true }).gte('deleted_at', iso(nowMs - 90 * DAY)).eq('had_campaigns', true),
  ])
  const dormant = clients.filter(u => campaignUsers.has(String(u.id)) && (!u.last_seen_at || nowMs - Date.parse(String(u.last_seen_at)) > 30 * DAY)).length

  // ── Venitul după grilă (doar pentru proprietar și financiar) ──
  let revenue: Metrics['revenue'] = null
  let ads: Metrics['ads'] = null
  if (opts.money) {
    const since = `${monthKey(iso(nowMs - 170 * DAY))}-01T00:00:00Z`
    const { data: monthly } = await supabase.rpc('admin_hontrio_monthly', { p_since: since })
    const rows = (monthly ?? []) as { store_id: string; currency: string; month: string; orders: number; sales: number }[]
    const months = new Map<string, { month: string; orders: number; sales: Money; fees: Money; paying: number }>()
    for (const r of rows) {
      const m = monthKey(String(r.month))
      const entry = months.get(m) ?? { month: m, orders: 0, sales: {}, fees: {}, paying: 0 }
      const fee = monthlyFee(Number(r.sales), pricingCurrency(r.currency))
      entry.orders += Number(r.orders)
      addMoney(entry.sales, r.currency, Number(r.sales))
      if (fee > 0) { addMoney(entry.fees, pricingCurrency(r.currency), fee); entry.paying++ }
      months.set(m, entry)
    }
    // Proiecția lunii de acum: vânzările de până azi, duse la toată luna
    const [y, mo, dd] = today.split('-').map(Number)
    const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate()
    const projection = { sales: {} as Money, fees: {} as Money }
    for (const r of rows.filter(x => monthKey(String(x.month)) === thisMonth)) {
      const projected = (Number(r.sales) * daysInMonth) / Math.max(1, dd)
      addMoney(projection.sales, r.currency, projected)
      addMoney(projection.fees, pricingCurrency(r.currency), monthlyFee(projected, pricingCurrency(r.currency)))
    }
    revenue = { months: [...months.values()].sort((a, b) => b.month.localeCompare(a.month)), projection }

    const { data: adRows } = await supabase.rpc('admin_ads_monthly', { p_since: since.slice(0, 10) })
    const list = ((adRows ?? []) as { month: string; currency: string; spend: number; value: number; conversions: number; clicks: number; stores: number }[])
    const storesTotal = Math.max(0, ...list.map(r => Number(r.stores)))
    const hidden = storesTotal < MIN_ADS_STORES
    ads = {
      hidden,
      months: hidden ? [] : list.filter(r => Number(r.stores) >= MIN_ADS_STORES).map(r => ({
        month: monthKey(String(r.month)), currency: r.currency, spend: Number(r.spend), value: Number(r.value), conversions: Number(r.conversions), clicks: Number(r.clicks),
        roas: Number(r.spend) > 0 ? Math.round((Number(r.value) / Number(r.spend)) * 100) / 100 : null,
      })).sort((a, b) => b.month.localeCompare(a.month)),
    }
  }

  return {
    totals: {
      users: clients.length, verified: clients.filter(u => !!u.email_verified_at).length, stores: stores.length,
      google: googleUsers.size, campaigns_live: liveCampaigns,
    },
    active: { d1: Number(active1.data ?? 0), d7: Number(active7.data ?? 0), d30: Number(active30.data ?? 0), since: ACTIVITY_SINCE },
    dau,
    signups: [...weekly].map(([week, count]) => ({ week, count })),
    funnel,
    cohorts,
    churn: {
      deleted_30d: d30.count ?? 0, deleted_90d: d90.count ?? 0, deleted_total: dAll.count ?? 0, deleted_after_campaigns_90d: d90c.count ?? 0,
      dormant, stores_revoked: stores.filter(s => s.connection_status === 'revoked').length,
    },
    revenue,
    ads,
  }
}
