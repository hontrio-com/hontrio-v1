'use client'

import { ArrowUpRight, ChevronDown, ImageIcon, Search, X } from 'lucide-react'
import { motion } from 'framer-motion'
import { useT } from '@/lib/i18n/context'
import { cn } from '@/lib/utils'
import type { Formats } from '@/components/app/formats'

// =============================================
// Piesele paginii Produse: cardul unui produs (poza în prim-plan, prețul,
// reducerea, stocul, starea la Google și vânzările din perioadă) și
// comenzile de deasupra grilei (căutarea, ordinea, perioada).
// =============================================

type T = ReturnType<typeof useT>['t']

export type CatalogOffer = {
  offer_id: string; external_product_id: string; item_group_id: string | null
  title: string; product_name: string | null; variant_title: string | null; category: string | null
  url: string | null; image_url: string | null
  price: number; compare_at_price: number | null; currency: string
  available: boolean; stock: number | null; sku: string | null; gtin: string | null; brand: string | null
  google_status: string | null; sales: { units: number; revenue: number; orders: number }
}

/** Reducerea, în procente, când prețul vechi e mai mare. */
export const discountOf = (o: CatalogOffer) =>
  o.compare_at_price !== null && o.compare_at_price > o.price ? Math.round((1 - o.price / o.compare_at_price) * 100) : null

/** Starea la Google: punctul colorat și cheia textului. Stările necunoscute arată „Altă stare”. */
const GOOGLE_DOT: Record<string, string> = {
  active: 'bg-emerald-500', pending: 'bg-amber-400', expirat: 'bg-amber-400',
  disapproved: 'bg-red-500', error: 'bg-red-500', exclus: 'bg-neutral-400',
}

export function GoogleChip({ status, t, overImage }: { status: string | null; t: T; overImage?: boolean }) {
  const known = status !== null && status in GOOGLE_DOT
  return (
    <span title={status ? undefined : t('catalog.google_none_hint')}
      className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium',
        overImage ? 'bg-white/90 text-neutral-700 shadow-sm ring-1 ring-black/5 backdrop-blur' : 'bg-neutral-100 text-neutral-700')}>
      <span className={cn('size-1.5 rounded-full', status ? GOOGLE_DOT[status] ?? 'bg-neutral-400' : 'bg-neutral-300')} />
      {status ? t(`catalog.google_${known ? status : 'other'}`) : t('catalog.google_none')}
    </span>
  )
}

export function StockLine({ o, t }: { o: CatalogOffer; t: T }) {
  if (!o.available) {
    return <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] font-medium text-neutral-500"><span className="size-1.5 rounded-full bg-neutral-300" />{t('catalog.stock_out')}</span>
  }
  const low = o.stock !== null && o.stock <= 3
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] font-medium', low ? 'text-amber-600' : 'text-neutral-700')}>
      <span className={cn('size-1.5 rounded-full', low ? 'bg-amber-400' : 'bg-emerald-500')} />
      {o.stock === null ? t('catalog.stock_untracked') : t('catalog.stock_units', { count: o.stock })}
    </span>
  )
}

export function PriceBlock({ o, f }: { o: CatalogOffer; f: Formats }) {
  const d = discountOf(o)
  return (
    <div className="min-w-0">
      <p className="text-[15px] font-semibold tabular-nums tracking-[-0.01em] text-neutral-950">{f.money2.format(o.price)}</p>
      {d !== null && (
        <p className="flex items-center gap-1.5 text-[12px] tabular-nums text-neutral-400">
          <span className="truncate line-through">{f.money2.format(o.compare_at_price!)}</span>
          <span className="font-semibold text-neutral-900">−{d}%</span>
        </p>
      )}
    </div>
  )
}

/** Cardul unui produs. `topUnits`: cele mai multe bucăți vândute pe pagină (bara vânzărilor e relativă la ele). */
export function ProductCard({ o, f, t, topUnits, period, googleKnown, eager }: {
  o: CatalogOffer; f: Formats; t: T; topUnits: number
  /** Perioada vânzărilor, scrisă (ex. „30 de zile”). */
  period: string
  googleKnown: boolean
  /** Printre primele de pe ecran: poza se cere imediat. */
  eager?: boolean
}) {
  const d = discountOf(o)
  const meta = o.brand || o.category
  const name = o.product_name || o.title
  return (
    <article className="group relative flex flex-col overflow-hidden rounded-[1.25rem] border border-line bg-white shadow-card transition-[transform,box-shadow,border-color] duration-300 hover:-translate-y-1 hover:border-neutral-300 hover:shadow-[0_18px_40px_-18px_rgba(0,0,0,0.28)] motion-reduce:transition-none motion-reduce:hover:translate-y-0">
      <div className="relative aspect-square overflow-hidden bg-neutral-50">
        {o.image_url
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={o.image_url} alt="" loading={eager ? 'eager' : 'lazy'} fetchPriority={eager ? 'high' : 'auto'} decoding="async"
              className={cn('size-full object-contain p-5 mix-blend-multiply transition-transform duration-500 ease-out group-hover:scale-[1.06] motion-reduce:transition-none sm:p-6',
                !o.available && 'opacity-40 grayscale')} />
          : <div className="grid size-full place-items-center"><ImageIcon className="size-8 text-neutral-300" /></div>}
        {d !== null && <span className="absolute left-2.5 top-2.5 rounded-full bg-neutral-950 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-white sm:left-3 sm:top-3">−{d}%</span>}
        {googleKnown && <span className="absolute right-2.5 top-2.5 sm:right-3 sm:top-3"><GoogleChip status={o.google_status} t={t} overImage /></span>}
        {!o.available && (
          <span className="absolute bottom-2.5 left-2.5 rounded-full bg-white/90 px-2.5 py-1 text-[11px] font-semibold text-neutral-700 shadow-sm ring-1 ring-black/5 sm:bottom-3 sm:left-3">
            {t('catalog.stock_out')}
          </span>
        )}
        {o.url && (
          <>
            {/* Cu mouse: un buton lat apare jos, la trecerea peste card. Pe ecrane tactile: o săgeată mică, mereu vizibilă. */}
            <a href={o.url} target="_blank" rel="noopener"
              className="absolute inset-x-3 bottom-3 hidden h-9 translate-y-3 items-center justify-center gap-1.5 rounded-full bg-neutral-950/90 text-[12px] font-medium text-white opacity-0 outline-none backdrop-blur transition-all duration-300 focus-visible:translate-y-0 focus-visible:opacity-100 group-hover:translate-y-0 group-hover:opacity-100 [@media(hover:hover)]:flex">
              {t('catalog.view_in_store')}<ArrowUpRight className="size-3.5" />
            </a>
            <a href={o.url} target="_blank" rel="noopener" aria-label={t('catalog.view_in_store')}
              className="absolute bottom-2.5 right-2.5 grid size-8 place-items-center rounded-full bg-white/90 text-neutral-800 shadow-sm ring-1 ring-black/5 backdrop-blur [@media(hover:hover)]:hidden">
              <ArrowUpRight className="size-4" />
            </a>
          </>
        )}
      </div>

      <div className="flex flex-1 flex-col p-3 sm:p-4">
        {meta && <p className="truncate text-[10.5px] font-medium uppercase tracking-[0.08em] text-neutral-400 sm:text-[11px]">{meta}</p>}
        <h3 className="mt-1 line-clamp-2 text-[13px] font-medium leading-snug text-neutral-950 sm:text-[14px]">{name}</h3>
        {o.variant_title && <p className="mt-0.5 truncate text-[12px] text-neutral-500">{o.variant_title}</p>}
        {/* Pe telefon stocul stă sub nume: lângă preț nu încape */}
        <div className="mt-1.5 sm:hidden"><StockLine o={o} t={t} /></div>
        <div className="mt-auto flex items-end justify-between gap-2 pt-3">
          <PriceBlock o={o} f={f} />
          <span className="hidden sm:block"><StockLine o={o} t={t} /></span>
        </div>
        <div className="mt-3 border-t border-neutral-100 pt-3">
          <div className="flex items-center justify-between gap-2 text-[12px]">
            <span className="truncate text-neutral-500">
              {o.sales.units > 0 ? t('catalog.sold_units', { count: o.sales.units }) : t('catalog.no_sales_in', { period })}
            </span>
            {o.sales.units > 0 && <span className="shrink-0 font-medium tabular-nums text-neutral-900">{f.money.format(o.sales.revenue)}</span>}
          </div>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-neutral-100">
            <motion.div className="h-full rounded-full bg-neutral-950" initial={false}
              animate={{ width: `${topUnits > 0 ? (o.sales.units / topUnits) * 100 : 0}%` }} transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }} />
          </div>
        </div>
      </div>
    </article>
  )
}

export function ProductCardSkeleton() {
  return (
    <div className="overflow-hidden rounded-[1.25rem] border border-line bg-white shadow-card">
      <div className="aspect-square animate-pulse bg-neutral-100" />
      <div className="space-y-2 p-3 sm:p-4">
        <div className="h-2.5 w-1/3 animate-pulse rounded-full bg-neutral-100" />
        <div className="h-3.5 w-4/5 animate-pulse rounded-full bg-neutral-100" />
        <div className="h-3.5 w-1/2 animate-pulse rounded-full bg-neutral-100" />
        <div className="h-px bg-neutral-100 pt-6" />
      </div>
    </div>
  )
}

/** Căutarea: o pastilă albă, cu lupa și ștergerea. */
export function SearchPill({ value, onChange, placeholder, closeLabel, className }: {
  value: string; onChange: (v: string) => void; placeholder: string; closeLabel: string; className?: string
}) {
  return (
    <label className={cn('flex h-11 items-center gap-2.5 rounded-full border border-line bg-white pl-4 pr-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition focus-within:border-neutral-400 focus-within:ring-[3px] focus-within:ring-black/5', className)}>
      <Search className="size-4 shrink-0 text-neutral-400" />
      <input type="search" value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} enterKeyHint="search"
        className="h-full min-w-0 flex-1 bg-transparent text-[14px] text-neutral-900 outline-none placeholder:text-neutral-400 [&::-webkit-search-cancel-button]:hidden" />
      {value && (
        <button type="button" onClick={() => onChange('')} aria-label={closeLabel}
          className="grid size-8 shrink-0 place-items-center rounded-full text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700">
          <X className="size-3.5" />
        </button>
      )}
    </label>
  )
}

/** Ordinea: o pastilă peste meniul nativ (pe telefon se deschide lista sistemului). */
export function SortPill<S extends string>({ value, options, onChange, label }: {
  value: S; options: { value: S; label: string }[]; onChange: (v: S) => void; label: string
}) {
  return (
    <label className="relative inline-flex h-11 shrink-0 cursor-pointer items-center rounded-full border border-line bg-white pl-4 pr-9 text-[13px] font-medium text-neutral-800 shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition focus-within:ring-[3px] focus-within:ring-black/5 hover:border-neutral-300">
      <span className="mr-1 text-neutral-400 after:content-[':']">{label}</span>{options.find(o => o.value === value)?.label}
      <ChevronDown className="pointer-events-none absolute right-3.5 size-4 text-neutral-400" />
      <select value={value} onChange={e => onChange(e.target.value as S)} aria-label={label} className="absolute inset-0 cursor-pointer opacity-0">
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  )
}

/** Perioada vânzărilor: pastile, cea aleasă neagră. */
export function PeriodPills<P extends string | number>({ value, options, onChange }: {
  value: P; options: { value: P; label: string }[]; onChange: (v: P) => void
}) {
  return (
    <div className="inline-flex rounded-full border border-line bg-white p-1 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
      {options.map(o => (
        <button key={String(o.value)} type="button" onClick={() => onChange(o.value)} aria-pressed={value === o.value}
          className={cn('h-8 rounded-full px-3.5 text-[13px] font-medium transition-colors', value === o.value ? 'bg-neutral-950 text-white' : 'text-neutral-500 hover:text-neutral-900')}>
          {o.label}
        </button>
      ))}
    </div>
  )
}
