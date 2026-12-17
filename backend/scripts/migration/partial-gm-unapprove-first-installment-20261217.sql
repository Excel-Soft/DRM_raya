-- 2026-12-17: undo the "approve partial GM on first installment" backfill.
-- Rule (user): Accounts approves a Partial / Loan GM only after ALL installments are received;
-- only the Listing Page / Minisite invoices (project) start on the first installment.
-- The 5 GMs auto-approved this morning go back to "pending Account Manager" (HOD approved).
-- Their auto invoices (only pkM.H 197516 is New) stay. Backup: drm.gm_unapprove_backup_20261217.
-- Rollback: partial-gm-unapprove-first-installment-20261217.rollback.sql
BEGIN;
SET LOCAL statement_timeout = '15s';
CREATE TABLE drm.gm_unapprove_backup_20261217 AS
SELECT id, drm_id, status, accountant_status, account_manager_status, approval_status, final_status,
       account_manager_approved_at, account_manager_approved_by, account_manager_comment, updated_at
  FROM drm.gm_entries
 WHERE account_manager_comment = 'Auto-approved: first installment received (partial GM)';
UPDATE drm.gm_entries g
   SET accountant_status = NULL, account_manager_status = 'pending', approval_status = 'pending_managers',
       final_status = NULL, account_manager_approved_at = NULL, account_manager_approved_by = NULL,
       account_manager_comment = NULL, updated_at = now()
  FROM drm.gm_unapprove_backup_20261217 b
 WHERE g.id = b.id;
SELECT drm_id, status, account_manager_status, approval_status FROM drm.gm_entries
 WHERE id IN (SELECT id FROM drm.gm_unapprove_backup_20261217);
COMMIT;
