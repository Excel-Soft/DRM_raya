-- 2026-12-15: per-link QA history (comments + proof images are never lost).
-- Additive only: new table + indexes. Rollback: task-file-qa-history-20261215.rollback.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS drm.task_file_qa_history (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    task_file_id uuid NOT NULL,
    task_id      uuid,
    action       text NOT NULL,            -- rejected | approved | resubmitted | edited
    link         text,
    comment      text,
    image_url    text,
    acted_by     uuid,
    acted_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_file_qa_history_file_idx ON drm.task_file_qa_history (task_file_id, acted_at);
CREATE INDEX IF NOT EXISTS task_file_qa_history_task_idx ON drm.task_file_qa_history (task_id);

-- Seed with the QA decisions already on task_files (one row per reviewed link).
INSERT INTO drm.task_file_qa_history (task_file_id, task_id, action, link, comment, image_url, acted_by, acted_at)
SELECT f.id, f.task_id, f.qa_status, f.description, f.qa_comment, f.qa_reject_image_url, f.qa_reviewed_by,
       coalesce(f.qa_reviewed_at, now())
  FROM drm.task_files f
 WHERE f.qa_status IN ('approved', 'rejected')
   AND NOT EXISTS (SELECT 1 FROM drm.task_file_qa_history h WHERE h.task_file_id = f.id);
COMMIT;
