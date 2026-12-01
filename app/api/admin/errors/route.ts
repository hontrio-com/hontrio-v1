import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'
import { getClientIp } from '@/lib/security/rate-limit'
import { logAdminAction } from '@/lib/admin/audit'

// =============================================
// /api/admin/errors — erorile serverului, grupate după rută și mesaj
// (error_events, scrise de lib/logger.ts).
// GET ?status=open|resolved: cele mai noi primele (cel mult 200).
// POST { action: 'resolve' | 'reopen', fingerprint }: marcată rezolvată (dacă
// revine, se redeschide singură) sau redeschisă de mână.
// =============================================

export async function GET(request: Request) {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user || session.user.role !== 'admin') return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const status = new URL(request.url).searchParams.get('status') === 'resolved' ? 'resolved' : 'open'
  let query = createAdminClient().from('error_events').select('fingerprint, route, message, count, first_seen_at, last_seen_at, last_extra, resolved_at, resolved_by')
  query = status === 'open' ? query.is('resolved_at', null) : query.not('resolved_at', 'is', null)
  const { data, error } = await query.order('last_seen_at', { ascending: false }).limit(200)
  if (error) return NextResponse.json({ error: t('api.internal_error') }, { status: 500 })
  return NextResponse.json({ errors: data ?? [], status })
}

export async function POST(request: Request) {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user?.id || session.user.role !== 'admin') return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const body = await request.json().catch(() => null) as { action?: unknown; fingerprint?: unknown } | null
  const fingerprint = typeof body?.fingerprint === 'string' ? body.fingerprint : ''
  if (!fingerprint || (body?.action !== 'resolve' && body?.action !== 'reopen')) return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
  const resolve = body.action === 'resolve'
  const { data, error } = await createAdminClient().from('error_events')
    .update(resolve ? { resolved_at: new Date().toISOString(), resolved_by: session.user.email ?? null } : { resolved_at: null, resolved_by: null })
    .eq('fingerprint', fingerprint).select('route, message')
  if (error || !data?.length) return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
  await logAdminAction({ id: session.user.id, email: session.user.email }, resolve ? 'error_resolve' : 'error_reopen', {
    details: { scope: data[0].route, title: String(data[0].message).slice(0, 120) }, ip: getClientIp(request),
  })
  return NextResponse.json({ ok: true })
}
