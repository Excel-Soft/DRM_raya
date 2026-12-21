-- 2026-12-18: HR setup, phase 1 of the attendance upgrade.
--   hr_shifts              shifts (Pakistan time) with grace minutes and "count late minutes" flags
--   hr_shift_assignments   shift of a person (attendance ID) from a date, with a per-person late override
--   hr_public_holidays     Pakistan public holidays (moon-dependent dates marked tentative)
--   drm.user_team_members  (existing) seeded from the old DRM "under work" manager of each user
-- Seeds: one shift per distinct users.shift_time_in/out pair, every active person assigned to
-- their current timings from 2026-12-01. Additive only.
-- Rollback: hr-shifts-20261218.rollback.sql
BEGIN;
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS drm.hr_shifts (
  id                 serial PRIMARY KEY,
  name               text NOT NULL UNIQUE,
  time_in            time NOT NULL,
  time_out           time NOT NULL,
  grace_minutes      integer NOT NULL DEFAULT 0,
  count_late         boolean NOT NULL DEFAULT true,
  count_early_leave  boolean NOT NULL DEFAULT true,
  off_days           integer[] NOT NULL DEFAULT '{0}',  -- 0 = Sunday ... 6 = Saturday
  is_active          boolean NOT NULL DEFAULT true,
  notes              text NULL,
  created_by         uuid NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS drm.hr_shift_assignments (
  id                   serial PRIMARY KEY,
  attendance_id        text NOT NULL,
  shift_id             integer NOT NULL REFERENCES drm.hr_shifts(id),
  effective_from       date NOT NULL,
  count_late_override  boolean NULL,   -- NULL = follow the shift; false = never count late for this person
  created_by           uuid NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (attendance_id, effective_from)
);
CREATE INDEX IF NOT EXISTS hr_shift_assignments_att_idx ON drm.hr_shift_assignments (attendance_id, effective_from DESC);

CREATE TABLE IF NOT EXISTS drm.hr_public_holidays (
  id            serial PRIMARY KEY,
  holiday_date  date NOT NULL UNIQUE,
  name          text NOT NULL,
  tentative     boolean NOT NULL DEFAULT false,
  created_by    uuid NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Shifts from the timings people have today.
INSERT INTO drm.hr_shifts (name, time_in, time_out)
SELECT DISTINCT to_char(btrim(shift_time_in)::time, 'HH24:MI') || ' - ' || to_char(btrim(shift_time_out)::time, 'HH24:MI'),
       btrim(shift_time_in)::time, btrim(shift_time_out)::time
  FROM drm.users
 WHERE is_active AND btrim(coalesce(shift_time_in, '')) ~ '^\d{1,2}:\d{2}(:\d{2})?$'
   AND btrim(coalesce(shift_time_out, '')) ~ '^\d{1,2}:\d{2}(:\d{2})?$'
ON CONFLICT (name) DO NOTHING;

-- Each person (attendance ID) on the timings of their main account (the one that
-- distributes its salary, else a non "_uid" account).
INSERT INTO drm.hr_shift_assignments (attendance_id, shift_id, effective_from)
SELECT DISTINCT ON (btrim(u.attendance_id)) btrim(u.attendance_id), s.id, DATE '2026-12-01'
  FROM drm.users u
  JOIN drm.hr_shifts s ON s.time_in = btrim(u.shift_time_in)::time AND s.time_out = btrim(u.shift_time_out)::time
 WHERE u.is_active AND nullif(btrim(u.attendance_id), '') IS NOT NULL AND btrim(u.attendance_id) NOT IN ('0', '-')
   AND btrim(coalesce(u.shift_time_in, '')) ~ '^\d{1,2}:\d{2}(:\d{2})?$'
   AND btrim(coalesce(u.shift_time_out, '')) ~ '^\d{1,2}:\d{2}(:\d{2})?$'
 ORDER BY btrim(u.attendance_id), (nullif(btrim(coalesce(u.salary_distribution, '')), '') IS NOT NULL) DESC,
          (coalesce(u.username, '') ~ '_uid'), u.created_at
ON CONFLICT (attendance_id, effective_from) DO NOTHING;

-- Managers from the old DRM ("underWork" = the user's manager), active members only.
CREATE TEMP TABLE _hr_umap ON COMMIT DROP AS
SELECT legacy_id, modern_id::uuid AS mid
  FROM migration_meta.migration_legacy_ids
 WHERE legacy_table = 'webxl_user' AND modern_table ILIKE '%users%';
CREATE INDEX ON _hr_umap (legacy_id);
ANALYZE _hr_umap;

INSERT INTO drm.user_team_members (manager_id, member_id)
SELECT DISTINCT ON (mem.mid) mm.mid, mem.mid
  FROM legacy_archive.webxl_user lu
  JOIN _hr_umap mem ON mem.legacy_id = lu.user_id::text
  JOIN _hr_umap mm  ON mm.legacy_id = btrim(lu."underWork"::text)
  JOIN drm.users u  ON u.id = mem.mid AND u.is_active
  JOIN drm.users mu ON mu.id = mm.mid
 WHERE nullif(btrim(lu."underWork"::text), '') IS NOT NULL AND btrim(lu."underWork"::text) <> '0'
   AND mm.mid <> mem.mid
   AND NOT EXISTS (SELECT 1 FROM drm.user_team_members x WHERE x.member_id = mem.mid)
 ORDER BY mem.mid
ON CONFLICT (manager_id, member_id) DO NOTHING;

-- Pakistan public holidays. Islamic dates follow the moon: marked tentative, confirm when announced.
INSERT INTO drm.hr_public_holidays (holiday_date, name, tentative) VALUES
  ('2026-12-25', 'Quaid-e-Azam Day / Christmas', false),
  ('2027-02-05', 'Kashmir Solidarity Day', false),
  ('2027-03-10', 'Eid-ul-Fitr', true),
  ('2027-03-11', 'Eid-ul-Fitr', true),
  ('2027-03-12', 'Eid-ul-Fitr', true),
  ('2027-03-23', 'Pakistan Day', false),
  ('2027-05-01', 'Labour Day', false),
  ('2027-05-16', 'Eid-ul-Adha', true),
  ('2027-05-17', 'Eid-ul-Adha', true),
  ('2027-05-18', 'Eid-ul-Adha', true),
  ('2027-05-28', 'Youm-e-Takbeer', false),
  ('2027-06-14', 'Ashura (9 Muharram)', true),
  ('2027-06-15', 'Ashura (10 Muharram)', true),
  ('2027-08-14', 'Independence Day', false),
  ('2027-08-15', '12 Rabi-ul-Awal (Eid Milad-un-Nabi)', true),
  ('2027-11-09', 'Iqbal Day', false),
  ('2027-12-25', 'Quaid-e-Azam Day / Christmas', false)
ON CONFLICT (holiday_date) DO NOTHING;
COMMIT;
