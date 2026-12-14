SET lock_timeout = '5s';
BEGIN;
DROP INDEX IF EXISTS drm.uq_quotations_quotation_no;
ALTER TABLE drm.quotations DROP COLUMN IF EXISTS quotation_no; -- also drops the owned sequence
COMMIT;
