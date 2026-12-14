-- 2026-12-12 (user-approved): old DRM "disable = Yes" companies were imported as is_deleted = true,
-- but the old DRM service pool still lists them and service staff keep working them (e.g.
-- PKAPTO23390 / Mehreena Moeed). Re-activate only the deleted customers that have an ACTIVE
-- service pool entry. Backup: migration_meta.undelete_service_customers_20261212.
SET search_path=drm,public;
SET statement_timeout='60s';
BEGIN;
CREATE TABLE migration_meta.undelete_service_customers_20261212 AS
  SELECT c.id, c.is_deleted AS old_is_deleted, c.updated_at AS old_updated_at, now() AS changed_at
    FROM drm.customers c
   WHERE c.is_deleted
     AND EXISTS (SELECT 1 FROM drm.service_pool_entries s WHERE s.customer_id = c.id AND s.status = 'active');
ALTER TABLE migration_meta.undelete_service_customers_20261212 ADD PRIMARY KEY (id);
UPDATE drm.customers c SET is_deleted = false, updated_at = now()
  FROM migration_meta.undelete_service_customers_20261212 b WHERE c.id = b.id AND c.is_deleted;
SELECT count(*) AS undeleted FROM migration_meta.undelete_service_customers_20261212;
COMMIT;
