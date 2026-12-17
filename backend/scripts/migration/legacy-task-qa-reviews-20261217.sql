-- 2026-12-17: QA review decisions for old-DRM (legacy_archive.webxl_task_assign) tasks.
-- legacy_archive is read-only, so QA's "Complete" on an old task is recorded here instead.
-- Additive only. Rollback: legacy-task-qa-reviews-20261217.rollback.sql
BEGIN;
SET LOCAL statement_timeout = '15s';
CREATE TABLE IF NOT EXISTS drm.legacy_task_qa_reviews (
  legacy_task_pk  text PRIMARY KEY,          -- webxl_task_assign._legacy_pk
  legacy_pro_id   text NOT NULL,             -- webxl_task_assign.pro_id (trimmed)
  modern_project_id uuid NULL,
  action          text NOT NULL DEFAULT 'complete' CHECK (action IN ('complete')),
  qa_level        text NULL,
  qa_remarks      text NULL,
  reviewed_by     uuid NULL,
  reviewed_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_legacy_task_qa_reviews_pro ON drm.legacy_task_qa_reviews (legacy_pro_id);
CREATE INDEX IF NOT EXISTS idx_legacy_task_qa_reviews_at ON drm.legacy_task_qa_reviews (reviewed_at DESC);
COMMIT;
