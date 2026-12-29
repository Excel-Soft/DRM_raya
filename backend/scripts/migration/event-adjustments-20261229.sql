-- 2026-12-29 (user request): Event Adjustment.
-- An employee (e.g. a sales team at a manager's event) asks to count a day as worked at an event.
-- Step 1: their manager (drm.user_team_members; HOD when there is none) approves — routed to the
-- manager of the role the request was made from (applicant_role / approver_role).
-- Step 2: the Account Manager approves. Approved rows mark that day Present 0:0 in attendance
-- processing (like an approved remote day).
-- Additive only. Rollback: event-adjustments-20261229.rollback.sql
BEGIN;
SET LOCAL statement_timeout = '60s';
CREATE TABLE IF NOT EXISTS drm.event_adjustments (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid NOT NULL REFERENCES drm.users(id),
  work_date            date NOT NULL,
  event_name           text NOT NULL,
  details              text NULL,
  approver_id          uuid NULL REFERENCES drm.users(id),   -- manager at submit time; NULL = HOD
  applicant_role       text NULL,
  approver_role        text NULL,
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
CREATE UNIQUE INDEX IF NOT EXISTS event_adjustments_user_day_open_uq
  ON drm.event_adjustments (user_id, work_date) WHERE status IN ('Pending', 'Manager Approved', 'Approved');
CREATE INDEX IF NOT EXISTS event_adjustments_status_idx ON drm.event_adjustments (status, created_at DESC);
CREATE INDEX IF NOT EXISTS event_adjustments_approver_idx ON drm.event_adjustments (approver_id, status);
COMMIT;
