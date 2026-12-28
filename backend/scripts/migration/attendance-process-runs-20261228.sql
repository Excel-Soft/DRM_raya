-- 2026-12-28 (user-approved): daily attendance processing — run log + backup of replaced rows.
-- Rows written by a run carry "att_engine=<run id>" in drm.attendance.notes (undo = delete them,
-- restore drm.attendance_process_backup, recalc months). Additive only.
-- Rollback: attendance-process-runs-20261228.rollback.sql
BEGIN;
SET LOCAL statement_timeout = '60s';
CREATE TABLE IF NOT EXISTS drm.attendance_process_runs (
  id                   bigserial PRIMARY KEY,
  date_from            date NOT NULL,
  date_to              date NOT NULL,
  office               text NOT NULL,
  actor_id             uuid NULL,
  summary              jsonb NOT NULL DEFAULT '{}'::jsonb,
  rows_written         integer NOT NULL DEFAULT 0,
  months_recalculated  integer NOT NULL DEFAULT 0,
  undone_at            timestamptz NULL,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS drm.attendance_process_backup (
  id              bigserial PRIMARY KEY,
  run_id          bigint NOT NULL REFERENCES drm.attendance_process_runs(id),
  attendance_row  jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS attendance_process_backup_run_idx ON drm.attendance_process_backup (run_id);
COMMIT;
