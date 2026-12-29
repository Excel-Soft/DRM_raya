-- Auto attendance processing (user decision 2026-12-29): switched on for a month from Raw Attendance
-- → Process Attendance; the server processes every day (yesterday, plus the 2 days before it to pick
-- up late machine pushes) for the chosen offices and switches itself off once the month is done.
SET lock_timeout = '5s';
SET statement_timeout = '15s';
CREATE TABLE IF NOT EXISTS drm.attendance_auto_process (
  id             serial PRIMARY KEY,
  month          date NOT NULL UNIQUE,            -- first day of the month
  offices        text[] NOT NULL DEFAULT ARRAY['Lahore', 'Sialkot'],
  enabled        boolean NOT NULL DEFAULT true,
  enabled_by     uuid REFERENCES drm.users(id) ON DELETE SET NULL,
  enabled_at     timestamptz NOT NULL DEFAULT now(),
  disabled_at    timestamptz,
  disabled_reason text,
  last_run_day   date,                            -- last day processed
  last_run_at    timestamptz,
  last_result    jsonb,
  updated_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE drm.attendance_auto_process OWNER TO drm_app;
