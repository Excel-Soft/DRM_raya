-- 2026-11-30 rule change: leads never leave the sales person's Private pool.
-- Step 1 (this file): record every customer the old 90-day sweep moved to Public
-- (pool_type='Public', no owner) whose old DRM company (webxl_company.assignId)
-- belonged to a user, with its current state, so the restore can be undone.
-- Step 2: restore-public-to-old-owner.batch.sql is run repeatedly (5000 rows per
-- run, short transactions) until it updates 0 rows.
-- Rollback: restore-public-to-old-owner.rollback.sql
SET statement_timeout = '120s';
SET lock_timeout = '5s';

CREATE TABLE migration_meta.public_restore_20261130 AS
SELECT c.id, c.pool_type AS old_pool_type, c.owner_user_id AS old_owner_user_id,
       ou.id AS new_owner_user_id, false AS restored
  FROM drm.customers c
  JOIN migration_meta.migration_legacy_ids x
    ON x.entity_type = 'customer' AND x.legacy_table = 'webxl_company' AND x.modern_id = c.id::text
  JOIN legacy_archive.webxl_company lc ON lc.id::text = x.legacy_id
  JOIN migration_meta.migration_legacy_ids lu
    ON lu.entity_type = 'user' AND lu.legacy_table = 'webxl_user' AND lu.legacy_id = lc."assignId"
  JOIN drm.users ou ON ou.id::text = lu.modern_id
 WHERE c.pool_type = 'Public' AND c.owner_user_id IS NULL;

CREATE INDEX ON migration_meta.public_restore_20261130 (id) WHERE NOT restored;
