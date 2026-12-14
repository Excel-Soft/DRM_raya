SET lock_timeout = '5s';
BEGIN;
UPDATE drm.services s SET project_department = b.old_project_department, route_departments = b.old_route_departments
  FROM migration_meta.ai_department_20261214 b WHERE b.kind = 'service' AND b.id = s.id;
UPDATE drm.service_subservices ss SET project_department = b.old_project_department, route_departments = b.old_route_departments
  FROM migration_meta.ai_department_20261214 b WHERE b.kind = 'subservice' AND b.id = ss.id;
-- Department row is kept if any project or user already references it.
DELETE FROM drm.departments d WHERE d.code = 'AI'
   AND NOT EXISTS (SELECT 1 FROM drm.projects p WHERE p.department_type = 'AI');
COMMIT;
