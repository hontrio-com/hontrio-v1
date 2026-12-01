-- ═══════════════════════════════════════════════════════════════════════
-- Hontrio — utilizatorii activi numără doar clienții (01.12.2026). Aplicată prin MCP.
-- Administratorii nu intră în utilizatorii activi (ca în retenția pe cohorte).
-- ═══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION admin_active_days(p_since date)
RETURNS TABLE (day date, users bigint)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT a.day, count(*)::bigint
  FROM user_active_days a JOIN users u ON u.id = a.user_id
  WHERE a.day >= p_since AND u.role <> 'admin'
  GROUP BY a.day
$$;

CREATE OR REPLACE FUNCTION admin_active_window(p_since date)
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT count(DISTINCT a.user_id)::bigint
  FROM user_active_days a JOIN users u ON u.id = a.user_id
  WHERE a.day >= p_since AND u.role <> 'admin'
$$;
