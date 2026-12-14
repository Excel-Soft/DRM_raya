-- Users whose old-DRM role is 54 ("Deactive") were migrated as is_active=true.
-- Deactivate them in the new DRM (user-approved 2026-12-12). Data is kept; only is_active changes.
-- Emails with conflicting old-DRM roles are skipped. Rollback: deactivate-old-drm-deactive-users-20261212.rollback.sql
SET statement_timeout = '15s';
SET search_path = drm, public;
BEGIN;

CREATE TABLE IF NOT EXISTS migration_meta.deactivate_users_20261212 (
  id uuid PRIMARY KEY,
  name text,
  old_is_active boolean,
  old_updated_at timestamptz,
  changed_at timestamptz DEFAULT now()
);

WITH dup AS (
  SELECT lower(trim(email)) e FROM legacy_archive.webxl_user
   GROUP BY 1 HAVING count(DISTINCT trim("roleId")) > 1
), m AS (
  SELECT DISTINCT u.id
    FROM drm.users u
    JOIN legacy_archive.webxl_user lu ON lower(trim(lu.email)) = lower(trim(u.email))
   WHERE trim(lu."roleId") = '54'
     AND coalesce(u.is_active, true)
     AND lower(trim(u.email)) NOT IN (SELECT e FROM dup)
)
INSERT INTO migration_meta.deactivate_users_20261212 (id, name, old_is_active, old_updated_at)
SELECT u.id, u.name, u.is_active, u.updated_at
  FROM drm.users u JOIN m ON m.id = u.id
ON CONFLICT (id) DO NOTHING;

UPDATE drm.users u
   SET is_active = false, updated_at = now()
  FROM migration_meta.deactivate_users_20261212 b
 WHERE b.id = u.id AND coalesce(u.is_active, true);

SELECT count(*) AS deactivated FROM migration_meta.deactivate_users_20261212;
COMMIT;
