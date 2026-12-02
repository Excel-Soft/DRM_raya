-- Rollback of add-increment-performance-inputs.sql (drops the manager-entered marks saved in the new app).
BEGIN;
SET LOCAL statement_timeout = '60s';
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS drm.increment_performance_inputs;
COMMIT;
