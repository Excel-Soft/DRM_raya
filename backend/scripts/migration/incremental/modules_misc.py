"""
Sync modules for the "misc" old-DRM tables (targets, KWA, product posting, events, task
assignments, domains). Transforms: scripts/migration/create-sync-tf-misc.sql.

MODULES uses the GENERIC_MODULES schema of sync_modern.py (generic_sql / generic_rollback_sql).
They depend only on users and customers (which always run first); inside this list parents come
before children (KWA record -> KWA history, event -> speakers / menu / duties / attendees).

Serial ids: target_system_user_targets, target_system_daily_targets, target_system_kwa_records and
target_system_kwa_history have an integer serial id. Their new_id is nextval() of the table's own
sequence, so the explicit id the engine inserts is exactly what the app would have used (no
collision). The first migration reused the old id as row id for day targets / KWA; new rows do not
(nothing joins on it: KWA history points at its record through kwa_record_id, resolved via the
mapping).

CUSTOM_STEPS: it_domains (webxl_sell + webxl_sell_products -> drm.it_domains) is one domain per
NAME built from every sale with that name and their product rows, so it cannot be a per-row module.
Each step is {"key", "label", "sql": f(run) -> str, "rollback": f(run) -> str}; run after MODULES,
rolled back before them.
"""
from __future__ import annotations


def _ql(v: str) -> str:
    return "'" + str(v).replace("'", "''") + "'"


# a candidate row r duplicates a row of the new app (not one copied from old DRM)
def _app_row(table: str) -> str:
    return (f"NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lx "
            f"WHERE lx.modern_table = '{table}' AND lx.modern_id = x.id::text)")


MODULES: list[dict] = [
    # target definitions (Target System -> Create Target). Only type 'new' rows (rest rejected
    # 'not_type_new', as the first migration). created_at / category insert-only (category is set in
    # the new app). A definition identical to one created in the new app (same name, number, amounts)
    # is skipped; names alone repeat in old DRM, so they are not a key.
    {"key": "target_def", "label": "Target definitions", "legacy": "webxl_terget", "modern": "target_system_targets",
     "entity": "target_system_target", "tf": "tf_target_def", "new_id": "gen_random_uuid()::text",
     "insert": ["target_name", "package", "reward", "bonus", "price", "max_price", "penalty", "amount", "number",
                "kwa", "vas", "conversion", "category", "created_at"],
     "update": ["target_name", "package", "reward", "bonus", "price", "max_price", "penalty", "amount", "number",
                "kwa", "vas", "conversion"],
     "exists": f"""EXISTS (SELECT 1 FROM drm.target_system_targets x
                   WHERE lower(btrim(x.target_name)) = lower(btrim(r.target_name)) AND x.number = r.number
                     AND x.price = r.price AND x.max_price = r.max_price AND x.conversion = r.conversion
                     AND x.kwa = r.kwa AND x.vas = r.vas AND x.reward = r.reward
                     AND {_app_row('target_system_targets')})"""},
    # user target assignments (Set Target). Copied when the old assignment runs on/after the first
    # migration (2026-11-16); older ones stay in the archive ("All History"). created_at insert-only.
    # The new app also assigns targets (Set Target / Assign Same Target): an app row for the same
    # user, target name, category and period (start/end day) is the same assignment -> skipped.
    {"key": "user_target", "label": "User targets", "legacy": "webxl_setterget", "modern": "target_system_user_targets",
     "entity": "target_system_user_target", "tf": "tf_user_target",
     "new_id": "nextval('drm.target_system_user_targets_id_seq'::regclass)::int",
     "insert": ["user_id", "target_name", "category", "target", "price", "max_price", "bonus", "vas", "kwa", "reward",
                "conversion", "total", "start_date", "end_date", "sign_date", "created_at"],
     "update": ["user_id", "target_name", "category", "target", "price", "max_price", "bonus", "vas", "kwa", "reward",
                "conversion", "total", "start_date", "end_date", "sign_date"],
     "exists": f"""EXISTS (SELECT 1 FROM drm.target_system_user_targets x
                   WHERE x.user_id = r.user_id AND x.category = r.category
                     AND lower(btrim(x.target_name)) = lower(btrim(r.target_name))
                     AND x.start_date::date IS NOT DISTINCT FROM r.start_date::date
                     AND x.end_date::date IS NOT DISTINCT FROM r.end_date::date
                     AND {_app_row('target_system_user_targets')})"""},
    # day targets (per role + method). An app row for the same role + method -> skipped.
    {"key": "day_target", "label": "Day targets", "legacy": "webxl_day_target", "modern": "target_system_daily_targets",
     "entity": "target_system_daily_target", "tf": "tf_day_target",
     "new_id": "nextval('drm.target_system_daily_targets_id_seq'::regclass)::int",
     "insert": ["role", "method", "target", "created_at"],
     "update": ["role", "method", "target"],
     "exists": f"""EXISTS (SELECT 1 FROM drm.target_system_daily_targets x
                   WHERE x.role = r.role AND lower(btrim(x.method)) = lower(btrim(r.method))
                     AND {_app_row('target_system_daily_targets')})"""},
    # KWA records. remaining / detail are also changed by "Use KWA" in the new app -> 3-way keeps
    # those edits (conflict). created_at, reward, status, used_by are insert-only / app-owned.
    # A KWA sold in the new app for the same customer, amount, type and day is the same sale -> skipped.
    {"key": "kwa_record", "label": "KWA records", "legacy": "webxl_kwa", "modern": "target_system_kwa_records",
     "entity": "target_system_kwa_record", "tf": "tf_kwa_record",
     "new_id": "nextval('drm.target_system_kwa_records_id_seq'::regclass)::int",
     "insert": ["company", "employee", "kwa", "detail", "remaining", "type", "created_at", "reward", "status",
                "com_id", "customer_id"],
     "update": ["company", "employee", "kwa", "detail", "remaining", "type", "com_id", "customer_id"],
     "exists": f"""r.customer_id IS NOT NULL AND EXISTS (SELECT 1 FROM drm.target_system_kwa_records x
                   WHERE x.customer_id = r.customer_id AND x.kwa = r.kwa AND x.type = r.type
                     AND x.created_at::date = r.created_at::date
                     AND {_app_row('target_system_kwa_records')})"""},
    # KWA history (ledger). After kwa_record. A row of a record that was not copied is rejected
    # ('unmapped_kwa_record'). No natural key against app rows (app rows are the app's own actions).
    {"key": "kwa_history", "label": "KWA history", "legacy": "webxl_kwa_history", "modern": "target_system_kwa_history",
     "entity": "target_system_kwa_history", "tf": "tf_kwa_history",
     "new_id": "nextval('drm.target_system_kwa_history_id_seq'::regclass)::int",
     "insert": ["kwa_record_id", "company", "employee", "amount", "action_type", "detail", "pay_date", "created_at"],
     "update": ["kwa_record_id", "company", "employee", "amount", "action_type", "detail", "pay_date"]},
    # product posting rows (status 'Migrated'). created_at/updated_at = insert time; status is the
    # app's workflow -> insert-only. No natural key (old posting rows exist only in old DRM).
    {"key": "posting_data", "label": "Product posting data", "legacy": "webxl_posting_data", "modern": "product_posting_data",
     "entity": "posting_data_row", "tf": "tf_posting_data", "new_id": "gen_random_uuid()",
     "insert": ["category", "main_image", "other_images", "status", "user_id", "created_at", "updated_at"],
     "update": ["category", "main_image", "other_images", "user_id"], "touch_updated_at": True},
    # posting keywords (same table). created_at = the old keyword date (fix-posting-keyword-dates.sql),
    # set on insert only.
    {"key": "posting_keyword", "label": "Posting keywords", "legacy": "webxl_posting_keywords", "modern": "product_posting_data",
     "entity": "posting_keyword_row", "tf": "tf_posting_keyword", "new_id": "gen_random_uuid()",
     "insert": ["category", "title", "keywords", "description", "status", "user_id", "created_at", "updated_at"],
     "update": ["category", "title", "keywords", "description", "user_id"], "touch_updated_at": True},
    # posting main images (read-only copy table)
    {"key": "posting_mimg", "label": "Posting main images", "legacy": "webxl_posting_mimg", "modern": "legacy_posting_main_images",
     "entity": "posting_mimg_row", "tf": "tf_posting_mimg", "new_id": "gen_random_uuid()",
     "insert": ["user_id", "category", "image_ref", "legacy_created_at"],
     "update": ["user_id", "category", "image_ref", "legacy_created_at"]},
    # events. status (Draft/Completed workflow), created_by, created_at are insert-only. An event made
    # in the new app with the same name on the same date is skipped (its old children then reject
    # 'unmapped_event', like menu rows of event 0 in the first migration).
    {"key": "event", "label": "Events", "legacy": "webxl_event", "modern": "events",
     "entity": "event", "tf": "tf_event", "new_id": "gen_random_uuid()",
     "insert": ["name", "event_type", "event_date", "start_time", "end_time", "venue", "amount", "attendee_count",
                "map_url", "status", "notes", "created_by", "created_at", "updated_at"],
     "update": ["name", "event_type", "event_date", "start_time", "end_time", "venue", "amount", "attendee_count",
                "map_url", "notes"], "touch_updated_at": True,
     "exists": f"""EXISTS (SELECT 1 FROM drm.events x
                   WHERE x.deleted_at IS NULL AND x.event_date = r.event_date
                     AND lower(btrim(x.name)) = lower(btrim(r.name)) AND {_app_row('events')})"""},
    {"key": "event_speaker", "label": "Event speakers", "legacy": "webxl_event_speaker", "modern": "event_speakers",
     "entity": "event_speaker", "tf": "tf_event_speaker", "new_id": "gen_random_uuid()",
     "insert": ["event_id", "speaker_name", "topic", "detail", "start_time", "end_time", "created_at", "updated_at"],
     "update": ["event_id", "speaker_name", "topic", "detail", "start_time", "end_time"], "touch_updated_at": True},
    # menu items / duties: status (pending/completed) and created_by are app-owned -> insert-only
    {"key": "event_menu", "label": "Event menu items", "legacy": "webxl_event_menu", "modern": "event_menu_items",
     "entity": "event_menu_item", "tf": "tf_event_menu", "new_id": "gen_random_uuid()",
     "insert": ["event_id", "item_name", "amount", "status", "notes", "created_by", "created_at", "updated_at"],
     "update": ["event_id", "item_name", "amount", "notes"], "touch_updated_at": True},
    {"key": "event_duty", "label": "Event duties", "legacy": "webxl_event_duty", "modern": "event_duties",
     "entity": "event_duty", "tf": "tf_event_duty", "new_id": "gen_random_uuid()",
     "insert": ["event_id", "duty", "assigned_user_id", "status", "notes", "created_by", "created_at", "updated_at"],
     "update": ["event_id", "duty", "assigned_user_id", "notes"], "touch_updated_at": True},
    # attendees: UNIQUE (event_id, customer_id) -> the pair already in the new app is skipped, two old
    # rows for one pair in one import keep the newest. resulted_in_sale is the app's field.
    {"key": "event_attendee", "label": "Event attendees", "legacy": "webxl_event_history", "modern": "event_attendees",
     "entity": "event_attendee", "tf": "tf_event_attendee", "new_id": "gen_random_uuid()",
     "insert": ["event_id", "customer_id", "attendance_status", "resulted_in_sale", "created_by", "created_at", "updated_at"],
     "update": ["attendance_status"], "touch_updated_at": True,
     "exists": "EXISTS (SELECT 1 FROM drm.event_attendees x WHERE x.event_id = r.event_id AND x.customer_id = r.customer_id)",
     "dedupe": ["event_id", "customer_id"]},
    # PMS task assignments. The app reads webxl_task_assign from the archive directly; this keeps the
    # copy table complete. Old DRM changes status / QA / manager fields all the time -> all copied
    # columns are 3-way updated (payload = the raw old columns as one jsonb).
    {"key": "task_assign", "label": "Task assignments (copy)", "legacy": "webxl_task_assign", "modern": "legacy_task_assignments",
     "entity": "task_assign_row", "tf": "tf_task_assign", "new_id": "gen_random_uuid()",
     "insert": ["legacy_task_id", "legacy_pro_id", "user_id", "assigned_by", "assign_date", "status", "hours", "min",
                "links", "payload"],
     "update": ["legacy_task_id", "legacy_pro_id", "user_id", "assigned_by", "assign_date", "status", "hours", "min",
                "links", "payload"]},
]


# ─── it_domains (custom step) ─────────────────────────────────────────────────────────────
# 3-way updated (domain_name is the key; created_at insert-only; cpanel_password never copied)
IT_DOMAIN_FIELDS = ["customer_id", "registry_id", "server_id", "hosting_package_id", "cpanel_username",
                    "activation_date", "expiry_date", "ssl_expiry_date", "hosting_expiry_date", "status"]
IT_DOMAIN_INSERT = ["customer_id", "domain_name", "registry_id", "server_id", "hosting_package_id", "cpanel_username",
                    "activation_date", "expiry_date", "ssl_expiry_date", "hosting_expiry_date", "status",
                    "created_at", "updated_at"]


def it_domains_sql(run: str) -> str:
    """Domains (= migrate-legacy-it-domains.sql) for every domain name this import touched: names of
    sales inserted/changed (old and new name) and of sales whose product rows (renewals, status)
    were inserted/changed.
      name not in it_domains           -> INSERT (tf_it_domain), every sale with that name mapped to it
      name copied from old DRM earlier -> 3-way update of IT_DOMAIN_FIELDS (old version = the same
                                          transform over the archive before this run); new sales of
                                          that name are mapped to it
      name created in the new app      -> left untouched, not mapped (same as the first migration)
    History: inserted domains (modern_table it_domains), new sale mappings (it_domain_links),
    field updates (it_domains, update)."""
    r = _ql(run)
    fl = ", ".join(_ql(f) for f in IT_DOMAIN_FIELDS)
    sets = ",\n         ".join(f"{c} = CASE WHEN u.x ? {_ql(c)} THEN p.{c} ELSE t.{c} END" for c in IT_DOMAIN_FIELDS)
    cols = ", ".join(IT_DOMAIN_INSERT)
    sel = ", ".join(f"p.{c}" for c in IT_DOMAIN_INSERT)
    return f"""
SET lock_timeout = '15s';
SET statement_timeout = '30min';
BEGIN;
CREATE TEMP TABLE dk ON COMMIT DROP AS
  SELECT DISTINCT k FROM (
    SELECT lower(btrim(a.domain_name)) AS k FROM migration_meta.import_row_history h
      JOIN legacy_archive.webxl_sell a ON a._archive_row_id = h.archive_row_id
     WHERE h.run_id = {r}::uuid AND h.table_name = 'webxl_sell'
    UNION ALL
    SELECT lower(btrim(h.old_row->>'domain_name')) FROM migration_meta.import_row_history h
     WHERE h.run_id = {r}::uuid AND h.table_name = 'webxl_sell' AND h.action = 'update'
    UNION ALL
    SELECT lower(btrim(s.domain_name)) FROM migration_meta.import_row_history h
      JOIN legacy_archive.webxl_sell_products p ON p._archive_row_id = h.archive_row_id
      JOIN legacy_archive.webxl_sell s ON s.id = p.sell_id
     WHERE h.run_id = {r}::uuid AND h.table_name = 'webxl_sell_products'
    UNION ALL
    SELECT lower(btrim(s.domain_name)) FROM migration_meta.import_row_history h
      JOIN legacy_archive.webxl_sell s ON s.id = h.old_row->>'sell_id'
     WHERE h.run_id = {r}::uuid AND h.table_name = 'webxl_sell_products' AND h.action = 'update') x
   WHERE nullif(k, '') IS NOT NULL;
CREATE TEMP TABLE dv ON COMMIT DROP AS
  SELECT dk.k, migration_meta.tf_it_domain(dk.k) AS t1, migration_meta.tf_it_domain(dk.k, {r}::uuid) AS t0,
         (SELECT d.id FROM drm.it_domains d WHERE lower(btrim(d.domain_name)) = dk.k ORDER BY d.created_at LIMIT 1) AS did
    FROM dk;
ALTER TABLE dv ADD COLUMN legacy_owned boolean, ADD COLUMN new_id uuid, ADD COLUMN outcome text;
UPDATE dv SET legacy_owned = EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids m
                                      WHERE m.modern_table = 'it_domains' AND m.modern_id = dv.did::text
                                        AND m.entity_type = 'it_domain');
UPDATE dv SET outcome = CASE WHEN t1 IS NULL THEN 'no_sale' WHEN did IS NULL THEN 'insert'
                             WHEN legacy_owned THEN 'update' ELSE 'exists' END,
              new_id = CASE WHEN did IS NULL AND t1 IS NOT NULL THEN gen_random_uuid() END;
INSERT INTO drm.it_domains (id, {cols})
SELECT dv.new_id, {sel}
  FROM dv CROSS JOIN LATERAL jsonb_populate_record(NULL::drm.it_domains, dv.t1) p
 WHERE dv.outcome = 'insert';
INSERT INTO migration_meta.import_modern_history (run_id, modern_table, modern_id, legacy_table, legacy_id, action)
SELECT {r}::uuid, 'it_domains', new_id::text, 'webxl_sell', t1->>'_winner', 'insert' FROM dv WHERE outcome = 'insert';
-- every sale with the name -> mapping (new domains, and new sales of domains copied earlier)
CREATE TEMP TABLE dl ON COMMIT DROP AS
  SELECT s.id AS legacy_id, coalesce(dv.new_id, dv.did)::text AS mid
    FROM dv JOIN legacy_archive.webxl_sell s ON lower(btrim(s.domain_name)) = dv.k
   WHERE dv.outcome IN ('insert', 'update')
     AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids m
                      WHERE m.entity_type = 'it_domain' AND m.legacy_table = 'webxl_sell' AND m.legacy_id = s.id);
INSERT INTO migration_meta.migration_legacy_ids (entity_type, legacy_table, legacy_id, modern_id, modern_table)
SELECT 'it_domain', 'webxl_sell', legacy_id, mid, 'it_domains' FROM dl;
INSERT INTO migration_meta.import_modern_history (run_id, modern_table, modern_id, legacy_table, legacy_id, action)
SELECT {r}::uuid, 'it_domain_links', mid, 'webxl_sell', legacy_id, 'insert' FROM dl;
-- 3-way update (values normalised through the column types)
CREATE TEMP TABLE df ON COMMIT DROP AS
  SELECT dv.k, dv.did::text AS mid, dv.t1->>'_winner' AS lpk, f,
         n0->f AS o, n1->f AS n, cur->f AS cur, (cur->f) IS NOT DISTINCT FROM (n0->f) AS apply
    FROM dv
    CROSS JOIN LATERAL (SELECT to_jsonb(jsonb_populate_record(NULL::drm.it_domains, dv.t0)) AS n0,
                               to_jsonb(jsonb_populate_record(NULL::drm.it_domains, dv.t1)) AS n1,
                               (SELECT to_jsonb(d) FROM drm.it_domains d WHERE d.id = dv.did) AS cur) j,
         unnest(ARRAY[{fl}]) f
   WHERE dv.outcome = 'update' AND dv.t0 IS NOT NULL
     AND (n0->f) IS DISTINCT FROM (n1->f) AND (cur->f) IS DISTINCT FROM (n1->f);
WITH u AS (SELECT mid, min(lpk) AS lpk, jsonb_object_agg(f, n) AS x, jsonb_object_agg(f, coalesce(cur, 'null'::jsonb)) AS old
             FROM df WHERE apply GROUP BY mid),
upd AS (
  UPDATE drm.it_domains t SET
         {sets},
         updated_at = now()
    FROM u CROSS JOIN LATERAL jsonb_populate_record(NULL::drm.it_domains, u.x) p
   WHERE t.id::text = u.mid
  RETURNING t.id::text AS id)
INSERT INTO migration_meta.import_modern_history (run_id, modern_table, modern_id, legacy_table, legacy_id, action, old_values, new_values)
SELECT {r}::uuid, 'it_domains', u.mid, 'webxl_sell', u.lpk, 'update', u.old, u.x FROM u WHERE u.mid IN (SELECT id FROM upd);
SELECT json_build_object('module', 'it_domains', 'label', 'Domains (IT)',
  'domainsTouched', (SELECT count(*) FROM dv),
  'inserted', (SELECT count(*) FROM dv WHERE outcome = 'insert'),
  'skippedExisting', (SELECT count(*) FROM dv WHERE outcome = 'exists'),
  'salesLinked', (SELECT count(*) FROM dl),
  'updatedRows', (SELECT count(DISTINCT mid) FROM df WHERE apply),
  'updatedFields', (SELECT coalesce(json_object_agg(f, n), '{{}}') FROM (SELECT f, count(*) n FROM df WHERE apply GROUP BY f) x),
  'conflicts', (SELECT count(*) FROM df WHERE NOT apply),
  'conflictSamples', (SELECT coalesce(json_agg(x), '[]') FROM (
      SELECT k AS "domain", f AS field, o #>> '{{}}' AS "oldDrm_before", n #>> '{{}}' AS "oldDrm_now", cur #>> '{{}}' AS "newApp"
        FROM df WHERE NOT apply LIMIT 20) x),
  'existingSamples', (SELECT coalesce(json_agg(k), '[]') FROM (SELECT k FROM dv WHERE outcome = 'exists' LIMIT 20) x));
COMMIT;
"""


def it_domains_rollback_sql(run: str) -> str:
    r = _ql(run)
    sets = ",\n         ".join(f"{c} = CASE WHEN r.x ? {_ql(c)} THEN p.{c} ELSE t.{c} END" for c in IT_DOMAIN_FIELDS)
    return f"""
SET lock_timeout = '15s';
BEGIN;
CREATE TEMP TABLE du ON COMMIT DROP AS
  SELECT h.id AS hid, h.modern_id, f.key AS f, f.value AS oldv, h.new_values->f.key AS newv
    FROM migration_meta.import_modern_history h, jsonb_each(h.old_values) f
   WHERE h.run_id = {r}::uuid AND h.modern_table = 'it_domains' AND h.action = 'update' AND h.old_values IS NOT NULL;
CREATE TEMP TABLE dg ON COMMIT DROP AS
  SELECT modern_id, f, (array_agg(oldv ORDER BY hid))[1] AS oldv, (array_agg(newv ORDER BY hid DESC))[1] AS newv
    FROM du GROUP BY modern_id, f;
CREATE TEMP TABLE dr ON COMMIT DROP AS
  SELECT g.* FROM dg g JOIN drm.it_domains t ON t.id::text = g.modern_id
   WHERE (to_jsonb(t)->g.f) IS NOT DISTINCT FROM g.newv;
WITH r AS (SELECT modern_id, jsonb_object_agg(f, oldv) AS x FROM dr GROUP BY modern_id),
upd AS (
  UPDATE drm.it_domains t SET
         {sets}
    FROM r CROSS JOIN LATERAL jsonb_populate_record(NULL::drm.it_domains, r.x) p
   WHERE t.id::text = r.modern_id
  RETURNING 1)
SELECT json_build_object('table', 'it_domains', 'restoredRows', (SELECT count(*) FROM upd),
                         'keptNewerEdits', (SELECT count(*) FROM dg) - (SELECT count(*) FROM dr));
WITH l AS (
  DELETE FROM migration_meta.migration_legacy_ids m USING migration_meta.import_modern_history h
   WHERE h.run_id = {r}::uuid AND h.modern_table = 'it_domain_links' AND h.action = 'insert'
     AND m.entity_type = 'it_domain' AND m.legacy_table = 'webxl_sell' AND m.legacy_id = h.legacy_id AND m.modern_id = h.modern_id
  RETURNING 1),
d AS (
  DELETE FROM drm.it_domains t USING migration_meta.import_modern_history h
   WHERE h.run_id = {r}::uuid AND h.modern_table = 'it_domains' AND h.action = 'insert' AND t.id::text = h.modern_id
  RETURNING 1)
SELECT json_build_object('table', 'it_domains', 'removedRows', (SELECT count(*) FROM d), 'unmapped', (SELECT count(*) FROM l));
COMMIT;
"""


CUSTOM_STEPS: list[dict] = [
    {"key": "it_domains", "label": "Domains (IT)", "sql": it_domains_sql, "rollback": it_domains_rollback_sql},
]
