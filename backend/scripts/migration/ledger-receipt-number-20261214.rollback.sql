-- Rollback for ledger-receipt-number-20261214.sql (drops any receipt numbers entered since).
SET statement_timeout = '15s';
SET lock_timeout = '5s';
ALTER TABLE drm.ledger_entries DROP COLUMN IF EXISTS receipt_number;
