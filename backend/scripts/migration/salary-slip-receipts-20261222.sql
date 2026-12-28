-- 2026-12-22: an employee marks an old-DRM salary slip as received in the new app.
-- legacy_archive.webxl_tem_salary_ship is read-only, so the mark is kept here (one row per slip).
-- A slip counts as received when the old DRM says 'Pay Received' or a row exists here.
-- Rollback: salary-slip-receipts-20261222.rollback.sql
BEGIN;
SET LOCAL statement_timeout = '30s';
CREATE TABLE IF NOT EXISTS drm.salary_slip_receipts (
  legacy_slip_pk  text PRIMARY KEY,          -- legacy_archive.webxl_tem_salary_ship._legacy_pk
  user_id         uuid NOT NULL,             -- who marked it (drm.users.id)
  received_at     timestamptz NOT NULL DEFAULT now()
);
COMMIT;
