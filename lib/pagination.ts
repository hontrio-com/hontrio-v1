// =============================================
// Ce numere de pagină arată paginația listelor (components/app/pagination.tsx):
// prima și ultima pagină, cea de acum cu vecinele ei și „…” unde lipsesc
// pagini. Rândul are mereu același număr de locuri (7 cu o vecină de fiecare
// parte), ca butoanele să nu sară când omul trece de la o pagină la alta.
// =============================================

export type PageItem = number | 'gap-start' | 'gap-end'

export function pageItems(page: number, pages: number, siblings = 1): PageItem[] {
  const range = (a: number, b: number) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i)
  if (pages < 1) return []
  if (pages <= siblings * 2 + 5) return range(1, pages)
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pages)
  const start = Math.max(Math.min(p - siblings, pages - siblings * 2 - 2), 3)
  const end = Math.min(Math.max(p + siblings, siblings * 2 + 3), pages - 2)
  return [1, start > 3 ? 'gap-start' : 2, ...range(start, end), end < pages - 2 ? 'gap-end' : pages - 1, pages]
}
