-- 2026-12-28 (user-approved plan of 2026-12-18): Late Minute Adjustment.
-- An employee asks to adjust the late minutes of a day (e.g. came late because of client work).
-- Step 1: their manager (drm.user_team_members; HOD when there is none) approves.
-- Step 2: the Account Manager approves. Approved minutes are taken off that day's late minutes
-- by the attendance processing (approved rows here are the source of truth).
-- Additive only. Rollback: late-minute-adjustments-20261228.rollback.sql
BEGIN;
SET LOCAL statement_timeout = '60s';
CREATE TABLE IF NOT EXISTS drm.late_minute_adjustments (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid NOT NULL REFERENCES drm.users(id),
  work_date            date NOT NULL,
  minutes              integer NOT NULL CHECK (minutes > 0 AND minutes <= 600),
  reason               text NOT NULL,
  approver_id          uuid NULL REFERENCES drm.users(id),   -- manager at submit time; NULL = HOD
  status               text NOT NULL DEFAULT 'Pending'
                       CHECK (status IN ('Pending', 'Manager Approved', 'Approved', 'Rejected', 'Cancelled')),
  manager_decided_by   uuid NULL REFERENCES drm.users(id),
  manager_decided_at   timestamptz NULL,
  account_decided_by   uuid NULL REFERENCES drm.users(id),
  account_decided_at   timestamptz NULL,
  decision_note        text NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS late_minute_adjustments_user_day_open_uq
  ON drm.late_minute_adjustments (user_id, work_date) WHERE status IN ('Pending', 'Manager Approved', 'Approved');
CREATE INDEX IF NOT EXISTS late_minute_adjustments_status_idx ON drm.late_minute_adjustments (status, created_at DESC);
CREATE INDEX IF NOT EXISTS late_minute_adjustments_approver_idx ON drm.late_minute_adjustments (approver_id, status);
COMMIT;
