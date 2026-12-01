import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'
import { logApiError } from '@/lib/logger'
import { AUDIT_ACTIONS, AUDIT_COLUMNS, toAuditEntry } from '@/lib/admin/audit'

// =============================================
// GET /api/admin/audit?page=&action=&q= — jurnalul acțiunilor de administrare,
// cele mai noi primele, câte 50 pe pagină; filtrul după acțiune și căutarea
// după cont (eticheta) sau administrator.
// =============================================

const ROUTE = '/api/admin/audit'
const PER_PAGE = 50

export async function GET(request: Request) {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user?.id || session.user.role !== 'admin') return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })

  const url = new URL(request.url)
  const page = Math.max(1, Math.min(1000, Number(url.searchParams.get('page')) || 1))
  const action = url.searchParams.get('action') ?? ''
  // Doar litere, cifre, punct, @, - și _: căutarea intră într-un filtru `or` al API-ului
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 80).replace(/[^\p{L}\p{N}@._ -]/gu, '')

  let query = createAdminClient().from('admin_audit_log').select(AUDIT_COLUMNS, { count: 'exact' })
  if ((AUDIT_ACTIONS as readonly string[]).includes(action)) query = query.eq('action', action)
  if (q) query = query.or(`target_label.ilike.%${q}%,admin_email.ilike.%${q}%`)
  const from = (page - 1) * PER_PAGE
  const { data, count, error } = await query.order('created_at', { ascending: false }).range(from, from + PER_PAGE - 1)
  if (error) {
    logApiError(ROUTE, 500, 'Jurnalul nu s-a putut citi', { error: error.message })
    return NextResponse.json({ error: t('api.internal_error') }, { status: 500 })
  }
  return NextResponse.json({ entries: (data ?? []).map(r => toAuditEntry(r as Record<string, unknown>)), total: count ?? 0, page, perPage: PER_PAGE })
}
