-- "Payment Verify" (pencil) on Dollar System -> Paid Alibaba for old-DRM rows.
-- The old page (func.php dollar_pay_ab_gm_id2) set webxl_dollar_pay.pay_status / pay_detail
-- and webxl_verify_gm.alibaba = 'Yes', pay_date = Ab Pay Date. legacy_archive is read-only,
-- so the app's edits live here keyed by the old webxl_dollar_pay id; the page reads
-- the override when it is newer than the archive row's update_at. Additive.
-- Rollback: create-legacy-dollar-pay-status-overrides.rollback.sql
CREATE TABLE IF NOT EXISTS drm.legacy_dollar_pay_status_overrides (
  dollar_pay_id text PRIMARY KEY,
  gmid          text,
  com_id        text,
  pay_status    text NOT NULL CHECK (pay_status IN ('paid', 'refund', 'processing')),
  ab_pay_date   date,
  detail        text,
  updated_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
