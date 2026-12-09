-- ════════════════════════════════════════════════════════════════════════
-- Hontrio — arborele de produse pe branduri (10.12.2026). Aplicată prin MCP.
--
-- O grupă care cere branduri întregi („toate produsele ARDON”) avea în Google
-- câte un nod pe produs: 7.635 de operații la lansare, din cele 15.000 pe zi
-- pe care Google le dă tuturor magazinelor la un loc. Acum campania ei filtrează
-- după brand, cu excepțiile pe ID sub brand (câteva zeci de noduri), iar
-- campania principală lasă afară brandurile acestor grupe la fel.
--
-- ad_campaigns.listing_key ține cheia arborelui pe branduri pus în Google
-- (brandurile, partea campaniei, produsele străine). Pilotul compară cheia și
-- listele salvate și nu citește nimic din Google cât timp nimic nu s-a schimbat.
-- null = arbore pe listă de ID-uri (ca până acum).
--
-- Doar adaugă o coloană: codul de dinainte nu o citește.
-- ════════════════════════════════════════════════════════════════════════

alter table public.ad_campaigns add column if not exists listing_key text;
