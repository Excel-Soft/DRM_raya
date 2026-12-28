BEGIN;
DROP INDEX IF EXISTS drm.uq_att_raw_office_uid_ts;
DROP TABLE IF EXISTS drm.attendance_devices;
COMMIT;
