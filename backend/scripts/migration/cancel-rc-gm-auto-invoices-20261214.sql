-- Auto Minisite / Listing Page invoices (and their projects) were generated for non-New
-- (Renewal / RC / Rc-Up) GMs; only New GMs should get them. Cancel + soft-delete them.
-- None of the projects had tasks or documents. Backup: migration_meta.cancel_rc_gm_auto_20261214.
SET lock_timeout = '5s';
SET statement_timeout = '15s';
BEGIN;
CREATE TABLE IF NOT EXISTS migration_meta.cancel_rc_gm_auto_20261214 AS
SELECT 'invoice'::text AS kind, pp.id::text AS id, pp.status::text AS old_status, pp.is_deleted AS old_is_deleted,
       pp.deleted_at::timestamp AS old_deleted_at, now() AS backed_up_at
  FROM drm.product_posting_invoices pp
  JOIN drm.gm_entries gm ON gm.id::text = pp.gm_id::text
 WHERE coalesce(pp.auto_generated, false)
   AND NOT coalesce(gm.renwal::text = '1' OR gm.entry_type = '1' OR gm.entry_type ILIKE 'New%'
                    OR gm.gm_type::text = '1' OR gm.gm_type::text ILIKE 'New%', false);
INSERT INTO migration_meta.cancel_rc_gm_auto_20261214
SELECT 'project', p.id::text, p.status, p.is_deleted, NULL::timestamp, now()
  FROM drm.projects p
  JOIN migration_meta.cancel_rc_gm_auto_20261214 b ON b.kind = 'invoice' AND b.id = p.invoice_id::text
 WHERE coalesce(p.is_deleted, false) = false;
UPDATE drm.product_posting_invoices pp SET status = 'CANCELLED', is_deleted = true, deleted_at = now(), updated_at = now()
  FROM migration_meta.cancel_rc_gm_auto_20261214 b WHERE b.kind = 'invoice' AND b.id = pp.id::text;
UPDATE drm.projects p SET status = 'Cancelled', is_deleted = true, updated_at = now()
  FROM migration_meta.cancel_rc_gm_auto_20261214 b WHERE b.kind = 'project' AND b.id = p.id::text;
SELECT kind, count(*) FROM migration_meta.cancel_rc_gm_auto_20261214 GROUP BY 1;
COMMIT;
