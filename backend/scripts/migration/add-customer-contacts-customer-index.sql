-- Index for per-customer contact lookups. The Old Data Import "Customer contacts" sync
-- checks each new old-DRM contact against drm.customer_contacts of the same customer;
-- without this index every check scans the whole table (~216k rows).
-- Additive only. CONCURRENTLY: does not block app reads/writes. Run outside a transaction.
-- Rollback: add-customer-contacts-customer-index.rollback.sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_customer_contacts_customer_id ON drm.customer_contacts (customer_id);
