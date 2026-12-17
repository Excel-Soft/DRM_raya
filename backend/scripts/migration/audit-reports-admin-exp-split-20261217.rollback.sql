-- Rollback for audit-reports-admin-exp-split-20261217.sql
BEGIN;
SET LOCAL statement_timeout = '15s';
DROP TABLE IF EXISTS drm.audit_report_expense_type_entries;
DROP TABLE IF EXISTS drm.audit_report_expense_type_heads;
DROP TABLE IF EXISTS drm.audit_report_expense_types;
COMMIT;
