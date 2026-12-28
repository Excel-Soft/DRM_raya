-- 2026-12-22: a company rename (drm.customers.company_name) must reach every copy of the name.
-- gm_entries, ab_payments, refund_gm_entries, product_posting_invoices, bv_reports,
-- diagnosis_reports, portfolio_reservations and link_reports keep their own company_name,
-- so a rename left old names on GMs (e.g. pkAthz234343 Athzonic -> Maxpix Industries).
-- A trigger copies the new name on every rename, whatever screen made it, and existing
-- stale copies are back-filled. Legacy (webxl_*) tables are not touched.
-- Backup of back-filled rows: company_name_backfill_backup_2026-12-22.csv
-- Rollback: propagate-company-name-20261222.rollback.sql
BEGIN;
SET LOCAL statement_timeout = '60s';

CREATE OR REPLACE FUNCTION drm.propagate_customer_company_name() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  nm text := NEW.company_name;
BEGIN
  IF nm IS NULL OR btrim(nm) = '' THEN
    RETURN NEW;
  END IF;
  UPDATE drm.gm_entries SET company_name = nm
   WHERE (customer_id = NEW.id OR (NEW.drm_id IS NOT NULL AND drm_id = NEW.drm_id))
     AND company_name IS DISTINCT FROM nm;
  UPDATE drm.ab_payments SET company_name = nm
   WHERE (gm_entry_id IN (SELECT id FROM drm.gm_entries WHERE customer_id = NEW.id)
          OR (NEW.drm_id IS NOT NULL AND gm_drm_id = NEW.drm_id))
     AND company_name IS DISTINCT FROM nm;
  UPDATE drm.refund_gm_entries SET company_name = nm
   WHERE gm_entry_id IN (SELECT id FROM drm.gm_entries WHERE customer_id = NEW.id)
     AND company_name IS DISTINCT FROM nm;
  UPDATE drm.product_posting_invoices SET company_name = nm
   WHERE customer_id = NEW.id AND company_name IS DISTINCT FROM nm;
  UPDATE drm.bv_reports SET company_name = nm
   WHERE customer_id = NEW.id AND company_name IS DISTINCT FROM nm;
  UPDATE drm.diagnosis_reports SET company_name = nm
   WHERE customer_id = NEW.id AND company_name IS DISTINCT FROM nm;
  UPDATE drm.portfolio_reservations SET company_name = nm
   WHERE customer_id = NEW.id AND company_name IS DISTINCT FROM nm;
  UPDATE drm.link_reports SET company_name = nm
   WHERE company_id = NEW.id AND company_name IS DISTINCT FROM nm;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_propagate_customer_company_name ON drm.customers;
CREATE TRIGGER trg_propagate_customer_company_name
  AFTER UPDATE OF company_name ON drm.customers
  FOR EACH ROW
  WHEN (OLD.company_name IS DISTINCT FROM NEW.company_name)
  EXECUTE FUNCTION drm.propagate_customer_company_name();

-- Back-fill copies that are already stale.
UPDATE drm.gm_entries g SET company_name = c.company_name FROM drm.customers c
 WHERE c.id = g.customer_id AND nullif(btrim(c.company_name), '') IS NOT NULL
   AND g.company_name IS DISTINCT FROM c.company_name;
UPDATE drm.product_posting_invoices x SET company_name = c.company_name FROM drm.customers c
 WHERE c.id = x.customer_id AND nullif(btrim(c.company_name), '') IS NOT NULL
   AND x.company_name IS DISTINCT FROM c.company_name;
UPDATE drm.ab_payments x SET company_name = c.company_name FROM drm.gm_entries g, drm.customers c
 WHERE g.id = x.gm_entry_id AND c.id = g.customer_id AND nullif(btrim(c.company_name), '') IS NOT NULL
   AND x.company_name IS DISTINCT FROM c.company_name;
COMMIT;
