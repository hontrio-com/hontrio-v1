-- ═══════════════════════════════════════════════════════════════════════
-- Hontrio — paginile de produse citite direct din index (29.11.2026)
-- Aplicată prin MCP.
--
-- La eSAFE.ro (44.139 de oferte), o pagină din Produse dura 0,3 s (0,6 s spre
-- ultimele pagini, peste 4 s cu memoria rece), iar una din produsele planului
-- 0,9 s. Fiecare pagină sorta tot catalogul: numele fără diacritice se calcula
-- pentru fiecare ofertă, iar lista sortată se scria pe disc, fiindcă era
-- folosită de două ori (pentru pagină și pentru total).
--
-- Acum:
-- 1. Două indexuri țin ofertele în ordinea paginilor: după nume (litere mici,
--    fără diacritice, comparate pe octeți) și după preț. Conțin și coloanele
--    filtrelor, deci o pagină se citește numai din index, oricât de departe ar
--    fi în listă, iar numele nu se mai calculează la fiecare cerere.
-- 2. Ofertele cu vânzări (puține) se ordonează separat și vin primele; restul
--    vin din index, în ordinea numelui (Produse) sau a prețului (planul).
-- 3. Cifrele filtrelor rapide vin dintr-o singură trecere prin index; fără
--    căutare, totalul listei este una dintre ele.
-- 4. Vânzările, comenzile din Google și cifrele reclamelor se citesc o dată și
--    se pun doar pe rândurile paginii.
-- 5. Căutarea folosește un index de trigrame (pg_trgm) și trece o singură dată
--    prin oferte: sub 0,1 s în loc de 2,7 s la eSAFE.
--
-- Rândurile sunt aceleași ca înainte, în aceeași ordine (verificat pe toate
-- magazinele, cu fiecare filtru, ordine și pagină). Două schimbări, ambele în
-- planul campaniilor: produsele fără vânzări cu același preț vin în ordinea
-- numelui, nu a ID-ului, iar căutarea găsește și după SKU, GTIN și ID, ca în
-- Produse. La 44.000 de oferte, prima pagină vine acum în 10–25 ms, ultima în
-- 30–45 ms, iar o căutare în 40–100 ms.
-- ═══════════════════════════════════════════════════════════════════════

-- 1. Ordinea paginilor. Expresia numelui este aceeași peste tot: planificatorul
--    folosește indexul doar dacă ORDER BY o scrie la fel.
CREATE INDEX IF NOT EXISTS commerce_offers_name_order_idx ON commerce_offers
  (store_id, (translate(lower(coalesce(title, '')), 'ăâîșşțţ', 'aaisstt') COLLATE "C"), (offer_id COLLATE "C"))
  INCLUDE (offer_id, title, available, google_status);

CREATE INDEX IF NOT EXISTS commerce_offers_price_order_idx ON commerce_offers
  (store_id, price DESC NULLS LAST, (translate(lower(coalesce(title, '')), 'ăâîșşțţ', 'aaisstt') COLLATE "C"), (offer_id COLLATE "C"))
  INCLUDE (offer_id, title, available, google_status, plan_reason);

-- Căutarea: câmpurile ofertei lipite cu un caracter de control între ele, într-un index de trigrame.
-- Căutarea „%text%” (likePattern scoate caracterele de control) găsește exact ofertele în care unul
-- dintre câmpuri conține textul, ca un OR pe câmpuri; la 44.000 de oferte, 20 ms în loc de 0,4 s.
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;
CREATE INDEX IF NOT EXISTS commerce_offers_search_idx ON commerce_offers USING gin ((
  coalesce(title, '') || E'\x01' || coalesce(product_name, '') || E'\x01' || coalesce(variant_title, '') || E'\x01' ||
  coalesce(sku, '') || E'\x01' || coalesce(gtin, '') || E'\x01' || coalesce(brand, '') || E'\x01' ||
  coalesce(category, '') || E'\x01' || coalesce(offer_id, '')) extensions.gin_trgm_ops);

-- 2. Pagina Produse. Aceeași semnătură și același răspuns ca în migrations/037.
--    plan_cache_mode: fiecare interogare se planifică cu valorile cererii, ca
--    filtrele nefolosite să dispară și pagina să vină din index.
CREATE OR REPLACE FUNCTION catalog_page(p_store_id uuid, p_since timestamptz, p_quick text, p_q text, p_sort text, p_offset integer, p_limit integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  v_limit  integer := greatest(1, least(coalesce(p_limit, 50), 100));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_sort   text    := CASE WHEN p_sort IS NULL OR p_sort = 'sales' THEN 'sales'
                           WHEN p_sort IN ('revenue', 'price') THEN p_sort ELSE 'name' END;
  v_out    boolean := p_quick IS NOT DISTINCT FROM 'out';
  v_issue  boolean := p_quick IS NOT DISTINCT FROM 'google_issue';
  v_counts jsonb;
  v_total  bigint;
  v_sales  jsonb;
  v_all    text[];
  v_top    text[]  := '{}';
  v_skip   jsonb   := '{}';
  v_ids    text[];
  v_have   integer;
BEGIN
  -- Cifrele filtrelor rapide, pe tot magazinul
  SELECT jsonb_build_object(
           'all', count(*),
           'out', count(*) FILTER (WHERE NOT o.available),
           'google_issue', count(*) FILTER (WHERE o.google_status IN ('disapproved', 'error', 'expirat', 'exclus')))
    INTO v_counts
    FROM commerce_offers o
   WHERE o.store_id = p_store_id;

  -- Vânzările de pe site din perioadă: {oferta: [bucăți, încasări, comenzi]}
  SELECT coalesce(jsonb_object_agg(s.offer_id, jsonb_build_array(s.units, s.revenue, s.orders)), '{}'::jsonb)
    INTO v_sales
    FROM commerce_offer_sales(p_store_id, p_since) s;

  IF p_q IS NOT NULL THEN
    -- Căutarea: o singură trecere prin oferte, iar ordinea se face doar între cele găsite
    SELECT coalesce(array_agg(x.offer_id ORDER BY x.k1 DESC NULLS LAST, x.k2 DESC NULLS LAST, x.k3 DESC NULLS LAST,
                                                 x.k4 DESC NULLS LAST, x.nk, x.oid), '{}')
      INTO v_all
      FROM (
        SELECT o.offer_id,
               CASE WHEN v_sort = 'price' THEN o.price END AS k1,
               CASE WHEN v_sort = 'revenue' THEN coalesce((v_sales -> o.offer_id ->> 1)::numeric, 0) END AS k2,
               CASE WHEN v_sort = 'sales' THEN coalesce((v_sales -> o.offer_id ->> 0)::numeric, 0) END AS k3,
               CASE WHEN v_sort = 'sales' THEN coalesce((v_sales -> o.offer_id ->> 1)::numeric, 0) END AS k4,
               translate(lower(coalesce(o.title, '')), 'ăâîșşțţ', 'aaisstt') COLLATE "C" AS nk,
               o.offer_id COLLATE "C" AS oid
          FROM commerce_offers o
         WHERE o.store_id = p_store_id
           AND (NOT v_out OR NOT o.available)
           AND (NOT v_issue OR o.google_status IN ('disapproved', 'error', 'expirat', 'exclus'))
           AND (coalesce(o.title, '') || E'\x01' || coalesce(o.product_name, '') || E'\x01' || coalesce(o.variant_title, '') || E'\x01' ||
                coalesce(o.sku, '') || E'\x01' || coalesce(o.gtin, '') || E'\x01' || coalesce(o.brand, '') || E'\x01' ||
                coalesce(o.category, '') || E'\x01' || coalesce(o.offer_id, '')) ILIKE p_q
      ) x;
    v_total := coalesce(array_length(v_all, 1), 0);
    v_ids := v_all[v_offset + 1 : v_offset + v_limit];
  ELSE
    -- Fără căutare, totalul listei este una dintre cifrele de mai sus
    v_total := (v_counts ->> CASE WHEN v_out THEN 'out' WHEN v_issue THEN 'google_issue' ELSE 'all' END)::bigint;

    -- După vânzări sau încasări: întâi ofertele vândute, ordonate între ele; restul urmează după nume
    IF v_sort IN ('sales', 'revenue') AND v_sales <> '{}'::jsonb THEN
      SELECT coalesce(array_agg(x.offer_id ORDER BY x.k1 DESC, x.k2 DESC, x.nk, x.oid), '{}')
        INTO v_top
        FROM (
          SELECT o.offer_id,
                 CASE WHEN v_sort = 'sales' THEN (e.value ->> 0)::numeric ELSE (e.value ->> 1)::numeric END AS k1,
                 CASE WHEN v_sort = 'sales' THEN (e.value ->> 1)::numeric ELSE 0 END AS k2,
                 translate(lower(coalesce(o.title, '')), 'ăâîșşțţ', 'aaisstt') COLLATE "C" AS nk,
                 o.offer_id COLLATE "C" AS oid
            FROM jsonb_each(v_sales) e
            JOIN commerce_offers o ON o.store_id = p_store_id AND o.offer_id = e.key
           WHERE (NOT v_out OR NOT o.available)
             AND (NOT v_issue OR o.google_status IN ('disapproved', 'error', 'expirat', 'exclus'))
        ) x
       WHERE x.k1 > 0 OR x.k2 > 0;
      SELECT coalesce(jsonb_object_agg(t.id, true), '{}'::jsonb) INTO v_skip FROM unnest(v_top) AS t(id);
    END IF;

    -- Pagina: partea ei din ofertele vândute, apoi restul din index
    v_ids := v_top[v_offset + 1 : v_offset + v_limit];
    v_have := coalesce(array_length(v_ids, 1), 0);
    IF v_have < v_limit THEN
      IF v_sort = 'price' THEN
        v_ids := v_ids || ARRAY(
          SELECT o.offer_id
            FROM commerce_offers o
           WHERE o.store_id = p_store_id
             AND (NOT v_out OR NOT o.available)
             AND (NOT v_issue OR o.google_status IN ('disapproved', 'error', 'expirat', 'exclus'))
           ORDER BY o.price DESC NULLS LAST, translate(lower(coalesce(o.title, '')), 'ăâîșşțţ', 'aaisstt') COLLATE "C", o.offer_id COLLATE "C"
           LIMIT v_limit OFFSET v_offset);
      ELSE
        v_ids := v_ids || ARRAY(
          SELECT o.offer_id
            FROM commerce_offers o
           WHERE o.store_id = p_store_id
             AND (NOT v_out OR NOT o.available)
             AND (NOT v_issue OR o.google_status IN ('disapproved', 'error', 'expirat', 'exclus'))
             AND NOT (v_skip ? o.offer_id)
           ORDER BY translate(lower(coalesce(o.title, '')), 'ăâîșşțţ', 'aaisstt') COLLATE "C", o.offer_id COLLATE "C"
           LIMIT v_limit - v_have OFFSET greatest(0, v_offset - coalesce(array_length(v_top, 1), 0)));
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'counts', v_counts,
    'total', v_total,
    'rows', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'offer_id', o.offer_id, 'external_product_id', o.external_product_id, 'item_group_id', o.item_group_id,
               'title', o.title, 'product_name', o.product_name, 'variant_title', o.variant_title, 'category', o.category,
               'url', o.url, 'image_url', o.image_url, 'price', o.price, 'compare_at_price', o.compare_at_price, 'currency', o.currency,
               'available', o.available, 'stock', o.stock, 'sku', o.sku, 'gtin', o.gtin, 'brand', o.brand,
               'google_status', o.google_status, 'synced_at', o.synced_at,
               'sales', jsonb_build_object(
                 'units', coalesce(v_sales -> o.offer_id -> 0, '0'::jsonb),
                 'revenue', coalesce(v_sales -> o.offer_id -> 1, '0'::jsonb),
                 'orders', coalesce(v_sales -> o.offer_id -> 2, '0'::jsonb)))
             ORDER BY i.n)
        FROM unnest(v_ids) WITH ORDINALITY AS i(offer_id, n)
        JOIN commerce_offers o ON o.store_id = p_store_id AND o.offer_id = i.offer_id
    ), '[]'::jsonb));
END
$$;

-- 3. O pagină din produsele planului (Campanii › Produse și editorul grupei). Aceeași semnătură și
--    același răspuns ca în migrations/037; ordinea: încasările din 90 de zile, prețul, numele.
CREATE OR REPLACE FUNCTION plan_offer_page(
  p_store_id uuid, p_since90 timestamptz, p_since30 timestamptz, p_day30 date,
  p_filter text, p_q text, p_rules jsonb, p_group uuid, p_preceding uuid[], p_offset integer, p_limit integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  v_limit  integer := greatest(1, least(coalesce(p_limit, 50), 100));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_rules  boolean := p_rules IS NOT NULL;
  v_pre    uuid[]  := coalesce(p_preceding, '{}'::uuid[]);
  v_inc    text[];
  v_exc    text[];
  v_cats   text[];
  v_brands text[];
  v_pmin   numeric;
  v_pmax   numeric;
  v_sale   boolean;
  v_total  bigint;
  v_sales  jsonb;
  v_all    text[];
  v_top    text[]  := '{}';
  v_skip   jsonb   := '{}';
  v_ids    text[];
  v_have   integer;
BEGIN
  -- Regulile grupei în lucru, ca assignGroups (lib/campaigns/groups.ts)
  v_inc    := coalesce(array(SELECT jsonb_array_elements_text(p_rules -> 'include')), '{}'::text[]);
  v_exc    := coalesce(array(SELECT jsonb_array_elements_text(p_rules -> 'exclude')), '{}'::text[]);
  v_cats   := coalesce(array(SELECT lower(btrim(x)) FROM jsonb_array_elements_text(p_rules -> 'categories') x), '{}'::text[]);
  v_brands := coalesce(array(SELECT lower(btrim(x)) FROM jsonb_array_elements_text(p_rules -> 'brands') x), '{}'::text[]);
  v_pmin   := CASE WHEN jsonb_typeof(p_rules -> 'price_min') = 'number' THEN (p_rules ->> 'price_min')::numeric END;
  v_pmax   := CASE WHEN jsonb_typeof(p_rules -> 'price_max') = 'number' THEN (p_rules ->> 'price_max')::numeric END;
  v_sale   := coalesce(p_rules ->> 'on_sale', 'false') = 'true';

  -- Vânzările de pe site din 90 de zile: {oferta: [bucăți, încasări, comenzi]}
  SELECT coalesce(jsonb_object_agg(s.offer_id, jsonb_build_array(s.units, s.revenue, s.orders)), '{}'::jsonb)
    INTO v_sales
    FROM commerce_offer_sales(p_store_id, p_since90) s;

  IF p_q IS NOT NULL OR p_filter = 'group' THEN
    -- Căutarea sau regulile grupei în lucru: o singură trecere prin oferte, ordinea doar între cele găsite
    SELECT coalesce(array_agg(x.offer_id ORDER BY x.rev DESC, x.price DESC, x.nk, x.oid), '{}')
      INTO v_all
      FROM (
        SELECT c.offer_id, coalesce((v_sales -> c.offer_id ->> 1)::numeric, 0) AS rev, c.price,
               translate(lower(coalesce(c.title, '')), 'ăâîșşțţ', 'aaisstt') COLLATE "C" AS nk,
               c.offer_id COLLATE "C" AS oid
          FROM commerce_offers c
         WHERE c.store_id = p_store_id AND c.plan_reason IS NOT NULL
           AND (p_q IS NULL
                OR (coalesce(c.title, '') || E'\x01' || coalesce(c.product_name, '') || E'\x01' || coalesce(c.variant_title, '') || E'\x01' ||
                    coalesce(c.sku, '') || E'\x01' || coalesce(c.gtin, '') || E'\x01' || coalesce(c.brand, '') || E'\x01' ||
                    coalesce(c.category, '') || E'\x01' || coalesce(c.offer_id, '')) ILIKE p_q)
           AND CASE p_filter
                 WHEN 'included' THEN c.plan_reason = 'included'
                 WHEN 'groups' THEN c.plan_reason = 'in_group'
                 WHEN 'excluded' THEN c.plan_reason NOT IN ('included', 'in_group')
                 WHEN 'group' THEN v_rules AND plan_rule_match(c.offer_id, c.category, c.brand, c.price, c.compare_at_price,
                                                               v_inc, v_exc, v_cats, v_brands, v_pmin, v_pmax, v_sale)
                                   AND NOT (c.plan_group IS NOT NULL AND c.plan_group = ANY (v_pre))
                 ELSE true END
      ) x;
    v_total := coalesce(array_length(v_all, 1), 0);
    v_ids := v_all[v_offset + 1 : v_offset + v_limit];
  ELSE
    -- O filă din Campanii sau tot planul: totalul vine din indexul motivelor
    SELECT count(*) INTO v_total
      FROM commerce_offers c
     WHERE c.store_id = p_store_id AND c.plan_reason IS NOT NULL
       AND CASE p_filter
             WHEN 'included' THEN c.plan_reason = 'included'
             WHEN 'groups' THEN c.plan_reason = 'in_group'
             WHEN 'excluded' THEN c.plan_reason NOT IN ('included', 'in_group')
             ELSE true END;

    -- Întâi produsele cu încasări, ordonate între ele; restul urmează după preț, din index
    IF v_sales <> '{}'::jsonb THEN
      SELECT coalesce(array_agg(x.offer_id ORDER BY x.rev DESC, x.price DESC, x.nk, x.oid), '{}')
        INTO v_top
        FROM (
          SELECT c.offer_id, (e.value ->> 1)::numeric AS rev, c.price,
                 translate(lower(coalesce(c.title, '')), 'ăâîșşțţ', 'aaisstt') COLLATE "C" AS nk,
                 c.offer_id COLLATE "C" AS oid
            FROM jsonb_each(v_sales) e
            JOIN commerce_offers c ON c.store_id = p_store_id AND c.offer_id = e.key
           WHERE c.plan_reason IS NOT NULL
             AND CASE p_filter
                   WHEN 'included' THEN c.plan_reason = 'included'
                   WHEN 'groups' THEN c.plan_reason = 'in_group'
                   WHEN 'excluded' THEN c.plan_reason NOT IN ('included', 'in_group')
                   ELSE true END
        ) x
       WHERE x.rev > 0;
      SELECT coalesce(jsonb_object_agg(t.id, true), '{}'::jsonb) INTO v_skip FROM unnest(v_top) AS t(id);
    END IF;

    v_ids := v_top[v_offset + 1 : v_offset + v_limit];
    v_have := coalesce(array_length(v_ids, 1), 0);
    IF v_have < v_limit THEN
      v_ids := v_ids || ARRAY(
        SELECT c.offer_id
          FROM commerce_offers c
         WHERE c.store_id = p_store_id AND c.plan_reason IS NOT NULL
           AND CASE p_filter
                 WHEN 'included' THEN c.plan_reason = 'included'
                 WHEN 'groups' THEN c.plan_reason = 'in_group'
                 WHEN 'excluded' THEN c.plan_reason NOT IN ('included', 'in_group')
                 ELSE true END
           AND NOT (v_skip ? c.offer_id)
         ORDER BY c.price DESC NULLS LAST, translate(lower(coalesce(c.title, '')), 'ăâîșşțţ', 'aaisstt') COLLATE "C", c.offer_id COLLATE "C"
         LIMIT v_limit - v_have OFFSET greatest(0, v_offset - coalesce(array_length(v_top, 1), 0)));
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'total', v_total,
    'rows', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'offer_id', c.offer_id, 'title', coalesce(nullif(c.product_name, ''), c.title), 'variant_title', c.variant_title,
               'image_url', c.image_url, 'category', nullif(btrim(c.category), ''), 'brand', nullif(btrim(c.brand), ''),
               'price', c.price, 'compare_at_price', c.compare_at_price, 'ads_mode', c.ads_mode,
               'reason', c.plan_reason,
               'group_id', CASE WHEN NOT v_rules THEN c.plan_group
                                WHEN w.wanted AND NOT w.taken THEN p_group
                                WHEN c.plan_group = p_group THEN NULL
                                ELSE c.plan_group END,
               'in_draft', v_rules AND w.wanted AND NOT w.taken,
               'item_id', nullif(btrim(c.plan_item_id), ''),
               'units', coalesce(v_sales -> c.offer_id -> 0, '0'::jsonb),
               'revenue', coalesce(v_sales -> c.offer_id -> 1, '0'::jsonb),
               'orders', coalesce(v_sales -> c.offer_id -> 2, '0'::jsonb),
               'google_orders', coalesce(g.orders, 0), 'google_revenue', coalesce(g.revenue, 0),
               'ads_cost', a.cost, 'ads_conversions', a.conversions, 'ads_value', a.conversions_value)
             ORDER BY i.n)
        FROM unnest(v_ids) WITH ORDINALITY AS i(offer_id, n)
        JOIN commerce_offers c ON c.store_id = p_store_id AND c.offer_id = i.offer_id
        CROSS JOIN LATERAL (
          SELECT v_rules AND plan_rule_match(c.offer_id, c.category, c.brand, c.price, c.compare_at_price,
                                             v_inc, v_exc, v_cats, v_brands, v_pmin, v_pmax, v_sale) AS wanted,
                 (c.plan_group IS NOT NULL AND c.plan_group = ANY (v_pre)) AS taken
        ) w
        LEFT JOIN commerce_offer_google_sales(p_store_id, p_since30) g ON g.offer_id = c.offer_id
        LEFT JOIN (SELECT lower(btrim(t.item_id)) AS item, t.cost, t.conversions, t.conversions_value
                     FROM ad_product_totals(p_store_id, p_day30) t) a ON a.item = lower(nullif(btrim(c.plan_item_id), ''))
    ), '[]'::jsonb));
END
$$;

-- Cheia anon ajunge în browser: funcțiile le cheamă numai serverul (service role)
REVOKE ALL ON FUNCTION catalog_page(uuid, timestamptz, text, text, text, integer, integer) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION plan_offer_page(uuid, timestamptz, timestamptz, date, text, text, jsonb, uuid, uuid[], integer, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION catalog_page(uuid, timestamptz, text, text, text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION plan_offer_page(uuid, timestamptz, timestamptz, date, text, text, jsonb, uuid, uuid[], integer, integer) TO service_role;
