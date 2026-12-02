-- Rollback of add-task-templates-group-legacy.sql: removes the copied old-DRM predefined tasks and the
-- added columns. Templates created in the new app are kept (their group name is lost with the column).
BEGIN;
SET LOCAL statement_timeout = '60s';
SET LOCAL lock_timeout = '5s';
DELETE FROM drm.task_templates WHERE legacy_id LIKE 'webxl_tasks_list:%';
DROP INDEX IF EXISTS drm.task_templates_legacy_id_uq;
ALTER TABLE drm.task_templates
  DROP COLUMN IF EXISTS legacy_id,
  DROP COLUMN IF EXISTS group_name;
COMMIT;
