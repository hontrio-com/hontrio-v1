import { ArrowRight, Check } from 'lucide-react'
import { LaunchBadge, LaunchClock } from '@/components/launch-offer'
import { cx, pill, Shine } from '@/components/ui'
import { CHECKOUT_URL } from '@/lib/site'

// =============================================
// Pricing: one plan, $499 paid once for the whole setup, with what it covers (the same
// list as "What's included"). It is a launch price: it ends on a fixed date and the spots
// still open are counted (both in lib/site.ts, components/launch-offer.tsx). Both have to
// stay true: in the US a deadline or a scarcity claim that isn't real counts as deceptive
// (FTC). No crossed-out "regular" price, since the store never sold at one.
// =============================================

const COVERS = [
  'A verified Business Hub account',
  'A complete business profile',
  'Every product listed',
  'Product data fixed',
  'Full admin access, handed over to you',
]

export function Pricing() {
  return (
    <section id="pricing" className="px-5 py-24 sm:py-28">
      <div className="mx-auto max-w-6xl">
        <header className="text-center">
          <p className="text-[15px] font-medium text-neutral-500">Pricing</p>
          <h2 className="mt-3 text-balance text-[clamp(1.9rem,3.8vw,2.9rem)] font-semibold leading-[1.08] tracking-[-0.035em] text-ink">
            One price, everything done for you.
          </h2>
        </header>

        <div className="mx-auto mt-14 max-w-[480px] rounded-[32px] bg-white p-2 shadow-[0_0_0_1px_rgba(0,0,0,0.06),0_30px_60px_-40px_rgba(0,0,0,0.45)]">
          <div className="relative overflow-hidden rounded-[26px] bg-[#f3f3f4] px-7 pb-7 pt-6 sm:px-8">
            <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_80%_70%_at_50%_0%,rgba(255,255,255,0.95),rgba(255,255,255,0))]" />
            <div className="relative">
              <LaunchBadge />
              <p className="text-[15px] font-semibold text-ink">Business Hub setup</p>
              <p className="mt-4 flex items-baseline gap-2">
                <span className="text-[56px] font-semibold leading-none tracking-[-0.04em] text-ink tabular-nums">$499</span>
                <span className="text-[15px] text-neutral-500">paid once</span>
              </p>
              <p className="mt-3 text-[15px] leading-relaxed text-neutral-600">Everything, from checkout to handover.</p>
              <LaunchClock />
              <a href={CHECKOUT_URL || '#pricing'} className={cx(pill, 'mt-7 h-12 w-full rounded-full text-[15px]')}>
                <Shine />
                <span className="relative">Get my store into ChatGPT</span>
                <ArrowRight aria-hidden className="relative size-4 transition-transform group-hover:translate-x-0.5" />
              </a>
            </div>
          </div>
          <ul className="space-y-3.5 px-7 pb-7 pt-6 sm:px-8">
            {COVERS.map(item => (
              <li key={item} className="flex items-center gap-3 text-[15px] text-neutral-800">
                <span className="grid size-5 shrink-0 place-items-center rounded-full bg-ink text-white">
                  <Check aria-hidden className="size-3" strokeWidth={3.5} />
                </span>
                {item}
              </li>
            ))}
          </ul>
        </div>

        <p className="mt-6 text-center text-sm text-neutral-500">No ad spend needed. You pay us for the work.</p>
      </div>
    </section>
  )
}
