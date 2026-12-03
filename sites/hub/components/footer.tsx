import Image from 'next/image'
import Link from 'next/link'
import { COMPANY, SUPPORT_EMAIL } from '@/lib/site'

// The footer, kept to two lines: the logo with the contact address and the legal pages,
// then who runs the site (as on hontrio.com) and that it has nothing to do with OpenAI.
export function Footer() {
  return (
    <footer className="border-t border-line px-5 py-10">
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
          <Link href="/" aria-label="Hontrio home">
            <Image src="/logo-black.png" alt="Hontrio" width={772} height={106} className="h-4 w-auto" />
          </Link>
          <nav aria-label="Footer" className="flex items-center gap-5 text-sm font-medium text-neutral-600">
            <a href={`mailto:${SUPPORT_EMAIL}`} className="transition-colors hover:text-ink">
              {SUPPORT_EMAIL}
            </a>
            <Link href="/terms" className="transition-colors hover:text-ink">
              Terms
            </Link>
            <Link href="/privacy" className="transition-colors hover:text-ink">
              Privacy
            </Link>
          </nav>
        </div>
        <p className="mt-5 text-[13px] leading-relaxed text-neutral-400">
          © {new Date().getFullYear()} Hontrio, a service of {COMPANY.name}, Romania. Not affiliated with OpenAI. ChatGPT is a
          trademark of OpenAI.
        </p>
      </div>
    </footer>
  )
}
