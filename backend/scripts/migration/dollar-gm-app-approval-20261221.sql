-- 2026-12-21: Dollar System reads old-DRM GMs through drm.webxl_verify_gm_effective. GMs migrated
-- from the old DRM and approved by Accounts in the new app kept acc_disc_status 'Pending', so
-- fully collected installment GMs (e.g. ASMA107438) never reached the Partial tab or AB Liabilities.
-- The view now takes Accounts approval and payment status from the new app when the old value is
-- Pending/blank, and adds app_installments_received (every installment received in the new app).
-- Rollback: dollar-gm-app-approval-20261221.rollback.sql
BEGIN;
SET LOCAL statement_timeout = '30s';
CREATE OR REPLACE VIEW drm.webxl_verify_gm_effective AS
 SELECT v._archive_row_id,
    v._legacy_pk,
    v._legacy_pk_column,
    v._source_database,
    v._source_table,
    v._ingested_at,
    v._mig_batch_id,
    v.id,
    COALESCE(o.package, v.package) AS package,
    COALESCE(o.price, v.price) AS price,
    v.package_price,
    COALESCE(o.amount, v.amount) AS amount,
    COALESCE(o.customer_dollars, v.customer_dollars) AS customer_dollars,
    COALESCE(o.dollar_rate, v.dollar_rate) AS dollar_rate,
    COALESCE(o.discount, v.discount) AS discount,
    COALESCE(o.extra_discount, v.extra_discount) AS extra_discount,
    COALESCE(o.extra_pkr_discount, v.extra_pkr_discount) AS extra_pkr_discount,
    v.com_id,
    v.used_quo_id,
    v.child_ids,
    v.user_id,
    v.sp_id,
    v.add_by,
    COALESCE(o.member_id, v.member_id) AS member_id,
    COALESCE(o.order_id, v.order_id) AS order_id,
    v.status,
    v.coments,
    v.create_request,
    v.create_date,
    CASE WHEN a.acc_ok AND coalesce(btrim(v.acc_disc_status), '') IN ('', 'Pending') THEN 'Approved'::text
         ELSE v.acc_disc_status END AS acc_disc_status,
    CASE WHEN a.acc_ok AND coalesce(btrim(v.acc_pay_status), '') = '' THEN a.pay_status
         ELSE v.acc_pay_status END AS acc_pay_status,
    v.ceo_disc_status,
    COALESCE(o.ceo_extra_discout, v.ceo_extra_discout) AS ceo_extra_discout,
    v.ceo_disc_date,
    v.webxl_pay_status,
    v.webxl_pay_date,
    v.alibaba,
    v.renwal,
    v.expire_date,
    v.extension,
    v.droupout,
    v.webxl_behalf,
    v.pay_date,
    v."finalComm",
    v."updateBy",
    v.screen_shot,
    v.gm_update_request,
    v.gm_update_status,
    v.service_manager_status,
    v.gm_update_comment,
    v.gm_update_by,
    v.gm_update_app_com,
    v.gm_update_app_date,
    v.approved_by,
    v.updated_at,
    coalesce(a.inst_received, false) AS app_installments_received
   FROM (legacy_archive.webxl_verify_gm v
     LEFT JOIN drm.legacy_gm_value_overrides o ON (((v._source_table = 'webxl_verify_gm'::text) AND (o.legacy_id = v._legacy_pk))))
     LEFT JOIN (
       -- Old-DRM GMs migrated into drm.gm_entries and approved by Accounts in the new app
       -- (old DRM closed 2026-12-08, so its own status stays Pending).
       SELECT DISTINCT ON (l.legacy_id) l.legacy_id,
              true AS acc_ok,
              nullif(btrim(g.payment_status), '') AS pay_status,
              (coalesce(g.is_partial_payment, 0) <> 0
               AND jsonb_array_length(coalesce(g.installments, '[]'::jsonb)) > 0
               AND GREATEST(coalesce(g.customer_dollar, g.amount_usd, 0),
                            (SELECT coalesce(sum(nullif(e.value->>'dollar', '')::numeric), 0)
                               FROM jsonb_array_elements(coalesce(g.installments, '[]'::jsonb)) e))
                   - (SELECT coalesce(sum(r.amount_usd), 0) FROM drm.gm_partial_receipts r WHERE r.gm_id = g.id::text)
                   <= 0.009) AS inst_received
         FROM drm.gm_entries g
         JOIN migration_meta.migration_legacy_ids l
           ON l.modern_table = 'gm_entries' AND l.modern_id = g.id::text AND l.legacy_table = 'webxl_verify_gm'
        WHERE coalesce(g.is_deleted, false) = false
          AND lower(coalesce(g.accountant_status, '')) IN ('approved', 'approve')
        ORDER BY l.legacy_id, g.updated_at DESC
     ) a ON a.legacy_id = v._legacy_pk;
COMMIT;
