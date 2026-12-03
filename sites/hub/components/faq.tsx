import { Plus } from 'lucide-react'

// =============================================
// FAQ: the questions a US store owner asks before paying, answered the way the service
// works (they pay, we create the Business Hub account, set it up and hand it over; one
// price, no monthly fee) and the way OpenAI's help pages describe Business Hub (verified
// profiles with details and products, mentions and website clicks in Insights, no ads
// account needed, verification by business phone, email, domain or Shopify, no guarantee
// of being recommended).
//
// An accordion of <details>: one answer open at a time (same `name`), no script. Where the
// browser can animate to auto height, answers slide open (globals.css, .faq).
// =============================================

const FAQS = [
  {
    q: 'What is ChatGPT Business Hub?',
    a: 'It’s OpenAI’s new place for businesses inside ChatGPT. A business can claim a verified profile, add its details and products, and see how often ChatGPT mentions it and how many people click through to its website.',
  },
  {
    q: 'Will ChatGPT recommend my products?',
    a: 'No one can promise that, and we won’t. OpenAI decides what ChatGPT shows. What we make sure of is that your store is verified and every product is listed correctly, so ChatGPT has accurate information about your store to work with.',
  },
  {
    q: 'What do you need from me?',
    a: 'The payment, three quick questions about your store at checkout, and one confirmation so OpenAI can verify your business: a code sent to your business email or phone, a DNS record on your domain, or your Shopify store. OpenAI may also ask for proof that we’re authorized to act for you, so we’ll send you a short authorization to sign.',
  },
  {
    q: 'How long does it take?',
    a: 'Our part starts as soon as you pay. Verification is up to OpenAI and their review times vary, so we can’t give you a fixed date, but we keep you posted at every step.',
  },
  {
    q: 'Which store platforms do you work with?',
    a: 'Shopify, WooCommerce and most other platforms. Shopify catalogs connect to Business Hub directly. For any other platform, we build your product feed in the format Business Hub accepts.',
  },
  {
    q: 'Is there a monthly fee?',
    a: 'No. You pay once for the whole setup. You also don’t need an ads account to be in Business Hub.',
  },
  {
    q: 'Can I change things myself after the handover?',
    a: 'Yes. You get full admin access, so you can update your business details and products in Business Hub whenever you like, and add your own team.',
  },
  {
    q: 'Are you affiliated with OpenAI?',
    a: 'No. Hontrio is an independent company. ChatGPT and Business Hub are OpenAI products, and we set up your store’s presence there for you.',
  },
]

export function Faq() {
  return (
    <section id="faq" className="faq px-5 py-24 sm:py-28">
      <div className="mx-auto grid max-w-6xl gap-10 lg:grid-cols-[0.8fr_1.2fr] lg:gap-20">
        <header>
          <p className="text-[15px] font-medium text-neutral-500">FAQ</p>
          <h2 className="mt-3 text-[clamp(1.9rem,3.8vw,2.9rem)] font-semibold leading-[1.08] tracking-[-0.035em] text-ink">
            Questions, answered.
          </h2>
          <p className="mt-4 max-w-sm text-[15px] leading-relaxed text-neutral-600">
            Something else on your mind? Write to us at{' '}
            <a href="mailto:support@hontrio.com" className="font-medium text-ink underline decoration-neutral-300 underline-offset-4 transition-colors hover:decoration-ink">
              support@hontrio.com
            </a>
            .
          </p>
        </header>

        <div className="divide-y divide-line border-y border-line">
          {FAQS.map((f, i) => (
            <details key={f.q} name="faq" open={i === 0} className="group">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-[17px] font-medium text-ink transition-colors hover:text-neutral-600 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ink [&::-webkit-details-marker]:hidden">
                {f.q}
                <span className="grid size-7 shrink-0 place-items-center rounded-full text-neutral-500 ring-1 ring-line transition-transform duration-300 group-open:rotate-45 group-open:bg-ink group-open:text-white group-open:ring-ink">
                  <Plus aria-hidden className="size-3.5" strokeWidth={2.5} />
                </span>
              </summary>
              <p className="pb-6 pr-12 text-[15.5px] leading-relaxed text-neutral-600">{f.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  )
}
