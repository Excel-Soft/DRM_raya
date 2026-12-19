-- Rollback of hr-shifts-20261218.sql. Drops the new HR tables. The manager rows it added to
-- drm.user_team_members are removed by their added_at time (only if nobody else added rows then).
BEGIN;
SET LOCAL statement_timeout = '15s';
DROP TABLE IF EXISTS drm.hr_shift_assignments;
DROP TABLE IF EXISTS drm.hr_shifts;
DROP TABLE IF EXISTS drm.hr_public_holidays;
-- Seeded team rows: the table was empty before 2026-12-18; review before running:
-- DELETE FROM drm.user_team_members WHERE added_at >= '2026-12-18';
COMMIT;
