-- SQL ports of the first-migration HR / office-finance transforms, for the incremental old-DRM import
-- (same style as create-incremental-sync-functions.sql: input = to_jsonb(legacy_archive row), output =
-- jsonb of the drm.* columns the original INSERT set (except id) after every later SQL fix; '_reject' =
-- row the original skipped with that reason).
--
--   tf_leave(row)          = run-wave6-batch-transform.mjs leave       webxl_leave           -> drm.leave_requests (leave_row)
--   tf_overtime(row)       = run-wave6-batch-transform.mjs overtime    webxl_overtime        -> drm.overtime_records (overtime_row)
--   tf_office_expense(row) = run-wave6-batch-transform.mjs expense     webxl_expense         -> drm.office_expenses (expense_row)
--                            + migrate-legacy-chart-of-accounts.sql part 2 (expense_head)
--                            (the General Ledger row of backfill-ledger-from-legacy-expenses.sql is posted by
--                             expense_ledger_sql() in incremental/modules_hr.py, not by this function)
--   tf_loan_request(row)   = run-wave7-batch-transform.mjs advance_salary webxl_addvance_salary -> drm.loan_requests
--                            (advance_salary_row) + fix-legacy-loan-requests.sql
--   tf_loan_payment(row)   = run-wave7-batch-transform.mjs pay_loan    webxl_pay_loan        -> drm.legacy_loan_payments (pay_loan_row)
--   tf_penalty(row)        = run-wave7-batch-transform.mjs penalty     webxl_penalty         -> drm.penalties (penalty_row)
--   tf_donation(row)       = run-wave7-batch-transform.mjs donation    webxl_donation        -> drm.donations (donation_row)
--   tf_cheque(row)         = run-wave7-batch-transform.mjs cheque_system webxl_cheque_system -> drm.cheques (cheque_row)
--                            + fix-legacy-cheque-status-type.sql
--
-- Common rules (migration-helpers.mjs):
--   userMap.get(String(x))  exact (untrimmed) legacy id lookup on migration_legacy_ids (entity 'user'); null -> 'null'.
--   fallback user           "SELECT id FROM drm.users ORDER BY created_at LIMIT 1" at migration time = 5e27b8fb-...
--                           (seen on all 9,233 fallback expenses), pinned while it exists (as tf_attendance_month).
--   trimOrNull              migration_meta.mig_trim.  .slice(0, n) -> left(.., n).
--   parseTs                 migration_meta.mig_ts (wall clock; the pg driver wrote JS Dates as Europe/Berlin local
--                           time, so timestamp w/o tz columns hold that wall clock, timestamptz columns get
--                           mig_ts(..) AT TIME ZONE 'Europe/Berlin', and "($n::timestamptz)::date" is the wall-clock date).
--   new Date() / now()      "now" (Berlin wall clock) — differs from the migrated row by design.
--   money(v, d)             trimOrNull, commas removed, /^-?\d+(\.\d+)?$/ else d -> migration_meta.mig_money(v, d::numeric).
-- Rollback: create-sync-tf-hr.rollback.sql
BEGIN;

-- fallback user of the wave6/wave7 scripts
CREATE OR REPLACE FUNCTION migration_meta.mig_hr_fallback_user() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    (SELECT id FROM drm.users WHERE id = '5e27b8fb-b68b-4a2f-beee-50f14197cba3'::uuid),
    (SELECT id FROM drm.users ORDER BY created_at, id LIMIT 1))
$$;

-- userMap.get(String(v)): exact legacy id, no trim, no '0' special case
CREATE OR REPLACE FUNCTION migration_meta.mig_hr_user(v text) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT m.modern_id::uuid FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = coalesce(v, 'null')
   LIMIT 1
$$;

-- PostgreSQL "text::timestamp" as used by the SQL fixes; NULL instead of an error
CREATE OR REPLACE FUNCTION migration_meta.mig_hr_try_ts(v text) RETURNS timestamp
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  RETURN v::timestamp;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;

-- mapLeaveType (run-wave6-batch-transform.mjs)
CREATE OR REPLACE FUNCTION migration_meta.mig_hr_leave_type(raw text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN s LIKE '%sick%' THEN 'Sick'
    WHEN s LIKE '%casual%' THEN 'Casual'
    WHEN s LIKE '%annual%' THEN 'Annual'
    WHEN s LIKE '%emergency%' THEN 'Emergency'
    WHEN s LIKE '%half%' THEN 'HalfDay'
    WHEN s LIKE '%unpaid%' THEN 'Unpaid'
    WHEN s LIKE '%maternity%' THEN 'Maternity'
    WHEN s LIKE '%paternity%' THEN 'Paternity'
    ELSE 'Other' END
    FROM (SELECT lower(coalesce(migration_meta.mig_trim(raw), '')) AS s) x
$$;

-- parseOvertimeMinutes (run-wave6-batch-transform.mjs): '' -> 60; Number(s) finite > 0 -> min(trunc, 1440);
-- else first run of digits -> min(Number(digits), 1440); else 60
CREATE OR REPLACE FUNCTION migration_meta.mig_hr_ot_minutes(raw text) RETURNS int
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  s text := migration_meta.mig_trim(raw);
  n float8;
  d text;
BEGIN
  IF s IS NULL THEN RETURN 60; END IF;
  n := migration_meta.mig_jsnum(s);
  IF n IS NOT NULL AND n NOT IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8) AND n > 0 THEN
    RETURN least(trunc(n::numeric), 1440)::int;
  END IF;
  d := substring(s FROM '([0-9]+)');
  IF d IS NULL THEN RETURN 60; END IF;
  RETURN least(d::numeric, 1440)::int;
END $$;

-- webxl_leave -> drm.leave_requests. Rules:
--   user_id    userMap(user_id), else reject 'unmapped_user'
--   from_date  parseTs(st_date) ?? parseTs(create_date) ?? now;  to_date = parseTs(end_date) ?? from_date
--   purpose    trim(purpose) ?? 'Legacy leave' (500); leave_type mapLeaveType(leave_type);
--   alternative trim(alternative) ?? 'N/A' (500); time trim(time); description trim(detail)
--   status     'Approved' (always — the old dep/hod Pending/Approved state was not carried over)
--   approved_by_user_id userMap(hod) (old hod holds a status word, so this is NULL in practice)
--   created_at = updated_at = from_date
CREATE OR REPLACE FUNCTION migration_meta.tf_leave(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  uid uuid := migration_meta.mig_hr_user(j->>'user_id');
  f timestamp;
  t timestamp;
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_user'); END IF;
  f := coalesce(migration_meta.mig_ts(j->>'st_date'), migration_meta.mig_ts(j->>'create_date'),
                now() AT TIME ZONE 'Europe/Berlin');
  t := coalesce(migration_meta.mig_ts(j->>'end_date'), f);
  RETURN jsonb_build_object(
    'user_id', uid,
    'purpose', left(coalesce(migration_meta.mig_trim(j->>'purpose'), 'Legacy leave'), 500),
    'leave_type', migration_meta.mig_hr_leave_type(j->>'leave_type'),
    'alternative', left(coalesce(migration_meta.mig_trim(j->>'alternative'), 'N/A'), 500),
    'from_date', to_jsonb(f),
    'to_date', to_jsonb(t),
    'time', migration_meta.mig_trim(j->>'time'),
    'description', migration_meta.mig_trim(j->>'detail'),
    'status', 'Approved',
    'approved_by_user_id', migration_meta.mig_hr_user(j->>'hod'),
    'created_at', to_jsonb(f),
    'updated_at', to_jsonb(f));
END $$;

-- webxl_overtime -> drm.overtime_records. Rules:
--   user_id userMap(user_id), else reject 'unmapped_user'
--   task_title trim(purpose) ?? trim(dep_title) ?? 'Overtime' (300); time_spent parseOvertimeMinutes(time)
--   task_details trim(detail) ?? '-' (4000); date = created_at = updated_at = parseTs(create_date) ?? now
--   status 'Approved'
CREATE OR REPLACE FUNCTION migration_meta.tf_overtime(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  uid uuid := migration_meta.mig_hr_user(j->>'user_id');
  d timestamp;
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_user'); END IF;
  d := coalesce(migration_meta.mig_ts(j->>'create_date'), now() AT TIME ZONE 'Europe/Berlin');
  RETURN jsonb_build_object(
    'user_id', uid,
    'task_title', left(coalesce(migration_meta.mig_trim(j->>'purpose'), migration_meta.mig_trim(j->>'dep_title'), 'Overtime'), 300),
    'time_spent', migration_meta.mig_hr_ot_minutes(j->>'time'),
    'task_details', left(coalesce(migration_meta.mig_trim(j->>'detail'), '-'), 4000),
    'date', to_jsonb(d),
    'status', 'Approved',
    'created_at', to_jsonb(d),
    'updated_at', to_jsonb(d));
END $$;

-- webxl_expense -> drm.office_expenses. Rules:
--   created_by_user_id userMap(created_by) ?? fallback user (reject 'no_user' only without any user)
--   expense_head  wave6: trimOrNull(head_id) ? 'Head ' + head_id (untrimmed) : 'Legacy' (200); then
--                 migrate-legacy-chart-of-accounts.sql, only for the 'Head <n>' placeholder:
--                   create_date >= '2025-01-01' (text compare) -> account_heads id mapped from
--                       webxl_coa_sub_transactional_heads phead_id (entity 'account_head')
--                   otherwise -> '<webxl_expenses_head(phead_id).expenName> / <webxl_expenses_head(head_id).expenName>'
--                       (child only when head_id <> '0'; empty parts dropped)
--                   no match -> placeholder kept
--   office trim(office) ?? 'Main' (200); amount money(amount, 0); currency 'PKR'; voucher_number trim; detail trim
--   expense_date  date of (parseTs(create_date) ?? now) at midnight; created_at = parseTs(create_date) ?? now
CREATE OR REPLACE FUNCTION migration_meta.tf_office_expense(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  uid uuid := coalesce(migration_meta.mig_hr_user(j->>'created_by'), migration_meta.mig_hr_fallback_user());
  d timestamp := coalesce(migration_meta.mig_ts(j->>'create_date'), now() AT TIME ZONE 'Europe/Berlin');
  head text := left(CASE WHEN migration_meta.mig_trim(j->>'head_id') IS NOT NULL THEN 'Head ' || (j->>'head_id')
                         ELSE 'Legacy' END, 200);
  coa text;
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('_reject', 'no_user'); END IF;
  IF head ~ '^Head [0-9]+$' THEN
    IF (j->>'create_date') >= '2025-01-01' THEN
      SELECT am.modern_id INTO coa FROM migration_meta.migration_legacy_ids am
       WHERE am.entity_type = 'account_head' AND am.legacy_table = 'webxl_coa_sub_transactional_heads'
         AND am.legacy_id = j->>'phead_id' LIMIT 1;
    ELSE
      SELECT NULLIF(concat_ws(' / ',
               NULLIF(btrim((SELECT ph."expenName" FROM legacy_archive.webxl_expenses_head ph
                              WHERE ph.head_id = j->>'phead_id' ORDER BY ph._archive_row_id LIMIT 1)), ''),
               CASE WHEN (j->>'head_id') <> '0' THEN
                 NULLIF(btrim((SELECT ch."expenName" FROM legacy_archive.webxl_expenses_head ch
                                WHERE ch.head_id = j->>'head_id' ORDER BY ch._archive_row_id LIMIT 1)), '') END), '')
        INTO coa;
    END IF;
    head := coalesce(coa, head);
  END IF;
  RETURN jsonb_build_object(
    'expense_head', head,
    'office', left(coalesce(migration_meta.mig_trim(j->>'office'), 'Main'), 200),
    'amount', migration_meta.mig_money(j->>'amount', 0::numeric),
    'currency', 'PKR',
    'voucher_number', migration_meta.mig_trim(j->>'voucher_number'),
    'detail', migration_meta.mig_trim(j->>'detail'),
    'expense_date', to_jsonb(d::date::timestamp),
    'created_by_user_id', uid,
    'created_at', to_jsonb(d));
END $$;

-- webxl_addvance_salary -> drm.loan_requests. Rules:
--   user_id userMap(user_id), else reject 'unmapped_user'
--   amount money(salary, 1); installment_amount money(instalment, amount); remaining_amount money(remaning, 0)
--   detail trim(detail) ?? 'Legacy advance' (2000)
--   fix-legacy-loan-requests.sql (applied to every untouched copy):
--     status  Complete -> Completed; Cancel -> Rejected; Pending + (manager or hod Cancel) -> Rejected;
--             Pending + hod Approved -> HODApproved; Pending + manager Approved -> ManagerApproved;
--             Pending -> Pending; anything else -> the copy's 'HODApproved'
--     created_at = updated_at = create_date::timestamp - 5h when create_date starts YYYY-MM-DD, else now
--     manager_approved_at = mng_update::timestamp when manager Approved and mng_update is a date, else NULL
--     hod_approved_at     = hod_update::timestamp when hod Approved and hod_update is a date, else NULL
--     rejection_reason    = hod Cancel -> hod_comm; manager Cancel -> mng_comm ('' -> NULL); else NULL
CREATE OR REPLACE FUNCTION migration_meta.tf_loan_request(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  uid uuid := migration_meta.mig_hr_user(j->>'user_id');
  amt numeric := migration_meta.mig_money(j->>'salary', 1::numeric);
  st text := j->>'status';
  mg text := j->>'manager';
  hd text := j->>'hod';
  ca timestamp;
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_user'); END IF;
  IF (j->>'create_date') ~ '^\d{4}-\d{2}-\d{2}' THEN
    ca := migration_meta.mig_hr_try_ts(j->>'create_date') - interval '5 hours';
  END IF;
  ca := coalesce(ca, now() AT TIME ZONE 'Europe/Berlin');
  RETURN jsonb_build_object(
    'user_id', uid,
    'amount', amt,
    'installment_amount', migration_meta.mig_money(j->>'instalment', amt),
    'remaining_amount', migration_meta.mig_money(j->>'remaning', 0::numeric),
    'detail', left(coalesce(migration_meta.mig_trim(j->>'detail'), 'Legacy advance'), 2000),
    'status', CASE
       WHEN st = 'Complete' THEN 'Completed'
       WHEN st = 'Cancel' THEN 'Rejected'
       WHEN st = 'Pending' AND (mg = 'Cancel' OR hd = 'Cancel') THEN 'Rejected'
       WHEN st = 'Pending' AND hd = 'Approved' THEN 'HODApproved'
       WHEN st = 'Pending' AND mg = 'Approved' THEN 'ManagerApproved'
       WHEN st = 'Pending' THEN 'Pending'
       ELSE 'HODApproved' END,
    'manager_approved_at', CASE WHEN mg = 'Approved' AND (j->>'mng_update') ~ '^\d{4}-\d{2}-\d{2}'
                                THEN to_jsonb(migration_meta.mig_hr_try_ts(j->>'mng_update')) END,
    'hod_approved_at', CASE WHEN hd = 'Approved' AND (j->>'hod_update') ~ '^\d{4}-\d{2}-\d{2}'
                            THEN to_jsonb(migration_meta.mig_hr_try_ts(j->>'hod_update')) END,
    'rejection_reason', CASE WHEN hd = 'Cancel' THEN NULLIF(j->>'hod_comm', '')
                             WHEN mg = 'Cancel' THEN NULLIF(j->>'mng_comm', '') END,
    'created_at', to_jsonb(ca),
    'updated_at', to_jsonb(ca));
END $$;

-- webxl_pay_loan -> drm.legacy_loan_payments. Rules:
--   user_id userMap(user_id), else reject 'unmapped_user'; legacy_loan_id trim(loan_id);
--   amount money(pay, 0); paid_at parseTs(pay_date) (timestamptz: Berlin wall clock); created_at = DB default now()
CREATE OR REPLACE FUNCTION migration_meta.tf_loan_payment(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  uid uuid := migration_meta.mig_hr_user(j->>'user_id');
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_user'); END IF;
  RETURN jsonb_build_object(
    'user_id', uid,
    'legacy_loan_id', migration_meta.mig_trim(j->>'loan_id'),
    'amount', migration_meta.mig_money(j->>'pay', 0::numeric),
    'paid_at', to_jsonb(migration_meta.mig_ts(j->>'pay_date') AT TIME ZONE 'Europe/Berlin'));
END $$;

-- webxl_penalty -> drm.penalties. Rules:
--   employee_id userMap(user_id); created_by userMap(add_by) ?? fallback user; either missing -> reject 'unmapped_user'
--   penalty_head trim(head) ?? 'General' (200); reason trim(confirm) ?? 'Legacy penalty' (500) (the old confirm
--   column holds the Pending/Confirm state); amount money(amount, 0);
--   penalty_date = date of (parseTs(date) ?? now); created_at = parseTs(date) ?? now; approval_status 'APPROVED'
CREATE OR REPLACE FUNCTION migration_meta.tf_penalty(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  emp uuid := migration_meta.mig_hr_user(j->>'user_id');
  byu uuid := coalesce(migration_meta.mig_hr_user(j->>'add_by'), migration_meta.mig_hr_fallback_user());
  d timestamp := coalesce(migration_meta.mig_ts(j->>'date'), now() AT TIME ZONE 'Europe/Berlin');
BEGIN
  IF emp IS NULL OR byu IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_user'); END IF;
  RETURN jsonb_build_object(
    'employee_id', emp,
    'penalty_head', left(coalesce(migration_meta.mig_trim(j->>'head'), 'General'), 200),
    'reason', left(coalesce(migration_meta.mig_trim(j->>'confirm'), 'Legacy penalty'), 500),
    'amount', migration_meta.mig_money(j->>'amount', 0::numeric),
    'penalty_date', to_jsonb(d::date),
    'created_by', byu,
    'approval_status', 'APPROVED',
    'created_at', to_jsonb(d));
END $$;

-- webxl_donation -> drm.donations. Rules:
--   amount money(amount, 0); <= 0 -> reject 'zero_amount'
--   company_name 'Legacy'; title '' (the script wrote 'Mr.', but all 25 migrated donations hold '' — cleared
--   afterwards outside the scripts; the old DRM has no title, so new rows match the migrated ones); person_name trim(name) ?? 'Legacy donor' (300); currency 'PKR';
--   comment trim(detail); status 'Approved'; created_at parseTs(create_at) ?? now
CREATE OR REPLACE FUNCTION migration_meta.tf_donation(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  amt numeric := migration_meta.mig_money(j->>'amount', 0::numeric);
BEGIN
  IF amt <= 0 THEN RETURN jsonb_build_object('_reject', 'zero_amount'); END IF;
  RETURN jsonb_build_object(
    'company_name', 'Legacy',
    'title', '',
    'person_name', left(coalesce(migration_meta.mig_trim(j->>'name'), 'Legacy donor'), 300),
    'amount', amt,
    'currency', 'PKR',
    'comment', migration_meta.mig_trim(j->>'detail'),
    'status', 'Approved',
    'created_at', to_jsonb(coalesce(migration_meta.mig_ts(j->>'create_at'), now() AT TIME ZONE 'Europe/Berlin')));
END $$;

-- webxl_cheque_system -> drm.cheques. Rules:
--   created_by_user_id userMap(user_id) ?? fallback user (reject 'unmapped_user' only without any user)
--   cheque_number trim(check_number) ?? legacy id (100); amount money(amount, 0); currency 'PKR';
--   company_name trim(pay_name) ?? 'Legacy' (300); cheque_date parseTs(cheque_date) ?? parseTs(create_at) ?? now;
--   created_at = updated_at = now (the original used now())
--   copy: status from cheque_status (clear -> Cleared, bounce -> Bounced, cancel -> Cancelled, else Pending),
--         bank_name trim(cheque_type) ?? 'Unknown' (200), notes trim(comments), cheque_type NULL
--   fix-legacy-cheque-status-type.sql, for copies still Pending: status 'used' -> Cleared else Pending;
--         cheque_type = trim(cheque_type); bank_name 'Askari Bank' (it held the old type); notes = trim(comments)
CREATE OR REPLACE FUNCTION migration_meta.tf_cheque(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  uid uuid := coalesce(migration_meta.mig_hr_user(j->>'user_id'), migration_meta.mig_hr_fallback_user());
  ct text := migration_meta.mig_trim(j->>'cheque_type');
  bank text := left(coalesce(ct, 'Unknown'), 200);
  s text := lower(coalesce(migration_meta.mig_trim(j->>'cheque_status'), 'Pending'));
  st text := CASE WHEN s LIKE '%clear%' THEN 'Cleared' WHEN s LIKE '%bounce%' THEN 'Bounced'
                  WHEN s LIKE '%cancel%' THEN 'Cancelled' ELSE 'Pending' END;
  notes text := migration_meta.mig_trim(j->>'comments');
  ctype text;
  ts timestamp := now() AT TIME ZONE 'Europe/Berlin';
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_user'); END IF;
  IF st = 'Pending' THEN
    st := CASE WHEN lower(btrim(j->>'cheque_status')) = 'used' THEN 'Cleared' ELSE 'Pending' END;
    ctype := NULLIF(btrim(j->>'cheque_type'), '');
    bank := CASE WHEN bank = coalesce(NULLIF(btrim(j->>'cheque_type'), ''), bank) THEN 'Askari Bank' ELSE bank END;
    notes := coalesce(NULLIF(btrim(notes), ''), NULLIF(btrim(j->>'comments'), ''));
  END IF;
  RETURN jsonb_build_object(
    'cheque_number', left(coalesce(migration_meta.mig_trim(j->>'check_number'), coalesce(j->>'id', j->>'_legacy_pk')), 100),
    'bank_name', bank,
    'amount', migration_meta.mig_money(j->>'amount', 0::numeric),
    'currency', 'PKR',
    'company_name', left(coalesce(migration_meta.mig_trim(j->>'pay_name'), 'Legacy'), 300),
    'cheque_date', to_jsonb(coalesce(migration_meta.mig_ts(j->>'cheque_date'), migration_meta.mig_ts(j->>'create_at'), ts)),
    'status', st,
    'notes', notes,
    'cheque_type', ctype,
    'created_by_user_id', uid,
    'created_at', to_jsonb(ts),
    'updated_at', to_jsonb(ts));
END $$;

COMMIT;
