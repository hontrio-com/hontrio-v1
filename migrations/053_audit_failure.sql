-- ═══════════════════════════════════════════════════════════════════════
-- Hontrio — auditul Google păstrează ultimul rezultat bun (05.12.2026). Aplicată prin MCP.
--
-- O citire nereușită a contului Google Ads scria {error} peste auditul bun și
-- trecea drept proaspătă: blocajele dispăreau din plan, iar pilotul nu mai
-- recitea contul o zi. Acum rezultatul bun și ora lui rămân, iar citirea
-- nereușită se ține alături (failed_at, failure). Cheia planului păstrat o
-- cuprinde, ca pagina să arate eroarea.
-- Compatibilă cu codul de dinainte: doar coloane noi, care pot lipsi.
-- ═══════════════════════════════════════════════════════════════════════

ALTER TABLE google_audits ADD COLUMN IF NOT EXISTS failed_at timestamptz;
ALTER TABLE google_audits ADD COLUMN IF NOT EXISTS failure text;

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
    (SELECT string_agg(checked_at::text || '/' || coalesce(failed_at::text, ''), ',') FROM google_audits WHERE store_id = p_store_id),
    (SELECT md5(string_agg(g::text, ',' ORDER BY g.id)) FROM ad_product_groups g WHERE g.store_id = p_store_id),
    (SELECT string_agg(kind || ':' || fetched_at::text, ',' ORDER BY kind) FROM merchant_insights WHERE store_id = p_store_id)
  ))
$$;
