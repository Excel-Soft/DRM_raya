-- Dept. Size & Budget report: per-person department override used by this report only.
-- Additive; the table already exists on live (created 2027-01-02), so this is idempotent.
CREATE TABLE IF NOT EXISTS drm.audit_report_dept_size_departments (
  attendance_id text PRIMARY KEY,
  department    text NOT NULL,
  updated_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
