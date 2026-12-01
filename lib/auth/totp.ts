import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

// =============================================
// Codurile din aplicația de autentificare (TOTP, RFC 6238): 6 cifre, un pas de
// 30 de secunde, HMAC-SHA1, ca Google Authenticator, Microsoft Authenticator,
// 1Password sau Authy. Se acceptă pasul de acum și câte unul înainte și după
// (ceasul telefonului poate fi puțin decalat), dar fiecare pas o singură dată.
// Codurile de rezervă: 10, câte o singură folosire, păstrate doar ca hash.
// =============================================

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export const STEP_SECONDS = 30
const DIGITS = 6
const WINDOW = 1

export function base32Encode(buf: Buffer): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of buf) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31]
  return out
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[^A-Z2-7]/g, '')
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const ch of clean) {
    value = (value << 5) | ALPHABET.indexOf(ch)
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255)
      bits -= 8
    }
  }
  return Buffer.from(out)
}

/** O cheie nouă: 20 de octeți aleatori (160 de biți, cât recomandă RFC 4226), în base32. */
export function newSecret(): string {
  return base32Encode(randomBytes(20))
}

/** Codul pentru un pas de timp (numărul de intervale de 30 de secunde de la 1970). */
export function totpAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const hmac = createHmac('sha1', base32Decode(secret)).update(counter).digest()
  const offset = hmac[hmac.length - 1] & 0x0f
  const code = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3]
  return String(code % 10 ** DIGITS).padStart(DIGITS, '0')
}

export const currentStep = (nowMs: number = Date.now()) => Math.floor(nowMs / 1000 / STEP_SECONDS)

/**
 * Codul scris de om, verificat pe pasul de acum ±1. Un pas deja folosit (`lastStep`) nu mai trece:
 * același cod nu se poate folosi de două ori. Întoarce pasul potrivit, de ținut minte.
 */
export function verifyTotp(secret: string, code: string, lastStep: number | null, nowMs: number = Date.now()): { ok: true; step: number } | { ok: false } {
  const digits = code.replace(/\s/g, '')
  if (!/^\d{6}$/.test(digits)) return { ok: false }
  const now = currentStep(nowMs)
  for (let delta = -WINDOW; delta <= WINDOW; delta++) {
    const step = now + delta
    if (lastStep !== null && step <= lastStep) continue
    const expected = Buffer.from(totpAt(secret, step))
    if (timingSafeEqual(expected, Buffer.from(digits))) return { ok: true, step }
  }
  return { ok: false }
}

/** Adresa pe care o citește aplicația de autentificare (din codul QR sau scrisă de mână). */
export function otpauthUrl(secret: string, account: string, issuer = 'Hontrio'): string {
  const label = encodeURIComponent(`${issuer}:${account}`)
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`
}

// ─── Codurile de rezervă ────────────────────────────────────────────────────

const hashCode = (code: string) => createHash('sha256').update(code.toLowerCase().replace(/[^a-z0-9]/g, '')).digest('hex')

/** 10 coduri de rezervă, de forma „abcd-efgh” (de arătat o singură dată) și hash-urile lor (de păstrat). */
export function newRecoveryCodes(count = 10): { codes: string[]; hashes: string[] } {
  const codes = Array.from({ length: count }, () => {
    const raw = base32Encode(randomBytes(5)).toLowerCase().slice(0, 8)
    return `${raw.slice(0, 4)}-${raw.slice(4)}`
  })
  return { codes, hashes: codes.map(hashCode) }
}

/** Un cod de rezervă: dacă se potrivește, hash-urile rămase (fără el). */
export function consumeRecoveryCode(code: string, hashes: string[]): { ok: true; remaining: string[] } | { ok: false } {
  const hash = hashCode(code)
  if (hash.length !== 64 || !hashes.includes(hash)) return { ok: false }
  return { ok: true, remaining: hashes.filter(h => h !== hash) }
}
