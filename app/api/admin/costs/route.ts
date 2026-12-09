import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'
import { logApiError } from '@/lib/logger'
import { COUNTED_KINDS, DAILY_OPERATIONS } from '@/lib/google/quota'

// =============================================
// GET /api/admin/costs — costurile și consumul platformei:
// - baza de date: dimensiunea și cele mai mari tabele (admin_db_usage);
// - Google Ads API: cererile și operațiile pe zi (14 zile), față de limita
//   zilnică a accesului Basic (ziua din Pacific, ca a limitei);
// - rulările din ultimele 7 zile (sincronizare, pilot), pe pornire, și ultima
//   trecere a fiecărui cron, cu durata ei.
// =============================================

const ROUTE = '/api/admin/costs'

export async function GET() {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user || session.user.role !== 'admin') return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  try {
    const supabase = createAdminClient()
    const since14 = new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10)
    const [db, usage, runs, beats] = await Promise.all([
      supabase.rpc('admin_db_usage'),
      supabase.from('api_usage').select('day, kind, requests, operations, errors').gte('day', since14).order('day'),
      supabase.rpc('admin_run_stats', { p_since: new Date(Date.now() - 7 * 86_400_000).toISOString() }),
      supabase.from('cron_heartbeats').select('name, finished_at, ok, summary, duration_ms'),
    ])
    if (db.error) throw new Error(db.error.message)
    const days = new Map<string, { day: string; operations: number; requests: number; errors: number; mutate: number; refused: number }>()
    for (const r of usage.data ?? []) {
      const d = days.get(String(r.day)) ?? { day: String(r.day), operations: 0, requests: 0, errors: 0, mutate: 0, refused: 0 }
      d.requests += Number(r.requests); d.errors += Number(r.errors)
      // O cerere refuzată pentru limită nu s-a aplicat: nu intră în operațiile zilei, se arată separat
      if (COUNTED_KINDS.includes(String(r.kind))) d.operations += Number(r.operations)
      else if (r.kind === 'refused') d.refused += Number(r.operations)
      if (r.kind === 'mutate') d.mutate += Number(r.operations)
      days.set(d.day, d)
    }
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date())
    return NextResponse.json({
      db: db.data,
      api: { limit: DAILY_OPERATIONS, today, days: [...days.values()] },
      runs: runs.data ?? [],
      crons: beats.data ?? [],
    })
  } catch (err) {
    logApiError(ROUTE, 500, 'Costurile nu s-au putut citi', { error: err instanceof Error ? err.message : String(err) })
    return NextResponse.json({ error: t('api.internal_error') }, { status: 500 })
  }
}
