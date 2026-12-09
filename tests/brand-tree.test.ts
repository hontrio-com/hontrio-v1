import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  brandsChangeOps, firstPart, listingChangeOps, pmaxListingOps, shoppingListingOps, treeSize, type ExistingNode, type ListingSpec,
} from '@/lib/google/operations'
import { brandListing, desiredListing, exactBrandListing, groupListing, mainListing, type CampaignRow } from '@/lib/ads/listing'
import { brandGroups, brandRule, type GroupRules } from '@/lib/campaigns/groups'
import type { Plan } from '@/lib/campaigns/plan'

// Arborele de produse pe branduri: o grupă „toate produsele ARDON" are câteva noduri în loc de unul pe
// produs, iar o schimbare mică trimite doar ce s-a schimbat (limita zilnică a lui Google e comună).

// Nodurile create, cum pleacă spre Google
type Created = { resourceName?: string; negative?: boolean; listingGroup: { type: string; caseValue?: Record<string, unknown>; parentAdGroupCriterion?: string } }
const shoppingCreate = (op: unknown) => (op as { adGroupCriterionOperation: { create: Created } }).adGroupCriterionOperation.create
const pmaxCreate = (op: unknown) => (op as { assetGroupListingGroupFilterOperation: { create: { type: string } } }).assetGroupListingGroupFilterOperation.create

const rules = (over: Partial<GroupRules> = {}): GroupRules =>
  ({ categories: [], brands: [], price_min: null, price_max: null, on_sale: false, include: [], exclude: [], ...over })

test('o grupă cere branduri întregi doar când nu are alte reguli', () => {
  assert.deepEqual(brandRule(rules({ brands: [' ARDON', 'Renania', 'ardon'] })), ['ardon', 'renania'])
  // Produsele scoase de mână devin excepții sub brand, deci grupa rămâne pe branduri
  assert.deepEqual(brandRule(rules({ brands: ['Ardon'], exclude: ['o1'] })), ['ardon'])
  assert.equal(brandRule(rules({ brands: ['Ardon'], categories: ['Geci'] })), null)
  assert.equal(brandRule(rules({ brands: ['Ardon'], price_min: 10 })), null)
  assert.equal(brandRule(rules({ brands: ['Ardon'], on_sale: true })), null)
  assert.equal(brandRule(rules({ brands: ['Ardon'], include: ['o2'] })), null)
  assert.equal(brandRule(rules()), null)
  assert.deepEqual([...brandGroups([{ id: 'g1', rules: rules({ brands: ['Ardon'] }) }, { id: 'g2', rules: rules({ categories: ['x'] }) }])], [['g1', ['ardon']]])
})

// Un catalog mic: 6 produse ARDON (h1, h2 sunt luate de grupa Howard, lansată înainte; a5 e scos de plan),
// 2 Renania, 2 de alt brand, plus un produs străin în Merchant Center (f1)
const offers = [
  ...['a1', 'a2', 'a3', 'a4', 'h1', 'h2'].map(id => ({ offer_id: id, item_id: id.toUpperCase(), brand: 'ARDON' })),
  { offer_id: 'a5', item_id: 'A5', brand: 'Ardon ' },
  { offer_id: 'r1', item_id: 'r1', brand: 'Renania' },
  { offer_id: 'r2', item_id: 'r2', brand: 'Renania' },
  { offer_id: 'o1', item_id: 'o1', brand: 'Altul' },
  { offer_id: 'o2', item_id: 'o2', brand: null },
]
const plan = { offers, exclusions: { item_ids: ['A5', 'f1'] } } as unknown as Plan

test('campania grupei: brandul intră întreg, produsele lui care nu sunt ale grupei ies pe ID, sub brand', () => {
  const tree = brandListing({ side: 'group', brands: ['ardon'], items: ['a1', 'a2', 'a3', 'a4'] }, new Map([
    ['a1', 'ardon'], ['a2', 'ardon'], ['a3', 'ardon'], ['a4', 'ardon'], ['h1', 'ardon'], ['h2', 'ardon'], ['a5', 'ardon'],
  ]))
  assert.deepEqual(tree, { kind: 'brands', brands: [{ brand: 'ardon', include: true, flip: ['a5', 'h1', 'h2'] }], rest: { include: false, flip: [] } })
  // Un produs al grupei pe care Google îl pune la alt brand intră pe ID, sub „celelalte branduri"
  const moved = brandListing({ side: 'group', brands: ['ardon'], items: ['a1', 'a2'] }, new Map([['a1', 'ardon']]))
  assert.deepEqual(moved, { kind: 'brands', brands: [{ brand: 'ardon', include: true, flip: [] }], rest: { include: false, flip: ['a2'] } })
  // Produsele străine (brand necunoscut în Hontrio) ies sub fiecare brand
  const foreign = brandListing({ side: 'group', brands: ['ardon'], items: ['a1'] }, new Map([['a1', 'ardon']]), ['F1'])
  assert.deepEqual(foreign, { kind: 'brands', brands: [{ brand: 'ardon', include: true, flip: ['f1'] }], rest: { include: false, flip: [] } })
})

test('campania principală: brandurile grupelor ies întregi, celelalte excluderi rămân pe ID', () => {
  const tree = brandListing({ side: 'main', brands: ['ardon'], items: ['a1', 'a2', 'a5', 'f1', 'o1'] }, new Map([
    ['a1', 'ardon'], ['a2', 'ardon'], ['a3', 'ardon'], ['a5', 'ardon'],
  ]))
  // a3 este ARDON, dar nu e al nimănui: rămâne în campania principală (intră înapoi pe ID)
  assert.deepEqual(tree, { kind: 'brands', brands: [{ brand: 'ardon', include: false, flip: ['a3'] }], rest: { include: true, flip: ['f1', 'o1'] } })
})

test('alegerea: arborele pe branduri doar când iese mai mic decât lista', () => {
  const big = groupListing(plan, ['a1', 'a2', 'a3', 'a4'], ['ardon'])
  // Brandul cu 3 excepții (h1, h2, a5): 1 + (3 + 2) + 1 = 7 noduri, lista ar avea 4 + 2 = 6
  assert.equal(big.listing.kind, 'include_items')
  assert.equal(big.key, null)
  const many = Array.from({ length: 50 }, (_, i) => ({ offer_id: `m${i}`, item_id: `m${i}`, brand: 'Ardon' }))
  const p = { offers: [...offers, ...many], exclusions: { item_ids: ['A5', 'f1'] } } as unknown as Plan
  const items = ['a1', 'a2', 'a3', 'a4', ...many.map(m => m.item_id)]
  const chosen = groupListing(p, items, ['ardon'])
  assert.equal(chosen.listing.kind, 'brands')
  assert.equal(treeSize(chosen.listing), 7, 'rădăcina, brandul împărțit (el, h1, h2, a5, „restul"), „celelalte branduri"')
  assert.match(chosen.key ?? '', /^brands:[0-9a-f]{16}$/)
  // Cheia nu depinde de ordinea brandurilor sau a produselor, ci de branduri, parte și produsele străine
  assert.equal(groupListing(p, [...items].reverse(), ['ardon']).key, chosen.key)
  const other = { ...p, exclusions: { item_ids: ['A5', 'f1', 'f2'] } } as unknown as Plan
  assert.notEqual(groupListing(other, items, ['ardon']).key, chosen.key)
  // Principala, cu aceleași produse ale grupei scoase
  const main = mainListing(p, [...items, 'a5', 'f1', 'h1', 'h2'].sort(), ['ardon'])
  assert.deepEqual(main.listing, { kind: 'brands', brands: [{ brand: 'ardon', include: false, flip: [] }], rest: { include: true, flip: ['f1'] } })
})

test('arborele trimis se calculează cu brandurile din Google și cade pe listă dacă nu mai e mai mic', () => {
  const items = Array.from({ length: 20 }, (_, i) => `a${i}`)
  const google = new Map(items.map(id => [id, 'ardon']))
  google.set('h1', 'ardon')
  assert.deepEqual(exactBrandListing({ side: 'group', brands: ['ardon'], items }, google),
    { kind: 'brands', brands: [{ brand: 'ardon', include: true, flip: ['h1'] }], rest: { include: false, flip: [] } })
  // Google pune produsele la alt brand: lista de ID-uri e mai mică
  assert.deepEqual(exactBrandListing({ side: 'group', brands: ['ardon'], items }, new Map()), { kind: 'include_items', item_ids: [...items].sort() })
})

test('desiredListing: campania grupei pe brand și principala aleg arborele pe branduri', () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ offer_id: `m${i}`, item_id: `m${i}`, brand: 'Ardon' }))
  const p = { offers: [...offers, ...many], exclusions: { item_ids: ['A5'] } } as unknown as Plan
  const row = (id: string, over: Partial<CampaignRow> = {}): CampaignRow =>
    ({ id, status: 'active', type: 'shopping', segment: 'all', included_item_ids: null, excluded_item_ids: [], product_group_id: null, listing_key: null, ...over }) as CampaignRow
  const members = ['a1', 'a2', 'a3', 'a4', ...many.map(m => m.item_id)]
  const group = row('g', { segment: 'group', product_group_id: 'ardon', included_item_ids: members })
  const brands = new Map([['ardon', ['ardon']]])
  const want = desiredListing(group, p, [group], null, members, brands)
  assert.equal(want.listing.kind, 'brands')
  assert.equal(want.recipe?.side, 'group')
  assert.deepEqual(want.included, [...members].sort())
  const main = row('m')
  const mainWant = desiredListing(main, p, [main, group], null, null, brands)
  assert.equal(mainWant.listing.kind, 'brands')
  assert.deepEqual(mainWant.listing.kind === 'brands' && mainWant.listing.brands, [{ brand: 'ardon', include: false, flip: ['h1', 'h2'] }])
  assert.deepEqual(mainWant.excluded, ['a5', ...[...members].sort()].sort())
  // Fără grupe pe branduri, totul rămâne ca înainte
  assert.equal(desiredListing(group, p, [group], null, members).listing.kind, 'include_items')
  assert.equal(desiredListing(main, p, [main, group], null).listing.kind, 'exclude_items')
})

test('nodurile arborelui pe branduri la Shopping și la Performance Max', () => {
  const listing: ListingSpec = { kind: 'brands', brands: [{ brand: 'ardon', include: true, flip: ['H1'] }, { brand: 'renania', include: true, flip: [] }], rest: { include: false, flip: [] } }
  const ops = shoppingListingOps('1', '2', listing, '10000')
  assert.equal(ops.length, treeSize(listing))
  const created = ops.map(shoppingCreate)
  assert.deepEqual(created.map(c => [c.listingGroup.type, c.listingGroup.caseValue ?? null, c.negative ?? false]), [
    ['SUBDIVISION', null, false],
    ['SUBDIVISION', { productBrand: { value: 'ardon' } }, false],
    ['UNIT', { productItemId: { value: 'h1' } }, true],
    ['UNIT', { productItemId: {} }, false],
    ['UNIT', { productBrand: { value: 'renania' } }, false],
    ['UNIT', { productBrand: {} }, true],
  ])
  // Fiecare nod își arată părintele (rădăcina sau brandul împărțit)
  assert.equal(created[2].listingGroup.parentAdGroupCriterion, created[1].resourceName)
  assert.equal(created[4].listingGroup.parentAdGroupCriterion, created[0].resourceName)
  const pmax = pmaxListingOps('1', '3', listing).map(pmaxCreate)
  assert.deepEqual(pmax.map(c => c.type), ['SUBDIVISION', 'SUBDIVISION', 'UNIT_EXCLUDED', 'UNIT_INCLUDED', 'UNIT_INCLUDED', 'UNIT_EXCLUDED'])
})

// Arborele din Google, cum îl întoarce fetchListingNodes
const root = 'customers/1/adGroupCriteria/2~1'
const node = (id: string, parent: string | null, kind: ExistingNode['kind'], dim: ExistingNode['dim'], value: string | null = null): ExistingNode =>
  ({ resourceName: `customers/1/adGroupCriteria/2~${id}`, parent: parent ? `customers/1/adGroupCriteria/2~${parent}` : null, kind, dim, value, itemId: dim === 'item' ? value : null })
const existing: ExistingNode[] = [
  { ...node('1', null, 'subdivision', null), resourceName: root },
  node('10', '1', 'subdivision', 'brand', 'ardon'),
  node('11', '10', 'excluded', 'item', 'h1'),
  node('12', '10', 'excluded', 'item', 'h2'),
  node('13', '10', 'included', 'item', null),
  node('20', '1', 'included', 'brand', 'renania'),
  node('30', '1', 'excluded', 'brand', null),
]
const kindOf = (op: unknown) => {
  const o = (op as { adGroupCriterionOperation: { remove?: string; create?: Created } }).adGroupCriterionOperation
  return o.remove ? `-${o.remove.split('~')[1]}` : `+${JSON.stringify(o.create!.listingGroup.caseValue)}${o.create!.negative ? ' neg' : ''}`
}

test('diferența: doar excepțiile care s-au schimbat, sub brandul lor', () => {
  const want: ListingSpec = { kind: 'brands', brands: [{ brand: 'ardon', include: true, flip: ['h1', 'h3'] }, { brand: 'renania', include: true, flip: [] }], rest: { include: false, flip: [] } }
  const ops = brandsChangeOps('shopping', '1', '2', existing, want, '10000')
  assert.deepEqual(ops?.map(kindOf), ['-12', '+{"productItemId":{"value":"h3"}} neg'])
  const created = shoppingCreate(ops![1])
  assert.equal(created.listingGroup.parentAdGroupCriterion, 'customers/1/adGroupCriteria/2~10')
  // Nimic schimbat: nicio operație
  assert.deepEqual(brandsChangeOps('shopping', '1', '2', existing, { ...want, brands: [{ brand: 'ardon', include: true, flip: ['h1', 'h2'] }, want.brands[1]] }, '10000'), [])
})

test('diferența: un brand care își schimbă forma își înlocuiește doar ramura', () => {
  // ARDON rămâne fără excepții (o unitate), Renania primește una, apare Bosch, „celelalte branduri" nu se ating
  const want: ListingSpec = {
    kind: 'brands',
    brands: [{ brand: 'ardon', include: true, flip: [] }, { brand: 'bosch', include: true, flip: [] }, { brand: 'renania', include: true, flip: ['r9'] }],
    rest: { include: false, flip: [] },
  }
  const ops = brandsChangeOps('shopping', '1', '2', existing, want, '10000')!
  assert.deepEqual(ops.map(kindOf), [
    '-11', '-12', '-13', '-10', '+{"productBrand":{"value":"ardon"}}',
    '+{"productBrand":{"value":"bosch"}}',
    '-20', '+{"productBrand":{"value":"renania"}}', '+{"productItemId":{}}', '+{"productItemId":{"value":"r9"}} neg',
  ])
  // Ramura nouă împărțită: copiii ei arată spre numele ei temporar, din aceeași cerere
  const sub = shoppingCreate(ops[7])
  const child = shoppingCreate(ops[9])
  assert.match(sub.resourceName ?? '', /~-\d+$/)
  assert.equal(child.listingGroup.parentAdGroupCriterion, sub.resourceName)
  // Un brand care pleacă: ramura lui se scoate, produsele lui cad la „celelalte branduri"
  const fewer: ListingSpec = { kind: 'brands', brands: [{ brand: 'ardon', include: true, flip: ['h1', 'h2'] }], rest: { include: false, flip: [] } }
  assert.deepEqual(brandsChangeOps('shopping', '1', '2', existing, fewer, '10000')?.map(kindOf), ['-20'])
})

test('diferența: se reface când „celelalte branduri" își schimbă forma sau arborele nu e pe branduri', () => {
  const restFlip: ListingSpec = { kind: 'brands', brands: [{ brand: 'ardon', include: true, flip: ['h1', 'h2'] }, { brand: 'renania', include: true, flip: [] }], rest: { include: false, flip: ['o1'] } }
  assert.equal(brandsChangeOps('shopping', '1', '2', existing, restFlip, '10000'), null)
  const list: ExistingNode[] = [
    { ...node('1', null, 'subdivision', null), resourceName: root },
    node('5', '1', 'included', 'item', 'a1'),
    node('6', '1', 'excluded', 'item', null),
  ]
  const want: ListingSpec = { kind: 'brands', brands: [{ brand: 'ardon', include: true, flip: [] }], rest: { include: false, flip: [] } }
  assert.equal(brandsChangeOps('shopping', '1', '2', list, want, '10000'), null)
  // Și invers: o listă de ID-uri nu se aplică peste un arbore pe branduri
  assert.equal(listingChangeOps('shopping', '1', '2', existing, { kind: 'include_items', item_ids: ['a1'] }, '10000'), null)
  // Ramurile noi care nu încap într-o cerere: refacere
  const wide: ListingSpec = { kind: 'brands', brands: [{ brand: 'ardon', include: true, flip: ['h1', 'h2'] }, { brand: 'renania', include: true, flip: ['r1', 'r2', 'r3'] }], rest: { include: false, flip: [] } }
  assert.equal(brandsChangeOps('shopping', '1', '2', existing, wide, '10000', 4), null)
  assert.equal(brandsChangeOps('shopping', '1', '2', existing, wide, '10000')?.length, 6)
})

test('prima parte a unui arbore pe branduri prea mare păstrează forma, iar restul vine ca diferență', () => {
  const flip = Array.from({ length: 30 }, (_, i) => `x${i}`)
  const listing: ListingSpec = { kind: 'brands', brands: [{ brand: 'ardon', include: false, flip }, { brand: 'renania', include: false, flip: ['r1'] }], rest: { include: true, flip: ['o1', 'o2'] } }
  assert.equal(treeSize(listing), 1 + 32 + 3 + 4)
  const first = firstPart(listing, 20)
  assert.ok(first.kind === 'brands')
  assert.ok(treeSize(first) <= 20)
  // Fiecare ramură cu excepții rămâne împărțită (cel puțin o excepție)
  assert.ok(first.brands.every(b => b.flip.length > 0))
  assert.ok(first.rest.flip.length > 0)
  assert.equal(firstPart(listing), listing, 'un arbore mic rămâne același')
})
