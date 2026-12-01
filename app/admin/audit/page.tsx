'use client'

import { useState } from 'react'
import { ScrollText, Search } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { PageHeader } from '@/components/app/page-header'
import { Card } from '@/components/app/surface'
import { Input, Select } from '@/components/app/input'
import { EmptyState, Skeleton } from '@/components/app/feedback'
import { Pagination } from '@/components/app/pagination'
import { FadeIn } from '@/components/app/motion'
import { useDebounced } from '@/components/app/time'
import { useAdminData } from '@/components/admin/use-admin-data'
import { LoadError, RefreshButton } from '@/components/admin/parts'
import { AuditTable } from '@/components/admin/audit-list'
import { AUDIT_ACTIONS, type AuditEntry } from '@/lib/admin/audit-types'

// =============================================
// Jurnalul acțiunilor de administrare: ce a făcut fiecare administrator și
// asupra cui (rolul schimbat, contul șters, intrarea în cont, anunțurile,
// facturarea, pilotul oprit...), cele mai noi primele, cu filtru și căutare.
// =============================================

type AuditPage = { entries: AuditEntry[]; total: number; page: number; perPage: number }

export default function AdminAuditPage() {
  const { t } = useT()
  const [page, setPage] = useState(1)
  const [action, setAction] = useState('')
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim(), 300)
  const params = new URLSearchParams({ page: String(page), ...(action ? { action } : {}), ...(q ? { q } : {}) })
  const { data, loading, refresh } = useAdminData<AuditPage>(`/api/admin/audit?${params}`)

  return (
    <FadeIn className="space-y-6">
      <PageHeader title={t('admin.audit_title')} description={t('admin.audit_desc')}
        actions={<RefreshButton loading={loading} onClick={refresh} />} />

      <div className="flex flex-col gap-3 sm:flex-row">
        <Input icon={<Search />} value={search} onChange={e => { setSearch(e.target.value); setPage(1) }} placeholder={t('admin.audit_search')}
          aria-label={t('admin.audit_search')} wrapperClassName="flex-1" />
        <Select value={action} onChange={e => { setAction(e.target.value); setPage(1) }} wrapperClassName="sm:w-64" aria-label={t('admin.audit_col_action')}>
          <option value="">{t('admin.audit_all_actions')}</option>
          {AUDIT_ACTIONS.map(a => <option key={a} value={a}>{t(`admin.audit_action_${a}`)}</option>)}
        </Select>
      </div>

      <Card className="overflow-hidden">
        {!data && loading ? (
          <div className="space-y-2 p-5">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-9 rounded-lg" />)}</div>
        ) : !data ? (
          <div className="p-5"><LoadError /></div>
        ) : data.entries.length === 0 ? (
          <EmptyState icon={<ScrollText />} title={t('admin.audit_empty')} description={q || action ? t('admin.audit_empty_filtered') : t('admin.audit_empty_desc')} />
        ) : (
          <AuditTable entries={data.entries} />
        )}
      </Card>

      {data && data.total > data.perPage && (
        <Pagination page={data.page} total={data.total} perPage={data.perPage} onChange={setPage} />
      )}
    </FadeIn>
  )
}
