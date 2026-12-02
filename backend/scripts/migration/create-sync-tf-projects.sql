-- SQL port of the old-DRM project transform for the incremental import:
--   tf_project(row) = run-wave7-batch-transform.mjs create_project (webxl_create_project -> drm.projects,
--                     entity create_project_row) + backfill-project-department-from-legacy.sql
--                     (department_type / service_type from webxl_quotation_services.dep_id).
-- Input: to_jsonb(legacy_archive.webxl_create_project row). Output: drm.projects columns (except id),
-- or {"_reject": reason}. Requires migration_meta.mig_trim / mig_ts.
-- Rollback: create-sync-tf-projects.rollback.sql
BEGIN;

-- dep_id -> department_type (same map in the transform and the backfill)
CREATE OR REPLACE FUNCTION migration_meta.mig_project_dept(dep text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE btrim(dep)
    WHEN '2' THEN 'SALES' WHEN '8' THEN 'SEO_SMM' WHEN '9' THEN 'PRODUCT_POSTING' WHEN '10' THEN 'DND'
    WHEN '13' THEN 'IT' WHEN '24' THEN 'MEDIA' WHEN '27' THEN 'SOFTWARE' WHEN '5' THEN 'SERVICE'
    ELSE 'LEGACY_DEP_' || btrim(dep) END
$$;

CREATE OR REPLACE FUNCTION migration_meta.tf_project(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  pk text := coalesce(j->>'pro_id', j->>'_legacy_pk');
  owner uuid; cust uuid; dept text; real_dept boolean := false;
  svc_key text := lower(regexp_replace(btrim(coalesce(j->>'project', '')), '\s+', ' ', 'g'));
  ts timestamp := coalesce(migration_meta.mig_ts(j->>'create_data'), now() AT TIME ZONE 'Europe/Berlin');
BEGIN
  -- owner = userMap(user_id) ?? userMap(manager) ?? fallback (first user)
  SELECT m.modern_id::uuid INTO owner FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = coalesce(j->>'user_id', 'null') LIMIT 1;
  IF owner IS NULL THEN
    SELECT m.modern_id::uuid INTO owner FROM migration_meta.migration_legacy_ids m
     WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = coalesce(j->>'manager', 'null') LIMIT 1;
  END IF;
  IF owner IS NULL THEN
    SELECT u.id INTO owner FROM drm.users u WHERE u.id = '5e27b8fb-b68b-4a2f-beee-50f14197cba3'::uuid;
  END IF;
  IF owner IS NULL THEN
    SELECT u.id INTO owner FROM drm.users u ORDER BY u.created_at, u.id LIMIT 1;
  END IF;
  IF owner IS NULL THEN RETURN jsonb_build_object('_reject', 'no_user'); END IF;

  SELECT m.modern_id::uuid INTO cust FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'customer' AND m.legacy_table = 'webxl_company' AND m.legacy_id = coalesce(j->>'com_id', 'null') LIMIT 1;

  IF svc_key <> '' THEN
    -- backfill: a real department (dep_id not '' / '0') wins; else the transform's dep '0' value
    SELECT migration_meta.mig_project_dept(qs.dep_id) INTO dept
      FROM legacy_archive.webxl_quotation_services qs
     WHERE lower(regexp_replace(btrim(qs.name), '\s+', ' ', 'g')) = svc_key
       AND btrim(qs.dep_id) NOT IN ('', '0')
     ORDER BY qs._archive_row_id DESC LIMIT 1;
    real_dept := dept IS NOT NULL;
    IF dept IS NULL THEN
      SELECT migration_meta.mig_project_dept(qs.dep_id) INTO dept
        FROM legacy_archive.webxl_quotation_services qs
       WHERE lower(regexp_replace(btrim(qs.name), '\s+', ' ', 'g')) = svc_key AND btrim(qs.dep_id) <> ''
       ORDER BY qs._archive_row_id DESC LIMIT 1;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'customer_id', cust,
    'name', left(coalesce(migration_meta.mig_trim(j->>'project'), 'Project ' || pk), 500),
    'description', migration_meta.mig_trim(j->>'detail'),
    'owner_user_id', owner,
    'project_type', 'INVOICE_ROOT',
    'department_type', dept,
    -- service name (the backfill's intent; on migrated rows it was only filled where the department
    -- changed, so 7,752 of them are empty — new rows always get it)
    'service_type', migration_meta.mig_trim(j->>'project'),
    'status', 'Active',
    'start_date', to_jsonb(ts AT TIME ZONE 'Europe/Berlin'),
    'created_at', to_jsonb(ts AT TIME ZONE 'Europe/Berlin'),
    'updated_at', to_jsonb(ts AT TIME ZONE 'Europe/Berlin')
  );
END $$;

COMMIT;
