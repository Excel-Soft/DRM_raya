-- DRM Setting -> Security -> MAC Addresses: a list of allowed device MAC addresses,
-- like drm.allowed_ips. List only for now: NOT checked at login yet.
-- mac_address is stored normalized as AA:BB:CC:DD:EE:FF (unique).
-- Additive only. Rollback: add-allowed-macs.rollback.sql
BEGIN;
CREATE TABLE IF NOT EXISTS drm.allowed_macs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mac_address text NOT NULL UNIQUE CHECK (mac_address ~ '^([0-9A-F]{2}:){5}[0-9A-F]{2}$'),
  device_name text,
  description text,
  user_id uuid REFERENCES drm.users(id) ON DELETE SET NULL,
  user_name text,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES drm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_allowed_macs_user ON drm.allowed_macs (user_id);
COMMIT;
