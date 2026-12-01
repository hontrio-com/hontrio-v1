import { test } from 'node:test'
import assert from 'node:assert/strict'
import { base32Decode, base32Encode, consumeRecoveryCode, currentStep, newRecoveryCodes, newSecret, otpauthUrl, totpAt, verifyTotp } from '@/lib/auth/totp'
import { maskEmail, AUDIT_ACTIONS } from '@/lib/admin/audit-types'
import { cleanTag, cleanTags, MAX_TAGS } from '@/lib/admin/tags'
import { parseAudience, textFor } from '@/lib/admin/broadcast-rules'

// Panoul de administrare: codurile din aplicația de autentificare (RFC 6238),
// dovada semnată a verificării, codurile de rezervă, etichetele și anunțurile.

// Cheia din RFC 6238 (anexa B), pentru SHA-1: „12345678901234567890”
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'))

test('base32: cheia RFC și drumul dus-întors', () => {
  assert.equal(RFC_SECRET, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ')
  const bytes = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255])
  assert.deepEqual(base32Decode(base32Encode(bytes)), bytes)
  // Spațiile și literele mici (cum le scrie omul) nu contează
  assert.deepEqual(base32Decode('gezd gnbv gy3t qojq gezd gnbv gy3t qojq'), Buffer.from('12345678901234567890'))
  assert.equal(base32Decode(newSecret()).length, 20)
})

test('TOTP: vectorii RFC 6238 (ultimele 6 cifre)', () => {
  const vectors: [number, string][] = [
    [59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130'],
  ]
  for (const [seconds, code] of vectors) assert.equal(totpAt(RFC_SECRET, Math.floor(seconds / 30)), code, `la ${seconds}s`)
})

test('TOTP: pasul de acum și câte unul alături trec, o singură dată', () => {
  const now = 1_700_000_000_000
  const step = currentStep(now)
  assert.deepEqual(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step), null, now), { ok: true, step })
  assert.deepEqual(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step - 1), null, now), { ok: true, step: step - 1 })
  assert.deepEqual(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step + 1), null, now), { ok: true, step: step + 1 })
  // Doi pași mai vechi: nu
  assert.deepEqual(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step - 2), null, now), { ok: false })
  // Un cod deja folosit (pasul lui sau unul mai vechi) nu mai trece
  assert.deepEqual(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step), step, now), { ok: false })
  assert.deepEqual(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step - 1), step, now), { ok: false })
  // Spațiul din mijloc (cum îl arată aplicațiile) se acceptă; altceva decât 6 cifre, nu
  const code = totpAt(RFC_SECRET, step)
  assert.equal(verifyTotp(RFC_SECRET, `${code.slice(0, 3)} ${code.slice(3)}`, null, now).ok, true)
  assert.equal(verifyTotp(RFC_SECRET, '12345', null, now).ok, false)
  assert.equal(verifyTotp(RFC_SECRET, 'abcdef', null, now).ok, false)
})

test('TOTP: adresa pentru aplicația de autentificare', () => {
  const url = otpauthUrl('ABC234', 'ana@exemplu.ro')
  assert.ok(url.startsWith('otpauth://totp/Hontrio%3Aana%40exemplu.ro?'))
  assert.ok(url.includes('secret=ABC234') && url.includes('issuer=Hontrio') && url.includes('digits=6') && url.includes('period=30'))
})

test('codurile de rezervă: 10, câte o singură folosire, păstrate doar ca hash', () => {
  const { codes, hashes } = newRecoveryCodes()
  assert.equal(codes.length, 10)
  assert.equal(new Set(codes).size, 10)
  for (const c of codes) assert.match(c, /^[a-z2-7]{4}-[a-z2-7]{4}$/)
  for (const h of hashes) assert.match(h, /^[0-9a-f]{64}$/)
  assert.ok(!hashes.some(h => codes.includes(h)))
  const first = consumeRecoveryCode(codes[0].toUpperCase().replace('-', ' '), hashes)
  assert.equal(first.ok, true)
  if (!first.ok) return
  assert.equal(first.remaining.length, 9)
  // Același cod a doua oară: nu
  assert.equal(consumeRecoveryCode(codes[0], first.remaining).ok, false)
  assert.equal(consumeRecoveryCode('zzzz-zzzz', hashes).ok, false)
})

test('dovada verificării: semnată, legată de cont, de versiunea sesiunii și de timp', async () => {
  process.env.NEXTAUTH_SECRET = 'secret-de-test-pentru-cookie-uri'
  const { mfaCookieValid, mfaCookieValue, ADMIN_MFA_TTL_MS, safeAdminNext } = await import('@/lib/auth/admin-mfa')
  const now = 1_700_000_000_000
  const value = mfaCookieValue('admin-1', 3, now)
  assert.equal(mfaCookieValid(value, 'admin-1', 3, now + 1000), true)
  assert.equal(mfaCookieValid(value, 'admin-2', 3, now), false, 'alt cont')
  assert.equal(mfaCookieValid(value, 'admin-1', 4, now), false, 'sesiune nouă (parolă schimbată)')
  assert.equal(mfaCookieValid(value, 'admin-1', 3, now + ADMIN_MFA_TTL_MS + 1), false, 'expirată')
  assert.equal(mfaCookieValid(`${value.slice(0, -2)}xx`, 'admin-1', 3, now), false, 'semnătura schimbată')
  const [id, sv, , sig] = value.split('.')
  assert.equal(mfaCookieValid(`${id}.${sv}.${now + 10 * ADMIN_MFA_TTL_MS}.${sig}`, 'admin-1', 3, now), false, 'expirarea prelungită de mână')
  assert.equal(mfaCookieValid(undefined, 'admin-1', 3, now), false)
  // Întoarcerea: doar o pagină a panoului
  assert.equal(safeAdminNext('/admin/users/abc'), '/admin/users/abc')
  assert.equal(safeAdminNext('https://rau.example/admin'), '/admin/stats')
  assert.equal(safeAdminNext('//rau.example'), '/admin/stats')
  assert.equal(safeAdminNext('/admin/mfa'), '/admin/stats')
  assert.equal(safeAdminNext(null), '/admin/stats')
})

test('jurnalul: adresa unui cont șters rămâne pe jumătate ascunsă; acțiunile sunt unice', () => {
  assert.equal(maskEmail('antalindustry@gmail.com'), 'an***@gmail.com')
  assert.equal(maskEmail(null), '')
  assert.equal(new Set(AUDIT_ACTIONS).size, AUDIT_ACTIONS.length)
})

test('etichetele: scurte, cu litere mici, fără dubluri, cel mult 10', () => {
  assert.equal(cleanTag('  VIP  Client!! '), 'vip client')
  assert.equal(cleanTag('Black-Friday 2026'), 'black-friday 2026')
  assert.equal(cleanTag('x'.repeat(40)).length, 24)
  assert.equal(cleanTag('<script>'), 'script')
  assert.deepEqual(cleanTags(['A', 'a', ' ', 'b']), ['a', 'b'])
  assert.equal(cleanTags(Array.from({ length: 15 }, (_, i) => `t${i}`)).length, MAX_TAGS)
  assert.deepEqual(cleanTags('nu este listă'), [])
})

test('anunțurile: publicul se curăță, iar fiecare primește textul în limba lui', () => {
  assert.deepEqual(parseAudience(null), { segment: 'all', platforms: [], locale: 'all' })
  assert.deepEqual(parseAudience({ segment: 'google', platforms: ['edinio', 'nimic'], locale: 'en' }), { segment: 'google', platforms: ['edinio'], locale: 'en' })
  assert.deepEqual(parseAudience({ segment: 'toti', locale: 'fr' }), { segment: 'all', platforms: [], locale: 'all' })
  const both = { title_ro: 'Salut', message_ro: 'Mesaj', title_en: 'Hello', message_en: 'Message' }
  assert.deepEqual(textFor(both, 'en'), { title: 'Hello', message: 'Message' })
  assert.deepEqual(textFor(both, 'ro'), { title: 'Salut', message: 'Mesaj' })
  // Fără engleză completă, engleza primește româna
  assert.deepEqual(textFor({ ...both, message_en: null }, 'en'), { title: 'Salut', message: 'Mesaj' })
})
