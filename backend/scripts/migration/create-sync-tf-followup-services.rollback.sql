-- Rollback for create-sync-tf-followup-services.sql
BEGIN;
DROP FUNCTION IF EXISTS migration_meta.tf_follow_up_service_line(jsonb);
COMMIT;
