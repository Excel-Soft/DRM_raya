-- Restore drm.service_subservices exactly as before backfill-service-prices-from-webxl.sql.
BEGIN;
UPDATE drm.service_subservices s SET
  price = b.price, discount = b.discount, min_day = b.min_day, max_day = b.max_day, description = b.description
  FROM migration_meta.service_subservices_price_backfill_20261130 b
 WHERE s.id = b.id;
DROP TABLE migration_meta.service_subservices_price_backfill_20261130;
COMMIT;
