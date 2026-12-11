SET lock_timeout = '3s';
ALTER TABLE drm.invoices DROP COLUMN IF EXISTS is_deleted, DROP COLUMN IF EXISTS deleted_at, DROP COLUMN IF EXISTS deleted_by;
ALTER TABLE drm.product_posting_invoices DROP COLUMN IF EXISTS is_deleted, DROP COLUMN IF EXISTS deleted_at, DROP COLUMN IF EXISTS deleted_by;
