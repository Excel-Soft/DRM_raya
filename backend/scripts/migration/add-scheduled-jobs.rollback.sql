-- Rollback for add-scheduled-jobs.sql (drops the Scheduled Jobs tables and their data).
BEGIN;
DROP TABLE IF EXISTS drm.email_send_log;
DROP TABLE IF EXISTS drm.scheduled_job_runs;
DROP TABLE IF EXISTS drm.scheduled_jobs;
DROP TABLE IF EXISTS drm.email_templates;
COMMIT;
