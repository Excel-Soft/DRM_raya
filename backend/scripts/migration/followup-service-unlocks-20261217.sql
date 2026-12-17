-- Super HOD / Admin "Follow-up Unlock" (2026-12-17).
-- A service of a company is locked for 60 days to the person whose follow-up / quotation /
-- invoice on it is the latest (services/public-pool-followup.service.ts serviceLocksForCustomer).
-- When the lock comes from follow-ups only (no quotation / invoice on that service in the
-- 60 days), Super HOD / Admin may unlock it. One row per unlock; the lock is ignored when an
-- unlock is newer than the latest activity. A new follow-up after the unlock locks it again.
-- Additive only: new table, nothing else is changed.
BEGIN;
CREATE TABLE IF NOT EXISTS drm.followup_service_unlocks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id     uuid NOT NULL,
  sub             text NOT NULL,            -- normalized sub-service name (normServiceName)
  service_name    text,
  locked_user_id  uuid,
  locked_user_name text,
  lock_at         timestamptz,
  unlocked_by     uuid NOT NULL,
  unlocked_at     timestamptz NOT NULL DEFAULT now(),
  reason          text
);
CREATE INDEX IF NOT EXISTS idx_followup_service_unlocks_customer
  ON drm.followup_service_unlocks (customer_id, sub, unlocked_at DESC);
COMMIT;
