-- ═══════════════════════════════════════════════════════════════════════
-- Hontrio — sincronizarea scrie doar ce s-a schimbat (01.12.2026)
-- Aplicată prin MCP.
--
-- Până acum, fiecare trecere rescria tot ce citea din magazin, iar trecerea
-- completă de zi rescria tot catalogul (la eSAFE, 44.139 de oferte pe zi, plus
-- toate comenzile). Fiecare rescriere lasă în urmă un rând vechi și intrări noi
-- în toate indexurile: indexurile paginilor de produse s-au dublat în două zile.
--
-- Acum:
-- 1. commerce_write_offers / commerce_write_orders primesc rândurile citite și
--    scriu doar ce este nou sau diferit. Un rând neschimbat nu se atinge deloc.
--    Data citirii (synced_at) și data din magazin (source_updated_at) nu se
--    compară: se schimbă la fiecare citire, fără ca produsul să se schimbe.
-- 2. Ofertele unui produs citit acum care n-au mai venit (variantă scoasă,
--    produs stins) se șterg în aceeași cerere.
-- 3. Ștergerile de la finalul trecerii complete nu se mai află după data
--    citirii (rândurile neschimbate nu mai primesc una nouă), ci după
--    commerce_sync_seen: ce s-a văzut în trecere. Tabelul este UNLOGGED (nu
--    scrie în jurnalul bazei): o trecere pierdută la o repornire se reia.
-- 4. stores.data_changed_at spune când s-au schimbat ultima dată datele
--    magazinului, ca planul campaniilor să se recalculeze doar atunci.
-- 5. Starea Google pusă de Merchant Center nu mai e ștearsă de sincronizare:
--    o platformă care nu o trimite (tot în afară de Edinio) o lasă cum era.
-- 6. commerce_set_merchant_data scrie doar ofertele la care s-a schimbat ceva.
-- ═══════════════════════════════════════════════════════════════════════

ALTER TABLE stores ADD COLUMN IF NOT EXISTS data_changed_at timestamptz;
-- Câte verificări la rând n-au găsit nimic nou: magazinul liniștit e întrebat mai rar
ALTER TABLE stores ADD COLUMN IF NOT EXISTS sync_idle smallint NOT NULL DEFAULT 0;
-- Ultima recitire completă a comenzilor (o dată pe săptămână; în rest, doar cele modificate)
ALTER TABLE stores ADD COLUMN IF NOT EXISTS orders_full_sync_at timestamptz;

CREATE UNLOGGED TABLE IF NOT EXISTS commerce_sync_seen (
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('offer', 'order')),
  item_id text NOT NULL,
  PRIMARY KEY (store_id, kind, item_id)
);
ALTER TABLE commerce_sync_seen ENABLE ROW LEVEL SECURITY;

-- ─── 1. Ofertele ─────────────────────────────────────────────────────────
-- p_rows: rândurile OfferRow ca JSON. O cheie google_status lipsă = platforma
-- nu știe starea (o pune Merchant Center), deci rămâne cea știută.
-- p_units + p_unit_column: produsele citite acum; ofertele lor care nu sunt în
-- p_rows nu mai există. p_track: rândurile se notează ca văzute în trecerea completă.
CREATE OR REPLACE FUNCTION commerce_write_offers(
  p_store_id uuid, p_rows jsonb, p_unit_column text DEFAULT NULL, p_units text[] DEFAULT NULL, p_track boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_written integer := 0;
  v_inserted integer := 0;
  v_deleted integer := 0;
  v_ids text[];
BEGIN
  WITH incoming AS (
    SELECT DISTINCT ON (e->>'offer_id')
      e->>'offer_id' AS offer_id,
      (e->>'user_id')::uuid AS user_id,
      e->>'external_product_id' AS external_product_id,
      e->>'item_group_id' AS item_group_id,
      e->>'title' AS title,
      e->>'product_name' AS product_name,
      e->>'variant_title' AS variant_title,
      e->>'category' AS category,
      e->>'url' AS url,
      e->>'image_url' AS image_url,
      (e->>'price')::numeric AS price,
      (e->>'compare_at_price')::numeric AS compare_at_price,
      e->>'currency' AS currency,
      (e->>'available')::boolean AS available,
      round((e->>'stock')::numeric)::integer AS stock,
      e->>'sku' AS sku,
      e->>'gtin' AS gtin,
      e->>'mpn' AS mpn,
      e->>'brand' AS brand,
      CASE WHEN jsonb_typeof(e->'custom_labels') = 'object' THEN e->'custom_labels' ELSE '{}'::jsonb END AS custom_labels,
      e ? 'google_status' AS has_google,
      e->>'google_status' AS google_status,
      (e->>'source_updated_at')::timestamptz AS source_updated_at,
      coalesce((e->>'synced_at')::timestamptz, now()) AS synced_at
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS x(e, n)
    ORDER BY e->>'offer_id', n DESC
  ), changed AS (
    SELECT i.*, CASE WHEN i.has_google THEN i.google_status ELSE o.google_status END AS google_final
    FROM incoming i
    LEFT JOIN commerce_offers o ON o.store_id = p_store_id AND o.offer_id = i.offer_id
    WHERE o.id IS NULL
       OR (o.user_id, o.external_product_id, o.item_group_id, o.title, o.product_name, o.variant_title, o.category,
           o.url, o.image_url, o.price, o.compare_at_price, o.currency, o.available, o.stock, o.sku, o.gtin, o.mpn,
           o.brand, o.custom_labels)
          IS DISTINCT FROM
          (i.user_id, i.external_product_id, i.item_group_id, i.title, i.product_name, i.variant_title, i.category,
           i.url, i.image_url, i.price, i.compare_at_price, i.currency, i.available, i.stock, i.sku, i.gtin, i.mpn,
           i.brand, i.custom_labels)
       OR (i.has_google AND o.google_status IS DISTINCT FROM i.google_status)
  ), written AS (
    INSERT INTO commerce_offers (store_id, user_id, offer_id, external_product_id, item_group_id, title, product_name,
      variant_title, category, url, image_url, price, compare_at_price, currency, available, stock, sku, gtin, mpn, brand,
      custom_labels, google_status, source_updated_at, synced_at)
    SELECT p_store_id, user_id, offer_id, external_product_id, item_group_id, title, product_name,
      variant_title, category, url, image_url, price, compare_at_price, currency, available, stock, sku, gtin, mpn, brand,
      custom_labels, google_final, source_updated_at, synced_at
    FROM changed
    ON CONFLICT (store_id, offer_id) DO UPDATE SET
      user_id = excluded.user_id, external_product_id = excluded.external_product_id, item_group_id = excluded.item_group_id,
      title = excluded.title, product_name = excluded.product_name, variant_title = excluded.variant_title,
      category = excluded.category, url = excluded.url, image_url = excluded.image_url, price = excluded.price,
      compare_at_price = excluded.compare_at_price, currency = excluded.currency, available = excluded.available,
      stock = excluded.stock, sku = excluded.sku, gtin = excluded.gtin, mpn = excluded.mpn, brand = excluded.brand,
      custom_labels = excluded.custom_labels, google_status = excluded.google_status,
      source_updated_at = excluded.source_updated_at, synced_at = excluded.synced_at
    RETURNING (xmax = 0) AS inserted
  )
  SELECT count(*), count(*) FILTER (WHERE inserted) INTO v_written, v_inserted FROM written;

  IF p_units IS NOT NULL AND cardinality(p_units) > 0 THEN
    v_ids := ARRAY(SELECT DISTINCT e->>'offer_id' FROM jsonb_array_elements(p_rows) e);
    IF p_unit_column = 'external_product_id' THEN
      DELETE FROM commerce_offers
      WHERE store_id = p_store_id AND external_product_id = ANY(p_units) AND NOT (offer_id = ANY(v_ids));
    ELSIF p_unit_column = 'offer_id' THEN
      DELETE FROM commerce_offers
      WHERE store_id = p_store_id AND offer_id = ANY(p_units) AND NOT (offer_id = ANY(v_ids));
    ELSE
      RAISE EXCEPTION 'commerce_write_offers: coloana % nu este una a produsului', p_unit_column;
    END IF;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
  END IF;

  IF p_track THEN
    INSERT INTO commerce_sync_seen (store_id, kind, item_id)
    SELECT DISTINCT p_store_id, 'offer', e->>'offer_id' FROM jsonb_array_elements(p_rows) e
    ON CONFLICT DO NOTHING;
  END IF;

  IF v_written > 0 OR v_deleted > 0 THEN
    UPDATE stores SET data_changed_at = now() WHERE id = p_store_id;
  END IF;
  RETURN jsonb_build_object('written', v_written, 'inserted', v_inserted, 'deleted', v_deleted);
END
$$;

-- ─── 2. Comenzile, cu liniile lor ────────────────────────────────────────
-- p_orders: rândurile OrderRow (o cheie country lipsă = țara știută rămâne).
-- p_lines: liniile, cu external_order_id în loc de order_id. Pozițiile care nu
-- mai vin la o comandă citită acum au fost scoase din ea.
-- p_drop: comenzile care nu mai sunt comenzi (ciorne, plăți neterminate, teste).
-- ⚠ O ofertă știută nu se pierde: aceeași linie (aceeași poziție, același produs,
-- același nume) venită fără ofertă o păstrează pe cea de dinainte.
CREATE OR REPLACE FUNCTION commerce_write_orders(
  p_store_id uuid, p_orders jsonb, p_lines jsonb DEFAULT '[]'::jsonb, p_drop text[] DEFAULT NULL, p_track boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_written integer := 0;
  v_inserted integer := 0;
  v_lines integer := 0;
  v_removed integer := 0;
  v_deleted integer := 0;
  v_external text[];
BEGIN
  IF p_drop IS NOT NULL AND cardinality(p_drop) > 0 THEN
    DELETE FROM commerce_orders WHERE store_id = p_store_id AND external_id = ANY(p_drop);
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
  END IF;

  WITH incoming AS (
    SELECT DISTINCT ON (e->>'external_id')
      e->>'external_id' AS external_id,
      (e->>'user_id')::uuid AS user_id,
      e->>'order_number' AS order_number,
      (e->>'placed_at')::timestamptz AS placed_at,
      (e->>'source_updated_at')::timestamptz AS source_updated_at,
      e->>'status' AS status,
      e->>'state' AS state,
      e->>'payment_status' AS payment_status,
      e->>'payment_method' AS payment_method,
      coalesce(e->>'channel', 'store') AS channel,
      e->>'currency' AS currency,
      coalesce((e->>'subtotal')::numeric, 0) AS subtotal,
      coalesce((e->>'shipping')::numeric, 0) AS shipping,
      coalesce((e->>'discount')::numeric, 0) AS discount,
      coalesce((e->>'fees')::numeric, 0) AS fees,
      coalesce((e->>'tax')::numeric, 0) AS tax,
      coalesce((e->>'total')::numeric, 0) AS total,
      e->>'discount_code' AS discount_code,
      e ? 'country' AS has_country,
      e->>'country' AS country,
      e->>'gclid' AS gclid,
      e->>'utm_source' AS utm_source,
      e->>'utm_medium' AS utm_medium,
      e->>'utm_campaign' AS utm_campaign,
      CASE WHEN jsonb_typeof(e->'attribution') = 'object' THEN e->'attribution' ELSE '{}'::jsonb END AS attribution,
      coalesce((e->>'synced_at')::timestamptz, now()) AS synced_at
    FROM jsonb_array_elements(p_orders) WITH ORDINALITY AS x(e, n)
    ORDER BY e->>'external_id', n DESC
  ), changed AS (
    SELECT i.*, CASE WHEN i.has_country THEN i.country ELSE o.country END AS country_final
    FROM incoming i
    LEFT JOIN commerce_orders o ON o.store_id = p_store_id AND o.external_id = i.external_id
    WHERE o.id IS NULL
       OR (o.user_id, o.order_number, o.placed_at, o.status, o.state, o.payment_status, o.payment_method, o.channel,
           o.currency, o.subtotal, o.shipping, o.discount, o.fees, o.tax, o.total, o.discount_code, o.gclid,
           o.utm_source, o.utm_medium, o.utm_campaign, o.attribution)
          IS DISTINCT FROM
          (i.user_id, i.order_number, i.placed_at, i.status, i.state, i.payment_status, i.payment_method, i.channel,
           i.currency, i.subtotal, i.shipping, i.discount, i.fees, i.tax, i.total, i.discount_code, i.gclid,
           i.utm_source, i.utm_medium, i.utm_campaign, i.attribution)
       OR (i.has_country AND o.country IS DISTINCT FROM i.country)
  ), written AS (
    INSERT INTO commerce_orders (store_id, user_id, external_id, order_number, placed_at, source_updated_at, status, state,
      payment_status, payment_method, channel, currency, subtotal, shipping, discount, fees, tax, total, discount_code,
      country, gclid, utm_source, utm_medium, utm_campaign, attribution, synced_at)
    SELECT p_store_id, user_id, external_id, order_number, placed_at, source_updated_at, status, state,
      payment_status, payment_method, channel, currency, subtotal, shipping, discount, fees, tax, total, discount_code,
      country_final, gclid, utm_source, utm_medium, utm_campaign, attribution, synced_at
    FROM changed
    ON CONFLICT (store_id, external_id) DO UPDATE SET
      user_id = excluded.user_id, order_number = excluded.order_number, placed_at = excluded.placed_at,
      source_updated_at = excluded.source_updated_at, status = excluded.status, state = excluded.state,
      payment_status = excluded.payment_status, payment_method = excluded.payment_method, channel = excluded.channel,
      currency = excluded.currency, subtotal = excluded.subtotal, shipping = excluded.shipping,
      discount = excluded.discount, fees = excluded.fees, tax = excluded.tax, total = excluded.total,
      discount_code = excluded.discount_code, country = excluded.country, gclid = excluded.gclid,
      utm_source = excluded.utm_source, utm_medium = excluded.utm_medium, utm_campaign = excluded.utm_campaign,
      attribution = excluded.attribution, synced_at = excluded.synced_at
    RETURNING (xmax = 0) AS inserted
  )
  SELECT count(*), count(*) FILTER (WHERE inserted) INTO v_written, v_inserted FROM written;

  v_external := ARRAY(SELECT DISTINCT e->>'external_id' FROM jsonb_array_elements(p_orders) e);

  -- Liniile: doar cele noi sau schimbate
  WITH ids AS (
    SELECT o.id, o.external_id FROM commerce_orders o
    WHERE o.store_id = p_store_id AND o.external_id = ANY(v_external)
  ), incoming AS (
    SELECT DISTINCT ON (ids.id, (e->>'position')::integer)
      ids.id AS order_id,
      (e->>'position')::integer AS position,
      e->>'external_product_id' AS external_product_id,
      e->>'offer_id' AS offer_id,
      e->>'name' AS name,
      e->>'variant_title' AS variant_title,
      coalesce((e->>'quantity')::numeric, 0) AS quantity,
      coalesce((e->>'unit_price')::numeric, 0) AS unit_price,
      coalesce((e->>'is_extra')::boolean, false) AS is_extra,
      coalesce((e->>'synced_at')::timestamptz, now()) AS synced_at
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS x(e, n)
    JOIN ids ON ids.external_id = e->>'external_order_id'
    ORDER BY ids.id, (e->>'position')::integer, n DESC
  ), resolved AS (
    SELECT i.*,
      coalesce(i.offer_id, CASE WHEN l.external_product_id IS NOT DISTINCT FROM i.external_product_id AND l.name = i.name THEN l.offer_id END) AS offer_final,
      l.id AS line_id,
      (l.external_product_id, l.offer_id, l.name, l.variant_title, l.quantity, l.unit_price, l.is_extra) AS before
    FROM incoming i
    LEFT JOIN commerce_order_lines l ON l.order_id = i.order_id AND l.position = i.position
  ), written AS (
    INSERT INTO commerce_order_lines (order_id, store_id, position, external_product_id, offer_id, name, variant_title,
      quantity, unit_price, is_extra, synced_at)
    SELECT order_id, p_store_id, position, external_product_id, offer_final, name, variant_title, quantity, unit_price,
      is_extra, synced_at
    FROM resolved
    WHERE line_id IS NULL
       OR before IS DISTINCT FROM (external_product_id, offer_final, name, variant_title, quantity, unit_price, is_extra)
    ON CONFLICT (order_id, position) DO UPDATE SET
      external_product_id = excluded.external_product_id, offer_id = excluded.offer_id, name = excluded.name,
      variant_title = excluded.variant_title, quantity = excluded.quantity, unit_price = excluded.unit_price,
      is_extra = excluded.is_extra, synced_at = excluded.synced_at
    RETURNING 1
  )
  SELECT count(*) INTO v_lines FROM written;

  -- Pozițiile scoase din comandă la o editare (comanda are acum mai puține linii)
  WITH keep AS (
    SELECT DISTINCT e->>'external_order_id' AS external_id, (e->>'position')::integer AS pos
    FROM jsonb_array_elements(p_lines) e
  )
  DELETE FROM commerce_order_lines l
  USING commerce_orders o
  WHERE o.store_id = p_store_id AND o.external_id = ANY(v_external) AND l.order_id = o.id
    AND NOT EXISTS (SELECT 1 FROM keep k WHERE k.external_id = o.external_id AND k.pos = l.position);
  GET DIAGNOSTICS v_removed = ROW_COUNT;

  IF p_track THEN
    INSERT INTO commerce_sync_seen (store_id, kind, item_id)
    SELECT p_store_id, 'order', x FROM unnest(v_external) x
    ON CONFLICT DO NOTHING;
  END IF;

  IF v_written > 0 OR v_lines > 0 OR v_removed > 0 OR v_deleted > 0 THEN
    UPDATE stores SET data_changed_at = now() WHERE id = p_store_id;
  END IF;
  RETURN jsonb_build_object('written', v_written, 'inserted', v_inserted, 'lines', v_lines + v_removed, 'deleted', v_deleted);
END
$$;

-- ─── 3. Ce n-a văzut trecerea completă ───────────────────────────────────
-- Ofertele nevăzute (ca id-uri ale produsului, după p_unit_column) sau
-- comenzile nevăzute plasate de la p_placed_since încoace.
CREATE OR REPLACE FUNCTION commerce_sync_unseen(
  p_store_id uuid, p_kind text, p_unit_column text DEFAULT 'offer_id', p_placed_since timestamptz DEFAULT NULL
) RETURNS text[]
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT CASE WHEN p_kind = 'offer' THEN
    ARRAY(
      SELECT DISTINCT CASE WHEN p_unit_column = 'external_product_id' THEN o.external_product_id ELSE o.offer_id END
      FROM commerce_offers o
      WHERE o.store_id = p_store_id
        AND NOT EXISTS (SELECT 1 FROM commerce_sync_seen s WHERE s.store_id = p_store_id AND s.kind = 'offer' AND s.item_id = o.offer_id)
    )
  ELSE
    ARRAY(
      SELECT o.external_id
      FROM commerce_orders o
      WHERE o.store_id = p_store_id AND (p_placed_since IS NULL OR o.placed_at >= p_placed_since)
        AND NOT EXISTS (SELECT 1 FROM commerce_sync_seen s WHERE s.store_id = p_store_id AND s.kind = 'order' AND s.item_id = o.external_id)
    )
  END
$$;

-- Șterge ce n-a văzut trecerea completă (platformele care listează tot, în
-- ordinea id-ului: Edinio, Shopify). ⚠ O trecere care n-a văzut nimic nu șterge
-- nimic: un răspuns ciudat al platformei nu golește catalogul.
CREATE OR REPLACE FUNCTION commerce_sync_drop_unseen(p_store_id uuid, p_kind text, p_placed_since timestamptz DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_deleted integer := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM commerce_sync_seen WHERE store_id = p_store_id AND kind = p_kind) THEN
    RETURN 0;
  END IF;
  IF p_kind = 'offer' THEN
    DELETE FROM commerce_offers o
    WHERE o.store_id = p_store_id
      AND NOT EXISTS (SELECT 1 FROM commerce_sync_seen s WHERE s.store_id = p_store_id AND s.kind = 'offer' AND s.item_id = o.offer_id);
  ELSE
    DELETE FROM commerce_orders o
    WHERE o.store_id = p_store_id AND (p_placed_since IS NULL OR o.placed_at >= p_placed_since)
      AND NOT EXISTS (SELECT 1 FROM commerce_sync_seen s WHERE s.store_id = p_store_id AND s.kind = 'order' AND s.item_id = o.external_id);
  END IF;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  IF v_deleted > 0 THEN
    UPDATE stores SET data_changed_at = now() WHERE id = p_store_id;
  END IF;
  RETURN v_deleted;
END
$$;

-- Totalurile magazinului, într-o singură cerere (se cer doar după o schimbare)
CREATE OR REPLACE FUNCTION commerce_store_counts(p_store_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'offers', (SELECT count(*) FROM commerce_offers WHERE store_id = p_store_id),
    'orders', (SELECT count(*) FROM commerce_orders WHERE store_id = p_store_id)
  )
$$;

-- ─── 4. Merchant Center: doar ofertele la care s-a schimbat ceva ─────────
CREATE OR REPLACE FUNCTION public.commerce_set_merchant_data(p_store_id uuid, p_rows jsonb, p_set_status boolean)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_updated integer := 0;
BEGIN
  WITH r AS (
    SELECT DISTINCT ON (x.offer_id) x.offer_id, x.merchant_offer_id, x.merchant_issues, x.google_status
    FROM jsonb_to_recordset(p_rows) AS x(offer_id text, merchant_offer_id text, merchant_issues jsonb, google_status text)
  ), u AS (
    UPDATE commerce_offers o SET
      merchant_offer_id = r.merchant_offer_id,
      merchant_issues   = r.merchant_issues,
      google_status     = CASE WHEN p_set_status THEN r.google_status ELSE o.google_status END
    FROM r
    WHERE o.store_id = p_store_id AND o.offer_id = r.offer_id
      AND (o.merchant_offer_id, o.merchant_issues, o.google_status) IS DISTINCT FROM
          (r.merchant_offer_id, r.merchant_issues, CASE WHEN p_set_status THEN r.google_status ELSE o.google_status END)
    RETURNING 1
  )
  SELECT count(*)::int INTO v_updated FROM u;
  IF v_updated > 0 THEN
    UPDATE stores SET data_changed_at = now() WHERE id = p_store_id;
  END IF;
  RETURN v_updated;
END
$$;

REVOKE ALL ON FUNCTION commerce_write_offers(uuid, jsonb, text, text[], boolean) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION commerce_write_orders(uuid, jsonb, jsonb, text[], boolean) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION commerce_sync_unseen(uuid, text, text, timestamptz) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION commerce_sync_drop_unseen(uuid, text, timestamptz) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION commerce_store_counts(uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION commerce_set_merchant_data(uuid, jsonb, boolean) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION commerce_write_offers(uuid, jsonb, text, text[], boolean) TO service_role;
GRANT EXECUTE ON FUNCTION commerce_write_orders(uuid, jsonb, jsonb, text[], boolean) TO service_role;
GRANT EXECUTE ON FUNCTION commerce_sync_unseen(uuid, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION commerce_sync_drop_unseen(uuid, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION commerce_store_counts(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION commerce_set_merchant_data(uuid, jsonb, boolean) TO service_role;
REVOKE ALL ON TABLE commerce_sync_seen FROM anon, authenticated;
