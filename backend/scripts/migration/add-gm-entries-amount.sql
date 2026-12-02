-- drm.gm_entries had no "amount" column in this database, but the Add GM insert
-- (gm-pool-routes.ts) and the account GM insert (account-routes.ts) both write it
-- (same value as amount_usd), so creating a GM failed with
-- 'column "amount" of relation "gm_entries" does not exist'. Additive only.
ALTER TABLE drm.gm_entries ADD COLUMN IF NOT EXISTS amount numeric;
