-- Alibaba Minisite / Listing Page projects created 11-14 Dec landed in PRODUCT_POSTING
-- (project fallback missed invoice types MINIWEBSITE / LISTING_PAGE), so D&D never saw them.
-- Only rows with no tasks yet are moved. Backup: migration_meta.move_minisite_dnd_20261214.
SET lock_timeout = '5s';
SET statement_timeout = '15s';
BEGIN;
CREATE TABLE IF NOT EXISTS migration_meta.move_minisite_dnd_20261214 AS
SELECT p.id, p.department_type AS old_department_type, now() AS backed_up_at
  FROM drm.projects p
 WHERE p.invoice_type IN ('MINIWEBSITE', 'LISTING_PAGE')
   AND p.department_type = 'PRODUCT_POSTING'
   AND NOT EXISTS (SELECT 1 FROM drm.tasks t WHERE t.project_id::text = p.id::text AND coalesce(t.is_deleted, false) = false);
UPDATE drm.projects p SET department_type = 'DND', updated_at = now()
  FROM migration_meta.move_minisite_dnd_20261214 b
 WHERE b.id = p.id AND p.department_type = 'PRODUCT_POSTING';
COMMIT;
