import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cronHealth } from '@/lib/admin/cron-health'

const failed = (n: string) => n === 'error' || n.startsWith('error ') || n === 'google_error'
const skipped = (n: string) => n === 'skipped_time' || n === 'locked'

test('bătaia cronului: roșie doar când toate magazinele încercate (cel puțin două) au picat', () => {
  assert.deepEqual(cronHealth([], failed, skipped), { ok: true, summary: '0 magazine' })
  assert.deepEqual(cronHealth(['ok days=3', 'ok days=1'], failed, skipped), { ok: true, summary: '2 magazine' })
  // Un singur magazin picat spune ceva despre magazin, nu despre cron
  assert.deepEqual(cronHealth(['google_error'], failed, skipped), { ok: true, summary: '1 magazine, 1 eșuate' })
  assert.deepEqual(cronHealth(['google_error', 'ok days=2'], failed, skipped), { ok: true, summary: '2 magazine, 1 eșuate' })
  assert.deepEqual(cronHealth(['google_error', 'error fetch failed'], failed, skipped), { ok: false, summary: '2 magazine, 2 eșuate' })
  // Cele sărite (timp, altă trecere în lucru) nu se numără nici ca încercate, nici ca picate
  assert.deepEqual(cronHealth(['google_error', 'skipped_time', 'locked'], failed, skipped), { ok: true, summary: '3 magazine, 1 eșuate' })
  // Rezultatele așteptate care nu sunt „ok” (fără plan, factură neplătită) nu sunt eșecuri
  assert.equal(cronHealth(['no_plan', 'billing_suspended'], failed, skipped).ok, true)
})
