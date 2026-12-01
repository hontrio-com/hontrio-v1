import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'
import { logApiError } from '@/lib/logger'
import { getClientIp } from '@/lib/security/rate-limit'
import { logAdminAction } from '@/lib/admin/audit'
import { cleanTags } from '@/lib/admin/tags'

// =============================================
// POST /api/admin/accounts/{id}/crm — notele interne și etichetele unui cont
// (doar echipa le vede; clientul nu află nimic din ele).
//   add_note { body }        o notă nouă (cel mult 5.000 de caractere)
//   delete_note { note_id }  o notă ștearsă
//   set_tags { tags }        etichetele contului (cel mult 10, scurte, cu litere mici)
// =============================================

const ROUTE = '/api/admin/accounts/[id]/crm'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user?.id || session.user.role !== 'admin') return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const { id } = await params
  const body = await request.json().catch(() => null) as { action?: unknown; body?: unknown; note_id?: unknown; tags?: unknown } | null
  const supabase = createAdminClient()
  const { data: user } = await supabase.from('users').select('id, email').eq('id', id).maybeSingle()
  if (!user) return NextResponse.json({ error: t('api.user_not_found') }, { status: 404 })
  const audit = (action: 'note_add' | 'note_delete' | 'tags_set', details: Record<string, unknown> = {}) =>
    logAdminAction({ id: session.user.id, email: session.user.email }, action, { targetUserId: id, targetLabel: user.email as string, details, ip: getClientIp(request) })

  try {
    if (body?.action === 'add_note') {
      const text = typeof body.body === 'string' ? body.body.trim().slice(0, 5000) : ''
      if (!text) return NextResponse.json({ error: t('admin.note_empty') }, { status: 400 })
      const { error } = await supabase.from('admin_account_notes').insert({ user_id: id, author_id: session.user.id, author_email: session.user.email ?? null, body: text })
      if (error) throw new Error(error.message)
      await audit('note_add')
      return NextResponse.json({ ok: true })
    }
    if (body?.action === 'delete_note') {
      const noteId = typeof body.note_id === 'string' ? body.note_id : ''
      const { data: removed, error } = await supabase.from('admin_account_notes').delete().eq('id', noteId).eq('user_id', id).select('id')
      if (error) throw new Error(error.message)
      if (!removed?.length) return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
      await audit('note_delete')
      return NextResponse.json({ ok: true })
    }
    if (body?.action === 'set_tags') {
      const tags = cleanTags(body.tags)
      const { error } = await supabase.from('users').update({ admin_tags: tags }).eq('id', id)
      if (error) throw new Error(error.message)
      await audit('tags_set', { tags })
      return NextResponse.json({ ok: true, tags })
    }
    return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
  } catch (err) {
    logApiError(ROUTE, 500, 'Notele sau etichetele nu s-au salvat', { userId: id, error: err instanceof Error ? err.message : String(err) })
    return NextResponse.json({ error: t('api.internal_error') }, { status: 500 })
  }
}
