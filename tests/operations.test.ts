import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toMicros, idFromResourceName } from '@/lib/google/ads'
import {
  addNegativesOps, buildLaunchOperations, budgetOp, cleanKeyword, endDateOp, endOfDay, euDeclarationOps, inBatches, listingBidMicros, listingChangeOps, pmaxListingOps,
  removeNodesOps, shoppingListingOps, startOfDay, valueBiddingOp, FINAL_URL_SUFFIX, type ExistingNode, type GrowthSpec, type StarterSpec,
} from '@/lib/google/operations'
import { CHECK_FIRST_MAX_OPS, createTimeoutMs } from '@/lib/google/launch'

// Operațiile trimise la Google Ads API, verificate pe forma din definițiile v26
// și din exemplul oficial add_performance_max_retail_campaign.

const common = {
  customerId: '1234567890',
  name: 'Hontrio · Test',
  merchantId: '555',
  feedLabel: 'RO',
  dailyBudget: 80,
  billableUnitMicros: 10_000,
  geoTargetConstant: 'geoTargetConstants/2642',
  finalUrlSuffix: FINAL_URL_SUFFIX,
  negatives: [],
}

const goals = [{ category: 'PURCHASE', origin: 'WEBSITE' }, { category: 'ADD_TO_CART', origin: 'WEBSITE' }]

const growth: GrowthSpec = {
  ...common, kind: 'performance_max', languageConstant: 'languageConstants/1032',
  finalUrl: 'https://magazin.ro', listing: { kind: 'all' }, goals,
}

const starter: StarterSpec = { ...common, kind: 'shopping', campaignPriority: 1, listing: { kind: 'all' }, goals }

const key = (op: Record<string, unknown>) => Object.keys(op)[0]
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const body = (op: Record<string, unknown>): any => Object.values(op)[0]

test('micros: multiplu de unitatea facturabilă, rotunjit', () => {
  assert.equal(toMicros(80), '80000000')
  assert.equal(toMicros(0.785), '790000')
  assert.equal(toMicros(12.345), '12350000')
  // O monedă fără subdiviziuni (unitatea = 1): fără bani mărunți
  assert.equal(toMicros(12.6, 1_000_000), '13000000')
  // Niciodată zero: Google refuză un buget sau o ofertă de 0
  assert.equal(toMicros(0.001), '10000')
})

test('ID-ul din numele resursei, inclusiv filtrele „grup~filtru"', () => {
  assert.equal(idFromResourceName('customers/1/campaigns/22'), '22')
  assert.equal(idFromResourceName('customers/1/assetGroupListingGroupFilters/7~9'), '9')
  assert.equal(idFromResourceName(undefined), null)
})

test('PMax doar pe feed: ordinea și câmpurile cerute', () => {
  const ops = buildLaunchOperations(growth)
  assert.deepEqual(ops.map(key), [
    'campaignBudgetOperation', 'campaignOperation', 'campaignCriterionOperation', 'campaignCriterionOperation',
    'assetGroupOperation', 'assetGroupListingGroupFilterOperation',
    'campaignConversionGoalOperation', 'campaignConversionGoalOperation',
  ])
  const budget = body(ops[0]).create
  assert.equal(budget.resourceName, 'customers/1234567890/campaignBudgets/-1')
  assert.equal(budget.amountMicros, '80000000')
  assert.equal(budget.explicitlyShared, false, 'PMax nu acceptă bugete partajate')
  assert.equal(budget.deliveryMethod, 'STANDARD')

  const c = body(ops[1]).create
  assert.equal(c.resourceName, 'customers/1234567890/campaigns/-2')
  assert.equal(c.advertisingChannelType, 'PERFORMANCE_MAX')
  assert.equal(c.campaignBudget, budget.resourceName)
  assert.deepEqual(c.shoppingSetting, { merchantId: '555', feedLabel: 'RO' })
  // „Maximizează valoarea conversiilor", fără ROAS țintă
  assert.deepEqual(c.maximizeConversionValue, {})
  assert.equal(c.containsEuPoliticalAdvertising, 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING')
  assert.deepEqual(c.geoTargetTypeSetting, { positiveGeoTargetType: 'PRESENCE' })
  assert.equal(c.finalUrlSuffix, FINAL_URL_SUFFIX)
  assert.deepEqual(c.assetAutomationSettings, [{ assetAutomationType: 'FINAL_URL_EXPANSION_TEXT_ASSET_AUTOMATION', assetAutomationStatus: 'OPTED_OUT' }])
  assert.equal(c.urlExpansionOptOut, undefined, 'câmpul vechi nu mai există în v26')
  assert.equal(c.campaignPriority, undefined)

  assert.deepEqual(body(ops[2]).create, { campaign: c.resourceName, location: { geoTargetConstant: 'geoTargetConstants/2642' } })
  assert.deepEqual(body(ops[3]).create, { campaign: c.resourceName, language: { languageConstant: 'languageConstants/1032' } })

  const group = body(ops[4]).create
  assert.equal(group.resourceName, 'customers/1234567890/assetGroups/-3')
  assert.equal(group.campaign, c.resourceName)
  assert.deepEqual(group.finalUrls, ['https://magazin.ro'])

  // Fără excluderi: o singură rădăcină „tot catalogul", ca în exemplul Google
  assert.deepEqual(body(ops[5]).create, { assetGroup: group.resourceName, type: 'UNIT_INCLUDED', listingSource: 'SHOPPING' })

  // Numai cumpărarea pe site e licitabilă; resursa folosește ID-ul temporar al campaniei
  assert.deepEqual(body(ops[6]), { update: { resourceName: 'customers/1234567890/campaignConversionGoals/-2~PURCHASE~WEBSITE', biddable: true }, updateMask: 'biddable' })
  assert.equal(body(ops[7]).update.biddable, false)
})

test('excluderile: rădăcină SUBDIVISION, câte un nod exclus pe produs și „restul" inclus', () => {
  const ops = pmaxListingOps('1', '-3', { kind: 'exclude_items', item_ids: ['SKU-1', 'sku-1', 'B2'] })
  assert.equal(ops.length, 4, 'rădăcina + 2 produse (SKU-1 = sku-1) + restul')
  const [root, a, b, rest] = ops.map(o => body(o).create)
  assert.equal(root.type, 'SUBDIVISION')
  assert.equal(root.resourceName, 'customers/1/assetGroupListingGroupFilters/-3~-4')
  assert.equal(root.parentListingGroupFilter, undefined)
  assert.equal(a.type, 'UNIT_EXCLUDED')
  assert.deepEqual(a.caseValue, { productItemId: { value: 'sku-1' } })
  assert.equal(a.parentListingGroupFilter, root.resourceName)
  assert.equal(b.caseValue.productItemId.value, 'b2')
  assert.equal(rest.type, 'UNIT_INCLUDED')
  assert.deepEqual(rest.caseValue, { productItemId: {} })
  assert.ok(ops.every(o => body(o).create.listingSource === 'SHOPPING'))
})

test('lista unei grupe: doar produsele ei, restul exclus', () => {
  const ops = pmaxListingOps('1', '9', { kind: 'include_items', item_ids: ['a'] }).map(o => body(o).create)
  assert.equal(ops[1].type, 'UNIT_INCLUDED')
  assert.equal(ops[2].type, 'UNIT_EXCLUDED')
})

test('eticheta Hontrio: filtrul pe custom_label, cu indexul ca enum', () => {
  const ops = pmaxListingOps('1', '9', { kind: 'exclude_label', index: 3, value: 'hontrio_exclude' }).map(o => body(o).create)
  assert.deepEqual(ops[1].caseValue, { productCustomAttribute: { index: 'INDEX3', value: 'hontrio_exclude' } })
  assert.equal(ops[1].type, 'UNIT_EXCLUDED')
  assert.deepEqual(ops[2].caseValue, { productCustomAttribute: { index: 'INDEX3' } })
})

test('Shopping standard: „Maximizează clicurile" cu plafon, grupul fără ofertă, anunțul și arborele', () => {
  const ops = buildLaunchOperations({ ...starter, listing: { kind: 'exclude_items', item_ids: ['x'] }, negatives: [{ text: 'Lampi LED', match: 'PHRASE' }, { text: 'lampi  led', match: 'PHRASE' }] })
  assert.deepEqual(ops.map(key), [
    'campaignBudgetOperation', 'campaignOperation', 'campaignCriterionOperation', 'campaignCriterionOperation',
    'adGroupOperation', 'adGroupAdOperation', 'adGroupCriterionOperation', 'adGroupCriterionOperation', 'adGroupCriterionOperation',
    'campaignConversionGoalOperation', 'campaignConversionGoalOperation',
  ])
  // Ca la PMax: numai cumpărarea pe site e licitabilă, nu și celelalte obiective ale contului (adăugarea în coș)
  assert.deepEqual(body(ops[9]), { update: { resourceName: 'customers/1234567890/campaignConversionGoals/-2~PURCHASE~WEBSITE', biddable: true }, updateMask: 'biddable' })
  assert.deepEqual(body(ops[10]), { update: { resourceName: 'customers/1234567890/campaignConversionGoals/-2~ADD_TO_CART~WEBSITE', biddable: false }, updateMask: 'biddable' })
  const c = body(ops[1]).create
  assert.equal(c.advertisingChannelType, 'SHOPPING')
  assert.deepEqual(c.shoppingSetting, { merchantId: '555', feedLabel: 'RO', campaignPriority: 1 })
  // Licitarea pe vânzări, fără ROAS țintă și fără plafon pe click (08.12.2026)
  assert.deepEqual(c.maximizeConversionValue, {})
  assert.equal(c.targetSpend, undefined)
  assert.equal(c.manualCpc, undefined)
  assert.deepEqual(c.networkSettings, { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false })
  assert.equal(c.containsEuPoliticalAdvertising, 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING')
  assert.equal(c.assetAutomationSettings, undefined)
  // Negativul pe brand: o singură dată (aceeași frază, scrisă diferit), potrivire de frază
  assert.deepEqual(body(ops[3]).create, { campaign: c.resourceName, negative: true, keyword: { text: 'lampi led', matchType: 'PHRASE' } })
  const ag = body(ops[4]).create
  assert.equal(ag.type, 'SHOPPING_PRODUCT_ADS')
  assert.equal(ag.cpcBidMicros, undefined, 'licitează Google, nu o ofertă pe grup')
  assert.deepEqual(body(ops[5]).create, { adGroup: ag.resourceName, status: 'ENABLED', ad: { shoppingProductAd: {} } })
  const [root, excluded, rest] = ops.slice(6).map(o => body(o).create)
  assert.equal(root.listingGroup.type, 'SUBDIVISION')
  assert.equal(root.resourceName, 'customers/1234567890/adGroupCriteria/-3~-4')
  assert.equal(root.cpcBidMicros, undefined, 'o subdiviziune n-are ofertă')
  assert.equal(excluded.negative, true)
  assert.equal(excluded.cpcBidMicros, undefined, 'un nod negativ n-are ofertă')
  assert.equal(excluded.listingGroup.parentAdGroupCriterion, root.resourceName)
  assert.equal(rest.negative, undefined)
  // Google cere oferta pe unitățile incluse (fieldError.REQUIRED la primul client): o unitate din monedă
  assert.equal(rest.cpcBidMicros, '1000000')
  assert.deepEqual(rest.listingGroup.caseValue, { productItemId: {} })
})

test('Shopping fără excluderi: o singură unitate, cu oferta primită', () => {
  const ops = shoppingListingOps('1', '5', { kind: 'all' }, '1540000').map(o => body(o).create)
  assert.equal(ops.length, 1)
  assert.deepEqual(ops[0].listingGroup, { type: 'UNIT' })
  assert.equal(ops[0].cpcBidMicros, '1540000')
  assert.equal(ops[0].negative, undefined)
})

test('oferta pe nod: plafonul, multiplu de unitatea facturabilă; fără plafon, o unitate din monedă', () => {
  assert.equal(listingBidMicros(1.54), '1540000')
  assert.equal(listingBidMicros(1.54, 1_000_000), '2000000')
  assert.equal(listingBidMicros(null), '1000000')
})

test('Shopping: unitatea arborelui primește o ofertă, cum cere Google, deși licitarea pe valoare n-o folosește', () => {
  const ops = buildLaunchOperations(starter)
  assert.deepEqual(body(ops[1]).create.maximizeConversionValue, {})
  assert.equal(ops.map(o => body(o).create).find(c => c?.listingGroup?.type === 'UNIT')?.cpcBidMicros, '1000000')
})

test('trecerea pe vânzări: „Maximizează valoarea conversiilor" fără ROAS țintă, cu masca pe câmpul ROAS-ului', () => {
  assert.deepEqual(valueBiddingOp('1', '9'), {
    campaignOperation: { update: { resourceName: 'customers/1/campaigns/9', maximizeConversionValue: {} }, updateMask: 'maximizeConversionValue.targetRoas' },
  })
})

test('modificările de după lansare: măștile câmpurilor în camelCase', () => {
  assert.deepEqual(budgetOp('1', '7', 96, 10_000), { campaignBudgetOperation: { update: { resourceName: 'customers/1/campaignBudgets/7', amountMicros: '96000000' }, updateMask: 'amountMicros' } })
  assert.deepEqual(euDeclarationOps('1', ['3'])[0], { campaignOperation: { update: { resourceName: 'customers/1/campaigns/3', containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING' }, updateMask: 'containsEuPoliticalAdvertising' } })
})

test('arborele vechi se scoate de la frunze spre rădăcină', () => {
  const ops = removeNodesOps([
    { resourceName: 'r', parent: null },
    { resourceName: 'a', parent: 'r' },
    { resourceName: 's', parent: 'r' },
    { resourceName: 's1', parent: 's' },
  ], 'assetGroupListingGroupFilterOperation')
  const order = ops.map(o => body(o).remove as string)
  assert.equal(order[0], 's1')
  assert.equal(order.at(-1), 'r')
  assert.ok(order.indexOf('s1') < order.indexOf('s'))
})

// Arborele unei grupe la Shopping, cum îl citește fetchListingNodes: rădăcina, produsele incluse, „restul" exclus
const R = 'customers/1/adGroupCriteria/5~1'
const shoppingTree = (items: string[]): ExistingNode[] => [
  { resourceName: R, parent: null, kind: 'subdivision', itemId: null },
  ...items.map((id, i) => ({ resourceName: `customers/1/adGroupCriteria/5~${10 + i}`, parent: R, kind: 'included' as const, itemId: id })),
  { resourceName: 'customers/1/adGroupCriteria/5~2', parent: R, kind: 'excluded', itemId: null },
]

test('schimbările arborelui: doar produsele care au ieșit se scot și doar cele noi se adaugă, sub aceeași rădăcină', () => {
  const ops = listingChangeOps('shopping', '1', '5', shoppingTree(['a', 'b']), { kind: 'include_items', item_ids: ['B', 'c'] }, '1000000')!
  assert.deepEqual(ops.map(o => Object.keys(body(o))[0]), ['remove', 'create'])
  assert.equal(body(ops[0]).remove, 'customers/1/adGroupCriteria/5~10')
  const created = body(ops[1]).create
  assert.deepEqual(created.listingGroup, { type: 'UNIT', caseValue: { productItemId: { value: 'c' } }, parentAdGroupCriterion: R })
  assert.equal(created.cpcBidMicros, '1000000')
  assert.equal(created.negative, undefined)
  assert.equal(created.adGroup, 'customers/1/adGroups/5')
})

test('schimbările arborelui: nimic de trimis când produsele sunt aceleași', () => {
  assert.deepEqual(listingChangeOps('shopping', '1', '5', shoppingTree(['a', 'b']), { kind: 'include_items', item_ids: ['b', 'a'] }, '1000000'), [])
})

test('schimbările arborelui la Performance Max: excluderile noi sunt unități excluse sub rădăcină', () => {
  const root = 'customers/1/assetGroupListingGroupFilters/7~1'
  const nodes: ExistingNode[] = [
    { resourceName: root, parent: null, kind: 'subdivision', itemId: null },
    { resourceName: 'customers/1/assetGroupListingGroupFilters/7~3', parent: root, kind: 'excluded', itemId: 'x' },
    { resourceName: 'customers/1/assetGroupListingGroupFilters/7~2', parent: root, kind: 'included', itemId: null },
  ]
  const ops = listingChangeOps('performance_max', '1', '7', nodes, { kind: 'exclude_items', item_ids: ['x', 'y'] })!
  assert.equal(ops.length, 1)
  assert.deepEqual(body(ops[0]).create, {
    assetGroup: 'customers/1/assetGroups/7', type: 'UNIT_EXCLUDED', listingSource: 'SHOPPING',
    caseValue: { productItemId: { value: 'y' } }, parentListingGroupFilter: root,
  })
})

test('schimbările arborelui: altă formă decât lista dorită înseamnă arborele refăcut întreg (null)', () => {
  const tree = shoppingTree(['a'])
  // Lista dorită este de alt fel (excluderi, nu produse incluse) sau goală
  assert.equal(listingChangeOps('shopping', '1', '5', tree, { kind: 'exclude_items', item_ids: ['a'] }, '1'), null)
  assert.equal(listingChangeOps('shopping', '1', '5', tree, { kind: 'include_items', item_ids: [] }, '1'), null)
  assert.equal(listingChangeOps('shopping', '1', '5', tree, { kind: 'all' }, '1'), null)
  // Arborele după etichetă (două unități fără produs), o rădăcină care este unitate, un nod adânc, un nod citit fără fel
  const label: ExistingNode[] = [tree[0], { ...tree[2], kind: 'included' }, tree[2]]
  assert.equal(listingChangeOps('shopping', '1', '5', label, { kind: 'include_items', item_ids: ['a'] }, '1'), null)
  assert.equal(listingChangeOps('shopping', '1', '5', [{ resourceName: R, parent: null, kind: 'included', itemId: null }], { kind: 'include_items', item_ids: ['a'] }, '1'), null)
  assert.equal(listingChangeOps('shopping', '1', '5', [...tree, { resourceName: 'x', parent: 'customers/1/adGroupCriteria/5~10', kind: 'included', itemId: 'z' }], { kind: 'include_items', item_ids: ['a'] }, '1'), null)
  assert.equal(listingChangeOps('shopping', '1', '5', tree.map(n => ({ ...n, kind: undefined })), { kind: 'include_items', item_ids: ['a'] }, '1'), null)
  // Un arbore cu doar „restul" nu arată după ce este împărțit
  assert.equal(listingChangeOps('shopping', '1', '5', shoppingTree([]), { kind: 'include_items', item_ids: ['a'] }, '1'), null)
})

test('schimbările mari pleacă în cereri de cel mult 5.000 de operații', () => {
  const ops = listingChangeOps('shopping', '1', '5', shoppingTree(['a']), { kind: 'include_items', item_ids: Array.from({ length: 12_000 }, (_, i) => `p${i}`) }, '1')!
  assert.equal(ops.length, 12_001)
  assert.deepEqual(inBatches(ops).map(b => b.length), [5_000, 5_000, 2_001])
  assert.deepEqual(inBatches([]), [])
})

test('lansarea: verificarea separată doar la cererile mici, așteptarea crește cu arborele, până la 200 de secunde', () => {
  assert.equal(CHECK_FIRST_MAX_OPS, 1_000)
  assert.equal(createTimeoutMs(40), 60_600)
  assert.equal(createTimeoutMs(6_715), 160_725)
  assert.equal(createTimeoutMs(50_000), 200_000)
})

test('perioada campaniei: începutul și sfârșitul ca dată-oră Google, schimbarea sfârșitului', () => {
  const ops = buildLaunchOperations({ ...starter, startDateTime: startOfDay('2026-11-20'), endDateTime: endOfDay('2026-11-30') })
  const created = body(ops.find(o => key(o) === 'campaignOperation')!).create
  assert.equal(created.startDateTime, '2026-11-20 00:00:00')
  assert.equal(created.endDateTime, '2026-11-30 23:59:59')
  // Fără perioadă: câmpurile lipsesc (Google: de acum, fără sfârșit)
  const plain = body(buildLaunchOperations(starter).find(o => key(o) === 'campaignOperation')!).create
  assert.equal('startDateTime' in plain, false)
  assert.deepEqual(endDateOp('1', '22', endOfDay('2026-12-24')), {
    campaignOperation: { update: { resourceName: 'customers/1/campaigns/22', endDateTime: '2026-12-24 23:59:59' }, updateMask: 'endDateTime' },
  })
  // Golit = fără sfârșit
  assert.deepEqual(endDateOp('1', '22', null), { campaignOperation: { update: { resourceName: 'customers/1/campaigns/22' }, updateMask: 'endDateTime' } })
})

test('cuvintele negative: fără semne nepermise, cel mult 10 cuvinte și 80 de caractere; un termen gol se sare', () => {
  assert.equal(cleanKeyword('Lustră LED 50% reducere!'), 'lustră led 50 reducere')
  assert.equal(cleanKeyword('bec e27 (rgb) {smart} ; 12v'), 'bec e27 rgb smart 12v')
  // Unsprezece cuvinte → primele zece
  assert.equal(cleanKeyword('a1 b2 c3 d4 e5 f6 g7 h8 i9 j10 k11'), 'a1 b2 c3 d4 e5 f6 g7 h8 i9 j10')
  // Peste 80 de caractere: tăiat la un cuvânt întreg
  const long = cleanKeyword(`${'x'.repeat(40)} ${'y'.repeat(30)} ${'z'.repeat(20)}`)
  assert.equal(long, `${'x'.repeat(40)} ${'y'.repeat(30)}`)
  assert.ok(long.length <= 80)
  // Semnele permise rămân în cuvânt, nu la capete
  assert.equal(cleanKeyword("-led- 1.5w men's"), "led 1.5w men's")
  assert.equal(cleanKeyword('!!! %%%'), '')
  const ops = addNegativesOps('1', '22', [
    { text: '%%%', match: 'EXACT' },
    { text: 'Lampă  Ieftină', match: 'EXACT' },
    { text: 'lampă ieftină!', match: 'EXACT' },
  ])
  // Golul a sărit, dublura (aceeași după curățare) la fel
  assert.equal(ops.length, 1)
  assert.deepEqual(body(ops[0]).create.keyword, { text: 'lampă ieftină', matchType: 'EXACT' })
})
