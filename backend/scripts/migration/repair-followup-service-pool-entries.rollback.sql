-- Undo repair-followup-service-pool-entries.sql exactly.
BEGIN;
INSERT INTO drm.service_pool_entries
SELECT * FROM migration_meta.followup_spe_backup_20261130
ON CONFLICT DO NOTHING;
UPDATE drm.customers c
   SET pool_type = b.pool_type, owner_user_id = b.owner_user_id, updated_at = now()
  FROM migration_meta.followup_spe_customers_backup_20261130 b
 WHERE c.id = b.id;
DROP TABLE migration_meta.followup_spe_backup_20261130;
DROP TABLE migration_meta.followup_spe_customers_backup_20261130;
COMMIT;
