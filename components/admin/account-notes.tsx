'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Plus, StickyNote, Trash2, X } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { Card, CardHeader } from '@/components/app/surface'
import { Button } from '@/components/app/button'
import { Input, Textarea } from '@/components/app/input'
import { useTimeAgo } from '@/components/app/time'
import { cleanTag, MAX_TAGS } from '@/lib/admin/tags'
import type { AccountDetail } from '@/lib/admin/accounts'

// =============================================
// Notele interne și etichetele unui cont, în pagina lui: doar echipa le vede
// (ce s-a vorbit cu clientul, ce s-a promis, de ce are bugetul acela...).
// Etichetele apar și în lista conturilor, unde se poate filtra după ele.
// =============================================

async function crm(userId: string, body: Record<string, unknown>): Promise<boolean> {
  try {
    const res = await fetch(`/api/admin/accounts/${userId}/crm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return res.ok
  } catch {
    return false
  }
}

export function AccountNotes({ data, onChanged }: { data: AccountDetail; onChanged: () => void }) {
  const { t } = useT()
  const ago = useTimeAgo()
  const [note, setNote] = useState('')
  const [tag, setTag] = useState('')
  const [busy, setBusy] = useState('')
  const tags = data.user.admin_tags

  async function saveTags(next: string[]) {
    setBusy('tags')
    const ok = await crm(data.user.id, { action: 'set_tags', tags: next })
    setBusy('')
    if (!ok) { toast.error(t('admin.acc_action_failed')); return }
    setTag('')
    onChanged()
  }

  async function addNote() {
    if (!note.trim()) return
    setBusy('note')
    const ok = await crm(data.user.id, { action: 'add_note', body: note })
    setBusy('')
    if (!ok) { toast.error(t('admin.acc_action_failed')); return }
    setNote('')
    onChanged()
  }

  async function removeNote(id: string) {
    setBusy(`del-${id}`)
    const ok = await crm(data.user.id, { action: 'delete_note', note_id: id })
    setBusy('')
    if (!ok) { toast.error(t('admin.acc_action_failed')); return }
    onChanged()
  }

  const newTag = cleanTag(tag)
  return (
    <Card>
      <CardHeader icon={<StickyNote />} title={t('admin.notes_title')} description={t('admin.notes_hint')} />
      <div className="space-y-5 px-5 pb-5 pt-3">
        {/* Etichetele */}
        <div>
          <p className="mb-2 text-[13px] font-medium text-neutral-700">{t('admin.tags_title')}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            {tags.map(x => (
              <span key={x} className="inline-flex items-center gap-1 rounded-full bg-neutral-900 py-0.5 pl-2.5 pr-1 text-[12px] font-medium text-white">
                {x}
                <button type="button" disabled={!!busy} onClick={() => saveTags(tags.filter(y => y !== x))} aria-label={t('admin.tags_remove', { tag: x })}
                  className="grid size-4 place-items-center rounded-full text-white/70 hover:bg-white/20 hover:text-white"><X className="size-3" /></button>
              </span>
            ))}
            {tags.length < MAX_TAGS && (
              <form className="flex items-center gap-1.5" onSubmit={e => { e.preventDefault(); if (newTag && !tags.includes(newTag)) saveTags([...tags, newTag]) }}>
                <Input value={tag} onChange={e => setTag(e.target.value)} placeholder={t('admin.tags_placeholder')} maxLength={24} className="h-8 text-[12.5px]" wrapperClassName="w-40" aria-label={t('admin.tags_placeholder')} />
                <Button type="submit" size="xs" disabled={!newTag || tags.includes(newTag) || !!busy}><Plus />{t('admin.tags_add')}</Button>
              </form>
            )}
          </div>
        </div>

        {/* Notele */}
        <div>
          <Textarea value={note} onChange={e => setNote(e.target.value)} rows={3} maxLength={5000} placeholder={t('admin.notes_placeholder')} aria-label={t('admin.notes_title')} />
          <div className="mt-2 flex justify-end">
            <Button size="sm" variant="primary" loading={busy === 'note'} disabled={!note.trim() || !!busy} onClick={addNote}>{t('admin.notes_add')}</Button>
          </div>
        </div>
        {data.notes.length === 0 ? (
          <p className="text-[13px] text-neutral-500">{t('admin.notes_none')}</p>
        ) : (
          <ul className="divide-y divide-neutral-100">
            {data.notes.map(n => (
              <li key={n.id} className="flex items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-neutral-800">{n.body}</p>
                  <p className="mt-1 text-[12px] text-neutral-400">{n.author_email ?? '—'} · {ago(n.created_at)}</p>
                </div>
                <Button size="icon" variant="ghost" aria-label={t('admin.notes_delete')} disabled={!!busy} onClick={() => removeNote(n.id)}><Trash2 /></Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  )
}
