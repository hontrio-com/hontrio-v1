'use client'

import { useMemo, useState } from 'react'
import { Popover } from 'radix-ui'
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { cn } from '@/lib/utils'
import { Button } from '@/components/app/button'
import { popIn } from '@/components/app/float'
import { MAX_DAYS, PRESETS, addDays, daysBetween, presetRange, type Bucket, type PeriodChoice } from '@/lib/period'

// =============================================
// Perioada cifrelor (Prezentarea generală, Campanii, fișa unei campanii,
// Rapoarte): o pastilă cu perioada aleasă, care deschide perioadele gata
// făcute (azi, ieri, ultimele 7 zile…) și, alături, un calendar pentru
// zilele tale. O perioadă gata făcută se aplică dintr-un clic; în calendar
// alegi prima și ultima zi, apoi „Aplică".
// =============================================

type Draft = { from: string | null; to: string | null }

const at = (day: string) => new Date(`${day}T12:00:00Z`)
const monthStart = (ym: string) => `${ym}-01`
const prevMonth = (ym: string) => addDays(monthStart(ym), -1).slice(0, 7)
const nextMonth = (ym: string) => addDays(`${ym}-28`, 4).slice(0, 7)

/** Cum se scriu perioada, zilele, săptămânile și lunile, în limba omului (anul apare doar când nu e cel de acum). */
export function usePeriodText() {
  const { t, intlLocale } = useT()
  return useMemo(() => {
    const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(intlLocale, { ...o, timeZone: 'UTC' })
    const dayShort = fmt({ day: 'numeric', month: 'short' })
    const dayYear = fmt({ day: 'numeric', month: 'short', year: 'numeric' })
    const monthShort = fmt({ month: 'short' })
    const monthYear = fmt({ month: 'short', year: 'numeric' })
    const sameYear = (d: string, today: string) => d.slice(0, 4) === today.slice(0, 4)
    const day = (d: string, today: string) => (sameYear(d, today) ? dayShort : dayYear).format(at(d))
    const range = (a: string, b: string, today: string) =>
      a === b ? day(a, today) : (sameYear(a, today) && sameYear(b, today) ? dayShort : dayYear).formatRange(at(a), at(b))
    const month = (d: string, today: string) => (sameYear(d, today) ? monthShort : monthYear).format(at(d))
    return {
      day,
      range,
      /** Perioada aleasă: numele ei sau, din calendar, zilele. */
      label: (c: PeriodChoice, today: string) => (c.key === 'custom' ? range(c.from, c.to, today) : t(`overview.period_${c.key}`)),
      /** O bară: ziua, săptămâna (de la–până la) sau luna. */
      bucket: (b: Bucket, today: string) => (b.unit === 'day' ? day(b.from, today) : b.unit === 'week' ? range(b.from, b.to, today) : month(b.from, today)),
      /** Sub bare: ziua sau luna în care încep. */
      start: (b: Bucket, today: string) => (b.unit === 'month' ? month(b.from, today) : day(b.from, today)),
    }
  }, [t, intlLocale])
}

export function PeriodPicker({ value, onChange, today, busy, size = 'md' }: {
  value: PeriodChoice
  onChange: (choice: PeriodChoice) => void
  /** Ziua de azi a magazinului (AAAA-LL-ZZ). */
  today: string
  /** Cifrele perioadei noi încă se încarcă. */
  busy?: boolean
  /** `sm` = mai mică, pentru panouri (fișa unei campanii). */
  size?: 'sm' | 'md'
}) {
  const { t } = useT()
  const text = usePeriodText()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Draft>({ from: null, to: null })
  const [hover, setHover] = useState<string | null>(null)
  // Luna din dreapta a calendarului (pe telefon, singura)
  const [month, setMonth] = useState(today.slice(0, 7))

  const current = value.key === 'custom' ? { from: value.from, to: value.to } : presetRange(value.key, today)
  const complete = !!draft.from && !!draft.to
  const tooLong = !!draft.from && !!draft.to && daysBetween(draft.from, draft.to) >= MAX_DAYS

  function openChange(next: boolean) {
    setOpen(next)
    if (!next) return
    // Calendarul se deschide pe perioada de acum
    setDraft(current)
    setHover(null)
    setMonth(current.to.slice(0, 7))
  }

  function pick(day: string) {
    if (!draft.from || draft.to) setDraft({ from: day, to: null })
    else setDraft(day < draft.from ? { from: day, to: draft.from } : { from: draft.from, to: day })
  }

  function choose(choice: PeriodChoice) {
    onChange(choice)
    setOpen(false)
  }

  return (
    <Popover.Root open={open} onOpenChange={openChange}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={`${t('overview.period_label')}: ${text.label(value, today)}`}
          className={cn('group flex items-center gap-2 rounded-full border border-line bg-white font-medium text-neutral-900 shadow-[0_1px_2px_rgba(0,0,0,0.04)] outline-none hover:border-neutral-300 focus-visible:ring-[3px] focus-visible:ring-black/15 data-[state=open]:border-neutral-400',
            size === 'sm' ? 'h-8 pl-2.5 pr-2 text-[13px]' : 'h-9 pl-3 pr-2.5 text-sm')}>
          <CalendarDays className={cn('size-4 text-neutral-500', busy && 'animate-pulse')} />
          <span className="max-w-[60vw] truncate">{text.label(value, today)}</span>
          <ChevronDown className="size-3.5 text-neutral-400 group-data-[state=open]:rotate-180" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={8} collisionPadding={12}
          className={cn('app z-50 max-h-(--radix-popover-content-available-height) w-[calc(100vw-1.5rem)] overflow-y-auto overscroll-contain rounded-2xl border border-line bg-white shadow-[0_24px_60px_-20px_rgba(0,0,0,0.3)] outline-none sm:w-auto', popIn)}>
          <div className="flex flex-col sm:flex-row">
            {/* Perioadele gata făcute */}
            <div className="grid grid-cols-2 gap-1 border-b border-neutral-100 p-2 sm:flex sm:w-48 sm:flex-col sm:gap-0.5 sm:border-b-0 sm:border-r">
              {PRESETS.map(key => {
                const active = value.key === key
                return (
                  <button key={key} type="button" onClick={() => choose({ key })}
                    className={cn('flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px] outline-none focus-visible:bg-neutral-100',
                      active ? 'bg-neutral-100 font-semibold text-neutral-950' : 'text-neutral-600 hover:bg-neutral-50 hover:text-neutral-950')}>
                    <span className="truncate">{t(`overview.period_${key}`)}</span>
                    {active && <Check className="size-3.5 shrink-0" />}
                  </button>
                )
              })}
            </div>

            {/* Calendarul: două luni pe ecran mare, una pe telefon */}
            <div className="flex min-w-0 flex-col">
              <div className="relative flex gap-6 px-4 pb-3 pt-3">
                <button type="button" onClick={() => setMonth(prevMonth(month))} aria-label={t('overview.period_prev_month')}
                  className="absolute left-3 top-3 z-10 grid size-8 place-items-center rounded-full text-neutral-500 outline-none hover:bg-neutral-100 hover:text-black focus-visible:ring-[3px] focus-visible:ring-black/15">
                  <ChevronLeft className="size-4" />
                </button>
                <button type="button" onClick={() => setMonth(nextMonth(month))} disabled={month >= today.slice(0, 7)} aria-label={t('overview.period_next_month')}
                  className="absolute right-3 top-3 z-10 grid size-8 place-items-center rounded-full text-neutral-500 outline-none hover:bg-neutral-100 hover:text-black focus-visible:ring-[3px] focus-visible:ring-black/15 disabled:pointer-events-none disabled:opacity-30">
                  <ChevronRight className="size-4" />
                </button>
                <MonthGrid className="hidden sm:block" ym={prevMonth(month)} today={today} draft={draft} hover={hover} onPick={pick} onHover={setHover} />
                <MonthGrid className="flex-1 sm:flex-none" ym={month} today={today} draft={draft} hover={hover} onPick={pick} onHover={setHover} />
              </div>

              <div className="mt-auto flex flex-col gap-3 border-t border-neutral-100 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="min-w-0 text-[13px] text-neutral-500">
                  {complete && draft.from && draft.to
                    ? <span className="font-medium text-neutral-900">{text.range(draft.from, draft.to, today)}</span>
                    : t(draft.from ? 'overview.period_pick_end' : 'overview.period_pick_start')}
                  {tooLong && <span className="block text-[12px] text-red-600">{t('overview.period_too_long')}</span>}
                </p>
                <div className="flex shrink-0 justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
                  <Button size="sm" variant="primary" disabled={!complete || tooLong}
                    onClick={() => { if (draft.from && draft.to) choose({ key: 'custom', from: draft.from, to: draft.to }) }}>
                    {t('overview.period_apply')}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** O lună: zilele de luni până duminică; cele de după azi nu se pot alege, perioada e o bandă gri cu capete negre. */
function MonthGrid({ ym, today, draft, hover, onPick, onHover, className }: {
  ym: string
  today: string
  draft: Draft
  hover: string | null
  onPick: (day: string) => void
  onHover: (day: string | null) => void
  className?: string
}) {
  const { intlLocale } = useT()
  const first = monthStart(ym)
  const lead = (at(first).getUTCDay() + 6) % 7
  const count = daysBetween(first, monthStart(nextMonth(ym)))
  // Cât alegi a doua zi, banda urmează cursorul
  const end = draft.to ?? (draft.from && hover ? hover : null)
  const lo = draft.from && end ? (end < draft.from ? end : draft.from) : draft.from
  const hi = draft.from && end ? (end < draft.from ? draft.from : end) : draft.from
  const title = new Intl.DateTimeFormat(intlLocale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(at(first))
  const weekday = new Intl.DateTimeFormat(intlLocale, { weekday: 'narrow', timeZone: 'UTC' })
  // 1 ianuarie 2024 a fost luni
  const weekdays = Array.from({ length: 7 }, (_, i) => weekday.format(at(addDays('2024-01-01', i))))

  return (
    <div className={cn('min-w-0 sm:w-[252px]', className)} onMouseLeave={() => onHover(null)}>
      <div className="mb-2 flex h-8 items-center justify-center text-[13px] font-semibold capitalize text-neutral-900">{title}</div>
      <div className="grid grid-cols-7 text-center text-[11px] font-medium uppercase text-neutral-400">
        {weekdays.map((w, i) => <span key={i} className="py-1">{w}</span>)}
      </div>
      <div className="mt-1 grid grid-cols-7 gap-y-1">
        {Array.from({ length: lead }, (_, i) => <span key={`gol-${i}`} />)}
        {Array.from({ length: count }, (_, i) => {
          const d = addDays(first, i)
          const col = (lead + i) % 7
          const future = d > today
          const edge = d === lo || d === hi
          const band = !!lo && !!hi && lo !== hi && d >= lo && d <= hi
          return (
            <div key={d} className={cn('flex h-9 items-center justify-center',
              band && 'bg-neutral-100',
              band && (d === lo || col === 0 || i === 0) && 'rounded-l-full',
              band && (d === hi || col === 6 || i === count - 1) && 'rounded-r-full')}>
              <button type="button" disabled={future} onClick={() => onPick(d)} onMouseEnter={() => onHover(d)}
                aria-pressed={edge} aria-current={d === today ? 'date' : undefined}
                className={cn('relative grid size-9 place-items-center rounded-full text-[13px] tabular-nums outline-none focus-visible:ring-[3px] focus-visible:ring-black/15',
                  edge ? 'bg-neutral-950 font-semibold text-white'
                    : future ? 'cursor-default text-neutral-300'
                      : 'text-neutral-800 hover:bg-neutral-200/70',
                  d === today && !edge && 'font-semibold text-neutral-950')}>
                {i + 1}
                {d === today && <span className={cn('absolute bottom-1 size-1 rounded-full', edge ? 'bg-white' : 'bg-neutral-950')} />}
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
