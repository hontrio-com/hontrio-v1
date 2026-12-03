import type { Metadata, Viewport } from 'next'
import { Geist, Geist_Mono } from 'next/font/google'
import { SITE_URL, STRIP_KEY } from '@/lib/site'
import './globals.css'

const geist = Geist({ subsets: ['latin'], variable: '--font-geist-sans', display: 'swap' })
const geistMono = Geist_Mono({ subsets: ['latin'], variable: '--font-geist-mono', display: 'swap' })

const TITLE = 'ChatGPT Business Hub setup for online stores | Hontrio'
const DESCRIPTION =
  'We get your online store into ChatGPT Business Hub: a verified business profile and your full product catalog, set up for you and handed over.'

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: TITLE, template: '%s | Hontrio' },
  description: DESCRIPTION,
  openGraph: { type: 'website', siteName: 'Hontrio', locale: 'en_US', title: TITLE, description: DESCRIPTION },
  twitter: { card: 'summary_large_image', title: TITLE, description: DESCRIPTION },
  robots: { index: true, follow: true },
}

export const viewport: Viewport = {
  themeColor: '#ffffff',
}

// Runs before the page paints: a visitor who closed the announcement strip does not see it flash back
const stripScript = `try{if(localStorage.getItem('${STRIP_KEY}')==='1')document.documentElement.dataset.strip='off'}catch(e){}`

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geist.variable} ${geistMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: stripScript }} />
      </head>
      {/* Browser extensions (ColorZilla, Grammarly...) add attributes to <body> before React loads */}
      <body className="font-sans antialiased" suppressHydrationWarning>
        {children}
      </body>
    </html>
  )
}
