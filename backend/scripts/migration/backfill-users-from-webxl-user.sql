-- Backfill drm.users profile + salary fields that the original user migration left empty,
-- from legacy_archive.webxl_user (read-only source; nothing in legacy_archive is changed).
-- Only EMPTY targets are filled (NULL / '' ; for money fields also '0'); existing values stay.
-- Previous values of every touched row are saved in migration_meta.users_backfill_20261130
-- so backfill-users-from-webxl-user.rollback.sql can restore them exactly.
BEGIN;

CREATE TABLE IF NOT EXISTS migration_meta.users_backfill_20261130 AS
SELECT u.id, u.attendance_id, u.father_husband_name, u.passport_cnic, u.guardian_mobile, u.facebook_id,
       u.date_of_birth, u.join_date, u.gender, u.address, u.under_works, u.shift_time_in, u.shift_time_out,
       u.basic_salary, u.daily_allowance, u.mobile_allowance, u.admin_allowance, u.conveyance_allowance,
       u.relaxation_minutes, u.increment, u.salary_distribution, u.country, now() AS backed_up_at
  FROM drm.users u
  JOIN migration_meta.migration_legacy_ids x
    ON x.entity_type = 'user' AND x.legacy_table = 'webxl_user' AND x.modern_id = u.id::text;

WITH src AS (
  SELECT x.modern_id::uuid AS uid, l.*,
         CASE WHEN coalesce(l."underWork", '') IN ('', '0') THEN 'main' ELSE uw.modern_id END AS under_works_new
    FROM legacy_archive.webxl_user l
    JOIN migration_meta.migration_legacy_ids x
      ON x.entity_type = 'user' AND x.legacy_table = 'webxl_user' AND x.legacy_id = l.user_id
    LEFT JOIN migration_meta.migration_legacy_ids uw
      ON uw.entity_type = 'user' AND uw.legacy_table = 'webxl_user' AND uw.legacy_id = l."underWork"
)
UPDATE drm.users u SET
  attendance_id        = CASE WHEN nullif(btrim(u.attendance_id), '') IS NULL THEN nullif(btrim(s.att_id), '') ELSE u.attendance_id END,
  father_husband_name  = CASE WHEN nullif(btrim(u.father_husband_name), '') IS NULL THEN nullif(btrim(s.fname), '') ELSE u.father_husband_name END,
  passport_cnic        = CASE WHEN nullif(btrim(u.passport_cnic), '') IS NULL THEN nullif(btrim(s.cinc), '') ELSE u.passport_cnic END,
  guardian_mobile      = CASE WHEN nullif(btrim(u.guardian_mobile), '') IS NULL THEN nullif(btrim(s."guardiansNumber"), '') ELSE u.guardian_mobile END,
  facebook_id          = CASE WHEN nullif(btrim(u.facebook_id), '') IS NULL THEN nullif(btrim(s."facebookId"), '') ELSE u.facebook_id END,
  date_of_birth        = CASE WHEN nullif(btrim(u.date_of_birth), '') IS NULL AND s.dob ~ '^[12]\d{3}-\d{2}-\d{2}' THEN left(s.dob, 10) ELSE u.date_of_birth END,
  join_date            = CASE WHEN nullif(btrim(u.join_date), '') IS NULL AND s."joinDate" ~ '^[12]\d{3}-\d{2}-\d{2}' THEN left(s."joinDate", 10) ELSE u.join_date END,
  gender               = CASE WHEN nullif(btrim(u.gender), '') IS NULL THEN nullif(btrim(s.gender), '') ELSE u.gender END,
  address              = CASE WHEN nullif(btrim(u.address), '') IS NULL THEN nullif(btrim(s.address), '') ELSE u.address END,
  under_works          = CASE WHEN nullif(btrim(u.under_works), '') IS NULL THEN s.under_works_new ELSE u.under_works END,
  shift_time_in        = CASE WHEN nullif(btrim(u.shift_time_in), '') IS NULL THEN nullif(btrim(s."timeIn"), '') ELSE u.shift_time_in END,
  shift_time_out       = CASE WHEN nullif(btrim(u.shift_time_out), '') IS NULL THEN nullif(btrim(s."timeOut"), '') ELSE u.shift_time_out END,
  basic_salary         = CASE WHEN coalesce(nullif(btrim(u.basic_salary), ''), '0') ~ '^0+(\.0+)?$' AND nullif(btrim(s."basicSalary"), '') IS NOT NULL THEN btrim(s."basicSalary") ELSE u.basic_salary END,
  daily_allowance      = CASE WHEN coalesce(nullif(btrim(u.daily_allowance), ''), '0') ~ '^0+(\.0+)?$' AND nullif(btrim(s."dailyAll"), '') IS NOT NULL THEN btrim(s."dailyAll") ELSE u.daily_allowance END,
  mobile_allowance     = CASE WHEN coalesce(nullif(btrim(u.mobile_allowance), ''), '0') ~ '^0+(\.0+)?$' AND nullif(btrim(s."mobileAll"), '') IS NOT NULL THEN btrim(s."mobileAll") ELSE u.mobile_allowance END,
  admin_allowance      = CASE WHEN coalesce(nullif(btrim(u.admin_allowance), ''), '0') ~ '^0+(\.0+)?$' AND nullif(btrim(s."adminAll"), '') IS NOT NULL THEN btrim(s."adminAll") ELSE u.admin_allowance END,
  conveyance_allowance = CASE WHEN coalesce(nullif(btrim(u.conveyance_allowance), ''), '0') ~ '^0+(\.0+)?$' AND nullif(btrim(s."conveyanceAll"), '') IS NOT NULL THEN btrim(s."conveyanceAll") ELSE u.conveyance_allowance END,
  relaxation_minutes   = CASE WHEN coalesce(nullif(btrim(u.relaxation_minutes), ''), '0') ~ '^0+$' AND nullif(btrim(s."relaxationMin"), '') IS NOT NULL THEN btrim(s."relaxationMin") ELSE u.relaxation_minutes END,
  increment            = CASE WHEN nullif(btrim(u.increment), '') IS NULL THEN nullif(btrim(s.increment), '') ELSE u.increment END,
  -- old ids "54470,54471" -> new user ids (format read by the attendance Excel import)
  salary_distribution  = CASE WHEN nullif(btrim(u.salary_distribution), '') IS NULL THEN (
                           SELECT nullif(string_agg(m.modern_id, ',' ORDER BY p.ord), '')
                             FROM unnest(string_to_array(s.salary_distribution, ',')) WITH ORDINALITY AS p(v, ord)
                             JOIN migration_meta.migration_legacy_ids m
                               ON m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = btrim(p.v)
                         ) ELSE u.salary_distribution END,
  country              = CASE WHEN nullif(btrim(u.country), '') IS NULL THEN nullif(btrim(s.country), '') ELSE u.country END,
  updated_at = now()
FROM src s
WHERE u.id = s.uid;

COMMIT;
