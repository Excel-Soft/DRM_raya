-- SQL port of the old-DRM user transform for the incremental import:
--   tf_user(row) = run-users-transform.mjs (webxl_user + webxl_login -> drm.users, entity user)
--                  + later fixes on migrated users: full_name = name, consolidate-posting-executive-role.sql,
--                    backfill-users-from-webxl-user.sql (profile + salary fields, under_works / salary
--                    distribution mapped to new user ids).
-- Input: to_jsonb(legacy_archive.webxl_user row). Output: drm.users columns (except id), or {"_reject": reason}.
-- password_hash: bcrypt of the old login password (pgcrypto); no old login -> an unusable random hash
-- (admin resets it). Requires migration_meta.mig_trim / mig_ts and pgcrypto.
-- Rollback: create-sync-tf-users.rollback.sql
BEGIN;

-- legacy-role-map.mjs legacyRoleNameToAppRole()
CREATE OR REPLACE FUNCTION migration_meta.mig_role_key(nm text) RETURNS text
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE n text;
BEGIN
  IF nm IS NULL OR nm = '' THEN RETURN 'sales_executive'; END IF;
  n := lower(btrim(nm));
  n := regexp_replace(n, 'd\s*&\s*d', 'dd', 'g');
  n := replace(n, '&', '');
  n := regexp_replace(n, '[\s-]+', '_', 'g');
  n := regexp_replace(n, '_+', '_', 'g');
  n := regexp_replace(n, '(^|_)d_?n_?d(?=_|$)', '\1dd', 'g');
  n := regexp_replace(n, '(^|_)d_d(?=_|$)', '\1dd', 'g');
  IF n IN ('admin', 'administrator', 'adm', 'super_admin', 'junior_admin') THEN RETURN 'admin'; END IF;
  IF n = 'super_hod' OR n LIKE '%super_hod%' THEN RETURN 'super_hod'; END IF;
  IF n = 'hod' OR n = 'h.o.d' OR (n LIKE '%head%' AND n LIKE '%hod%') THEN RETURN 'hod'; END IF;
  IF n LIKE '%lead%' AND n LIKE '%manager%' THEN RETURN 'lead_manager'; END IF;
  IF n LIKE '%lead%' AND n LIKE '%exec%' THEN RETURN 'lead_executive'; END IF;
  IF n LIKE '%verification%' AND n LIKE '%manager%' THEN RETURN 'verification_manager'; END IF;
  IF n LIKE '%complaint%' AND n LIKE '%manager%' THEN RETURN 'complaint_manager'; END IF;
  IF n LIKE '%marketing%' AND n LIKE '%manager%' THEN RETURN 'marketing_manager'; END IF;
  IF n LIKE '%qa%' AND n LIKE '%manager%' THEN RETURN 'qa_manager'; END IF;
  IF n LIKE '%software%' AND n LIKE '%manager%' THEN RETURN 'software_manager'; END IF;
  IF n LIKE '%software%' AND (n LIKE '%exec%' OR n LIKE '%exce%') THEN RETURN 'software_executive'; END IF;
  IF n LIKE '%it%' AND n LIKE '%manager%' THEN RETURN 'it_manager'; END IF;
  IF n LIKE '%it%' AND n LIKE '%exec%' THEN RETURN 'it_executive'; END IF;
  IF n LIKE '%product%' AND n LIKE '%exec%' THEN RETURN 'product_posting_executive'; END IF;
  IF n LIKE '%product%' AND (n LIKE '%manage%') THEN RETURN 'product_posting_manager'; END IF;
  IF n LIKE '%posting%' AND n LIKE '%exec%' THEN RETURN 'product_posting_executive'; END IF;
  IF n LIKE '%posting%' AND n LIKE '%assistant%' THEN RETURN 'sales_assistant_manager'; END IF;
  IF n LIKE '%posting%' AND n LIKE '%manager%' THEN RETURN 'product_posting_manager'; END IF;
  IF n LIKE '%seo%' OR n LIKE '%smm%' THEN
    IF n LIKE '%exec%' THEN RETURN 'seo_smm_executive'; END IF;
    RETURN 'seo_smm_manager';
  END IF;
  IF n LIKE '%service%' AND n LIKE '%manager%' AND n NOT LIKE '%assistant%' THEN RETURN 'service_manager'; END IF;
  IF n LIKE '%service%' AND n LIKE '%assistant%' THEN RETURN 'service_assistant_manager'; END IF;
  IF n LIKE '%service%' AND n LIKE '%exec%' THEN RETURN 'service_executive'; END IF;
  IF n LIKE '%sales%' AND n LIKE '%manager%' AND n NOT LIKE '%assistant%' THEN RETURN 'sales_manager'; END IF;
  IF n LIKE '%assistant%' THEN RETURN 'sales_assistant_manager'; END IF;
  IF n LIKE '%sales%' AND n LIKE '%exec%' THEN RETURN 'sales_executive'; END IF;
  IF n LIKE '%account%' AND n NOT LIKE '%assistant%' THEN RETURN 'account_manager'; END IF;
  IF n LIKE '%dd%' AND n LIKE '%exec%' THEN RETURN 'dd_executive'; END IF;
  IF n LIKE '%dd%' AND (n LIKE '%manager%' OR n LIKE '%assistant%') THEN RETURN 'dd_manager'; END IF;
  IF n LIKE '%developer%' THEN RETURN 'developer'; END IF;
  IF n LIKE '%reception%' THEN RETURN 'reception_manager'; END IF;
  IF n = 'deactive' THEN RETURN 'sales_executive'; END IF;
  n := regexp_replace(regexp_replace(regexp_replace(n, '[^a-z0-9_]', '', 'g'), '_+', '_', 'g'), '^_+|_+$', '', 'g');
  RETURN coalesce(nullif(n, ''), 'sales_executive');
END $$;

-- parseLegacyRoleCsv + pickPrimaryRole: {roles: text[] (first-seen order), primary}
CREATE OR REPLACE FUNCTION migration_meta.mig_roles(csv text) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  keys text[] := ARRAY[]::text[];
  rid text; nm text; k text; p text;
BEGIN
  FOREACH rid IN ARRAY coalesce(string_to_array(coalesce(csv, ''), ','), ARRAY[]::text[]) LOOP
    rid := btrim(rid);
    CONTINUE WHEN rid = '';
    SELECT btrim(r.name) INTO nm FROM legacy_archive.webxl_role r WHERE btrim(r.id::text) = rid OR (rid ~ '^\d+$' AND btrim(r.id::text) = (rid::numeric)::text) LIMIT 1;
    k := migration_meta.mig_role_key(coalesce(nm, 'role_' || rid));
    IF NOT k = ANY(keys) THEN keys := keys || k; END IF;
    nm := NULL;
  END LOOP;
  FOREACH p IN ARRAY ARRAY['admin', 'super_hod', 'hod', 'sales_manager', 'service_manager', 'account_manager',
                           'lead_manager', 'developer', 'sales_executive'] LOOP
    IF p = ANY(keys) THEN RETURN jsonb_build_object('roles', to_jsonb(keys), 'primary', p); END IF;
  END LOOP;
  RETURN jsonb_build_object('roles', to_jsonb(keys), 'primary', coalesce(keys[1], 'sales_executive'));
END $$;

CREATE OR REPLACE FUNCTION migration_meta.tf_user(j jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  uid text := coalesce(j->>'user_id', j->>'_legacy_pk');
  nm text := migration_meta.mig_trim(j->>'name');
  lg record;
  role_csv text;
  rr jsonb;
  em text; em_l text; base_user text; uname text; n int := 0;
  uw text; sd text;
BEGIN
  IF nm IS NULL THEN RETURN jsonb_build_object('_reject', 'missing_name'); END IF;

  SELECT l.username, l.password, l.role_id INTO lg FROM legacy_archive.webxl_login l
   WHERE l.user_id::text = uid AND btrim(coalesce(l.password, '')) <> ''
   ORDER BY CASE WHEN btrim(coalesce(l.username, '')) <> '' THEN 0 ELSE 1 END, l.updated_at DESC NULLS LAST, l.id DESC
   LIMIT 1;

  role_csv := coalesce(migration_meta.mig_trim(j->>'roleId'), migration_meta.mig_trim(lg.role_id));
  rr := migration_meta.mig_roles(role_csv);

  -- email: own, else placeholder; taken -> local+uidN@domain -> placeholder (deriveEmail)
  em := coalesce(migration_meta.mig_trim(j->>'email'), 'legacy-user-' || uid || '@drm.migrated.local');
  IF EXISTS (SELECT 1 FROM drm.users WHERE lower(email) = lower(em)) THEN
    IF position('@' IN em) > 0
       AND NOT EXISTS (SELECT 1 FROM drm.users WHERE lower(email) = lower(split_part(em, '@', 1) || '+uid' || uid || '@' || split_part(em, '@', 2))) THEN
      em := split_part(em, '@', 1) || '+uid' || uid || '@' || split_part(em, '@', 2);
    ELSE
      em := 'legacy-user-' || uid || '@drm.migrated.local';
    END IF;
  END IF;
  -- username: login username, else email local part, else user_<id>; unique with _uid<id>[_n]
  base_user := left(coalesce(migration_meta.mig_trim(lg.username),
                             CASE WHEN position('@' IN coalesce(migration_meta.mig_trim(j->>'email'), '')) > 0
                                  THEN split_part(migration_meta.mig_trim(j->>'email'), '@', 1) END,
                             'user_' || uid), 120);
  uname := base_user;
  WHILE EXISTS (SELECT 1 FROM drm.users WHERE lower(username) = lower(uname)) LOOP
    n := n + 1;
    uname := left(base_user || '_uid' || uid || CASE WHEN n > 1 THEN '_' || n ELSE '' END, 120);
  END LOOP;

  -- under works: 0 / '' -> main, else the manager's new id
  uw := CASE WHEN coalesce(j->>'underWork', '') IN ('', '0') THEN 'main' ELSE
          (SELECT m.modern_id FROM migration_meta.migration_legacy_ids m
            WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = btrim(j->>'underWork') LIMIT 1) END;
  -- salary distribution: old ids "54470,54471" -> new user ids
  SELECT nullif(string_agg(m.modern_id, ',' ORDER BY p.ord), '') INTO sd
    FROM unnest(string_to_array(coalesce(j->>'salary_distribution', ''), ',')) WITH ORDINALITY AS p(v, ord)
    JOIN migration_meta.migration_legacy_ids m
      ON m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = btrim(p.v);

  RETURN jsonb_build_object(
    'name', nm,
    'full_name', nm,
    'username', uname,
    'email', em,
    'password_hash', CASE WHEN migration_meta.mig_trim(lg.password) IS NOT NULL
                          THEN public.crypt(lg.password, public.gen_salt('bf', 10))
                          ELSE public.crypt(gen_random_uuid()::text, public.gen_salt('bf', 10)) END,
    'role_id', CASE WHEN role_csv IN ('37', 'posting_executive') THEN 'product_posting_executive' ELSE role_csv END,
    'role', rr->>'primary',
    'roles', rr->'roles',
    'branch', coalesce(migration_meta.mig_trim(j->>'branch'), 'Lahore Gulburg'),
    'country', coalesce(migration_meta.mig_trim(j->>'country'), 'Pakistan'),
    'phone', migration_meta.mig_trim(j->>'officeNumber'),
    'is_active', true,
    -- backfill-users-from-webxl-user.sql
    'attendance_id', migration_meta.mig_trim(j->>'att_id'),
    'father_husband_name', migration_meta.mig_trim(j->>'fname'),
    'passport_cnic', migration_meta.mig_trim(j->>'cinc'),
    'guardian_mobile', migration_meta.mig_trim(j->>'guardiansNumber'),
    'facebook_id', migration_meta.mig_trim(j->>'facebookId'),
    'date_of_birth', CASE WHEN j->>'dob' ~ '^[12]\d{3}-\d{2}-\d{2}' THEN left(j->>'dob', 10) END,
    'join_date', CASE WHEN j->>'joinDate' ~ '^[12]\d{3}-\d{2}-\d{2}' THEN left(j->>'joinDate', 10) END,
    'gender', migration_meta.mig_trim(j->>'gender'),
    'address', migration_meta.mig_trim(j->>'address'),
    'under_works', uw,
    'shift_time_in', migration_meta.mig_trim(j->>'timeIn'),
    'shift_time_out', migration_meta.mig_trim(j->>'timeOut'),
    'basic_salary', coalesce(btrim(j->>'basicSalary'), '0'),
    'daily_allowance', btrim(j->>'dailyAll'),
    'mobile_allowance', btrim(j->>'mobileAll'),
    'admin_allowance', btrim(j->>'adminAll'),
    'conveyance_allowance', btrim(j->>'conveyanceAll'),
    'relaxation_minutes', btrim(j->>'relaxationMin'),
    'increment', migration_meta.mig_trim(j->>'increment'),
    'salary_distribution', sd
  );
END $$;

COMMIT;
