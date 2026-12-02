-- Rollback of add-customer-contacts-customer-index.sql
DROP INDEX CONCURRENTLY IF EXISTS drm.idx_customer_contacts_customer_id;
