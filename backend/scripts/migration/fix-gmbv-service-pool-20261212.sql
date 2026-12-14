-- 2026-12-12: syncGmBvPool/syncServicePool race moved 2,628 Service-pool customers
-- (GM + active service_pool_entries) to GMBV at 09:10:38. Restore to Service and give
-- ownerless ones their old-DRM active assignee. Backup: migration_meta.gmbv_service_fix_20261212
-- (created beforehand: id, old_pool_type, old_owner_user_id, old_updated_at, new_owner_user_id, applied).
SET search_path=drm,public;
SET statement_timeout='60s';
BEGIN;
UPDATE migration_meta.gmbv_service_fix_20261212 b SET new_owner_user_id = NULL
  FROM drm.users u WHERE u.id = b.new_owner_user_id
   AND u.role NOT IN ('sales_manager','sales_executive','service_manager','lead_manager');
UPDATE drm.customers c SET pool_type='Service', updated_at=now()
  FROM migration_meta.gmbv_service_fix_20261212 b
 WHERE c.id=b.id AND c.pool_type='GMBV';
UPDATE migration_meta.gmbv_service_fix_20261212 SET applied=true;
COMMIT;
-- owner assignment, batched
DO $$
DECLARE n int;
BEGIN
  LOOP
    UPDATE drm.customers c SET owner_user_id=b.new_owner_user_id, updated_at=now()
      FROM (SELECT b.id, b.new_owner_user_id FROM migration_meta.gmbv_service_fix_20261212 b
              JOIN drm.customers c2 ON c2.id=b.id
             WHERE b.new_owner_user_id IS NOT NULL AND c2.owner_user_id IS NULL LIMIT 500) b
     WHERE c.id=b.id AND c.owner_user_id IS NULL;
    GET DIAGNOSTICS n = ROW_COUNT;
    EXIT WHEN n = 0;
  END LOOP;
END $$;
