import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'
import { logApiError, logWarn } from '@/lib/logger'
import { getClientIp } from '@/lib/security/rate-limit'
import { logAdminAction } from '@/lib/admin/audit'
import { globalPilotPause, setGlobalPilotPause } from '@/lib/admin/pilot-pause'

// =============================================
// /api/admin/autopilot — oprirea de urgență a pilotului, pentru toate conturile.
// GET: starea (oprit sau nu, de ce, de cine) și câte conturi au pilotul oprit
//      doar pentru ele.
// POST { paused: boolean, reason? }: oprește sau repornește. Cât este oprit,
//      pilotul doar citește cifrele (lib/admin/pilot-pause.ts).
// =============================================

const ROUTE = '/api/admin/autopilot'

export async function GET() {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user?.id || session.user.role !== 'admin') return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const supabase = createAdminClient()
  const [pause, { count }] = await Promise.all([
    globalPilotPause(supabase),
    supabase.from('users').select('id', { count: 'exact', head: true }).not('autopilot_paused_at', 'is', null),
  ])
  return NextResponse.json({ pause, paused_accounts: count ?? 0 })
}

export async function POST(request: Request) {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user?.id || session.user.role !== 'admin') return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const body = await request.json().catch(() => null) as { paused?: unknown; reason?: unknown } | null
  if (typeof body?.paused !== 'boolean') return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : ''
  if (body.paused && !reason) return NextResponse.json({ error: t('admin.pause_reason_required') }, { status: 400 })

  const ok = await setGlobalPilotPause(createAdminClient(), body.paused ? { reason, by: session.user.email ?? null, adminId: session.user.id } : null)
  if (!ok) {
    logApiError(ROUTE, 500, 'Oprirea pilotului nu s-a putut salva', { paused: body.paused })
    return NextResponse.json({ error: t('api.internal_error') }, { status: 500 })
  }
  logWarn(ROUTE, body.paused ? 'Pilotul a fost oprit pentru toți' : 'Pilotul a fost repornit pentru toți', { adminId: session.user.id })
  await logAdminAction({ id: session.user.id, email: session.user.email }, body.paused ? 'autopilot_pause_all' : 'autopilot_resume_all', {
    details: body.paused ? { reason } : {}, ip: getClientIp(request),
  })
  return NextResponse.json({ ok: true })
}
