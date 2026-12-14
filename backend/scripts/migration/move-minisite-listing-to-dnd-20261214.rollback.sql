SET lock_timeout = '5s';
BEGIN;
UPDATE drm.projects p SET department_type = b.old_department_type, updated_at = now()
  FROM migration_meta.move_minisite_dnd_20261214 b WHERE b.id = p.id;
COMMIT;
