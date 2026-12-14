-- User request (2026-12-14): remove the AI-department test payment for "New Lead104" from Account.
-- Ledger credit dad9f8f8 (8,400 PKR) deleted, invoice INV-00019 set to Cancelled.
-- Backups: migration_meta.ledger_entries_bak_newlead104_20261214, migration_meta.invoices_bak_newlead104_20261214.
SET statement_timeout = '15s';
SET lock_timeout = '5s';
BEGIN;
CREATE TABLE migration_meta.ledger_entries_bak_newlead104_20261214 AS
  SELECT * FROM drm.ledger_entries WHERE id = 'dad9f8f8-b682-406a-9212-ea00fabd92b3';
CREATE TABLE migration_meta.invoices_bak_newlead104_20261214 AS
  SELECT * FROM drm.invoices WHERE id = 'a03a60f4-1156-498d-9a6f-f44a6c4343e9';
DELETE FROM drm.ledger_entries
 WHERE id = 'dad9f8f8-b682-406a-9212-ea00fabd92b3'
   AND reference_id = 'a03a60f4-1156-498d-9a6f-f44a6c4343e9' AND amount = 8400;
UPDATE drm.invoices SET status = 'Cancelled', updated_at = now()
 WHERE id = 'a03a60f4-1156-498d-9a6f-f44a6c4343e9' AND invoice_number = 'INV-00019' AND status = 'Paid';
SELECT (SELECT count(*) FROM migration_meta.ledger_entries_bak_newlead104_20261214) AS ledger_backed_up,
       (SELECT count(*) FROM migration_meta.invoices_bak_newlead104_20261214) AS invoice_backed_up,
       (SELECT count(*) FROM drm.ledger_entries WHERE reference_id = 'a03a60f4-1156-498d-9a6f-f44a6c4343e9') AS ledger_left,
       (SELECT status FROM drm.invoices WHERE id = 'a03a60f4-1156-498d-9a6f-f44a6c4343e9') AS invoice_status;
COMMIT;
