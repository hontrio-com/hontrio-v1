// =============================================
// Etichetele echipei pe conturi (users.admin_tags): scurte, cu litere mici,
// fără semne, cel mult 10 pe cont. Fără server (se folosește și în pagini).
// =============================================

export const MAX_TAGS = 10

/** O etichetă curată: litere mici, cifre, liniuță și spațiu, cel mult 24 de caractere. */
export function cleanTag(raw: unknown): string {
  return String(raw ?? '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N} -]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 24)
}

/** Lista finală: curățate, fără dubluri, cel mult MAX_TAGS. */
export function cleanTags(raw: unknown): string[] {
  return [...new Set((Array.isArray(raw) ? raw : []).map(cleanTag).filter(Boolean))].slice(0, MAX_TAGS)
}
