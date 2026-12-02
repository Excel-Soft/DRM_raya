-- Rollback of fix-contact-com-id-prefix.sql: tf_com_detail_contact back to the plain
-- company lookup, helper removed.
BEGIN;
CREATE OR REPLACE FUNCTION migration_meta.tf_com_detail_contact(j jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  pk text := coalesce(j->>'id', j->>'_legacy_pk');
  cust uuid := migration_meta.mig_sales_customer(coalesce(j->>'com_id', 'null'));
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
DROP FUNCTION IF EXISTS migration_meta.mig_contact_customer(text);
COMMIT;
