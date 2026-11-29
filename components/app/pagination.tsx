'use client'

import { useId, useState, type FormEvent } from 'react'
import { motion } from 'framer-motion'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { cn } from '@/lib/utils'
import { useFormats } from '@/components/app/formats'
import { pageItems } from '@/lib/pagination'

// =============================================
// Paginația listelor: numerele paginilor (prima, ultima, cea de acum și
// vecinele ei, cu „…” între ele, lib/pagination.ts), săgețile și, la listele
// lungi, „Mergi la pagina”. Rândul are mereu același număr de locuri, ca
// butoanele să nu sară când se schimbă pagina. Când mouse-ul, focusul sau
// degetul ajunge pe o pagină, aceasta se poate cere dinainte (onPrefetch),
// ca la clic să fie deja aici.
// =============================================

/** Sub cât de multe pagini nu mai are rost câmpul „Mergi la pagina”: toate numerele încap pe rând. */
const JUMP_FROM = 8

export function Pagination({ page, total, perPage, onChange, onPrefetch, className }: {
  page: number
  /** Câte rânduri are lista, cu filtrele alese. */
  total: number
  perPage: number
  onChange: (page: number) => void
  /** Omul se îndreaptă spre pagina aceasta (mouse, focus, atingere): se poate cere dinainte. */
  onPrefetch?: (page: number) => void
  className?: string
}) {
  const { t } = useT()
  const f = useFormats('RON')
  const id = useId()
  const [jump, setJump] = useState('')
  if (total <= perPage) return null

  const pages = Math.ceil(total / perPage)
  const current = Math.min(Math.max(1, page), pages)
  const from = (current - 1) * perPage + 1
  const to = Math.min(current * perPage, total)
  const go = (p: number) => {
    const next = Math.min(Math.max(1, p), pages)
    if (next !== current) onChange(next)
  }
  const intent = (p: number) => () => {
    if (p >= 1 && p <= pages && p !== current) onPrefetch?.(p)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const n = Number.parseInt(jump, 10)
    if (Number.isFinite(n)) go(n)
    setJump('')
  }
  const showJump = pages >= JUMP_FROM

  const arrow = (dir: 'prev' | 'next') => {
    const target = dir === 'prev' ? current - 1 : current + 1
    return (
      <button type="button" onClick={() => go(target)} onMouseEnter={intent(target)} onFocus={intent(target)} onPointerDown={intent(target)}
        disabled={target < 1 || target > pages} aria-label={t(dir === 'prev' ? 'common.page_prev' : 'common.page_next')}
        className="grid size-8 shrink-0 place-items-center rounded-full border border-line bg-white text-neutral-700 shadow-[0_1px_2px_rgba(0,0,0,0.04)] outline-none transition hover:border-neutral-300 hover:text-neutral-950 focus-visible:ring-[3px] focus-visible:ring-black/10 disabled:pointer-events-none disabled:opacity-40 sm:size-9">
        {dir === 'prev' ? <ChevronLeft className="size-4" /> : <ChevronRight className="size-4" />}
      </button>
    )
  }

  return (
    <nav aria-label={t('common.pagination')}
      className={cn('flex flex-col items-center gap-3 sm:grid sm:grid-cols-[1fr_auto_1fr] sm:gap-4', className)}>
      <div className="flex items-center gap-0.5 sm:col-start-2 sm:row-start-1 sm:gap-1">
        {arrow('prev')}
        {pageItems(current, pages).map(it => typeof it === 'number' ? (
          <button key={it} type="button" onClick={() => go(it)} onMouseEnter={intent(it)} onFocus={intent(it)} onPointerDown={intent(it)}
            aria-current={it === current ? 'page' : undefined} aria-label={t('common.page_n', { page: f.int.format(it) })}
            className={cn('relative h-8 min-w-8 shrink-0 rounded-full px-2 text-[13px] font-medium tabular-nums outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-black/10 sm:h-9 sm:min-w-9 sm:px-2.5',
              it === current ? 'text-white' : 'text-neutral-600 hover:bg-white hover:text-neutral-950 hover:shadow-[0_1px_2px_rgba(0,0,0,0.06)]')}>
            {it === current && (
              <motion.span layoutId={`page-${id}`} className="absolute inset-0 rounded-full bg-neutral-950 shadow-sm"
                transition={{ type: 'spring', stiffness: 520, damping: 40 }} />
            )}
            <span className="relative">{f.int.format(it)}</span>
          </button>
        ) : (
          <span key={it} aria-hidden className="w-6 shrink-0 select-none text-center text-[13px] text-neutral-400 sm:w-7">…</span>
        ))}
        {arrow('next')}
      </div>

      {/* Pe telefon, sub numere: câte rânduri arată pagina și „Mergi la pagina”; pe ecrane mari, de o parte și de alta */}
      <div className={cn('flex w-full items-center gap-3 sm:contents', showJump ? 'justify-between' : 'justify-center')}>
        <p className="text-[13px] tabular-nums text-neutral-500 sm:col-start-1 sm:row-start-1">
          {t('common.page_range', { from: f.int.format(from), to: f.int.format(to), total: f.int.format(total) })}
        </p>
        {showJump && (
          <form onSubmit={submit} className="flex items-center gap-2 text-[13px] text-neutral-500 sm:col-start-3 sm:row-start-1 sm:justify-self-end">
            <label htmlFor={`${id}-go`} className="whitespace-nowrap">{t('common.page_go')}</label>
            <input id={`${id}-go`} value={jump} onChange={e => setJump(e.target.value.replace(/\D/g, '').slice(0, 6))}
              inputMode="numeric" enterKeyHint="go" autoComplete="off" placeholder={f.int.format(current)} aria-describedby={`${id}-of`}
              className="h-8 w-16 rounded-full border border-line bg-white px-3 text-center text-[13px] tabular-nums text-neutral-900 shadow-[0_1px_2px_rgba(0,0,0,0.04)] outline-none transition placeholder:text-neutral-400 focus:border-neutral-400 focus:ring-[3px] focus:ring-black/5 sm:h-9" />
            <span id={`${id}-of`} className="whitespace-nowrap tabular-nums">{t('common.page_of_total', { total: f.int.format(pages) })}</span>
          </form>
        )}
      </div>
    </nav>
  )
}
