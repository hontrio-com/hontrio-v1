import { NextResponse, type NextRequest } from 'next/server'
import { getServerSession } from 'next-auth'
import { getToken } from 'next-auth/jwt'
import QRCode from 'qrcode'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'
import { logApiError, logWarn } from '@/lib/logger'
import { encrypt, decrypt } from '@/lib/security/encryption'
import { getClientIp, rateLimitAll } from '@/lib/security/rate-limit'
import { consumeRecoveryCode, newRecoveryCodes, newSecret, otpauthUrl, verifyTotp } from '@/lib/auth/totp'
import { ADMIN_MFA_COOKIE, mfaCookieOptions, mfaCookieValue } from '@/lib/auth/admin-mfa'
import { logAdminAction } from '@/lib/admin/audit'

// =============================================
// /api/admin/mfa — verificarea în doi pași a administratorului (singura rută
// de administrare deschisă fără ea; proxy-ul o lasă să treacă).
// GET: este activată? (și adresa contului, pentru aplicația de autentificare)
// POST { action }:
//   setup              o cheie nouă (doar cât nu este activată), cu codul QR
//   enable { code }    primul cod din aplicație: verificarea se activează și
//                      primești cele 10 coduri de rezervă (o singură dată)
//   verify { code }    codul din aplicație sau un cod de rezervă
// Un cod bun lasă cookie-ul semnat pentru 12 ore (lib/auth/admin-mfa.ts).
// Încercările: 5 la 10 minute pe cont. Cheia stă criptată (ENCRYPTION_KEY).
// Fără telefon și fără coduri de rezervă: în Supabase, rândul din admin_mfa se șterge.
// =============================================

const ROUTE = '/api/admin/mfa'

async function admin() {
  const session = await getServerSession(authOptions)
  return session?.user?.id && session.user.role === 'admin' ? session.user : null
}

/** Versiunea sesiunii (din JWT): cookie-ul de verificare se leagă de ea. */
async function sessionVersion(request: NextRequest): Promise<number> {
  const token = await getToken({ req: request, secret: process.env.NEXTAUTH_SECRET, cookieName: authOptions.cookies?.sessionToken?.name })
  return Number(token?.sv) || 0
}

export async function GET() {
  const t = await getT()
  const user = await admin()
  if (!user) return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const { data } = await createAdminClient().from('admin_mfa').select('enabled_at, recovery_hashes').eq('user_id', user.id).maybeSingle()
  return NextResponse.json({ enabled: !!data?.enabled_at, email: user.email, recovery_left: (data?.recovery_hashes as string[] | null)?.length ?? 0 })
}

export async function POST(request: NextRequest) {
  const t = await getT()
  const user = await admin()
  if (!user) return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const body = await request.json().catch(() => null) as { action?: unknown; code?: unknown } | null
  const action = typeof body?.action === 'string' ? body.action : ''
  const code = typeof body?.code === 'string' ? body.code.trim().slice(0, 40) : ''
  const supabase = createAdminClient()
  const { data: row } = await supabase.from('admin_mfa')
    .select('secret_encrypted, pending_secret_encrypted, enabled_at, recovery_hashes, last_step').eq('user_id', user.id).maybeSingle()

  try {
    if (action === 'setup') {
      // O cheie nouă se poate cere doar înainte de activare: altfel, cine are parola ar putea-o înlocui
      if (row?.enabled_at) return NextResponse.json({ error: t('admin.mfa_already_enabled') }, { status: 400 })
      const secret = newSecret()
      const { error } = await supabase.from('admin_mfa').upsert({ user_id: user.id, pending_secret_encrypted: encrypt(secret), updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
      if (error) throw new Error(error.message)
      const url = otpauthUrl(secret, user.email ?? user.id)
      const qr = await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 1, width: 220, color: { dark: '#0a0a0a', light: '#ffffff' } })
      return NextResponse.json({ secret, qr })
    }

    if (action !== 'enable' && action !== 'verify') return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
    if (!(await rateLimitAll([[`admin-mfa:${user.id}`, 5, 10 * 60 * 1000]]))) return NextResponse.json({ error: t('admin.mfa_rate_limited') }, { status: 429 })

    const sv = await sessionVersion(request)
    const pass = (extra?: Record<string, unknown>) => {
      const response = NextResponse.json({ ok: true, ...extra })
      response.cookies.set(ADMIN_MFA_COOKIE, mfaCookieValue(user.id, sv), mfaCookieOptions)
      return response
    }

    if (action === 'enable') {
      if (row?.enabled_at) return NextResponse.json({ error: t('admin.mfa_already_enabled') }, { status: 400 })
      if (!row?.pending_secret_encrypted) return NextResponse.json({ error: t('admin.mfa_setup_first') }, { status: 400 })
      const secret = decrypt(row.pending_secret_encrypted as string)
      const check = verifyTotp(secret, code, null)
      if (!check.ok) return NextResponse.json({ error: t('admin.mfa_wrong_code') }, { status: 400 })
      const { codes, hashes } = newRecoveryCodes()
      const { error } = await supabase.from('admin_mfa').update({
        secret_encrypted: row.pending_secret_encrypted, pending_secret_encrypted: null, enabled_at: new Date().toISOString(),
        recovery_hashes: hashes, last_step: check.step, updated_at: new Date().toISOString(),
      }).eq('user_id', user.id)
      if (error) throw new Error(error.message)
      logWarn(ROUTE, 'Verificarea în doi pași a fost activată', { adminId: user.id })
      await logAdminAction({ id: user.id, email: user.email }, 'mfa_enable', { targetUserId: user.id, targetLabel: user.email ?? null, ip: getClientIp(request) })
      return pass({ recovery_codes: codes })
    }

    // verify
    if (!row?.enabled_at || !row.secret_encrypted) return NextResponse.json({ error: t('admin.mfa_setup_first') }, { status: 400 })
    if (/^\d[\d\s]{5,7}$/.test(code)) {
      const check = verifyTotp(decrypt(row.secret_encrypted as string), code, (row.last_step as number | null) ?? null)
      if (!check.ok) return NextResponse.json({ error: t('admin.mfa_wrong_code') }, { status: 400 })
      await supabase.from('admin_mfa').update({ last_step: check.step, updated_at: new Date().toISOString() }).eq('user_id', user.id)
      return pass()
    }
    const recovery = consumeRecoveryCode(code, (row.recovery_hashes as string[] | null) ?? [])
    if (!recovery.ok) return NextResponse.json({ error: t('admin.mfa_wrong_code') }, { status: 400 })
    await supabase.from('admin_mfa').update({ recovery_hashes: recovery.remaining, updated_at: new Date().toISOString() }).eq('user_id', user.id)
    logWarn(ROUTE, 'Un cod de rezervă a fost folosit', { adminId: user.id, left: recovery.remaining.length })
    await logAdminAction({ id: user.id, email: user.email }, 'mfa_recovery_used', { targetUserId: user.id, targetLabel: user.email ?? null, ip: getClientIp(request) })
    return pass({ recovery_left: recovery.remaining.length })
  } catch (err) {
    logApiError(ROUTE, 500, 'Verificarea în doi pași a eșuat', { action, error: err instanceof Error ? err.message : String(err) })
    return NextResponse.json({ error: t('api.internal_error') }, { status: 500 })
  }
}
