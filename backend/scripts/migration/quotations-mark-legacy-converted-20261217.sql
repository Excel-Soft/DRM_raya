-- Migrated old-DRM quotations that old DRM had already turned into an invoice
-- (legacy_archive.webxl_invoice.qou_id) were copied without converted_invoice_id, so the new app
-- still offered "Convert to Invoice" on them. Fill converted_invoice_id (the migrated invoice) and
-- converted_at (old invoice date) on exactly those quotations. Only NULL fields are filled;
-- legacy_archive is only read. Previous values are kept in a backup table for the rollback.
BEGIN;
SET LOCAL statement_timeout = '60s';
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS drm.quotation_legacy_convert_backfill_20261217 (
  quotation_id uuid PRIMARY KEY,
  legacy_quotation_id text,
  legacy_invoice_id text,
  invoice_id text,
  converted_at timestamptz,
  prev_converted_invoice_id text,
  prev_converted_at timestamptz,
  done_at timestamptz DEFAULT now()
);

WITH mq AS (
  SELECT m.legacy_id, m.modern_id::uuid AS id
    FROM migration_meta.migration_legacy_ids m
   WHERE m.modern_table = 'quotations' AND m.legacy_table = 'webxl_quotations'
),
li AS (
  SELECT DISTINCT ON (btrim(i.qou_id)) btrim(i.qou_id) AS q, btrim(i.invoice_id) AS inv,
         migration_meta.mig_ts(i.create_date) AS at
    FROM legacy_archive.webxl_invoice i
   WHERE i._source_table = 'webxl_invoice' AND btrim(coalesce(i.qou_id, '')) NOT IN ('', '0')
   ORDER BY btrim(i.qou_id), i._legacy_pk::int
),
mi AS (
  SELECT m.legacy_id, m.modern_id FROM migration_meta.migration_legacy_ids m WHERE m.modern_table = 'invoices'
)
INSERT INTO drm.quotation_legacy_convert_backfill_20261217
       (quotation_id, legacy_quotation_id, legacy_invoice_id, invoice_id, converted_at,
        prev_converted_invoice_id, prev_converted_at)
SELECT q.id, mq.legacy_id, li.inv, mi.modern_id, li.at, q.converted_invoice_id, q.converted_at
  FROM mq
  JOIN drm.quotations q ON q.id = mq.id
  JOIN li ON li.q = mq.legacy_id
  JOIN mi ON mi.legacy_id = li.inv
 WHERE q.converted_invoice_id IS NULL AND q.converted_gm_id IS NULL
ON CONFLICT (quotation_id) DO NOTHING;

UPDATE drm.quotations q
   SET converted_invoice_id = b.invoice_id,
       converted_at = coalesce(q.converted_at, b.converted_at)
  FROM drm.quotation_legacy_convert_backfill_20261217 b
 WHERE b.quotation_id = q.id AND q.converted_invoice_id IS NULL AND q.converted_gm_id IS NULL;

SELECT count(*) AS backfilled FROM drm.quotation_legacy_convert_backfill_20261217;
COMMIT;
