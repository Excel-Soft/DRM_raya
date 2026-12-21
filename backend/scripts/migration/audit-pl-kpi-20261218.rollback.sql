-- Rollback of audit-pl-kpi-20261218.sql (drops only the three new tables).
BEGIN;
SET LOCAL statement_timeout = '15s';
DROP TABLE IF EXISTS drm.audit_report_employee_roles;
DROP TABLE IF EXISTS drm.audit_kpi_rebates;
DROP TABLE IF EXISTS drm.audit_kpi_targets;
COMMIT;
