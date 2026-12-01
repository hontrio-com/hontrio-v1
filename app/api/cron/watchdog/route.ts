import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { logError } from '@/lib/logger'
import { bearerMatches } from '@/lib/security/compare'
import { runAlerts } from '@/lib/admin/alerts'
import { dispatchBroadcasts } from '@/lib/admin/broadcasts'
import { beat } from '@/lib/admin/job-runs'

// =============================================
// Cron (la 15 minute): alertele pentru administratori (lib/admin/alerts.ts)
// și anunțurile programate a căror oră a venit (lib/admin/broadcasts.ts).
// ?dry=1: doar socotește alertele, fără e-mail (pentru verificări).
// =============================================

export const maxDuration = 120

export async function GET(request: Request) {
  if (!bearerMatches(request.headers.get('authorization'), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) // i18n-ignore (răspuns pentru Vercel)
  }
  const startedAt = Date.now()
  const supabase = createAdminClient()
  const dryRun = new URL(request.url).searchParams.get('dry') === '1'
  let ok = true
  let alerts: Awaited<ReturnType<typeof runAlerts>> | null = null
  let broadcasts = 0
  try {
    alerts = await runAlerts(supabase, { dryRun })
  } catch (err) {
    ok = false
    logError('/api/cron/watchdog', 'Alertele nu au rulat', { error: err instanceof Error ? err.message : String(err) })
  }
  if (!dryRun) {
    try {
      broadcasts = await dispatchBroadcasts(supabase)
    } catch (err) {
      ok = false
      logError('/api/cron/watchdog', 'Anunțurile programate nu au plecat', { error: err instanceof Error ? err.message : String(err) })
    }
    // i18n-ignore: rezumat tehnic
    await beat('watchdog', startedAt, ok, alerts ? `noi ${alerts.fresh}, încă ${alerts.reminders}, rezolvate ${alerts.resolved}, anunțuri ${broadcasts}` : 'eroare')
  }
  return NextResponse.json({ ok, alerts, broadcasts })
}
