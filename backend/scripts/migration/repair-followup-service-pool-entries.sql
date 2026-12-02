-- Sales follow-ups (since 2026-11-27) created drm.service_pool_entries rows
-- (service_code/subservice_code set, no service person, no source metadata), and
-- syncServicePool() then flipped those customers to pool_type 'Service' — new leads
-- vanished from the sales Private pool. The code path is removed; this repairs data:
--   * backs up and removes those follow-up-created entries
--   * moves their customers back to 'Private' unless they have a real service-pool
--     record (legacy_servicepool or another active entry)
-- Backups: migration_meta.followup_spe_backup_20261130 / followup_spe_customers_backup_20261130
-- Rollback: repair-followup-service-pool-entries.rollback.sql
BEGIN;

CREATE TABLE migration_meta.followup_spe_backup_20261130 AS
SELECT spe.* FROM drm.service_pool_entries spe
 WHERE spe.service_code IS NOT NULL
   AND spe.service_person_id IS NULL
   AND (spe.metadata IS NULL OR spe.metadata->>'source' IS NULL);

CREATE TABLE migration_meta.followup_spe_customers_backup_20261130 AS
SELECT c.id, c.pool_type, c.owner_user_id, c.updated_at
  FROM drm.customers c
 WHERE c.id IN (SELECT customer_id FROM migration_meta.followup_spe_backup_20261130);

DELETE FROM drm.service_pool_entries
 WHERE id IN (SELECT id FROM migration_meta.followup_spe_backup_20261130);

UPDATE drm.customers c
   SET pool_type = 'Private', updated_at = now()
 WHERE c.id IN (SELECT id FROM migration_meta.followup_spe_customers_backup_20261130)
   AND c.pool_type = 'Service'
   AND NOT EXISTS (SELECT 1 FROM drm.legacy_servicepool ls WHERE ls.customer_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM drm.service_pool_entries spe WHERE spe.customer_id = c.id AND spe.status = 'active');

COMMIT;
