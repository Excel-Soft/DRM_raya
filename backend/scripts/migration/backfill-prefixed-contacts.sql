-- One-time backfill: old-DRM contacts that were rejected as unmapped_customer because of
-- the com_id digit-prefix bug (see fix-contact-com-id-prefix.sql, which must run first).
-- Adds each contact to its customer with the same transform the import uses, records the
-- legacy mapping (so later imports never add it twice) and lists every inserted row in
-- migration_meta.backfill_prefixed_contacts for the rollback.
-- Additive only. Rollback: backfill-prefixed-contacts.rollback.sql
SET statement_timeout = '10min';
SET lock_timeout = '15s';
BEGIN;

CREATE TABLE IF NOT EXISTS migration_meta.backfill_prefixed_contacts (
  contact_id uuid PRIMARY KEY,
  legacy_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TEMP TABLE bf ON COMMIT DROP AS
  SELECT d._legacy_pk AS legacy_pk, migration_meta.tf_com_detail_contact(to_jsonb(d)) AS t, gen_random_uuid() AS new_id
    FROM legacy_archive.webxl_com_detail d
   WHERE d._source_table = 'webxl_com_detail'
     AND migration_meta.mig_sales_customer(d.com_id) IS NULL
     AND migration_meta.mig_contact_customer(d.com_id) IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids ml
                      WHERE ml.entity_type = 'com_detail_contact' AND ml.legacy_table = 'webxl_com_detail'
                        AND ml.legacy_id = d._legacy_pk);

-- same contact already on that customer (same e-mail or phone digits) -> skip
DELETE FROM bf WHERE t ? '_reject' OR EXISTS (
  SELECT 1 FROM drm.customer_contacts x
   WHERE x.customer_id = (bf.t->>'customer_id')::uuid
     AND (lower(btrim(x.email)) = lower(btrim(bf.t->>'email'))
          OR (regexp_replace(coalesce(bf.t->>'phone', ''), '\D', '', 'g') <> ''
              AND regexp_replace(coalesce(x.phone, ''), '\D', '', 'g') = regexp_replace(coalesce(bf.t->>'phone', ''), '\D', '', 'g'))));

INSERT INTO drm.customer_contacts (id, customer_id, is_primary, title, person_name, account_holder_name, cnic, email, phone)
SELECT new_id, (t->>'customer_id')::uuid, false, t->>'title', t->>'person_name', t->>'account_holder_name', t->>'cnic', t->>'email', t->>'phone'
  FROM bf;

INSERT INTO migration_meta.migration_legacy_ids (entity_type, legacy_table, legacy_id, modern_id, modern_table)
SELECT 'com_detail_contact', 'webxl_com_detail', legacy_pk, new_id::text, 'customer_contacts' FROM bf;

INSERT INTO migration_meta.backfill_prefixed_contacts (contact_id, legacy_id)
SELECT new_id, legacy_pk FROM bf;

SELECT json_build_object('inserted', (SELECT count(*) FROM bf));
COMMIT;
