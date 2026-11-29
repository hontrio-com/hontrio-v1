import { test } from 'node:test'
import assert from 'node:assert/strict'
import { marketPricesFrom, MARKET_MAX_AGE_DAYS, PRICE_REPORT_LIMIT } from '@/lib/merchant/market'
import { aboveMarket, marketGap, MARKET_BACK, MARKET_OUT } from '@/lib/campaigns/plan'

// Media pieței din raportul Google de competitivitate a prețului, cum o citește planul,
// și pragurile regulii prețului.

const NOW = Date.parse('2026-11-29T12:00:00Z')
const row = (rows: unknown[], fetchedAt = '2026-11-29T05:15:00Z') => ({ rows, fetched_at: fetchedAt })

test('raportul de prețuri: pe ID-ul din Merchant Center, doar în moneda magazinului, cu reperul rotunjit', () => {
  const m = marketPricesFrom(row([
    { offer_id: ' ABC-1 ', title: 'x', price: 100, benchmark: 89.456, currency: 'RON' },
    { offer_id: 'eur', title: 'x', price: 20, benchmark: 18, currency: 'EUR' },
    { offer_id: 'zero', title: 'x', price: 20, benchmark: 0, currency: 'RON' },
    { offer_id: 'nocur', title: 'x', price: 20, benchmark: 18, currency: null },
    { offer_id: '', title: 'x', price: 20, benchmark: 18, currency: 'RON' },
  ]), 'RON', NOW)
  assert.ok(m)
  assert.deepEqual([...m.benchmarks], [['abc-1', 89.46], ['nocur', 18]])
  assert.equal(m.complete, true)
})

test('raportul de prețuri: lipsă, gol sau mai vechi de 7 zile = fără regula prețului; la limită, tăiat', () => {
  assert.equal(marketPricesFrom(null, 'RON', NOW), null)
  assert.equal(marketPricesFrom(row([]), 'RON', NOW), null)
  const old = new Date(NOW - (MARKET_MAX_AGE_DAYS + 1) * 86_400_000).toISOString()
  assert.equal(marketPricesFrom(row([{ offer_id: 'a', benchmark: 10, currency: 'RON' }], old), 'RON', NOW), null)
  const full = Array.from({ length: PRICE_REPORT_LIMIT }, (_, i) => ({ offer_id: `o${i}`, benchmark: 10, currency: 'RON' }))
  assert.equal(marketPricesFrom(row(full), 'RON', NOW)!.complete, false)
})

test('pragurile: iese peste +10%, revine la cel mult +5%; fără reper, doar un raport tăiat îl ține scos', () => {
  assert.equal(MARKET_OUT, 0.10)
  assert.equal(MARKET_BACK, 0.05)
  assert.equal(marketGap(110, 100), 0.1)
  assert.equal(marketGap(100, null), null)
  assert.equal(marketGap(0, 100), null)
  assert.equal(aboveMarket(110, 100, false, true), false)
  assert.equal(aboveMarket(110.01, 100, false, true), true)
  assert.equal(aboveMarket(105.01, 100, true, true), true)
  assert.equal(aboveMarket(105, 100, true, true), false)
  assert.equal(aboveMarket(100, undefined, true, true), false)
  assert.equal(aboveMarket(100, undefined, true, false), true)
  assert.equal(aboveMarket(100, undefined, false, false), false)
})
