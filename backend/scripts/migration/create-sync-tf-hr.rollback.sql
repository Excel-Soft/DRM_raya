-- Rollback for create-sync-tf-hr.sql
BEGIN;
DROP FUNCTION IF EXISTS migration_meta.tf_leave(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_overtime(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_office_expense(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_loan_request(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_loan_payment(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_penalty(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_donation(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_cheque(jsonb);
DROP FUNCTION IF EXISTS migration_meta.mig_hr_ot_minutes(text);
DROP FUNCTION IF EXISTS migration_meta.mig_hr_leave_type(text);
DROP FUNCTION IF EXISTS migration_meta.mig_hr_try_ts(text);
DROP FUNCTION IF EXISTS migration_meta.mig_hr_user(text);
DROP FUNCTION IF EXISTS migration_meta.mig_hr_fallback_user();
COMMIT;
