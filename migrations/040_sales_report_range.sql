-- ═══════════════════════════════════════════════════════════════════════
-- Hontrio — vânzările de pe site pentru Rapoarte, pe orice perioadă
-- Run this in Supabase SQL Editor (aplicată prin MCP pe 29.11.2026)
--
-- Ca commerce_sales_report (migrations/018_sales_report.sql), dar pe zilele
-- [p_from, p_to] din fusul magazinului, nu pe ultimele N zile. Pe zi vin și
-- zilele graficului dinaintea unei perioade scurte (p_daily_from); sursele și
-- totalurile sunt doar ale perioadei. Aceeași regulă de atribuire, plus
-- comenzile aduse de campaniile Hontrio (utm_campaign „hontrio-<id>").
-- commerce_sales_report rămâne: codul publicat înainte de perioade o cheamă.
-- ═══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.commerce_sales_report_range(
  p_store_id uuid, p_from date, p_to date, p_tz text DEFAULT 'Europe/Bucharest', p_daily_from date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH b AS (
    SELECT (p_from::timestamp AT TIME ZONE p_tz)                                        AS since,
           ((p_to + 1)::timestamp AT TIME ZONE p_tz)                                    AS until,
           (least(coalesce(p_daily_from, p_from), p_from)::timestamp AT TIME ZONE p_tz) AS daily_since
  ),
  o AS (
    SELECT o.placed_at, o.total,
      lower(coalesce(o.utm_campaign, '')) LIKE 'hontrio-%' AS hontrio,
      CASE
        WHEN o.gclid IS NOT NULL
          OR (lower(coalesce(o.utm_source, '')) IN ('google', 'adwords')
              AND lower(coalesce(o.utm_medium, '')) IN ('cpc', 'ppc', 'paid', 'paidsearch', 'paid_search', 'shopping', 'pmax'))
          THEN 'google_ads'
        WHEN lower(coalesce(o.utm_source, '')) IN ('facebook', 'fb', 'instagram', 'ig', 'meta') THEN 'meta'
        WHEN lower(coalesce(o.utm_medium, '')) IN ('email', 'e-mail', 'newsletter') THEN 'email'
        WHEN o.utm_source IS NOT NULL THEN 'other_campaigns'
        WHEN lower(coalesce(o.attribution->>'referrer', '')) LIKE '%google.%' THEN 'google_organic'
        WHEN coalesce(o.attribution->>'referrer', '') <> '' THEN 'referral'
        ELSE 'direct'
      END AS source
    FROM commerce_orders o, b
    WHERE o.store_id = p_store_id
      AND o.channel = 'store'
      AND o.state NOT IN ('cancelled', 'refunded')
      AND o.placed_at >= b.daily_since
      AND o.placed_at < b.until
  ),
  cur AS (SELECT o.* FROM o, b WHERE o.placed_at >= b.since)
  SELECT jsonb_build_object(
    'daily', (SELECT coalesce(jsonb_agg(jsonb_build_object('day', d, 'revenue', r, 'google_ads', g, 'hontrio', h, 'orders', n) ORDER BY d), '[]'::jsonb)
              FROM (SELECT (placed_at AT TIME ZONE p_tz)::date AS d,
                           sum(total) AS r,
                           coalesce(sum(total) FILTER (WHERE source = 'google_ads'), 0) AS g,
                           coalesce(sum(total) FILTER (WHERE hontrio), 0) AS h,
                           count(*) AS n
                    FROM o GROUP BY 1) x),
    'sources', (SELECT coalesce(jsonb_agg(jsonb_build_object('source', source, 'orders', n, 'revenue', r) ORDER BY r DESC), '[]'::jsonb)
                FROM (SELECT source, count(*) AS n, sum(total) AS r FROM cur GROUP BY 1) s),
    'total', (SELECT jsonb_build_object('orders', count(*), 'revenue', coalesce(sum(total), 0)) FROM cur),
    'hontrio', (SELECT jsonb_build_object('orders', count(*), 'revenue', coalesce(sum(total), 0)) FROM cur WHERE hontrio)
  )
$$;

-- Cheia anon ajunge în browser: funcția o cheamă numai serverul (service role)
REVOKE ALL ON FUNCTION public.commerce_sales_report_range(uuid, date, date, text, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commerce_sales_report_range(uuid, date, date, text, date) TO service_role;
