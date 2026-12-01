'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Ban, KeyRound, LogOut, MailCheck, Pause, Play, ShieldCheck } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { Card, CardHeader } from '@/components/app/surface'
import { Badge } from '@/components/app/badge'
import { Button } from '@/components/app/button'
import { Textarea } from '@/components/app/input'
import { ConfirmDialog } from '@/components/app/dialog'
import type { AccountDetail } from '@/lib/admin/accounts'
import { canAccountAction, type AdminRole } from '@/lib/admin/permissions'

// =============================================
// Controlul unui cont, în pagina lui: pilotul oprit doar aici, suspendarea
// (fără ștergere) și ajutorul de cont (ieșire de pe toate dispozitivele, un
// link nou de confirmare, un link de resetare a parolei). Fiecare acțiune cere
// o confirmare și intră în jurnalul acțiunilor.
// =============================================

type Action = 'pause_autopilot' | 'resume_autopilot' | 'suspend' | 'unsuspend' | 'revoke_sessions' | 'resend_verification' | 'send_password_reset'
// Acțiunile care cer un motiv (îl vede echipa, în jurnal și în pagină)
const WITH_REASON: Action[] = ['pause_autopilot', 'suspend']

export async function accountAction(userId: string, body: Record<string, unknown>): Promise<{ ok: boolean; message?: string }> {
  try {
    const res = await fetch(`/api/admin/accounts/${userId}/actions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const data = await res.json().catch(() => ({}))
    return { ok: res.ok, message: data.message || data.error }
  } catch {
    return { ok: false }
  }
}

export function AccountControls({ data, self, onChanged, role }: { data: AccountDetail; self: boolean; onChanged: () => void; role: AdminRole }) {
  const { t, intlLocale } = useT()
  const u = data.user
  const [open, setOpen] = useState<Action | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const when = (iso: string) => new Intl.DateTimeFormat(intlLocale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))
  const protectedAccount = self || u.role === 'admin'

  async function run() {
    if (!open) return
    setBusy(true)
    const r = await accountAction(u.id, { action: open, reason })
    setBusy(false)
    if (!r.ok) { toast.error(r.message || t('admin.acc_action_failed')); return }
    toast.success(r.message || t('admin.acc_action_done'))
    setOpen(null)
    onChanged()
  }

  const ask = (action: Action) => { setReason(''); setOpen(action) }
  const can = (action: Action) => canAccountAction(role, action)
  // Financiarul doar citește: fără nimic de făcut aici
  if (!(['pause_autopilot', 'suspend', 'revoke_sessions', 'send_password_reset'] as Action[]).some(can)) return null

  return (
    <Card>
      <CardHeader title={t('admin.acc_controls_title')} description={t('admin.acc_controls_hint')} />
      <div className="divide-y divide-neutral-100 px-5 pb-2 pt-2">
        {/* Pilotul, doar pentru acest cont */}
        <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-[13px] font-medium text-neutral-900">
              {t('admin.acc_pilot_title')}
              {u.autopilot_paused_at ? <Badge tone="amber" dot>{t('admin.acc_pilot_paused')}</Badge> : <Badge tone="green" dot>{t('admin.acc_pilot_on')}</Badge>}
            </p>
            <p className="mt-0.5 text-[12px] leading-relaxed text-neutral-500">
              {u.autopilot_paused_at
                ? t('admin.acc_pilot_paused_since', { when: when(u.autopilot_paused_at), reason: u.autopilot_paused_reason || '—' })
                : t('admin.acc_pilot_hint')}
            </p>
          </div>
          {can('pause_autopilot') && (u.autopilot_paused_at
            ? <Button onClick={() => ask('resume_autopilot')}><Play />{t('admin.acc_pilot_resume')}</Button>
            : <Button variant="danger" onClick={() => ask('pause_autopilot')}><Pause />{t('admin.acc_pilot_pause')}</Button>)}
        </div>

        {/* Suspendarea: contul nu mai intră, nimic nu se șterge */}
        <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-[13px] font-medium text-neutral-900">
              {t('admin.acc_suspend_title')}
              {u.suspended_at && <Badge tone="red" dot>{t('admin.acc_suspended')}</Badge>}
            </p>
            <p className="mt-0.5 text-[12px] leading-relaxed text-neutral-500">
              {u.suspended_at
                ? t('admin.acc_suspended_since', { when: when(u.suspended_at), reason: u.suspended_reason || '—' })
                : protectedAccount ? t('admin.acc_suspend_refused_admin') : t('admin.acc_suspend_hint')}
            </p>
          </div>
          {can('suspend') && (u.suspended_at
            ? <Button onClick={() => ask('unsuspend')}><ShieldCheck />{t('admin.acc_unsuspend')}</Button>
            : <Button variant="danger" disabled={protectedAccount} onClick={() => ask('suspend')}><Ban />{t('admin.acc_suspend')}</Button>)}
        </div>

        {/* Ajutorul de cont */}
        {can('revoke_sessions') && <div className="py-3.5">
          <p className="text-[13px] font-medium text-neutral-900">{t('admin.acc_support_title')}</p>
          <p className="mt-0.5 text-[12px] leading-relaxed text-neutral-500">{t('admin.acc_support_hint')}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" disabled={protectedAccount} onClick={() => ask('revoke_sessions')}><LogOut />{t('admin.acc_revoke_sessions')}</Button>
            {!u.email_verified_at && <Button size="sm" onClick={() => ask('resend_verification')}><MailCheck />{t('admin.acc_resend_verification')}</Button>}
            <Button size="sm" onClick={() => ask('send_password_reset')}><KeyRound />{t('admin.acc_send_reset')}</Button>
          </div>
        </div>}
      </div>

      <ConfirmDialog open={!!open} onOpenChange={o => { if (!o && !busy) setOpen(null) }}
        tone={open === 'pause_autopilot' || open === 'suspend' || open === 'revoke_sessions' ? 'danger' : 'primary'}
        title={open ? t(`admin.acc_confirm_${open}_title`) : ''} description={open ? t(`admin.acc_confirm_${open}_desc`, { email: u.email }) : undefined}
        confirmLabel={open ? t(`admin.acc_confirm_${open}_btn`) : ''} loading={busy}
        disabled={!!open && WITH_REASON.includes(open) && !reason.trim()} onConfirm={run}>
        {open && WITH_REASON.includes(open) && (
          <label className="block">
            <span className="mb-1.5 block text-[13px] font-medium text-neutral-700">{t('admin.acc_reason_label')}</span>
            <Textarea value={reason} onChange={e => setReason(e.target.value)} rows={3} maxLength={500} placeholder={t('admin.acc_reason_placeholder')} />
          </label>
        )}
      </ConfirmDialog>
    </Card>
  )
}
