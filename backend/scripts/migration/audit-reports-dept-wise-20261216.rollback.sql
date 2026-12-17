-- Rollback of audit-reports-dept-wise-20261216.sql (drops only the 3 new report tables).
SET lock_timeout = '5s';
BEGIN;
DROP TABLE IF EXISTS drm.audit_report_expense_heads;
DROP TABLE IF EXISTS drm.audit_report_employee_departments;
DROP TABLE IF EXISTS drm.audit_report_departments;
COMMIT;
