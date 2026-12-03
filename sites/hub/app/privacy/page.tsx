import type { Metadata } from 'next'
import Link from 'next/link'
import { LegalPage, Section } from '@/components/legal'
import { COMPANY, PRIVACY_EMAIL } from '@/lib/site'

// The privacy policy of the service site. The company is in Romania, so the GDPR applies to
// all of it; it also covers what US laws ask a site to say (what is collected and shared,
// how to make a request, "Do Not Track", no selling). The site has no analytics and no
// tracking cookies; its only browser storage is the closed announcement bar.

export const metadata: Metadata = {
  title: 'Privacy Policy',
  description: 'How Hontrio handles personal data for the ChatGPT Business Hub setup service.',
  alternates: { canonical: '/privacy' },
}

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy" effective="December 3, 2026">
      <Section n={1} title="Who is responsible">
        <p>
          {COMPANY.name} (Trade Register {COMPANY.registration}, tax ID {COMPANY.taxId}), {COMPANY.address}, runs this
          website and the ChatGPT Business Hub setup service under the Hontrio name. We decide how your personal data is used
          for them, which makes us the data controller under the EU General Data Protection Regulation (GDPR). For anything
          about your data, write to <a href={`mailto:${PRIVACY_EMAIL}`}>{PRIVACY_EMAIL}</a>.
        </p>
      </Section>

      <Section n={2} title="What we collect">
        <ul>
          <li>
            <strong className="font-semibold text-ink">When you visit.</strong> Our hosting provider processes the technical
            data needed to show you the site, such as your IP address, browser and the pages you request, in server logs. We
            use no analytics and no advertising or tracking cookies. If you close the announcement bar, your browser
            remembers it in its own storage, and that never leaves your device.
          </li>
          <li>
            <strong className="font-semibold text-ink">When you buy.</strong> Stripe, our payment provider, collects your
            email, your name, your billing address or country and your payment details. We receive your payment details
            without the full card number. We also receive your answers to the questions at checkout (your store’s website,
            your platform and how you want to verify your business) and, if you give them, your phone number, business name
            and tax ID.
          </li>
          <li>
            <strong className="font-semibold text-ink">During the setup.</strong> Your business details and product data,
            the information needed to verify your business, the authorization you may sign, and our emails with you.
          </li>
        </ul>
      </Section>

      <Section n={3} title="Why we use it">
        <ul>
          <li>To deliver the Service you bought, under our contract with you.</li>
          <li>To take your payment, issue invoices and keep accounting records, because the law requires it.</li>
          <li>To answer your questions, as part of the contract or, before you buy, in our legitimate interest.</li>
          <li>To keep the site and our accounts secure and prevent fraud, in our legitimate interest.</li>
        </ul>
        <p>We do not use your data for advertising, and we make no automated decisions about you.</p>
      </Section>

      <Section n={4} title="Who we share it with">
        <ul>
          <li>Stripe, which processes your payment.</li>
          <li>Vercel, which hosts this website.</li>
          <li>
            OpenAI, to whom we submit your business information and product data to create and verify your profile in
            Business Hub. OpenAI handles that data under its own privacy policy and may use an identity verification partner.
          </li>
          <li>Our email provider, our invoicing software and our accountant, for our correspondence and our books.</li>
        </ul>
        <p>We do not sell your personal information, and we do not share it for advertising.</p>
      </Section>

      <Section n={5} title="Transfers outside Europe">
        <p>
          Some of these providers process data in the United States. Those transfers rely on the EU-US Data Privacy Framework
          where the provider is certified, or on the European Commission’s Standard Contractual Clauses.
        </p>
      </Section>

      <Section n={6} title="How long we keep it">
        <ul>
          <li>Setup data: while we do the work, then for up to 12 months after the handover, in case questions come up.</li>
          <li>Invoices and payment records: for as long as Romanian tax and accounting law requires.</li>
          <li>Server logs: for the short period our hosting provider keeps them.</li>
        </ul>
      </Section>

      <Section n={7} title="Your rights">
        <p>
          You can ask us for a copy of your data, to correct it, to delete it, to restrict or object to how we use it, or to
          receive it in a portable format. Write to <a href={`mailto:${PRIVACY_EMAIL}`}>{PRIVACY_EMAIL}</a> and we reply within
          one month. You can also complain to the Romanian data protection authority (ANSPDCP, B-dul G-ral. Gheorghe Magheru
          28-30, Sector 1, 010336 Bucharest, Romania) or to the authority where you live.
        </p>
        <p>
          If you live in the United States, for example in California, you have the right to know what personal information
          we hold about you, to have it corrected or deleted, and not to be treated differently for asking. Since we don’t
          sell or share it for advertising, there is nothing to opt out of.
        </p>
      </Section>

      <Section n={8} title="Do Not Track">
        <p>We don’t track you across websites, so the site works the same whether or not your browser sends “Do Not Track”.</p>
      </Section>

      <Section n={9} title="Security">
        <p>
          The site is served over HTTPS, payments are handled by Stripe, and only the people doing your setup can see your
          setup data.
        </p>
      </Section>

      <Section n={10} title="Changes">
        <p>
          If we change this policy, we update it here with a new date. The <Link href="/terms">Terms of Service</Link> explain
          the Service itself.
        </p>
      </Section>
    </LegalPage>
  )
}
