-- ═══════════════════════════════════════════════════════════════════════
-- Hontrio — cifrele Google pe produs: scrise doar când se schimbă, păstrate
-- zilnic 92 de zile și pe săptămână după aceea (01.12.2026). Aplicată prin MCP.
--
-- 1. ad_write_product_days: pilotul recitește în fiecare zi ultimele 33 de zile
--    (o vânzare raportată târziu ajunge pe ziua clicului), iar cifrele de azi se
--    citesc din oră în oră. Până acum, fiecare citire rescria toate rândurile;
--    acum se scriu doar cele noi sau schimbate (de obicei, ieri și azi).
-- 2. Rândurile zilnice mai vechi de 92 de zile se adună pe săptămână
--    (ad_product_metrics_weekly, luni = începutul săptămânii). Pe ecran, cifrele
--    pe produs apar oricum doar ca totaluri pe perioadă, iar pilotul judecă doar
--    ultimele 32 de zile. Pentru perioadele care trec de 92 de zile, prima
--    săptămână veche intră întreagă (cel mult 6 zile în plus la capătul unei
--    perioade de 365 de zile). Totul se șterge tot la 400 de zile, ca în
--    politica de confidențialitate.
-- 3. ad_product_period_totals: totalurile pe produs ale unei perioade, adunate în
--    bază (Rapoarte citea fiecare rând zilnic al perioadei, câte 1.000 deodată).
-- 4. campaign_product_stats (fișa campaniei) citește și săptămânile.
-- ═══════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS ad_product_metrics_weekly (
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  google_campaign_id text NOT NULL,
  week date NOT NULL,
  item_id text NOT NULL,
  cost numeric NOT NULL DEFAULT 0,
  clicks integer NOT NULL DEFAULT 0,
  impressions integer NOT NULL DEFAULT 0,
  conversions numeric NOT NULL DEFAULT 0,
  conversions_value numeric NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, google_campaign_id, week, item_id)
);
ALTER TABLE ad_product_metrics_weekly ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE ad_product_metrics_weekly FROM anon, authenticated;

-- ─── 1. Doar rândurile noi sau schimbate ─────────────────────────────────
CREATE OR REPLACE FUNCTION ad_write_product_days(p_store_id uuid, p_rows jsonb)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_written integer := 0;
BEGIN
  WITH r AS (
    SELECT DISTINCT ON (x.google_campaign_id, x.date, x.item_id) x.*
    FROM jsonb_to_recordset(p_rows) AS x(google_campaign_id text, date date, item_id text, cost numeric, clicks numeric,
                                         impressions numeric, conversions numeric, conversions_value numeric)
  ), w AS (
    INSERT INTO ad_product_metrics_daily (store_id, google_campaign_id, date, item_id, cost, clicks, impressions, conversions, conversions_value)
    SELECT p_store_id, r.google_campaign_id, r.date, r.item_id, coalesce(r.cost, 0), coalesce(round(r.clicks), 0)::integer,
      coalesce(round(r.impressions), 0)::integer, coalesce(r.conversions, 0), coalesce(r.conversions_value, 0)
    FROM r
    LEFT JOIN ad_product_metrics_daily o
      ON o.store_id = p_store_id AND o.google_campaign_id = r.google_campaign_id AND o.date = r.date AND o.item_id = r.item_id
    WHERE o.store_id IS NULL
       OR (o.cost, o.clicks, o.impressions, o.conversions, o.conversions_value) IS DISTINCT FROM
          (coalesce(r.cost, 0), coalesce(round(r.clicks), 0)::integer, coalesce(round(r.impressions), 0)::integer, coalesce(r.conversions, 0), coalesce(r.conversions_value, 0))
    ON CONFLICT (store_id, google_campaign_id, date, item_id) DO UPDATE SET
      cost = excluded.cost, clicks = excluded.clicks, impressions = excluded.impressions,
      conversions = excluded.conversions, conversions_value = excluded.conversions_value
    RETURNING 1
  )
  SELECT count(*) INTO v_written FROM w;
  RETURN v_written;
END
$$;

-- ─── 2. Zilele vechi, adunate pe săptămână (un magazin pe cerere) ─────────
CREATE OR REPLACE FUNCTION ad_rollup_product_days(p_store_id uuid, p_before date)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_moved integer := 0;
BEGIN
  -- O singură instrucțiune: rândurile mutate nu pot fi adunate de două ori
  WITH moved AS (
    DELETE FROM ad_product_metrics_daily
    WHERE store_id = p_store_id AND date < p_before
    RETURNING google_campaign_id, date, item_id, cost, clicks, impressions, conversions, conversions_value
  ), w AS (
    INSERT INTO ad_product_metrics_weekly AS t (store_id, google_campaign_id, week, item_id, cost, clicks, impressions, conversions, conversions_value)
    SELECT p_store_id, google_campaign_id, date_trunc('week', date)::date, item_id,
      sum(cost), sum(clicks), sum(impressions), sum(conversions), sum(conversions_value)
    FROM moved
    GROUP BY google_campaign_id, date_trunc('week', date)::date, item_id
    ON CONFLICT (store_id, google_campaign_id, week, item_id) DO UPDATE SET
      cost = t.cost + excluded.cost, clicks = t.clicks + excluded.clicks, impressions = t.impressions + excluded.impressions,
      conversions = t.conversions + excluded.conversions, conversions_value = t.conversions_value + excluded.conversions_value
    RETURNING 1
  )
  SELECT count(*) INTO v_moved FROM moved;
  RETURN v_moved;
END
$$;

-- ─── 3. Totalurile pe produs ale unei perioade ───────────────────────────
-- p_campaign_ids null = toate campaniile. Un JSON (nu rânduri): fără limita de 1.000 de rânduri a API-ului.
CREATE OR REPLACE FUNCTION ad_product_period_totals(p_store_id uuid, p_from date, p_to date, p_campaign_ids text[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'item_id', item_id, 'cost', cost, 'clicks', clicks, 'impressions', impressions,
    'conversions', conversions, 'conversions_value', conversions_value)), '[]'::jsonb)
  FROM (
    SELECT item_id, sum(cost) AS cost, sum(clicks) AS clicks, sum(impressions) AS impressions,
      sum(conversions) AS conversions, sum(conversions_value) AS conversions_value
    FROM (
      SELECT item_id, cost, clicks, impressions, conversions, conversions_value
      FROM ad_product_metrics_daily
      WHERE store_id = p_store_id AND date BETWEEN p_from AND p_to
        AND (p_campaign_ids IS NULL OR google_campaign_id = ANY (p_campaign_ids))
      UNION ALL
      SELECT item_id, cost, clicks, impressions, conversions, conversions_value
      FROM ad_product_metrics_weekly
      WHERE store_id = p_store_id AND week BETWEEN date_trunc('week', p_from)::date AND p_to
        AND (p_campaign_ids IS NULL OR google_campaign_id = ANY (p_campaign_ids))
    ) x
    GROUP BY item_id
  ) t
$$;

-- ─── 4. Fișa campaniei, cu săptămânile ───────────────────────────────────
CREATE OR REPLACE FUNCTION campaign_product_stats(p_store_id uuid, p_campaign_ids text[], p_from date, p_to date, p_limit integer DEFAULT 10)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH p AS (
    SELECT item_id,
      sum(cost) AS cost, sum(clicks) AS clicks, sum(impressions) AS impressions,
      sum(conversions) AS conversions, sum(conversions_value) AS value
    FROM (
      SELECT item_id, cost, clicks, impressions, conversions, conversions_value
      FROM ad_product_metrics_daily
      WHERE store_id = p_store_id AND google_campaign_id = ANY (p_campaign_ids) AND date BETWEEN p_from AND p_to
      UNION ALL
      SELECT item_id, cost, clicks, impressions, conversions, conversions_value
      FROM ad_product_metrics_weekly
      WHERE store_id = p_store_id AND google_campaign_id = ANY (p_campaign_ids)
        AND week BETWEEN date_trunc('week', p_from)::date AND p_to
    ) x
    GROUP BY item_id
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM p WHERE impressions > 0),
    'top', coalesce((
      SELECT jsonb_agg(to_jsonb(t) ORDER BY t.clicks DESC, t.cost DESC, t.item_id)
      FROM (SELECT * FROM p WHERE impressions > 0 ORDER BY clicks DESC, cost DESC, item_id LIMIT greatest(1, least(p_limit, 50))) t
    ), '[]'::jsonb)
  )
$$;

REVOKE ALL ON FUNCTION ad_write_product_days(uuid, jsonb) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION ad_rollup_product_days(uuid, date) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION ad_product_period_totals(uuid, date, date, text[]) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION ad_write_product_days(uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION ad_rollup_product_days(uuid, date) TO service_role;
GRANT EXECUTE ON FUNCTION ad_product_period_totals(uuid, date, date, text[]) TO service_role;
