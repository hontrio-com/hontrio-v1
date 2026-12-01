import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'
import { logAdminAction } from '@/lib/admin/audit'

// =============================================
// /api/admin/saved-replies — răspunsurile salvate pentru tichete.
// GET: toate, în ordinea titlului.
// POST { action: 'add', title, body } | { action: 'delete', id }
// =============================================

async function admin() {
  const session = await getServerSession(authOptions)
  return session?.user?.id && session.user.role === 'admin' ? session.user : null
}

export async function GET() {
  const t = await getT()
  if (!(await admin())) return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const { data } = await createAdminClient().from('admin_saved_replies').select('id, title, body').order('title')
  return NextResponse.json({ replies: data ?? [] })
}

export async function POST(request: Request) {
  const t = await getT()
  const user = await admin()
  if (!user) return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const body = await request.json().catch(() => null) as { action?: unknown; id?: unknown; title?: unknown; body?: unknown } | null
  const supabase = createAdminClient()
  const actor = { id: user.id, email: user.email }
  if (body?.action === 'add') {
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : ''
    const text = typeof body.body === 'string' ? body.body.trim().slice(0, 5000) : ''
    if (!title || !text) return NextResponse.json({ error: t('admin.saved_reply_required') }, { status: 400 })
    const { data, error } = await supabase.from('admin_saved_replies').insert({ title, body: text, created_by: user.id }).select('id, title, body').single()
    if (error || !data) return NextResponse.json({ error: t('api.internal_error') }, { status: 500 })
    await logAdminAction(actor, 'saved_reply_add', { details: { title } })
    return NextResponse.json({ reply: data }, { status: 201 })
  }
  if (body?.action === 'delete') {
    const id = typeof body.id === 'string' ? body.id : ''
    const { data, error } = await supabase.from('admin_saved_replies').delete().eq('id', id).select('title')
    if (error || !data?.length) return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
    await logAdminAction(actor, 'saved_reply_delete', { details: { title: data[0].title } })
    return NextResponse.json({ ok: true })
  }
  return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
}
