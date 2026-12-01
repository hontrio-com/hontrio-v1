// =============================================
// Jurnalul acțiunilor de administrare: acțiunile, rândul pentru pagini și
// eticheta unui cont șters. Fără server (se folosește și în browser).
// =============================================

export const AUDIT_ACTIONS = [
  'role_change', 'account_delete', 'impersonate_start',
  'notify_user', 'broadcast_send', 'broadcast_schedule', 'broadcast_cancel', 'broadcast_withdraw',
  'autopilot_pause_all', 'autopilot_resume_all', 'autopilot_pause_account', 'autopilot_resume_account',
  'account_suspend', 'account_unsuspend', 'sessions_revoke', 'verification_resend', 'password_reset_send',
  'note_add', 'note_delete', 'tags_set',
  'billing_start', 'billing_stop', 'billing_unsuspend', 'billing_exclude', 'billing_retry', 'billing_resolve',
  'ticket_update', 'ticket_reply', 'ticket_note', 'saved_reply_add', 'saved_reply_delete',
  'store_sync', 'autopilot_run', 'mfa_enable', 'mfa_recovery_used', 'email_status_check',
  'error_resolve', 'error_reopen', 'flag_create', 'flag_update', 'flag_delete',
] as const

export type AuditAction = typeof AUDIT_ACTIONS[number]

export type AuditActor = { id: string; email: string | null | undefined }

/** O adresă pe jumătate ascunsă (pentru conturile șterse: jurnalul nu păstrează adresa întreagă). */
export function maskEmail(email: string | null | undefined): string {
  if (!email) return ''
  const [name, domain] = email.split('@')
  if (!domain) return `${email.slice(0, 2)}***`
  return `${name.slice(0, 2)}***@${domain}`
}

/** Un rând din jurnal, pentru pagini. */
export type AuditEntry = {
  id: string
  admin_email: string | null
  action: string
  target_user_id: string | null
  target_label: string | null
  details: Record<string, unknown>
  created_at: string
}

export const AUDIT_COLUMNS = 'id, admin_email, action, target_user_id, target_label, details, created_at'

export const toAuditEntry = (r: Record<string, unknown>): AuditEntry => ({
  id: String(r.id),
  admin_email: (r.admin_email as string | null) ?? null,
  action: String(r.action),
  target_user_id: (r.target_user_id as string | null) ?? null,
  target_label: (r.target_label as string | null) ?? null,
  details: (r.details as Record<string, unknown> | null) ?? {},
  created_at: String(r.created_at),
})
