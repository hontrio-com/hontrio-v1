import { ArrowRight } from 'lucide-react'
import { HeroBackdrop } from '@/components/hero-backdrop'
import { LiquidGlass } from '@/components/liquid-glass'
import { cx, pill, Shine } from '@/components/ui'
import { START_HREF } from '@/lib/site'

// =============================================
// The hero: what we do and why now, in one look. The line above the heading draws the
// parallel with Google's business listings twenty years ago; the heading says what we do
// and why now; the paragraph names what OpenAI opened and what we set up. No promise of
// being recommended: OpenAI says a profile or a feed does not guarantee it.
// =============================================

// The word Google in the colors of Google's logo, letter by letter
const GOOGLE: [string, string][] = [
  ['G', '#4285F4'],
  ['o', '#EA4335'],
  ['o', '#FBBC05'],
  ['g', '#4285F4'],
  ['l', '#34A853'],
  ['e', '#EA4335'],
]

export function Hero() {
  return (
    <section id="top" className="relative isolate flex min-h-[100svh] flex-col justify-center overflow-hidden px-5 pb-20 pt-[136px]">
      <HeroBackdrop />

      <div className="pointer-events-none relative mx-auto flex w-full max-w-6xl flex-col items-center text-center">
        <p className="text-[15px] font-medium tracking-tight text-neutral-500">
          Twenty years ago it was{' '}
          <span className="font-semibold">
            {GOOGLE.map(([letter, color], i) => (
              <span key={i} style={{ color }}>
                {letter}
              </span>
            ))}
          </span>
          . <span className="text-ink">Now it’s ChatGPT.</span>
        </p>

        <h1 className="mt-6 text-[clamp(2.5rem,5.6vw,5rem)] font-semibold leading-[1.03] tracking-[-0.045em] text-ink">
          <span className="block">Get your store into ChatGPT</span>
          <span className="block text-neutral-400">before your competitors do.</span>
        </h1>

        <p className="mt-6 max-w-2xl text-pretty text-base leading-relaxed text-neutral-600 sm:mt-7 sm:text-xl sm:leading-relaxed">
          OpenAI just opened Business Hub, where online stores get a verified profile inside ChatGPT and list their
          products with prices and stock. The businesses that claimed their Google listing early kept a head start for
          years. We set yours up for you while it’s still early.
        </p>

        <div className="pointer-events-auto mt-10 flex w-full flex-col items-stretch justify-center gap-3 sm:w-auto sm:flex-row sm:items-center">
          <a href={START_HREF} className={cx(pill, 'h-12 rounded-full px-7 text-[15px]')}>
            <Shine />
            <span className="relative">Get my store into ChatGPT</span>
            <ArrowRight aria-hidden className="relative size-4 transition-transform group-hover:translate-x-0.5" />
          </a>
          <LiquidGlass radius="pill" bezel={12} strength={8} className="glass glass-float rounded-full [--glass-tint:0.55]">
            <a
              href="#how"
              className="relative inline-flex h-12 w-full items-center justify-center rounded-full px-7 text-[15px] font-semibold text-ink transition-colors hover:bg-white/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
            >
              See how it works
            </a>
          </LiquidGlass>
        </div>

        <p className="mt-6 text-sm text-neutral-500">No ad spend. You get full access once it’s set up.</p>
      </div>

    </section>
  )
}
