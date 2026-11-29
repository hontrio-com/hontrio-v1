import type { PriceCompetitivenessRow } from '@/lib/merchant/sync'

// =============================================
// Media pieței pe produs, din raportul Google de competitivitate a prețului
// (Merchant API Reports, `price_competitiveness_product_view`): pentru
// același produs, prețul mediu al celorlalți vânzători care îl arată în
// reclame. Sincronizarea Merchant Center îl salvează o dată pe zi în
// `merchant_insights`; de aici îl citește planul (regula prețului, §4 din
// docs/campanii/SPECIFICATIE.md). Fără server: îl pot folosi și testele.
// =============================================

/** Câte rânduri citim din raport. Un raport care ajunge la limită poate fi tăiat. */
export const PRICE_REPORT_LIMIT = 2000
/** Un raport mai vechi de atâtea zile nu mai spune prețurile de azi: regula prețului nu se mai aplică. */
export const MARKET_MAX_AGE_DAYS = 7

export type MarketPrices = {
  /** ID-ul din Merchant Center (litere mici) → media pieței, în moneda magazinului. */
  benchmarks: Map<string, number>
  /**
   * Raportul are toate produsele cu reper. Unul tăiat la limita citirii nu spune nimic despre produsele care lipsesc
   * din el, deci cele scoase deja pentru preț rămân scoase până când raportul le arată din nou.
   */
  complete: boolean
}

/**
 * Raportul salvat, ca medie a pieței pe produs. Doar rândurile în moneda magazinului; null = fără raport, unul gol sau
 * mai vechi de MARKET_MAX_AGE_DAYS zile (regula prețului nu se aplică).
 */
export function marketPricesFrom(row: { rows: unknown; fetched_at: string } | null | undefined, currency: string, now: number): MarketPrices | null {
  if (!row || !Array.isArray(row.rows) || !row.rows.length) return null
  const fetched = Date.parse(row.fetched_at)
  if (!Number.isFinite(fetched) || now - fetched > MARKET_MAX_AGE_DAYS * 86_400_000) return null
  const benchmarks = new Map<string, number>()
  for (const r of row.rows as Partial<PriceCompetitivenessRow>[]) {
    const id = typeof r.offer_id === 'string' ? r.offer_id.trim().toLowerCase() : ''
    const benchmark = Number(r.benchmark)
    if (!id || !Number.isFinite(benchmark) || benchmark <= 0) continue
    if (r.currency && r.currency.toUpperCase() !== currency.toUpperCase()) continue
    benchmarks.set(id, Math.round(benchmark * 100) / 100)
  }
  return benchmarks.size ? { benchmarks, complete: row.rows.length < PRICE_REPORT_LIMIT } : null
}
