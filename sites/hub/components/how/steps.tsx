import type { ComponentType } from 'react'
import { Check, KeyRound } from 'lucide-react'

// =============================================
// The four steps of the service, each with a small picture for its circle: the store pays,
// we create its Business Hub account, set everything up and hand it over.
//
// As OpenAI's help pages describe Business Hub: a business can be claimed by its owner or
// by someone authorized to represent it (us, for the store); verification goes through the
// business's phone, business email, website domain or Shopify, so the store confirms once;
// an admin adds members by email.
// =============================================

export type Step = {
  title: string
  body: string
  Art: ComponentType
}

const tile = 'bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.05),0_12px_24px_-14px_rgba(0,0,0,0.35)]'

function CheckBadge({ className = '' }: { className?: string }) {
  return (
    <span className={`grid size-6 place-items-center rounded-full bg-emerald-500 text-white ring-[3px] ring-white ${className}`}>
      <Check aria-hidden className="size-3.5" strokeWidth={3.5} />
    </span>
  )
}

/** 1 · A card, paid. */
function PayArt() {
  return (
    <div className="relative">
      <div className="relative h-[60px] w-[96px] -rotate-6 rounded-[11px] bg-ink p-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.2),0_14px_24px_-12px_rgba(0,0,0,0.6)]">
        <span className="block h-3 w-4 rounded-[3px] bg-neutral-500/80" />
        <span className="mt-2.5 block h-1 w-14 rounded-full bg-white/35" />
        <span className="mt-1 block h-1 w-8 rounded-full bg-white/20" />
      </div>
      <CheckBadge className="absolute -bottom-2.5 -right-2.5" />
    </div>
  )
}

/** 2 · The store's profile, claimed and verified. */
function AccountArt() {
  return (
    <div className="relative">
      <div className={`flex w-[108px] items-center gap-2 rounded-[14px] p-2.5 ${tile}`}>
        <span className="grid size-8 shrink-0 place-items-center rounded-[9px] bg-ink text-[12px] font-bold text-white">N</span>
        <span className="min-w-0 flex-1 space-y-1.5">
          <span className="block h-1.5 w-full rounded-full bg-neutral-800" />
          <span className="block h-1.5 w-3/4 rounded-full bg-neutral-200" />
        </span>
      </div>
      <CheckBadge className="absolute -right-2.5 -top-2.5" />
    </div>
  )
}

/** 3 · Products, each one set up. */
function SetupArt() {
  return (
    <div className="space-y-1.5">
      {[0, 1, 2].map(i => (
        <div key={i} className={`flex w-[112px] items-center gap-2 rounded-[10px] px-2 py-1.5 ${tile}`} style={{ marginLeft: i === 1 ? 10 : 0 }}>
          <span className="size-5 shrink-0 rounded-[6px] bg-neutral-200" />
          <span className="h-1.5 flex-1 rounded-full bg-neutral-300" />
          <span className="grid size-3.5 shrink-0 place-items-center rounded-full bg-emerald-500 text-white">
            <Check aria-hidden className="size-2.5" strokeWidth={4} />
          </span>
        </div>
      ))}
    </div>
  )
}

/** 4 · The keys, handed over. */
function KeysArt() {
  return (
    <div className="relative">
      <div className={`grid size-[72px] place-items-center rounded-[20px] ${tile}`}>
        <KeyRound aria-hidden className="size-8 -rotate-12 text-ink" strokeWidth={1.75} />
      </div>
      <span className="absolute -bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-ink px-2 py-0.5 text-[10px] font-semibold text-white ring-[3px] ring-white">
        Admin
      </span>
    </div>
  )
}

export const STEPS: Step[] = [
  { title: 'You pick a plan and pay', body: 'Checkout takes a minute.', Art: PayArt },
  {
    title: 'We create your account',
    body: 'We claim your business in Business Hub and get it verified. You confirm it once.',
    Art: AccountArt,
  },
  { title: 'We set it all up', body: 'Your profile and every product, checked and ready.', Art: SetupArt },
  { title: 'We hand you the keys', body: 'You get full admin access to everything we set up.', Art: KeysArt },
]
