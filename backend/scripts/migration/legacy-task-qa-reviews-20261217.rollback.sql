-- Rollback for legacy-task-qa-reviews-20261217.sql (drops QA decisions recorded on old-DRM tasks).
BEGIN;
SET LOCAL statement_timeout = '15s';
DROP TABLE IF EXISTS drm.legacy_task_qa_reviews;
COMMIT;
