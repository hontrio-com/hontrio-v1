'use client'

import { useId, useState, type ReactNode } from 'react'
import { ArrowDownRight, ArrowUpRight } from 'lucide-react'
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useT } from '@/lib/i18n/context'
import { cn } from '@/lib/utils'
import { NumberTicker } from '@/components/app/motion'
import { Card } from '@/components/app/surface'
import { CHART, focusMarks } from '@/components/app/charts'
import { addDays, bucketsOf, CHART_DAYS, type Bucket, type Period } from '@/lib/period'

// =============================================
// Cifrele-cheie ale unei pagini într-o singură bandă, ca la Vercel Analytics:
// fiecare cifră e un tab, cu schimbarea față de perioada dinainte; tabul ales
// se vede mare în graficul de dedesubt, cu perioada dinainte punctată. Pe
// Campanii, Rapoarte și în fișa unei campanii (Prezentarea generală are
// cardurile ei, components/dashboard/stat-cards.tsx).
// =============================================

/** O bară a graficului: valoarea (null = nu se poate socoti, ex. ROAS fără cheltuială) și, la comparat, cea de dinainte. */
export type MetricPoint = { label: string; value: number | null; prev?: number | null }

export type MetricTab = {
  key: string
  label: string
  /** Cifra perioadei; null = nu se poate socoti. */
  value: number | null
  format: (n: number) => string
  /** Schimbarea față de perioada dinainte (0,12 = +12%); null = fără bază. */
  delta: number | null
  /** Graficul, pe zile sau săptămâni. */
  points: MetricPoint[]
  /** Pe axă, mai scurt; altfel `format`. */
  axisFormat?: (n: number) => string
  /** Deasupra graficului, când tabul e ales: ce înseamnă cifra. */
  note?: ReactNode
}

/**
 * Zilele graficului (perioada, dar cel puțin 14 zile), strânse pe bare: pe zile până la trei luni, apoi pe
 * săptămâni. Când perioada umple graficul, fiecare bară primește și aceleași zile din perioada dinainte.
 */
export function chartPoints<T>(p: Period, byDay: Map<string, T>, agg: (rows: T[]) => number | null, label: (b: Bucket) => string): MetricPoint[] {
  const comparable = p.window_from === p.from
  const rows = (days: string[]) => days.map(d => byDay.get(d)).filter((x): x is T => x !== undefined)
  return bucketsOf(p.window_from, p.to, CHART_DAYS).map(b => ({
    label: label(b),
    value: agg(rows(b.days)),
    ...(comparable ? { prev: agg(rows(b.days.map(d => addDays(d, -p.days)))) } : {}),
  }))
}

/** Schimbarea, ca pastilă: neagră în sus, gri în jos. */
export function ChangePill({ value, className }: { value: number | null; className?: string }) {
  const { intlLocale } = useT()
  if (value === null || !Number.isFinite(value)) return null
  const up = value >= 0
  const Icon = up ? ArrowUpRight : ArrowDownRight
  // Sub 10%, cu o zecimală (5,3 %), ca restul procentelor din platformă
  const pct = new Intl.NumberFormat(intlLocale, { style: 'percent', maximumFractionDigits: Math.abs(value) < 0.1 ? 1 : 0 })
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-0.5 rounded-full px-2 py-0.5 text-[12px] font-semibold tabular-nums',
      up ? 'bg-black text-white' : 'bg-neutral-100 text-neutral-600', className)}>
      <Icon className="size-3" strokeWidth={2.5} />{pct.format(Math.abs(value))}
    </span>
  )
}

export function MetricTabs({ tabs, caption, focus, empty, height = 240, className }: {
  tabs: MetricTab[]
  /** Deasupra graficului, în stânga: ce zile arată și când s-au citit. */
  caption?: ReactNode
  /** Eticheta cu care începe perioada aleasă, când graficul arată și zile dinaintea ei. */
  focus?: string
  /** În locul graficului, când nu e nimic de arătat. */
  empty?: ReactNode
  height?: number
  className?: string
}) {
  const { t } = useT()
  const id = useId().replace(/:/g, '')
  const [chosen, setChosen] = useState(tabs[0]?.key ?? '')
  const active = tabs.find(x => x.key === chosen) ?? tabs[0]
  const compared = !!active && active.points.some(p => p.prev !== undefined)
  // ROAS-ul sau costul pe conversie lipsesc în zilele fără bază: linia trece peste ele
  const data = active?.points.map(p => ({ label: p.label, cur: p.value, prev: p.prev ?? null })) ?? []
  if (!active) return null
  const axis = active.axisFormat ?? active.format

  return (
    <Card className={cn('overflow-hidden', className)}>
      <div role="tablist" className={cn('grid border-b border-neutral-100', tabs.length >= 4 ? 'grid-cols-2 xl:grid-cols-4' : tabs.length === 3 ? 'grid-cols-3' : 'grid-cols-2')}>
        {tabs.map((x, i) => {
          const on = x.key === active.key
          return (
            <button key={x.key} type="button" role="tab" aria-selected={on} aria-controls={`${id}-panel`} onClick={() => setChosen(x.key)}
              className={cn('relative min-w-0 px-4 pb-4 pt-4 text-left outline-none transition-colors focus-visible:bg-neutral-50 sm:px-5',
                i % 2 === 1 && 'border-l border-neutral-100',
                tabs.length >= 4 && i >= 2 && 'border-t border-neutral-100 xl:border-t-0',
                tabs.length >= 4 && i === 2 && 'xl:border-l',
                on ? 'bg-white' : 'bg-neutral-50/60 hover:bg-neutral-50')}>
              {/* Tabul ales: o bară neagră sus */}
              <span className={cn('absolute inset-x-0 top-0 h-0.5 transition-colors', on ? 'bg-black' : 'bg-transparent')} />
              <p className={cn('truncate text-[13px] font-medium', on ? 'text-neutral-950' : 'text-neutral-500')}>{x.label}</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                <p className={cn('text-[22px] font-semibold leading-none tracking-[-0.03em] tabular-nums sm:text-[24px]', on ? 'text-neutral-950' : 'text-neutral-700')}>
                  {x.value === null ? '—' : <NumberTicker value={x.value} format={x.format} />}
                </p>
                <ChangePill value={x.delta} />
              </div>
            </button>
          )
        })}
      </div>

      <div id={`${id}-panel`} role="tabpanel">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-5 pt-4 text-[12px] text-neutral-500">
          <div className="min-w-0">
            {caption && <p>{caption}</p>}
            {active.note && <p className="mt-0.5 text-neutral-400">{active.note}</p>}
          </div>
          {compared && !empty && (
            <span className="inline-flex shrink-0 items-center gap-3">
              <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 rounded bg-neutral-950" />{t('common.chart_now')}</span>
              <span className="inline-flex items-center gap-1.5"><span className="w-4 border-t-2 border-dashed border-neutral-400" />{t('common.chart_before')}</span>
            </span>
          )}
        </div>
        {empty ?? (
          <div className="px-2 pb-3 pt-2" style={{ height }}>
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <AreaChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                <defs>
                  <linearGradient id={`tabs-${id}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={CHART.brand} stopOpacity={0.14} />
                    <stop offset="100%" stopColor={CHART.brand} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#a3a3a3' }} minTickGap={32} />
                <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#a3a3a3' }} width={56} tickFormatter={v => axis(Number(v))} />
                {focusMarks(focus, data[data.length - 1]?.label)}
                <Tooltip cursor={{ stroke: '#e5e5e5' }} content={({ active: on, payload, label }) => {
                  if (!on || !payload?.length) return null
                  const row = payload[0].payload as { cur: number | null; prev: number | null }
                  return (
                    <div className="rounded-lg border border-neutral-200 bg-white px-3 py-2 text-[12px] shadow-raised">
                      <p className="text-neutral-500">{label}</p>
                      <p className="mt-0.5 font-semibold tabular-nums text-neutral-900">{row.cur === null ? '—' : active.format(row.cur)}</p>
                      {compared && row.prev !== null && <p className="text-neutral-400">{t('common.chart_before_value', { value: active.format(row.prev) })}</p>}
                    </div>
                  )
                }} />
                {compared && (
                  <Area type="monotone" dataKey="prev" stroke={CHART.neutral} strokeWidth={1.5} strokeDasharray="4 4" fill="none" dot={false}
                    connectNulls isAnimationActive={false} />
                )}
                <Area key={active.key} type="monotone" dataKey="cur" stroke={CHART.brand} strokeWidth={2} fill={`url(#tabs-${id})`} dot={false} connectNulls
                  activeDot={{ r: 4, strokeWidth: 2, stroke: '#fff', fill: CHART.brand }} animationDuration={700} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </Card>
  )
}
