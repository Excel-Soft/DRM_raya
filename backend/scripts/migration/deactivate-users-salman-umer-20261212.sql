-- User request 2026-12-12: also deactivate Salman Khan and Muhammad Umer Razzaq (Junaid Aazar's team).
-- Backed up into the same table; deactivate-old-drm-deactive-users-20261212.rollback.sql restores them too.
SET statement_timeout = '15s';
SET search_path = drm, public;
BEGIN;
INSERT INTO migration_meta.deactivate_users_20261212 (id, name, old_is_active, old_updated_at)
SELECT id, name, is_active, updated_at FROM drm.users
 WHERE under_works = 'ece1f8fa-c068-4c05-b9b1-c6e2a945632c'
   AND name IN ('Salman Khan', 'Muhammad Umer Razzaq') AND coalesce(is_active, true)
ON CONFLICT (id) DO NOTHING;
UPDATE drm.users u SET is_active = false, updated_at = now()
  FROM migration_meta.deactivate_users_20261212 b
 WHERE b.id = u.id AND b.name IN ('Salman Khan', 'Muhammad Umer Razzaq') AND coalesce(u.is_active, true);
COMMIT;
