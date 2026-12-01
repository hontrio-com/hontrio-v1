import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ORDERS_FULL_EVERY_MS, ordersDue, pendingLines, sameJson, unitBatches } from '@/lib/commerce/write'
import type { LineRow, OfferRow } from '@/lib/commerce/rows'

// Scrierile sincronizării (migrations/042): ofertele unui produs pleacă
// întotdeauna împreună (altfel ar fi șterse ca dispărute), comenzile se
// recitesc complet o dată pe săptămână, iar datele magazinului se compară
// fără să conteze ordinea cheilor.

function offer(id: string, product: string): OfferRow {
  return {
    store_id: 's', user_id: 'u', offer_id: id, external_product_id: product, item_group_id: null, title: id,
    product_name: product, variant_title: null, category: null, url: null, image_url: null, price: 1,
    compare_at_price: null, currency: 'RON', available: true, stock: null, sku: null, gtin: null, mpn: null,
    brand: null, custom_labels: {}, source_updated_at: null, synced_at: '2026-12-01T00:00:00Z',
  }
}

test('unitBatches: a product never splits across requests and every unit is sent', () => {
  const rows = [
    ...Array.from({ length: 3 }, (_, i) => offer(`a${i}`, 'A')),
    ...Array.from({ length: 4 }, (_, i) => offer(`b${i}`, 'B')),
    ...Array.from({ length: 2 }, (_, i) => offer(`c${i}`, 'C')),
  ]
  const batches = unitBatches(rows, ['A', 'B', 'C', 'D'], 'external_product_id', 5)
  // A (3) fits, B (4) would overflow → new batch; C (2) overflows B's batch → new batch; D has no offers
  assert.deepEqual(batches.map(b => b.units), [['A'], ['B'], ['C', 'D']])
  for (const b of batches) {
    for (const r of b.rows) assert.ok(b.units.includes(r.external_product_id))
  }
  assert.equal(batches.flatMap(b => b.rows).length, rows.length)
})

test('unitBatches: a product bigger than the limit stays whole', () => {
  const rows = Array.from({ length: 12 }, (_, i) => offer(`x${i}`, 'X'))
  const batches = unitBatches(rows, ['X'], 'external_product_id', 5)
  assert.equal(batches.length, 1)
  assert.equal(batches[0].rows.length, 12)
})

test('unitBatches: a product with no offers left is still sent (its old offers get deleted)', () => {
  const batches = unitBatches([], ['GONE'], 'external_product_id')
  assert.deepEqual(batches, [{ rows: [], units: ['GONE'] }])
})

test('unitBatches by offer_id (Gomag, OpenCart: one offer per product)', () => {
  const batches = unitBatches([offer('1', 'p1'), offer('2', 'p2')], ['1', '2', '3'], 'offer_id', 500)
  assert.deepEqual(batches, [{ rows: [offer('1', 'p1'), offer('2', 'p2')], units: ['1', '2', '3'] }])
})

test('ordersDue: weekly, and always at connect or on "Sincronizează acum"', () => {
  const now = Date.parse('2026-12-01T12:00:00Z')
  const recent = new Date(now - ORDERS_FULL_EVERY_MS + 3_600_000).toISOString()
  const old = new Date(now - ORDERS_FULL_EVERY_MS).toISOString()
  assert.equal(ordersDue({ orders_full_sync_at: recent, orders_watermark: recent }, false, now), false)
  assert.equal(ordersDue({ orders_full_sync_at: old, orders_watermark: recent }, false, now), true)
  assert.equal(ordersDue({ orders_full_sync_at: recent, orders_watermark: recent }, true, now), true)
  assert.equal(ordersDue({ orders_full_sync_at: null, orders_watermark: recent }, false, now), true)
  assert.equal(ordersDue({ orders_full_sync_at: recent, orders_watermark: null }, false, now), true)
})

test('sameJson ignores key order and keys left undefined', () => {
  assert.equal(sameJson({ a: 1, b: { c: 2, d: [1, 2] } }, { b: { d: [1, 2], c: 2 }, a: 1 }), true)
  assert.equal(sameJson({ a: 1, gone: undefined }, { a: 1 }), true)
  assert.equal(sameJson({ a: null }, { a: null }), true)
  assert.equal(sameJson({ a: 1 }, { a: 2 }), false)
  assert.equal(sameJson([1, 2], [2, 1]), false)
  assert.equal(sameJson('x', 'x'), true)
  assert.equal(sameJson(undefined, null), true)
})

test('pendingLines drops order_id and keeps the rest', () => {
  const line: LineRow = {
    order_id: 'ext-1', store_id: 's', position: 0, external_product_id: 'p', offer_id: 'o', name: 'n',
    variant_title: null, quantity: 1, unit_price: 2, is_extra: false, synced_at: 't',
  }
  const [p] = pendingLines([line])
  assert.equal('order_id' in p, false)
  assert.equal(p.offer_id, 'o')
  assert.equal(p.position, 0)
})

test('idleDelayMs: a quiet store is asked less and less often, an active owner keeps it at 10 minutes', async () => {
  const { idleDelayMs } = await import('@/lib/commerce/sync')
  const min = 60_000
  assert.equal(idleDelayMs(0, false), 10 * min)
  assert.equal(idleDelayMs(1, false), 20 * min)
  assert.equal(idleDelayMs(2, false), 40 * min)
  assert.equal(idleDelayMs(3, false), 60 * min)
  assert.equal(idleDelayMs(15, false), 60 * min)
  assert.equal(idleDelayMs(15, true), 10 * min)
})
