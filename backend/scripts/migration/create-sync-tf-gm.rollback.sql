-- Rollback for create-sync-tf-gm.sql
BEGIN;
DROP FUNCTION IF EXISTS migration_meta.tf_gm_entry(jsonb);
DROP FUNCTION IF EXISTS migration_meta.mig_gm_schedule(text);
DROP FUNCTION IF EXISTS migration_meta.mig_money(text, numeric);
COMMIT;
