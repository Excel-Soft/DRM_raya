-- Rollback: removes the Dept. Size & Budget department overrides (report falls back to normal mapping).
DROP TABLE IF EXISTS drm.audit_report_dept_size_departments;
