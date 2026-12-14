-- AI Department: new department (code 'AI') + route the "AI Services" catalog (service and its
-- sub-services) to it, so quotation -> invoice -> project lands in the AI department queue
-- (projects.department_type = 'AI', family "ai" in shared/project-department-variants.ts).
-- Only rows with no department configured yet are changed. Backup: migration_meta.ai_department_20261214.
SET lock_timeout = '5s';
SET statement_timeout = '15s';
BEGIN;
CREATE TABLE IF NOT EXISTS migration_meta.ai_department_20261214 AS
SELECT 'service'::text AS kind, s.id, s.project_department AS old_project_department,
       s.route_departments AS old_route_departments, now() AS backed_up_at
  FROM drm.services s
 WHERE s.code = 'AI_SERVICES' AND s.project_department IS NULL
UNION ALL
SELECT 'subservice', ss.id, ss.project_department, ss.route_departments, now()
  FROM drm.service_subservices ss
  JOIN drm.services s ON s.id = ss.service_id
 WHERE s.code = 'AI_SERVICES' AND ss.project_department IS NULL;

INSERT INTO drm.departments (code, name, is_active, sort_order)
SELECT 'AI', 'AI Department', true, 0
 WHERE NOT EXISTS (SELECT 1 FROM drm.departments WHERE code = 'AI');

UPDATE drm.services s SET project_department = 'AI', route_departments = ARRAY['LEGACY-2', 'AI']
  FROM migration_meta.ai_department_20261214 b
 WHERE b.kind = 'service' AND b.id = s.id AND s.project_department IS NULL;
UPDATE drm.service_subservices ss SET project_department = 'AI', route_departments = ARRAY['LEGACY-2', 'AI']
  FROM migration_meta.ai_department_20261214 b
 WHERE b.kind = 'subservice' AND b.id = ss.id AND ss.project_department IS NULL;
COMMIT;
