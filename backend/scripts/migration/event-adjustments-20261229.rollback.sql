-- Rollback of event-adjustments-20261229.sql (drops the requests).
BEGIN;
DROP TABLE IF EXISTS drm.event_adjustments;
COMMIT;
