-- ═══════════════════════════════════════════════════════════════════════
-- Hontrio — panoul de administrare, prioritatea 3 (01.12.2026). Aplicată prin MCP.
--
-- - user_active_days: în ce zile a folosit fiecare cont platforma (o dată pe
--   zi, din sesiune): utilizatori activi și retenția pe cohorte. 400 de zile.
-- - account_deletions: conturile șterse, fără nicio dată personală (când, de
--   cine, cât au stat): conturile pierdute.
-- - api_usage + api_usage_bump: cererile și operațiile Google Ads API pe zi
--   (ziua din Pacific, ca limita zilnică a accesului Basic).
-- - error_events + error_event_bump: erorile serverului, grupate (ca Sentry).
-- - feature_flags: funcții pornite pentru toți, pentru nimeni sau pentru
--   conturile alese.
-- - users.admin_role: rolul în echipă (proprietar, suport, financiar);
--   administratorii de acum devin proprietari.
-- - admin_db_usage, admin_hontrio_monthly, admin_ads_monthly: cifrele
--   paginilor Statistici și Costuri (cele de reclame, doar agregate).
-- Toate se citesc doar de pe server (cheia de serviciu).
-- ═══════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS user_active_days (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day date NOT NULL,
  PRIMARY KEY (user_id, day)
);
CREATE INDEX IF NOT EXISTS user_active_days_day_idx ON user_active_days (day);
ALTER TABLE user_active_days ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON user_active_days FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS account_deletions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deleted_at timestamptz NOT NULL DEFAULT now(),
  -- self | admin
  deleted_by text NOT NULL,
  lifetime_days integer,
  had_store boolean NOT NULL DEFAULT false,
  had_campaigns boolean NOT NULL DEFAULT false,
  platform text
);
CREATE INDEX IF NOT EXISTS account_deletions_at_idx ON account_deletions (deleted_at DESC);
ALTER TABLE account_deletions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON account_deletions FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS api_usage (
  day date NOT NULL,
  kind text NOT NULL,
  requests integer NOT NULL DEFAULT 0,
  operations integer NOT NULL DEFAULT 0,
  errors integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind)
);
ALTER TABLE api_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON api_usage FROM anon, authenticated;

CREATE OR REPLACE FUNCTION api_usage_bump(p_day date, p_kind text, p_operations integer, p_error boolean)
RETURNS void
LANGUAGE sql
SET search_path = public
AS $$
  INSERT INTO api_usage (day, kind, requests, operations, errors)
  VALUES (p_day, p_kind, 1, p_operations, CASE WHEN p_error THEN 1 ELSE 0 END)
  ON CONFLICT (day, kind) DO UPDATE SET
    requests = api_usage.requests + 1,
    operations = api_usage.operations + EXCLUDED.operations,
    errors = api_usage.errors + EXCLUDED.errors
$$;
REVOKE ALL ON FUNCTION api_usage_bump(date, text, integer, boolean) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION api_usage_bump(date, text, integer, boolean) TO service_role;

CREATE TABLE IF NOT EXISTS error_events (
  fingerprint text PRIMARY KEY,
  route text NOT NULL,
  message text NOT NULL,
  count integer NOT NULL DEFAULT 0,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  last_extra jsonb,
  resolved_at timestamptz,
  resolved_by text
);
CREATE INDEX IF NOT EXISTS error_events_last_idx ON error_events (last_seen_at DESC);
ALTER TABLE error_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON error_events FROM anon, authenticated;

-- O eroare care revine după ce a fost marcată rezolvată se redeschide
CREATE OR REPLACE FUNCTION error_event_bump(p_fingerprint text, p_route text, p_message text, p_extra jsonb, p_count integer)
RETURNS void
LANGUAGE sql
SET search_path = public
AS $$
  INSERT INTO error_events (fingerprint, route, message, count, last_extra)
  VALUES (p_fingerprint, left(p_route, 200), left(p_message, 500), p_count, p_extra)
  ON CONFLICT (fingerprint) DO UPDATE SET
    count = error_events.count + EXCLUDED.count,
    last_seen_at = now(),
    last_extra = EXCLUDED.last_extra,
    resolved_at = NULL,
    resolved_by = NULL,
    first_seen_at = CASE WHEN error_events.resolved_at IS NOT NULL THEN now() ELSE error_events.first_seen_at END
$$;
REVOKE ALL ON FUNCTION error_event_bump(text, text, text, jsonb, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION error_event_bump(text, text, text, jsonb, integer) TO service_role;

CREATE TABLE IF NOT EXISTS feature_flags (
  key text PRIMARY KEY CHECK (key ~ '^[a-z0-9_]{2,40}$'),
  description text,
  -- off | all | some
  mode text NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'all', 'some')),
  user_ids uuid[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
ALTER TABLE feature_flags ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON feature_flags FROM anon, authenticated;

ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_role text CHECK (admin_role IN ('owner', 'support', 'finance'));
UPDATE users SET admin_role = 'owner' WHERE role = 'admin' AND admin_role IS NULL;

CREATE OR REPLACE FUNCTION admin_db_usage()
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public, pg_catalog
AS $$
  SELECT jsonb_build_object(
    'db_bytes', pg_database_size(current_database()),
    'tables', coalesce((
      SELECT jsonb_agg(jsonb_build_object('name', t.relname, 'bytes', t.bytes, 'rows', t.rows) ORDER BY t.bytes DESC)
      FROM (
        SELECT c.relname, pg_total_relation_size(c.oid) AS bytes, greatest(c.reltuples, 0)::bigint AS rows
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
        ORDER BY pg_total_relation_size(c.oid) DESC
        LIMIT 15
      ) t
    ), '[]'::jsonb)
  )
$$;
REVOKE ALL ON FUNCTION admin_db_usage() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION admin_db_usage() TO service_role;

-- Vânzările aduse de campaniile Hontrio, pe magazin și lună (aceeași regulă ca admin_hontrio_sales)
CREATE OR REPLACE FUNCTION admin_hontrio_monthly(p_since timestamptz)
RETURNS TABLE (store_id uuid, user_id uuid, currency text, month date, orders bigint, sales numeric)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT st.id, st.user_id, coalesce(st.currency, 'RON'),
         date_trunc('month', co.placed_at AT TIME ZONE 'Europe/Bucharest')::date,
         count(co.id)::bigint, coalesce(sum(co.total), 0)::numeric
  FROM stores st
  JOIN commerce_orders co ON co.store_id = st.id
  WHERE co.placed_at >= p_since
    AND co.state NOT IN ('cancelled', 'refunded')
    AND lower(coalesce(co.utm_campaign, '')) LIKE 'hontrio-%'
  GROUP BY st.id, st.user_id, st.currency, 4
$$;
REVOKE ALL ON FUNCTION admin_hontrio_monthly(timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION admin_hontrio_monthly(timestamptz) TO service_role;

-- Reclamele campaniilor Hontrio, agregat pe lună și monedă, cu numărul de magazine (fără să spună care)
CREATE OR REPLACE FUNCTION admin_ads_monthly(p_since date)
RETURNS TABLE (month date, currency text, spend numeric, value numeric, conversions numeric, clicks bigint, stores bigint)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT date_trunc('month', m.date)::date, coalesce(c.currency, 'RON'),
         sum(m.cost), sum(m.conversions_value), sum(m.conversions), sum(m.clicks)::bigint, count(DISTINCT m.store_id)::bigint
  FROM ad_metrics_daily m
  JOIN ad_campaigns c ON c.store_id = m.store_id AND c.google_campaign_id = m.google_campaign_id
  WHERE m.date >= p_since
  GROUP BY 1, 2
$$;
REVOKE ALL ON FUNCTION admin_ads_monthly(date) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION admin_ads_monthly(date) TO service_role;
