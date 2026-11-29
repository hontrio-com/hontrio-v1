import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aggregateFigures, figureWindows } from '@/lib/campaigns/figures'
import { resolvePeriod } from '@/lib/period'

// Cifrele campaniilor pe o perioadă (pagina Campanii): ce zile se citesc, în ce
// ferestre se judecă vânzările din magazin și cum se adună pe zi și pe campanie.

const TODAY = '2026-11-29'

test('ferestrele: perioada, cea de dinainte și zilele graficului dinaintea lor', () => {
  // 30 de zile: graficul începe odată cu perioada, se citește de la perioada de comparat
  const p30 = resolvePeriod('30', TODAY)
  const a = figureWindows(p30)
  assert.equal(a.start, p30.prev_from)
  assert.deepEqual(a.windows.map(w => [w[0], w[w.length - 1], w.length]), [[p30.prev_from, p30.prev_to, 30], [p30.from, p30.to, 30]])
  // Azi: ieri e perioada de comparat, iar graficul arată 14 zile, deci încă 12 zile într-o fereastră a lor
  const b = figureWindows(resolvePeriod('today', TODAY))
  assert.equal(b.start, '2026-11-16')
  assert.deepEqual(b.windows.map(w => [w[0], w[w.length - 1]]), [['2026-11-16', '2026-11-27'], ['2026-11-28', '2026-11-28'], ['2026-11-29', '2026-11-29']])
})

test('sumele: toate campaniile pe zi, iar pe campanie perioada și zilele graficului', () => {
  // Ultimele 7 zile: 23–29 noiembrie, comparate cu 16–22; graficul arată 14 zile, de la 16
  const ads = resolvePeriod('7', TODAY)
  const { start } = figureWindows(ads)
  const row = (id: string, date: string, cost: number, value = 0) => ({ google_campaign_id: id, date, cost, clicks: 1, conversions: value ? 1 : 0, value })
  const out = aggregateFigures([
    row('A', '2026-11-16', 5),
    row('A', '2026-11-29', 10, 100),
    row('B', '2026-11-25', 2.5),
    // Înainte de prima zi citită: nu intră nicăieri
    row('A', '2026-11-15', 99),
  ], ['A', 'B'], ads, start)

  // Toate zilele, de la prima citită la ultima, și cele fără cifre
  assert.equal(out.daily.length, 14)
  assert.deepEqual([out.daily[0].date, out.daily[0].cost], ['2026-11-16', 5])
  assert.equal(out.daily.reduce((s, d) => s + d.cost, 0), 17.5)
  // Pe campanie, doar perioada: ziua de 16 e a perioadei de comparat
  assert.deepEqual(out.campaigns.A.totals, { cost: 10, clicks: 1, conversions: 1, value: 100 })
  assert.deepEqual(out.campaigns.B.totals, { cost: 2.5, clicks: 1, conversions: 0, value: 0 })
  // Graficul fiecărei campanii: cele 14 zile, și cele fără cifre
  assert.equal(out.campaigns.A.daily.length, 14)
  assert.equal(out.campaigns.A.daily[0].cost, 5)
  assert.equal(out.campaigns.B.daily.filter(d => d.cost > 0).length, 1)
})
