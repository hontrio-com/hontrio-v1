'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { BookmarkPlus, Clock3, Lock, Trash2 } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import type { TFunction } from '@/lib/i18n/translate'
import { Button } from '@/components/app/button'
import { Input, Select, Textarea } from '@/components/app/input'
import { Modal } from '@/components/app/dialog'
import { useTimeAgo } from '@/components/app/time'

// =============================================
// Ce are în plus un tichet pentru echipă: cât a așteptat clientul primul
// răspuns, notele interne (clientul nu le vede) și răspunsurile salvate.
// =============================================

export type TicketNote = { id: string; author_email: string | null; body: string; created_at: string }
type SavedReply = { id: string; title: string; body: string }

/** O durată scurtă, în limba omului: minute, ore și minute sau zile. */
export function duration(t: TFunction, minutes: number): string {
  if (minutes < 60) return t('admin.dur_minutes', { count: Math.max(1, minutes) })
  if (minutes < 48 * 60) {
    const h = Math.floor(minutes / 60)
    const m = minutes % 60
    return m ? t('admin.dur_hours_minutes', { hours: h, minutes: m }) : t('admin.dur_hours', { count: h })
  }
  return t('admin.dur_days', { count: Math.round(minutes / 1440) })
}

/** Cât a durat primul răspuns al echipei sau, fără el, de cât timp așteaptă clientul. */
export function TicketTiming({ createdAt, firstReplyAt, status }: { createdAt: string; firstReplyAt: string | null; status: string }) {
  const { t } = useT()
  const [now] = useState(() => Date.now())
  const minutes = Math.round(((firstReplyAt ? Date.parse(firstReplyAt) : now) - Date.parse(createdAt)) / 60_000)
  if (!firstReplyAt && (status === 'resolved' || status === 'closed')) return null
  const late = !firstReplyAt && minutes >= 24 * 60
  return (
    <span className={late ? 'flex items-center gap-1.5 font-medium text-red-600' : 'flex items-center gap-1.5'}>
      <Clock3 className="size-3.5 text-neutral-400" />
      {firstReplyAt ? t('admin.tickets_first_reply', { time: duration(t, minutes) }) : t('admin.tickets_waiting', { time: duration(t, minutes) })}
    </span>
  )
}

/** Notele interne ale tichetului: doar echipa le vede. */
export function TicketNotes({ ticketId, notes, onAdded }: { ticketId: string; notes: TicketNote[]; onAdded: (note: TicketNote) => void }) {
  const { t } = useT()
  const ago = useTimeAgo()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)

  async function add() {
    if (!text.trim()) return
    setBusy(true)
    try {
      const res = await fetch(`/api/admin/tickets/${ticketId}/notes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: text }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data.error || t('admin.acc_action_failed')); return }
      onAdded(data.note)
      setText('')
    } catch { toast.error(t('admin.acc_action_failed')) } finally { setBusy(false) }
  }

  return (
    <div className="rounded-xl bg-amber-50/60 p-4 ring-1 ring-amber-200/70">
      <p className="flex items-center gap-1.5 text-[13px] font-semibold text-amber-900"><Lock className="size-3.5" />{t('admin.ticket_notes_title')}</p>
      <p className="mt-0.5 text-[12px] text-amber-800/80">{t('admin.ticket_notes_hint')}</p>
      {notes.length > 0 && (
        <ul className="mt-3 space-y-2">
          {notes.map(n => (
            <li key={n.id} className="rounded-lg bg-white/80 px-3 py-2 ring-1 ring-amber-200/60">
              <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-neutral-800">{n.body}</p>
              <p className="mt-1 text-[11.5px] text-neutral-400">{n.author_email ?? '—'} · {ago(n.created_at)}</p>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
        <Textarea value={text} onChange={e => setText(e.target.value)} rows={2} maxLength={5000} placeholder={t('admin.ticket_notes_placeholder')}
          aria-label={t('admin.ticket_notes_title')} className="flex-1 bg-white" />
        <Button size="sm" loading={busy} disabled={!text.trim()} onClick={add}>{t('admin.notes_add')}</Button>
      </div>
    </div>
  )
}

/** Răspunsurile salvate: unul ales intră în răspuns; răspunsul scris se poate salva pentru data viitoare. */
export function SavedReplies({ current, onInsert }: { current: string; onInsert: (text: string) => void }) {
  const { t } = useT()
  const [replies, setReplies] = useState<SavedReply[]>([])
  const [manage, setManage] = useState(false)
  const [saving, setSaving] = useState(false)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    fetch('/api/admin/saved-replies').then(r => (r.ok ? r.json() : null)).then(d => { if (alive && d) setReplies(d.replies ?? []) }).catch(() => {})
    return () => { alive = false }
  }, [])

  async function call(body: Record<string, unknown>) {
    setBusy(true)
    try {
      const res = await fetch('/api/admin/saved-replies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(data.error || t('admin.acc_action_failed')); return null }
      return data
    } finally { setBusy(false) }
  }

  async function save() {
    const data = await call({ action: 'add', title, body: current })
    if (!data) return
    setReplies(list => [...list, data.reply].sort((a, b) => a.title.localeCompare(b.title)))
    setSaving(false); setTitle('')
    toast.success(t('admin.saved_reply_saved'))
  }

  async function remove(id: string) {
    if (await call({ action: 'delete', id })) setReplies(list => list.filter(r => r.id !== id))
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select value="" onChange={e => { const r = replies.find(x => x.id === e.target.value); if (r) onInsert(r.body) }} wrapperClassName="w-56"
        aria-label={t('admin.saved_replies')} disabled={!replies.length}>
        <option value="">{replies.length ? t('admin.saved_replies_pick') : t('admin.saved_replies_none')}</option>
        {replies.map(r => <option key={r.id} value={r.id}>{r.title}</option>)}
      </Select>
      <Button size="sm" variant="ghost" disabled={!current.trim()} onClick={() => setSaving(true)}><BookmarkPlus />{t('admin.saved_reply_save')}</Button>
      {replies.length > 0 && <Button size="sm" variant="ghost" onClick={() => setManage(true)}>{t('admin.saved_replies_manage')}</Button>}

      <Modal open={saving} onOpenChange={o => { if (!busy) setSaving(o) }} title={t('admin.saved_reply_save')} description={t('admin.saved_reply_save_desc')}
        footer={<><Button onClick={() => setSaving(false)}>{t('common.cancel')}</Button><Button variant="primary" loading={busy} disabled={!title.trim()} onClick={save}>{t('admin.saved_reply_save')}</Button></>}>
        <Input value={title} onChange={e => setTitle(e.target.value)} maxLength={120} placeholder={t('admin.saved_reply_title_placeholder')} aria-label={t('admin.field_title')} autoFocus />
      </Modal>

      <Modal open={manage} onOpenChange={setManage} title={t('admin.saved_replies')} description={t('admin.saved_replies_manage_desc')}>
        <ul className="divide-y divide-neutral-100">
          {replies.map(r => (
            <li key={r.id} className="flex items-start justify-between gap-3 py-2.5">
              <span className="min-w-0">
                <span className="block text-[13px] font-medium text-neutral-900">{r.title}</span>
                <span className="line-clamp-2 block text-[12px] text-neutral-500">{r.body}</span>
              </span>
              <Button size="icon" variant="ghost" aria-label={t('admin.notes_delete')} disabled={busy} onClick={() => remove(r.id)}><Trash2 /></Button>
            </li>
          ))}
        </ul>
      </Modal>
    </div>
  )
}
