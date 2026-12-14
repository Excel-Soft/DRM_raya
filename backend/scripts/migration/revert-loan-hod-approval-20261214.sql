-- User request 2026-12-14: Izhaq Ravis loan (60000, "christmas expanze") was HOD-approved by mistake.
-- Put it back to Pending at HOD (ManagerApproved; manager approval kept).
-- Rollback: UPDATE drm.loan_requests l SET status=b.status, hod_approved_by_user_id=b.hod_approved_by_user_id,
--   hod_approved_at=b.hod_approved_at, updated_at=b.updated_at FROM migration_meta.revert_loan_hod_20261214 b WHERE b.id=l.id;
SET statement_timeout = '15s';
BEGIN;
CREATE TABLE IF NOT EXISTS migration_meta.revert_loan_hod_20261214 AS
SELECT id, status, hod_approved_by_user_id, hod_approved_at, updated_at, now() AS changed_at
  FROM drm.loan_requests WHERE id = 'fc9aba0c-b0dd-4238-9ad6-93ce9139da64' AND status = 'HODApproved';
UPDATE drm.loan_requests l
   SET status = 'ManagerApproved', hod_approved_by_user_id = NULL, hod_approved_at = NULL, updated_at = now()
  FROM migration_meta.revert_loan_hod_20261214 b WHERE b.id = l.id;
COMMIT;
