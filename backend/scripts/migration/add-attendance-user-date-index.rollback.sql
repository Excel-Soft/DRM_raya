-- Rollback of add-attendance-user-date-index.sql
DROP INDEX CONCURRENTLY IF EXISTS drm.idx_attendance_user_date;
