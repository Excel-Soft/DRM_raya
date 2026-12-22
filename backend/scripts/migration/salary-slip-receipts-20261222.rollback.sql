-- Rollback of salary-slip-receipts-20261222.sql (marks made in the new app are lost).
BEGIN;
SET LOCAL statement_timeout = '30s';
DROP TABLE IF EXISTS drm.salary_slip_receipts;
COMMIT;
