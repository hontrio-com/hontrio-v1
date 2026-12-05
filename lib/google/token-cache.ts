// =============================================
// Access tokenurile Google ținute minte în memoria instanței, câte unul de utilizator.
// Fișier fără dependențe: îl folosesc și clienții API (lib/google/ads.ts,
// lib/merchant/api.ts), care uită tokenul când Google îl refuză.
// =============================================

/**
 * `grant` = refresh tokenul (criptat) din care a ieșit tokenul. După o reconectare sau o deconectare făcută pe
 * altă instanță a serverului, tokenul ținut minte aici nu mai este bun, iar Google l-ar refuza cu 401.
 */
export const tokenCache = new Map<string, { token: string; expiresAt: number; grant: string }>()

/** Google a refuzat tokenul (401): nu mai este dat nimănui, iar cererea următoare ia altul. */
export function forgetAccessToken(token: string) {
  for (const [userId, entry] of tokenCache) if (entry.token === token) tokenCache.delete(userId)
}
