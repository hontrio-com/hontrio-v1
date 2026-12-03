import type { MetadataRoute } from 'next'
import { SITE_URL } from '@/lib/site'

// Everything is public except the page after payment.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: '/thanks' }],
    sitemap: `${SITE_URL}/sitemap.xml`,
  }
}
