-- Rollback of propagate-company-name-20261222.sql: removes the trigger and function.
-- Back-filled names can be restored from company_name_backfill_backup_2026-12-22.csv (t,id,company_name).
BEGIN;
SET LOCAL statement_timeout = '30s';
DROP TRIGGER IF EXISTS trg_propagate_customer_company_name ON drm.customers;
DROP FUNCTION IF EXISTS drm.propagate_customer_company_name();
COMMIT;
