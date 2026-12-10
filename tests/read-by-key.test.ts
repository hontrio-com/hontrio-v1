import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readAllByKey, PAGE_SIZE } from '@/lib/ads/read-all'

// Citirea pe chei a tabelelor mari (catalogul): fiecare pagină începe după ultima cheie a celei dinainte, fără OFFSET.

const keys = (n: number) => Array.from({ length: n }, (_, i) => `k${String(i).padStart(6, '0')}`)

function source(all: string[]) {
  const calls: (string | null)[] = []
  const fetchPage = (after: string | null, size: number) => {
    calls.push(after)
    const data = all.filter(k => after === null || k > after).slice(0, size).map(k => ({ offer_id: k }))
    return Promise.resolve({ data, error: null })
  }
  return { calls, fetchPage }
}

test('citește tot catalogul, fiecare pagină după ultima cheie a celei dinainte', async () => {
  const all = keys(2 * PAGE_SIZE + 17)
  const s = source(all)
  const rows = await readAllByKey(o => o.offer_id, s.fetchPage)
  assert.deepEqual(rows.map(r => r.offer_id), all)
  assert.deepEqual(s.calls, [null, all[PAGE_SIZE - 1], all[2 * PAGE_SIZE - 1]])
})

test('un catalog de fix o pagină se oprește la pagina goală de după ea', async () => {
  const all = keys(PAGE_SIZE)
  const s = source(all)
  const rows = await readAllByKey(o => o.offer_id, s.fetchPage)
  assert.equal(rows.length, PAGE_SIZE)
  assert.deepEqual(s.calls, [null, all[PAGE_SIZE - 1]])
})

test('un catalog gol întoarce o listă goală după o singură cerere', async () => {
  const s = source([])
  assert.deepEqual(await readAllByKey(o => o.offer_id, s.fetchPage), [])
  assert.deepEqual(s.calls, [null])
})

test('o eroare la o pagină se aruncă', async () => {
  await assert.rejects(
    readAllByKey<{ offer_id: string }>(o => o.offer_id, () => Promise.resolve({ data: null, error: { message: 'timeout' } })),
    /timeout/,
  )
})
