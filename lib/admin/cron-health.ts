// =============================================
// Bătaia unui cron care trece prin magazine (cron_heartbeats.ok), fără
// dependențe: o citește verificarea de sănătate din Admin.
//
// Bătaia spunea „în regulă” orice s-ar fi întâmplat cu magazinele, deci un cron
// în care toate trecerile picau rămânea verde. Un singur magazin picat nu spune
// însă nimic despre cron (eroarea lui stă pe magazin și în erori), iar o alertă
// critică pentru el ar fi falsă: e nevoie de cel puțin două magazine încercate,
// toate picate.
// =============================================

export function cronHealth(
  notes: string[],
  failed: (note: string) => boolean,
  skipped: (note: string) => boolean = () => false,
): { ok: boolean; summary: string } {
  const tried = notes.filter(n => !skipped(n))
  const bad = tried.filter(failed).length
  return {
    ok: !(tried.length >= 2 && bad === tried.length),
    // i18n-ignore: rezumat tehnic pentru jurnalul cronului
    summary: `${notes.length} magazine${bad ? `, ${bad} eșuate` : ''}`,
  }
}
