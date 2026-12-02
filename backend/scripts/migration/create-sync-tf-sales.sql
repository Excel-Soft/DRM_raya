-- SQL ports of the first-migration transforms for the "sales" old-DRM tables, used by the incremental
-- old-DRM import (scripts/migration/incremental/sync_modern.py + incremental/modules_sales.py).
-- Same conventions as create-incremental-sync-functions.sql:
--   tf_complaint(row)        = run-wave6-batch-transform.mjs complaints   webxl_complaints      -> drm.support_tickets   (complaint_row)
--   tf_complaint_body(row)   = the same script's support_messages body (one 'customer' message per ticket)
--   tf_visit_meeting(row)    = run-wave7-batch-transform.mjs visit_meeting + fix-legacy-reception-meetings.sql
--                                                                         webxl_visit_meeting   -> drm.meetings          (visit_meeting_row)
--   tf_lead(row)             = run-leads-transform.mjs                     webxl_leads           -> drm.opportunities     (lead)
--   tf_diagnose_followup(row)= run-diagnose-transform.mjs                  webxl_followup_service-> drm.diagnose_followups (diagnose_followup)
--   tf_com_detail_contact(row)= run-wave5-highvolume-transform.mjs com_detail
--                                                                         webxl_com_detail      -> drm.customer_contacts (com_detail_contact)
--   tf_com_history(row)      = run-wave5-highvolume-transform.mjs com_history
--                                                                         webxl_com_history     -> drm.communication_logs(com_history_row)
--   tf_servicepool(row)      = run-wave7-batch-transform.mjs servicepool  webxl_servicepool     -> drm.legacy_servicepool(servicepool_row)
--   tf_notice_board(row)     = run-wave7-batch-transform.mjs notice_board webxl_notice_board    -> drm.legacy_notice_board(notice_board_row)
-- Input: to_jsonb(legacy_archive.<t> row). Output: the drm columns the original INSERT set (except id,
-- which the originals generated with crypto.randomUUID()), or {"_reject": reason} exactly where the
-- original rejected. Columns the originals left to their DEFAULT now() (customer_contacts.created_at /
-- updated_at, legacy_servicepool.created_at, legacy_notice_board.created_at) are not returned, so the
-- default applies on insert as before.
-- Maps (migration-helpers.mjs loadUserMap / loadCustomerMap) are exact String(x) keys: no trim, null ->
-- 'null', unless the original trimmed first (noted per function).
-- "new Date()" fallbacks = insert time: Berlin wall clock for timestamp-without-tz columns
-- (node-pg sends local time), now() for timestamptz columns.
-- Fallback user "SELECT id FROM drm.users ORDER BY created_at LIMIT 1" is not deterministic (ties):
-- every migrated fallback row got 5e27b8fb-b68b-4a2f-beee-50f14197cba3, which is preferred here while it
-- exists (same as create-sync-tf-tasks.sql). Same for the leads fallback customer (1d7fb89d-…, first
-- customer by created_at, used by 1,460 migrated leads).
-- Requires migration_meta.mig_trim / mig_ts (create-incremental-sync-functions.sql).
-- Rollback: create-sync-tf-sales.rollback.sql
BEGIN;

-- loadUserMap / loadCustomerMap lookups (exact key)
CREATE OR REPLACE FUNCTION migration_meta.mig_sales_user(k text) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT m.modern_id::uuid FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = k LIMIT 1
$$;
CREATE OR REPLACE FUNCTION migration_meta.mig_sales_customer(k text) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT m.modern_id::uuid FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'customer' AND m.legacy_table = 'webxl_company' AND m.legacy_id = k LIMIT 1
$$;
-- "SELECT id FROM drm.users ORDER BY created_at LIMIT 1" (see header)
CREATE OR REPLACE FUNCTION migration_meta.mig_sales_fallback_user() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    (SELECT u.id FROM drm.users u WHERE u.id = '5e27b8fb-b68b-4a2f-beee-50f14197cba3'::uuid),
    (SELECT u.id FROM drm.users u ORDER BY u.created_at, u.id LIMIT 1))
$$;

-- ── webxl_complaints -> drm.support_tickets ─────────────────────────────────────────────────────
-- created_by = userMap.get(String(user_id)) ?? fallback user (no reject in practice: 'no_user' only
-- when drm.users is empty); customer_id = customerMap.get(String(com_id)) ?? NULL;
-- subject = (trim(service) ?? trim(ticket_no) ?? 'Ticket <id>').slice(0, 500);
-- priority: contains 'high' -> High, 'low' -> Low, else Medium (default 'Medium');
-- status: 'progress' -> InProgress, 'resolve'/'close' -> Resolved, 'fail' -> Failed, else Open;
-- external_reference = trim(ticket_no); channel 'web'; created_at = updated_at = parseTs(create_date) ?? now.
CREATE OR REPLACE FUNCTION migration_meta.tf_complaint(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  pk text := coalesce(j->>'id', j->>'_legacy_pk');
  uid uuid := coalesce(migration_meta.mig_sales_user(coalesce(j->>'user_id', 'null')), migration_meta.mig_sales_fallback_user());
  pri text := lower(coalesce(migration_meta.mig_trim(j->>'priority'), 'Medium'));
  st text := lower(coalesce(migration_meta.mig_trim(j->>'status'), 'Open'));
  ts timestamp := coalesce(migration_meta.mig_ts(j->>'create_date'), now() AT TIME ZONE 'Europe/Berlin');
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('_reject', 'no_user'); END IF;
  RETURN jsonb_build_object(
    'customer_id', migration_meta.mig_sales_customer(coalesce(j->>'com_id', 'null')),
    'created_by', uid::text,
    'channel', 'web',
    'subject', left(coalesce(migration_meta.mig_trim(j->>'service'), migration_meta.mig_trim(j->>'ticket_no'), 'Ticket ' || pk), 500),
    'status', CASE WHEN st LIKE '%progress%' THEN 'InProgress'
                   WHEN st LIKE '%resolve%' OR st LIKE '%close%' THEN 'Resolved'
                   WHEN st LIKE '%fail%' THEN 'Failed' ELSE 'Open' END,
    'priority', CASE WHEN pri LIKE '%high%' THEN 'High' WHEN pri LIKE '%low%' THEN 'Low' ELSE 'Medium' END,
    'external_reference', migration_meta.mig_trim(j->>'ticket_no'),
    'created_at', to_jsonb(ts),
    'updated_at', to_jsonb(ts)
  );
END $$;

-- The ticket's message (drm.support_messages, from 'customer', sent_at = ticket created_at):
-- [trim(detail), trim(manager_comment), trim(user_comment)].filter(Boolean).join("\n").slice(0, 8000);
-- '' -> no message.
CREATE OR REPLACE FUNCTION migration_meta.tf_complaint_body(j jsonb) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT nullif(left(concat_ws(E'\n', migration_meta.mig_trim(j->>'detail'), migration_meta.mig_trim(j->>'manager_comment'),
                               migration_meta.mig_trim(j->>'user_comment')), 8000), '')
$$;

-- ── webxl_visit_meeting -> drm.meetings (Reception report) ─────────────────────────────────────
-- Original: company_id = customerMap.get(String(com_id)) ?? NULL; person_type 'user';
--   user_id = userMap.get(String(user_id)) ?? fallback user; person_name = (trim(note) ?? 'Legacy visit')
--   .slice(0, 300); meeting_type = (trim(service) ?? 'visit').slice(0, 100); meeting_date = created_at =
--   updated_at = parseTs(create_at) ?? now; status = 'in_progress' if trim(status) contains 'progress'
--   else 'ended' (old statuses are '0'/'1'/'' -> always 'ended').
-- fix-legacy-reception-meetings.sql, applied to the rows still holding person_name 'Legacy visit'
--   (= no note) whose start_time looks like a date (YYYY-MM-DD…, not 0000…):
--   meeting_date = start_time = start_time in Asia/Karachi; end_time likewise (when a date);
--   total_duration_seconds = end - start (when end >= start); met user = user mapping of user_id
--   that still exists in drm.users -> user_id (else unchanged), person_name = that user's full_name
--   (trimmed, '' -> '-'; no met user -> '-'); status: end time -> ended, old status '1' -> in_progress,
--   else expected. (updated_at = the fix time there; here it stays = created_at.)
CREATE OR REPLACE FUNCTION migration_meta.tf_visit_meeting(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  note text := migration_meta.mig_trim(j->>'note');
  uid uuid := coalesce(migration_meta.mig_sales_user(coalesce(j->>'user_id', 'null')), migration_meta.mig_sales_fallback_user());
  ts timestamptz := coalesce(migration_meta.mig_ts(j->>'create_at') AT TIME ZONE 'Europe/Berlin', now());
  sv text := j->>'start_time';
  ev text := j->>'end_time';
  start_at timestamptz; end_at timestamptz; met uuid; pname text;
  r jsonb;
BEGIN
  r := jsonb_build_object(
    'company_id', migration_meta.mig_sales_customer(coalesce(j->>'com_id', 'null')),
    'person_type', 'user',
    'user_id', uid,
    'person_name', left(coalesce(note, 'Legacy visit'), 300),
    'meeting_type', left(coalesce(migration_meta.mig_trim(j->>'service'), 'visit'), 100),
    'meeting_date', to_jsonb(ts),
    'status', CASE WHEN lower(coalesce(migration_meta.mig_trim(j->>'status'), 'ended')) LIKE '%progress%' THEN 'in_progress' ELSE 'ended' END,
    'start_time', NULL, 'end_time', NULL, 'total_duration_seconds', NULL,
    'created_at', to_jsonb(ts),
    'updated_at', to_jsonb(ts)
  );
  IF note IS NOT NULL OR sv IS NULL OR sv !~ '^\d{4}-\d{2}-\d{2}' OR sv LIKE '0000%' THEN RETURN r; END IF;
  BEGIN
    start_at := sv::timestamp AT TIME ZONE 'Asia/Karachi';
  EXCEPTION WHEN others THEN RETURN r;
  END;
  IF ev ~ '^\d{4}-\d{2}-\d{2}' AND ev NOT LIKE '0000%' THEN
    BEGIN
      end_at := ev::timestamp AT TIME ZONE 'Asia/Karachi';
    EXCEPTION WHEN others THEN end_at := NULL;
    END;
  END IF;
  SELECT m.modern_id::uuid INTO met FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = j->>'user_id'
     AND EXISTS (SELECT 1 FROM drm.users x WHERE x.id = m.modern_id::uuid) LIMIT 1;
  SELECT nullif(btrim(u.full_name), '') INTO pname FROM drm.users u WHERE u.id = met;
  RETURN r || jsonb_build_object(
    'meeting_date', to_jsonb(start_at),
    'start_time', to_jsonb(start_at),
    'end_time', to_jsonb(end_at),
    'total_duration_seconds', CASE WHEN end_at >= start_at THEN extract(epoch FROM end_at - start_at)::int END,
    'user_id', coalesce(met, uid),
    'person_name', coalesce(pname, '-'),
    'status', CASE WHEN end_at IS NOT NULL THEN 'ended'
                   WHEN btrim(coalesce(j->>'status', '')) = '1' THEN 'in_progress' ELSE 'expected' END
  );
END $$;

-- ── webxl_leads -> drm.opportunities ───────────────────────────────────────────────────────────
-- customer: s = trim(com_id); digits -> customerMap.get(s); otherwise customers.drm_id matched
--   case-insensitively (map of all customers at migration time); unmatched / empty -> fallback customer
--   ("SELECT id FROM drm.customers ORDER BY created_at LIMIT 1"; reject 'unmapped_customer' only if none).
-- owner: s = trim(user_id); '' / '0' / unmapped -> fallback user.
-- title: trim(transfer_note).slice(0,500) ?? ('Transfer: ' || trim(transfer)).slice(0,500) when transfer
--   is not 'NO' ?? 'Legacy lead <id>'; stage 'LD', value 0, is_deleted false;
-- created_at = updated_at = parseTs(create_date) ?? now (timestamp without tz).
CREATE OR REPLACE FUNCTION migration_meta.tf_lead(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  pk text := coalesce(j->>'id', j->>'_legacy_pk');
  com text := migration_meta.mig_trim(j->>'com_id');
  usr text := migration_meta.mig_trim(j->>'user_id');
  note text := migration_meta.mig_trim(j->>'transfer_note');
  tr text := migration_meta.mig_trim(j->>'transfer');
  cust uuid; owner uuid;
  ts timestamp := coalesce(migration_meta.mig_ts(j->>'create_date'), now() AT TIME ZONE 'Europe/Berlin');
BEGIN
  IF com IS NOT NULL THEN
    IF com ~ '^\d+$' THEN
      cust := migration_meta.mig_sales_customer(com);
    ELSE
      SELECT c.id INTO cust FROM drm.customers c WHERE c.drm_id = com LIMIT 1;
      IF cust IS NULL THEN
        SELECT c.id INTO cust FROM drm.customers c WHERE lower(c.drm_id) = lower(com) ORDER BY c.created_at, c.id LIMIT 1;
      END IF;
    END IF;
  END IF;
  IF cust IS NULL THEN
    cust := coalesce((SELECT c.id FROM drm.customers c WHERE c.id = '1d7fb89d-9f1b-4696-b5f6-160342cd4222'::uuid),
                     (SELECT c.id FROM drm.customers c ORDER BY c.created_at, c.id LIMIT 1));
  END IF;
  IF cust IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_customer'); END IF;
  IF usr IS NOT NULL AND usr <> '0' THEN owner := migration_meta.mig_sales_user(usr); END IF;
  owner := coalesce(owner, migration_meta.mig_sales_fallback_user());
  IF owner IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_user'); END IF;
  RETURN jsonb_build_object(
    'customer_id', cust,
    'owner_id', owner,
    'title', CASE WHEN note IS NOT NULL THEN left(note, 500)
                  WHEN tr IS NOT NULL AND upper(tr) <> 'NO' THEN left('Transfer: ' || tr, 500)
                  ELSE 'Legacy lead ' || pk END,
    'stage', 'LD',
    'value', 0,
    'is_deleted', false,
    'created_at', to_jsonb(ts),
    'updated_at', to_jsonb(ts)
  );
END $$;

-- ── webxl_followup_service -> drm.diagnose_followups ───────────────────────────────────────────
-- user_id = userMap.get(trim(uid)) ('' / '0' / unmapped -> reject 'unmapped_user');
-- company_id = customerMap.get(trim(com_id)) ('' / '0' / unmapped -> NULL); text fields trimmed
-- ("order" -> order_info); create_date = created_at = parseTs(create_date) ?? now. hod_comment is
-- app-only (not set by the migration).
CREATE OR REPLACE FUNCTION migration_meta.tf_diagnose_followup(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  u text := migration_meta.mig_trim(j->>'uid');
  c text := migration_meta.mig_trim(j->>'com_id');
  uid uuid; cust uuid;
  ts timestamp := coalesce(migration_meta.mig_ts(j->>'create_date'), now() AT TIME ZONE 'Europe/Berlin');
BEGIN
  IF u IS NOT NULL AND u <> '0' THEN uid := migration_meta.mig_sales_user(u); END IF;
  IF uid IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_user'); END IF;
  IF c IS NOT NULL AND c <> '0' THEN cust := migration_meta.mig_sales_customer(c); END IF;
  RETURN jsonb_build_object(
    'company_id', cust,
    'user_id', uid,
    'start_rating', migration_meta.mig_trim(j->>'start_rating'),
    'up_salling', migration_meta.mig_trim(j->>'up_salling'),
    'rfq', migration_meta.mig_trim(j->>'rfq'),
    'products', migration_meta.mig_trim(j->>'products'),
    'follow_rate', migration_meta.mig_trim(j->>'follow_rate'),
    'sample', migration_meta.mig_trim(j->>'sample'),
    'order_info', migration_meta.mig_trim(j->>'order'),
    'revenue', migration_meta.mig_trim(j->>'revenue'),
    'happy_alibaba', migration_meta.mig_trim(j->>'happy_alibaba'),
    'happy_webxl', migration_meta.mig_trim(j->>'happy_webxl'),
    'report', migration_meta.mig_trim(j->>'report'),
    'create_date', to_jsonb(ts),
    'created_at', to_jsonb(ts)
  );
END $$;

-- ── webxl_com_detail -> drm.customer_contacts ──────────────────────────────────────────────────
-- customer_id = customerMap.get(String(com_id)) (unmapped -> reject 'unmapped_customer'); is_primary
-- false; title = trim(title); person_name = account_holder_name = trim(name) ?? 'Contact';
-- cnic = trim(cinc); email = (trim(email) ?? trim(email2) ?? 'legacy-contact-<id>@drm.migrated.local')
-- .slice(0, 320); phone = trim(phone) ?? trim(phone2). created_at / updated_at = now() (default).
-- The customers sync (tf_company) creates no contact row, so a new old company gets its contacts here
-- (customers run before the generic modules).
CREATE OR REPLACE FUNCTION migration_meta.tf_com_detail_contact(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  pk text := coalesce(j->>'id', j->>'_legacy_pk');
  -- mig_contact_customer (fix-contact-com-id-prefix.sql) also resolves com_ids with the
  -- old-DRM digit-prefix bug; run that file after this one.
  cust uuid := migration_meta.mig_contact_customer(coalesce(j->>'com_id', 'null'));
  nm text := coalesce(migration_meta.mig_trim(j->>'name'), 'Contact');
BEGIN
  IF cust IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_customer'); END IF;
  RETURN jsonb_build_object(
    'customer_id', cust,
    'is_primary', false,
    'title', migration_meta.mig_trim(j->>'title'),
    'person_name', nm,
    'account_holder_name', nm,
    'cnic', migration_meta.mig_trim(j->>'cinc'),
    'email', left(coalesce(migration_meta.mig_trim(j->>'email'), migration_meta.mig_trim(j->>'email2'),
                           'legacy-contact-' || pk || '@drm.migrated.local'), 320),
    'phone', coalesce(migration_meta.mig_trim(j->>'phone'), migration_meta.mig_trim(j->>'phone2'))
  );
END $$;

-- ── webxl_com_history -> drm.communication_logs ────────────────────────────────────────────────
-- customer_id = entity_id = customerMap.get(String(com_id)) (unmapped -> reject 'unmapped_customer');
-- entity_type 'customer'; user_id = userMap.get(String(addBy)) ?? NULL; channel 'NOTE';
-- notes = [trim(tilte), trim(detail)].filter(Boolean).join("\n").slice(0, 8000) || 'Legacy comm';
-- status 'COMPLETED'; external_reference 'legacy_com_history:<id>';
-- created_at = updated_at = parseTs(create_date) ?? now (timestamp without tz).
CREATE OR REPLACE FUNCTION migration_meta.tf_com_history(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  pk text := coalesce(j->>'id', j->>'_legacy_pk');
  cust uuid := migration_meta.mig_sales_customer(coalesce(j->>'com_id', 'null'));
  ts timestamp := coalesce(migration_meta.mig_ts(j->>'create_date'), now() AT TIME ZONE 'Europe/Berlin');
BEGIN
  IF cust IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_customer'); END IF;
  RETURN jsonb_build_object(
    'entity_type', 'customer',
    'entity_id', cust::text,
    'customer_id', cust,
    'user_id', migration_meta.mig_sales_user(coalesce(j->>'addBy', 'null')),
    'channel', 'NOTE',
    'notes', coalesce(nullif(left(concat_ws(E'\n', migration_meta.mig_trim(j->>'tilte'), migration_meta.mig_trim(j->>'detail')), 8000), ''),
                      'Legacy comm'),
    'status', 'COMPLETED',
    'external_reference', 'legacy_com_history:' || pk,
    'created_at', to_jsonb(ts),
    'updated_at', to_jsonb(ts)
  );
END $$;

-- ── webxl_servicepool -> drm.legacy_servicepool ────────────────────────────────────────────────
-- user_id: trim(user_id) '' / '0' -> NULL, else userMap.get(trim) (unmapped -> reject 'unmapped_user');
-- ta_user_id: trim(ta_user) '' / '0' / unmapped -> NULL; customer_id = customerMap.get(String(com_id)) ?? NULL;
-- legacy_parent_id = trim(parent_id); note = trim(note);
-- payload = the selected row as JSON: {id (id::bigint, as text), legacy_pk (raw id), user_id, ta_user,
--   com_id, parent_id, note, create_date} with the raw (untrimmed, null kept) archive values.
-- created_at = default now(). The app's syncServicePool() (sales-routes.ts) then opens an active
-- drm.service_pool_entries row for the customer (started_at = payload.create_date) and moves the
-- customer to the Service pool.
CREATE OR REPLACE FUNCTION migration_meta.tf_servicepool(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  lu text := migration_meta.mig_trim(j->>'user_id');
  lt text := migration_meta.mig_trim(j->>'ta_user');
  uid uuid; ta uuid; idn text;
BEGIN
  IF lu IS NOT NULL AND lu <> '0' THEN
    uid := migration_meta.mig_sales_user(lu);
    IF uid IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_user'); END IF;
  END IF;
  IF lt IS NOT NULL AND lt <> '0' THEN ta := migration_meta.mig_sales_user(lt); END IF;
  BEGIN
    idn := (j->>'id')::bigint::text;
  EXCEPTION WHEN others THEN idn := j->>'id';
  END;
  RETURN jsonb_build_object(
    'customer_id', migration_meta.mig_sales_customer(coalesce(j->>'com_id', 'null')),
    'user_id', uid,
    'ta_user_id', ta,
    'legacy_parent_id', migration_meta.mig_trim(j->>'parent_id'),
    'note', migration_meta.mig_trim(j->>'note'),
    'payload', jsonb_build_object(
      'id', idn, 'legacy_pk', j->'id', 'user_id', j->'user_id', 'ta_user', j->'ta_user', 'com_id', j->'com_id',
      'parent_id', j->'parent_id', 'note', j->'note', 'create_date', j->'create_date')
  );
END $$;

-- ── webxl_notice_board -> drm.legacy_notice_board ──────────────────────────────────────────────
-- title = (trim(heading) ?? 'Notice').slice(0, 500); body = trim(detail);
-- legacy_created_at = parseTs(create_date) (timestamptz: Berlin wall clock); created_at = default now().
CREATE OR REPLACE FUNCTION migration_meta.tf_notice_board(j jsonb) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'title', left(coalesce(migration_meta.mig_trim(j->>'heading'), 'Notice'), 500),
    'body', migration_meta.mig_trim(j->>'detail'),
    'legacy_created_at', to_jsonb(migration_meta.mig_ts(j->>'create_date') AT TIME ZONE 'Europe/Berlin')
  )
$$;

COMMIT;
