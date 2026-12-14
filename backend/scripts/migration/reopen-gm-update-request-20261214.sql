-- User request 2026-12-14: reopen pkAthz234343's update request so the Super HOD can edit
-- the GM + installments and approve again. Rollback: restore from migration_meta.reopen_gm_update_20261214.
SET statement_timeout = '15s';
BEGIN;
CREATE TABLE IF NOT EXISTS migration_meta.reopen_gm_update_20261214 AS
SELECT id, update_request_status, super_hod_status, super_hod_actioned_by, super_hod_actioned_at, updated_at, now() AS changed_at
  FROM drm.gm_entries WHERE id = 'ce636f05-3b40-41a5-b4d4-19276dbde77f' AND update_request_status = 'super_hod_approved';
UPDATE drm.gm_entries g
   SET update_request_status = 'pending_super_hod', super_hod_status = NULL,
       super_hod_actioned_by = NULL, super_hod_actioned_at = NULL, updated_at = now()
  FROM migration_meta.reopen_gm_update_20261214 b WHERE b.id = g.id;
COMMIT;
