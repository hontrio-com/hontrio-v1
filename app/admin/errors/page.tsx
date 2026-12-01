'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Bug, CheckCircle2, RotateCcw } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { PageHeader } from '@/components/app/page-header'
import { Card } from '@/components/app/surface'
import { Badge } from '@/components/app/badge'
import { Button } from '@/components/app/button'
import { Segmented } from '@/components/app/tabs'
import { EmptyState, Skeleton } from '@/components/app/feedback'
import { FadeIn } from '@/components/app/motion'
import { useFormats } from '@/components/app/formats'
import { useTimeAgo } from '@/components/app/time'
import { useAdminData } from '@/components/admin/use-admin-data'
import { LoadError, RefreshButton } from '@/components/admin/parts'

// =============================================
// Erorile serverului, grupate (ca la Sentry): unde au apărut, de câte ori,
// prima și ultima dată și ultimele detalii. O eroare rezolvată care revine se
// redeschide singură; una nouă ajunge și în „Necesită atenție” și pe e-mail.
// =============================================

type ErrorGroup = {
  fingerprint: string; route: string; message: string; count: number; first_seen_at: string; last_seen_at: string
  last_extra: Record<string, unknown> | null; resolved_at: string | null; resolved_by: string | null
}

export default function ErrorsPage() {
  const { t } = useT()
  const f = useFormats('RON')
  const ago = useTimeAgo()
  const [status, setStatus] = useState<'open' | 'resolved'>('open')
  const [busy, setBusy] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const { data, loading, refresh } = useAdminData<{ errors: ErrorGroup[] }>(`/api/admin/errors?status=${status}`)

  async function act(fingerprint: string, action: 'resolve' | 'reopen') {
    setBusy(fingerprint)
    try {
      const res = await fetch('/api/admin/errors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, fingerprint }) })
      if (!res.ok) { toast.error(t('admin.acc_action_failed')); return }
      refresh()
    } finally { setBusy('') }
  }

  return (
    <FadeIn className="space-y-6">
      <PageHeader title={t('admin.errors_title')} description={t('admin.errors_desc')} actions={<RefreshButton loading={loading} onClick={refresh} />} />
      <Segmented id="err-status" value={status} onChange={setStatus} items={[{ value: 'open', label: t('admin.errors_open') }, { value: 'resolved', label: t('admin.errors_resolved') }]} />

      <Card className="overflow-hidden">
        {!data && loading ? (
          <div className="space-y-2 p-5">{[1, 2, 3].map(i => <Skeleton key={i} className="h-14 rounded-lg" />)}</div>
        ) : !data ? (
          <div className="p-5"><LoadError /></div>
        ) : data.errors.length === 0 ? (
          <EmptyState icon={status === 'open' ? <CheckCircle2 /> : <Bug />} title={t(status === 'open' ? 'admin.errors_none_open' : 'admin.errors_none_resolved')} description={t('admin.errors_none_desc')} />
        ) : (
          <ul className="divide-y divide-neutral-100">
            {data.errors.map(e => (
              <li key={e.fingerprint} className="px-5 py-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <button type="button" onClick={() => setOpen(o => (o === e.fingerprint ? null : e.fingerprint))} className="min-w-0 flex-1 text-left">
                    <p className="text-[13.5px] font-medium text-neutral-900">{e.message}</p>
                    <p className="mt-0.5 truncate font-mono text-[12px] text-neutral-500">{e.route}</p>
                    <p className="mt-1 text-[12px] text-neutral-500">
                      {t('admin.errors_seen', { last: ago(e.last_seen_at), first: ago(e.first_seen_at) })}
                      {e.resolved_at && <> · {t('admin.errors_resolved_by', { by: e.resolved_by ?? '—', when: ago(e.resolved_at) })}</>}
                    </p>
                  </button>
                  <div className="flex shrink-0 items-center gap-2">
                    <Badge tone={e.count >= 10 ? 'red' : 'amber'}>{t('admin.errors_count', { count: e.count, n: f.int.format(e.count) })}</Badge>
                    {e.resolved_at
                      ? <Button size="xs" loading={busy === e.fingerprint} onClick={() => act(e.fingerprint, 'reopen')}><RotateCcw />{t('admin.errors_reopen')}</Button>
                      : <Button size="xs" loading={busy === e.fingerprint} onClick={() => act(e.fingerprint, 'resolve')}><CheckCircle2 />{t('admin.errors_resolve')}</Button>}
                  </div>
                </div>
                {open === e.fingerprint && e.last_extra && (
                  <pre className="mt-3 max-h-56 overflow-auto rounded-lg bg-neutral-950 p-3 font-mono text-[11.5px] leading-relaxed text-neutral-100">{JSON.stringify(e.last_extra, null, 2)}</pre>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </FadeIn>
  )
}
