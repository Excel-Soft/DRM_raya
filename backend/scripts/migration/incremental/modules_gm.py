"""
GM-side old-DRM tables for the incremental import (Admin -> Old Data Import), plugged into the
generic engine of sync_modern.py (generic_sql / generic_rollback_sql). Transforms:
scripts/migration/create-sync-tf-gmextra.sql (each validated against every migrated row: 0 differences).

Depends on: users, customers (run before every generic module). None of these tables references
drm.gm_entries: the first migration kept the old GM id as text (legacy_gm_id) and refund gm_entry_id NULL,
so the order relative to the gm_entry module does not matter. The installments / receipts that
webxl_verify_gm_delay_amount also feeds stay in sync_modern.gm_installments_sql (not duplicated here).

Only rows the new app never writes are 3-way updated freely (the legacy_* payload copies). For temp / refund
GMs and the VAS commission rows the app has its own workflow; the 3-way merge keeps any field changed in the
app (reported as a conflict), and the exists guards skip a record the app already created.
"""
from __future__ import annotations


def _ql(v: str) -> str:
    return "'" + v.replace("'", "''") + "'"


MODULES: list[dict] = [
    # Account -> Temp GM (migrate-legacy-temp-gm.sql). created_by(_user_id) / created_at / updated_at are
    # insert-only. Old DRM clears / deletes temp GMs, so status and the deleted flags follow it (3-way: a
    # status set in the new app — approved / rejected — is kept and reported). Note: the per-field merge can
    # still hide (is_deleted) an entry the app approved if the old DRM deletes it afterwards; that is the
    # old DRM's latest decision and the status conflict is reported.
    # exists: the app allows one active Temp GM per company (COMPANY_HAS_TEMP_GM) -> a new active old temp
    # GM for a company that already has an active app-made one is skipped.
    {"key": "temp_gm", "label": "Temp GM", "legacy": "webxl_tem_gm", "modern": "temp_gm_entries",
     "entity": "temp_gm", "tf": "tf_temp_gm", "new_id": "gen_random_uuid()::text",
     "insert": ["company_name", "person_name", "amount", "amount_type", "reason", "comment", "status",
                "created_by_user_id", "created_by", "created_at", "updated_at", "is_deleted", "deleted_at",
                "delete_reason"],
     "update": ["company_name", "person_name", "amount", "amount_type", "reason", "comment", "status",
                "is_deleted", "deleted_at", "delete_reason"],
     "touch_updated_at": True,
     "exists": """NOT r.is_deleted AND r.company_name <> '-'
                  AND EXISTS (SELECT 1 FROM drm.temp_gm_entries x
                               WHERE NOT coalesce(x.is_deleted, false)
                                 AND lower(btrim(x.company_name)) = lower(btrim(r.company_name))
                                 AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lx
                                                  WHERE lx.modern_table = 'temp_gm_entries' AND lx.modern_id = x.id::text))"""},
    # Account -> Refund GM (migrate-legacy-refund-gm.sql). Only refunds still active in the old DRM are
    # copied (a deleted one -> rejected 'deleted_in_old_drm'; a copied refund deleted later in the old DRM
    # is NOT removed here — the engine never deletes — it stays until deleted in the app).
    # created_by_user_id / created_at insert-only; HOD status / comment edits in the app are kept (3-way).
    # exists: an app-made refund for the same company and amount.
    {"key": "refund_gm", "label": "Refund GM", "legacy": "webxl_refund_gm", "modern": "refund_gm_entries",
     "entity": "refund_gm", "tf": "tf_refund_gm", "new_id": "gen_random_uuid()::text",
     "insert": ["company_name", "person_name", "amount", "amount_type", "comment", "status", "created_by_user_id",
                "created_at"],
     "update": ["company_name", "person_name", "amount", "amount_type", "comment", "status"],
     "exists": """r.company_name <> '-'
                  AND EXISTS (SELECT 1 FROM drm.refund_gm_entries x
                               WHERE lower(btrim(x.company_name)) = lower(btrim(r.company_name)) AND x.amount = r.amount
                                 AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lx
                                                  WHERE lx.modern_table = 'refund_gm_entries' AND lx.modern_id = x.id::text))"""},
    # Read-only copies of old GM tables (run-wave6 / run-wave7 batch transforms). The app only reads them
    # (BV-date edits go to drm.legacy_gmaccount_bv_overrides, keyed by the old id), so every column follows
    # the old DRM. created_at is the copy time (column default), as in the first migration.
    {"key": "gmaccount", "label": "GM accounts (BV dates)", "legacy": "webxl_gmaccount", "modern": "legacy_gm_accounts",
     "entity": "gmaccount_row", "tf": "tf_gmaccount", "new_id": "gen_random_uuid()",
     "insert": ["customer_id", "sales_person_id", "bv_date", "start_date", "end_date", "last_start_date",
                "last_expire_date", "renewal", "payload"],
     "update": ["customer_id", "sales_person_id", "bv_date", "start_date", "end_date", "last_start_date",
                "last_expire_date", "renewal", "payload"]},
    {"key": "gmaccount_history", "label": "GM account history", "legacy": "webxl_gmaccount_history",
     "modern": "legacy_gm_account_history", "entity": "gmaccount_history_row", "tf": "tf_gmaccount_history",
     "new_id": "gen_random_uuid()",
     "insert": ["customer_id", "user_id", "title", "bv_date", "bv_expire", "payload"],
     "update": ["customer_id", "user_id", "title", "bv_date", "bv_expire", "payload"]},
    {"key": "dollar_pay", "label": "Dollar payments", "legacy": "webxl_dollar_pay", "modern": "legacy_dollar_pay",
     "entity": "dollar_pay_row", "tf": "tf_dollar_pay", "new_id": "gen_random_uuid()",
     "insert": ["customer_id", "user_id", "legacy_gm_id", "payload"],
     "update": ["customer_id", "user_id", "legacy_gm_id", "payload"]},
    {"key": "verify_gm_cash", "label": "GM cash", "legacy": "webxl_verify_gm_cash", "modern": "legacy_verify_gm_cash",
     "entity": "verify_gm_cash_row", "tf": "tf_verify_gm_cash", "new_id": "gen_random_uuid()",
     "insert": ["customer_id", "user_id", "legacy_gm_id", "pkr", "total_balance", "payload"],
     "update": ["customer_id", "user_id", "legacy_gm_id", "pkr", "total_balance", "payload"]},
    # copy of webxl_verify_gm_delay_amount only; receipts / schedules: sync_modern.gm_installments_sql
    {"key": "verify_gm_delay", "label": "GM delay / installment rows", "legacy": "webxl_verify_gm_delay_amount",
     "modern": "legacy_verify_gm_delay", "entity": "verify_gm_delay_row", "tf": "tf_verify_gm_delay",
     "new_id": "gen_random_uuid()",
     "insert": ["customer_id", "user_id", "legacy_gm_id", "payload"],
     "update": ["customer_id", "user_id", "legacy_gm_id", "payload"]},
    # VAS commission (run-pilot-transform.mjs + add-vas-comm-final-verify-columns.sql). id is a SERIAL that
    # keeps the OLD id (the app joins the archive on _legacy_pk = id), so new_id = the old id; the sequence
    # is moved past it afterwards (CUSTOM_STEPS vas_comm_final_seq), otherwise the app's next Verify insert
    # would collide. The app creates rows (Verify) and sets user_status / user_status_date -> 3-way keeps them.
    # exists: the old id is already taken by an app-made row (the pilot rejected that as duplicate_modern_id;
    # that old row is then not copied and shows as skippedExisting), or the app already made the row for the
    # same user / type / year / month (the app's own duplicate rule) -> skipped.
    {"key": "vas_comm_final", "label": "VAS commission (final)", "legacy": "webxl_vas_comm_final",
     "modern": "webxl_vas_comm_final", "entity": "webxl_vas_comm_final_row", "tf": "tf_vas_comm_final",
     "new_id": r"""CASE WHEN migration_meta.tf_vas_comm_final(to_jsonb(a))->>'id' ~ '^\d{1,9}$'
                        THEN (migration_meta.tf_vas_comm_final(to_jsonb(a))->>'id')::int END""",
     "insert": ["user_id", "manager_approve", "hod_status", "user_status", "account_pay_status", "account_pay_date",
                "comm_year", "comm_month", "comm_type", "per", "comm", "reward", "team_reward", "final_pay_amount",
                "manager_approve_date", "hod_satatus_date", "total_amount", "user_status_date"],
     "update": ["user_id", "manager_approve", "hod_status", "user_status", "account_pay_status", "account_pay_date",
                "comm_year", "comm_month", "comm_type", "per", "comm", "reward", "team_reward", "final_pay_amount",
                "manager_approve_date", "hod_satatus_date", "total_amount", "user_status_date"],
     "exists": r"""EXISTS (SELECT 1 FROM drm.webxl_vas_comm_final x WHERE x.id = r.id)
                  OR EXISTS (SELECT 1 FROM drm.webxl_vas_comm_final x
                              WHERE x.user_id = r.user_id AND x.comm_type IS NOT DISTINCT FROM r.comm_type
                                AND x.comm_year IS NOT DISTINCT FROM r.comm_year
                                AND NULLIF(regexp_replace(coalesce(x.comm_month, ''), '\D', '', 'g'), '')::int
                                    IS NOT DISTINCT FROM NULLIF(regexp_replace(coalesce(r.comm_month, ''), '\D', '', 'g'), '')::int
                                AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lx
                                                 WHERE lx.modern_table = 'webxl_vas_comm_final' AND lx.modern_id = x.id::text))"""},
]


def vas_comm_final_seq_sql(run: str) -> str:
    """After the vas_comm_final module inserted rows with their old ids: move the SERIAL past them so the
    app's next INSERT (VAS Verify) does not collide. Never moves it backwards."""
    return f"""
SET lock_timeout = '15s';
SELECT json_build_object('module', 'vasCommFinalSeq', 'label', 'VAS commission id sequence', 'run', {_ql(run)},
  'sequence', setval('drm.webxl_vas_comm_final_id_seq',
                     GREATEST((SELECT coalesce(max(id), 1) FROM drm.webxl_vas_comm_final),
                              (SELECT last_value FROM drm.webxl_vas_comm_final_id_seq))));
"""


def vas_comm_final_seq_rollback_sql(run: str) -> str:
    # a sequence is never moved back (ids the app may have used since must stay unique); nothing to undo
    return f"""
SELECT json_build_object('table', 'webxl_vas_comm_final_id_seq', 'run', {_ql(run)}, 'restored', 0);
"""


# custom steps: run right after the generic module named in "after"; rollback in reverse order
CUSTOM_STEPS: list[dict] = [
    {"key": "vas_comm_final_seq", "label": "VAS commission id sequence", "after": "vas_comm_final",
     "sql": vas_comm_final_seq_sql, "rollback": vas_comm_final_seq_rollback_sql},
]
