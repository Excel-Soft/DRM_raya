-- Optional receipt number on payments entered via Account History → Make Payment.
-- Additive only: one nullable column, no data change.
SET statement_timeout = '15s';
SET lock_timeout = '5s';
ALTER TABLE drm.ledger_entries ADD COLUMN IF NOT EXISTS receipt_number text;
