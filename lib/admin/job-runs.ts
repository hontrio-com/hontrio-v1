import { createAdminClient } from '@/lib/supabase/admin'
import { logError } from '@/lib/logger'

// =============================================
// Rulările sincronizării magazinelor și ale pilotului (job_runs): când, de
// unde a pornit (cron, administrator, omul), cum s-a terminat și eroarea. Un
// singur rând pe rulare, scris la final. Se păstrează 14 zile (cronul de
// păstrare a datelor). Panoul le arată pe fiecare cont; lista „Necesită
// atenție" și alertele se uită la eșecuri.
// Ultima trecere a fiecărui cron stă în cron_heartbeats (Starea sistemului).
// =============================================

export type RunKind = 'commerce_sync' | 'autopilot'
export type RunTrigger = 'cron' | 'admin' | 'user'

export async function logRun(run: {
  kind: RunKind; storeId: string; userId?: string | null; trigger: RunTrigger
  startedAt: number; ok: boolean; note?: string | null; error?: string | null
}): Promise<void> {
  try {
    const { error } = await createAdminClient().from('job_runs').insert({
      kind: run.kind, store_id: run.storeId, user_id: run.userId ?? null, trigger: run.trigger,
      started_at: new Date(run.startedAt).toISOString(), finished_at: new Date().toISOString(),
      ok: run.ok, note: run.note ? run.note.slice(0, 300) : null, error: run.error ? run.error.slice(0, 500) : null,
    })
    if (error) logError('admin/job-runs', 'Rularea nu s-a putut scrie', { kind: run.kind, storeId: run.storeId, error: error.message })
  } catch (err) {
    logError('admin/job-runs', 'Jurnalul rulărilor a aruncat', { kind: run.kind, error: err instanceof Error ? err.message : String(err) })
  }
}

export const CRONS = ['commerce-sync', 'ads-sync', 'retention', 'billing', 'watchdog'] as const
export type CronName = typeof CRONS[number]

/** Ultima trecere a unui cron (cron_heartbeats), scrisă la finalul lui. */
export async function beat(name: CronName, startedAt: number, ok: boolean, summary: string): Promise<void> {
  try {
    const { error } = await createAdminClient().from('cron_heartbeats').upsert({
      name, started_at: new Date(startedAt).toISOString(), finished_at: new Date().toISOString(),
      ok, summary: summary.slice(0, 300), duration_ms: Date.now() - startedAt,
    }, { onConflict: 'name' })
    if (error) logError('admin/heartbeat', 'Trecerea cronului nu s-a putut scrie', { name, error: error.message })
  } catch (err) {
    logError('admin/heartbeat', 'Trecerea cronului a aruncat', { name, error: err instanceof Error ? err.message : String(err) })
  }
}
