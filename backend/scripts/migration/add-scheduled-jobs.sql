-- DRM Setting -> Scheduled Jobs: admin-managed replacements for the old DRM cron jobs.
--   email_templates      editable subject/body per audience format (employee / management / customer / user)
--   scheduled_jobs       one row per job: job type (code), schedule (cron, Asia/Karachi), template,
--                        recipients, on/off switch and "active from" date (switch-over day from the old server)
--   scheduled_job_runs   every run (scheduled, run now, dry run, test send) with its result
--   email_send_log       every email the jobs tried to send
-- Additive only. Rollback: add-scheduled-jobs.rollback.sql
BEGIN;

CREATE TABLE IF NOT EXISTS drm.email_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  audience text NOT NULL CHECK (audience IN ('employee', 'management', 'customer', 'user')),
  job_type text,
  subject text NOT NULL,
  body_html text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES drm.users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES drm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_email_templates_job_type ON drm.email_templates (job_type);

CREATE TABLE IF NOT EXISTS drm.scheduled_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type text NOT NULL,
  name text NOT NULL,
  description text,
  cron text NOT NULL,
  is_active boolean NOT NULL DEFAULT false,
  active_from timestamptz,
  template_id uuid REFERENCES drm.email_templates(id) ON DELETE SET NULL,
  recipients jsonb NOT NULL DEFAULT '{}'::jsonb,
  options jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_scheduled_for timestamptz,
  last_run_at timestamptz,
  last_status text,
  created_by uuid REFERENCES drm.users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES drm.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_active ON drm.scheduled_jobs (is_active);

CREATE TABLE IF NOT EXISTS drm.scheduled_job_runs (
  id bigserial PRIMARY KEY,
  job_id uuid REFERENCES drm.scheduled_jobs(id) ON DELETE CASCADE,
  job_type text NOT NULL,
  trigger text NOT NULL CHECK (trigger IN ('schedule', 'manual', 'dry_run', 'test')),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'success', 'partial', 'failed', 'skipped')),
  emails_sent int NOT NULL DEFAULT 0,
  emails_failed int NOT NULL DEFAULT 0,
  summary text,
  error text,
  preview jsonb,
  triggered_by uuid REFERENCES drm.users(id) ON DELETE SET NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_scheduled_job_runs_job ON drm.scheduled_job_runs (job_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_scheduled_job_runs_started ON drm.scheduled_job_runs (started_at DESC);

CREATE TABLE IF NOT EXISTS drm.email_send_log (
  id bigserial PRIMARY KEY,
  run_id bigint REFERENCES drm.scheduled_job_runs(id) ON DELETE SET NULL,
  job_id uuid REFERENCES drm.scheduled_jobs(id) ON DELETE SET NULL,
  to_email text NOT NULL,
  cc text,
  subject text NOT NULL,
  status text NOT NULL CHECK (status IN ('sent', 'failed', 'not_sent')),
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_email_send_log_run ON drm.email_send_log (run_id);
CREATE INDEX IF NOT EXISTS idx_email_send_log_created ON drm.email_send_log (created_at DESC);

COMMIT;
