-- Rollback for legacy-gm-value-overrides-20261215.sql
-- Readers must be switched back to legacy_archive.webxl_verify_gm before dropping the view.
BEGIN;
DROP VIEW IF EXISTS drm.webxl_verify_gm_effective;
DROP TABLE IF EXISTS drm.legacy_gm_value_overrides;
COMMIT;
