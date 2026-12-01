import { PLATFORM_NAMES, type CommercePlatform } from '@/lib/commerce/platforms'
import { cn } from '@/lib/utils'

// =============================================
// Logo-urile oficiale ale platformelor de magazin (din public/site/logos), la
// aceeași mărime vizuală: cele lungi, cu numele scris în logo, mai joase.
// =============================================

const LOGOS: Record<CommercePlatform, { src: string; wordmark: boolean; height: number }> = {
  edinio: { src: '/site/logos/edinio.svg', wordmark: true, height: 22 },
  woocommerce: { src: '/site/logos/woocommerce.svg', wordmark: false, height: 22 },
  shopify: { src: '/site/logos/shopify.svg', wordmark: false, height: 28 },
  gomag: { src: '/site/logos/gomag.png', wordmark: true, height: 22 },
  merchantpro: { src: '/site/logos/merchantpro.png', wordmark: true, height: 13 },
  opencart: { src: '/site/logos/opencart.png', wordmark: false, height: 28 },
}

// Simbolul fiecărei platforme, fără nume (Gomag și MerchantPro: decupat din logo-ul oficial)
const MARKS: Record<CommercePlatform, string> = {
  edinio: '/site/logos/edinio-icon.svg',
  woocommerce: '/site/logos/woocommerce.svg',
  shopify: '/site/logos/shopify.svg',
  gomag: '/site/logos/gomag-icon.png',
  merchantpro: '/site/logos/merchantpro-icon.png',
  opencart: '/site/logos/opencart.png',
}

/** Simbolul platformei, pentru locurile mici (capul unei ferestre, al unui card). */
export function PlatformMark({ platform, className }: { platform: CommercePlatform; className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={MARKS[platform]} alt="" className={cn('size-5 object-contain', className)} />
}

/** Logo-urile Google Ads și Merchant Center. */
export function GoogleProductLogo({ product, className }: { product: 'ads' | 'merchant'; className?: string }) {
  const src = product === 'ads' ? '/site/logos/google-ads.svg' : '/site/logos/google-merchant-center.svg'
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" className={cn('w-auto object-contain', className)} />
}

/**
 * Logo-ul platformei; cu `named`, și numele alături când logo-ul nu-l are deja.
 * `scale` le mărește sau le micșorează pe toate la fel.
 */
export function PlatformLogo({ platform, named = false, scale = 1, className, nameClassName }: {
  platform: CommercePlatform; named?: boolean; scale?: number; className?: string; nameClassName?: string
}) {
  const logo = LOGOS[platform]
  const name = PLATFORM_NAMES[platform]
  const withName = named && !logo.wordmark
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-2', className)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={logo.src} alt={withName ? '' : name} style={{ height: Math.round(logo.height * scale) }} className="w-auto max-w-full shrink-0 object-contain" />
      {withName && <span className={cn('truncate font-semibold', nameClassName)}>{name}</span>}
    </span>
  )
}
