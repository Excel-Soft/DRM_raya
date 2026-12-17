-- Rollback for quotations-mark-legacy-converted-20261217.sql: put the previous values back
-- (only where the value is still the one the backfill wrote), then drop the backup table.
BEGIN;
SET LOCAL statement_timeout = '60s';
UPDATE drm.quotations q
   SET converted_invoice_id = b.prev_converted_invoice_id,
       converted_at = b.prev_converted_at
  FROM drm.quotation_legacy_convert_backfill_20261217 b
 WHERE b.quotation_id = q.id AND q.converted_invoice_id = b.invoice_id;
DROP TABLE drm.quotation_legacy_convert_backfill_20261217;
COMMIT;
