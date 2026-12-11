-- Partial/Loan receipts: which installment row (1-based) a receipt pays, so the
-- Installments tab credits that row instead of waterfalling from row 1. Additive, nullable.
SET lock_timeout = '3s';
ALTER TABLE drm.gm_partial_receipts ADD COLUMN IF NOT EXISTS installment_no integer;
