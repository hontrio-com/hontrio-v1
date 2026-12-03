import { Header } from '@/components/header'
import { Hero } from '@/components/hero'
import { HowItWorks } from '@/components/how/how-it-works'
import { Included } from '@/components/included'
import { Pricing } from '@/components/pricing'
import { Faq } from '@/components/faq'
import { Footer } from '@/components/footer'
import type { Metadata } from 'next'

// The whole page, top to bottom. "Get started" buttons lead to the price card, and its
// button to the checkout (lib/site.ts).
export const metadata: Metadata = {
  alternates: { canonical: '/' },
}

export default function Home() {
  return (
    <>
      <Header />
      <main id="main" tabIndex={-1} className="outline-none">
        <Hero />
        <HowItWorks />
        <Included />
        <Pricing />
        <Faq />
      </main>
      <Footer />
    </>
  )
}
