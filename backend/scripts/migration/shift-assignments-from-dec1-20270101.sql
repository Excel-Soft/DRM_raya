-- Shifts assigned on 2026-12-22 apply from 2026-12-01 (user decision 2027-01-01).
-- Backs up every assignment row, removes the 2026-12-01 row of anyone who also has a
-- 2026-12-22 row, then moves the 2026-12-22 rows to 2026-12-01.
BEGIN;
CREATE TABLE IF NOT EXISTS migration_meta.hr_shift_assignments_bak_20270101 AS
  SELECT * FROM drm.hr_shift_assignments;
DELETE FROM drm.hr_shift_assignments a
 WHERE a.effective_from = '2026-12-01'
   AND EXISTS (SELECT 1 FROM drm.hr_shift_assignments b
                WHERE b.attendance_id = a.attendance_id AND b.effective_from = '2026-12-22');
UPDATE drm.hr_shift_assignments SET effective_from = '2026-12-01' WHERE effective_from = '2026-12-22';
COMMIT;
