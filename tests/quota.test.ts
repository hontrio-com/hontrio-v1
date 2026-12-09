import { test } from 'node:test'
import assert from 'node:assert/strict'
import { usageOf } from '@/lib/google/ads'
import { fits, hoursUntil, nextPacificMidnight, pacificDay, retryHours, BIG_REQUEST, DAILY_OPERATIONS, RESERVE_OPERATIONS } from '@/lib/google/quota'
import { firstPart, removeTreeOps, treeSize, type ExistingNode } from '@/lib/google/operations'
import { daysDiffer } from '@/lib/ads/autopilot'

// Limita zilnică de operații a Google Ads API: cum numără Hontrio cererile, când se reface limita și
// cât costă un arbore de produse refăcut.

test('contorul: o căutare este o operație, paginile ei următoare nu se numără', () => {
  assert.deepEqual(usageOf('customers/1/googleAds:search', { query: 'SELECT campaign.id FROM campaign' }, null), { kind: 'search', operations: 1 })
  assert.deepEqual(usageOf('customers/1/googleAds:search', { query: 'q', pageToken: 'abc' }, null), { kind: 'search', operations: 0 })
})

test('contorul: o modificare are câte o operație pentru fiecare schimbare', () => {
  const body = { mutateOperations: [{}, {}, {}], partialFailure: false, validateOnly: true }
  assert.deepEqual(usageOf('customers/1/googleAds:mutate', body, null), { kind: 'mutate', operations: 3 })
  assert.deepEqual(usageOf('customers:listAccessibleCustomers', undefined, null), { kind: 'other', operations: 1 })
})

test('contorul: o cerere refuzată pentru limită nu se aplică, deci stă separat', () => {
  const body = { mutateOperations: new Array(6715).fill({}) }
  assert.deepEqual(usageOf('customers/1/googleAds:mutate', body, 'quotaError.RESOURCE_EXHAUSTED'), { kind: 'refused', operations: 6715 })
  // O altă eroare (de pildă o politică) se numără: nu se știe ce a socotit Google
  assert.deepEqual(usageOf('customers/1/googleAds:mutate', body, 'policyViolationError.POLICY_ERROR'), { kind: 'mutate', operations: 6715 })
})

test('ziua din Pacific și miezul nopții ei: refuzul ARDON cerea exact 39.521 de secunde', () => {
  const refusal = new Date('2026-12-09T21:01:19Z')
  assert.equal(pacificDay(refusal), '2026-12-09')
  const reset = nextPacificMidnight(refusal)
  assert.equal(reset.toISOString(), '2026-12-10T08:00:00.000Z')
  assert.equal((reset.getTime() - refusal.getTime()) / 1000, 39_521)
  // Vara (ora de vară în Pacific, UTC−7), miezul nopții vine la 07:00 UTC
  assert.equal(nextPacificMidnight(new Date('2026-07-01T20:00:00Z')).toISOString(), '2026-07-02T07:00:00.000Z')
  // Între 07:00 și 08:00 UTC iarna este încă ziua de ieri în Pacific
  assert.equal(nextPacificMidnight(new Date('2026-12-10T07:30:00Z')).toISOString(), '2026-12-10T08:00:00.000Z')
  // La trecerea lunii
  assert.equal(nextPacificMidnight(new Date('2026-12-31T20:00:00Z')).toISOString(), '2027-01-01T08:00:00.000Z')
})

test('o cerere încape doar cu rezerva neatinsă', () => {
  assert.equal(DAILY_OPERATIONS, 15_000)
  assert.equal(fits(0, DAILY_OPERATIONS - RESERVE_OPERATIONS), true)
  assert.equal(fits(1, DAILY_OPERATIONS - RESERVE_OPERATIONS), false)
  // Ziua ARDON: 10.450 de operații folosite, iar lansarea cerea 6.715
  assert.equal(fits(10_450, 6_715), false)
  assert.equal(fits(2_000, 6_715), true)
  assert.ok(BIG_REQUEST <= 1_000)
})

test('orele de așteptat, pentru mesajul către om', () => {
  const at = new Date('2026-12-09T21:01:19Z')
  assert.equal(hoursUntil('2026-12-10T08:00:00.000Z', at), 11)
  assert.equal(hoursUntil('2026-12-09T21:05:00.000Z', at), 1)
  assert.equal(retryHours('Too many requests. Retry in 39521 seconds.', at), 11)
  // Fără un timp în mesaj: până la miezul nopții în Pacific
  assert.equal(retryHours('Too many requests.', at), 11)
})

const shoppingTree: ExistingNode[] = [
  { resourceName: 'customers/1/adGroupCriteria/9~1', parent: null, kind: 'subdivision', itemId: null },
  { resourceName: 'customers/1/adGroupCriteria/9~2', parent: 'customers/1/adGroupCriteria/9~1', kind: 'excluded', itemId: null },
  { resourceName: 'customers/1/adGroupCriteria/9~3', parent: 'customers/1/adGroupCriteria/9~1', kind: 'included', itemId: 'a' },
  { resourceName: 'customers/1/adGroupCriteria/9~4', parent: 'customers/1/adGroupCriteria/9~1', kind: 'included', itemId: 'b' },
]

test('refacerea la Shopping șterge doar rădăcina; la Performance Max, nod cu nod de jos în sus', () => {
  assert.deepEqual(removeTreeOps(shoppingTree, 'shopping'), [{ adGroupCriterionOperation: { remove: 'customers/1/adGroupCriteria/9~1' } }])
  const pmax = shoppingTree.map(n => ({ ...n, resourceName: n.resourceName.replace('adGroupCriteria', 'assetGroupListingGroupFilters'), parent: n.parent?.replace('adGroupCriteria', 'assetGroupListingGroupFilters') ?? null }))
  const ops = removeTreeOps(pmax, 'performance_max') as { assetGroupListingGroupFilterOperation: { remove: string } }[]
  assert.equal(ops.length, 4)
  assert.equal(ops.at(-1)!.assetGroupListingGroupFilterOperation.remove, 'customers/1/assetGroupListingGroupFilters/9~1')
  // Un arbore stricat, cu două rădăcini, se șterge întreg și la Shopping
  assert.equal(removeTreeOps([...shoppingTree, { resourceName: 'customers/1/adGroupCriteria/9~5', parent: null }], 'shopping').length, 5)
})

test('mărimea arborelui și prima lui parte, când nu încape într-o cerere', () => {
  assert.equal(treeSize({ kind: 'all' }), 1)
  assert.equal(treeSize({ kind: 'exclude_items', item_ids: [] }), 1)
  assert.equal(treeSize({ kind: 'include_items', item_ids: ['a', 'b'] }), 4)
  assert.equal(treeSize({ kind: 'include_label', index: 4, value: 'hontrio_g_x' }), 3)
  const big = { kind: 'include_items' as const, item_ids: Array.from({ length: 12_000 }, (_, i) => `p${i}`) }
  const first = firstPart(big)
  assert.equal(first.kind, 'include_items')
  assert.equal((first as typeof big).item_ids.length, 4_990)
  assert.deepEqual((first as typeof big).item_ids.slice(0, 2), ['p0', 'p1'])
  // O listă care încape rămâne aceeași (același obiect: nu mai urmează nimic)
  const small = { kind: 'include_items' as const, item_ids: ['a'] }
  assert.equal(firstPart(small), small)
})

test('cifrele pe produs se citesc doar când s-a mișcat ceva la campanii', () => {
  const day = { campaign_id: '1', date: '2026-12-09', cost: 12.345, clicks: 10, impressions: 300, conversions: 1, value: 250 }
  const stored = { ...day, cost: 12.35 }
  assert.equal(daysDiffer([stored], [day]), false)
  assert.equal(daysDiffer([stored], [{ ...day, impressions: 301 }]), true)
  assert.equal(daysDiffer([stored], [{ ...day, cost: 12.4 }]), true)
  assert.equal(daysDiffer([stored], [{ ...day, value: 260 }]), true)
  // O zi nouă sau o campanie nouă
  assert.equal(daysDiffer([stored], [day, { ...day, date: '2026-12-10' }]), true)
  assert.equal(daysDiffer([stored], [{ ...day, campaign_id: '2' }]), true)
  assert.equal(daysDiffer([], []), false)
})
