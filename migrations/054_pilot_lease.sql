-- ═══════════════════════════════════════════════════════════════════════
-- Hontrio — o singură trecere a pilotului pe magazin (05.12.2026). Aplicată prin MCP.
--
-- Cronul de la fiecare oră și butonul „rulează pilotul” din Admin puteau porni
-- pe același magazin în același minut: două opriri de siguranță (două e-mailuri)
-- și doi arbori de produse refăcuți unul peste altul. Trecerea își rezervă acum
-- magazinul în această coloană (lib/ads/autopilot.ts, claimStore) și o golește
-- la sfârșit; o rezervare rămasă de la o trecere moartă expiră după 6 minute.
-- Compatibilă cu codul de dinainte: o coloană nouă, pe care el n-o citește.
-- ═══════════════════════════════════════════════════════════════════════

ALTER TABLE stores ADD COLUMN IF NOT EXISTS ads_pass_started_at timestamptz;
