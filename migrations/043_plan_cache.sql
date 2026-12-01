-- ═══════════════════════════════════════════════════════════════════════
-- Hontrio — planul campaniilor păstrat gata calculat (01.12.2026)
-- Aplicată prin MCP.
--
-- Prezentarea generală, Campaniile și Recomandările socoteau planul la
-- fiecare deschidere: tot catalogul magazinului (la eSAFE, 44.139 de oferte,
-- ~30 MB din baza de date) plus vânzările lui. Planul se schimbă însă doar
-- când se schimbă ceva din ce folosește.
--
-- 1. store_plan_cache ține ultimul rezultat al fiecărei pagini, cu cheia
--    intrărilor din care a fost socotit.
-- 2. plan_inputs_key(store) spune, dintr-o singură cerere ieftină, dacă s-a
--    schimbat ceva din ce folosește planul: magazinul (și datele lui:
--    stores.data_changed_at, scris de sincronizare și de Merchant Center),
--    contul Google, campaniile și ciorna, auditul, grupele, rapoartele din
--    Merchant Center și ultima citire a cifrelor din Google Ads. Ziua de azi
--    (ferestrele de vânzări se mută zilnic) se adaugă în aplicație, în fusul
--    orar al magazinului.
-- 3. Alegerile omului pe oferte (ads_mode) și ofertele scoase de pilot
--    (ads_auto_reason) mută stores.data_changed_at printr-un trigger, oricine
--    le-ar scrie.
-- ═══════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS store_plan_cache (
  store_id uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  kind text NOT NULL,
  inputs_key text NOT NULL,
  payload jsonb NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, kind)
);
ALTER TABLE store_plan_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE store_plan_cache FROM anon, authenticated;

CREATE OR REPLACE FUNCTION plan_inputs_key(p_store_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT md5(concat_ws('|',
    (SELECT md5(row(s.user_id, s.platform, s.store_name, s.store_url, s.currency, s.country, s.language, s.timezone,
                    s.connection_status, s.platform_data, s.google_ads_customer_id, s.merchant_center_id,
                    s.merchant_feed_label, s.merchant_label_index, s.merchant_synced_at, s.data_changed_at,
                    s.ads_synced_at, s.ads_today_at)::text)
       FROM stores s WHERE s.id = p_store_id),
    (SELECT string_agg(g.status, ',') FROM google_connections g JOIN stores s ON s.user_id = g.user_id WHERE s.id = p_store_id),
    (SELECT md5(string_agg(row(a.customer_id, a.login_customer_id, a.descriptive_name, a.currency_code, a.is_manager)::text, ',' ORDER BY a.customer_id))
       FROM google_ads_accounts a JOIN stores s ON s.user_id = a.user_id WHERE s.id = p_store_id),
    -- Doar coloanele din plan: rândul întreg aduce și listele de produse ale campaniilor (zeci de mii de ID-uri)
    (SELECT md5(string_agg(row(c.id, c.status, c.daily_budget, c.mode, c.max_daily_budget, c.chosen_type, c.product_group_id, c.google_campaign_id)::text, ',' ORDER BY c.id))
       FROM ad_campaigns c WHERE c.store_id = p_store_id),
    (SELECT string_agg(checked_at::text, ',') FROM google_audits WHERE store_id = p_store_id),
    (SELECT md5(string_agg(g::text, ',' ORDER BY g.id)) FROM ad_product_groups g WHERE g.store_id = p_store_id),
    (SELECT string_agg(kind || ':' || fetched_at::text, ',' ORDER BY kind) FROM merchant_insights WHERE store_id = p_store_id)
  ))
$$;

CREATE OR REPLACE FUNCTION commerce_offer_choice_changed()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- O singură scriere pe magazin într-o tranzacție, oricâte oferte s-ar schimba
  UPDATE stores SET data_changed_at = now() WHERE id = NEW.store_id AND data_changed_at IS DISTINCT FROM now();
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS commerce_offer_choice_changed ON commerce_offers;
CREATE TRIGGER commerce_offer_choice_changed
  AFTER UPDATE OF ads_mode, ads_auto_reason ON commerce_offers
  FOR EACH ROW
  WHEN (OLD.ads_mode IS DISTINCT FROM NEW.ads_mode OR OLD.ads_auto_reason IS DISTINCT FROM NEW.ads_auto_reason)
  EXECUTE FUNCTION commerce_offer_choice_changed();

REVOKE ALL ON FUNCTION plan_inputs_key(uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION plan_inputs_key(uuid) TO service_role;
