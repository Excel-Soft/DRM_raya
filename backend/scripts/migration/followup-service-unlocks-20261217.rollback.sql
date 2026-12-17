-- Rollback for followup-service-unlocks-20261217.sql
BEGIN;
DROP TABLE IF EXISTS drm.followup_service_unlocks;
COMMIT;
