'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Activity, AlertTriangle, Megaphone, MessageSquare, Plug, Receipt, ScrollText, Store, UserPlus, Wallet, type LucideIcon } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { translateStored } from '@/lib/i18n/stored'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/components/app/page-header'
import { Card, Section } from '@/components/app/surface'
import { Segmented } from '@/components/app/tabs'
import { EmptyState, Skeleton } from '@/components/app/feedback'
import { FadeIn } from '@/components/app/motion'
import { useAdminData } from '@/components/admin/use-admin-data'
import { LoadError, RefreshButton } from '@/components/admin/parts'
import { PLATFORM_NAMES } from '@/lib/commerce/platforms'

// =============================================
// Activitatea: jurnalul platformei, pe zile. Conturi noi, magazine și Google
// legate, campanii lansate, tichete, facturi, rulări eșuate și acțiunile
// echipei. Filtrele aleg tipul și perioada (7, 30 sau 90 de zile).
// =============================================

type EventType = 'signup' | 'store_connected' | 'google_connected' | 'campaign_launched' | 'ticket_opened' | 'invoice_issued' | 'invoice_paid' | 'run_failed' | 'admin_action'
type ActivityEvent = { id: string; type: EventType; at: string; user_id: string | null; subject: string | null; detail: string | null }
type Filter = 'all' | 'accounts' | 'campaigns' | 'support' | 'billing' | 'failures' | 'team'

const ICONS: Record<EventType, LucideIcon> = {
  signup: UserPlus, store_connected: Store, google_connected: Plug, campaign_launched: Megaphone, ticket_opened: MessageSquare,
  invoice_issued: Receipt, invoice_paid: Wallet, run_failed: AlertTriangle, admin_action: ScrollText,
}
const GROUPS: Record<Exclude<Filter, 'all'>, EventType[]> = {
  accounts: ['signup', 'store_connected', 'google_connected'],
  campaigns: ['campaign_launched'],
  support: ['ticket_opened'],
  billing: ['invoice_issued', 'invoice_paid'],
  failures: ['run_failed'],
  team: ['admin_action'],
}

export default function AdminActivityPage() {
  const { t, intlLocale } = useT()
  const [days, setDays] = useState('7')
  const [filter, setFilter] = useState<Filter>('all')
  const { data, loading, refresh } = useAdminData<{ events: ActivityEvent[]; names: Record<string, string> }>(`/api/admin/activity?days=${days}`)
  const events = (data?.events ?? []).filter(e => filter === 'all' || GROUPS[filter].includes(e.type))

  /** Amănuntul evenimentului, în limba omului (platforma, tipul campaniei, acțiunea echipei, eroarea). */
  const detail = (e: ActivityEvent): string | null => {
    if (e.type === 'store_connected') return PLATFORM_NAMES[e.detail as keyof typeof PLATFORM_NAMES] ?? e.detail
    if (e.type === 'admin_action') return e.detail
    if (e.type === 'run_failed') return e.detail ? translateStored(t, e.detail) : null
    if (e.type === 'campaign_launched') return e.detail && t.has(`admin.camp_type_${e.detail}`) ? t(`admin.camp_type_${e.detail}`) : e.detail
    return e.detail
  }
  const title = (e: ActivityEvent): string => {
    if (e.type === 'admin_action') return t.has(`admin.audit_action_${e.subject}`) ? t(`admin.audit_action_${e.subject}`) : String(e.subject)
    if (e.type === 'run_failed') return t('admin.act_run_failed', { kind: t(`admin.runs_kind_${e.subject}`) })
    return t(`admin.act_${e.type}`, { subject: e.subject ?? '' })
  }

  const groups = new Map<string, ActivityEvent[]>()
  for (const e of events) {
    const date = new Date(e.at).toLocaleDateString(intlLocale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    groups.set(date, [...(groups.get(date) ?? []), e])
  }

  return (
    <FadeIn className="space-y-6">
      <PageHeader title={t('admin.nav_activity')} description={t('admin.act_desc')} actions={<RefreshButton loading={loading} onClick={refresh} />} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented id="act-filter" size="sm" value={filter} onChange={setFilter}
          items={(['all', 'accounts', 'campaigns', 'support', 'billing', 'failures', 'team'] as const).map(v => ({ value: v, label: t(`admin.act_filter_${v}`) }))} />
        <Segmented id="act-days" size="sm" value={days} onChange={setDays} items={['7', '30', '90'].map(v => ({ value: v, label: t('admin.act_days', { count: Number(v) }) }))} />
      </div>

      {loading && !data ? (
        <Card className="space-y-3 p-5">{[1, 2, 3, 4, 5].map(i => <Skeleton key={i} className="h-11" />)}</Card>
      ) : !data?.events ? (
        <LoadError />
      ) : events.length === 0 ? (
        <Card><EmptyState icon={<Activity />} title={t('admin.activity_empty')} description={t('admin.act_empty_desc')} /></Card>
      ) : (
        <div className="space-y-6">
          {[...groups].map(([date, items]) => (
            <Section key={date} title={<span className="first-letter:uppercase">{date}</span>}>
              <Card className="divide-y divide-neutral-100 overflow-hidden">
                {items.map(e => {
                  const Icon = ICONS[e.type] ?? Activity
                  const who = e.user_id ? data.names[e.user_id] : null
                  const more = detail(e)
                  const row = (
                    <>
                      <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg', e.type === 'run_failed' ? 'bg-red-50 text-red-600' : 'bg-neutral-100 text-neutral-500')}><Icon className="size-3.5" /></span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] text-neutral-900">{title(e)}</p>
                        <p className="mt-0.5 truncate text-[12px] text-neutral-500">
                          {[who, more, new Date(e.at).toLocaleTimeString(intlLocale, { hour: '2-digit', minute: '2-digit' })].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                    </>
                  )
                  return e.user_id
                    ? <Link key={e.id} href={`/admin/users/${e.user_id}`} className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-neutral-50">{row}</Link>
                    : <div key={e.id} className="flex items-center gap-3 px-5 py-3">{row}</div>
                })}
              </Card>
            </Section>
          ))}
        </div>
      )}
    </FadeIn>
  )
}
