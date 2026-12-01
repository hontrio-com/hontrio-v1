-- ═══════════════════════════════════════════════════════════════════════
-- Hontrio — panoul de administrare, prioritatea 1 (01.12.2026). Aplicată prin MCP.
--
-- - platform_settings: comutatoarele platformei; primul este oprirea de
--   urgență a pilotului (autopilot_paused), pentru toate conturile.
-- - users.autopilot_paused_*: pilotul oprit pentru un singur cont.
-- - users.suspended_*: contul suspendat (nu mai intră, pilotul și
--   sincronizarea stau), fără să fie șters.
-- - admin_audit_log: ce a făcut fiecare administrator, cu ținta și detaliile.
-- - admin_mfa: verificarea în doi pași a administratorilor (cheia TOTP
--   criptată, codurile de rezervă ca hash, ultimul pas folosit).
-- - admin_alerts: alertele trimise pe e-mail (fiecare problemă o dată, cu
--   reamintire și cu vestea că s-a rezolvat).
-- - cron_heartbeats: ultima rulare a fiecărui cron (Starea sistemului și alertele).
-- Toate se citesc doar de pe server (cheia de serviciu).
-- ═══════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS platform_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
ALTER TABLE platform_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_settings FROM anon, authenticated;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS autopilot_paused_at timestamptz,
  ADD COLUMN IF NOT EXISTS autopilot_paused_reason text,
  ADD COLUMN IF NOT EXISTS suspended_at timestamptz,
  ADD COLUMN IF NOT EXISTS suspended_reason text;

CREATE TABLE IF NOT EXISTS admin_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid,
  admin_email text,
  action text NOT NULL,
  target_user_id uuid,
  target_label text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_audit_log_created_idx ON admin_audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS admin_audit_log_target_idx ON admin_audit_log (target_user_id, created_at DESC);
ALTER TABLE admin_audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin_audit_log FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS admin_mfa (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret_encrypted text,
  pending_secret_encrypted text,
  enabled_at timestamptz,
  recovery_hashes text[] NOT NULL DEFAULT '{}',
  last_step bigint,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE admin_mfa ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin_mfa FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS admin_alerts (
  key text PRIMARY KEY,
  severity text NOT NULL,
  title text NOT NULL,
  detail text,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  last_sent_at timestamptz,
  resolved_at timestamptz
);
ALTER TABLE admin_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin_alerts FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS cron_heartbeats (
  name text PRIMARY KEY,
  started_at timestamptz,
  finished_at timestamptz,
  ok boolean,
  summary text,
  duration_ms integer
);
ALTER TABLE cron_heartbeats ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON cron_heartbeats FROM anon, authenticated;
