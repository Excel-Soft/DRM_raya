-- Rollback for legacy-gm-overrides-hutb-athz-20261215.sql
BEGIN;
DELETE FROM drm.legacy_gm_value_overrides WHERE legacy_id IN ('5545', '5202');
COMMIT;
