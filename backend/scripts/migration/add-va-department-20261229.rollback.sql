SET lock_timeout = '5s';
SET statement_timeout = '15s';
BEGIN;
UPDATE drm.menu_permissions m SET permissions = b.permissions, allowed_role_ids = b.allowed_role_ids, updated_at = now()
  FROM migration_meta.va_department_20261229 b WHERE b.id = m.id;
-- Roles / department are kept if any user already holds a VA role.
DELETE FROM drm.roles r WHERE r.name IN ('VA Manager', 'VA Assistant Manager', 'VA Executive')
   AND NOT EXISTS (SELECT 1 FROM drm.users u WHERE u.role_id ~* 'va_' OR u.role ~* '^va_' OR EXISTS (SELECT 1 FROM unnest(u.roles) x WHERE x ~* '^va_'));
DELETE FROM drm.departments d WHERE d.code = 'VA'
   AND NOT EXISTS (SELECT 1 FROM drm.roles r WHERE r.name LIKE 'VA %');
COMMIT;
