-- ═══════════════════════════════════════════════════════════════════════
-- Hontrio — utilizatorii activi și retenția pe cohorte (01.12.2026). Aplicată prin MCP.
-- Din user_active_days (migrations/049): câți oameni au folosit platforma în
-- fiecare zi, câți într-o fereastră (7 sau 30 de zile) și, pentru fiecare lună
-- de înscriere, câți au revenit în lunile de după. Socotite în bază.
-- ═══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION admin_active_days(p_since date)
RETURNS TABLE (day date, users bigint)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT a.day, count(*)::bigint FROM user_active_days a WHERE a.day >= p_since GROUP BY a.day
$$;
REVOKE ALL ON FUNCTION admin_active_days(date) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION admin_active_days(date) TO service_role;

CREATE OR REPLACE FUNCTION admin_active_window(p_since date)
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT count(DISTINCT a.user_id)::bigint FROM user_active_days a WHERE a.day >= p_since
$$;
REVOKE ALL ON FUNCTION admin_active_window(date) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION admin_active_window(date) TO service_role;

CREATE OR REPLACE FUNCTION admin_cohort_retention(p_since timestamptz)
RETURNS TABLE (cohort date, offset_months integer, active bigint)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH c AS (
    SELECT u.id, date_trunc('month', u.created_at AT TIME ZONE 'Europe/Bucharest')::date AS cohort
    FROM users u
    WHERE u.created_at >= p_since AND u.role <> 'admin'
  )
  SELECT c.cohort,
         ((extract(year FROM a.day)::int - extract(year FROM c.cohort)::int) * 12 + extract(month FROM a.day)::int - extract(month FROM c.cohort)::int) AS offset_months,
         count(DISTINCT a.user_id)::bigint
  FROM c JOIN user_active_days a ON a.user_id = c.id
  GROUP BY 1, 2
$$;
REVOKE ALL ON FUNCTION admin_cohort_retention(timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION admin_cohort_retention(timestamptz) TO service_role;
