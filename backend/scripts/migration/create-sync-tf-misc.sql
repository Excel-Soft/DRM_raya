-- SQL ports of the first-migration transforms for the "misc" old-DRM tables, used by the
-- incremental old-DRM import (Admin -> Old Data Import, incremental/modules_misc.py).
-- Same conventions as create-incremental-sync-functions.sql / create-sync-tf-*.sql:
-- input to_jsonb(legacy_archive.<t> row), output the drm columns the original INSERT set
-- (except id) or {"_reject": reason} exactly where the original skipped the row.
--
--   tf_target_def(row)        webxl_setterget's definitions: webxl_terget -> drm.target_system_targets
--                             (entity target_system_target)       = migrate-legacy-targets.sql
--   tf_user_target(row)       webxl_setterget -> drm.target_system_user_targets
--                             (entity target_system_user_target)  = migrate-legacy-user-targets.sql
--   tf_day_target(row)        webxl_day_target -> drm.target_system_daily_targets
--                             (entity target_system_daily_target) = migrate-legacy-day-targets.sql
--   tf_kwa_record(row)        webxl_kwa -> drm.target_system_kwa_records (entity target_system_kwa_record)
--   tf_kwa_history(row)       webxl_kwa_history -> drm.target_system_kwa_history
--                             (entity target_system_kwa_history)  = migrate-legacy-kwa.sql
--   tf_posting_data(row)      webxl_posting_data -> drm.product_posting_data (entity posting_data_row)
--                             = run-wave5-highvolume-transform.mjs migratePostingData()
--   tf_posting_keyword(row)   webxl_posting_keywords -> drm.product_posting_data (entity posting_keyword_row)
--                             = run-wave6-batch-transform.mjs posting_keywords + fix-posting-keyword-dates.sql
--   tf_posting_mimg(row)      webxl_posting_mimg -> drm.legacy_posting_main_images (entity posting_mimg_row)
--                             = run-wave6-batch-transform.mjs posting_mimg
--   tf_event(row), tf_event_speaker(row), tf_event_menu(row), tf_event_duty(row)
--                             webxl_event / _speaker / _menu / _duty -> drm.events / event_speakers /
--                             event_menu_items / event_duties = migrate-legacy-events.sql
--   tf_event_attendee(row)    webxl_event_history -> drm.event_attendees = migrate-legacy-event-attendees.sql
--   tf_task_assign(row)       webxl_task_assign -> drm.legacy_task_assignments (entity task_assign_row)
--                             = run-wave5-highvolume-transform.mjs migrateTaskAssign()
--   tf_it_domain(name_key, before_run)
--                             webxl_sell + webxl_sell_products -> drm.it_domains (entity it_domain)
--                             = migrate-legacy-it-domains.sql. Not per row (one domain per NAME, built
--                             from every sale with that name and their product rows), so it is used by
--                             the custom step it_domains_sql() in incremental/modules_misc.py.
--
-- Later fixes folded in: fix-posting-keyword-dates.sql (keyword created_at = legacy date). No other
-- script in scripts/migration changed rows of these tables (ensure-target-system-schema.sql only added
-- columns; the rollback-legacy-*.sql files delete).
--
-- The SQL-file migrations cast with plain PostgreSQL casts (::timestamp / ::timestamptz under the
-- database time zone Europe/Berlin); those are reproduced with mig_misc_ts() (same cast, NULL instead
-- of an error). The JS ones use mig_trim / mig_ts like the other tf files.
-- Requires migration_meta.mig_trim / mig_ts (create-incremental-sync-functions.sql).
-- Rollback: create-sync-tf-misc.rollback.sql
BEGIN;

-- plain PostgreSQL text::timestamp cast (what the SQL migrations did), NULL when it would fail
CREATE OR REPLACE FUNCTION migration_meta.mig_misc_ts(v text) RETURNS timestamp
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  RETURN v::timestamp;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;

-- SQL migrations' numeric rule: btrim(x) ~ '^[0-9]+(\.[0-9]+)?$' -> numeric, else 0
CREATE OR REPLACE FUNCTION migration_meta.mig_misc_num(v text) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN btrim(v) ~ '^[0-9]+(\.[0-9]+)?$' THEN btrim(v)::numeric ELSE 0 END
$$;

-- ... and the integer one: btrim(x) ~ '^[0-9]+$' -> int, else 0
CREATE OR REPLACE FUNCTION migration_meta.mig_misc_int(v text) RETURNS integer
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN btrim(v) ~ '^[0-9]+$' THEN btrim(v)::int ELSE 0 END
$$;

-- old user id -> drm.users id as the SQL migrations did it: exact (untrimmed) legacy id, user must exist
CREATE OR REPLACE FUNCTION migration_meta.mig_misc_user(v text) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT u.id FROM migration_meta.migration_legacy_ids m
    JOIN drm.users u ON u.id = m.modern_id::uuid
   WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = v
   LIMIT 1
$$;

-- old user id -> mapping only, JS loadUserMap().get(String(x)) (exact key, null -> 'null', no user check)
CREATE OR REPLACE FUNCTION migration_meta.mig_misc_usermap(v text) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT m.modern_id::uuid FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = coalesce(v, 'null')
   LIMIT 1
$$;

-- ─── webxl_terget -> drm.target_system_targets ─────────────────────────────────────────
-- Original: only type = 'new' (what legacy targetcreate.php lists) -> else reject 'not_type_new'.
-- target_name (empty -> 'Untitled target'), package, reward/number/kwa/vas/conversion int
-- (^[0-9]+$ else 0), price/max_price/penalty(pleanty) numeric, bonus 1 -> 'Percentage %' else
-- 'Amount', amount = conversion text, category NULL, created_at = create_data::timestamp.
CREATE OR REPLACE FUNCTION migration_meta.tf_target_def(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF (j->>'type') IS DISTINCT FROM 'new' THEN RETURN jsonb_build_object('_reject', 'not_type_new'); END IF;
  RETURN jsonb_build_object(
    'target_name', coalesce(nullif(btrim(j->>'terget_name'), ''), 'Untitled target'),
    'package', nullif(btrim(j->>'package'), ''),
    'reward', migration_meta.mig_misc_int(j->>'reward'),
    'bonus', CASE WHEN btrim(j->>'bonus') = '1' THEN 'Percentage %' ELSE 'Amount' END,
    'price', migration_meta.mig_misc_num(j->>'price'),
    'max_price', migration_meta.mig_misc_num(j->>'max_amount'),
    'penalty', migration_meta.mig_misc_num(j->>'pleanty'),
    'amount', nullif(btrim(j->>'conversion'), ''),
    'number', migration_meta.mig_misc_int(j->>'target_number'),
    'kwa', migration_meta.mig_misc_int(j->>'kwa'),
    'vas', migration_meta.mig_misc_int(j->>'vas'),
    'conversion', migration_meta.mig_misc_int(j->>'conversion'),
    'category', NULL,
    -- create_data was always a valid timestamp (original cast would have aborted otherwise)
    'created_at', coalesce(migration_meta.mig_misc_ts(j->>'create_data'), localtimestamp)
  );
END $$;

-- ─── webxl_setterget -> drm.target_system_user_targets ─────────────────────────────────
-- Original joined webxl_terget (terget_id, type 'new') for the definition values and copied only
-- assignments still running on the run day (end_date >= 2026-11-16, the first-migration date;
-- older history is read from the archive by View Target "All History"). The cutoff is that fixed
-- date (not today), so an assignment made in old DRM after the snapshot is copied even when its
-- period has ended by the time of the import (it ran while the new app was live).
--   rejects: 'target_not_new' (no type-'new' definition), 'ended_before_migration' (end_date not
--            YYYY-MM-DD or < 2026-11-16), 'unmapped_user' (no mapping / user gone)
--   category: terget_cat 1..7 -> AB New Terget, Renewal Terget, VAS, Other, Team, Project Target,
--             PP Link, else Other; total = conversion + vas + kwa + reward;
--   start_date = start_date ('0000-00-00' -> NULL), end_date, sign_date = singDate,
--   created_at = singDate ?? now().
CREATE OR REPLACE FUNCTION migration_meta.tf_user_target(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  t legacy_archive.webxl_terget%ROWTYPE;
  uid uuid;
  ed text := j->>'end_date';
  conv numeric; vas numeric; kwa numeric; rew numeric;
  sd timestamp := migration_meta.mig_misc_ts(nullif(j->>'singDate', ''));
BEGIN
  SELECT * INTO t FROM legacy_archive.webxl_terget x WHERE x.terget_id = j->>'terget_id' AND x.type = 'new' LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('_reject', 'target_not_new'); END IF;
  IF ed IS NULL OR ed !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR ed < '2026-11-16' THEN
    RETURN jsonb_build_object('_reject', 'ended_before_migration');
  END IF;
  uid := migration_meta.mig_misc_user(j->>'user_id');
  IF uid IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_user'); END IF;
  conv := migration_meta.mig_misc_num(t.conversion); vas := migration_meta.mig_misc_num(t.vas);
  kwa := migration_meta.mig_misc_num(t.kwa); rew := migration_meta.mig_misc_num(t.reward);
  RETURN jsonb_build_object(
    'user_id', uid::text,
    'target_name', coalesce(nullif(btrim(t.terget_name), ''), 'Untitled target'),
    'category', CASE j->>'terget_cat' WHEN '1' THEN 'AB New Terget' WHEN '2' THEN 'Renewal Terget' WHEN '3' THEN 'VAS'
                     WHEN '4' THEN 'Other' WHEN '5' THEN 'Team' WHEN '6' THEN 'Project Target'
                     WHEN '7' THEN 'PP Link' ELSE 'Other' END,
    'target', coalesce(nullif(btrim(j->>'target_num'), ''), '0'),
    'price', migration_meta.mig_misc_num(t.price),
    'max_price', migration_meta.mig_misc_num(t.max_amount),
    'bonus', CASE WHEN btrim(t.bonus) = '1' THEN 'Percentage %' ELSE 'Amount' END,
    'vas', vas, 'kwa', kwa, 'reward', rew, 'conversion', conv,
    'total', conv + vas + kwa + rew,
    'start_date', migration_meta.mig_misc_ts(nullif(j->>'start_date', '0000-00-00')),
    'end_date', migration_meta.mig_misc_ts(ed),
    'sign_date', sd,
    'created_at', coalesce(sd, localtimestamp)
  );
END $$;

-- ─── webxl_day_target -> drm.target_system_daily_targets ───────────────────────────────
-- Original: id must be numeric (else skipped -> 'bad_id'); role = webxl_role.name of the role id
-- (empty/unknown -> the raw id); method = btrim(method); target int; created_at = create_date ?? now().
-- (The original reused the legacy id as row id; new rows get the serial - see modules_misc.py.)
CREATE OR REPLACE FUNCTION migration_meta.tf_day_target(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE rn text;
BEGIN
  IF coalesce(j->>'id', '') !~ '^[0-9]+$' THEN RETURN jsonb_build_object('_reject', 'bad_id'); END IF;
  SELECT r.name INTO rn FROM legacy_archive.webxl_role r WHERE r.id = j->>'role' LIMIT 1;
  RETURN jsonb_build_object(
    'role', coalesce(nullif(btrim(rn), ''), j->>'role'),
    'method', btrim(j->>'method'),
    'target', migration_meta.mig_misc_int(j->>'target'),
    'created_at', coalesce(migration_meta.mig_misc_ts(nullif(j->>'create_date', '')), localtimestamp)
  );
END $$;

-- ─── webxl_kwa -> drm.target_system_kwa_records ────────────────────────────────────────
-- Original: id must be numeric ('bad_id'). company = webxl_company.cname (company id = com_id)
-- ?? the mapped customer's company_name ?? 'Company #<com_id>'; employee = webxl_user.name ??
-- 'User #<user_id>'; kwa / remaining(remaning) numeric; detail trimmed of space/tab/CR/LF;
-- type ?? 'Kwa'; created_at = create_at ?? now(); reward 0; status 'Sell'; com_id; customer_id via
-- the webxl_company mapping (customer must exist).
CREATE OR REPLACE FUNCTION migration_meta.tf_kwa_record(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE cname text; cust uuid; cust_name text; uname text;
BEGIN
  IF coalesce(j->>'id', '') !~ '^[0-9]+$' THEN RETURN jsonb_build_object('_reject', 'bad_id'); END IF;
  SELECT lc.cname INTO cname FROM legacy_archive.webxl_company lc WHERE lc.id = j->>'com_id' LIMIT 1;
  SELECT c.id, c.company_name INTO cust, cust_name FROM migration_meta.migration_legacy_ids mc
    JOIN drm.customers c ON c.id = mc.modern_id::uuid
   WHERE mc.entity_type = 'customer' AND mc.legacy_table = 'webxl_company' AND mc.legacy_id = j->>'com_id' LIMIT 1;
  SELECT u.name INTO uname FROM legacy_archive.webxl_user u WHERE u.user_id = j->>'user_id' LIMIT 1;
  RETURN jsonb_build_object(
    'company', coalesce(nullif(btrim(cname), ''), cust_name, 'Company #' || (j->>'com_id')),
    'employee', coalesce(nullif(btrim(uname), ''), 'User #' || (j->>'user_id')),
    'kwa', migration_meta.mig_misc_num(j->>'kwa'),
    'detail', nullif(btrim(j->>'detail', E' \t\r\n'), ''),
    'remaining', migration_meta.mig_misc_num(j->>'remaning'),
    'type', coalesce(nullif(btrim(j->>'type'), ''), 'Kwa'),
    'created_at', coalesce(migration_meta.mig_misc_ts(nullif(j->>'create_at', '')), localtimestamp),
    'reward', 0,
    'status', 'Sell',
    'com_id', nullif(btrim(j->>'com_id'), ''),
    'customer_id', cust
  );
END $$;

-- ─── webxl_kwa_history -> drm.target_system_kwa_history ────────────────────────────────
-- Original: id numeric ('bad_id'); kwa_record_id = the copied record of kwa_id, or (record no longer
-- in the archive: 1 orphan "Used" row) the legacy kwa_id as is (0 if not numeric). New here: when
-- the record IS in the archive but was not copied (rejected, or skipped as a duplicate of a KWA made
-- in the new app) the row is rejected 'unmapped_kwa_record' instead of pointing at an unrelated id.
-- company = webxl_company.cname ?? 'Company #<com_id>'; employee = webxl_user.name ?? 'User #..';
-- amount = pay; action_type = type ?? 'Sell'; detail = kwa_detail_pay trimmed;
-- pay_date = created_at = pay_date ?? now().
CREATE OR REPLACE FUNCTION migration_meta.tf_kwa_history(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE rec int; cname text; uname text; ts timestamp;
BEGIN
  IF coalesce(j->>'id', '') !~ '^[0-9]+$' THEN RETURN jsonb_build_object('_reject', 'bad_id'); END IF;
  SELECT m.modern_id::int INTO rec FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'target_system_kwa_record' AND m.legacy_table = 'webxl_kwa' AND m.legacy_id = j->>'kwa_id';
  IF rec IS NULL THEN
    IF EXISTS (SELECT 1 FROM legacy_archive.webxl_kwa k WHERE k.id = j->>'kwa_id') THEN
      RETURN jsonb_build_object('_reject', 'unmapped_kwa_record');
    END IF;
    rec := CASE WHEN j->>'kwa_id' ~ '^[0-9]+$' THEN (j->>'kwa_id')::int ELSE 0 END;
  END IF;
  SELECT lc.cname INTO cname FROM legacy_archive.webxl_company lc WHERE lc.id = j->>'com_id' LIMIT 1;
  SELECT u.name INTO uname FROM legacy_archive.webxl_user u WHERE u.user_id = j->>'user_id' LIMIT 1;
  ts := coalesce(migration_meta.mig_misc_ts(nullif(j->>'pay_date', '')), localtimestamp);
  RETURN jsonb_build_object(
    'kwa_record_id', rec,
    'company', coalesce(nullif(btrim(cname), ''), 'Company #' || (j->>'com_id')),
    'employee', coalesce(nullif(btrim(uname), ''), 'User #' || (j->>'user_id')),
    'amount', migration_meta.mig_misc_num(j->>'pay'),
    'action_type', coalesce(nullif(btrim(j->>'type'), ''), 'Sell'),
    'detail', nullif(btrim(j->>'kwa_detail_pay', E' \t\r\n'), ''),
    'pay_date', ts,
    'created_at', ts
  );
END $$;

-- ─── webxl_posting_data -> drm.product_posting_data ────────────────────────────────────
-- Original: category = trimOrNull(categories) ?? 'Legacy' (first 500 chars); other_images =
-- JSON.parse(trimmed images) or, if that fails, the comma-split trimmed non-empty parts ([] when
-- empty); main_image = trimOrNull(mimg_id); status 'Migrated'; user_id = userMap.get(String(user_id))
-- ?? null (exact key); created_at = updated_at = now() (insert time).
CREATE OR REPLACE FUNCTION migration_meta.tf_posting_data(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE img text := migration_meta.mig_trim(j->>'images'); other jsonb := '[]'::jsonb;
BEGIN
  IF img IS NOT NULL THEN
    BEGIN
      other := img::jsonb;
    EXCEPTION WHEN others THEN
      SELECT coalesce(jsonb_agg(p ORDER BY o), '[]'::jsonb) INTO other
        FROM (SELECT migration_meta.mig_trim(x) AS p, o FROM unnest(string_to_array(img, ',')) WITH ORDINALITY u(x, o)) s
       WHERE p IS NOT NULL;
    END;
  END IF;
  RETURN jsonb_build_object(
    'category', left(coalesce(migration_meta.mig_trim(j->>'categories'), 'Legacy'), 500),
    'main_image', migration_meta.mig_trim(j->>'mimg_id'),
    'other_images', other,
    'status', 'Migrated',
    'user_id', migration_meta.mig_misc_usermap(j->>'user_id'),
    'created_at', localtimestamp,
    'updated_at', localtimestamp
  );
END $$;

-- ─── webxl_posting_keywords -> drm.product_posting_data ────────────────────────────────
-- Original: category = trimOrNull(category) ?? 'Legacy' (500 chars), title / keywords /
-- description(descp) trimmed, status 'Migrated', user_id = userMap.get(String(user_id)) ?? null,
-- created_at = updated_at = now(); then fix-posting-keyword-dates.sql: created_at = date::timestamp
-- where date starts YYYY-MM-DD.
CREATE OR REPLACE FUNCTION migration_meta.tf_posting_keyword(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN jsonb_build_object(
    'category', left(coalesce(migration_meta.mig_trim(j->>'category'), 'Legacy'), 500),
    'title', migration_meta.mig_trim(j->>'title'),
    'keywords', migration_meta.mig_trim(j->>'keywords'),
    'description', migration_meta.mig_trim(j->>'descp'),
    'status', 'Migrated',
    'user_id', migration_meta.mig_misc_usermap(j->>'user_id'),
    'created_at', CASE WHEN j->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
                       THEN coalesce(migration_meta.mig_misc_ts(j->>'date'), localtimestamp) ELSE localtimestamp END,
    'updated_at', localtimestamp
  );
END $$;

-- ─── webxl_posting_mimg -> drm.legacy_posting_main_images ──────────────────────────────
-- Original: user_id = userMap.get(String(user_id)) ?? null, category = trimOrNull(cat), image_ref =
-- trimOrNull(img), legacy_created_at = parseTs(create_date) (timestamptz column: the Berlin-local JS
-- Date, so the wall clock is read in Europe/Berlin). created_at = column default.
CREATE OR REPLACE FUNCTION migration_meta.tf_posting_mimg(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN jsonb_build_object(
    'user_id', migration_meta.mig_misc_usermap(j->>'user_id'),
    'category', migration_meta.mig_trim(j->>'cat'),
    'image_ref', migration_meta.mig_trim(j->>'img'),
    'legacy_created_at', to_jsonb(migration_meta.mig_ts(j->>'create_date') AT TIME ZONE 'Europe/Berlin')
  );
END $$;

-- ─── webxl_event -> drm.events ─────────────────────────────────────────────────────────
-- Original: only event_date YYYY-MM-DD, not 0000 (else 'bad_event_date'). name ?? 'Untitled event';
-- event_type = webxl_attribute.name (id = event_type, refId 9) ?? raw value; start/end_time = first 5
-- chars; venue = venu trimmed; amount numeric; attendee_count = attending int; map_url only http(s);
-- status = 'Completed' if the event date is before today else 'Draft'; notes = detail;
-- created_by = mapped user (must exist); created_at = updated_at = create_at::timestamptz (Berlin).
CREATE OR REPLACE FUNCTION migration_meta.tf_event(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE ed text := j->>'event_date'; att text; ts timestamptz;
BEGIN
  IF ed IS NULL OR ed !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR ed LIKE '0000%' OR migration_meta.mig_misc_ts(ed) IS NULL THEN
    RETURN jsonb_build_object('_reject', 'bad_event_date');
  END IF;
  SELECT a.name INTO att FROM legacy_archive.webxl_attribute a WHERE a.id = j->>'event_type' AND a."refId" = '9' LIMIT 1;
  ts := migration_meta.mig_misc_ts(j->>'create_at') AT TIME ZONE 'Europe/Berlin';
  RETURN jsonb_build_object(
    'name', coalesce(nullif(btrim(j->>'name'), ''), 'Untitled event'),
    'event_type', coalesce(att, j->>'event_type'),
    'event_date', ed::date,
    'start_time', nullif(left(j->>'start_time', 5), ''),
    'end_time', nullif(left(j->>'end_time', 5), ''),
    'venue', nullif(btrim(j->>'venu', E' \t\r\n'), ''),
    'amount', migration_meta.mig_misc_num(j->>'amount'),
    'attendee_count', migration_meta.mig_misc_int(j->>'attending'),
    'map_url', CASE WHEN btrim(j->>'map') ~* '^https?://' THEN btrim(j->>'map') END,
    'status', CASE WHEN ed::date < CURRENT_DATE THEN 'Completed' ELSE 'Draft' END,
    'notes', nullif(j->>'detail', ''),
    'created_by', migration_meta.mig_misc_user(j->>'user_id'),
    'created_at', ts,
    'updated_at', ts
  );
END $$;

-- event of a child row: legacy event id (event_name) -> copied drm.events row (must exist)
CREATE OR REPLACE FUNCTION migration_meta.mig_misc_event(v text) RETURNS drm.events
LANGUAGE sql STABLE AS $$
  SELECT e.* FROM migration_meta.migration_legacy_ids m JOIN drm.events e ON e.id = m.modern_id::uuid
   WHERE m.entity_type = 'event' AND m.legacy_table = 'webxl_event' AND m.legacy_id = v LIMIT 1
$$;

-- webxl_event_speaker -> drm.event_speakers. Original: only rows whose event was copied (else
-- 'unmapped_event'); speaker_name / topic raw; detail ''->NULL; times first 5 chars; created_at =
-- updated_at = create_at::timestamptz.
CREATE OR REPLACE FUNCTION migration_meta.tf_event_speaker(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE ev drm.events; ts timestamptz;
BEGIN
  ev := migration_meta.mig_misc_event(j->>'event_name');
  IF ev.id IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_event'); END IF;
  ts := migration_meta.mig_misc_ts(j->>'create_at') AT TIME ZONE 'Europe/Berlin';
  RETURN jsonb_build_object(
    'event_id', ev.id,
    'speaker_name', j->>'speaker',
    'topic', j->>'topic',
    'detail', nullif(j->>'detail', ''),
    'start_time', nullif(left(j->>'start_time', 5), ''),
    'end_time', nullif(left(j->>'end_time', 5), ''),
    'created_at', ts,
    'updated_at', ts
  );
END $$;

-- webxl_event_menu -> drm.event_menu_items. Original: event must be copied (menu rows of event 0 ->
-- 'unmapped_event'); item_name raw; amount numeric; status 'completed' when the event date is before
-- today else 'pending'; notes = detail; created_by = mapped user_id; created/updated = create_at.
CREATE OR REPLACE FUNCTION migration_meta.tf_event_menu(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE ev drm.events; ts timestamptz;
BEGIN
  ev := migration_meta.mig_misc_event(j->>'event_name');
  IF ev.id IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_event'); END IF;
  ts := migration_meta.mig_misc_ts(j->>'create_at') AT TIME ZONE 'Europe/Berlin';
  RETURN jsonb_build_object(
    'event_id', ev.id,
    'item_name', j->>'item',
    'amount', migration_meta.mig_misc_num(j->>'amount'),
    'status', CASE WHEN ev.event_date < CURRENT_DATE THEN 'completed' ELSE 'pending' END,
    'notes', nullif(j->>'detail', ''),
    'created_by', migration_meta.mig_misc_user(j->>'user_id'),
    'created_at', ts,
    'updated_at', ts
  );
END $$;

-- webxl_event_duty -> drm.event_duties. Original: event must be copied ('unmapped_event'); duty raw;
-- assigned_user_id = mapped duty_person; status by event date as for menu items; notes = detail;
-- created_by = mapped duty_create_person; created/updated = create_at.
CREATE OR REPLACE FUNCTION migration_meta.tf_event_duty(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE ev drm.events; ts timestamptz;
BEGIN
  ev := migration_meta.mig_misc_event(j->>'event_name');
  IF ev.id IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_event'); END IF;
  ts := migration_meta.mig_misc_ts(j->>'create_at') AT TIME ZONE 'Europe/Berlin';
  RETURN jsonb_build_object(
    'event_id', ev.id,
    'duty', j->>'duty',
    'assigned_user_id', migration_meta.mig_misc_user(j->>'duty_person'),
    'status', CASE WHEN ev.event_date < CURRENT_DATE THEN 'completed' ELSE 'pending' END,
    'notes', nullif(j->>'detail', ''),
    'created_by', migration_meta.mig_misc_user(j->>'duty_create_person'),
    'created_at', ts,
    'updated_at', ts
  );
END $$;

-- webxl_event_history -> drm.event_attendees. Original: event copied ('unmapped_event') and company
-- mapped to an existing customer ('unmapped_customer'); status Present if atten = present else Absent;
-- resulted_in_sale false; created_by = mapped user_id (user must exist); created_at = updated_at =
-- create_at read in Asia/Karachi (?? now()). One row per (event, customer): the latest mark wins
-- (handled by the module's exists guard + dedupe).
CREATE OR REPLACE FUNCTION migration_meta.tf_event_attendee(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE ev uuid; cust uuid; ts timestamptz;
BEGIN
  SELECT m.modern_id::uuid INTO ev FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'event' AND m.legacy_table = 'webxl_event' AND m.legacy_id = j->>'event_name' LIMIT 1;
  IF ev IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_event'); END IF;
  SELECT c.id INTO cust FROM migration_meta.migration_legacy_ids m JOIN drm.customers c ON c.id = m.modern_id::uuid
   WHERE m.entity_type = 'customer' AND m.legacy_table = 'webxl_company' AND m.legacy_id = j->>'com_id' LIMIT 1;
  IF cust IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_customer'); END IF;
  ts := coalesce(CASE WHEN j->>'create_at' ~ '^\d{4}-\d{2}-\d{2}'
                      THEN migration_meta.mig_misc_ts(j->>'create_at') AT TIME ZONE 'Asia/Karachi' END, now());
  RETURN jsonb_build_object(
    'event_id', ev,
    'customer_id', cust,
    'attendance_status', CASE WHEN lower(btrim(j->>'atten')) = 'present' THEN 'Present' ELSE 'Absent' END,
    'resulted_in_sale', false,
    'created_by', migration_meta.mig_misc_user(j->>'user_id'),
    'created_at', ts,
    'updated_at', ts
  );
END $$;

-- ─── webxl_task_assign -> drm.legacy_task_assignments ──────────────────────────────────
-- Original: user_id / assigned_by = mapLegacyUserId(user_id / assgin_by, fallback null) (trimmed,
-- ''/'0' -> NULL, unmapped -> NULL); legacy_task_id / legacy_pro_id / status(stauts) / hours / min /
-- links trimmed; assign_date = parseTs(assign_date) (timestamptz, Berlin wall clock); payload = the
-- 31 raw old columns below (row[k] ?? null). created_at = column default.
CREATE OR REPLACE FUNCTION migration_meta.tf_task_assign(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  cols text[] := ARRAY['hours', 'min', 'links', 'timespent', 'freetime', 'totalTimespent', 'stauts', 'last_update',
    'mng_status', 'final_links', 'mng_date', 'qa_status', 'qa_com', 'qa_date', 'fy_status', 'fy_com', 'fy_fdb',
    'fy_date', 'after_qa_changing', 'open_url', 'url_date', 'soft_com_id', 'soft_task_cname', 'soft_task_name',
    'soft_task_time', 'soft_task_day', 'soft_task_type', 'soft_task_piority', 'soft_task_due_date',
    'soft_task_detail', 'shifted_task'];
  payload jsonb;
BEGIN
  SELECT jsonb_object_agg(c, coalesce(j->c, 'null'::jsonb)) INTO payload FROM unnest(cols) c;
  RETURN jsonb_build_object(
    'legacy_task_id', migration_meta.mig_trim(j->>'task_id'),
    'legacy_pro_id', migration_meta.mig_trim(j->>'pro_id'),
    'user_id', migration_meta.mig_user(j->>'user_id'),
    'assigned_by', migration_meta.mig_user(j->>'assgin_by'),
    'assign_date', to_jsonb(migration_meta.mig_ts(j->>'assign_date') AT TIME ZONE 'Europe/Berlin'),
    'status', migration_meta.mig_trim(j->>'stauts'),
    'hours', migration_meta.mig_trim(j->>'hours'),
    'min', migration_meta.mig_trim(j->>'min'),
    'links', migration_meta.mig_trim(j->>'links'),
    'payload', payload
  );
END $$;

-- ─── webxl_sell (+ webxl_sell_products) -> drm.it_domains ──────────────────────────────
-- One domain per trimmed, lower-cased name. Original rules:
--   winner sale    = the latest sale (highest id) with that name; customer = its com_id mapping
--                    (customer must exist); cpanel_username = username (password never copied)
--   products       = per pro_type the latest row of the winner (end_date text DESC NULLS LAST, id DESC)
--   registry_id    = domain product key_id (it_registry), hosting_package_id = hosting key_id
--                    (it_hosting_package), server_id = hosting server_type (it_server)
--   activation_date = reg_date ?? domain end_date - 1 year; expiry / ssl / hosting expiry = end_date
--   status         = 'Inactive' when (domain product ?? hosting product) status = deactive, else Active
--   created_at     = reg_date ?? now(); updated_at = now()
-- before_run: compute the same from the archive as it was BEFORE that import run (rows it inserted
-- left out, rows it updated replaced by their old_row) -> the "old version" for the 3-way update.
-- Returns NULL when no sale has that name. Extra key _winner = the winner's legacy id.
CREATE OR REPLACE FUNCTION migration_meta.tf_it_domain(name_key text, before_run uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  w jsonb;
  pd jsonb; ph jsonb; ps jsonb;
  reg timestamp; pd_end timestamp;
BEGIN
  WITH s AS (
    SELECT coalesce(h.old_row, to_jsonb(a)) AS j
      FROM legacy_archive.webxl_sell a
      LEFT JOIN migration_meta.import_row_history h
        ON before_run IS NOT NULL AND h.run_id = before_run AND h.table_name = 'webxl_sell'
       AND h.archive_row_id = a._archive_row_id
     WHERE NOT (h.action IS NOT DISTINCT FROM 'insert'))
  SELECT j INTO w FROM s
   WHERE lower(btrim(j->>'domain_name')) = name_key AND nullif(btrim(j->>'domain_name'), '') IS NOT NULL
   ORDER BY (j->>'id')::int DESC LIMIT 1;
  IF w IS NULL THEN RETURN NULL; END IF;
  -- latest product row per type of the winner sale
  WITH p AS (
    SELECT coalesce(h.old_row, to_jsonb(a)) AS j
      FROM legacy_archive.webxl_sell_products a
      LEFT JOIN migration_meta.import_row_history h
        ON before_run IS NOT NULL AND h.run_id = before_run AND h.table_name = 'webxl_sell_products'
       AND h.archive_row_id = a._archive_row_id
     WHERE NOT (h.action IS NOT DISTINCT FROM 'insert')),
  pw AS (
    SELECT DISTINCT ON (lower(j->>'pro_type')) lower(j->>'pro_type') AS t, j
      FROM p WHERE j->>'sell_id' = w->>'id'
     ORDER BY lower(j->>'pro_type'), j->>'end_date' DESC NULLS LAST, (j->>'id')::int DESC)
  SELECT max(j::text) FILTER (WHERE t = 'domain')::jsonb, max(j::text) FILTER (WHERE t = 'hosting')::jsonb,
         max(j::text) FILTER (WHERE t = 'ssl')::jsonb
    INTO pd, ph, ps FROM pw;
  reg := CASE WHEN w->>'reg_date' ~ '^\d{4}-\d{2}-\d{2}$' AND w->>'reg_date' <> '0000-00-00'
              THEN migration_meta.mig_misc_ts(w->>'reg_date') END;
  pd_end := CASE WHEN pd->>'end_date' ~ '^\d{4}-\d{2}-\d{2}$' AND pd->>'end_date' <> '0000-00-00'
                 THEN migration_meta.mig_misc_ts(pd->>'end_date') END;
  RETURN jsonb_build_object(
    '_winner', w->>'id',
    'customer_id', (SELECT m.modern_id::uuid FROM migration_meta.migration_legacy_ids m
                     WHERE m.entity_type = 'customer' AND m.legacy_table = 'webxl_company' AND m.legacy_id = w->>'com_id'
                       AND EXISTS (SELECT 1 FROM drm.customers c WHERE c.id = m.modern_id::uuid) LIMIT 1),
    'domain_name', btrim(w->>'domain_name'),
    'registry_id', (SELECT m.modern_id::uuid FROM migration_meta.migration_legacy_ids m
                     WHERE m.entity_type = 'it_registry' AND m.legacy_table = 'webxl_registry' AND m.legacy_id = pd->>'key_id'),
    'server_id', (SELECT m.modern_id::uuid FROM migration_meta.migration_legacy_ids m
                   WHERE m.entity_type = 'it_server' AND m.legacy_table = 'webxl_servers' AND m.legacy_id = ph->>'server_type'),
    'hosting_package_id', (SELECT m.modern_id::uuid FROM migration_meta.migration_legacy_ids m
                            WHERE m.entity_type = 'it_hosting_package' AND m.legacy_table = 'webxl_package' AND m.legacy_id = ph->>'key_id'),
    'cpanel_username', nullif(btrim(w->>'username'), ''),
    'activation_date', coalesce(reg, pd_end - interval '1 year'),
    'expiry_date', pd_end,
    'ssl_expiry_date', CASE WHEN ps->>'end_date' ~ '^\d{4}-\d{2}-\d{2}$' AND ps->>'end_date' <> '0000-00-00'
                            THEN migration_meta.mig_misc_ts(ps->>'end_date') END,
    'hosting_expiry_date', CASE WHEN ph->>'end_date' ~ '^\d{4}-\d{2}-\d{2}$' AND ph->>'end_date' <> '0000-00-00'
                                THEN migration_meta.mig_misc_ts(ph->>'end_date') END,
    'status', CASE WHEN (CASE WHEN pd IS NOT NULL THEN lower(coalesce(pd->>'status', ''))
                              WHEN ph IS NOT NULL THEN lower(coalesce(ph->>'status', '')) ELSE '' END) = 'deactive'
                   THEN 'Inactive' ELSE 'Active' END,
    'created_at', coalesce(reg, localtimestamp),
    'updated_at', localtimestamp
  );
END $$;

COMMIT;
