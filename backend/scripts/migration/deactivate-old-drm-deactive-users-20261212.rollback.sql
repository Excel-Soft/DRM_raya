-- Rollback for deactivate-old-drm-deactive-users-20261212.sql
SET statement_timeout = '15s';
SET search_path = drm, public;
BEGIN;
UPDATE drm.users u
   SET is_active = b.old_is_active, updated_at = b.old_updated_at
  FROM migration_meta.deactivate_users_20261212 b
 WHERE b.id = u.id;
COMMIT;
