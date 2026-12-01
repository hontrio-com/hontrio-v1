import { createHmac, timingSafeEqual } from 'node:crypto'
import type { TFunction } from '@/lib/i18n/translate'

// =============================================
// Dovada verificării în doi pași a administratorului: un cookie semnat (HMAC
// cu NEXTAUTH_SECRET) cu contul, versiunea sesiunii și expirarea. Proxy-ul îl
// cere pe /admin și /api/admin (în afară de /admin/mfa și /api/admin/mfa).
// Legat de versiunea sesiunii: o parolă schimbată sau o ieșire forțată îl
// anulează. Ține 12 ore, apoi codul se cere din nou.
// =============================================

export const ADMIN_MFA_COOKIE = 'hontrio_admin_mfa'
export const ADMIN_MFA_TTL_MS = 12 * 60 * 60 * 1000

function sign(payload: string): string {
  return createHmac('sha256', `admin-mfa:${process.env.NEXTAUTH_SECRET ?? ''}`).update(payload).digest('base64url')
}

export function mfaCookieValue(userId: string, sessionVersion: number, nowMs: number = Date.now()): string {
  const payload = `${userId}.${sessionVersion}.${nowMs + ADMIN_MFA_TTL_MS}`
  return `${payload}.${sign(payload)}`
}

export function mfaCookieValid(value: string | undefined, userId: string, sessionVersion: number, nowMs: number = Date.now()): boolean {
  if (!value || !process.env.NEXTAUTH_SECRET) return false
  const parts = value.split('.')
  if (parts.length !== 4) return false
  const [id, version, expires, signature] = parts
  if (id !== userId || Number(version) !== sessionVersion || !(Number(expires) > nowMs)) return false
  const expected = Buffer.from(sign(`${id}.${version}.${expires}`))
  const got = Buffer.from(signature)
  return expected.length === got.length && timingSafeEqual(expected, got)
}

export const mfaCookieOptions = {
  httpOnly: true,
  sameSite: 'strict' as const,
  secure: process.env.NODE_ENV === 'production',
  path: '/',
  maxAge: ADMIN_MFA_TTL_MS / 1000,
}

/** Refuzul unei cereri de administrare fără verificarea în doi pași (în limba cererii). */
export const mfaRequiredMessage = (t: TFunction) => t('admin.mfa_required')

/** Unde se întoarce omul după cod: doar o pagină a panoului (nu o adresă din afară). */
export function safeAdminNext(next: string | null | undefined): string {
  return typeof next === 'string' && /^\/admin(\/[A-Za-z0-9/_?=&%.-]*)?$/.test(next) && !next.startsWith('/admin/mfa') ? next : '/admin/stats'
}
