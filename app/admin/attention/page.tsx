'use client'

import { useState } from 'react'
import Link from 'next/link'
import { AlertOctagon, AlertTriangle, ArrowRight, CheckCircle2, Info } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { translateStored } from '@/lib/i18n/stored'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/components/app/page-header'
import { Card } from '@/components/app/surface'
import { Segmented } from '@/components/app/tabs'
import { EmptyState, Skeleton } from '@/components/app/feedback'
import { FadeIn } from '@/components/app/motion'
import { useTimeAgo } from '@/components/app/time'
import { useAdminData } from '@/components/admin/use-admin-data'
import { LoadError, RefreshButton } from '@/components/admin/parts'
import type { AttentionItem, Severity } from '@/lib/admin/attention'

// =============================================
// Necesită atenție: tot ce trebuie rezolvat pe platformă, într-un singur loc
// (lib/admin/attention.ts), cele critice primele. Fiecare rând duce acolo unde
// se rezolvă. Problemele noi, critice sau de atenționat, pleacă și pe e-mail
// (cronul de alerte).
// =============================================

type Filter = 'all' | Severity

const ICON: Record<Severity, React.ReactNode> = {
  critical: <AlertOctagon className="size-[18px] text-red-600" />,
  warning: <AlertTriangle className="size-[18px] text-amber-600" />,
  info: <Info className="size-[18px] text-neutral-400" />,
}

export default function AttentionPage() {
  const { t } = useT()
  const ago = useTimeAgo()
  const { data, loading, refresh } = useAdminData<{ items: AttentionItem[] }>('/api/admin/attention')
  const [filter, setFilter] = useState<Filter>('all')
  const items = data?.items ?? []
  const count = (s: Severity) => items.filter(i => i.severity === s).length
  const shown = filter === 'all' ? items : items.filter(i => i.severity === filter)

  return (
    <FadeIn className="space-y-6">
      <PageHeader title={t('admin.att_title')} description={t('admin.att_desc')} actions={<RefreshButton loading={loading} onClick={refresh} />} />

      <Segmented id="att-filter" value={filter} onChange={setFilter} items={[
        { value: 'all', label: t('admin.att_all', { count: items.length }) },
        { value: 'critical', label: t('admin.att_critical', { count: count('critical') }) },
        { value: 'warning', label: t('admin.att_warning', { count: count('warning') }) },
        { value: 'info', label: t('admin.att_info', { count: count('info') }) },
      ]} />

      <Card className="overflow-hidden">
        {!data && loading ? (
          <div className="space-y-2 p-5">{[1, 2, 3, 4].map(i => <Skeleton key={i} className="h-14 rounded-lg" />)}</div>
        ) : !data ? (
          <div className="p-5"><LoadError /></div>
        ) : shown.length === 0 ? (
          <EmptyState icon={<CheckCircle2 />} title={t('admin.att_empty')} description={t('admin.att_empty_desc')} />
        ) : (
          <ul className="divide-y divide-neutral-100">
            {shown.map(item => (
              <li key={item.key}>
                <Link href={item.href} className="group flex items-start gap-3 px-5 py-4 transition-colors hover:bg-neutral-50">
                  <span className="mt-0.5 shrink-0">{ICON[item.severity]}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] font-medium text-neutral-900">{t(`admin.att_kind_${item.kind}`, { count: item.count ?? 0 })}</span>
                    <span className="block truncate text-[12.5px] text-neutral-500">
                      {[item.user_label, item.store_label].filter(Boolean).join(' · ') || t('admin.att_platform')}
                      {item.since && <> · {ago(item.since)}</>}
                    </span>
                    {item.detail && <span className={cn('mt-0.5 block text-[12.5px]', item.severity === 'critical' ? 'text-red-600' : 'text-neutral-600')}>{translateStored(t, item.detail)}</span>}
                  </span>
                  <ArrowRight className="mt-1 size-4 shrink-0 text-neutral-300 transition-colors group-hover:text-neutral-700" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </FadeIn>
  )
}
