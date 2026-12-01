-- ═══════════════════════════════════════════════════════════════════════
-- Hontrio — cifrele planului într-o singură cerere (01.12.2026). Aplicată prin MCP.
--
-- Planul citea vânzările pe ofertă (90 de zile), comenzile din Google pe ofertă
-- (30 de zile) și cifrele Google pe produs (30 de zile) pe pagini de câte 1.000
-- de rânduri, iar fiecare pagină refăcea toată adunarea din nou. Acum toate trei
-- vin dintr-o singură cerere, ca JSON (fără limita de 1.000 de rânduri a API-ului).
-- Funcțiile din spate rămân aceleași (migrations/005, 019).
-- ═══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION plan_aggregates(p_store_id uuid, p_since timestamptz, p_since30 timestamptz, p_day30 date)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'sales', coalesce((SELECT jsonb_agg(to_jsonb(s)) FROM commerce_offer_sales(p_store_id, p_since) s), '[]'::jsonb),
    'google', coalesce((SELECT jsonb_agg(to_jsonb(g)) FROM commerce_offer_google_sales(p_store_id, p_since30) g), '[]'::jsonb),
    'products', coalesce((SELECT jsonb_agg(to_jsonb(p)) FROM ad_product_totals(p_store_id, p_day30) p), '[]'::jsonb)
  )
$$;

REVOKE ALL ON FUNCTION plan_aggregates(uuid, timestamptz, timestamptz, date) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION plan_aggregates(uuid, timestamptz, timestamptz, date) TO service_role;
