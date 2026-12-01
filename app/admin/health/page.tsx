'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { CheckCircle2, CircleDashed, Pause, Play, XCircle } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/components/app/page-header'
import { Card } from '@/components/app/surface'
import { Badge, StatusDot } from '@/components/app/badge'
import { Button } from '@/components/app/button'
import { Checkbox, Textarea } from '@/components/app/input'
import { ConfirmDialog } from '@/components/app/dialog'
import { ChartLegend } from '@/components/app/charts'
import { ProgressBar } from '@/components/app/progress'
import { Skeleton } from '@/components/app/feedback'
import { FadeIn } from '@/components/app/motion'
import { useTimeAgo } from '@/components/app/time'
import { useAdminData } from '@/components/admin/use-admin-data'
import { LoadError, RefreshButton } from '@/components/admin/parts'
import type { Check, CheckId } from '@/lib/admin/health'
import type { GlobalPause } from '@/lib/admin/pilot-pause'

// =============================================
// Starea sistemului: sus, oprirea de urgență a pilotului (pentru toate
// conturile); apoi baza de date (și cât de repede răspunde), cheile Google,
// e-mailurile și cele cinci cronuri, după ultima lor trecere. Se poate lăsa
// să se verifice singură, la 30 de secunde. Când ceva cade, cronul de alerte
// trimite un e-mail administratorilor.
// =============================================

type HealthData = { checks: Check[]; allOk: boolean; checkedAt: string; pause: GlobalPause | null }

const CRON_IDS: CheckId[] = ['commerce_sync', 'ads_sync', 'retention', 'billing', 'watchdog']
const speed = (ms: number) => (ms < 300 ? 'bg-emerald-500' : ms < 1000 ? 'bg-amber-500' : 'bg-red-500')

/** Oprirea de urgență a pilotului, pentru toate conturile: starea și butonul, cu motivul cerut la oprire. */
function PilotSwitch({ pause, onChanged }: { pause: GlobalPause | null; onChanged: () => void }) {
  const { t, intlLocale } = useT()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  async function save() {
    setBusy(true)
    try {
      const res = await fetch('/api/admin/autopilot', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paused: !pause, reason }) })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body.error || t('admin.acc_action_failed')); return }
      toast.success(t(pause ? 'admin.pilot_all_resumed' : 'admin.pilot_all_paused'))
      setOpen(false)
      onChanged()
    } catch { toast.error(t('admin.acc_action_failed')) } finally { setBusy(false) }
  }

  return (
    <Card className={cn('p-5', pause && 'border-red-200 bg-red-50/40')}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.01em] text-neutral-950">
            {t('admin.pilot_all_title')}
            {pause ? <Badge tone="red" dot live>{t('admin.pilot_all_off')}</Badge> : <Badge tone="green" dot>{t('admin.pilot_all_on')}</Badge>}
          </p>
          <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-neutral-500">
            {pause
              ? t('admin.pilot_all_paused_detail', {
                when: new Intl.DateTimeFormat(intlLocale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(pause.at)),
                by: pause.by || '—', reason: pause.reason || '—',
              })
              : t('admin.pilot_all_hint')}
          </p>
        </div>
        {pause
          ? <Button variant="primary" onClick={() => { setReason(''); setOpen(true) }}><Play />{t('admin.pilot_all_resume')}</Button>
          : <Button variant="danger" onClick={() => { setReason(''); setOpen(true) }}><Pause />{t('admin.pilot_all_pause')}</Button>}
      </div>

      <ConfirmDialog open={open} onOpenChange={o => { if (!busy) setOpen(o) }} tone={pause ? 'primary' : 'danger'}
        title={t(pause ? 'admin.pilot_all_resume_title' : 'admin.pilot_all_pause_title')}
        description={t(pause ? 'admin.pilot_all_resume_desc' : 'admin.pilot_all_pause_desc')}
        confirmLabel={t(pause ? 'admin.pilot_all_resume' : 'admin.pilot_all_pause')} loading={busy}
        disabled={!pause && !reason.trim()} onConfirm={save}>
        {!pause && (
          <label className="block">
            <span className="mb-1.5 block text-[13px] font-medium text-neutral-700">{t('admin.acc_reason_label')}</span>
            <Textarea value={reason} onChange={e => setReason(e.target.value)} rows={3} maxLength={500} placeholder={t('admin.pilot_all_reason_placeholder')} />
          </label>
        )}
      </ConfirmDialog>
    </Card>
  )
}

export default function HealthPage() {
  const { t, intlLocale } = useT()
  const ago = useTimeAgo()
  const { data, loading, refresh } = useAdminData<HealthData>('/api/admin/health')
  const [auto, setAuto] = useState(false)

  /** Ce s-a găsit: timpul de răspuns, cheile sau ultima trecere a cronului. */
  const detail = (c: Check): string => {
    if (c.id === 'database') return c.ok ? t('admin.health_ms', { value: c.latency ?? 0 }) : t('admin.health_database_down')
    if (c.id === 'google_oauth') return c.ok ? t('admin.health_configured') : t('admin.health_not_configured')
    if (c.id === 'email') return c.local ? t('admin.health_email_local') : c.ok ? t('admin.health_configured') : t('admin.health_not_configured')
    if (c.idle) return t(c.id === 'ads_sync' || c.id === 'commerce_sync' ? 'admin.health_idle' : 'admin.health_no_beat')
    if (!c.last_at) return t('admin.health_never')
    if (c.failed) return t('admin.health_failed', { when: ago(c.last_at) })
    return c.ok ? t('admin.health_last_run', { when: ago(c.last_at) }) : t('admin.health_stale', { when: ago(c.last_at) })
  }

  useEffect(() => {
    if (!auto) return
    const timer = setInterval(refresh, 30_000)
    return () => clearInterval(timer)
  }, [auto, refresh])

  const checks = data?.checks ?? []
  const row = (check: Check) => (
    <div key={check.id} className="px-5 py-4">
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          {!check.ok ? <XCircle className="size-[18px] shrink-0 text-red-500" />
            : check.idle ? <CircleDashed className="size-[18px] shrink-0 text-neutral-400" />
            : <CheckCircle2 className="size-[18px] shrink-0 text-emerald-600" />}
          <div className="min-w-0">
            <p className="text-[14px] font-medium text-neutral-900">{t(`admin.health_${check.id}`)}</p>
            <p className="mt-0.5 text-[12px] leading-relaxed text-neutral-500">{t(`admin.health_${check.id}_hint`)}</p>
            <p className={cn('mt-0.5 break-words text-[12px] font-medium', check.ok ? 'text-neutral-700' : 'text-red-600')}>{detail(check)}</p>
          </div>
        </div>
        <Badge tone={!check.ok ? 'red' : check.idle ? 'neutral' : 'green'} dot className="shrink-0">
          {!check.ok ? t('admin.health_problem') : check.idle ? t('admin.health_waiting') : t('admin.health_ok')}
        </Badge>
      </div>
      {check.id === 'database' && check.ok && !!check.latency && (
        <ProgressBar value={(check.latency / 3000) * 100} className="mt-3 h-1" barClassName={cn(speed(check.latency))} />
      )}
    </div>
  )

  return (
    <FadeIn className="space-y-6">
      <PageHeader title={t('admin.nav_health')}
        description={data ? t('admin.health_checked_at', { time: new Date(data.checkedAt).toLocaleTimeString(intlLocale) }) : t('admin.health_checking')}
        actions={(
          <>
            <Checkbox checked={auto} onChange={setAuto} className="mr-1">{t('admin.health_auto')}</Checkbox>
            <RefreshButton loading={loading} onClick={refresh} label={t('admin.health_check')} />
          </>
        )} />

      {data && <PilotSwitch pause={data.pause} onChanged={refresh} />}

      {data && (
        <Card className="flex items-center gap-3 p-5">
          <StatusDot tone={data.allOk ? 'green' : 'red'} live className="size-2.5" />
          <div>
            <p className="text-[15px] font-semibold tracking-[-0.01em] text-neutral-950">{data.allOk ? t('admin.health_all_ok') : t('admin.health_issues')}</p>
            <p className="mt-0.5 text-[13px] text-neutral-500">{t('admin.health_services_online', { ok: checks.filter(c => c.ok).length, total: checks.length })}</p>
          </div>
        </Card>
      )}

      {loading && !data ? (
        <Card className="space-y-3 p-5">{[1, 2, 3, 4].map(i => <Skeleton key={i} className="h-12" />)}</Card>
      ) : !data?.checks ? (
        <LoadError />
      ) : (
        <>
          <Card className="divide-y divide-neutral-100 overflow-hidden">{checks.filter(c => !CRON_IDS.includes(c.id)).map(row)}</Card>
          <div>
            <h2 className="mb-3 text-[15px] font-semibold tracking-[-0.01em] text-neutral-900">{t('admin.health_crons')}</h2>
            <Card className="divide-y divide-neutral-100 overflow-hidden">{checks.filter(c => CRON_IDS.includes(c.id)).map(row)}</Card>
          </div>
        </>
      )}

      {data && (
        <ChartLegend items={[
          { label: t('admin.health_legend_fast'), className: 'bg-emerald-500' },
          { label: t('admin.health_legend_ok'), className: 'bg-amber-500' },
          { label: t('admin.health_legend_slow'), className: 'bg-red-500' },
        ]} />
      )}
    </FadeIn>
  )
}
