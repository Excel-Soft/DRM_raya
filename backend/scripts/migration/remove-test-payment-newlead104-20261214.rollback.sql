-- Rollback: restore the New Lead104 test payment and the invoice's previous status from backups.
SET statement_timeout = '15s';
SET lock_timeout = '5s';
BEGIN;
INSERT INTO drm.ledger_entries
  SELECT * FROM migration_meta.ledger_entries_bak_newlead104_20261214
  ON CONFLICT (id) DO NOTHING;
UPDATE drm.invoices i SET status = b.status, updated_at = b.updated_at
  FROM migration_meta.invoices_bak_newlead104_20261214 b
 WHERE i.id = b.id;
COMMIT;
