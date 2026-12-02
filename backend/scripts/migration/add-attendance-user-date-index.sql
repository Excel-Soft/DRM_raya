-- Index for "does this user already have attendance on this day?" lookups.
-- The Old Data Import attendance sync checks every new old-DRM attendance row against
-- drm.attendance (user_id, date); without an index each check scans the whole table
-- (~480k rows) and the sync runs past its statement timeout.
-- Additive only. CONCURRENTLY: does not block app writes. Run outside a transaction.
-- Rollback: add-attendance-user-date-index.rollback.sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_attendance_user_date ON drm.attendance (user_id, date);
