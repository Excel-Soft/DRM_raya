-- Rollback for create-sync-tf-users.sql
BEGIN;
DROP FUNCTION IF EXISTS migration_meta.tf_user(jsonb);
DROP FUNCTION IF EXISTS migration_meta.mig_roles(text);
DROP FUNCTION IF EXISTS migration_meta.mig_role_key(text);
COMMIT;
