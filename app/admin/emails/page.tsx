'use client'

import { useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Mail, RefreshCw, Search } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { PageHeader } from '@/components/app/page-header'
import { Card } from '@/components/app/surface'
import { Badge, type Tone } from '@/components/app/badge'
import { Button } from '@/components/app/button'
import { Input, Select } from '@/components/app/input'
import { Table, Td, Th, Tr } from '@/components/app/table'
import { Callout, EmptyState, Skeleton } from '@/components/app/feedback'
import { Pagination } from '@/components/app/pagination'
import { FadeIn } from '@/components/app/motion'
import { useDebounced } from '@/components/app/time'
import { useAdminData } from '@/components/admin/use-admin-data'
import { LoadError, RefreshButton } from '@/components/admin/parts'

// =============================================
// E-mailurile trimise de platformă: cui, ce, când și ce s-a întâmplat cu ele.
// „Trimis" înseamnă că Resend l-a primit; starea de după (livrat, respins,
// marcat ca spam, deschis) se cere de la Resend, pentru rândurile alese.
// =============================================

type EmailRow = {
  id: string; user_id: string | null; to_email: string; kind: string; subject: string; provider_id: string | null
  status: string; error: string | null; created_at: string; checked_at: string | null
}
type EmailsPage = { emails: EmailRow[]; total: number; page: number; perPage: number; resend: boolean }

const KINDS = ['verify', 'password_reset', 'welcome', 'account_exists', 'pilot', 'billing', 'broadcast', 'admin_alert', 'admin_ticket', 'other']
const STATUSES = ['sent', 'delivered', 'opened', 'clicked', 'delivery_delayed', 'bounced', 'complained', 'failed', 'local']
const TONE: Record<string, Tone> = {
  sent: 'neutral', queued: 'neutral', delivered: 'green', opened: 'green', clicked: 'green', delivery_delayed: 'amber',
  bounced: 'red', complained: 'red', failed: 'red', local: 'neutral',
}

export default function EmailsPage() {
  const { t, intlLocale } = useT()
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState('')
  const [status, setStatus] = useState('')
  const [checking, setChecking] = useState(false)
  const q = useDebounced(search.trim(), 300)
  const params = new URLSearchParams({ page: String(page), ...(q ? { q } : {}), ...(kind ? { kind } : {}), ...(status ? { status } : {}) })
  const { data, loading, refresh } = useAdminData<EmailsPage>(`/api/admin/emails?${params}`)
  const fmt = new Intl.DateTimeFormat(intlLocale, { dateStyle: 'medium', timeStyle: 'short' })
  // Rândurile pe care Resend le poate spune mai departe: trimise, cu id-ul lor
  const checkable = (data?.emails ?? []).filter(e => e.provider_id && ['sent', 'queued', 'delivery_delayed', 'delivered', 'opened'].includes(e.status)).slice(0, 20)

  async function check() {
    setChecking(true)
    try {
      const res = await fetch('/api/admin/emails', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'check', ids: checkable.map(e => e.id) }) })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(body.error || t('admin.acc_action_failed')); return }
      toast.success(t('admin.emails_checked', { count: Number(body.checked ?? 0) }))
      refresh()
    } catch { toast.error(t('admin.acc_action_failed')) } finally { setChecking(false) }
  }

  return (
    <FadeIn className="space-y-6">
      <PageHeader title={t('admin.emails_title')} description={t('admin.emails_desc')}
        actions={<>
          <RefreshButton loading={loading} onClick={refresh} />
          <Button variant="primary" loading={checking} disabled={!data?.resend || !checkable.length} onClick={check}>{!checking && <RefreshCw />}{t('admin.emails_check')}</Button>
        </>} />

      {data && !data.resend && <Callout tone="info">{t('admin.emails_local_hint')}</Callout>}

      <div className="flex flex-col gap-3 sm:flex-row">
        <Input icon={<Search />} value={search} onChange={e => { setSearch(e.target.value); setPage(1) }} placeholder={t('admin.emails_search')} aria-label={t('admin.emails_search')} wrapperClassName="flex-1" />
        <Select value={kind} onChange={e => { setKind(e.target.value); setPage(1) }} wrapperClassName="sm:w-52" aria-label={t('admin.emails_col_kind')}>
          <option value="">{t('admin.emails_all_kinds')}</option>
          {KINDS.map(k => <option key={k} value={k}>{t(`admin.emails_kind_${k}`)}</option>)}
        </Select>
        <Select value={status} onChange={e => { setStatus(e.target.value); setPage(1) }} wrapperClassName="sm:w-48" aria-label={t('admin.emails_col_status')}>
          <option value="">{t('admin.emails_all_statuses')}</option>
          {STATUSES.map(s => <option key={s} value={s}>{t(`admin.emails_status_${s}`)}</option>)}
        </Select>
      </div>

      <Card className="overflow-hidden">
        {!data && loading ? (
          <div className="space-y-2 p-5">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-9 rounded-lg" />)}</div>
        ) : !data ? (
          <div className="p-5"><LoadError /></div>
        ) : data.emails.length === 0 ? (
          <EmptyState icon={<Mail />} title={t('admin.emails_empty')} description={t('admin.emails_empty_desc')} />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>{t('admin.audit_col_when')}</Th>
                <Th>{t('admin.emails_col_to')}</Th>
                <Th>{t('admin.emails_col_kind')}</Th>
                <Th>{t('admin.emails_col_subject')}</Th>
                <Th>{t('admin.emails_col_status')}</Th>
              </tr>
            </thead>
            <tbody>
              {data.emails.map(e => (
                <Tr key={e.id}>
                  <Td className="whitespace-nowrap text-neutral-600">{fmt.format(new Date(e.created_at))}</Td>
                  <Td className="max-w-[220px] truncate">
                    {e.user_id ? <Link href={`/admin/users/${e.user_id}`} className="text-neutral-800 underline decoration-neutral-300 underline-offset-2 hover:decoration-neutral-800">{e.to_email}</Link> : <span className="text-neutral-700">{e.to_email}</span>}
                  </Td>
                  <Td className="whitespace-nowrap text-neutral-600">{t.has(`admin.emails_kind_${e.kind}`) ? t(`admin.emails_kind_${e.kind}`) : e.kind}</Td>
                  <Td className="max-w-[300px] truncate text-neutral-800">{e.subject}</Td>
                  <Td className="whitespace-nowrap">
                    <Badge tone={TONE[e.status] ?? 'neutral'} dot>{t.has(`admin.emails_status_${e.status}`) ? t(`admin.emails_status_${e.status}`) : e.status}</Badge>
                    {e.error && <span className="mt-0.5 block max-w-[220px] truncate text-[11.5px] text-red-600" title={e.error}>{e.error}</span>}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      {data && data.total > data.perPage && <Pagination page={data.page} total={data.total} perPage={data.perPage} onChange={setPage} />}
    </FadeIn>
  )
}
