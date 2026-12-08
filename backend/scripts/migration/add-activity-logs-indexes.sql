-- Indexes for Admin -> Audit Logs. drm.activity_logs had only its primary key; with page
-- views logged it grows by thousands of rows a day and the list (ORDER BY created_at,
-- filters by user / action) and the 30-second page-view dedupe need these.
-- Additive only. CONCURRENTLY: does not block writes. Run outside a transaction.
-- Rollback: add-activity-logs-indexes.rollback.sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_activity_logs_created_at ON drm.activity_logs (created_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_activity_logs_user_created ON drm.activity_logs (user_id, created_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_activity_logs_action_created ON drm.activity_logs (action, created_at DESC);
