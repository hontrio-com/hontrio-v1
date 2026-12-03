// Shared by the server layout and the client header (a 'use client' file cannot hand plain values to the server).

/** The page sections in the header, in page order. */
export const NAV = [
  { id: 'how', label: 'How it works' },
  { id: 'included', label: 'What’s included' },
  { id: 'pricing', label: 'Pricing' },
  { id: 'faq', label: 'FAQ' },
] as const

/** Where every "Get started" button leads: the price card (from any page). */
export const START_HREF = '/#pricing'

/** The Stripe Payment Link behind the price card's button ($499, 3 questions, limited to 36 payments). Empty: the button stays on the card. */
export const CHECKOUT_URL = 'https://buy.stripe.com/28EbJ27LIaDU4iBesp6Vq00'

/** localStorage key for the announcement strip. Change it with the announcement, so a new one shows to everyone. */
export const STRIP_KEY = 'hub_strip_business_hub_open'

/**
 * The launch price: 30 days from December 3, 2026, until the end of January 2, 2027
 * (Pacific time, so it holds across the US). After that the launch messages disappear by
 * themselves; the price must then actually go up, or the "30 days" would not be true.
 */
export const LAUNCH_ENDS_AT = '2027-01-02T23:59:59-08:00'

/** Setup spots still open. Update it whenever a store buys, so the number stays true. */
export const SPOTS_LEFT = 36

/** Where the site lives. Used for links, the sitemap and the preview image. */
export const SITE_URL = 'https://gpt.hontrio.com'

/** Who runs the site (the same details as on hontrio.com's legal pages). */
export const COMPANY = {
  name: 'VOID SFT GAMES SRL',
  taxId: '43474393',
  registration: 'J18/1054/2020',
  address: 'Str. Progresului 2, Bl. A29, Sc. 2, Et. 2, Ap. 10, Sat Mătăsari, Gorj County 217295, Romania',
}

export const SUPPORT_EMAIL = 'support@hontrio.com'
export const PRIVACY_EMAIL = 'privacy@hontrio.com'
