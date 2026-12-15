-- 2026-12-15: corrected values for GMs copied from the old DRM.
-- legacy_archive.webxl_verify_gm is read-only, so an edit to a migrated GM (Super HOD
-- "Approve & Update", or an approved manual correction) is stored here and every reader
-- uses drm.webxl_verify_gm_effective = archive row with these values on top.
-- Additive only: new table + new view; the archive is not touched.
BEGIN;
CREATE TABLE IF NOT EXISTS drm.legacy_gm_value_overrides (
  legacy_id           text PRIMARY KEY,           -- webxl_verify_gm._legacy_pk
  gm_entry_id         uuid,                        -- drm.gm_entries copy
  package             text,
  price               text,
  amount              text,
  customer_dollars    text,
  dollar_rate         text,
  discount            text,
  extra_discount      text,
  extra_pkr_discount  text,
  member_id           text,
  order_id            text,
  ceo_extra_discout   text,
  note                text,
  updated_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE VIEW drm.webxl_verify_gm_effective AS
SELECT
       v._archive_row_id,
       v._legacy_pk,
       v._legacy_pk_column,
       v._source_database,
       v._source_table,
       v._ingested_at,
       v._mig_batch_id,
       v.id,
       coalesce(o.package, v.package) AS package,
       coalesce(o.price, v.price) AS price,
       v.package_price,
       coalesce(o.amount, v.amount) AS amount,
       coalesce(o.customer_dollars, v.customer_dollars) AS customer_dollars,
       coalesce(o.dollar_rate, v.dollar_rate) AS dollar_rate,
       coalesce(o.discount, v.discount) AS discount,
       coalesce(o.extra_discount, v.extra_discount) AS extra_discount,
       coalesce(o.extra_pkr_discount, v.extra_pkr_discount) AS extra_pkr_discount,
       v.com_id,
       v.used_quo_id,
       v.child_ids,
       v.user_id,
       v.sp_id,
       v.add_by,
       coalesce(o.member_id, v.member_id) AS member_id,
       coalesce(o.order_id, v.order_id) AS order_id,
       v.status,
       v.coments,
       v.create_request,
       v.create_date,
       v.acc_disc_status,
       v.acc_pay_status,
       v.ceo_disc_status,
       coalesce(o.ceo_extra_discout, v.ceo_extra_discout) AS ceo_extra_discout,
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
       v.updated_at
  FROM legacy_archive.webxl_verify_gm v
  LEFT JOIN drm.legacy_gm_value_overrides o
    ON v._source_table = 'webxl_verify_gm' AND o.legacy_id = v._legacy_pk;

-- HIT&RUN GEARS (HIT&135412, old id 5357): order $1859 -> $1759, AB discount 240,
-- customer $1337.67, extra discount 421.33 (PKR at 276.6 = 116539.88). Same values as drm.gm_entries.
INSERT INTO drm.legacy_gm_value_overrides
  (legacy_id, gm_entry_id, price, discount, customer_dollars, extra_discount, ceo_extra_discout, extra_pkr_discount, note)
VALUES ('5357', '7a78d009-f619-4410-9daf-e7ab7dadc4d5', '1759.00', '240', '1337.67', '421.33', '421.33', '116539.88',
        'User request 2026-12-14/15: order amount 1859 -> 1759')
ON CONFLICT (legacy_id) DO NOTHING;
COMMIT;
