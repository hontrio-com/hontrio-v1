import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PRESETS, bucketsOf, daysOf, isDay, periodQuery, presetRange, resolvePeriod } from '@/lib/dashboard/period'

// Perioada Dashboard-ului: zilele fiecărei perioade gata făcute, zilele alese
// în calendar (în ordine, fără zile din viitor, cel mult doi ani), perioada cu
// care se compară, de unde încep barele și cum se strâng zilele pe bare.

const TODAY = '2026-11-26'

test('perioadele gata făcute, față de ziua de azi', () => {
  assert.deepEqual(presetRange('today', TODAY), { from: '2026-11-26', to: '2026-11-26' })
  assert.deepEqual(presetRange('yesterday', TODAY), { from: '2026-11-25', to: '2026-11-25' })
  assert.deepEqual(presetRange('7', TODAY), { from: '2026-11-20', to: '2026-11-26' })
  assert.deepEqual(presetRange('30', TODAY), { from: '2026-10-28', to: '2026-11-26' })
  assert.deepEqual(presetRange('90', TODAY), { from: '2026-08-29', to: '2026-11-26' })
  assert.deepEqual(presetRange('365', TODAY), { from: '2025-11-27', to: '2026-11-26' })
  assert.deepEqual(presetRange('month', TODAY), { from: '2026-11-01', to: '2026-11-26' })
  assert.deepEqual(presetRange('last_month', TODAY), { from: '2026-10-01', to: '2026-10-31' })
})

test('luna trecută și luna aceasta la granițe (ianuarie, februarie, prima zi a lunii)', () => {
  assert.deepEqual(presetRange('last_month', '2026-01-15'), { from: '2025-12-01', to: '2025-12-31' })
  assert.deepEqual(presetRange('last_month', '2028-03-01'), { from: '2028-02-01', to: '2028-02-29' })
  assert.deepEqual(presetRange('month', '2026-12-01'), { from: '2026-12-01', to: '2026-12-01' })
  assert.deepEqual(presetRange('yesterday', '2026-01-01'), { from: '2025-12-31', to: '2025-12-31' })
})

test('perioada obișnuită: 30 de zile, comparate cu cele 30 dinainte, barele pe perioadă', () => {
  const p = resolvePeriod(null, TODAY)
  assert.equal(p.key, '30')
  assert.equal(p.days, 30)
  assert.deepEqual([p.from, p.to, p.prev_from, p.prev_to, p.window_from], ['2026-10-28', '2026-11-26', '2026-09-28', '2026-10-27', '2026-10-28'])
  // Vechiul ?days=7 merge mai departe
  assert.equal(resolvePeriod('7', TODAY).from, '2026-11-20')
})

test('o zi singură se compară cu ziua dinainte, iar barele arată 14 zile', () => {
  const p = resolvePeriod('today', TODAY)
  assert.deepEqual([p.from, p.to, p.days, p.prev_from, p.prev_to], ['2026-11-26', '2026-11-26', 1, '2026-11-25', '2026-11-25'])
  assert.equal(p.window_from, '2026-11-13')
  assert.equal(daysOf(p.window_from, p.to).length, 14)
  // 7 zile: tot 14 bare; 14 zile: chiar perioada
  assert.equal(resolvePeriod('7', TODAY).window_from, '2026-11-13')
  assert.equal(resolvePeriod('custom', TODAY, '2026-11-13', '2026-11-26').window_from, '2026-11-13')
})

test('zilele din calendar: în ordine, fără viitor, cel mult doi ani; altfel perioada obișnuită', () => {
  const swapped = resolvePeriod('custom', TODAY, '2026-11-17', '2026-11-03')
  assert.deepEqual([swapped.key, swapped.from, swapped.to, swapped.days], ['custom', '2026-11-03', '2026-11-17', 15])
  assert.deepEqual([swapped.prev_from, swapped.prev_to], ['2026-10-19', '2026-11-02'])

  const future = resolvePeriod('custom', TODAY, '2026-11-20', '2026-12-10')
  assert.deepEqual([future.from, future.to], ['2026-11-20', '2026-11-26'])

  // Toată ziua din viitor: nu rămâne nimic de arătat
  assert.equal(resolvePeriod('custom', TODAY, '2026-12-01', '2026-12-05').key, '30')
  assert.equal(resolvePeriod('custom', TODAY, '2026-02-30', '2026-03-05').key, '30')
  assert.equal(resolvePeriod('custom', TODAY, 'ieri', TODAY).key, '30')
  assert.equal(resolvePeriod('custom', TODAY, '2024-11-25', TODAY).key, '30')
  assert.equal(resolvePeriod('custom', TODAY, '2024-11-26', TODAY).days, 731)
  assert.equal(resolvePeriod('nimic', TODAY).key, '30')
})

test('zilele reale', () => {
  assert.ok(isDay('2028-02-29'))
  assert.ok(!isDay('2026-02-29'))
  assert.ok(!isDay('2026-13-01'))
  assert.ok(!isDay('26-11-2026'))
  assert.ok(!isDay(null))
})

test('adresa pentru fiecare alegere', () => {
  assert.equal(periodQuery({ key: '30' }), 'period=30')
  assert.equal(periodQuery({ key: 'custom', from: '2026-11-03', to: '2026-11-17' }), 'period=custom&from=2026-11-03&to=2026-11-17')
  for (const key of PRESETS) assert.equal(resolvePeriod(key, TODAY).key, key)
})

test('barele: pe zile, pe săptămâni (ultima se termină în ultima zi), pe luni', () => {
  const days = bucketsOf('2026-10-28', TODAY, 31, 18)
  assert.equal(days.length, 30)
  assert.ok(days.every(b => b.unit === 'day' && b.days.length === 1))

  const weeks = bucketsOf('2026-08-29', TODAY, 31, 18)
  assert.equal(weeks.length, 13)
  assert.ok(weeks.every(b => b.unit === 'week'))
  assert.deepEqual([weeks[12].from, weeks[12].to], ['2026-11-20', '2026-11-26'])
  // 90 de zile = 12 săptămâni întregi la capăt și 6 zile la început
  assert.deepEqual([weeks[0].from, weeks[0].to, weeks[0].days.length], ['2026-08-29', '2026-09-03', 6])
  assert.equal(weeks.reduce((n, b) => n + b.days.length, 0), 90)

  const months = bucketsOf('2025-11-27', TODAY, 31, 18)
  assert.equal(months.length, 13)
  assert.ok(months.every(b => b.unit === 'month'))
  assert.deepEqual([months[0].from, months[0].to], ['2025-11-27', '2025-11-30'])
  assert.deepEqual([months[12].from, months[12].to], ['2026-11-01', '2026-11-26'])
  assert.equal(months.reduce((n, b) => n + b.days.length, 0), 365)

  // Graficele: pe zile până la trei luni, apoi pe săptămâni, oricât de lungă ar fi perioada
  assert.equal(bucketsOf('2026-08-29', TODAY, 92)[0].unit, 'day')
  assert.ok(bucketsOf('2025-11-27', TODAY, 92).every(b => b.unit === 'week'))
})
