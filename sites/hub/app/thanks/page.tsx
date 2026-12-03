import type { Metadata } from 'next'
import Link from 'next/link'
import { Check } from 'lucide-react'
import { Header } from '@/components/header'
import { Footer } from '@/components/footer'
import { SUPPORT_EMAIL } from '@/lib/site'

// Where Stripe sends the customer after paying (the Payment Link redirects here). It
// thanks them and says what happens next; no promise of a time, since verification is
// up to OpenAI. Not indexed.

export const metadata: Metadata = {
  title: 'Thank you',
  robots: { index: false, follow: false },
}

const NEXT = [
  { title: 'Check your inbox', body: `Stripe sends your receipt, and we write to you from ${SUPPORT_EMAIL} with the next steps.` },
  { title: 'Confirm your business', body: 'Use the method you chose at checkout. It’s the only step that needs you.' },
  { title: 'We do the rest', body: 'We set everything up and hand it over to you, keeping you posted on the way.' },
]

export default function ThanksPage() {
  return (
    <>
      <Header />
      <main id="main" tabIndex={-1} className="px-5 pb-28 pt-[148px] outline-none sm:pt-[168px]">
        <div className="mx-auto max-w-3xl text-center">
          <span className="mx-auto grid size-16 place-items-center rounded-full bg-emerald-500 text-white shadow-[0_14px_30px_-14px_rgba(16,185,129,0.8)] ring-8 ring-emerald-50">
            <Check aria-hidden className="size-8" strokeWidth={3} />
          </span>
          <h1 className="mt-8 text-[clamp(2.2rem,5vw,3.4rem)] font-semibold leading-[1.05] tracking-[-0.04em] text-ink">
            Payment received. Thank you.
          </h1>
          <p className="mx-auto mt-5 max-w-xl text-pretty text-lg leading-relaxed text-neutral-600">
            Your store is on its way into ChatGPT. Here’s what happens next.
          </p>
        </div>

        <ol className="mx-auto mt-14 grid max-w-4xl gap-4 sm:grid-cols-3">
          {NEXT.map((step, i) => (
            <li key={step.title} className="rounded-[28px] bg-[#f3f3f4] p-6 ring-1 ring-black/[0.05]">
              <span className="grid size-7 place-items-center rounded-full bg-ink text-[12px] font-semibold text-white">{i + 1}</span>
              <h2 className="mt-4 text-[17px] font-semibold tracking-[-0.015em] text-ink">{step.title}</h2>
              <p className="mt-1.5 text-[15px] leading-relaxed text-neutral-600">{step.body}</p>
            </li>
          ))}
        </ol>

        <p className="mt-12 text-center text-[15px] text-neutral-500">
          Questions? Write to{' '}
          <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium text-ink underline decoration-neutral-300 underline-offset-4 hover:decoration-ink">
            {SUPPORT_EMAIL}
          </a>
          . Or go back to the <Link href="/" className="font-medium text-ink underline decoration-neutral-300 underline-offset-4 hover:decoration-ink">home page</Link>.
        </p>
      </main>
      <Footer />
    </>
  )
}
