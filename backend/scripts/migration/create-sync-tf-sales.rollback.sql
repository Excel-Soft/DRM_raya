-- Rollback for create-sync-tf-sales.sql
BEGIN;
DROP FUNCTION IF EXISTS migration_meta.tf_complaint(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_complaint_body(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_visit_meeting(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_lead(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_diagnose_followup(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_com_detail_contact(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_com_history(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_servicepool(jsonb);
DROP FUNCTION IF EXISTS migration_meta.tf_notice_board(jsonb);
DROP FUNCTION IF EXISTS migration_meta.mig_sales_user(text);
DROP FUNCTION IF EXISTS migration_meta.mig_sales_customer(text);
DROP FUNCTION IF EXISTS migration_meta.mig_sales_fallback_user();
COMMIT;
