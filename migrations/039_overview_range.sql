-- ═══════════════════════════════════════════════════════════════════════
-- Hontrio — prezentarea magazinului pe orice perioadă (Dashboard: azi, ieri,
-- luna aceasta, luna trecută sau zilele alese în calendar)
-- Run this in Supabase SQL Editor (aplicată prin MCP pe 26.11.2026)
--
-- Ca commerce_overview (aceleași comenzi: doar de pe site, fără cele anulate
-- sau rambursate; aceeași regulă de atribuire), dar pe zilele [p_from, p_to]
-- din fusul magazinului, comparate cu tot atâtea zile chiar dinainte.
-- `daily` începe la p_daily_from (barele cardurilor arată cel puțin 14 zile,
-- ca o zi singură să se vadă printre cele dinainte) și spune, pe zi, și ce a
-- venit din Google Ads. `top` sunt ofertele cele mai vândute ale perioadei,
-- socotite ca în commerce_offer_sales (fără extraopțiuni).
-- commerce_overview rămâne cum era (o folosesc și alte părți).
-- ═══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.commerce_overview_range(
  p_store_id uuid, p_from date, p_to date, p_tz text DEFAULT 'Europe/Bucharest', p_daily_from date DEFAULT NULL, p_top integer DEFAULT 5)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH b AS (
    SELECT (p_from::timestamp AT TIME ZONE p_tz)                                        AS since,
           ((p_to + 1)::timestamp AT TIME ZONE p_tz)                                    AS until,
           ((p_from - (p_to - p_from + 1))::timestamp AT TIME ZONE p_tz)                AS prev_since,
           (least(coalesce(p_daily_from, p_from), p_from)::timestamp AT TIME ZONE p_tz) AS daily_since
  ),
  o AS (
    SELECT o.id, o.placed_at, o.total, o.tax,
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
      AND o.placed_at >= least(b.prev_since, b.daily_since)
      AND o.placed_at < b.until
  ),
  cur  AS (SELECT o.* FROM o, b WHERE o.placed_at >= b.since),
  prev AS (SELECT o.* FROM o, b WHERE o.placed_at >= b.prev_since AND o.placed_at < b.since),
  win  AS (SELECT o.* FROM o, b WHERE o.placed_at >= b.daily_since)
  SELECT jsonb_build_object(
    'current', (SELECT jsonb_build_object(
        'revenue', coalesce(sum(total), 0),
        'tax', coalesce(sum(tax), 0),
        'orders', count(*),
        'google_ads_orders', count(*) FILTER (WHERE source = 'google_ads'),
        'google_ads_revenue', coalesce(sum(total) FILTER (WHERE source = 'google_ads'), 0)) FROM cur),
    'previous', (SELECT jsonb_build_object(
        'revenue', coalesce(sum(total), 0),
        'tax', coalesce(sum(tax), 0),
        'orders', count(*),
        'google_ads_orders', count(*) FILTER (WHERE source = 'google_ads'),
        'google_ads_revenue', coalesce(sum(total) FILTER (WHERE source = 'google_ads'), 0)) FROM prev),
    'daily', (SELECT coalesce(jsonb_agg(jsonb_build_object('day', d, 'revenue', r, 'orders', n, 'google_ads_revenue', gr, 'google_ads_orders', gn) ORDER BY d), '[]'::jsonb)
              FROM (SELECT (placed_at AT TIME ZONE p_tz)::date AS d, sum(total) AS r, count(*) AS n,
                           coalesce(sum(total) FILTER (WHERE source = 'google_ads'), 0) AS gr,
                           count(*) FILTER (WHERE source = 'google_ads') AS gn
                      FROM win GROUP BY 1) x),
    'sources', (SELECT coalesce(jsonb_agg(jsonb_build_object('source', source, 'orders', n, 'revenue', r) ORDER BY r DESC), '[]'::jsonb)
                FROM (SELECT source, count(*) AS n, sum(total) AS r FROM cur GROUP BY 1) s),
    'top', (SELECT coalesce(jsonb_agg(jsonb_build_object('offer_id', offer_id, 'units', units, 'revenue', revenue, 'orders', orders) ORDER BY revenue DESC, offer_id), '[]'::jsonb)
            FROM (SELECT l.offer_id, sum(l.quantity) AS units, sum(l.quantity * l.unit_price) AS revenue, count(DISTINCT l.order_id) AS orders
                    FROM commerce_order_lines l
                    JOIN cur ON cur.id = l.order_id
                   WHERE l.store_id = p_store_id
                     AND l.offer_id IS NOT NULL
                     AND NOT l.is_extra
                   GROUP BY l.offer_id
                   ORDER BY revenue DESC, l.offer_id
                   LIMIT greatest(0, least(p_top, 50))) t)
  )
$$;

-- Cheia anon ajunge în browser: funcția o cheamă numai serverul (service role)
REVOKE ALL ON FUNCTION public.commerce_overview_range(uuid, date, date, text, date, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commerce_overview_range(uuid, date, date, text, date, integer) TO service_role;
