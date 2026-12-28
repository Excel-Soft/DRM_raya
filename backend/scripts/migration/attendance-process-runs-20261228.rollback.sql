-- Rollback of attendance-process-runs-20261228.sql. Undo every run first (API undo) so
-- processed drm.attendance rows are removed and replaced rows restored, then drop the tables.
BEGIN;
DROP TABLE IF EXISTS drm.attendance_process_backup;
DROP TABLE IF EXISTS drm.attendance_process_runs;
COMMIT;
