-- SQL port of the first-migration transform for follow-up service lines, used by the
-- incremental old-DRM import (same conventions as create-sync-tf-tasks.sql):
--   tf_follow_up_service_line(row) = run-wave5-highvolume-transform.mjs (module follow_up_services)
--                                   webxl_follow_up_services -> drm.follow_up_service_lines
--                                   (entity follow_up_service_line)
-- plus customer_id, which ddl/18_follow_up_service_lines_customer_id.sql filled afterwards
-- from the line's follow-up (drm.follow_ups.customer_id).
-- Input: to_jsonb(legacy_archive.webxl_follow_up_services row). Output: the drm columns the
-- original INSERT set (except id), or {"_reject": reason}.
-- Requires migration_meta.mig_trim / mig_ts (create-incremental-sync-functions.sql).
-- Rollback: create-sync-tf-followup-services.rollback.sql
BEGIN;

-- Original: followMap.get(String(follow_up_id))  (exact match; unmapped -> reject 'unmapped_followup')
--           attrMap.get(String(service_id)) ?? null, userMap.get(String(x)) ?? null  (exact, no trim)
--           text fields trimOrNull(); next_date / created_at / updated_at parseTs() into timestamptz
--           columns -> the Berlin wall clock (node-pg sent the local JS Date with its offset).
CREATE OR REPLACE FUNCTION migration_meta.tf_follow_up_service_line(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  fid text;
  cust uuid;
  attr uuid;
  u_mgr uuid; u_sm uuid; u_hod uuid; u_add uuid;
BEGIN
  SELECT m.modern_id INTO fid FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'followup' AND m.legacy_table = 'webxl_followup'
     AND m.legacy_id = coalesce(j->>'follow_up_id', 'null')
   LIMIT 1;
  IF fid IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_followup'); END IF;

  -- uuid compare so the primary-key index is used (fu.id::text = fid scanned 988k rows per line)
  SELECT fu.customer_id INTO cust FROM drm.follow_ups fu WHERE fu.id = fid::uuid;

  SELECT m.modern_id::uuid INTO attr FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'attribute_row' AND m.legacy_table = 'webxl_attribute'
     AND m.legacy_id = coalesce(j->>'service_id', 'null') LIMIT 1;
  SELECT m.modern_id::uuid INTO u_mgr FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = coalesce(j->>'manager_id', 'null') LIMIT 1;
  SELECT m.modern_id::uuid INTO u_sm FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = coalesce(j->>'sm_id', 'null') LIMIT 1;
  SELECT m.modern_id::uuid INTO u_hod FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = coalesce(j->>'hod_id', 'null') LIMIT 1;
  SELECT m.modern_id::uuid INTO u_add FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = coalesce(j->>'added_by', 'null') LIMIT 1;

  RETURN jsonb_build_object(
    'follow_up_id', fid,
    'legacy_service_id', migration_meta.mig_trim(j->>'service_id'),
    'attribute_id', attr,
    'service_type', migration_meta.mig_trim(j->>'service_type'),
    'service_grade', migration_meta.mig_trim(j->>'service_grade'),
    'service_comment', migration_meta.mig_trim(j->>'service_comment'),
    'manager_id', u_mgr,
    'manager_comment', migration_meta.mig_trim(j->>'manager_comment'),
    'sm_id', u_sm,
    'sm_comment', migration_meta.mig_trim(j->>'sm_comment'),
    'hod_id', u_hod,
    'hod_comment', migration_meta.mig_trim(j->>'hod_comment'),
    'purpose', migration_meta.mig_trim(j->>'purpose'),
    'method', migration_meta.mig_trim(j->>'method'),
    'next_date', to_jsonb(migration_meta.mig_ts(j->>'next_date') AT TIME ZONE 'Europe/Berlin'),
    'note', migration_meta.mig_trim(j->>'note'),
    'talk_time', migration_meta.mig_trim(j->>'talk_time'),
    'added_by', u_add,
    'legacy_created_at', to_jsonb(migration_meta.mig_ts(j->>'created_at') AT TIME ZONE 'Europe/Berlin'),
    'legacy_updated_at', to_jsonb(migration_meta.mig_ts(j->>'updated_at') AT TIME ZONE 'Europe/Berlin'),
    'customer_id', cust
  );
END $$;

COMMIT;
