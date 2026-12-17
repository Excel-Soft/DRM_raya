-- Rollback: restore the 5 GMs to their auto-approved state from the backup table.
BEGIN;
SET LOCAL statement_timeout = '15s';
UPDATE drm.gm_entries g
   SET status = b.status, accountant_status = b.accountant_status, account_manager_status = b.account_manager_status,
       approval_status = b.approval_status, final_status = b.final_status,
       account_manager_approved_at = b.account_manager_approved_at, account_manager_approved_by = b.account_manager_approved_by,
       account_manager_comment = b.account_manager_comment, updated_at = now()
  FROM drm.gm_unapprove_backup_20261217 b
 WHERE g.id = b.id;
DROP TABLE drm.gm_unapprove_backup_20261217;
COMMIT;
