-- SQL ports of the old-DRM GM-side extra transforms for the incremental import
-- (scripts/migration/incremental/modules_gm.py). Each tf_*(j jsonb) takes to_jsonb(legacy_archive.<t> row)
-- (or an import_row_history.old_row) and returns the drm columns the first migration's INSERT set
-- (except id, see vas), or {"_reject": reason} exactly where the original rejected.
--
--   tf_temp_gm(row)           webxl_tem_gm -> drm.temp_gm_entries (entity temp_gm) = migrate-legacy-temp-gm.sql
--       company_name = trimmed cname, else the mapped customer's company_name (com_id, exact), else '-'
--       person_name  = trimmed legacy_archive.webxl_user.name of user_id (exact), else '-'
--       amount       = digits/dots of amount, '' -> 0;  amount_type '' / 'Pkr' -> 'PKR' else upper(trim)
--       reason = trimmed reasion else '-';  comment = trimmed or NULL
--       status = lower(trim(status)) else 'pending'
--       created_by = created_by_user_id = user mapping of add_by (only when that user still exists)
--       created_at = create_at (UTC in old DRM) converted to Europe/Berlin wall clock (second step of the
--                    script, server TimeZone = Europe/Berlin); undated -> now()
--       updated_at = delete_date ?? raw create_at ?? now() (naive values read as Europe/Berlin)
--       old 'deleted' -> is_deleted, deleted_at = delete_date, delete_reason 'Deleted in old DRM'
--       (new: an amount that is not a number after stripping -> _reject invalid_amount; the script
--        would have failed on it, none exists)
--   tf_refund_gm(row)         webxl_refund_gm -> drm.refund_gm_entries (entity refund_gm) = migrate-legacy-refund-gm.sql
--       only refunds still active in the old DRM (delete_date empty and status <> 'deleted');
--       the others -> _reject deleted_in_old_drm (the script skipped them; the app deletes refunds outright)
--       company/person/amount/amount_type/comment/status as temp GM; created_by_user_id = add_by user,
--       else the earliest admin; created_at = create_at UTC -> Europe/Berlin, else now(). gm_entry_id NULL
--       (old refunds were per company, not per GM).
--   tf_gmaccount(row)         webxl_gmaccount -> drm.legacy_gm_accounts (gmaccount_row) = run-wave6 gmaccount
--       customer_id = customerMap(com_id) ?? NULL, sales_person_id = userMap(user_id) ?? NULL (exact String()),
--       bv_date = parseTs(bvDate) ?? parseTs(user_bv_date), start/end/last_start/last_expire = parseTs(...),
--       renewal = trimOrNull(renwal), payload = the 13 selected columns as text. Never rejects.
--       (create-legacy-gmaccount-bv-overrides.sql keeps app edits in drm.legacy_gmaccount_bv_overrides,
--        keyed by the old id — it never changed these rows, nothing to port.)
--   tf_gmaccount_history(row) webxl_gmaccount_history -> drm.legacy_gm_account_history (gmaccount_history_row)
--       customer unmapped -> _reject unmapped_customer; user_id = userMap(user_id) ?? userMap(addBy);
--       title = trimOrNull; bv_date / bv_expire = parseTs; payload = 8 selected columns.
--   tf_dollar_pay(row)        webxl_dollar_pay -> drm.legacy_dollar_pay (dollar_pay_row) = run-wave7 dollar_pay
--       user unmapped -> _reject unmapped_user; customer_id = customerMap(com_id) ?? NULL;
--       legacy_gm_id = trimOrNull(gmid) (old GM id as text, like the first migration — not a gm_entries uuid);
--       payload = id::bigint (as text), legacy_pk = id, user_id, com_id, gmid, dollars, pkr_amount, pay_date, create_at.
--   tf_verify_gm_cash(row)    webxl_verify_gm_cash -> drm.legacy_verify_gm_cash (verify_gm_cash_row) = run-wave6
--       customer unmapped -> _reject unmapped_customer; user_id = userMap(user_id) ?? NULL;
--       legacy_gm_id = trimOrNull(gmid); pkr / total_balance = money(v, null); payload = 7 selected columns.
--   tf_verify_gm_delay(row)   webxl_verify_gm_delay_amount -> drm.legacy_verify_gm_delay (verify_gm_delay_row) = run-wave6
--       customer unmapped -> _reject unmapped_customer; user_id = userMap(user_id) ?? NULL;
--       legacy_gm_id = trimOrNull(gmid); payload = the whole archive row (SELECT *), as node-postgres
--       serialised it: _archive_row_id (bigint) as text, _ingested_at as JS toISOString() (UTC, ms, 'Z').
--       (gm_partial_receipts / gm_entries.installments from the same old table are sync_modern.gm_installments_sql.)
--   tf_vas_comm_final(row)    webxl_vas_comm_final -> drm.webxl_vas_comm_final (webxl_vas_comm_final_row)
--       = run-pilot-transform.mjs COL_MAP + add-vas-comm-final-verify-columns.sql (total_amount, user_status_date).
--       id = old id (the table keeps the old ids; the app joins the archive on _legacy_pk = id), user_id = old
--       user id (integer, not mapped). int = JS Number(trim) truncated ('' -> NULL), decimal = trim, commas
--       removed, -?\d+(\.\d+)?, text = raw ('' -> NULL, no trim), timestamp = trim, 0000-00-00 -> NULL,
--       new Date(s.replace(' ','T') + 'Z') kept as UTC wall clock (date only -> midnight). First invalid column
--       -> _reject '<col>:invalid_int|invalid_decimal|invalid_timestamp'; id or user_id NULL -> missing_required_id.
--       Output includes 'id' (only for the exists guard; the engine inserts its own new_id = the old id).
-- Requires migration_meta.mig_trim / mig_ts / mig_money / mig_jsnum. Rollback: create-sync-tf-gmextra.rollback.sql
BEGIN;

-- exact JS Map lookup: map.get(String(v)) (null -> 'null', no trim)
CREATE OR REPLACE FUNCTION migration_meta.mig_gmx_map(ent text, tbl text, v text) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT m.modern_id::uuid FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = ent AND m.legacy_table = tbl AND m.legacy_id = coalesce(v, 'null') LIMIT 1
$$;

-- parseTs() into a timestamptz column: the JS Date instant (a date-only string is UTC midnight, a
-- date-time is Berlin wall clock). node-postgres sends it as Berlin local time with the offset cut to
-- whole minutes, so before 1893 (Berlin LMT +00:53:28) the stored instant is 28 s later.
CREATE OR REPLACE FUNCTION migration_meta.mig_gmx_tstz(v text) RETURNS timestamptz
LANGUAGE plpgsql STABLE AS $$
DECLARE s text := migration_meta.mig_trim(v); inst timestamptz; off int;
BEGIN
  IF s IS NULL OR s LIKE '0000-00-00%' THEN RETURN NULL; END IF;
  IF s ~ '^\d{4}-\d{2}-\d{2}$' THEN
    inst := s::date::timestamp AT TIME ZONE 'UTC';
  ELSE
    inst := migration_meta.mig_ts(s) AT TIME ZONE 'Europe/Berlin';
  END IF;
  IF inst IS NULL THEN RETURN NULL; END IF;
  off := extract(epoch FROM (inst AT TIME ZONE 'Europe/Berlin') - (inst AT TIME ZONE 'UTC'))::int;
  RETURN inst + make_interval(secs => off % 60);
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;

-- temp / refund GM user: mapping of add_by whose user still exists (exact text)
CREATE OR REPLACE FUNCTION migration_meta.mig_gmx_live_user(v text) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT um.modern_id::uuid FROM migration_meta.migration_legacy_ids um
   WHERE um.entity_type = 'user' AND um.legacy_table = 'webxl_user' AND um.legacy_id = v
     AND EXISTS (SELECT 1 FROM drm.users x WHERE x.id = um.modern_id::uuid) LIMIT 1
$$;

-- shared temp/refund GM fields (company, person, amount, amount_type, comment, status)
CREATE OR REPLACE FUNCTION migration_meta.mig_gmx_tr_common(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  cname text; pname text; amt text;
BEGIN
  cname := nullif(btrim(j->>'cname'), '');
  IF cname IS NULL THEN
    SELECT c.company_name INTO cname FROM migration_meta.migration_legacy_ids cm
      JOIN drm.customers c ON c.id = cm.modern_id::uuid
     WHERE cm.entity_type = 'customer' AND cm.legacy_table = 'webxl_company' AND cm.legacy_id = j->>'com_id' LIMIT 1;
  END IF;
  SELECT nullif(btrim(u.name), '') INTO pname FROM legacy_archive.webxl_user u
   WHERE u.user_id = j->>'user_id' ORDER BY u._archive_row_id LIMIT 1;
  amt := nullif(regexp_replace(coalesce(j->>'amount', ''), '[^0-9.]', '', 'g'), '');
  IF amt IS NOT NULL AND amt !~ '^(\d+\.?\d*|\.\d+)$' THEN
    RETURN jsonb_build_object('_reject', 'invalid_amount');
  END IF;
  RETURN jsonb_build_object(
    'company_name', coalesce(cname, '-'),
    'person_name', coalesce(pname, '-'),
    'amount', coalesce(amt::numeric, 0),
    'amount_type', CASE WHEN upper(btrim(coalesce(j->>'amount_type', ''))) IN ('', 'PKR') THEN 'PKR'
                        ELSE upper(btrim(j->>'amount_type')) END,
    'comment', nullif(btrim(j->>'comment'), ''),
    'status', coalesce(nullif(lower(btrim(j->>'status')), ''), 'pending'));
END $$;

-- 'YYYY-MM-DD...' (not 0000) -> timestamp, else NULL (the scripts' regex guard + ::timestamp)
CREATE OR REPLACE FUNCTION migration_meta.mig_gmx_rawts(v text) RETURNS timestamp
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF v ~ '^\d{4}-\d{2}-\d{2}' AND v NOT LIKE '0000%' THEN RETURN v::timestamp; END IF;
  RETURN NULL;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION migration_meta.tf_temp_gm(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  c jsonb := migration_meta.mig_gmx_tr_common(j);
  added uuid := migration_meta.mig_gmx_live_user(j->>'add_by');
  cr timestamp := migration_meta.mig_gmx_rawts(j->>'create_at');
  del timestamp := migration_meta.mig_gmx_rawts(j->>'delete_date');
  is_del boolean;
BEGIN
  IF c ? '_reject' THEN RETURN c; END IF;
  is_del := c->>'status' = 'deleted';
  RETURN c || jsonb_build_object(
    'reason', coalesce(nullif(btrim(j->>'reasion'), ''), '-'),
    'created_by_user_id', added,
    'created_by', added,
    'created_at', coalesce((cr AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Berlin', now() AT TIME ZONE 'Europe/Berlin'),
    'updated_at', coalesce(coalesce(del, cr) AT TIME ZONE 'Europe/Berlin', now()),
    'is_deleted', is_del,
    'deleted_at', CASE WHEN is_del THEN del AT TIME ZONE 'Europe/Berlin' END,
    'delete_reason', CASE WHEN is_del THEN 'Deleted in old DRM' END);
END $$;

CREATE OR REPLACE FUNCTION migration_meta.tf_refund_gm(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  c jsonb;
  added uuid := migration_meta.mig_gmx_live_user(j->>'add_by');
  cr timestamp := migration_meta.mig_gmx_rawts(j->>'create_at');
BEGIN
  IF nullif(btrim(coalesce(j->>'delete_date', '')), '') IS NOT NULL
     OR lower(btrim(coalesce(j->>'status', ''))) = 'deleted' THEN
    RETURN jsonb_build_object('_reject', 'deleted_in_old_drm');
  END IF;
  c := migration_meta.mig_gmx_tr_common(j);
  IF c ? '_reject' THEN RETURN c; END IF;
  IF added IS NULL THEN
    SELECT id INTO added FROM drm.users WHERE role_id ~ '(^|,)\s*1\s*(,|$)' OR role = 'admin' ORDER BY created_at LIMIT 1;
  END IF;
  RETURN c || jsonb_build_object(
    'created_by_user_id', added,
    'created_at', coalesce((cr AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Berlin', now() AT TIME ZONE 'Europe/Berlin'));
END $$;

CREATE OR REPLACE FUNCTION migration_meta.tf_gmaccount(j jsonb) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'customer_id', migration_meta.mig_gmx_map('customer', 'webxl_company', j->>'com_id'),
    'sales_person_id', migration_meta.mig_gmx_map('user', 'webxl_user', j->>'user_id'),
    'bv_date', coalesce(migration_meta.mig_gmx_tstz(j->>'bvDate'), migration_meta.mig_gmx_tstz(j->>'user_bv_date')),
    'start_date', migration_meta.mig_gmx_tstz(j->>'startData'),
    'end_date', migration_meta.mig_gmx_tstz(j->>'endData'),
    'last_start_date', migration_meta.mig_gmx_tstz(j->>'LastStartDate'),
    'last_expire_date', migration_meta.mig_gmx_tstz(j->>'LastExpireDate'),
    'renewal', migration_meta.mig_trim(j->>'renwal'),
    'payload', jsonb_build_object('id', j->'id', 'com_id', j->'com_id', 'user_id', j->'user_id',
                 'user_bv_date', j->'user_bv_date', 'bvDate', j->'bvDate', 'startData', j->'startData',
                 'endData', j->'endData', 'LastStartDate', j->'LastStartDate', 'LastExpireDate', j->'LastExpireDate',
                 'create_data', j->'create_data', 'renwal', j->'renwal', 'date_btn', j->'date_btn', 'disable', j->'disable'))
$$;

CREATE OR REPLACE FUNCTION migration_meta.tf_gmaccount_history(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  cust uuid := migration_meta.mig_gmx_map('customer', 'webxl_company', j->>'com_id');
BEGIN
  IF cust IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_customer'); END IF;
  RETURN jsonb_build_object(
    'customer_id', cust,
    'user_id', coalesce(migration_meta.mig_gmx_map('user', 'webxl_user', j->>'user_id'),
                        migration_meta.mig_gmx_map('user', 'webxl_user', j->>'addBy')),
    'title', migration_meta.mig_trim(j->>'title'),
    'bv_date', migration_meta.mig_gmx_tstz(j->>'bvDate'),
    'bv_expire', migration_meta.mig_gmx_tstz(j->>'bvExpire'),
    'payload', jsonb_build_object('id', j->'id', 'com_id', j->'com_id', 'addBy', j->'addBy', 'user_id', j->'user_id',
                 'title', j->'title', 'bvDate', j->'bvDate', 'bvExpire', j->'bvExpire', 'create_at', j->'create_at'));
END $$;

CREATE OR REPLACE FUNCTION migration_meta.tf_dollar_pay(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  uid uuid := migration_meta.mig_gmx_map('user', 'webxl_user', j->>'user_id');
  idb text;
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_user'); END IF;
  BEGIN idb := (j->>'id')::bigint::text; EXCEPTION WHEN others THEN idb := j->>'id'; END;
  RETURN jsonb_build_object(
    'customer_id', migration_meta.mig_gmx_map('customer', 'webxl_company', j->>'com_id'),
    'user_id', uid,
    'legacy_gm_id', migration_meta.mig_trim(j->>'gmid'),
    'payload', jsonb_build_object('id', idb, 'legacy_pk', j->'id', 'user_id', j->'user_id', 'com_id', j->'com_id',
                 'gmid', j->'gmid', 'dollars', j->'dollars', 'pkr_amount', j->'pkr_amount',
                 'pay_date', j->'pay_date', 'create_at', j->'create_at'));
END $$;

CREATE OR REPLACE FUNCTION migration_meta.tf_verify_gm_cash(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  cust uuid := migration_meta.mig_gmx_map('customer', 'webxl_company', j->>'com_id');
BEGIN
  IF cust IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_customer'); END IF;
  RETURN jsonb_build_object(
    'customer_id', cust,
    'user_id', migration_meta.mig_gmx_map('user', 'webxl_user', j->>'user_id'),
    'legacy_gm_id', migration_meta.mig_trim(j->>'gmid'),
    'pkr', migration_meta.mig_money(j->>'pkr', NULL),
    'total_balance', migration_meta.mig_money(j->>'total_balance', NULL),
    'payload', jsonb_build_object('id', j->'id', 'com_id', j->'com_id', 'gmid', j->'gmid', 'pkr', j->'pkr',
                 'total_balance', j->'total_balance', 'user_id', j->'user_id', 'create_at', j->'create_at'));
END $$;

CREATE OR REPLACE FUNCTION migration_meta.tf_verify_gm_delay(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  cust uuid := migration_meta.mig_gmx_map('customer', 'webxl_company', j->>'com_id');
BEGIN
  IF cust IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_customer'); END IF;
  RETURN jsonb_build_object(
    'customer_id', cust,
    'user_id', migration_meta.mig_gmx_map('user', 'webxl_user', j->>'user_id'),
    'legacy_gm_id', migration_meta.mig_trim(j->>'gmid'),
    -- SELECT * row as node-postgres gave it: int8 -> string, timestamptz -> Date -> toISOString()
    'payload', j || jsonb_build_object(
                 '_archive_row_id', j->>'_archive_row_id',
                 '_ingested_at', to_char((j->>'_ingested_at')::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
END $$;

-- run-pilot-transform.mjs helpers
CREATE OR REPLACE FUNCTION migration_meta.mig_gmx_pilot_ts(v text, OUT ok boolean, OUT ts timestamp)
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE s text;
BEGIN
  ok := true; ts := NULL;
  IF v IS NULL OR v = '' THEN RETURN; END IF;
  s := btrim(v, E' \t\r\n\f\v');
  IF s LIKE '0000-00-00%' THEN RETURN; END IF;
  IF s ~ '^\d{4}-\d{2}-\d{2}$' THEN ts := s::timestamp; RETURN; END IF;
  IF s ~ '^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$' AND strpos(s, 'T') = 0 THEN
    ts := s::timestamp; RETURN;
  END IF;
  ok := false;
EXCEPTION WHEN others THEN ok := false; ts := NULL;
END $$;

CREATE OR REPLACE FUNCTION migration_meta.tf_vas_comm_final(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  out jsonb := '{}'::jsonb;
  col text; kind text; raw text; n float8; d text; p record;
  cols text[] := ARRAY['id','int', 'user_id','int', 'manager_approve','text', 'hod_status','text', 'user_status','text',
                       'account_pay_status','text', 'account_pay_date','timestamp', 'comm_year','text', 'comm_month','text',
                       'comm_type','text', 'per','text', 'comm','decimal', 'reward','decimal', 'team_reward','decimal',
                       'final_pay_amount','decimal', 'manager_approve_date','timestamp', 'hod_satatus_date','timestamp'];
  i int;
BEGIN
  FOR i IN 1 .. array_length(cols, 1) / 2 LOOP
    col := cols[2 * i - 1]; kind := cols[2 * i]; raw := j->>col;
    IF kind = 'int' THEN
      IF raw IS NULL OR raw = '' THEN out := out || jsonb_build_object(col, NULL);
      ELSE
        n := migration_meta.mig_jsnum(raw);
        IF n <> n OR abs(n) = 'Infinity'::float8 THEN RETURN jsonb_build_object('_reject', col || ':invalid_int'); END IF;
        out := out || jsonb_build_object(col, trunc(n::numeric));
      END IF;
    ELSIF kind = 'decimal' THEN
      IF raw IS NULL OR raw = '' THEN out := out || jsonb_build_object(col, NULL);
      ELSE
        d := replace(btrim(raw, E' \t\r\n\f\v'), ',', '');
        IF d !~ '^-?\d+(\.\d+)?$' THEN RETURN jsonb_build_object('_reject', col || ':invalid_decimal'); END IF;
        out := out || jsonb_build_object(col, d::numeric);
      END IF;
    ELSIF kind = 'timestamp' THEN
      p := migration_meta.mig_gmx_pilot_ts(raw);
      IF NOT p.ok THEN RETURN jsonb_build_object('_reject', col || ':invalid_timestamp'); END IF;
      out := out || jsonb_build_object(col, p.ts);
    ELSE
      out := out || jsonb_build_object(col, nullif(raw, ''));
    END IF;
  END LOOP;
  IF out->>'id' IS NULL OR out->>'user_id' IS NULL THEN RETURN jsonb_build_object('_reject', 'missing_required_id'); END IF;
  -- add-vas-comm-final-verify-columns.sql backfill
  RETURN out || jsonb_build_object(
    'total_amount', CASE WHEN j->>'total_amount' ~ '^-?\d+(\.\d+)?$' THEN (j->>'total_amount')::numeric END,
    'user_status_date', CASE WHEN j->>'user_status_date' ~ '^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$'
                              AND j->>'user_status_date' NOT LIKE '0000%' THEN (j->>'user_status_date')::timestamp END);
END $$;

COMMIT;
