import type { ComponentType, ReactNode } from 'react'
import { ArrowRight, Check, X } from 'lucide-react'

// =============================================
// "What's included": the five things a store gets from the setup, each on a card with a small
// picture of the thing itself (made-up store, "Northwind Outdoor"), a title and one line.
// What the cards promise follows OpenAI's help pages: we claim and verify on the store's
// behalf, fill in its details, list its products in the feed format Business Hub accepts,
// fix what it rejects, and hand over admin access.
// =============================================

const tile = 'rounded-[14px] bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.05),0_12px_24px_-16px_rgba(0,0,0,0.35)]'

function Tick({ size = 'size-4' }: { size?: string }) {
  return (
    <span className={`grid shrink-0 place-items-center rounded-full bg-emerald-500 text-white ${size}`}>
      <Check aria-hidden className="size-[65%]" strokeWidth={3.5} />
    </span>
  )
}

function VerifiedArt() {
  return (
    <div className={`flex w-[262px] items-center gap-2.5 p-2.5 ${tile}`}>
      <span className="grid size-8 shrink-0 place-items-center rounded-[9px] bg-ink text-[12px] font-bold text-white">N</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12.5px] font-semibold text-ink">Northwind Outdoor</span>
        <span className="block truncate text-[11px] text-neutral-500">Business Hub</span>
      </span>
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-600/15">
        <Check aria-hidden className="size-3" strokeWidth={3} />
        Verified
      </span>
    </div>
  )
}

const DETAILS = [
  ['Website', 'northwindoutdoor.com'],
  ['Sells', 'Outdoor gear'],
  ['Ships to', 'United States'],
]

function ProfileArt() {
  return (
    <div className={`w-[230px] divide-y divide-line px-3 ${tile}`}>
      {DETAILS.map(([label, value]) => (
        <div key={label} className="flex items-center justify-between gap-3 py-2 text-[11.5px]">
          <span className="text-neutral-400">{label}</span>
          <span className="truncate font-medium text-ink">{value}</span>
        </div>
      ))}
    </div>
  )
}

function ProductsArt() {
  return (
    <div className={`w-[230px] p-3.5 ${tile}`}>
      <div className="flex items-baseline justify-between">
        <span className="text-[22px] font-semibold tracking-tight text-ink tabular-nums">1,284</span>
        <span className="text-[11px] text-neutral-500">products listed</span>
      </div>
      <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-neutral-100">
        <div className="h-full w-full rounded-full bg-ink" />
      </div>
      <div className="mt-2 flex justify-between text-[10.5px] text-neutral-400">
        <span>Price, stock, images, link</span>
        <span>0 rejected</span>
      </div>
    </div>
  )
}

function FixArt() {
  return (
    <div className="w-[230px] space-y-1.5">
      <div className={`flex items-center gap-2 px-3 py-2 text-[11.5px] ${tile}`}>
        <span className="grid size-4 shrink-0 place-items-center rounded-full bg-red-500 text-white">
          <X aria-hidden className="size-2.5" strokeWidth={3.5} />
        </span>
        <span className="font-mono text-neutral-400 line-through">image_url</span>
        <span className="ml-auto text-red-600">missing</span>
      </div>
      <div className="flex justify-center text-neutral-300">
        <ArrowRight aria-hidden className="size-3.5 rotate-90" />
      </div>
      <div className={`flex items-center gap-2 px-3 py-2 text-[11.5px] ${tile}`}>
        <Tick />
        <span className="font-mono text-ink">image_url</span>
        <span className="ml-auto text-emerald-700">added</span>
      </div>
    </div>
  )
}

function HandoverArt() {
  return (
    <div className={`w-[230px] divide-y divide-line px-3 ${tile}`}>
      <div className="flex items-center gap-2.5 py-2.5 text-[12px]">
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-neutral-200 text-[10.5px] font-semibold text-neutral-700">Y</span>
        <span className="font-medium text-ink">You</span>
        <span className="ml-auto rounded-full bg-ink px-2 py-0.5 text-[10.5px] font-medium text-white">Admin</span>
      </div>
      <div className="flex items-center gap-2.5 py-2.5 text-[12px] text-neutral-500">
        <Tick size="size-5" />
        Access handed over
      </div>
    </div>
  )
}

type Item = { title: string; body: string; Art: ComponentType }

const ITEMS: Item[] = [
  { title: 'A verified account', body: 'We create your Business Hub account and get it verified on your behalf.', Art: VerifiedArt },
  { title: 'A complete profile', body: 'Every business detail filled in and double-checked.', Art: ProfileArt },
  { title: 'Every product listed', body: 'Titles, descriptions, prices, stock, images and links, in the format Business Hub accepts.', Art: ProductsArt },
  { title: 'Product data fixed', body: 'Missing images, unclear titles and rejected rows get fixed before we hand it over.', Art: FixArt },
  { title: 'A clean handover', body: 'Full admin access, handed over to you once everything is live.', Art: HandoverArt },
]

function Card({ title, body, children }: { title: string; body: string; children: ReactNode }) {
  return (
    <li className="group rounded-[28px] bg-white p-2 shadow-[0_0_0_1px_rgba(0,0,0,0.06),0_18px_40px_-32px_rgba(0,0,0,0.4)] sm:last:col-span-2 sm:last:mx-auto sm:last:w-[calc(50%-0.5rem)] lg:col-span-2 lg:last:col-span-2 lg:last:mx-0 lg:last:w-auto lg:[&:nth-child(4)]:col-start-2">
      <div className="relative grid h-36 place-items-center overflow-hidden rounded-[20px] bg-[#f3f3f4]">
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_70%_70%_at_50%_0%,rgba(255,255,255,0.9),rgba(255,255,255,0))]" />
        <div className="relative transition-transform duration-500 ease-[cubic-bezier(0.2,0.8,0.2,1)] group-hover:-translate-y-1">{children}</div>
      </div>
      <div className="px-4 pb-5 pt-4">
        <h3 className="text-[17px] font-semibold tracking-[-0.015em] text-ink">{title}</h3>
        <p className="mt-1.5 text-[15px] leading-relaxed text-neutral-600">{body}</p>
      </div>
    </li>
  )
}

export function Included() {
  return (
    <section id="included" className="px-5 py-24 sm:py-28">
      <div className="mx-auto max-w-6xl">
        <header className="text-center">
          <p className="text-[15px] font-medium text-neutral-500">What’s included</p>
          <h2 className="mt-3 text-balance text-[clamp(1.9rem,3.8vw,2.9rem)] font-semibold leading-[1.08] tracking-[-0.035em] text-ink">
            Every part of your profile, done for you.
          </h2>
        </header>
        <ul className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
          {ITEMS.map(({ title, body, Art }) => (
            <Card key={title} title={title} body={body}>
              <Art />
            </Card>
          ))}
        </ul>
      </div>
    </section>
  )
}
