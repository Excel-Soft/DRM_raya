-- Rollback of event-adjustments-event-id-20261229b.sql
BEGIN;
ALTER TABLE drm.event_adjustments DROP COLUMN IF EXISTS event_id;
COMMIT;
