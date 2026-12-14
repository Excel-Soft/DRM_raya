SET search_path=drm,public;
SET statement_timeout='60s';
BEGIN;
UPDATE drm.customers c SET is_deleted = b.old_is_deleted, updated_at = now()
  FROM migration_meta.undelete_service_customers_20261212 b WHERE c.id = b.id;
COMMIT;
