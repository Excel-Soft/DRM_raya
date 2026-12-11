SET lock_timeout = '3s';
ALTER TABLE drm.gm_partial_receipts DROP COLUMN IF EXISTS installment_no;
