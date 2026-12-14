-- Attributes page soft delete (2026-12-14).
-- * Old-DRM rows (legacy_archive.webxl_attribute / webxl_questions / webxl_whatsapp /
--   webxl_penalty_head / webxl_dollar_buyer / webxl_department / webxl_ab_packages /
--   webxl_portfolio_categories) used to be DELETEd from the archive. They are now only
--   listed in drm.legacy_attribute_hidden and left out of the Attributes lists and pickers;
--   the archive is never changed, and old records still show their names.
-- * New-app rows in drm.attributes get deleted_at / deleted_by instead of a hard DELETE.
-- Additive only. Rollback: attributes-soft-delete-20261214.rollback.sql
BEGIN;
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS drm.legacy_attribute_hidden (
  source_table text NOT NULL,
  legacy_pk    text NOT NULL,
  hidden_by    uuid,
  hidden_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_table, legacy_pk)
);

ALTER TABLE drm.attributes ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE drm.attributes ADD COLUMN IF NOT EXISTS deleted_by uuid;

COMMIT;
