'use client'

import type { ReactNode } from 'react'
import { ArrowDownRight, ArrowUpRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n/context'
import { Card } from '@/components/app/surface'

// =============================================
// Cifre simple: schimbarea față de perioada de dinainte (Delta), un card cu o
// cifră (StatCard) și un rând etichetă — valoare (DataRow). Cifrele-cheie cu
// grafic sunt în components/app/metric-tabs.tsx.
// =============================================

/** Schimbarea în procente; `good` = în ce direcție e de bine (la cheltuială, în jos). */
export function Delta({ value, good = 'up', className }: { value: number | null; good?: 'up' | 'down'; className?: string }) {
  const { intlLocale } = useT()
  if (value === null || !Number.isFinite(value)) return null
  const up = value >= 0
  const positive = Math.abs(value) < 0.005 ? null : (up ? good === 'up' : good === 'down')
  const Icon = up ? ArrowUpRight : ArrowDownRight
  // Procentul în felul limbii omului (5,3 % în română, 5.3% în engleză); sub 10%, cu o zecimală
  const pct = new Intl.NumberFormat(intlLocale, { style: 'percent', maximumFractionDigits: Math.abs(value) < 0.1 ? 1 : 0 })
  return (
    <span className={cn('inline-flex items-center gap-0.5 rounded-md px-1 py-px text-[12px] font-semibold tabular-nums',
      positive === null ? 'text-neutral-500' : positive ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-600', className)}>
      <Icon className="size-3" strokeWidth={2.5} />
      {pct.format(Math.abs(value))}
    </span>
  )
}

/** O cifră simplă, fără evoluție: eticheta, valoarea și, opțional, o notă sub ea. */
export function StatCard({ label, value, footnote, icon, delta, good, className }: {
  label: ReactNode
  value: ReactNode
  footnote?: ReactNode
  icon?: ReactNode
  delta?: number | null
  good?: 'up' | 'down'
  className?: string
}) {
  return (
    <Card className={cn('p-4', className)}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-[13px] font-medium text-neutral-500">{label}</p>
        {icon && <span className="shrink-0 text-neutral-400 [&_svg]:size-4">{icon}</span>}
      </div>
      <div className="mt-1.5 flex items-baseline gap-2">
        <p className="text-[24px] font-semibold leading-none tracking-[-0.02em] text-neutral-950 tabular-nums">{value}</p>
        {delta !== undefined && <Delta value={delta ?? null} good={good} />}
      </div>
      {footnote && <p className="mt-1.5 text-[12px] leading-snug text-neutral-400">{footnote}</p>}
    </Card>
  )
}

/** Un rând etichetă — valoare, într-o listă scurtă de cifre. */
export function DataRow({ label, value, strong }: { label: ReactNode; value: ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2">
      <dt className="text-[13px] text-neutral-500">{label}</dt>
      <dd className={cn('text-[13px] tabular-nums', strong ? 'font-semibold text-neutral-950' : 'text-neutral-700')}>{value}</dd>
    </div>
  )
}
