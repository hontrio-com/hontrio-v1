import type { TFunction } from '@/lib/i18n/translate'

// =============================================
// „Sincronizează acum” citește magazinul și, apoi, Merchant Center: starea
// produselor la Google vine din Merchant Center, nu din magazin, iar omul care
// apasă butonul le așteaptă pe amândouă. Aici, ce spune serverul despre a doua
// citire (POST /api/stores/[id]/sync, câmpul `google`) și propoziția arătată omului.
// =============================================

/**
 * Citirea Merchant Center de după sincronizarea magazinului: `synced` = lista întreagă; `partial` = tăiată de
 * timp (restul vine la trecerea zilnică); `failed` = nu a reușit; null = nu s-a făcut (fără cont Google sau
 * Merchant Center, prea curând după ultima citire, fără timp).
 */
export type GoogleRead = 'synced' | 'partial' | 'failed' | null

/** Mesajul sincronizării, cu propoziția despre stările de la Google. O citire sărită sau tăiată de timp nu adaugă nimic. */
export function withGoogleNote(t: TFunction, text: string, google: unknown): string {
  if (google === 'synced') return `${text} ${t('catalog.sync_google_done')}`
  if (google === 'failed') return `${text} ${t('catalog.sync_google_failed')}`
  return text
}
