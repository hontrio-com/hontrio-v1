// =============================================
// Fișierele CSV din panoul de administrare (de deschis în Excel): punct și
// virgulă între coloane (Excel în română), ghilimele unde trebuie și semnul de
// la început (BOM), ca diacriticele să se vadă bine. Fără server.
// =============================================

/** O celulă: între ghilimele dacă are punct și virgulă, ghilimele sau rând nou; formulele nu pornesc. */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  // O celulă care începe cu = + - @ ar fi citită de Excel ca formulă
  if (/^[=+\-@]/.test(text)) text = `'${text}`
  return /[;"\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function toCsv(rows: unknown[][]): string {
  return `\uFEFF${rows.map(r => r.map(csvCell).join(';')).join('\r\n')}\r\n`
}

/** Descarcă textul ca fișier (în browser). */
export function downloadCsv(filename: string, csv: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
