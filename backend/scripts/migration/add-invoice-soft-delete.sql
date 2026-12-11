-- Invoice Pool: sales can delete their own REJECTED invoices (soft delete, row kept).
-- Additive; boolean with constant default is a metadata-only change (no rewrite).
SET lock_timeout = '3s';
ALTER TABLE drm.invoices ADD COLUMN IF NOT EXISTS is_deleted boolean NOT NULL DEFAULT false;
ALTER TABLE drm.invoices ADD COLUMN IF NOT EXISTS deleted_at timestamp;
ALTER TABLE drm.invoices ADD COLUMN IF NOT EXISTS deleted_by text;
ALTER TABLE drm.product_posting_invoices ADD COLUMN IF NOT EXISTS is_deleted boolean NOT NULL DEFAULT false;
ALTER TABLE drm.product_posting_invoices ADD COLUMN IF NOT EXISTS deleted_at timestamp;
ALTER TABLE drm.product_posting_invoices ADD COLUMN IF NOT EXISTS deleted_by text;
