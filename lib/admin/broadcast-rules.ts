import { COMMERCE_PLATFORMS } from '@/lib/commerce/platforms'
import type { Locale } from '@/lib/i18n/config'

// =============================================
// Regulile anunțurilor, fără server (se testează direct): publicul ales și
// textul în limba fiecăruia. Trimiterea stă în lib/admin/broadcasts.ts.
// =============================================

export const SEGMENTS = ['all', 'store', 'no_store', 'google', 'campaigns', 'admins'] as const
export type Segment = typeof SEGMENTS[number]
export type Audience = { segment: Segment; platforms: string[]; locale: 'all' | Locale }
export type Recipient = { id: string; email: string; locale: Locale; emails: boolean }

export type BroadcastRow = {
  id: string; kind: string; title_ro: string; message_ro: string; title_en: string | null; message_en: string | null
  audience: Audience; send_email: boolean; status: string; scheduled_at: string | null; sent_at: string | null
  recipients: number; emails_sent: number; created_by_email: string | null; created_at: string
}

/** Publicul, din ce trimite pagina (orice altceva devine „toți”). */
export function parseAudience(value: unknown): Audience {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const segment = (SEGMENTS as readonly string[]).includes(String(v.segment)) ? v.segment as Segment : 'all'
  const platforms = Array.isArray(v.platforms) ? v.platforms.map(String).filter(p => (COMMERCE_PLATFORMS as readonly string[]).includes(p)) : []
  const locale = v.locale === 'ro' || v.locale === 'en' ? v.locale : 'all'
  return { segment, platforms, locale }
}

/** Textul pentru o limbă: engleza, dacă există, pentru cine folosește platforma în engleză. */
export function textFor(b: Pick<BroadcastRow, 'title_ro' | 'message_ro' | 'title_en' | 'message_en'>, locale: Locale) {
  return locale === 'en' && b.title_en && b.message_en ? { title: b.title_en, message: b.message_en } : { title: b.title_ro, message: b.message_ro }
}
