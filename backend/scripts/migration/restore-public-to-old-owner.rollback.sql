-- Undo restore-public-to-old-owner: put restored customers back to Public / no owner
-- (only rows still holding the owner the restore gave them). Run in batches if needed.
SET statement_timeout = '120s';
SET lock_timeout = '5s';
UPDATE drm.customers c
   SET pool_type = r.old_pool_type, owner_user_id = r.old_owner_user_id, updated_at = now()
  FROM migration_meta.public_restore_20261130 r
 WHERE c.id = r.id AND r.restored
   AND c.pool_type = 'Private' AND c.owner_user_id = r.new_owner_user_id;
