import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pageItems } from '@/lib/pagination'

// Paginația listelor: numerele de pagină, cu „…” unde lipsesc pagini

test('puține pagini: toate numerele, fără „…”', () => {
  assert.deepEqual(pageItems(1, 1), [1])
  assert.deepEqual(pageItems(3, 5), [1, 2, 3, 4, 5])
  assert.deepEqual(pageItems(7, 7), [1, 2, 3, 4, 5, 6, 7])
  assert.deepEqual(pageItems(1, 0), [])
})

test('multe pagini: prima, ultima, cea de acum cu vecinele ei și „…” între ele', () => {
  assert.deepEqual(pageItems(1, 44), [1, 2, 3, 4, 5, 'gap-end', 44])
  assert.deepEqual(pageItems(4, 44), [1, 2, 3, 4, 5, 'gap-end', 44])
  assert.deepEqual(pageItems(5, 44), [1, 'gap-start', 4, 5, 6, 'gap-end', 44])
  assert.deepEqual(pageItems(20, 44), [1, 'gap-start', 19, 20, 21, 'gap-end', 44])
  assert.deepEqual(pageItems(41, 44), [1, 'gap-start', 40, 41, 42, 43, 44])
  assert.deepEqual(pageItems(44, 44), [1, 'gap-start', 40, 41, 42, 43, 44])
})

test('rândul are mereu același număr de locuri, iar pagina de acum este în el', () => {
  for (const pages of [8, 9, 44, 883]) {
    for (let page = 1; page <= pages; page++) {
      const items = pageItems(page, pages)
      assert.equal(items.length, 7, `${page}/${pages}`)
      assert.ok(items.includes(page), `${page}/${pages}`)
      assert.equal(items[0], 1)
      assert.equal(items[6], pages)
      const numbers = items.filter((x): x is number => typeof x === 'number')
      assert.deepEqual(numbers, [...numbers].sort((a, b) => a - b))
    }
  }
})

test('o pagină în afara listei se arată ca prima sau ultima', () => {
  assert.deepEqual(pageItems(0, 44), pageItems(1, 44))
  assert.deepEqual(pageItems(999, 44), pageItems(44, 44))
  assert.deepEqual(pageItems(2, 44, 2), [1, 2, 3, 4, 5, 6, 7, 'gap-end', 44])
})
