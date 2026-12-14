-- Rollback of attributes-crud-20261214.sql. Edits made on the Attributes page to
-- Alibaba Packages / Portfolio Categories / department e-mails are lost; the legacy
-- archive rows were never changed. Revert the code that reads these tables first.
BEGIN;
DROP TABLE IF EXISTS drm.ab_packages;
DROP TABLE IF EXISTS drm.portfolio_categories;
ALTER TABLE drm.departments DROP COLUMN IF EXISTS email;
COMMIT;
