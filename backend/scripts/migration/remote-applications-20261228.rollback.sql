-- Rollback of remote-applications-20261228.sql.
-- Approved applications wrote drm.attendance rows: restore them first (attendance_prev), then drop.
BEGIN;
SET LOCAL statement_timeout = '60s';
UPDATE drm.attendance a SET status = (r.attendance_prev->>'status')::drm.attendance_status,
       notes = r.attendance_prev->>'notes', updated_at = now()
  FROM drm.remote_applications r
 WHERE r.status = 'Approved' AND r.attendance_id = a.id AND r.attendance_prev IS NOT NULL;
DELETE FROM drm.attendance a USING drm.remote_applications r
 WHERE r.status = 'Approved' AND r.attendance_id = a.id AND r.attendance_prev IS NULL;
DELETE FROM drm.user_team_members t USING migration_meta.team_members_added_20261228 b WHERE t.id = b.id;
DROP TABLE IF EXISTS drm.remote_applications;
DROP TABLE IF EXISTS migration_meta.team_members_added_20261228;
COMMIT;
