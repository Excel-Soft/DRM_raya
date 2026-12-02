-- Predefined tasks (PMS "Predefine Task"): add group + legacy id to drm.task_templates and copy the
-- old DRM's predefined tasks (legacy_archive.webxl_tasks_list / webxl_task_group) into it.
-- Additive and idempotent; the archive is only read. Rollback: add-task-templates-group-legacy.rollback.sql
--
-- task_templates.department holds a department family key (see src/shared/project-department-variants.ts):
-- product_posting, dnd, seo_smm, software, service, it — plus media / project / welc for old departments
-- that have no project family.
BEGIN;
SET LOCAL statement_timeout = '60s';
SET LOCAL lock_timeout = '5s';

ALTER TABLE drm.task_templates
  ADD COLUMN IF NOT EXISTS group_name text,
  ADD COLUMN IF NOT EXISTS legacy_id text;

CREATE UNIQUE INDEX IF NOT EXISTS task_templates_legacy_id_uq
  ON drm.task_templates (legacy_id) WHERE legacy_id IS NOT NULL;

INSERT INTO drm.task_templates (name, time, detail, repeat_daily, department, group_name, legacy_id, is_active, created_at, updated_at)
SELECT
  btrim(t.name),
  -- old DRM keeps hours + minutes as text
  coalesce(nullif(regexp_replace(coalesce(t.hours, ''), '[^0-9]', '', 'g'), '')::int, 0) * 60
    + coalesce(nullif(regexp_replace(coalesce(t.mins, ''), '[^0-9]', '', 'g'), '')::int, 0),
  nullif(btrim(t.detail), ''),
  CASE WHEN lower(btrim(coalesce(t.repeat_task, ''))) IN ('1', 'yes', 'on', 'true') THEN 1 ELSE 0 END,
  CASE lower(regexp_replace(coalesce(t.department_id, ''), '^\s+|\s+$', '', 'g'))
    WHEN 'product posting'     THEN 'product_posting'
    WHEN 'd&d department'      THEN 'dnd'
    WHEN 'seo/smm department'  THEN 'seo_smm'
    WHEN 's.e.o department'    THEN 'seo_smm'
    WHEN 's.e.o'               THEN 'seo_smm'
    WHEN 'software department' THEN 'software'
    WHEN 'service department'  THEN 'service'
    WHEN 'media department'    THEN 'media'
    WHEN 'project department'  THEN 'project'
    WHEN 'welc'                THEN 'welc'
    ELSE NULL
  END,
  coalesce(nullif(btrim(g.name), ''), 'Main'),
  'webxl_tasks_list:' || t._legacy_pk,
  1,
  coalesce(CASE WHEN t.create_date ~ '^\d{4}-\d{2}-\d{2}' THEN left(t.create_date, 19)::timestamp END, now()),
  now()
FROM legacy_archive.webxl_tasks_list t
LEFT JOIN legacy_archive.webxl_task_group g ON g._legacy_pk = btrim(t.group_id)
WHERE nullif(btrim(t.name), '') IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM drm.task_templates x WHERE x.legacy_id = 'webxl_tasks_list:' || t._legacy_pk
  );

SELECT count(*) AS legacy_templates FROM drm.task_templates WHERE legacy_id IS NOT NULL;
COMMIT;
