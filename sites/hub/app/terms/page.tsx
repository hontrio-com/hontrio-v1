import type { Metadata } from 'next'
import Link from 'next/link'
import { LegalPage, Section } from '@/components/legal'
import { COMPANY, SUPPORT_EMAIL } from '@/lib/site'

// The terms of the Business Hub setup service. Business to business only; Romanian law and
// courts, as on hontrio.com. Refunds as the owner decided (December 3, 2026): in full if
// OpenAI does not approve the business's verification and the setup can't be finished
// (the customer having done its part); otherwise payments are final.

export const metadata: Metadata = {
  title: 'Terms of Service',
  description: 'The terms of the ChatGPT Business Hub setup service from Hontrio.',
  alternates: { canonical: '/terms' },
}

export default function TermsPage() {
  return (
    <LegalPage title="Terms of Service" effective="December 3, 2026">
      <Section n={1} title="Who we are">
        <p>
          Hontrio is a service of {COMPANY.name}, a company registered in Romania (Trade Register {COMPANY.registration}, tax
          ID {COMPANY.taxId}), with its registered office at {COMPANY.address}. You can reach us at{' '}
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
        </p>
        <p>
          These terms apply to the ChatGPT Business Hub setup service sold on this website (the “Service”). The Service is
          for businesses only. By paying for it, you accept these terms on behalf of your business.
        </p>
      </Section>

      <Section n={2} title="We are not OpenAI">
        <p>
          We are an independent company. We are not affiliated with, endorsed by or sponsored by OpenAI. ChatGPT and Business
          Hub are OpenAI products and are governed by OpenAI’s own terms and policies.
        </p>
        <p>
          OpenAI alone decides whether a business is eligible, whether it gets verified and approved, and what ChatGPT shows.
          We do not guarantee that your business will be approved, that ChatGPT will mention or recommend it, or any traffic
          or sales.
        </p>
      </Section>

      <Section n={3} title="What the Service includes">
        <ul>
          <li>Creating your Business Hub account and claiming your business on your behalf.</li>
          <li>Getting your business verified, with the one confirmation only you can give (see section 4).</li>
          <li>Filling in your business details.</li>
          <li>Listing your products in the format Business Hub accepts, or connecting your Shopify catalog.</li>
          <li>Fixing the product data Business Hub rejects.</li>
          <li>Handing over full admin access to you once the setup is live.</li>
        </ul>
        <p>
          Anything not listed here is not included, for example upkeep after the handover, advertising, or changes to your
          store or website.
        </p>
      </Section>

      <Section n={4} title="Your authorization and your part">
        <p>
          By paying, you confirm that you own the business or are authorized to act for it, and you authorize us to act as
          your authorized representative to claim, verify and set up your business in Business Hub. This includes submitting
          your business information and product data to OpenAI and completing OpenAI’s verification steps. If OpenAI asks for
          proof of our authority, you agree to sign a short written authorization.
        </p>
        <p>
          You agree to give us accurate information, to complete the verification step only you can do (a code sent to your
          business email or phone, a DNS record on your domain, or your Shopify store), and to reply to our questions within
          a reasonable time.
        </p>
      </Section>

      <Section n={5} title="Price and payment">
        <p>
          The price is the one shown on this website when you pay, in US dollars. It is paid once, in advance, through
          Stripe. There is no monthly fee. Prices may change, but a change never affects an order you have already paid for.
        </p>
        <p>
          {COMPANY.name} is not registered for VAT and does not charge VAT. Any other taxes that apply to your purchase where
          you are based are your responsibility.
        </p>
      </Section>

      <Section n={6} title="Timing">
        <p>
          We start after your payment and keep you posted at every step. Verification and review are done by OpenAI and
          their timing varies, so we cannot commit to a delivery date.
        </p>
      </Section>

      <Section n={7} title="Handover and access">
        <p>
          When the setup is live, we add you as an admin of your business in Business Hub. Who owns a profile in Business Hub
          is governed by OpenAI’s rules. After the handover we make no changes unless you ask, and you can remove our access
          at any time, or ask us to remove it.
        </p>
      </Section>

      <Section n={8} title="Refunds">
        <p>
          If OpenAI does not approve the verification of your business and, as a result, we cannot complete the setup, we
          refund your payment in full, as long as you did your part as described in section 4. Refunds go back to the payment
          method you used.
        </p>
        <p>In all other cases, payments are final and non-refundable.</p>
      </Section>

      <Section n={9} title="Liability">
        <p>
          We do the work with care and skill. To the extent the law allows, our total liability for any claim related to the
          Service is limited to the amount you paid for it. We are not liable for indirect or consequential losses, such as
          lost profits or lost sales, or for anything OpenAI or ChatGPT does or does not do.
        </p>
      </Section>

      <Section n={10} title="Your data">
        <p>
          How we handle personal data is explained in our <Link href="/privacy">Privacy Policy</Link>.
        </p>
      </Section>

      <Section n={11} title="Changes to these terms">
        <p>We may update these terms. The version in force on the day you paid applies to your order.</p>
      </Section>

      <Section n={12} title="Governing law">
        <p>
          These terms are governed by Romanian law. Any dispute is settled by the competent courts at the registered office
          of {COMPANY.name}, in Gorj County, Romania.
        </p>
      </Section>
    </LegalPage>
  )
}
