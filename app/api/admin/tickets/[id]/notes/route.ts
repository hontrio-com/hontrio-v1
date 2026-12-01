import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'
import { logAdminAction } from '@/lib/admin/audit'

// =============================================
// POST /api/admin/tickets/{id}/notes — { body }: o notă internă pe tichet.
// Doar echipa o vede: stă în admin_ticket_notes, separat de conversația cu clientul.
// =============================================

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user?.id || session.user.role !== 'admin') return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const { id } = await params
  const body = await request.json().catch(() => null) as { body?: unknown } | null
  const text = typeof body?.body === 'string' ? body.body.trim().slice(0, 5000) : ''
  if (!text) return NextResponse.json({ error: t('admin.note_empty') }, { status: 400 })
  const supabase = createAdminClient()
  const { data: ticket } = await supabase.from('tickets').select('id, user_id, subject').eq('id', id).maybeSingle()
  if (!ticket) return NextResponse.json({ error: t('api.ticket_not_found') }, { status: 404 })
  const { data: note, error } = await supabase.from('admin_ticket_notes')
    .insert({ ticket_id: id, author_id: session.user.id, author_email: session.user.email ?? null, body: text })
    .select('id, author_email, body, created_at').single()
  if (error || !note) return NextResponse.json({ error: t('api.internal_error') }, { status: 500 })
  await logAdminAction({ id: session.user.id, email: session.user.email }, 'ticket_note', {
    targetUserId: ticket.user_id as string, targetLabel: ticket.subject as string, details: { ticket_id: id },
  })
  return NextResponse.json({ note }, { status: 201 })
}
