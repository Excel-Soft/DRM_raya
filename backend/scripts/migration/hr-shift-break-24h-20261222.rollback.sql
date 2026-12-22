-- Rollback of hr-shift-break-24h-20261222.sql (break times and 24-hour flag are lost).
BEGIN;
SET LOCAL statement_timeout = '30s';
ALTER TABLE drm.hr_shifts DROP COLUMN IF EXISTS break_start;
ALTER TABLE drm.hr_shifts DROP COLUMN IF EXISTS break_end;
ALTER TABLE drm.hr_shifts DROP COLUMN IF EXISTS is_24h;
COMMIT;
