-- =============================================
-- Cheile de la care încep paginile catalogului unui magazin.
--
-- Catalogul întreg (planul, sincronizarea Merchant) se citea în pagini de
-- câte 1.000 de oferte cu OFFSET: pagina a 45-a a unui catalog de 44.000
-- trecea întâi prin toate cele de dinainte (4 s, față de 0,1 s), iar o
-- citire întreagă ținea baza ocupată zeci de secunde. Acum paginile se
-- citesc pe chei (offer_id > ultima cheie citită), direct din index. Cheile
-- de început vin toate dintr-o cerere, deci paginile se pot citi deodată.
--
-- Întoarce fiecare a `p_every`-a cheie, în ordinea offer_id: pagina i
-- este intervalul (cheia i-1, cheia i], ultima pagină începe după ultima cheie.
-- =============================================

CREATE OR REPLACE FUNCTION offer_page_bounds(p_store_id uuid, p_every integer)
RETURNS text[]
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT coalesce(array_agg(t.offer_id ORDER BY t.rn), '{}')
    FROM (SELECT o.offer_id, row_number() OVER (ORDER BY o.offer_id) AS rn
            FROM commerce_offers o
           WHERE o.store_id = p_store_id) t
   WHERE t.rn % greatest(coalesce(p_every, 1000), 1) = 0
$$;

REVOKE ALL ON FUNCTION offer_page_bounds(uuid, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION offer_page_bounds(uuid, integer) TO service_role;
