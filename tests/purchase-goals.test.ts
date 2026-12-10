import { test } from 'node:test'
import assert from 'node:assert/strict'
import { needsPurchaseGoals, purchaseGoalOps } from '@/lib/google/operations'

// Campaniile Hontrio licitează doar pe cumpărarea de pe site. Pilotul repară o singură dată campaniile trecute pe
// licitarea pe vânzări care au rămas pe obiectivele contului (MNY AROMA, 10.12.2026).

const goal = (category: string, origin: string, biddable: boolean) => ({ category, origin, biddable })

test('MNY AROMA: cumpărarea nu este licitabilă, deci campania se repară', () => {
  assert.equal(needsPurchaseGoals([goal('PURCHASE', 'WEBSITE', false), goal('PHONE_CALL_LEAD', 'CALL_FROM_ADS', false)]), true)
})

test('o campanie veche care licitează și pe adăugarea în coș se repară', () => {
  assert.equal(needsPurchaseGoals([goal('PURCHASE', 'WEBSITE', true), goal('ADD_TO_CART', 'WEBSITE', true)]), true)
})

test('o campanie lansată după 09.12.2026 sau cu doar cumpărarea în cont rămâne cum este', () => {
  assert.equal(needsPurchaseGoals([goal('PURCHASE', 'WEBSITE', true), goal('ADD_TO_CART', 'WEBSITE', false), goal('PHONE_CALL_LEAD', 'CALL_FROM_ADS', false)]), false)
  assert.equal(needsPurchaseGoals([goal('PURCHASE', 'WEBSITE', true)]), false)
})

test('un cont fără cumpărare pe site nu are ce repara', () => {
  assert.equal(needsPurchaseGoals([goal('PHONE_CALL_LEAD', 'CALL_FROM_ADS', true)]), false)
  assert.equal(needsPurchaseGoals([]), false)
})

test('operațiile fac licitabilă doar cumpărarea, pe campania existentă', () => {
  const ops = purchaseGoalOps('6553830644', '24598167273', [{ category: 'PURCHASE', origin: 'WEBSITE' }, { category: 'PHONE_CALL_LEAD', origin: 'CALL_FROM_ADS' }])
  assert.deepEqual(ops, [
    { campaignConversionGoalOperation: { update: { resourceName: 'customers/6553830644/campaignConversionGoals/24598167273~PURCHASE~WEBSITE', biddable: true }, updateMask: 'biddable' } },
    { campaignConversionGoalOperation: { update: { resourceName: 'customers/6553830644/campaignConversionGoals/24598167273~PHONE_CALL_LEAD~CALL_FROM_ADS', biddable: false }, updateMask: 'biddable' } },
  ])
})
