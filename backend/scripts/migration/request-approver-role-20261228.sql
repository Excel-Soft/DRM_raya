-- 2026-12-28 (user-approved): Remote Application / Late Minute Adjustment go to the manager's
-- matching role (software_executive → software_manager, sales_executive → sales_manager, …).
-- applicant_role = active role the request was sent from; approver_role = manager role that sees /
-- decides it (NULL = any role, as before). Additive only.
-- Rollback: request-approver-role-20261228.rollback.sql
BEGIN;
SET LOCAL statement_timeout = '60s';
ALTER TABLE drm.remote_applications      ADD COLUMN IF NOT EXISTS applicant_role text NULL;
ALTER TABLE drm.remote_applications      ADD COLUMN IF NOT EXISTS approver_role  text NULL;
ALTER TABLE drm.late_minute_adjustments  ADD COLUMN IF NOT EXISTS applicant_role text NULL;
ALTER TABLE drm.late_minute_adjustments  ADD COLUMN IF NOT EXISTS approver_role  text NULL;
COMMIT;
