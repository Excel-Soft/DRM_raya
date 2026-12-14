-- Rollback of attributes-soft-delete-20261214.sql. Revert the code first.
-- Rows soft-deleted after the migration reappear (nothing was removed from the archive
-- or from drm.attributes). Keep a copy of the hidden list if it may be needed again.
BEGIN;
DROP TABLE IF EXISTS drm.legacy_attribute_hidden;
ALTER TABLE drm.attributes DROP COLUMN IF EXISTS deleted_by;
ALTER TABLE drm.attributes DROP COLUMN IF EXISTS deleted_at;
COMMIT;
