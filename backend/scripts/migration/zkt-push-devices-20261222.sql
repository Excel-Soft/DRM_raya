-- ZKT biometric push into the new DRM (2026-12-22). Additive only.
-- Each office laptop posts machine punches to POST /api/zkt/push?token=...
BEGIN;
CREATE TABLE IF NOT EXISTS drm.attendance_devices (
  id serial PRIMARY KEY,
  office text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  is_active boolean NOT NULL DEFAULT true,
  last_push_at timestamptz,
  last_device_ip text,
  last_remote_ip text,
  last_received integer,
  last_inserted integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Same punch pushed again (machine returns its full log every run) must not duplicate.
CREATE UNIQUE INDEX IF NOT EXISTS uq_att_raw_office_uid_ts
  ON drm.attendance_raw_punches (office, legacy_uid, att_timestamp);
COMMIT;
