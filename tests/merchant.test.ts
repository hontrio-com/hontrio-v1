import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { McProduct } from '@/lib/merchant/api'
import {
  dominantFeed, foreignItems, freeLabelIndex, matchProducts, normalizeLink, ownStatusHolds, replacesPlatformStatus, shoppingIssues, shoppingStatus,
  type OfferRef,
} from '@/lib/merchant/match'
import { afterSyncSkip, isStatementTimeout, MERCHANT_MIN_GAP_MS, MERCHANT_MIN_TIME_MS, MIN_WRITE_PART, wantedLabel, writeInParts } from '@/lib/merchant/sync'
import { withGoogleNote } from '@/lib/commerce/sync-note'
import type { TFunction } from '@/lib/i18n/translate'

// Potrivirea produselor din Merchant Center cu ofertele magazinului, pe
// formatele de ID ale aplicațiilor de feed, și starea lor la Shopping.

const mc = (offerId: string, over: Partial<McProduct> = {}): McProduct => ({
  name: `accounts/1/products/ro~RO~${offerId}`, offerId, contentLanguage: 'ro', feedLabel: 'RO', dataSource: 'accounts/1/dataSources/10', ...over,
})
const ref = (offer_id: string, over: Partial<OfferRef> = {}): OfferRef => ({ offer_id, external_product_id: offer_id, sku: null, gtin: null, url: null, ...over })

test('Edinio: ID-ul ofertei e chiar ID-ul din Merchant Center', () => {
  const m = matchProducts('edinio', [ref('p1'), ref('p2_v3', { external_product_id: 'p2' })], [mc('p1'), mc('P2_V3')])
  assert.equal(m.get('p1')!.offerId, 'p1')
  assert.equal(m.get('p2_v3')!.offerId, 'P2_V3', 'fără să țină cont de litere mari')
})

test('WooCommerce: gla_{id}, woocommerce_gpf_{id}, SKU', () => {
  const m = matchProducts('woocommerce', [ref('5'), ref('6'), ref('7', { sku: 'LMP-7' })], [mc('gla_5'), mc('woocommerce_gpf_6'), mc('lmp-7')])
  assert.equal(m.get('5')!.offerId, 'gla_5')
  assert.equal(m.get('6')!.offerId, 'woocommerce_gpf_6')
  assert.equal(m.get('7')!.offerId, 'lmp-7')
})

test('Shopify: shopify_{ȚARĂ}_{produs}_{variantă} după variantă', () => {
  const m = matchProducts('shopify', [ref('456', { external_product_id: '123' })], [mc('shopify_RO_123_456'), mc('shopify_RO_123_999')])
  assert.equal(m.get('456')!.offerId, 'shopify_RO_123_456')
})

test('link și GTIN, doar pe ce a rămas; linkul doar la produsele simple', () => {
  const products = [
    mc('x1', { productAttributes: { link: 'https://www.magazin.ro/produs/lampa/?utm=x' } }),
    mc('x2', { productAttributes: { gtins: ['05941234567890'] } }),
    mc('x3', { productAttributes: { link: 'https://magazin.ro/produs/varianta' } }),
  ]
  const m = matchProducts('woocommerce', [
    ref('1', { url: 'http://magazin.ro/produs/lampa' }),
    ref('2', { gtin: '5941234567890' }),
    // Variantă: împarte pagina cu produsul, deci linkul nu o identifică
    ref('3', { external_product_id: '30', url: 'https://magazin.ro/produs/varianta' }),
  ], products)
  assert.equal(m.get('1')!.offerId, 'x1')
  assert.equal(m.get('2')!.offerId, 'x2')
  assert.equal(m.has('3'), false)
  assert.equal(normalizeLink('https://WWW.Magazin.ro/a%C8%99a/'), 'magazin.ro/așa')
})

test('același produs în mai multe feeduri: se ia eticheta magazinului; un produs se potrivește o singură dată', () => {
  const m = matchProducts('edinio', [ref('p1')], [mc('p1', { feedLabel: 'MD', name: 'a' }), mc('p1', { feedLabel: 'RO', name: 'b' })], 'RO')
  assert.equal(m.get('p1')!.feedLabel, 'RO')
  const once = matchProducts('woocommerce', [ref('1', { sku: 'S' }), ref('2', { sku: 'S' })], [mc('s')])
  assert.equal(once.size, 1)
})

test('starea la Shopping în țara campaniei și problemele care contează', () => {
  const p = mc('a', {
    productStatus: {
      destinationStatuses: [
        { reportingContext: 'SHOPPING_ADS', approvedCountries: ['RO'], disapprovedCountries: ['MD'] },
        { reportingContext: 'FREE_LISTINGS', disapprovedCountries: ['RO'] },
      ],
      itemLevelIssues: [
        { code: 'image_too_small', severity: 'DEMOTED', reportingContext: 'SHOPPING_ADS', description: 'Image too small', applicableCountries: ['RO'] },
        { code: 'missing_gtin', severity: 'NOT_IMPACTED', reportingContext: 'SHOPPING_ADS', description: 'Missing GTIN' },
        { code: 'policy', severity: 'DISAPPROVED', reportingContext: 'SHOPPING_ADS', description: 'Policy', applicableCountries: ['MD'] },
      ],
    },
  })
  assert.equal(shoppingStatus(p, 'RO'), 'active')
  assert.equal(shoppingStatus(p, 'MD'), 'disapproved')
  assert.equal(shoppingStatus(mc('b'), 'RO'), null)
  assert.deepEqual(shoppingIssues(p, 'RO').map(i => i.code), ['image_too_small'])
})

test('un produs „limitat” în Merchant Center rulează la reclame: alte destinații și verificarea neîncheiată nu îl fac respins', () => {
  type Issue = NonNullable<NonNullable<McProduct['productStatus']>['itemLevelIssues']>[number]
  const product = (shopping: { approved?: string[]; pending?: string[]; disapproved?: string[] }, issues: Issue[] = []) => mc('a', {
    productStatus: {
      destinationStatuses: [
        { reportingContext: 'SHOPPING_ADS', approvedCountries: shopping.approved, pendingCountries: shopping.pending, disapprovedCountries: shopping.disapproved },
        { reportingContext: 'FREE_LISTINGS', disapprovedCountries: ['RO'] },
      ],
      itemLevelIssues: issues,
    },
  })
  const review = (context: string): Issue => ({ code: `pending_initial_policy_review_${context.toLowerCase()}`, severity: 'DISAPPROVED', reportingContext: context, description: 'Pending initial review', applicableCountries: ['RO'] })
  const policy: Issue = { code: 'misrepresentation', severity: 'DISAPPROVED', resolution: 'merchant_action', reportingContext: 'SHOPPING_ADS', description: 'Misrepresentation', applicableCountries: ['RO'] }

  // Aprobat la reclame, respins și în verificare la listările gratuite (ce Edinio numește „respins”)
  const limited = product({ approved: ['RO'] }, [review('FREE_LISTINGS')])
  assert.equal(shoppingStatus(limited, 'RO'), 'active')
  assert.deepEqual(shoppingIssues(limited, 'RO'), [])

  // Prima verificare la reclame: Google o dă cu gravitatea DISAPPROVED, dar produsul este în verificare
  assert.equal(shoppingStatus(product({ pending: ['RO'] }, [review('SHOPPING_ADS')]), 'RO'), 'pending')
  assert.equal(shoppingStatus(product({ disapproved: ['RO'] }, [review('SHOPPING_ADS')]), 'RO'), 'pending')
  assert.equal(shoppingStatus(product({ disapproved: ['RO'] }, [{ code: 'image_link_pending_crawl', severity: 'DISAPPROVED', reportingContext: 'SHOPPING_ADS' }]), 'RO'), 'pending')
  assert.equal(shoppingStatus(product({ disapproved: ['RO'] }, [{ code: 'policy_check', severity: 'DISAPPROVED', resolution: 'PENDING_PROCESSING', reportingContext: 'SHOPPING_ADS' }]), 'RO'), 'pending')

  // O problemă adevărată lângă verificare, sau nicio problemă numită: respins
  assert.equal(shoppingStatus(product({ disapproved: ['RO'] }, [review('SHOPPING_ADS'), policy]), 'RO'), 'disapproved')
  assert.equal(shoppingStatus(product({ disapproved: ['RO'] }), 'RO'), 'disapproved')
  // Verificarea din altă țară sau de la altă destinație nu schimbă nimic
  assert.equal(shoppingStatus(product({ disapproved: ['RO'] }, [{ ...review('SHOPPING_ADS'), applicableCountries: ['MD'] }, review('FREE_LISTINGS')]), 'RO'), 'disapproved')
})

test('starea citită de Hontrio ia locul celei spuse de platformă doar când are un verdict', () => {
  const blocking = [{ code: 'homepage_not_claimed', severity: 'DISAPPROVED', attribute: null, description: 'Unclaimed website', documentation: null }]
  const demoted = [{ code: 'image_too_small', severity: 'DEMOTED', attribute: null, description: 'Image too small', documentation: null }]
  assert.equal(replacesPlatformStatus('active', []), true)
  assert.equal(replacesPlatformStatus('pending', blocking), true)
  assert.equal(replacesPlatformStatus('disapproved', blocking), true, 'Google numește problema: produsul iese din campanii')
  assert.equal(replacesPlatformStatus('disapproved', []), false, 'fără nicio problemă numită, rămâne starea platformei')
  assert.equal(replacesPlatformStatus('disapproved', demoted), false)
  assert.equal(replacesPlatformStatus(null, blocking), false, 'produs negăsit sau fără reclame Shopping în țara campaniei')

  // Verdictul ține cât timp contul chiar se citește: 3 zile de la ultima citire întreagă
  const now = Date.parse('2026-12-06T12:00:00Z')
  assert.equal(ownStatusHolds('2026-12-05T23:17:00Z', now), true)
  assert.equal(ownStatusHolds('2026-12-03T12:00:01Z', now), true)
  assert.equal(ownStatusHolds('2026-12-03T12:00:00Z', now), false)
  assert.equal(ownStatusHolds('2026-11-29T05:15:00Z', now), false, 'acces Google retras de o săptămână: trece cuvântul platformei')
  assert.equal(ownStatusHolds(null, now), false, 'contul nu s-a citit niciodată întreg')
})

test('eticheta liberă pentru Hontrio și feedul dominant', () => {
  assert.equal(freeLabelIndex([mc('a', { productAttributes: { customLabel0: 'x', customLabel1: 'y' } }), mc('b')]), 2)
  assert.equal(freeLabelIndex([mc('a', { productAttributes: { customLabel0: '1', customLabel1: '1', customLabel2: '1', customLabel3: '1', customLabel4: '1' } })]), null)
  assert.deepEqual(dominantFeed([mc('a'), mc('b'), mc('c', { feedLabel: 'MD' })]), { feedLabel: 'RO', contentLanguage: 'ro' })
})

test('eticheta din sursa suplimentară: pusă, scoasă, sau lăsată cum e de cine nu știe ce rulează', () => {
  const labels = new Map([['a', 'hontrio_exclude']])
  assert.equal(wantedLabel(labels, 2, 'a', null), 'hontrio_exclude')
  assert.equal(wantedLabel(labels, 2, 'b', 'hontrio_exclude'), null, 'o ofertă care nu mai e exclusă își pierde eticheta')
  assert.equal(wantedLabel(null, 2, 'a', 'hontrio_exclude'), null, 'niciun arbore n-o mai folosește: se scoate')
  assert.equal(wantedLabel(labels, null, 'a', null), null, 'fără custom_label liber nu se pune nimic')
  // 'keep': o reîmprospătare care nu știe ce campanii rulează nu atinge etichetele
  assert.equal(wantedLabel('keep', 2, 'a', 'hontrio_exclude'), 'hontrio_exclude')
  assert.equal(wantedLabel('keep', 2, 'b', null), null)
})

test('produsele străine din Merchant Center: aceeași etichetă de feed și pot rula în țară', () => {
  const status = (approved: string[] = [], pending: string[] = [], disapproved: string[] = []): Partial<McProduct> => ({
    productStatus: { destinationStatuses: [{ reportingContext: 'SHOPPING_ADS', approvedCountries: approved, pendingCountries: pending, disapprovedCountries: disapproved }] },
  })
  const products = [
    mc('own-1', status(['RO'])),
    mc('old-site-1', status(['RO'])),
    mc('old-site-2', status([], ['RO'])),
    mc('old-site-3', status([], [], ['RO'])),
    mc('other-feed', { ...status(['RO']), feedLabel: 'MD' }),
    mc('other-country', status(['BG'])),
    mc('no-status'),
  ]
  const own = new Set(['own-1'])
  // Doar cele care ar intra în campanie: eticheta RO, aprobate sau în verificare în RO
  assert.deepEqual(foreignItems(products, own, 'RO', 'RO'), ['old-site-1', 'old-site-2'])
  // Eticheta de feed se compară fără majuscule și spații
  assert.deepEqual(foreignItems(products, own, ' ro ', 'RO'), ['old-site-1', 'old-site-2'])
  // Fără etichetă de feed în campanie intră toate etichetele
  assert.deepEqual(foreignItems(products, own, null, 'RO').sort(), ['old-site-1', 'old-site-2', 'other-feed'])
  // Un cont doar cu produsele magazinului: nimic străin
  assert.deepEqual(foreignItems([mc('own-1', status(['RO']))], own, 'RO', 'RO'), [])
})

test('„Sincronizează acum” citește și Merchant Center doar când are ce citi, are timp și nu a citit adineauri', () => {
  const now = Date.parse('2026-12-06T20:00:00Z')
  const base = { googleActive: true, syncedAt: '2026-12-06T09:15:20Z', nowMs: now, deadlineMs: now + 200_000 }
  assert.equal(afterSyncSkip(base), null)
  // un cont necitit niciodată se citește
  assert.equal(afterSyncSkip({ ...base, syncedAt: null }), null)
  // fără cont Google legat (sau cu accesul retras) nu se încearcă nimic
  assert.equal(afterSyncSkip({ ...base, googleActive: false }), 'no_google')
  assert.equal(afterSyncSkip({ ...base, googleActive: false, syncedAt: null }), 'no_google')
  // sincronizarea magazinului a luat aproape tot timpul cererii
  assert.equal(afterSyncSkip({ ...base, deadlineMs: now + MERCHANT_MIN_TIME_MS - 1 }), 'no_time')
  assert.equal(afterSyncSkip({ ...base, deadlineMs: now + MERCHANT_MIN_TIME_MS }), null)
  assert.equal(afterSyncSkip({ ...base, deadlineMs: now - 1 }), 'no_time')
  // contul a fost citit adineauri (a doua apăsare la rând)
  assert.equal(afterSyncSkip({ ...base, syncedAt: new Date(now - MERCHANT_MIN_GAP_MS + 1).toISOString() }), 'recent')
  assert.equal(afterSyncSkip({ ...base, syncedAt: new Date(now - MERCHANT_MIN_GAP_MS).toISOString() }), null)
})

test('mesajul sincronizării spune ce s-a întâmplat cu stările de la Google', () => {
  const t = ((key: string) => `[${key}]`) as unknown as TFunction
  assert.equal(withGoogleNote(t, 'Gata.', 'synced'), 'Gata. [catalog.sync_google_done]')
  assert.equal(withGoogleNote(t, 'Gata.', 'failed'), 'Gata. [catalog.sync_google_failed]')
  // o citire sărită sau tăiată de timp nu adaugă nimic (un răspuns de la codul vechi nu are câmpul)
  for (const google of ['partial', null, undefined, 'altceva']) assert.equal(withGoogleNote(t, 'Gata.', google), 'Gata.')
})

test('un lot oprit de limita de timp a bazei se împarte și se reîncearcă, fără să piardă sau să dubleze rânduri', async () => {
  const timeout = { code: '57014', message: 'canceling statement due to statement timeout' }
  assert.equal(isStatementTimeout(timeout), true)
  assert.equal(isStatementTimeout({ message: 'canceling statement due to statement timeout' }), true)
  assert.equal(isStatementTimeout({ code: '23505', message: 'duplicate key value' }), false)
  assert.equal(isStatementTimeout(null), false)

  const rows = Array.from({ length: 1234 }, (_, i) => i)

  // baza încape: loturile pleacă întregi, în ordine
  const calm: number[][] = []
  assert.equal(await writeInParts(rows, 500, async part => { calm.push(part); return { data: part.length, error: null } }, 'scriere'), 1234)
  assert.deepEqual(calm.map(p => p.length), [500, 500, 234])
  assert.deepEqual(calm.flat(), rows)

  // baza duce doar 150 de rânduri într-o interogare: loturile se împart până încap
  const written: number[][] = []
  let refused = 0
  const tight = async (part: number[]) => {
    if (part.length > 150) { refused++; return { data: null, error: timeout } }
    written.push(part)
    return { data: part.length, error: null }
  }
  assert.equal(await writeInParts(rows, 500, tight, 'scriere'), 1234)
  assert.ok(refused > 0)
  assert.ok(written.every(p => p.length <= 150))
  // fiecare rând s-a scris o singură dată, în ordinea lui
  assert.deepEqual(written.flat(), rows)

  // un singur lot greu (o oprire trecătoare a bazei): doar el se reia
  let once = true
  const hiccup: number[][] = []
  assert.equal(await writeInParts(rows, 500, async part => {
    if (once && part[0] === 500) { once = false; return { data: null, error: timeout } }
    hiccup.push(part)
    return { data: part.length, error: null }
  }, 'scriere'), 1234)
  assert.deepEqual(hiccup.map(p => p.length), [500, 250, 250, 234])
  assert.deepEqual(hiccup.flat(), rows)

  // altă eroare nu se reîncearcă
  let calls = 0
  await assert.rejects(writeInParts(rows, 500, async () => { calls++; return { data: null, error: { code: '42703', message: 'column does not exist' } } }, 'scriere'), /scriere: column does not exist/)
  assert.equal(calls, 1)

  // baza nu duce nici lotul cel mai mic: eroarea urcă, nu se învârte la nesfârșit
  const sizes: number[] = []
  await assert.rejects(writeInParts(rows, 500, async part => { sizes.push(part.length); return { data: null, error: timeout } }, 'scriere'), /scriere: canceling statement/)
  assert.equal(sizes.at(-1)! <= MIN_WRITE_PART, true)
  assert.ok(sizes.length < 10)

  // nimic de scris
  assert.equal(await writeInParts([], 500, async () => { throw new Error('nu se cheamă') }, 'scriere'), 0)
})
