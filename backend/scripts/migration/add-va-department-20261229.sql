-- VA Department (user decision 2026-12-29): new department + roles VA Manager, VA Assistant Manager,
-- VA Executive (keys va_manager / va_assistant_manager / va_executive). Basic roles only: no project
-- family, Alibaba VA projects stay with Product Posting. VA gets the same menus as the AI Department
-- (Attendance, PMS). Backup of the two menu rows: migration_meta.va_department_20261229.
SET lock_timeout = '5s';
SET statement_timeout = '15s';
BEGIN;
CREATE TABLE IF NOT EXISTS migration_meta.va_department_20261229 AS
SELECT id, name, permissions, allowed_role_ids, now() AS backed_up_at
  FROM drm.menu_permissions WHERE name IN ('Attendance', 'PMS');

INSERT INTO drm.departments (code, name, is_active, sort_order)
SELECT 'VA', 'VA Department', true, 0
 WHERE NOT EXISTS (SELECT 1 FROM drm.departments WHERE code = 'VA');

INSERT INTO drm.roles (name, description)
SELECT v.name, 'dept=VA Department'
  FROM (VALUES ('VA Manager'), ('VA Assistant Manager'), ('VA Executive')) v(name)
 WHERE NOT EXISTS (SELECT 1 FROM drm.roles r WHERE r.name = v.name);

UPDATE drm.menu_permissions m
   SET permissions = m.permissions || '[{"name": "VA Department", "type": "default"}]'::jsonb,
       updated_at = now()
 WHERE m.name IN ('Attendance', 'PMS')
   AND NOT m.permissions @> '[{"name": "VA Department"}]'::jsonb;
UPDATE drm.menu_permissions m
   SET allowed_role_ids = ARRAY(SELECT DISTINCT x FROM unnest(m.allowed_role_ids || ARRAY['va_manager', 'va_assistant_manager', 'va_executive']) x ORDER BY x),
       updated_at = now()
 WHERE m.name IN ('Attendance', 'PMS');
COMMIT;
