import type { createAdminClient } from '@/lib/supabase/admin'
import { readAllSoft } from '@/lib/ads/read-all'
import { lastFiguresDay } from '@/lib/ads/schedule'
import { mergeStoreSales, storeSalesByCampaignDay, type DaySales } from '@/lib/ads/store-sales'
import { salesSource } from '@/lib/commerce/attribution'
import { ROMANIA_TZ } from '@/lib/commerce/time'
import { addDays, daysOf, readPeriod, type Period } from '@/lib/period'

// =============================================
// Cifrele campaniilor Hontrio pe o perioadă (pagina Campanii): pe zi, toate
// la un loc, și pe fiecare campanie Google, din cronul zilnic și din citirea
// din oră în oră. Perioada se oprește la ultima zi citită (o zi necitită nu e
// o zi fără vânzări) și se compară cu tot atâtea zile chiar dinainte. Unde
// Google a numărat mai puține vânzări decât magazinul (comenzile cu sursa
// campaniei), pe fiecare fereastră (perioada, cea de dinainte și zilele
// graficului dinaintea lor), cifrele iau comenzile din magazin
// (lib/ads/store-sales.ts).
// =============================================

type Supabase = ReturnType<typeof createAdminClient>

export type Figures = { cost: number; clicks: number; conversions: number; value: number }
export type FiguresDay = Figures & { date: string }

export type CampaignFigures = {
  /** Perioada aleasă, pe zilele magazinului. */
  period: Period
  /** Aceeași perioadă, pe zilele citite din Google Ads; null = nicio zi a ei nu e citită încă. */
  ads: Period | null
  /** Când s-au citit cifrele de azi, dacă perioada se termină azi (citirea din oră în oră). */
  live_at: string | null
  /** Pe zi, toate campaniile Hontrio la un loc: de la perioada de comparat (sau începutul graficului) la ultima zi citită. */
  daily: FiguresDay[]
  /** Pe campanie Google: sumele perioadei și zilele graficului (de la `ads.window_from`). */
  campaigns: Record<string, { totals: Figures; daily: FiguresDay[] }>
  /** Cifrele au luat comenzile din magazin acolo unde Google a numărat mai puține. */
  store_counted: boolean
}

export type FiguresStore = { id: string; platform: string; timezone: string | null; ads_synced_at: string | null; ads_today_at: string | null }

type Row = Figures & { google_campaign_id: string; date: string }

const zero = (): Figures => ({ cost: 0, clicks: 0, conversions: 0, value: 0 })
const round2 = (n: number) => Math.round(n * 100) / 100
const rounded = (s: Figures): Figures => ({ cost: round2(s.cost), clicks: s.clicks, conversions: round2(s.conversions), value: round2(s.value) })
const plus = (a: Figures, r: Figures): Figures => ({ cost: a.cost + r.cost, clicks: a.clicks + r.clicks, conversions: a.conversions + r.conversions, value: a.value + r.value })

/**
 * Zilele de citit (de la perioada de comparat sau de la începutul graficului, care e mai devreme) și ferestrele în
 * care se judecă vânzările din magazin: perioada, cea de dinainte și zilele graficului dinaintea lor (o perioadă scurtă).
 */
export function figureWindows(ads: Period): { start: string; windows: string[][] } {
  const start = ads.prev_from < ads.window_from ? ads.prev_from : ads.window_from
  const windows = [daysOf(ads.prev_from, ads.prev_to), daysOf(ads.from, ads.to)]
  if (start < ads.prev_from) windows.unshift(daysOf(start, addDays(ads.prev_from, -1)))
  return { start, windows }
}

/** Din rândurile pe campanie și zi (cu vânzările din magazin puse deja): zilele tuturor la un loc și, pe campanie, perioada și graficul. */
export function aggregateFigures(rows: Row[], googleIds: string[], ads: Period, start: string): Pick<CampaignFigures, 'daily' | 'campaigns'> {
  const all = new Map(daysOf(start, ads.to).map(d => [d, zero()]))
  const own = new Map(googleIds.map(id => [id, { totals: zero(), days: new Map<string, Figures>() }]))
  for (const r of rows) {
    const day = all.get(r.date)
    if (!day) continue
    all.set(r.date, plus(day, r))
    const c = own.get(r.google_campaign_id)
    if (!c) continue
    if (r.date >= ads.from) c.totals = plus(c.totals, r)
    if (r.date >= ads.window_from) c.days.set(r.date, plus(c.days.get(r.date) ?? zero(), r))
  }
  const chart = daysOf(ads.window_from, ads.to)
  return {
    daily: [...all].map(([date, s]) => ({ date, ...rounded(s) })),
    campaigns: Object.fromEntries([...own].map(([id, c]) => [id, {
      totals: rounded(c.totals),
      daily: chart.map(date => ({ date, ...rounded(c.days.get(date) ?? zero()) })),
    }])),
  }
}

/** Cifrele campaniilor Google date (ale magazinului) pe perioada `p`. `errors` = ce n-a putut fi citit (le scrie apelantul). */
export async function campaignFigures(supabase: Supabase, store: FiguresStore, googleIds: string[], p: Period, nowMs = Date.now()): Promise<{ figures: CampaignFigures; errors: string[] }> {
  const errors: string[] = []
  const ads = readPeriod(p, lastFiguresDay(store.ads_synced_at, store.ads_today_at, nowMs))
  const liveAt = ads && store.ads_today_at && store.ads_today_at.slice(0, 10) === ads.to ? store.ads_today_at : null
  const empty: CampaignFigures = { period: p, ads, live_at: liveAt, daily: [], campaigns: {}, store_counted: false }
  if (!ads || !googleIds.length) return { figures: empty, errors }

  const { start, windows } = figureWindows(ads)
  const { data, error } = await readAllSoft<{ google_campaign_id: string; date: string; cost: unknown; clicks: unknown; conversions: unknown; conversions_value: unknown }>((a, b) =>
    supabase.from('ad_metrics_daily').select('google_campaign_id, date, cost, clicks, conversions, conversions_value').eq('store_id', store.id).in('google_campaign_id', googleIds)
      .gte('date', start).lte('date', ads.to).order('google_campaign_id').order('date').range(a, b))
  if (error) errors.push(`ad_metrics_daily: ${error}`)
  const rows: Row[] = data.map(m => ({
    google_campaign_id: String(m.google_campaign_id), date: String(m.date),
    cost: Number(m.cost) || 0, clicks: Number(m.clicks) || 0, conversions: Number(m.conversions) || 0, value: Number(m.conversions_value) || 0,
  }))
  // Gomag n-are sursa comenzii: acolo rămân cifrele Google
  let storeDays = new Map<string, DaySales>()
  if (salesSource(store.platform) === 'store_orders') {
    try {
      storeDays = await storeSalesByCampaignDay(supabase, store.id, store.timezone || ROMANIA_TZ, start, ads.to)
    } catch (err) {
      errors.push(`commerce_orders: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const merged = mergeStoreSales(rows, googleIds, windows, storeDays, (id, date) => ({ google_campaign_id: id, date, cost: 0, clicks: 0, conversions: 0, value: 0 }))
  return { figures: { ...empty, ...aggregateFigures(merged.rows, googleIds, ads, start), store_counted: merged.used }, errors }
}
