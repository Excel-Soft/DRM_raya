-- Rollback for audit-reports-dept-size-20261217.sql
BEGIN;
SET LOCAL statement_timeout = '15s';
DROP TABLE IF EXISTS drm.audit_report_employee_locations;
COMMIT;
