-- Rollback for create-sync-tf-projects.sql
BEGIN;
DROP FUNCTION IF EXISTS migration_meta.tf_project(jsonb);
DROP FUNCTION IF EXISTS migration_meta.mig_project_dept(text);
COMMIT;
