-- Rollback for create-sync-tf-gmextra.sql
BEGIN;
DROP FUNCTION IF EXISTS migration_meta.tf_temp_gm(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_refund_gm(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_gmaccount(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_gmaccount_history(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_dollar_pay(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_verify_gm_cash(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_verify_gm_delay(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_vas_comm_final(jsonb);
DROP FUNCTION IF EXISTS migration_meta.mig_gmx_pilot_ts(text);
DROP FUNCTION IF EXISTS migration_meta.mig_gmx_tr_common(jsonb);
DROP FUNCTION IF EXISTS migration_meta.mig_gmx_rawts(text);
DROP FUNCTION IF EXISTS migration_meta.mig_gmx_live_user(text);
DROP FUNCTION IF EXISTS migration_meta.mig_gmx_tstz(text);
DROP FUNCTION IF EXISTS migration_meta.mig_gmx_map(text, text, text);
COMMIT;
