'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Plus, ToggleRight, Trash2, X } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { PageHeader } from '@/components/app/page-header'
import { Card } from '@/components/app/surface'
import { Button } from '@/components/app/button'
import { Input, Select } from '@/components/app/input'
import { Segmented } from '@/components/app/tabs'
import { ConfirmDialog } from '@/components/app/dialog'
import { EmptyState, Skeleton } from '@/components/app/feedback'
import { FadeIn } from '@/components/app/motion'
import { useTimeAgo } from '@/components/app/time'
import { useAdminData } from '@/components/admin/use-admin-data'
import { LoadError, RefreshButton } from '@/components/admin/parts'

// =============================================
// Funcțiile pornite doar pentru unele conturi: o funcție nouă din cod se
// pornește întâi pentru câteva conturi alese, apoi pentru toți. Codul o
// întreabă cu `isFlagOn` (server) sau `useFlag` (pagini), după cheia ei.
// =============================================

type Flag = { key: string; description: string | null; mode: 'off' | 'all' | 'some'; user_ids: string[]; updated_at: string }
type Account = { id: string; email: string; name: string | null }

async function post(body: Record<string, unknown>) {
  const res = await fetch('/api/admin/flags', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { ok: res.ok, data: await res.json().catch(() => ({})) as Record<string, unknown> }
}

export default function FlagsPage() {
  const { t } = useT()
  const ago = useTimeAgo()
  const { data, loading, refresh } = useAdminData<{ flags: Flag[]; accounts: Account[] }>('/api/admin/flags')
  const [key, setKey] = useState('')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState('')
  const [removing, setRemoving] = useState<string | null>(null)
  const label = (id: string) => { const a = data?.accounts.find(x => x.id === id); return a ? (a.name || a.email) : id.slice(0, 8) }

  async function run(body: Record<string, unknown>, tag: string) {
    setBusy(tag)
    const r = await post(body)
    setBusy('')
    if (!r.ok) { toast.error(String(r.data.error || t('admin.acc_action_failed'))); return false }
    refresh()
    return true
  }

  return (
    <FadeIn className="space-y-6">
      <PageHeader title={t('admin.flags_title')} description={t('admin.flags_desc')} actions={<RefreshButton loading={loading} onClick={refresh} />} />

      <Card className="p-5">
        <p className="text-[13px] font-medium text-neutral-800">{t('admin.flags_new')}</p>
        <form className="mt-3 flex flex-col gap-2 sm:flex-row" onSubmit={async e => {
          e.preventDefault()
          if (await run({ action: 'create', key, description }, 'create')) { setKey(''); setDescription('') }
        }}>
          <Input value={key} onChange={e => setKey(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))} placeholder={t('admin.flags_key_placeholder')}
            maxLength={40} className="font-mono" wrapperClassName="sm:w-64" aria-label={t('admin.flags_key')} />
          <Input value={description} onChange={e => setDescription(e.target.value)} placeholder={t('admin.flags_description_placeholder')} maxLength={300}
            wrapperClassName="flex-1" aria-label={t('admin.flags_description')} />
          <Button type="submit" variant="primary" loading={busy === 'create'} disabled={!/^[a-z0-9_]{2,40}$/.test(key)}><Plus />{t('admin.flags_add')}</Button>
        </form>
        <p className="mt-2 text-[12px] text-neutral-500">{t('admin.flags_key_hint')}</p>
      </Card>

      {!data && loading ? (
        <Card className="space-y-2 p-5">{[1, 2].map(i => <Skeleton key={i} className="h-16 rounded-lg" />)}</Card>
      ) : !data ? (
        <LoadError />
      ) : data.flags.length === 0 ? (
        <Card><EmptyState icon={<ToggleRight />} title={t('admin.flags_none')} description={t('admin.flags_none_desc')} /></Card>
      ) : (
        <div className="space-y-3">
          {data.flags.map(flag => (
            <Card key={flag.key} className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-[13.5px] font-semibold text-neutral-900">{flag.key}</p>
                  {flag.description && <p className="mt-0.5 text-[13px] text-neutral-600">{flag.description}</p>}
                  <p className="mt-1 text-[12px] text-neutral-400">{t('admin.flags_updated', { when: ago(flag.updated_at) })}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Segmented id={`flag-${flag.key}`} size="sm" value={flag.mode}
                    onChange={mode => run({ action: 'update', key: flag.key, mode, user_ids: flag.user_ids }, flag.key)}
                    items={(['off', 'some', 'all'] as const).map(m => ({ value: m, label: t(`admin.flags_mode_${m}`) }))} />
                  <Button size="icon" variant="ghost" aria-label={t('admin.flags_delete')} onClick={() => setRemoving(flag.key)}><Trash2 /></Button>
                </div>
              </div>
              {flag.mode === 'some' && (
                <div className="mt-4 flex flex-wrap items-center gap-1.5">
                  {flag.user_ids.map(id => (
                    <span key={id} className="inline-flex items-center gap-1 rounded-full bg-neutral-100 py-0.5 pl-2.5 pr-1 text-[12px] text-neutral-700 ring-1 ring-inset ring-neutral-200">
                      {label(id)}
                      <button type="button" aria-label={t('admin.flags_remove_account')} disabled={busy === flag.key}
                        onClick={() => run({ action: 'update', key: flag.key, mode: 'some', user_ids: flag.user_ids.filter(x => x !== id) }, flag.key)}
                        className="grid size-4 place-items-center rounded-full text-neutral-400 hover:bg-neutral-200 hover:text-neutral-800"><X className="size-3" /></button>
                    </span>
                  ))}
                  <Select value="" wrapperClassName="w-64" aria-label={t('admin.flags_add_account')} disabled={busy === flag.key}
                    onChange={e => { if (e.target.value) run({ action: 'update', key: flag.key, mode: 'some', user_ids: [...flag.user_ids, e.target.value] }, flag.key) }}>
                    <option value="">{t('admin.flags_add_account')}</option>
                    {data.accounts.filter(a => !flag.user_ids.includes(a.id)).map(a => <option key={a.id} value={a.id}>{a.name ? `${a.name} · ${a.email}` : a.email}</option>)}
                  </Select>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      <ConfirmDialog open={!!removing} onOpenChange={o => { if (!o) setRemoving(null) }} title={t('admin.flags_delete_title')}
        description={t('admin.flags_delete_desc', { key: removing ?? '' })} confirmLabel={t('admin.flags_delete')} loading={busy === 'delete'}
        onConfirm={async () => { if (removing && await run({ action: 'delete', key: removing }, 'delete')) setRemoving(null) }} />
    </FadeIn>
  )
}
