"""HR / office-finance sync modules for the incremental old-DRM import (group "hr").

Transforms: scripts/migration/create-sync-tf-hr.sql (validated against every migrated row).
Same schema as GENERIC_MODULES in sync_modern.py. All modules depend only on the users module
(people are mapped through migration_legacy_ids entity 'user'); office expenses also read the
chart-of-accounts head mappings (entity 'account_head', not synced by the import). They do not
depend on each other: webxl_pay_loan.loan_id is kept as the old loan id text (it is not resolved to
drm.loan_requests), so pay-loan rows do not need the advance-salary module first. They are listed
in the order the original scripts ran them.

Common choices:
  * created_at / created_by / user (person) columns are insert-only.
  * Approval-workflow fields the new app owns are insert-only: leave status / approved_by_user_id,
    overtime status, loan status / manager_approved_at / hod_approved_at / rejection_reason,
    penalty approval_status, donation status.
  * `exists` skips an old record that staff already entered in the new app (same natural key on a
    row that has NO legacy mapping, i.e. created in the new app), never a migrated row.
  * new_id: varchar ids -> gen_random_uuid()::text; uuid ids (legacy_loan_payments, penalties) ->
    gen_random_uuid(). No serial ids.
"""


def _ql(v: str) -> str:
    return "'" + str(v).replace("'", "''") + "'"


def _app_made(table: str, alias: str = "x") -> str:
    """the row has no legacy mapping -> it was created in the new app"""
    return (f"NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lx "
            f"WHERE lx.modern_table = {_ql(table)} AND lx.modern_id = {alias}.id::text)")


MODULES: list[dict] = [
    # leaves (tf_leave = run-wave6 leave). status is always 'Approved' in the first migration and
    # approved_by_user_id comes from the old hod column; both belong to the app's approval flow ->
    # insert-only. A leave the employee already filed in the new app for the same days is skipped.
    {"key": "leave", "label": "Leaves", "legacy": "webxl_leave", "modern": "leave_requests",
     "entity": "leave_row", "tf": "tf_leave", "new_id": "gen_random_uuid()::text",
     "insert": ["user_id", "purpose", "leave_type", "alternative", "from_date", "to_date", "time", "description",
                "status", "approved_by_user_id", "created_at", "updated_at"],
     "update": ["purpose", "leave_type", "alternative", "from_date", "to_date", "time", "description"],
     "touch_updated_at": True,
     "exists": f"""EXISTS (SELECT 1 FROM drm.leave_requests x
                          WHERE x.user_id = r.user_id AND x.from_date::date = r.from_date::date
                            AND x.to_date::date = r.to_date::date AND {_app_made('leave_requests')})"""},
    # overtime (tf_overtime = run-wave6 overtime). date (= old create_date) and status insert-only.
    # Skipped when the new app already has overtime of that user on that day with the same minutes.
    {"key": "overtime", "label": "Overtime", "legacy": "webxl_overtime", "modern": "overtime_records",
     "entity": "overtime_row", "tf": "tf_overtime", "new_id": "gen_random_uuid()::text",
     "insert": ["user_id", "task_title", "time_spent", "task_details", "date", "status", "created_at", "updated_at"],
     "update": ["task_title", "time_spent", "task_details"],
     "touch_updated_at": True,
     "exists": f"""EXISTS (SELECT 1 FROM drm.overtime_records x
                          WHERE x.user_id = r.user_id AND x.date::date = r.date::date
                            AND x.time_spent = r.time_spent AND {_app_made('overtime_records')})"""},
    # office expenses (tf_office_expense = run-wave6 expense + chart-of-accounts expense heads).
    # created_by / created_at insert-only; head, office, amount, voucher, detail, date 3-way.
    # The General Ledger entry is posted / kept in step by expense_ledger_sql() (CUSTOM_STEPS).
    # Skipped when an expense with the same voucher number, amount and day was entered in the new app.
    {"key": "office_expense", "label": "Office expenses", "legacy": "webxl_expense", "modern": "office_expenses",
     "entity": "expense_row", "tf": "tf_office_expense", "new_id": "gen_random_uuid()::text",
     "insert": ["expense_head", "office", "amount", "currency", "voucher_number", "detail", "expense_date",
                "created_by_user_id", "created_at"],
     "update": ["expense_head", "office", "amount", "voucher_number", "detail", "expense_date"],
     "exists": f"""r.voucher_number IS NOT NULL
                  AND EXISTS (SELECT 1 FROM drm.office_expenses x
                               WHERE btrim(x.voucher_number) = r.voucher_number AND x.amount = r.amount
                                 AND x.expense_date::date = r.expense_date::date AND {_app_made('office_expenses')})"""},
    # cheques (tf_cheque = run-wave7 cheque_system + fix-legacy-cheque-status-type). status is the old
    # used / un-used flag (Cleared / Pending), not an approval step: 3-way updated so a cheque used in
    # the old DRM shows as used (the app only ever sets Cleared; an app change is kept as a conflict).
    # created_by / created_at insert-only. Skipped when the app already has that cheque number + amount.
    {"key": "cheque", "label": "Cheques", "legacy": "webxl_cheque_system", "modern": "cheques",
     "entity": "cheque_row", "tf": "tf_cheque", "new_id": "gen_random_uuid()::text",
     "insert": ["cheque_number", "bank_name", "amount", "currency", "company_name", "cheque_date", "status", "notes",
                "cheque_type", "created_by_user_id", "created_at", "updated_at"],
     "update": ["cheque_number", "bank_name", "amount", "company_name", "cheque_date", "status", "notes", "cheque_type"],
     "touch_updated_at": True,
     "exists": f"""EXISTS (SELECT 1 FROM drm.cheques x
                          WHERE btrim(x.cheque_number) = btrim(r.cheque_number) AND x.amount = r.amount
                            AND {_app_made('cheques')})"""},
    # penalties (tf_penalty = run-wave7 penalty). employee / created_by / approval_status / created_at
    # insert-only (the app runs approval, dispute and void on its own columns).
    # Skipped when the app already has a live penalty for that employee, day, head and amount.
    {"key": "penalty", "label": "Penalties", "legacy": "webxl_penalty", "modern": "penalties",
     "entity": "penalty_row", "tf": "tf_penalty", "new_id": "gen_random_uuid()",
     "insert": ["employee_id", "penalty_head", "reason", "amount", "penalty_date", "created_by", "approval_status",
                "created_at"],
     "update": ["penalty_head", "reason", "amount", "penalty_date"],
     "touch_updated_at": True,
     "exists": f"""EXISTS (SELECT 1 FROM drm.penalties x
                          WHERE x.employee_id = r.employee_id AND x.penalty_date = r.penalty_date
                            AND x.amount = r.amount AND lower(btrim(x.penalty_head)) = lower(btrim(r.penalty_head))
                            AND x.deleted_at IS NULL AND {_app_made('penalties')})"""},
    # advance salary -> loan requests (tf_loan_request = run-wave7 advance_salary + fix-legacy-loan-requests).
    # status / approval dates / rejection reason are the app's loan workflow -> insert-only (a loan
    # approved later in the old DRM keeps its imported status; set it in the app). amount, instalment,
    # remaining (old payroll deductions) and detail are 3-way updated; the app's own "pay" also writes
    # remaining_amount, so a loan paid in the new app keeps its value (conflict).
    # Skipped when the app already has a loan for that user with the same amount created the same day.
    {"key": "loan_request", "label": "Loans (advance salary)", "legacy": "webxl_addvance_salary",
     "modern": "loan_requests", "entity": "advance_salary_row", "tf": "tf_loan_request",
     "new_id": "gen_random_uuid()::text",
     "insert": ["user_id", "amount", "installment_amount", "remaining_amount", "detail", "status",
                "manager_approved_at", "hod_approved_at", "rejection_reason", "created_at", "updated_at"],
     "update": ["amount", "installment_amount", "remaining_amount", "detail"],
     "touch_updated_at": True,
     "exists": f"""EXISTS (SELECT 1 FROM drm.loan_requests x
                          WHERE x.user_id = r.user_id AND x.amount = r.amount
                            AND x.created_at::date = r.created_at::date AND {_app_made('loan_requests')})"""},
    # loan payments (tf_loan_payment = run-wave7 pay_loan). No exists guard: payments made in the new
    # app carry the drm loan uuid in legacy_loan_id and are separate real payments.
    {"key": "loan_payment", "label": "Loan payments", "legacy": "webxl_pay_loan", "modern": "legacy_loan_payments",
     "entity": "pay_loan_row", "tf": "tf_loan_payment", "new_id": "gen_random_uuid()",
     "insert": ["user_id", "legacy_loan_id", "amount", "paid_at"],
     "update": ["legacy_loan_id", "amount", "paid_at"]},
    # donations (tf_donation = run-wave7 donation). status insert-only; no natural key to detect an
    # app-made duplicate (old rows have no reference number and mostly no date) -> no exists guard.
    {"key": "donation", "label": "Donations", "legacy": "webxl_donation", "modern": "donations",
     "entity": "donation_row", "tf": "tf_donation", "new_id": "gen_random_uuid()::text",
     "insert": ["company_name", "title", "person_name", "amount", "currency", "comment", "status", "created_at"],
     "update": ["person_name", "amount", "comment"]},
]


def expense_ledger_sql(run: str) -> str:
    """General Ledger entries of the office expenses this import inserted / updated
    (= backfill-ledger-from-legacy-expenses.sql, and office-account-routes PATCH /expenses for changes):
      * an expense booked on a chart-of-accounts head (expense_head = account_heads.id) without an
        'office_expense' ledger entry gets one Debit entry, exactly like the backfill;
      * an expense whose fields this import updated gets its existing entry brought in line
        (account head, amount, currency, date, entry date, description, branch) — what the app does on
        an edit — only while the expense is on a chart-of-accounts head.
    Every insert / change is logged under modern_table 'expense_ledger_entries' (own name, so the
    payments module's rollback of 'ledger_entries' never touches these rows)."""
    r = _ql(run)
    return f"""
SET lock_timeout = '15s';
BEGIN;
CREATE TEMP TABLE elx ON COMMIT DROP AS
  SELECT h.modern_id AS oid, min(h.legacy_id) AS legacy_id, bool_or(h.action = 'update') AS updated
    FROM migration_meta.import_modern_history h
   WHERE h.run_id = {r}::uuid AND h.modern_table = 'office_expenses' AND h.legacy_table = 'webxl_expense'
   GROUP BY h.modern_id;
CREATE TEMP TABLE eld ON COMMIT DROP AS
  SELECT e.oid, e.legacy_id, e.updated, le.id AS le_id, to_jsonb(le) AS cur, o.office, o.created_by_user_id,
         jsonb_build_object(
           'account_head_id', o.expense_head, 'amount', o.amount,
           'currency', coalesce(nullif(o.currency, ''), 'PKR'),
           'date', to_jsonb(o.expense_date), 'entry_date', to_jsonb(o.expense_date::date::timestamp),
           'description', coalesce(nullif(btrim(o.detail), ''), 'Office Expense - ' || o.office),
           'branch', o.office) AS want
    FROM elx e
    JOIN drm.office_expenses o ON o.id = e.oid
    JOIN drm.account_heads a ON a.id = o.expense_head
    LEFT JOIN LATERAL (SELECT * FROM drm.ledger_entries x
                        WHERE x.reference_id = o.id AND x.reference_type = 'office_expense'
                        ORDER BY x.created_at, x.id LIMIT 1) le ON true;
CREATE TEMP TABLE eli ON COMMIT DROP AS
  SELECT d.*, gen_random_uuid()::text AS new_id FROM eld d WHERE d.le_id IS NULL;
INSERT INTO drm.ledger_entries
  (id, account_head_id, entry_type, amount, currency, date, entry_date, description, category,
   reference_id, reference_type, branch, status, created_by_user_id, posted_at, created_at, updated_at)
SELECT i.new_id, w.account_head_id, 'Debit', w.amount, w.currency, w.date, w.entry_date, w.description, 'Expenses',
       i.oid, 'office_expense', w.branch, 'Posted', i.created_by_user_id, w.date, now(), now()
  FROM eli i CROSS JOIN LATERAL jsonb_populate_record(NULL::drm.ledger_entries, i.want) w;
INSERT INTO migration_meta.import_modern_history (run_id, modern_table, modern_id, legacy_table, legacy_id, action)
SELECT {r}::uuid, 'expense_ledger_entries', new_id, 'webxl_expense', legacy_id, 'insert' FROM eli;
CREATE TEMP TABLE elu ON COMMIT DROP AS
  SELECT d.le_id, d.legacy_id,
         (SELECT jsonb_object_agg(k, d.want->k) FROM jsonb_object_keys(d.want) k
           WHERE (to_jsonb(jsonb_populate_record(NULL::drm.ledger_entries, d.want))->k) IS DISTINCT FROM (d.cur->k)) AS newv,
         (SELECT jsonb_object_agg(k, coalesce(d.cur->k, 'null'::jsonb)) FROM jsonb_object_keys(d.want) k
           WHERE (to_jsonb(jsonb_populate_record(NULL::drm.ledger_entries, d.want))->k) IS DISTINCT FROM (d.cur->k)) AS oldv
    FROM eld d WHERE d.le_id IS NOT NULL AND d.updated;
DELETE FROM elu WHERE newv IS NULL;
UPDATE drm.ledger_entries t SET
       account_head_id = CASE WHEN u.newv ? 'account_head_id' THEN p.account_head_id ELSE t.account_head_id END,
       amount = CASE WHEN u.newv ? 'amount' THEN p.amount ELSE t.amount END,
       currency = CASE WHEN u.newv ? 'currency' THEN p.currency ELSE t.currency END,
       date = CASE WHEN u.newv ? 'date' THEN p.date ELSE t.date END,
       entry_date = CASE WHEN u.newv ? 'entry_date' THEN p.entry_date ELSE t.entry_date END,
       description = CASE WHEN u.newv ? 'description' THEN p.description ELSE t.description END,
       branch = CASE WHEN u.newv ? 'branch' THEN p.branch ELSE t.branch END,
       updated_at = now()
  FROM elu u CROSS JOIN LATERAL jsonb_populate_record(NULL::drm.ledger_entries, u.newv) p
 WHERE t.id = u.le_id;
INSERT INTO migration_meta.import_modern_history (run_id, modern_table, modern_id, legacy_table, legacy_id, action, old_values, new_values)
SELECT {r}::uuid, 'expense_ledger_entries', le_id, 'webxl_expense', legacy_id, 'update', oldv, newv FROM elu;
SELECT json_build_object('module', 'expenseLedger', 'label', 'Office expense ledger entries',
  'expensesTouched', (SELECT count(*) FROM elx),
  'onChartOfAccounts', (SELECT count(*) FROM eld),
  'inserted', (SELECT count(*) FROM eli),
  'updated', (SELECT count(*) FROM elu));
COMMIT;
"""


def expense_ledger_rollback_sql(run: str) -> str:
    """Remove the ledger entries this import posted; restore each changed field whose current
    value is still the one the import wrote (later edits are kept)."""
    r = _ql(run)
    return f"""
SET lock_timeout = '15s';
BEGIN;
CREATE TEMP TABLE elr ON COMMIT DROP AS
  SELECT h.modern_id, f.key AS f, f.value AS oldv, h.new_values->f.key AS newv
    FROM migration_meta.import_modern_history h, jsonb_each(h.old_values) f
   WHERE h.run_id = {r}::uuid AND h.modern_table = 'expense_ledger_entries' AND h.action = 'update';
CREATE TEMP TABLE elr2 ON COMMIT DROP AS
  SELECT g.* FROM elr g JOIN drm.ledger_entries t ON t.id = g.modern_id
   WHERE (to_jsonb(t)->g.f) IS NOT DISTINCT FROM
         (to_jsonb(jsonb_populate_record(NULL::drm.ledger_entries, jsonb_build_object(g.f, g.newv)))->g.f);
WITH x AS (SELECT modern_id, jsonb_object_agg(f, oldv) AS v FROM elr2 GROUP BY modern_id),
upd AS (
  UPDATE drm.ledger_entries t SET
         account_head_id = CASE WHEN x.v ? 'account_head_id' THEN p.account_head_id ELSE t.account_head_id END,
         amount = CASE WHEN x.v ? 'amount' THEN p.amount ELSE t.amount END,
         currency = CASE WHEN x.v ? 'currency' THEN p.currency ELSE t.currency END,
         date = CASE WHEN x.v ? 'date' THEN p.date ELSE t.date END,
         entry_date = CASE WHEN x.v ? 'entry_date' THEN p.entry_date ELSE t.entry_date END,
         description = CASE WHEN x.v ? 'description' THEN p.description ELSE t.description END,
         branch = CASE WHEN x.v ? 'branch' THEN p.branch ELSE t.branch END
    FROM x CROSS JOIN LATERAL jsonb_populate_record(NULL::drm.ledger_entries, x.v) p
   WHERE t.id = x.modern_id
  RETURNING 1),
d AS (
  DELETE FROM drm.ledger_entries t USING migration_meta.import_modern_history h
   WHERE h.run_id = {r}::uuid AND h.modern_table = 'expense_ledger_entries' AND h.action = 'insert'
     AND t.id = h.modern_id
  RETURNING 1)
SELECT json_build_object('table', 'expense_ledger_entries', 'removedRows', (SELECT count(*) FROM d),
                         'restoredRows', (SELECT count(*) FROM upd),
                         'keptNewerEdits', (SELECT count(*) FROM elr) - (SELECT count(*) FROM elr2));
COMMIT;
"""


# Custom steps: run AFTER the generic module named in "after" (sync), and their rollback BEFORE that
# module's generic rollback (order does not matter for correctness here: the ledger rows are found
# through the import history, not through the expense rows).
CUSTOM_STEPS: list[dict] = [
    {"key": "expense_ledger", "label": "Office expense ledger entries", "after": "office_expense",
     "sql": expense_ledger_sql, "rollback_sql": expense_ledger_rollback_sql},
]
