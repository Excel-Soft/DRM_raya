-- 2026-12-22: shifts get a break (start/end, Pakistan time) and a 24-hour flag (e.g. Office Boy).
-- Additive only. Rollback: hr-shift-break-24h-20261222.rollback.sql
BEGIN;
SET LOCAL statement_timeout = '30s';
ALTER TABLE drm.hr_shifts ADD COLUMN IF NOT EXISTS break_start time NULL;
ALTER TABLE drm.hr_shifts ADD COLUMN IF NOT EXISTS break_end time NULL;
ALTER TABLE drm.hr_shifts ADD COLUMN IF NOT EXISTS is_24h boolean NOT NULL DEFAULT false;
COMMIT;
