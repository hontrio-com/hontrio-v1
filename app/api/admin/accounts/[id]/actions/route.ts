import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'
import { logApiError, logWarn } from '@/lib/logger'
import { getClientIp } from '@/lib/security/rate-limit'
import { accountLocale, bumpSessionVersion, sendEmailVerification, sendPasswordReset } from '@/lib/auth/account'
import { logAdminAction, type AuditAction } from '@/lib/admin/audit'
import { logRun } from '@/lib/admin/job-runs'
import { syncCommerceStore, isCommercePlatform } from '@/lib/commerce/sync'
import { runAutopilot } from '@/lib/ads/autopilot'
import { canAccountAction } from '@/lib/admin/permissions'

// =============================================
// POST /api/admin/accounts/{id}/actions — { action, reason?, store_id? }:
// ce poate face echipa pe un cont, fiecare scris în jurnalul acțiunilor.
//   pause_autopilot { reason } / resume_autopilot   pilotul doar pentru acest cont
//   suspend { reason } / unsuspend                  contul nu mai poate intra; pilotul
//                                                    și sincronizarea stau (nu se șterge nimic)
//   revoke_sessions                                  ieșire din cont pe toate dispozitivele
//   resend_verification                              un link nou de confirmare a adresei
//   send_password_reset                              un link de resetare a parolei
//   sync_store { store_id }                          sincronizarea magazinului, acum
//   run_autopilot { store_id }                       trecerea pilotului pe magazin, acum
// Pe alt administrator (sau pe sine) nu se suspendă și nu se închid sesiuni.
// =============================================

export const maxDuration = 300

const ROUTE = '/api/admin/accounts/[id]/actions'
const ACTIONS = ['pause_autopilot', 'resume_autopilot', 'suspend', 'unsuspend', 'revoke_sessions', 'resend_verification', 'send_password_reset', 'sync_store', 'run_autopilot'] as const
type Action = typeof ACTIONS[number]

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user?.id || session.user.role !== 'admin') return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const { id } = await params
  const body = await request.json().catch(() => null) as { action?: unknown; reason?: unknown; store_id?: unknown } | null
  const action = (ACTIONS as readonly string[]).includes(String(body?.action)) ? body!.action as Action : null
  if (!action) return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
  const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 500) : ''
  // Rolul în echipă: suportul nu suspendă și nu oprește pilotul; financiarul doar citește
  if (!canAccountAction(session.user.adminRole ?? 'owner', action)) return NextResponse.json({ error: t('admin.role_forbidden') }, { status: 403 })

  const supabase = createAdminClient()
  const { data: user } = await supabase.from('users').select('id, email, role, ui_locale, email_verified_at, suspended_at').eq('id', id).maybeSingle()
  if (!user) return NextResponse.json({ error: t('api.user_not_found') }, { status: 404 })
  const self = user.id === session.user.id
  const audit = (kind: AuditAction, details: Record<string, unknown> = {}) => logAdminAction({ id: session.user.id, email: session.user.email }, kind, {
    targetUserId: user.id, targetLabel: user.email as string, details, ip: getClientIp(request),
  })
  const now = new Date().toISOString()

  try {
    switch (action) {
      case 'pause_autopilot': {
        if (!reason) return NextResponse.json({ error: t('admin.pause_reason_required') }, { status: 400 })
        await supabase.from('users').update({ autopilot_paused_at: now, autopilot_paused_reason: reason }).eq('id', id)
        await audit('autopilot_pause_account', { reason })
        return NextResponse.json({ ok: true, message: t('admin.acc_pilot_paused_done') })
      }
      case 'resume_autopilot': {
        await supabase.from('users').update({ autopilot_paused_at: null, autopilot_paused_reason: null }).eq('id', id)
        await audit('autopilot_resume_account')
        return NextResponse.json({ ok: true, message: t('admin.acc_pilot_resumed_done') })
      }
      case 'suspend': {
        if (self || user.role === 'admin') return NextResponse.json({ error: t('admin.acc_suspend_refused_admin') }, { status: 400 })
        if (!reason) return NextResponse.json({ error: t('admin.pause_reason_required') }, { status: 400 })
        await supabase.from('users').update({ suspended_at: now, suspended_reason: reason }).eq('id', id)
        // Sesiunile deschise se închid la următoarea reîmprospătare (cel mult un minut)
        await bumpSessionVersion(supabase, id)
        logWarn(ROUTE, 'Cont suspendat', { userId: id, adminId: session.user.id })
        await audit('account_suspend', { reason })
        return NextResponse.json({ ok: true, message: t('admin.acc_suspended_done') })
      }
      case 'unsuspend': {
        await supabase.from('users').update({ suspended_at: null, suspended_reason: null }).eq('id', id)
        await audit('account_unsuspend')
        return NextResponse.json({ ok: true, message: t('admin.acc_unsuspended_done') })
      }
      case 'revoke_sessions': {
        if (self || user.role === 'admin') return NextResponse.json({ error: t('admin.acc_sessions_refused_admin') }, { status: 400 })
        await bumpSessionVersion(supabase, id)
        await audit('sessions_revoke')
        return NextResponse.json({ ok: true, message: t('admin.acc_sessions_done') })
      }
      case 'resend_verification': {
        if (user.email_verified_at) return NextResponse.json({ error: t('admin.acc_already_verified') }, { status: 400 })
        const sent = await sendEmailVerification(supabase, id, user.email as string, accountLocale(user.ui_locale))
        if (!sent) return NextResponse.json({ error: t('admin.acc_email_failed') }, { status: 500 })
        await audit('verification_resend')
        return NextResponse.json({ ok: true, message: t('admin.acc_verification_sent') })
      }
      case 'send_password_reset': {
        const sent = await sendPasswordReset(supabase, id, user.email as string, accountLocale(user.ui_locale))
        if (!sent) return NextResponse.json({ error: t('admin.acc_email_failed') }, { status: 500 })
        await audit('password_reset_send')
        return NextResponse.json({ ok: true, message: t('admin.acc_reset_sent') })
      }
      case 'sync_store':
      case 'run_autopilot': {
        const storeId = typeof body?.store_id === 'string' ? body.store_id : ''
        const { data: store } = await supabase.from('stores').select('id, user_id, platform, store_name, store_url').eq('id', storeId).eq('user_id', id).maybeSingle()
        if (!store || !isCommercePlatform(store.platform)) return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
        if (user.suspended_at) return NextResponse.json({ error: t('admin.acc_suspended_no_runs') }, { status: 400 })
        const label = (store.store_name as string | null) || (store.store_url as string)
        const startedAt = Date.now()
        if (action === 'sync_store') {
          const r = await syncCommerceStore(store.id, store.platform, 'incremental', { deadline: Date.now() + 240_000, manual: true })
          await logRun({ kind: 'commerce_sync', storeId: store.id, userId: id, trigger: 'admin', startedAt, ok: r.ok,
            note: r.ok ? `${r.mode}: ${r.offers} / ${r.orders} / ${r.changes}` : null, error: r.ok ? null : r.reason })
          await audit('store_sync', { store: label })
          return r.ok
            ? NextResponse.json({ ok: true, message: t('admin.acc_sync_done', { offers: r.offers, orders: r.orders }) })
            : NextResponse.json({ error: t('admin.acc_sync_failed', { reason: r.reason }) }, { status: 502 })
        }
        const r = await runAutopilot(store.id, { deadline: Date.now() + 240_000, first: true })
        // Cronul (sau alt administrator) lucrează chiar acum pe magazin: nu pornește a doua trecere peste ea
        if (r.note === 'locked') return NextResponse.json({ error: t('admin.acc_pilot_already_running') }, { status: 409 })
        await logRun({ kind: 'autopilot', storeId: store.id, userId: id, trigger: 'admin', startedAt, ok: r.ok, note: r.note })
        await audit('autopilot_run', { store: label, result: r.note.slice(0, 80) })
        return NextResponse.json({ ok: true, message: t('admin.acc_pilot_run_done', { result: r.note.slice(0, 80) }) })
      }
    }
  } catch (err) {
    logApiError(ROUTE, 500, 'Acțiunea pe cont a eșuat', { action, userId: id, error: err instanceof Error ? err.message : String(err) })
    return NextResponse.json({ error: t('api.internal_error') }, { status: 500 })
  }
}
