import type { ReactNode } from 'react'
import { Header } from '@/components/header'
import { Footer } from '@/components/footer'

// The frame of the legal pages (/terms, /privacy): the site's header and footer, a title
// with the date the text took effect, and numbered sections in one readable column.

export function LegalPage({ title, effective, children }: { title: string; effective: string; children: ReactNode }) {
  return (
    <>
      <Header />
      <main id="main" tabIndex={-1} className="px-5 pb-24 pt-[136px] outline-none sm:pt-[152px]">
        <article className="mx-auto max-w-3xl">
          <h1 className="text-[clamp(2.2rem,5vw,3.25rem)] font-semibold leading-[1.05] tracking-[-0.04em] text-ink">{title}</h1>
          <p className="mt-4 text-[15px] text-neutral-500">Effective {effective}</p>
          <div className="mt-12 space-y-10">{children}</div>
        </article>
      </main>
      <Footer />
    </>
  )
}

export function Section({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-ink">
        <span className="mr-2 font-mono text-[15px] font-normal text-neutral-400">{n}.</span>
        {title}
      </h2>
      <div className="mt-3 space-y-3 text-[15.5px] leading-relaxed text-neutral-700 [&_a]:font-medium [&_a]:text-ink [&_a]:underline [&_a]:decoration-neutral-300 [&_a]:underline-offset-4 hover:[&_a]:decoration-ink [&_li]:pl-1 [&_ul]:list-disc [&_ul]:space-y-1.5 [&_ul]:pl-5">
        {children}
      </div>
    </section>
  )
}
