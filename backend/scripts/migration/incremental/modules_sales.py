"""
Sales / CRM old-DRM tables for the incremental import (Admin -> Old Data Import), plugged into the
generic engine of sync_modern.py (generic_sql / generic_rollback_sql). Transforms:
scripts/migration/create-sync-tf-sales.sql (rollback: create-sync-tf-sales.rollback.sql).

Dependencies: every module maps people through the users module and companies through the customers
module (both always run before the generic modules); none of these modules depends on another one
here. The customers sync creates no customer_contacts row, so a new old company gets its contacts
from the com_detail module below.

Validated against every migrated row (tf(archive row) vs the drm row, typed via jsonb_populate_record):
  com_detail_contact  230,617 rows  0 rejects  0 differences
  com_history       1,107,153 rows  0 rejects  0 differences (all rows, in 20 chunks)
  lead                160,798 rows  0 rejects  0 differences
  diagnose_followup   105,343 rows  0 rejects  0 differences
  visit_meeting        19,859 rows  0 rejects  created_at/updated_at differ only where the old create_at
                                    is empty (= "now" at migration time) or the reception fix stamped
                                    updated_at; 1 row (pk 19874) was ended in the new app.
  complaint               435 rows  0 rejects  0 differences (+ 432 messages identical, 3 without body)
  servicepool           4,199 rows  0 rejects  0 differences (payload included)
  notice_board             12 rows  0 rejects  0 differences
Archive rows that were never migrated are rejected by the tf for the original reason
(diagnose: 65 unmapped_user, com_detail: 259 unmapped_customer, com_history: 1,101 unmapped_customer).
"""
from __future__ import annotations


def _ql(v: str) -> str:
    return "'" + v.replace("'", "''") + "'"


MODULES: list[dict] = [
    # webxl_com_detail -> customer_contacts (run-wave5-highvolume-transform.mjs com_detail).
    # created_at / updated_at are left to their default now() as in the first migration. is_primary is
    # insert-only (the app decides the primary contact). A contact the new app already has for the
    # same customer (same e-mail, or same phone digits) is skipped — possible when the customers sync
    # linked a new old company to a customer created in the new app.
    {"key": "com_detail_contact", "label": "Customer contacts", "legacy": "webxl_com_detail",
     "modern": "customer_contacts", "entity": "com_detail_contact", "tf": "tf_com_detail_contact",
     "new_id": "gen_random_uuid()",
     "insert": ["customer_id", "is_primary", "title", "person_name", "account_holder_name", "cnic", "email", "phone"],
     "update": ["customer_id", "title", "person_name", "account_holder_name", "cnic", "email", "phone"],
     "touch_updated_at": True,
     "exists": """EXISTS (SELECT 1 FROM drm.customer_contacts x
                           WHERE x.customer_id = r.customer_id
                             AND (lower(btrim(x.email)) = lower(btrim(r.email))
                                  OR (regexp_replace(coalesce(r.phone, ''), '\\D', '', 'g') <> ''
                                      AND regexp_replace(coalesce(x.phone, ''), '\\D', '', 'g')
                                          = regexp_replace(coalesce(r.phone, ''), '\\D', '', 'g')))
                             AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lx
                                              WHERE lx.modern_table = 'customer_contacts' AND lx.modern_id = x.id::text))"""},
    # webxl_com_history -> communication_logs (run-wave5-highvolume-transform.mjs com_history).
    # created_at is insert-only (an undated old row is "now"); channel / status / external_reference
    # are constants. Each old row carries its own external_reference, no natural duplicate.
    {"key": "com_history", "label": "Company history (communication logs)", "legacy": "webxl_com_history",
     "modern": "communication_logs", "entity": "com_history_row", "tf": "tf_com_history",
     "new_id": "gen_random_uuid()",
     "insert": ["entity_type", "entity_id", "customer_id", "user_id", "channel", "notes", "status",
                "external_reference", "created_at", "updated_at"],
     "update": ["entity_id", "customer_id", "user_id", "notes"],
     "touch_updated_at": True},
    # webxl_leads -> opportunities (run-leads-transform.mjs). opportunities.id is varchar.
    # stage / value / is_deleted / created_at are insert-only (the pipeline stage is driven by the app);
    # customer, owner and title follow the old row (3-way).
    {"key": "lead", "label": "Leads (opportunities)", "legacy": "webxl_leads", "modern": "opportunities",
     "entity": "lead", "tf": "tf_lead", "new_id": "gen_random_uuid()::text",
     "insert": ["customer_id", "owner_id", "title", "stage", "value", "is_deleted", "created_at", "updated_at"],
     "update": ["customer_id", "owner_id", "title"],
     "touch_updated_at": True},
    # webxl_followup_service -> diagnose_followups (run-diagnose-transform.mjs). created_at is
    # insert-only; hod_comment is written only by the new app and never touched. No updated_at column.
    {"key": "diagnose_followup", "label": "Diagnose follow-ups", "legacy": "webxl_followup_service",
     "modern": "diagnose_followups", "entity": "diagnose_followup", "tf": "tf_diagnose_followup",
     "new_id": "gen_random_uuid()",
     "insert": ["company_id", "user_id", "start_rating", "up_salling", "rfq", "products", "follow_rate", "sample",
                "order_info", "revenue", "happy_alibaba", "happy_webxl", "report", "create_date", "created_at"],
     "update": ["company_id", "user_id", "start_rating", "up_salling", "rfq", "products", "follow_rate", "sample",
                "order_info", "revenue", "happy_alibaba", "happy_webxl", "report", "create_date"]},
    # webxl_visit_meeting -> meetings (run-wave7-batch-transform.mjs visit_meeting +
    # fix-legacy-reception-meetings.sql). person_type / created_at are insert-only. A visit the old DRM
    # ends later (status '1' -> end time) updates status / end_time / duration unless the new app's
    # reception already changed them (3-way -> conflict, app value kept).
    {"key": "visit_meeting", "label": "Visits (reception meetings)", "legacy": "webxl_visit_meeting",
     "modern": "meetings", "entity": "visit_meeting_row", "tf": "tf_visit_meeting", "new_id": "gen_random_uuid()",
     "insert": ["company_id", "person_type", "user_id", "person_name", "meeting_type", "meeting_date", "status",
                "start_time", "end_time", "total_duration_seconds", "created_at", "updated_at"],
     "update": ["company_id", "user_id", "person_name", "meeting_type", "meeting_date", "status", "start_time",
                "end_time", "total_duration_seconds"],
     "touch_updated_at": True},
    # webxl_complaints -> support_tickets (run-wave6-batch-transform.mjs complaints). The ticket's
    # message (support_messages) is written by complaint_messages_sql() below. created_by / channel /
    # created_at are insert-only. status is 3-way: complaints are still worked in the old DRM, and a
    # status the new app changed is kept (conflict).
    {"key": "complaint", "label": "Complaints (support tickets)", "legacy": "webxl_complaints",
     "modern": "support_tickets", "entity": "complaint_row", "tf": "tf_complaint", "new_id": "gen_random_uuid()",
     "insert": ["customer_id", "created_by", "channel", "subject", "status", "priority", "external_reference",
                "created_at", "updated_at"],
     "update": ["customer_id", "subject", "status", "priority", "external_reference"],
     "touch_updated_at": True},
    # webxl_servicepool -> legacy_servicepool (run-wave7-batch-transform.mjs servicepool). created_at is
    # the column default (now()), as in the first migration; no updated_at column. The app's
    # syncServicePool() (sales-routes.ts, run on every lead-pool load) turns a new row with a customer
    # into an active drm.service_pool_entries row (started_at = payload.create_date) and moves the
    # customer to the Service pool. It does not revisit customers that already have an active entry,
    # so a later old-DRM change of user_id only updates legacy_servicepool (read directly by the
    # Service-pool / active-clients screens).
    {"key": "servicepool", "label": "Service pool (old)", "legacy": "webxl_servicepool",
     "modern": "legacy_servicepool", "entity": "servicepool_row", "tf": "tf_servicepool", "new_id": "gen_random_uuid()",
     "insert": ["customer_id", "user_id", "ta_user_id", "legacy_parent_id", "note", "payload"],
     "update": ["customer_id", "user_id", "ta_user_id", "legacy_parent_id", "note", "payload"]},
    # webxl_notice_board -> legacy_notice_board (run-wave7-batch-transform.mjs notice_board).
    {"key": "notice_board", "label": "Notice board (old)", "legacy": "webxl_notice_board",
     "modern": "legacy_notice_board", "entity": "notice_board_row", "tf": "tf_notice_board", "new_id": "gen_random_uuid()",
     "insert": ["title", "body", "legacy_created_at"],
     "update": ["title", "body", "legacy_created_at"]},
]

CONFLICT_SAMPLES = 50


def complaint_messages_sql(run: str) -> str:
    """support_messages of complaint tickets (run-wave6-batch-transform.mjs: one message from
    'customer', body = detail / manager_comment / user_comment joined by newlines, sent_at = ticket
    created_at). Runs after the 'complaint' generic module.
      new tickets of this run      -> insert their message (none when the body is empty)
      changed complaints           -> the ticket's first 'customer' message is updated when it still
                                      holds the old body (3-way); a missing message is added when the
                                      old body was empty; anything else is a conflict (kept)."""
    r = _ql(run)
    return f"""
SET lock_timeout = '15s';
SET statement_timeout = '30min';
BEGIN;
CREATE TEMP TABLE cm_new ON COMMIT DROP AS
  SELECT h.modern_id AS ticket_id, h.legacy_id, migration_meta.tf_complaint_body(to_jsonb(a)) AS body,
         t.created_at, gen_random_uuid()::text AS new_id
    FROM migration_meta.import_modern_history h
    JOIN legacy_archive.webxl_complaints a ON a._source_table = 'webxl_complaints' AND a._legacy_pk = h.legacy_id
    JOIN drm.support_tickets t ON t.id = h.modern_id::uuid
   WHERE h.run_id = {r}::uuid AND h.modern_table = 'support_tickets' AND h.action = 'insert'
     AND NOT EXISTS (SELECT 1 FROM drm.support_messages s WHERE s.ticket_id = t.id);
DELETE FROM cm_new WHERE body IS NULL;
CREATE TEMP TABLE cm_chg ON COMMIT DROP AS
  SELECT h.legacy_pk, mm.modern_id::uuid AS ticket_id, t.created_at,
         migration_meta.tf_complaint_body(h.old_row) AS b0, migration_meta.tf_complaint_body(to_jsonb(a)) AS b1,
         (SELECT s.id FROM drm.support_messages s WHERE s.ticket_id = t.id AND s."from" = 'customer'
           ORDER BY s.sent_at, s.id LIMIT 1) AS msg_id
    FROM migration_meta.import_row_history h
    JOIN legacy_archive.webxl_complaints a ON a._archive_row_id = h.archive_row_id
    JOIN migration_meta.migration_legacy_ids mm
      ON mm.entity_type = 'complaint_row' AND mm.legacy_table = 'webxl_complaints' AND mm.legacy_id = h.legacy_pk
    JOIN drm.support_tickets t ON t.id = mm.modern_id::uuid
   WHERE h.run_id = {r}::uuid AND h.table_name = 'webxl_complaints' AND h.action = 'update';
DELETE FROM cm_chg WHERE b0 IS NOT DISTINCT FROM b1;
ALTER TABLE cm_chg ADD COLUMN cur text, ADD COLUMN outcome text, ADD COLUMN new_id text DEFAULT gen_random_uuid()::text;
UPDATE cm_chg c SET cur = s.body FROM drm.support_messages s WHERE s.id = c.msg_id;
-- the message already says what the old DRM says now -> nothing to do
DELETE FROM cm_chg WHERE (msg_id IS NOT NULL AND cur IS NOT DISTINCT FROM b1) OR (msg_id IS NULL AND b1 IS NULL);
UPDATE cm_chg SET outcome = CASE
  WHEN msg_id IS NOT NULL AND cur IS NOT DISTINCT FROM b0 AND b1 IS NOT NULL THEN 'update'
  WHEN msg_id IS NULL AND b0 IS NULL AND b1 IS NOT NULL THEN 'insert'
  ELSE 'conflict' END;

INSERT INTO drm.support_messages (id, ticket_id, "from", body, sent_at)
SELECT new_id, ticket_id::uuid, 'customer'::drm.support_message_from, body, created_at FROM cm_new
UNION ALL
SELECT new_id, ticket_id, 'customer'::drm.support_message_from, b1, created_at FROM cm_chg WHERE outcome = 'insert';
INSERT INTO migration_meta.import_modern_history (run_id, modern_table, modern_id, legacy_table, legacy_id, action)
SELECT {r}::uuid, 'support_messages', new_id, 'webxl_complaints', legacy_id, 'insert' FROM cm_new
UNION ALL
SELECT {r}::uuid, 'support_messages', new_id, 'webxl_complaints', legacy_pk, 'insert' FROM cm_chg WHERE outcome = 'insert';
WITH upd AS (
  UPDATE drm.support_messages s SET body = c.b1 FROM cm_chg c WHERE c.outcome = 'update' AND s.id = c.msg_id
  RETURNING s.id, c.legacy_pk, c.b0, c.b1)
INSERT INTO migration_meta.import_modern_history (run_id, modern_table, modern_id, legacy_table, legacy_id, action, old_values, new_values)
SELECT {r}::uuid, 'support_messages', id, 'webxl_complaints', legacy_pk, 'update',
       jsonb_build_object('body', b0), jsonb_build_object('body', b1) FROM upd;
SELECT json_build_object('module', 'complaintMessages', 'label', 'Complaint messages',
  'inserted', (SELECT count(*) FROM cm_new) + (SELECT count(*) FROM cm_chg WHERE outcome = 'insert'),
  'updatedRows', (SELECT count(*) FROM cm_chg WHERE outcome = 'update'),
  'conflicts', (SELECT count(*) FROM cm_chg WHERE outcome = 'conflict'),
  'conflictSamples', (SELECT coalesce(json_agg(json_build_object('legacyId', legacy_pk, 'field', 'message',
        'oldDrm_before', left(b0, 120), 'oldDrm_now', left(b1, 120), 'newApp', left(cur, 120))), '[]')
     FROM (SELECT * FROM cm_chg WHERE outcome = 'conflict' LIMIT {CONFLICT_SAMPLES}) x));
COMMIT;
"""


def complaint_messages_rollback_sql(run: str) -> str:
    """Runs before the 'complaint' generic rollback: removes the messages this import added and puts
    back a changed body while it still holds the imported text (later new-app edits are kept)."""
    r = _ql(run)
    return f"""
SET lock_timeout = '15s';
BEGIN;
WITH d AS (
  DELETE FROM drm.support_messages s USING migration_meta.import_modern_history h
   WHERE h.run_id = {r}::uuid AND h.modern_table = 'support_messages' AND h.action = 'insert' AND s.id = h.modern_id
  RETURNING 1),
u AS (
  UPDATE drm.support_messages s SET body = h.old_values->>'body'
    FROM migration_meta.import_modern_history h
   WHERE h.run_id = {r}::uuid AND h.modern_table = 'support_messages' AND h.action = 'update' AND s.id = h.modern_id
     AND s.body IS NOT DISTINCT FROM h.new_values->>'body'
  RETURNING 1)
SELECT json_build_object('table', 'support_messages', 'removedRows', (SELECT count(*) FROM d),
                         'restoredRows', (SELECT count(*) FROM u));
COMMIT;
"""


# Custom steps: run after the generic module named in "after" (and rolled back before its rollback).
CUSTOM_STEPS: list[dict] = [
    {"key": "complaint_messages", "label": "Complaint messages", "after": "complaint",
     "sql": complaint_messages_sql, "rollback_sql": complaint_messages_rollback_sql},
]
