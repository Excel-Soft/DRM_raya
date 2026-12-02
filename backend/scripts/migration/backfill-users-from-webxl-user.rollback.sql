-- Restore the drm.users fields exactly as they were before backfill-users-from-webxl-user.sql.
BEGIN;
UPDATE drm.users u SET
  attendance_id = b.attendance_id, father_husband_name = b.father_husband_name, passport_cnic = b.passport_cnic,
  guardian_mobile = b.guardian_mobile, facebook_id = b.facebook_id, date_of_birth = b.date_of_birth,
  join_date = b.join_date, gender = b.gender, address = b.address, under_works = b.under_works,
  shift_time_in = b.shift_time_in, shift_time_out = b.shift_time_out, basic_salary = b.basic_salary,
  daily_allowance = b.daily_allowance, mobile_allowance = b.mobile_allowance, admin_allowance = b.admin_allowance,
  conveyance_allowance = b.conveyance_allowance, relaxation_minutes = b.relaxation_minutes,
  increment = b.increment, salary_distribution = b.salary_distribution, country = b.country, updated_at = now()
FROM migration_meta.users_backfill_20261130 b
WHERE u.id = b.id;
DROP TABLE migration_meta.users_backfill_20261130;
COMMIT;
