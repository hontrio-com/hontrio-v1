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

// ─── Prioritatea 3: rolurile echipei, CSV-ul ────────────────────────────────

test('rolurile: fiecare vede doar paginile lui', async () => {
  const { canAccess, canAccountAction, canImpersonate, seesMoney, isOwner } = await import('@/lib/admin/permissions')
  // Proprietarul: tot
  for (const p of ['/admin/audit', '/api/admin/flags', '/admin/financial', '/admin/tickets', '/api/admin/users/delete']) assert.equal(canAccess('owner', p), true, p)
  // Suportul: conturi, tichete, anunțuri, e-mailuri; fără bani, jurnal, funcții sau ștergere
  assert.equal(canAccess('support', '/admin/users/abc'), true)
  assert.equal(canAccess('support', '/api/admin/tickets/1/replies'), true)
  assert.equal(canAccess('support', '/admin/broadcast'), true)
  assert.equal(canAccess('support', '/admin/financial'), false)
  assert.equal(canAccess('support', '/api/admin/billing'), false)
  assert.equal(canAccess('support', '/admin/audit'), false)
  assert.equal(canAccess('support', '/api/admin/users/delete'), false)
  assert.equal(canAccess('support', '/api/admin/autopilot'), false)
  // Financiarul: bani și facturi; fără tichete sau anunțuri
  assert.equal(canAccess('finance', '/admin/invoices'), true)
  assert.equal(canAccess('finance', '/api/admin/billing'), true)
  assert.equal(canAccess('finance', '/admin/tickets'), false)
  assert.equal(canAccess('finance', '/api/admin/notify'), false)
  // Un prefix nu prinde altă pagină care doar începe la fel
  assert.equal(canAccess('support', '/admin/financial-report'), true)
  assert.equal(canAccess(null, '/admin/users'), false)
  // Acțiunile pe cont
  assert.equal(canAccountAction('support', 'revoke_sessions'), true)
  assert.equal(canAccountAction('support', 'suspend'), false)
  assert.equal(canAccountAction('support', 'run_autopilot'), false)
  assert.equal(canAccountAction('finance', 'sync_store'), false)
  assert.equal(canAccountAction('owner', 'necunoscută'), true)
  assert.equal(canAccountAction('support', 'necunoscută'), false)
  assert.equal(canImpersonate('support'), true)
  assert.equal(canImpersonate('finance'), false)
  assert.equal(seesMoney('finance'), true)
  assert.equal(seesMoney('support'), false)
  assert.equal(isOwner('support'), false)
})

test('rolul din sesiune: doar valorile știute; un administrator vechi este proprietar', async () => {
  const { adminRoleOf } = await import('@/lib/auth/session-token')
  assert.equal(adminRoleOf('admin', null), 'owner')
  assert.equal(adminRoleOf('admin', 'support'), 'support')
  assert.equal(adminRoleOf('admin', 'finance'), 'finance')
  assert.equal(adminRoleOf('admin', 'hacker'), 'owner')
  assert.equal(adminRoleOf('user', 'owner'), null)
})

test('CSV: ghilimele unde trebuie, formulele nu pornesc, diacriticele rămân', async () => {
  const { csvCell, toCsv } = await import('@/lib/admin/csv')
  assert.equal(csvCell('Ana'), 'Ana')
  assert.equal(csvCell('a;b'), '"a;b"')
  assert.equal(csvCell('spune "da"'), '"spune ""da"""')
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`)
  assert.equal(csvCell('+40'), "'+40")
  assert.equal(csvCell(null), '')
  const csv = toCsv([['Nume', 'Oraș'], ['Ștefan', 'Brașov']])
  assert.ok(csv.startsWith('﻿'))
  assert.equal(csv, '﻿Nume;Oraș\r\nȘtefan;Brașov\r\n')
})
