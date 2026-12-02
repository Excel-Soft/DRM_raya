# Incremental old-DRM import (Admin → Old Data Import)

Old DRM keeps running after the 2026-11-04 snapshot that was archived into
`legacy_archive.*`. This merges a newer old-DRM MySQL dump into the archive without
duplicating anything.

## Flow

1. Admin uploads the `.sql` dump on **DRM Setting → Old Data Import** (`/admin/legacy-import`).
   It is sent in 8 MB chunks and stored in `backend/private/legacy-imports/<run-id>.sql`
   (not under `backend/uploads`, which is public).
2. **Check** runs automatically: `import_old_dump.py --mode check` parses the dump with
   `parsers/mysql_insert_parser.py`, cleans values exactly like `run-archive-import.mjs`,
   `\copy`s each table into a temp table and compares by old primary key
   (`_source_table`, `_legacy_pk`):
   - **new** – pk not in the archive → will be inserted
   - **changed** – same pk, some value differs → will be updated
   - **same** – identical → skipped
   - **duplicate in file** – pk twice in the dump → skipped, reported
   - **only in archive** – in the archive but not in the dump → counted, never deleted
   Nothing is written. The report (per table, with the columns that changed) is stored in
   `migration_meta.import_runs.report`.
3. Admin reviews the report and clicks **Import** (`--mode apply`). Each table is one
   transaction: changed rows are copied to `migration_meta.import_row_history` (full old
   row as JSON) and updated; new rows are inserted and logged. Every touched row gets
   `_mig_batch_id = <run id>`.
4. **Rollback** (`--mode rollback`, latest applied import only) restores every updated row
   from the history and deletes the rows that import inserted.

Only one job runs at a time; a job whose process died is marked failed on the next list call.

## What it updates

1. **legacy_archive** (all old tables) — screens that read old data straight from the archive
   (AB Report, Dollar System, BV / VAS / Balance reports, PMS pending/running, …) show it at once.
2. **drm.* copies** (`sync_modern.py`, after the archive step of an Import):
   - `webxl_company` → `drm.customers`: new companies inserted with the first migration's rules
     (`migration_meta.tf_company`); Private pool + owner when the old assignee is an active user,
     otherwise Public. A com_id that already exists is rejected; a company whose name + phone
     match a customer created in the new app is linked to it (no duplicate); a name-only match
     is inserted and listed as a possible duplicate.
   - `webxl_last_followup` → `customers.last_followup_date` / `comment` (wave5 rule).
   - `webxl_followup` → `drm.follow_ups` (`migration_meta.tf_followup`).
   - `webxl_follow_up_services` → `drm.follow_up_service_lines` (`tf_follow_up_service_line`,
     create-sync-tf-followup-services.sql; runs after follow-ups). Validated against all 248,978 migrated
     lines: 0 differences except `attribute_id` on 88 of the first lines (pk 2–94), which the first
     migration left empty because the attribute mappings were created later. Feeds the Public Pool
     (Follow up) 60-day per-service rule.
   - `webxl_verify_gm` → `drm.gm_entries` (`tf_gm_entry`, create-sync-tf-gm.sql = run-gm-transform.mjs plus
     every later legacy-GM fix: names / Alibaba status, PKR / screenshot / package price, loan / partial flags,
     approvals, expiry date, customer_id). Validated against all 4,797 migrated GMs: 0 differences (except a
     `0000-00-00` create date, which is "now" by design). A GM the new app already has for the same customer and
     a real order id is skipped (no duplicate GM). Then `gm_installments_sql()` (= migrate-legacy-gm-installments.sql)
     for the touched GMs: the schedule is rebuilt only while it is still purely old-DRM built (an app-edited
     schedule is kept and reported as a conflict), and every old installment now Paid / Recoverd gets one receipt.
     `mig_gm_schedule()` reproduces all 874 migrated schedules exactly.
   - `webxl_user` (+ `webxl_login`) → `drm.users` (`tf_user`, create-sync-tf-users.sql = run-users-transform.mjs
     + full_name = name, posting-executive role consolidation and the profile / salary backfill). Runs FIRST
     (every other module maps people through it). A new old user whose e-mail already belongs to a user made in
     the new app is linked to that account (mapping only; history modern_table `user_links`). email / username /
     password_hash (bcrypt of the old login via pgcrypto; no login -> unusable random hash, admin resets) /
     is_active are insert-only; names, roles, branch, phone, profile and salary fields are 3-way updated.
     Validated against all 739 migrated users: 0 differences in name, branch, phone, profile, salary,
     under_works, dates; the few role / full_name / salary-distribution differences are edits made in the new app.
     A pgcrypto hash passes the app's bcrypt.compare. Limitation: a new user whose manager (underWork) is also
     new in the same dump gets under_works empty until edited.
   - `webxl_create_project` → `drm.projects` (`tf_project`, create-sync-tf-projects.sql = run-wave7-batch-transform.mjs
     create_project + backfill-project-department-from-legacy.sql). Validated against all 12,483 migrated projects:
     0 differences in customer, name, description, owner, type, status and dates; department differs on 7 rows set
     later by hand. `service_type` is always the service name on new rows (on migrated rows the backfill only filled
     it where the department changed, so 7,778 are empty; every non-empty one matches). Status and dates are
     insert-only (the app drives project status); task assignments / project status stay in the archive.
   - Changed old rows: **3-way** — a field is updated only if its new-app value still equals the
     old-DRM value before the change; otherwise it is kept and reported as a conflict.
     Owner/pool follow an old reassignment unless the customer is in the Service/GMBV pool or was
     reassigned in the new app.
   - Every change is in `migration_meta.import_modern_history`; rollback restores a field only
     while it still holds the imported value (later new-app edits are kept).
   - Generic modules (`GENERIC_MODULES` in sync_modern.py, transforms in
     create-sync-tf-attendance.sql / -tasks.sql / -invoices.sql, all validated against every
     migrated row): attendance, attendance_month(+history), raw punches, task log history,
     task links (link_reports), invoices, payments (ledger_entries), invoice item payments,
     quotations. Same rules: insert new, 3-way update, insert-only columns (created_at,
     invoice_number, legacy_uid, …), and an `exists` guard that skips a record the new app already
     has (attendance of that user/day, month rows by user/month/year).
   - invoices.items is rebuilt when webxl_invoice_item rows change; drm.quotation_items is
     replaced as a set when it still equals the set before the import (create-sync-items-functions.sql).

   - Extra module groups (`modules_hr.py`, `modules_sales.py`, `modules_gm.py`, `modules_misc.py`, wired by
     `_extra_plan()` in sync_modern.py; transforms in create-sync-tf-hr / -sales / -gmextra / -misc.sql). They run
     after GENERIC_MODULES in that order; a CUSTOM_STEPS entry runs right after the module named in `after`;
     rollback is the reverse. Every transform was validated against every migrated row (0 rejects; only
     explained differences such as dates the first migration set to "now") and each module passed a rolled-back
     insert / update / conflict / exists-guard / rollback test:
       hr:    leave, overtime, office expenses (+ expense_ledger step), cheques, penalties, loan requests
              (advance salary), loan payments, donations
       sales: customer contacts, communication logs, leads (opportunities), diagnose follow-ups, visit meetings,
              complaints (+ complaint_messages step), service pool (feeds syncServicePool), notice board
       gm:    temp GM, refund GM, GM accounts + history, dollar pay, verify GM cash, verify GM delay rows,
              VAS commission (+ vas_comm_final_seq step)
       misc:  target definitions, user targets, day targets, KWA records + history, posting data / keywords /
              main images, events (+ speakers, menu, duties, attendees), task assignments, IT domains (step)
     Whole-pipeline check: all 125 generated sync + rollback SQL files run cleanly in one rolled-back transaction.

The transforms were checked against the first migration: `tf_company` reproduces all
231,920 migrated customers (23 fields, 0 differences except `comment`, which the wave5
last-follow-up step overwrote) and `tf_followup` all 987,851 follow-ups (11 fields, 0 differences).

## Tests done (2026-11-23)

- Full original dump (901 MB, 159 tables, 5,507,713 rows) re-checked against the archive:
  0 new, 0 changed — 8 min 50 s, 26 MB RAM.
- Customer/follow-up sync end to end inside one rolled-back transaction: new company (→ Private
  pool of its active assignee) + its new follow-up, changed company (city, grade, assignee →
  owner/pool), new last follow-up, changed follow-up note, and a conflict (field also edited in
  the new app → kept, reported). Modern rollback restored every row exactly (all fields equal
  except updated_at) and removed the inserted rows and their legacy-id mappings.

- Re-importing the original tables (`webxl_kwa`, `webxl_vas_comm_final`) → 0 new, 0 changed, 2,178 same.
- Modified dump in a scratch schema → 1 new, 1 changed (`account_pay_status`, `account_pay_date`),
  2 duplicate rows skipped; apply → re-check shows 0 new / 0 changed; rollback → tables identical
  to the archive (`EXCEPT` = 0 rows).

## Manual run

```bash
cd /var/www/DRM_raya/backend
export $(grep -E '^DATABASE_URL=' .env | xargs)
python3 scripts/migration/incremental/import_old_dump.py --run-id <import_runs.id> --mode check --file dump.sql
# --schema <name> runs against a copy of the archive tables (testing)
```

Schema: `scripts/migration/create-legacy-import-runs.sql` (rollback: `.rollback.sql`).
