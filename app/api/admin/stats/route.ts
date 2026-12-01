import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'
import { logApiError } from '@/lib/logger'
import { platformMetrics, type Cohort } from '@/lib/admin/metrics'
import { seesMoney } from '@/lib/admin/permissions'

// =============================================
// GET /api/admin/stats?cohort=all|d30|d90 — Statisticile platformei
// (lib/admin/metrics.ts): creșterea, utilizatorii activi, pâlnia de activare,
// retenția pe cohorte și conturile pierdute; venitul după grilă și reclamele
// agregate doar pentru proprietar și financiar. Plus ultimii înscriși.
// =============================================

const ROUTE = '/api/admin/stats'

export async function GET(request: Request) {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user || session.user.role !== 'admin') return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const raw = new URL(request.url).searchParams.get('cohort')
  const cohort: Cohort = raw === 'd30' || raw === 'd90' ? raw : 'all'
  try {
    const supabase = createAdminClient()
    const [metrics, recent, offers] = await Promise.all([
      platformMetrics(supabase, { cohort, money: seesMoney(session.user.adminRole ?? 'owner') }),
      supabase.from('users').select('id, email, name, created_at').order('created_at', { ascending: false }).limit(8),
      supabase.from('commerce_offers').select('id', { count: 'exact', head: true }),
    ])
    return NextResponse.json({ ...metrics, offers: offers.count ?? 0, recentUsers: recent.data ?? [], cohort })
  } catch (err) {
    logApiError(ROUTE, 500, 'Statisticile nu s-au putut calcula', { error: err instanceof Error ? err.message : String(err) })
    return NextResponse.json({ error: t('api.internal_error') }, { status: 500 })
  }
}
