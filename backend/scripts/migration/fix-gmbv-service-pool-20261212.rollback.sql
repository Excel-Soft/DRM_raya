SET search_path=drm,public;
SET statement_timeout='60s';
BEGIN;
UPDATE drm.customers c SET pool_type=b.old_pool_type::drm.pool_type, owner_user_id=b.old_owner_user_id, updated_at=now()
  FROM migration_meta.gmbv_service_fix_20261212 b WHERE c.id=b.id AND b.applied;
UPDATE migration_meta.gmbv_service_fix_20261212 SET applied=false;
COMMIT;
