'use client'

import Link from 'next/link'
import { useT } from '@/lib/i18n/context'
import type { TFunction } from '@/lib/i18n/translate'
import { Table, Td, Th, Tr } from '@/components/app/table'
import type { AuditEntry } from '@/lib/admin/audit-types'

// =============================================
// Rândurile jurnalului acțiunilor de administrare: când, cine, ce, asupra cui
// și detaliile care contează (restul rămân în bază). Pe pagina jurnalului și
// în fila Activitate a unui cont.
// =============================================

// Detaliile arătate, în ordinea asta
const DETAIL_KEYS = ['role', 'start_date', 'store', 'reason', 'order_id', 'period', 'series', 'number', 'voided', 'result',
  'title', 'type', 'status', 'priority', 'tags', 'recipients', 'audience', 'scope'] as const

/** O valoare din detalii, tradusă când este una cunoscută (rolul, statusul, prioritatea, tipul). */
function detailValue(t: TFunction, key: string, value: unknown): string {
  if (typeof value === 'boolean') return t(value ? 'admin.audit_yes' : 'admin.audit_no')
  if (Array.isArray(value)) return value.map(String).join(', ')
  const text = String(value)
  const known = { role: `admin.users_role_${text}`, status: `admin.tickets_status_${text}`, priority: `admin.tickets_priority_${text}`, type: `admin.notif_type_${text}` }[key as 'role']
  return known && t.has(known) ? t(known) : text
}

export function AuditDetails({ details }: { details: Record<string, unknown> }) {
  const { t } = useT()
  const shown = DETAIL_KEYS.filter(k => details[k] !== undefined && details[k] !== null && details[k] !== '' && !(Array.isArray(details[k]) && !(details[k] as unknown[]).length))
  if (!shown.length) return <span className="text-neutral-300">—</span>
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-0.5">
      {shown.map(k => (
        <span key={k} className="min-w-0 max-w-full truncate">
          <span className="text-neutral-400">{t(`admin.audit_f_${k}`)}</span> <span className="text-neutral-700">{detailValue(t, k, details[k])}</span>
        </span>
      ))}
    </span>
  )
}

export function AuditTable({ entries, showTarget = true }: { entries: AuditEntry[]; showTarget?: boolean }) {
  const { t, intlLocale } = useT()
  const when = new Intl.DateTimeFormat(intlLocale, { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <Table>
      <thead>
        <tr>
          <Th>{t('admin.audit_col_when')}</Th>
          <Th>{t('admin.audit_col_admin')}</Th>
          <Th>{t('admin.audit_col_action')}</Th>
          {showTarget && <Th>{t('admin.audit_col_target')}</Th>}
          <Th>{t('admin.audit_col_details')}</Th>
        </tr>
      </thead>
      <tbody>
        {entries.map(e => (
          <Tr key={e.id}>
            <Td className="whitespace-nowrap text-neutral-600">{when.format(new Date(e.created_at))}</Td>
            <Td className="max-w-[200px] truncate text-neutral-700">{e.admin_email ?? '—'}</Td>
            <Td className="whitespace-nowrap font-medium text-neutral-900">{t.has(`admin.audit_action_${e.action}`) ? t(`admin.audit_action_${e.action}`) : e.action}</Td>
            {showTarget && (
              <Td className="max-w-[220px] truncate">
                {/* Un cont șters nu mai are pagină: rămâne doar eticheta */}
                {e.target_user_id && e.action !== 'account_delete'
                  ? <Link href={`/admin/users/${e.target_user_id}`} className="text-neutral-800 underline decoration-neutral-300 underline-offset-2 hover:decoration-neutral-800">{e.target_label || t('admin.audit_account')}</Link>
                  : <span className="text-neutral-600">{e.target_label || '—'}</span>}
              </Td>
            )}
            <Td className="text-[12.5px]"><AuditDetails details={e.details} /></Td>
          </Tr>
        ))}
      </tbody>
    </Table>
  )
}
