import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'
import { logApiError } from '@/lib/logger'
import { getClientIp } from '@/lib/security/rate-limit'
import { logAdminAction } from '@/lib/admin/audit'

// =============================================
// POST /api/admin/notify — { user_id, title, message, type }: o notificare în
// aplicație, de la echipă, pentru un singur om (pagina contului). Anunțurile
// către mai mulți oameni pleacă din /admin/broadcast.
// =============================================

const ROUTE = '/api/admin/notify'
const VALID_TYPES = ['info', 'warning', 'success', 'error']

export async function POST(request: Request) {
  const t = await getT()
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user?.id || session.user.role !== 'admin') return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })

    const body = await request.json().catch(() => null) as Record<string, unknown> | null
    const title = typeof body?.title === 'string' ? body.title.trim().slice(0, 200) : ''
    const message = typeof body?.message === 'string' ? body.message.trim().slice(0, 2000) : ''
    if (!title || !message) return NextResponse.json({ error: t('api.title_message_required') }, { status: 400 })
    const type = typeof body?.type === 'string' && VALID_TYPES.includes(body.type) ? body.type : 'info'
    const targetId = typeof body?.user_id === 'string' ? body.user_id : ''
    if (!targetId) return NextResponse.json({ error: t('api.user_id_missing') }, { status: 400 })

    const supabase = createAdminClient()
    const { data: user } = await supabase.from('users').select('id, email').eq('id', targetId).maybeSingle()
    if (!user) return NextResponse.json({ error: t('api.user_not_found') }, { status: 404 })

    const { error } = await supabase.from('notifications')
      .insert({ user_id: targetId, title, message, type, is_global: false, created_by: session.user.id })
    if (error) {
      logApiError(ROUTE, 500, 'Notificarea n-a putut fi trimisă', { error: error.message })
      return NextResponse.json({ error: t('api.notification_send_failed') }, { status: 500 })
    }
    await logAdminAction({ id: session.user.id, email: session.user.email }, 'notify_user', {
      targetUserId: targetId, targetLabel: user.email as string, details: { title, type }, ip: getClientIp(request),
    })
    return NextResponse.json({ ok: true, message: t('api.notification_sent') })
  } catch (err) {
    logApiError(ROUTE, 500, 'Eroare neașteptată', { error: err instanceof Error ? err.message : String(err) })
    return NextResponse.json({ error: t('api.internal_error') }, { status: 500 })
  }
}
