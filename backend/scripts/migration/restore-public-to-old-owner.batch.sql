-- One batch of the Public -> old owner Private restore (see restore-public-to-old-owner.sql).
SET statement_timeout = '30s';
SET lock_timeout = '3s';
WITH batch AS (
  SELECT r.id, r.new_owner_user_id
    FROM migration_meta.public_restore_20261130 r
   WHERE NOT r.restored
   LIMIT 5000
), upd AS (
  UPDATE drm.customers c
     SET pool_type = 'Private', owner_user_id = b.new_owner_user_id, updated_at = now()
    FROM batch b
   WHERE c.id = b.id AND c.pool_type = 'Public' AND c.owner_user_id IS NULL
  RETURNING c.id
)
UPDATE migration_meta.public_restore_20261130 r
   SET restored = true
  FROM batch b
 WHERE r.id = b.id;
