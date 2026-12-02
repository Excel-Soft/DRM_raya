-- SQL port of the old-DRM GM transform for the incremental import:
--   tf_gm_entry(row) = run-gm-transform.mjs (webxl_verify_gm -> drm.gm_entries, entity gm_entry)
--                      + every later fix that filled fields on migrated rows:
--                        fix-legacy-gm-names-alibaba.sql      sales_person_name / added_by_name / alibaba_status
--                        fix-legacy-gm-pkr-screenshot-price.sql amount_pkr / payment_proof_url / package_price_usd
--                        fix-legacy-gm-loan-partial-flags.sql is_loan / is_partial_payment
--                        fix-legacy-gm-entry-approvals.sql    account_manager_status / hod_status / approval_status
--                        add-gm-entries-expiry-date.sql       expiry_date
--                      + customer_id (the migrated company of com_id).
-- Input: to_jsonb(legacy_archive.webxl_verify_gm row). Output: drm.gm_entries columns (except id),
-- or {"_reject": reason}. Installments / receipts are synced separately (sync_modern.gm_installments_sql).
-- Requires migration_meta.mig_trim / mig_ts (create-incremental-sync-functions.sql).
-- Rollback: create-sync-tf-gm.rollback.sql
BEGIN;

-- parseMoney(v, fallback): '' / null -> fallback; commas removed; must be plain -?\d+(\.\d+)?
CREATE OR REPLACE FUNCTION migration_meta.mig_money(v text, fallback numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN v IS NULL OR v = '' THEN fallback
    -- JS String.trim(): every kind of whitespace (tabs, CR/LF), not only spaces
    WHEN regexp_replace(replace(v, ',', ''), '^\s+|\s+$', '', 'g') ~ '^-?\d+(\.\d+)?$'
      THEN regexp_replace(replace(v, ',', ''), '^\s+|\s+$', '', 'g')::numeric
    ELSE fallback END
$$;

CREATE OR REPLACE FUNCTION migration_meta.tf_gm_entry(j jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE AS $$
DECLARE
  u_add uuid; u_user uuid; u_appr uuid; created_by uuid;
  com text := migration_meta.mig_trim(j->>'com_id');
  cust uuid; c_drm text; c_name text;
  drm_id text; company text;
  st text := lower(coalesce(migration_meta.mig_trim(j->>'status'), ''));
  behalf text := lower(btrim(coalesce(j->>'webxl_behalf', '')));
  acc text := lower(btrim(coalesce(j->>'acc_disc_status', '')));
  ceo text := lower(btrim(coalesce(j->>'ceo_disc_status', '')));
  sp_name text; add_name text;
  pkg_price numeric;
  shot text := btrim(coalesce(j->>'screen_shot', ''));
  amt text := j->>'amount';
  pp text := j->>'package_price';
  exp text := j->>'expire_date';
BEGIN
  -- createdBy = userMap(add_by) ?? userMap(user_id) ?? userMap(approved_by)  (exact String(), no trim)
  SELECT m.modern_id::uuid INTO u_add FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = coalesce(j->>'add_by', 'null') LIMIT 1;
  SELECT m.modern_id::uuid INTO u_user FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = coalesce(j->>'user_id', 'null') LIMIT 1;
  SELECT m.modern_id::uuid INTO u_appr FROM migration_meta.migration_legacy_ids m
   WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = coalesce(j->>'approved_by', 'null') LIMIT 1;
  created_by := coalesce(u_add, u_user, u_appr);
  IF created_by IS NULL THEN RETURN jsonb_build_object('_reject', 'unmapped_user'); END IF;

  drm_id := 'legacy-com-' || coalesce(com, 'null');
  company := 'Company ' || coalesce(com, 'null');
  IF com ~ '^\d+$' THEN
    SELECT m.modern_id::uuid INTO cust FROM migration_meta.migration_legacy_ids m
     WHERE m.entity_type = 'customer' AND m.legacy_table = 'webxl_company' AND m.legacy_id = com LIMIT 1;
    IF cust IS NOT NULL THEN
      SELECT c.drm_id, c.company_name INTO c_drm, c_name FROM drm.customers c WHERE c.id = cust;
      IF nullif(c_drm, '') IS NOT NULL THEN drm_id := c_drm; END IF;
      IF nullif(c_name, '') IS NOT NULL THEN company := c_name; END IF;
    END IF;
  END IF;

  SELECT nullif(btrim(name), '') INTO sp_name FROM legacy_archive.webxl_user WHERE user_id = j->>'user_id' LIMIT 1;
  SELECT nullif(btrim(name), '') INTO add_name FROM legacy_archive.webxl_user WHERE user_id = (j->>'add_by') LIMIT 1;

  -- package price: own package_price, else the package's most common price (old aliBabaPackage())
  IF pp ~ '^\s*[0-9]+(\.[0-9]+)?\s*$' AND pp::numeric > 0 THEN
    pkg_price := pp::numeric;
  ELSE
    SELECT v.package_price::numeric INTO pkg_price FROM legacy_archive.webxl_verify_gm v
     WHERE lower(btrim(v.package)) = lower(btrim(coalesce(j->>'package', '')))
       AND v.package_price ~ '^\s*[0-9]+(\.[0-9]+)?\s*$' AND v.package_price::numeric > 0
     GROUP BY v.package_price::numeric ORDER BY count(*) DESC, v.package_price::numeric DESC LIMIT 1;
  END IF;

  RETURN jsonb_build_object(
    'gm_type', 'GM',
    'drm_id', left(drm_id, 200),
    'member_id', migration_meta.mig_trim(j->>'member_id'),
    'order_id', migration_meta.mig_trim(j->>'order_id'),
    'company_name', left(company, 500),
    'sales_person_id', u_user,
    'sales_person_name', sp_name,
    'added_by_name', add_name,
    'package_type', coalesce(migration_meta.mig_trim(j->>'package'), 'Unknown'),
    'entry_type', coalesce(migration_meta.mig_trim(j->>'renwal'), 'New'),
    'amount_usd', migration_meta.mig_money(j->>'customer_dollars', migration_meta.mig_money(j->>'price', 1)),
    'customer_dollar', migration_meta.mig_money(j->>'customer_dollars', NULL),
    'dollar_rate', migration_meta.mig_money(j->>'dollar_rate', NULL),
    'alibaba_discount_usd', migration_meta.mig_money(j->>'discount', NULL),
    'extra_discount_usd', migration_meta.mig_money(j->>'extra_discount', NULL),
    'extra_discount_pkr', migration_meta.mig_money(j->>'extra_pkr_discount', NULL),
    'payment_status', coalesce(migration_meta.mig_trim(j->>'acc_pay_status'), migration_meta.mig_trim(j->>'webxl_pay_status')),
    'status', CASE WHEN st LIKE '%reject%' THEN 'Rejected'
                   WHEN st LIKE '%approv%' OR st LIKE '%paid%' OR st LIKE '%cash received%' OR st LIKE '%customer paid%' THEN 'Completed'
                   ELSE 'Pending' END,
    'notes', migration_meta.mig_trim(j->>'coments'),
    'created_by', created_by,
    'created_at', to_jsonb(coalesce(migration_meta.mig_ts(j->>'create_date'), now() AT TIME ZONE 'Europe/Berlin')),
    'is_loan', CASE WHEN behalf = 'delay' THEN 1 ELSE 0 END,
    'is_partial_payment', CASE WHEN behalf = 'installment' THEN 1 ELSE 0 END,
    'alibaba_status', CASE lower(btrim(coalesce(j->>'alibaba', ''))) WHEN 'yes' THEN 'Yes' WHEN 'no' THEN 'No' ELSE 'Pending' END,
    'amount_pkr', CASE WHEN amt ~ '^\s*[0-9]+(\.[0-9]+)?\s*$' AND amt::numeric > 0 THEN amt::numeric END,
    'payment_proof_url', CASE WHEN shot ~* '^[A-Za-z0-9][A-Za-z0-9._ :()+-]*\.(png|jpe?g|gif|webp|bmp|jfif)$'
                              THEN '/api/legacy-assets/gm-screenshot?f=' || replace(replace(replace(shot, '%', '%25'), ' ', '%20'), ':', '%3A') END,
    'package_price_usd', pkg_price,
    'account_manager_status', CASE WHEN acc IN ('approved', 'pending', 'rejected') THEN acc ELSE 'approved' END,
    'hod_status', CASE WHEN ceo IN ('approved', 'rejected', 'pending') THEN ceo ELSE 'approved' END,
    'approval_status', CASE WHEN ceo = 'rejected' OR acc = 'rejected' THEN 'rejected'
                            WHEN acc = 'pending' THEN 'pending_managers' ELSE 'approved' END,
    'expiry_date', CASE WHEN exp ~ '^\d{4}-\d{2}-\d{2}' AND exp NOT LIKE '0000%' THEN to_jsonb(left(exp, 10)::date::timestamp) END,
    'customer_id', cust
  );
END $$;

COMMIT;

-- Installment schedule of one old GM (= migrate-legacy-gm-installments.sql step 2):
-- one element per webxl_verify_gm_delay_amount row, ordered by due date then id.
BEGIN;
CREATE OR REPLACE FUNCTION migration_meta.mig_gm_schedule(legacy_gm text) RETURNS jsonb
LANGUAGE sql STABLE AS $f$
  WITH d AS (
    SELECT d.id AS legacy_id,
           NULLIF(regexp_replace(coalesce(d.delay_dollars, ''), '[^0-9.]', '', 'g'), '')::numeric AS due_usd,
           NULLIF(regexp_replace(coalesce(d.delay_pkr, ''), '[^0-9.]', '', 'g'), '')::numeric AS due_pkr,
           CASE WHEN d.pay_date ~ '^\d{4}-\d{2}-\d{2}' AND d.pay_date NOT LIKE '0000%' THEN left(d.pay_date, 10) END AS due_date,
           CASE WHEN d.create_at ~ '^\d{4}-\d{2}-\d{2}' AND d.create_at NOT LIKE '0000%' THEN d.create_at::timestamp END AS created_at,
           NULLIF(NULLIF(btrim(d.cheque_no), ''), '0') AS cheque_no
      FROM legacy_archive.webxl_verify_gm_delay_amount d
     WHERE d.gmid = legacy_gm)
  SELECT jsonb_agg(jsonb_build_object(
           'dollar', COALESCE(due_usd, 0),
           'pkr', due_pkr,
           'dollarRate', CASE WHEN due_usd > 0 AND due_pkr > 0 THEN round(due_pkr / due_usd, 4) END,
           'chequeNo', cheque_no,
           'payDate', due_date,
           'createdAt', to_char(COALESCE(created_at, now()), 'YYYY-MM-DD"T"HH24:MI:SS'),
           'legacyId', legacy_id
         ) ORDER BY due_date NULLS LAST, legacy_id::int)
    FROM d
$f$;
COMMIT;
