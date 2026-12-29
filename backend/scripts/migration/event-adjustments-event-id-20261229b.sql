-- 2026-12-29 (user): Event Adjustment picks the event from drm.events (reception / events module).
-- Additive only. Rollback: event-adjustments-event-id-20261229b.rollback.sql
BEGIN;
SET LOCAL statement_timeout = '60s';
ALTER TABLE drm.event_adjustments ADD COLUMN IF NOT EXISTS event_id uuid NULL REFERENCES drm.events(id) ON DELETE SET NULL;
COMMIT;
