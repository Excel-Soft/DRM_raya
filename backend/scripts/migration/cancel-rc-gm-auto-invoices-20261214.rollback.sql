SET lock_timeout = '5s';
BEGIN;
UPDATE drm.product_posting_invoices pp SET status = b.old_status, is_deleted = b.old_is_deleted, deleted_at = b.old_deleted_at, updated_at = now()
  FROM migration_meta.cancel_rc_gm_auto_20261214 b WHERE b.kind = 'invoice' AND b.id = pp.id::text;
UPDATE drm.projects p SET status = b.old_status, is_deleted = b.old_is_deleted, updated_at = now()
  FROM migration_meta.cancel_rc_gm_auto_20261214 b WHERE b.kind = 'project' AND b.id = p.id::text;
COMMIT;
