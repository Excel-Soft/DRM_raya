-- Rollback of late-minute-adjustments-20261228.sql (drops the requests).
BEGIN;
DROP TABLE IF EXISTS drm.late_minute_adjustments;
COMMIT;
