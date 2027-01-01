-- Restore shift assignments as they were before shift-assignments-from-dec1-20270101.sql
BEGIN;
DELETE FROM drm.hr_shift_assignments;
INSERT INTO drm.hr_shift_assignments SELECT * FROM migration_meta.hr_shift_assignments_bak_20270101;
SELECT setval(pg_get_serial_sequence('drm.hr_shift_assignments','id'), (SELECT max(id) FROM drm.hr_shift_assignments));
COMMIT;
