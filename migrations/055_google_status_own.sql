-- ════════════════════════════════════════════════════════════════════════
-- Hontrio — starea produsului la reclamele Shopping, citită de Hontrio și la
-- magazinele Edinio (06.12.2026). Aplicată prin MCP.
--
-- Edinio își spune singur starea produselor (stare_google), dar pe toate
-- destinațiile Google la un loc: „respins” este orice produs cu o destinație
-- respinsă sau cu o verificare neîncheiată („Pending initial review” vine de
-- la Google cu gravitatea DISAPPROVED). Un produs aprobat la reclame și încă
-- în verificare la listările gratuite apărea la noi „Respins” și rămânea în
-- afara campaniilor (MNY AROMA: 170 din 173 de produse), deși Merchant Center
-- îl arată „limitat”.
--
-- Acum, la un produs pe care Hontrio l-a citit în Merchant Center și pentru
-- care are un verdict, starea este cea a reclamelor Shopping din țara
-- campaniei, ca la celelalte platforme:
-- 1. commerce_offers.google_status_own spune că starea a pus-o citirea Hontrio.
-- 2. commerce_set_merchant_data primește pe fiecare rând cheia status_own:
--    true = starea citită ia locul celei spuse de platformă; false = Hontrio
--    nu are un verdict și rămâne cuvântul platformei. Un rând fără cheie (codul
--    de dinainte, platformele care nu își spun starea) se scrie ca până acum.
-- 3. commerce_write_offers nu mai pune cuvântul platformei peste o stare citită
--    de Hontrio și nu mai socotește rândul schimbat din cauza lui (altfel
--    fiecare sincronizare ar rescrie tot catalogul). „exclus” trece mereu:
--    îl hotărăște Edinio (prețul se află abia la comandă), nu Google.
-- 4. Starea citită de Hontrio ține cât timp Hontrio chiar citește contul: o
--    citire întreagă a Merchant Center în ultimele 3 zile (stores.
--    merchant_synced_at). După ele (acces Google retras, citiri refuzate),
--    cuvântul platformei trece din nou, ca înainte. Același număr de zile este
--    în lib/merchant/match.ts (OWN_STATUS_DAYS).
--
-- Compatibilă cu codul de dinainte: el nu trimite status_own, deci nicio stare
-- nu devine a lui Hontrio și totul se scrie ca înainte. La o întoarcere la
-- codul vechi, prima lui citire din Merchant Center dă starea înapoi platformei.
-- ════════════════════════════════════════════════════════════════════════

-- Starea a fost pusă de citirea Hontrio din Merchant Center (nu este cuvântul platformei)
ALTER TABLE commerce_offers ADD COLUMN IF NOT EXISTS google_status_own boolean NOT NULL DEFAULT false;

-- ─── 1. Ofertele ─────────────────────────────────────────────────────────
-- Ca în migrations/042, cu o singură schimbare: starea citită de Hontrio
-- (google_status_own) nu se mai înlocuiește cu cea trimisă de platformă.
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
  v_own_valid boolean;
BEGIN
  -- Starea citită de Hontrio ține doar cât timp contul Merchant Center chiar se citește (vezi antetul, punctul 4)
  SELECT s.merchant_synced_at > now() - interval '3 days' INTO v_own_valid FROM stores s WHERE s.id = p_store_id;
  v_own_valid := coalesce(v_own_valid, false);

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
    SELECT i.*, f.google_final, f.own_final
    FROM incoming i
    LEFT JOIN commerce_offers o ON o.store_id = p_store_id AND o.offer_id = i.offer_id
    CROSS JOIN LATERAL (
      SELECT
        -- Starea citită de Hontrio din Merchant Center rămâne. Cuvântul platformei trece peste ea doar când
        -- platforma exclude produsul sau când contul nu s-a mai citit de mult, iar atunci starea nu mai este a lui Hontrio
        CASE
          WHEN NOT i.has_google THEN o.google_status
          WHEN v_own_valid AND coalesce(o.google_status_own, false) AND i.google_status IS DISTINCT FROM 'exclus' THEN o.google_status
          ELSE i.google_status
        END AS google_final,
        coalesce(o.google_status_own, false)
          AND (NOT i.has_google OR (v_own_valid AND i.google_status IS DISTINCT FROM 'exclus')) AS own_final
    ) f
    WHERE o.id IS NULL
       OR (o.user_id, o.external_product_id, o.item_group_id, o.title, o.product_name, o.variant_title, o.category,
           o.url, o.image_url, o.price, o.compare_at_price, o.currency, o.available, o.stock, o.sku, o.gtin, o.mpn,
           o.brand, o.custom_labels)
          IS DISTINCT FROM
          (i.user_id, i.external_product_id, i.item_group_id, i.title, i.product_name, i.variant_title, i.category,
           i.url, i.image_url, i.price, i.compare_at_price, i.currency, i.available, i.stock, i.sku, i.gtin, i.mpn,
           i.brand, i.custom_labels)
       OR o.google_status IS DISTINCT FROM f.google_final
       OR o.google_status_own IS DISTINCT FROM f.own_final
  ), written AS (
    INSERT INTO commerce_offers (store_id, user_id, offer_id, external_product_id, item_group_id, title, product_name,
      variant_title, category, url, image_url, price, compare_at_price, currency, available, stock, sku, gtin, mpn, brand,
      custom_labels, google_status, google_status_own, source_updated_at, synced_at)
    SELECT p_store_id, user_id, offer_id, external_product_id, item_group_id, title, product_name,
      variant_title, category, url, image_url, price, compare_at_price, currency, available, stock, sku, gtin, mpn, brand,
      custom_labels, google_final, own_final, source_updated_at, synced_at
    FROM changed
    ON CONFLICT (store_id, offer_id) DO UPDATE SET
      user_id = excluded.user_id, external_product_id = excluded.external_product_id, item_group_id = excluded.item_group_id,
      title = excluded.title, product_name = excluded.product_name, variant_title = excluded.variant_title,
      category = excluded.category, url = excluded.url, image_url = excluded.image_url, price = excluded.price,
      compare_at_price = excluded.compare_at_price, currency = excluded.currency, available = excluded.available,
      stock = excluded.stock, sku = excluded.sku, gtin = excluded.gtin, mpn = excluded.mpn, brand = excluded.brand,
      custom_labels = excluded.custom_labels, google_status = excluded.google_status,
      google_status_own = excluded.google_status_own,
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

-- ─── 2. Merchant Center: doar ofertele la care s-a schimbat ceva ─────────
-- p_rows: offer_id, merchant_offer_id, merchant_issues, google_status și, de la
-- platformele care își spun singure starea (p_set_status = false), status_own.
-- „exclus” rămâne: produsul este ținut departe de Google de platformă.
CREATE OR REPLACE FUNCTION public.commerce_set_merchant_data(p_store_id uuid, p_rows jsonb, p_set_status boolean)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_set boolean := coalesce(p_set_status, false);
  v_updated integer := 0;
BEGIN
  WITH r AS (
    SELECT DISTINCT ON (x.offer_id) x.offer_id, x.merchant_offer_id, x.merchant_issues, x.google_status, x.status_own
    FROM jsonb_to_recordset(p_rows) AS x(offer_id text, merchant_offer_id text, merchant_issues jsonb, google_status text, status_own boolean)
  ), f AS (
    SELECT o.id, r.merchant_offer_id, r.merchant_issues,
      CASE
        WHEN v_set THEN r.google_status
        WHEN coalesce(r.status_own, false) AND o.google_status IS DISTINCT FROM 'exclus' THEN r.google_status
        ELSE o.google_status
      END AS google_status,
      (NOT v_set AND coalesce(r.status_own, false) AND o.google_status IS DISTINCT FROM 'exclus') AS google_status_own
    FROM r
    JOIN commerce_offers o ON o.store_id = p_store_id AND o.offer_id = r.offer_id
  ), u AS (
    UPDATE commerce_offers o SET
      merchant_offer_id = f.merchant_offer_id,
      merchant_issues   = f.merchant_issues,
      google_status     = f.google_status,
      google_status_own = f.google_status_own
    FROM f
    WHERE o.id = f.id
      AND (o.merchant_offer_id, o.merchant_issues, o.google_status, o.google_status_own) IS DISTINCT FROM
          (f.merchant_offer_id, f.merchant_issues, f.google_status, f.google_status_own)
    RETURNING 1
  )
  SELECT count(*)::int INTO v_updated FROM u;
  IF v_updated > 0 THEN
    UPDATE stores SET data_changed_at = now() WHERE id = p_store_id;
  END IF;
  RETURN v_updated;
END
$$;
