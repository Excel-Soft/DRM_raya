-- Rollback of add-activity-logs-indexes.sql
DROP INDEX CONCURRENTLY IF EXISTS drm.idx_activity_logs_created_at;
DROP INDEX CONCURRENTLY IF EXISTS drm.idx_activity_logs_user_created;
DROP INDEX CONCURRENTLY IF EXISTS drm.idx_activity_logs_action_created;
