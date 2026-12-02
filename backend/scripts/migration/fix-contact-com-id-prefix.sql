-- Old Data Import: resolve old-DRM contacts whose com_id carries extra leading digits.
--
-- Old DRM builds a company code as 'pk' + first 4 characters of the name + company id
-- (e.g. 'pkZoo2241056' for company 241056 "Zoo2"), and stores a contact's com_id as the
-- digits of that code. When the name starts with digits ("Zoo2", "6Sense", "3d Design")
-- those digits are glued in front of the id: '2241056'. No company has that id, so the
-- contact was rejected as unmapped_customer (139 contacts up to 2026-12-02).
--
-- mig_contact_customer(com_id): the normal lookup first; only if com_id is not a company
-- id at all, drop 1-4 leading digits and accept the company only when the digits of its
-- code are exactly the contact's com_id (unique by construction).
-- Additive: one new function + tf_com_detail_contact uses it.
-- Rollback: fix-contact-com-id-prefix.rollback.sql
BEGIN;

CREATE OR REPLACE FUNCTION migration_meta.mig_contact_customer(k text) RETURNS uuid
LANGUAGE plpgsql STABLE AS $$
DECLARE
  cust uuid := migration_meta.mig_sales_customer(k);
  i int;
  cid text;
BEGIN
  IF cust IS NOT NULL OR k IS NULL OR k !~ '^\d+$' THEN RETURN cust; END IF;
  IF EXISTS (SELECT 1 FROM legacy_archive.webxl_company c
              WHERE c._source_table = 'webxl_company' AND c._legacy_pk = k) THEN
    RETURN NULL;  -- a real company id that is not migrated: not this bug
  END IF;
  FOR i IN 1..4 LOOP
    EXIT WHEN length(k) - i < 1;
    cid := substr(k, i + 1);
    IF EXISTS (SELECT 1 FROM legacy_archive.webxl_company c
                WHERE c._source_table = 'webxl_company' AND c._legacy_pk = cid
                  AND regexp_replace(coalesce(c.com_id, ''), '\D', '', 'g') = k) THEN
      RETURN migration_meta.mig_sales_customer(cid);
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION migration_meta.tf_com_detail_contact(j jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  pk text := coalesce(j->>'id', j->>'_legacy_pk');
  cust uuid := migration_meta.mig_contact_customer(coalesce(j->>'com_id', 'null'));
  nm text := coalesce(migration_meta.mig_trim(j->>'name'), 'Contact');
BEGIN
  IF cust IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_customer'); END IF;
  RETURN jsonb_build_object(
    'customer_id', cust,
    'is_primary', false,
    'title', migration_meta.mig_trim(j->>'title'),
    'person_name', nm,
    'account_holder_name', nm,
    'cnic', migration_meta.mig_trim(j->>'cinc'),
    'email', left(coalesce(migration_meta.mig_trim(j->>'email'), migration_meta.mig_trim(j->>'email2'),
                           'legacy-contact-' || pk || '@drm.migrated.local'), 320),
    'phone', coalesce(migration_meta.mig_trim(j->>'phone'), migration_meta.mig_trim(j->>'phone2'))
  );
END $function$;

COMMIT;
