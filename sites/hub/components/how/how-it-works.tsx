import { STEPS } from '@/components/how/steps'

// =============================================
// "How it works": the heading, then the four steps on one row, each a circle with a small
// picture, its number on the edge, and a title and a line under it. A dashed line runs
// through the circles on wide screens; on phones they sit two by two, a little smaller.
// =============================================

export function HowItWorks() {
  return (
    <section id="how" className="px-5 py-24 sm:py-28">
      <div className="mx-auto max-w-6xl">
        <header className="text-center">
          <p className="text-[15px] font-medium text-neutral-500">How it works</p>
          <h2 className="mt-3 text-balance text-[clamp(1.9rem,3.8vw,2.9rem)] font-semibold leading-[1.08] tracking-[-0.035em] text-ink">
            You check out. We hand you a finished profile.
          </h2>
        </header>

        <ol className="relative mt-16 grid grid-cols-2 gap-x-6 gap-y-14 lg:grid-cols-4">
          <li aria-hidden className="pointer-events-none absolute inset-x-[12.5%] top-[88px] hidden border-t border-dashed border-neutral-300 lg:block" />
          {STEPS.map(({ title, body, Art }, i) => (
            <li key={title} className="group relative flex flex-col items-center text-center">
              <div className="relative grid size-36 place-items-center rounded-full sm:size-44 bg-[#f3f3f4] ring-1 ring-black/[0.05] ring-offset-[6px] ring-offset-white transition-transform duration-500 ease-[cubic-bezier(0.2,0.8,0.2,1)] group-hover:-translate-y-1">
                <div aria-hidden className="pointer-events-none absolute inset-0 rounded-full bg-[radial-gradient(circle_at_50%_15%,rgba(255,255,255,0.95),rgba(255,255,255,0)_65%)]" />
                <div className="relative animate-[float_6s_ease-in-out_infinite] max-sm:scale-[0.82]" style={{ animationDelay: `${i * -1.5}s` }}>
                  <Art />
                </div>
                <span className="absolute right-1.5 top-1.5 grid size-7 sm:right-3 sm:top-3 place-items-center rounded-full bg-ink text-[12px] font-semibold text-white ring-4 ring-white">
                  {i + 1}
                </span>
              </div>
              <h3 className="mt-6 text-[17px] sm:mt-7 sm:text-lg font-semibold tracking-[-0.015em] text-ink">{title}</h3>
              <p className="mt-1.5 max-w-[15.5rem] text-[15px] leading-relaxed text-neutral-600">{body}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}
