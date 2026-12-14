-- Three buys (SYED HURR ABBAS $1000 / $525.32 / $445, 2026-12-11) were moved Martini -> Balance by the
-- startup backfill in account-routes.ts (removed), not by an account manager. Put them back in Martini.
-- Rollback: unconfirm-auto-confirmed-buys-20261214.rollback.sql
SET statement_timeout = '15s';
BEGIN;
CREATE TABLE IF NOT EXISTS migration_meta.unconfirm_buys_20261214 AS
SELECT id, is_confirmed, confirmed_at, updated_at, now() AS changed_at
  FROM drm.dollar_buying
 WHERE id IN ('5b685b5e-3247-4d25-9476-62e0dd228b92','ef612d13-8617-4a1c-a322-cfa989440e5a','78e8cfad-0c1a-479f-9053-70d8d4f1fa7b')
   AND is_confirmed AND confirmed_by_user_id IS NULL
   AND NOT EXISTS (SELECT 1 FROM drm.dollar_allocations a WHERE a.dollar_buying_id = dollar_buying.id);
UPDATE drm.dollar_buying b SET is_confirmed = false, confirmed_at = NULL, updated_at = now()
  FROM migration_meta.unconfirm_buys_20261214 x WHERE x.id = b.id;
COMMIT;
