BEGIN;
ALTER TABLE drm.remote_applications     DROP COLUMN IF EXISTS applicant_role, DROP COLUMN IF EXISTS approver_role;
ALTER TABLE drm.late_minute_adjustments DROP COLUMN IF EXISTS applicant_role, DROP COLUMN IF EXISTS approver_role;
COMMIT;
