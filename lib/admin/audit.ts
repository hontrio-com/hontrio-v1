import { createAdminClient } from '@/lib/supabase/admin'
import { logError } from '@/lib/logger'

// =============================================
// Jurnalul acțiunilor de administrare: cine (administratorul), ce (acțiunea),
// asupra cui (contul, cu o etichetă care rămâne și după ștergerea lui) și
// detaliile. Se scrie după ce acțiunea a reușit. Un jurnal care nu se poate
// scrie nu oprește acțiunea (se vede în jurnalul serverului).
// Pagina: /admin/audit; pe fiecare cont, în fila Activitate.
// =============================================

export * from './audit-types'
import type { AuditAction, AuditActor } from './audit-types'

export async function logAdminAction(actor: AuditActor, action: AuditAction, opts: {
  targetUserId?: string | null
  targetLabel?: string | null
  details?: Record<string, unknown>
  ip?: string | null
} = {}): Promise<void> {
  try {
    const { error } = await createAdminClient().from('admin_audit_log').insert({
      admin_id: actor.id,
      admin_email: actor.email ?? null,
      action,
      target_user_id: opts.targetUserId ?? null,
      target_label: opts.targetLabel ? opts.targetLabel.slice(0, 200) : null,
      details: opts.details ?? {},
      ip: opts.ip ?? null,
    })
    if (error) logError('admin/audit', 'Acțiunea nu s-a putut scrie în jurnal', { action, adminId: actor.id, error: error.message })
  } catch (err) {
    logError('admin/audit', 'Jurnalul acțiunilor a aruncat', { action, adminId: actor.id, error: err instanceof Error ? err.message : String(err) })
  }
}
