import { test } from 'node:test'
import assert from 'node:assert/strict'
import { errorDetails } from '@/lib/logger'

test('detaliile scurte ale unei erori se păstrează întocmai', () => {
  assert.deepEqual(errorDetails({ userId: 'u1', storeId: 's1', error: 'boom', code: 502 }), { userId: 'u1', storeId: 's1', error: 'boom', code: 502 })
  assert.equal(errorDetails(undefined), null)
})

test('detaliile prea lungi păstrează identificatorii și începutul, nu se pierd cu totul', () => {
  const details = Array.from({ length: 40 }, (_, i) => ({ code: 'mutateError.RESOURCE_NOT_FOUND', field: `operations[${i}].create.listing_group`, message: 'x'.repeat(60) }))
  const out = errorDetails({ userId: 'u1', storeId: 's1', reason: 'google_error', error: 'e'.repeat(900), details })
  assert.ok(out)
  assert.equal(out.truncated, true)
  assert.equal(out.userId, 'u1')
  assert.equal(out.storeId, 's1')
  assert.equal(out.reason, 'google_error')
  assert.equal(String(out.error).length, 301)
  assert.equal(typeof out.raw, 'string')
  assert.ok(JSON.stringify(out).length <= 4000)
})

test('detaliile care nu se pot scrie ca JSON dau null, nu o excepție', () => {
  const loop: Record<string, unknown> = {}
  loop.self = loop
  assert.equal(errorDetails(loop), null)
})
