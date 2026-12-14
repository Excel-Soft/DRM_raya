SET statement_timeout = '15s';
BEGIN;
UPDATE drm.dollar_buying b SET is_confirmed = x.is_confirmed, confirmed_at = x.confirmed_at, updated_at = x.updated_at
  FROM migration_meta.unconfirm_buys_20261214 x WHERE x.id = b.id;
COMMIT;
