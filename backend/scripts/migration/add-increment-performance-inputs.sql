-- "Add Other Data" on the Performance Evaluation Form (old DRM table webxl_increments):
-- manager-entered Job Performance, Skills and Disciplinary marks plus feedback per employee.
-- Old-DRM rows stay in legacy_archive.webxl_increments and are read from there.
BEGIN;
SET LOCAL statement_timeout = '60s';
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS drm.increment_performance_inputs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL,
  target_achievement numeric,
  skills numeric,
  disciplinary numeric,
  feedback text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS increment_performance_inputs_employee_idx
  ON drm.increment_performance_inputs (employee_id, created_at DESC);
COMMIT;
