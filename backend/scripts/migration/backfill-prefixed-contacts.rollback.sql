-- Rollback of backfill-prefixed-contacts.sql: removes exactly the contacts it added
-- (and their legacy mappings). A contact already used by a meeting is kept.
SET statement_timeout = '10min';
BEGIN;
DELETE FROM migration_meta.migration_legacy_ids ml
 USING migration_meta.backfill_prefixed_contacts b
 WHERE ml.entity_type = 'com_detail_contact' AND ml.legacy_table = 'webxl_com_detail'
   AND ml.modern_id = b.contact_id::text
   AND NOT EXISTS (SELECT 1 FROM drm.meetings m WHERE m.contact_id = b.contact_id);
DELETE FROM drm.customer_contacts c
 USING migration_meta.backfill_prefixed_contacts b
 WHERE c.id = b.contact_id
   AND NOT EXISTS (SELECT 1 FROM drm.meetings m WHERE m.contact_id = b.contact_id);
DROP TABLE migration_meta.backfill_prefixed_contacts;
COMMIT;
