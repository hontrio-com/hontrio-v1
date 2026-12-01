import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'
import { healthChecks } from '@/lib/admin/health'
import { globalPilotPause } from '@/lib/admin/pilot-pause'

// =============================================
// GET /api/admin/health — ce ține platforma în viață (lib/admin/health.ts):
// baza de date, cheile Google, e-mailurile și cronurile, plus oprirea de
// urgență a pilotului (dacă este pornită). Detaliile tehnice rămân în jurnal.
// =============================================

export async function GET() {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user || session.user.role !== 'admin') {
    return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  }
  const supabase = createAdminClient()
  const [checks, pause] = await Promise.all([healthChecks(supabase), globalPilotPause(supabase)])
  return NextResponse.json({ checks, allOk: checks.every(c => c.ok), checkedAt: new Date().toISOString(), pause })
}
