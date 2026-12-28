-- 2026-12-28 (user-approved): Remote Application.
-- An employee applies for any past date they worked remotely, with a report (text and/or file).
-- Their manager (drm.user_team_members, seeded from old DRM "underWork") approves; people with
-- no manager are approved by a HOD. Approved = that day is Present (Remote) in drm.attendance.
-- Also adds the 4 active people whose old-DRM manager was not seeded on 2026-12-18.
-- Additive only. Rollback: remote-applications-20261228.rollback.sql
BEGIN;
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS drm.remote_applications (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL REFERENCES drm.users(id),
  work_date        date NOT NULL,
  report           text NULL,
  attachment_url   text NULL,
  attachment_name  text NULL,
  approver_id      uuid NULL REFERENCES drm.users(id),   -- manager at submit time; NULL = HOD
  status           text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Cancelled')),
  decided_by       uuid NULL REFERENCES drm.users(id),
  decided_at       timestamptz NULL,
  decision_note    text NULL,
  attendance_id    uuid NULL,                            -- drm.attendance row written on approval
  attendance_prev  jsonb NULL,                           -- that row before approval (null = inserted)
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS remote_applications_user_day_open_uq
  ON drm.remote_applications (user_id, work_date) WHERE status IN ('Pending', 'Approved');
CREATE INDEX IF NOT EXISTS remote_applications_approver_idx ON drm.remote_applications (approver_id, status);
CREATE INDEX IF NOT EXISTS remote_applications_status_idx ON drm.remote_applications (status, created_at DESC);

CREATE TABLE IF NOT EXISTS migration_meta.team_members_added_20261228 (id uuid PRIMARY KEY);

CREATE TEMP TABLE _umap ON COMMIT DROP AS
SELECT legacy_id, modern_id::uuid AS mid
  FROM migration_meta.migration_legacy_ids
 WHERE legacy_table = 'webxl_user' AND modern_table ILIKE '%users%';
CREATE INDEX ON _umap (legacy_id);

WITH ins AS (
  INSERT INTO drm.user_team_members (manager_id, member_id)
  SELECT DISTINCT ON (mem.mid) mm.mid, mem.mid
    FROM legacy_archive.webxl_user lu
    JOIN _umap mem ON mem.legacy_id = lu.user_id::text
    JOIN _umap mm  ON mm.legacy_id = btrim(lu."underWork"::text)
    JOIN drm.users u  ON u.id = mem.mid AND u.is_active
    JOIN drm.users mu ON mu.id = mm.mid AND mu.is_active
   WHERE nullif(btrim(lu."underWork"::text), '') IS NOT NULL AND btrim(lu."underWork"::text) <> '0'
     AND mm.mid <> mem.mid
     AND NOT EXISTS (SELECT 1 FROM drm.user_team_members x WHERE x.member_id = mem.mid)
   ORDER BY mem.mid
  ON CONFLICT (manager_id, member_id) DO NOTHING
  RETURNING id)
INSERT INTO migration_meta.team_members_added_20261228 (id) SELECT id FROM ins;

SELECT count(*) AS team_members_added FROM migration_meta.team_members_added_20261228;
COMMIT;
