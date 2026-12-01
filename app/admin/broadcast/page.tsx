'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { CalendarClock, FlaskConical, Send, Undo2, X } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/components/app/page-header'
import { Card, CardFooter, CardHeader } from '@/components/app/surface'
import { Badge, type Tone } from '@/components/app/badge'
import { Button } from '@/components/app/button'
import { Checkbox, ChoiceCard, Input, Select, Textarea } from '@/components/app/input'
import { Segmented } from '@/components/app/tabs'
import { Table, Td, Th, Tr } from '@/components/app/table'
import { ConfirmDialog } from '@/components/app/dialog'
import { EmptyState } from '@/components/app/feedback'
import { FadeIn } from '@/components/app/motion'
import { useDebounced } from '@/components/app/time'
import { useAdminData } from '@/components/admin/use-admin-data'
import { RefreshButton } from '@/components/admin/parts'
import { COMMERCE_PLATFORMS, PLATFORM_NAMES } from '@/lib/commerce/platforms'
import type { Audience, BroadcastRow, Segment } from '@/lib/admin/broadcasts'

// =============================================
// Anunțuri: o notificare în aplicație (și, la cerere, un e-mail) către toți
// sau către o parte (ce au legat, platforma, limba), în română și engleză,
// acum sau la o oră aleasă. Înainte, un test doar la tine. Dedesubt, istoricul:
// câți l-au primit, câți l-au citit, iar un anunț trimis se poate retrage.
// =============================================

const TYPES = ['info', 'success', 'warning', 'error']
const SEGMENTS: Segment[] = ['all', 'store', 'no_store', 'google', 'campaigns', 'admins']
const STATUS_TONE: Record<string, Tone> = { sent: 'green', scheduled: 'brand', sending: 'amber', cancelled: 'neutral', withdrawn: 'neutral', failed: 'red' }

type History = BroadcastRow & { delivered: number; read: number; error: string | null }
type Preview = { count: number; ro: number; en: number; emails: number }

async function post(body: Record<string, unknown>) {
  const res = await fetch('/api/admin/broadcast', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { ok: res.ok, data: await res.json().catch(() => ({})) as Record<string, unknown> }
}

export default function BroadcastPage() {
  const { t, intlLocale } = useT()
  const [kind, setKind] = useState('info')
  const [lang, setLang] = useState<'ro' | 'en'>('ro')
  const [text, setText] = useState({ title_ro: '', message_ro: '', title_en: '', message_en: '' })
  const [audience, setAudience] = useState<Audience>({ segment: 'all', platforms: [], locale: 'all' })
  const [sendEmail, setSendEmail] = useState(false)
  const [later, setLater] = useState(false)
  const [when, setWhen] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState('')
  const [undo, setUndo] = useState<{ id: string; action: 'cancel' | 'withdraw' } | null>(null)
  const history = useAdminData<{ broadcasts: History[] }>('/api/admin/broadcast')
  const settledAudience = useDebounced(audience, 300)
  const fmt = new Intl.DateTimeFormat(intlLocale, { dateStyle: 'medium', timeStyle: 'short' })

  // Câți îl primesc, pentru publicul ales (după ce alegerea se oprește din schimbat)
  useEffect(() => {
    let alive = true
    post({ action: 'preview', audience: settledAudience }).then(r => { if (alive && r.ok) setPreview(r.data as unknown as Preview) })
    return () => { alive = false }
  }, [settledAudience])

  const english = !!text.title_en.trim() || !!text.message_en.trim()
  const ready = !!text.title_ro.trim() && !!text.message_ro.trim() && (!english || (!!text.title_en.trim() && !!text.message_en.trim()))
    && (!later || !!when)
  const content = { kind, ...text, send_email: sendEmail }
  const shownTitle = lang === 'en' && text.title_en ? text.title_en : text.title_ro
  const shownMessage = lang === 'en' && text.message_en ? text.message_en : text.message_ro

  async function run(action: 'test' | 'send') {
    setBusy(action)
    const r = await post({ action, ...content, audience, scheduled_at: action === 'send' && later && when ? new Date(when).toISOString() : null })
    setBusy('')
    if (!r.ok) { toast.error(String(r.data.error || t('admin.bc_failed'))); return }
    toast.success(String(r.data.message || t('admin.bc_sent', { count: 0 })))
    if (action === 'send') {
      setConfirming(false)
      setText({ title_ro: '', message_ro: '', title_en: '', message_en: '' })
      setLater(false); setWhen('')
      history.refresh()
    }
  }

  async function revert() {
    if (!undo) return
    setBusy(undo.action)
    const r = await post({ action: undo.action, id: undo.id })
    setBusy('')
    setUndo(null)
    if (!r.ok) { toast.error(String(r.data.error || t('admin.bc_failed'))); return }
    toast.success(String(r.data.message))
    history.refresh()
  }

  const togglePlatform = (p: string) => setAudience(a => ({ ...a, platforms: a.platforms.includes(p) ? a.platforms.filter(x => x !== p) : [...a.platforms, p] }))
  const audienceLabel = (a: Audience) => [t(`admin.bc_seg_${a.segment}`), ...a.platforms.map(p => PLATFORM_NAMES[p as keyof typeof PLATFORM_NAMES] ?? p),
    a.locale !== 'all' ? t(`admin.bc_lang_${a.locale}`) : null].filter(Boolean).join(' · ')

  return (
    <FadeIn className="space-y-6">
      <PageHeader title={t('admin.broadcast_title')} description={t('admin.bc_subtitle')} />

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card>
          <div className="space-y-6 p-5">
            <div>
              <p className="mb-2 text-[13px] font-medium text-neutral-700">{t('admin.broadcast_message_type')}</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {TYPES.map(v => (
                  <ChoiceCard key={v} active={kind === v} onClick={() => setKind(v)} title={t(`admin.notif_type_${v}`)} description={t(`admin.broadcast_type_${v}_desc`)} />
                ))}
              </div>
            </div>

            <div>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[13px] font-medium text-neutral-700">{t('admin.bc_text')}</p>
                <Segmented id="bc-lang" size="sm" value={lang} onChange={setLang} items={[{ value: 'ro', label: t('admin.bc_lang_ro') }, { value: 'en', label: t('admin.bc_lang_en') }]} />
              </div>
              <div className="space-y-3">
                <Input value={lang === 'ro' ? text.title_ro : text.title_en} maxLength={120} aria-label={t('admin.field_title')}
                  onChange={e => setText(s => ({ ...s, [`title_${lang}`]: e.target.value }))} placeholder={t(lang === 'ro' ? 'admin.broadcast_title_placeholder' : 'admin.bc_title_en_placeholder')} />
                <Textarea value={lang === 'ro' ? text.message_ro : text.message_en} maxLength={1000} rows={4} aria-label={t('admin.field_message')}
                  onChange={e => setText(s => ({ ...s, [`message_${lang}`]: e.target.value }))} placeholder={t(lang === 'ro' ? 'admin.broadcast_message_placeholder' : 'admin.bc_message_en_placeholder')} />
                <p className="text-[12px] leading-relaxed text-neutral-500">{t(lang === 'ro' ? 'admin.bc_ro_hint' : 'admin.bc_en_hint')}</p>
              </div>
            </div>

            <div>
              <p className="mb-2 text-[13px] font-medium text-neutral-700">{t('admin.bc_audience')}</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Select value={audience.segment} onChange={e => setAudience(a => ({ ...a, segment: e.target.value as Segment }))} aria-label={t('admin.bc_audience')}>
                  {SEGMENTS.map(s => <option key={s} value={s}>{t(`admin.bc_seg_${s}`)}</option>)}
                </Select>
                <Select value={audience.locale} onChange={e => setAudience(a => ({ ...a, locale: e.target.value as Audience['locale'] }))} aria-label={t('admin.bc_language')}>
                  <option value="all">{t('admin.bc_lang_all')}</option>
                  <option value="ro">{t('admin.bc_lang_ro')}</option>
                  <option value="en">{t('admin.bc_lang_en')}</option>
                </Select>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {COMMERCE_PLATFORMS.map(p => (
                  <button key={p} type="button" onClick={() => togglePlatform(p)} aria-pressed={audience.platforms.includes(p)}
                    className={cn('rounded-full px-3 py-1 text-[12.5px] font-medium ring-1 ring-inset transition-colors',
                      audience.platforms.includes(p) ? 'bg-neutral-900 text-white ring-neutral-900' : 'bg-white text-neutral-600 ring-neutral-200 hover:ring-neutral-400')}>
                    {PLATFORM_NAMES[p]}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-[12px] text-neutral-500">{t('admin.bc_platforms_hint')}</p>
              {preview && (
                <p className="mt-3 rounded-xl bg-neutral-50 px-3 py-2 text-[13px] text-neutral-700 ring-1 ring-inset ring-neutral-200/70">
                  {t('admin.bc_preview_count', { count: preview.count, ro: preview.ro, en: preview.en })}
                </p>
              )}
            </div>

            <div className="space-y-3">
              <Checkbox checked={sendEmail} onChange={setSendEmail}>
                {t('admin.bc_send_email')}{preview ? ` · ${t('admin.bc_email_count', { count: preview.emails })}` : ''}
              </Checkbox>
              <div className="flex flex-wrap items-center gap-3">
                <Segmented id="bc-when" size="sm" value={later ? 'later' : 'now'} onChange={v => setLater(v === 'later')}
                  items={[{ value: 'now', label: t('admin.bc_now') }, { value: 'later', label: t('admin.bc_later') }]} />
                {later && <Input type="datetime-local" value={when} onChange={e => setWhen(e.target.value)} wrapperClassName="w-60" aria-label={t('admin.bc_later')} />}
              </div>
            </div>
          </div>
          <CardFooter className="flex-wrap justify-end">
            <Button loading={busy === 'test'} disabled={!ready || !!busy} onClick={() => run('test')}>{busy !== 'test' && <FlaskConical />}{t('admin.bc_test')}</Button>
            <Button variant="primary" disabled={!ready || !!busy || !preview?.count} onClick={() => setConfirming(true)}>
              {later ? <CalendarClock /> : <Send />}{t(later ? 'admin.bc_schedule' : 'admin.bc_send')}
            </Button>
          </CardFooter>
        </Card>

        <Card className="lg:sticky lg:top-20">
          <CardHeader title={t('admin.broadcast_preview')} description={t(lang === 'ro' ? 'admin.bc_lang_ro' : 'admin.bc_lang_en')} />
          <div className="p-5 pt-3">
            <div className="rounded-xl bg-neutral-50 p-4 ring-1 ring-neutral-200/70">
              <p className="break-words text-[13px] font-semibold text-neutral-900">{shownTitle || '—'}</p>
              <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-neutral-500">{shownMessage || '—'}</p>
            </div>
          </div>
        </Card>
      </div>

      <Card className="overflow-hidden">
        <CardHeader title={t('admin.bc_history')} description={t('admin.bc_history_hint')} action={<RefreshButton loading={history.loading} onClick={history.refresh} />} />
        {!history.data?.broadcasts.length ? (
          <EmptyState icon={<Send />} title={t('admin.bc_history_empty')} className="py-12" />
        ) : (
          <div className="mt-3">
            <Table>
              <thead>
                <tr>
                  <Th>{t('admin.bc_col_when')}</Th>
                  <Th>{t('admin.field_title')}</Th>
                  <Th>{t('admin.bc_audience')}</Th>
                  <Th className="text-right">{t('admin.bc_col_read')}</Th>
                  <Th>{t('admin.bc_col_status')}</Th>
                  <Th />
                </tr>
              </thead>
              <tbody>
                {history.data.broadcasts.map(b => (
                  <Tr key={b.id}>
                    <Td className="whitespace-nowrap text-neutral-600">{fmt.format(new Date(b.sent_at ?? b.scheduled_at ?? b.created_at))}</Td>
                    <Td className="max-w-[260px]">
                      <span className="block truncate font-medium text-neutral-900">{b.title_ro}</span>
                      <span className="block truncate text-[12px] text-neutral-400">{b.created_by_email}{b.send_email ? ` · ${t('admin.bc_with_email', { count: b.emails_sent })}` : ''}</span>
                    </Td>
                    <Td className="max-w-[220px] truncate text-neutral-600">{audienceLabel(b.audience)}</Td>
                    <Td className="whitespace-nowrap text-right tabular-nums text-neutral-700">
                      {b.status === 'sent' ? `${b.read} / ${b.delivered}${b.delivered ? ` · ${Math.round((b.read / b.delivered) * 100)}%` : ''}` : '—'}
                    </Td>
                    <Td><Badge tone={STATUS_TONE[b.status] ?? 'neutral'} dot>{t(`admin.bc_status_${b.status}`)}</Badge></Td>
                    <Td className="text-right">
                      {b.status === 'scheduled' && <Button size="xs" onClick={() => setUndo({ id: b.id, action: 'cancel' })}><X />{t('admin.bc_cancel')}</Button>}
                      {b.status === 'sent' && <Button size="xs" onClick={() => setUndo({ id: b.id, action: 'withdraw' })}><Undo2 />{t('admin.bc_withdraw')}</Button>}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Card>

      <ConfirmDialog open={confirming} onOpenChange={o => { if (!busy) setConfirming(o) }} tone="primary"
        title={t(later ? 'admin.bc_confirm_schedule_title' : 'admin.bc_confirm_send_title')}
        description={t('admin.bc_confirm_desc', { count: preview?.count ?? 0, audience: audienceLabel(audience) })}
        confirmLabel={t(later ? 'admin.bc_schedule' : 'admin.bc_send')} loading={busy === 'send'} onConfirm={() => run('send')}>
        {sendEmail && <p className="text-[13px] text-neutral-600">{t('admin.bc_confirm_email', { count: preview?.emails ?? 0 })}</p>}
      </ConfirmDialog>

      <ConfirmDialog open={!!undo} onOpenChange={o => { if (!o) setUndo(null) }} tone="danger"
        title={t(undo?.action === 'cancel' ? 'admin.bc_cancel_title' : 'admin.bc_withdraw_title')}
        description={t(undo?.action === 'cancel' ? 'admin.bc_cancel_desc' : 'admin.bc_withdraw_desc')}
        confirmLabel={t(undo?.action === 'cancel' ? 'admin.bc_cancel' : 'admin.bc_withdraw')} loading={!!busy} onConfirm={revert} />
    </FadeIn>
  )
}
