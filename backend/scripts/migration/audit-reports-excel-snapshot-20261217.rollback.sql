-- Rollback for audit-reports-excel-snapshot-20261217.sql
BEGIN;
SET LOCAL statement_timeout = '15s';
DROP TABLE IF EXISTS drm.audit_report_excel_employees;
COMMIT;
