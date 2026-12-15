-- 2026-12-15 (user approved): corrected values for two GMs copied from the old DRM, as already
-- saved in drm.gm_entries. Stored in drm.legacy_gm_value_overrides (archive untouched).
BEGIN;
-- HUTBRO SPORTS WEAR (pkHUTB15325, old id 5545): order 1899 -> 1759, AB discount 100 -> 240,
-- extra 543.84 -> 403.84 (PKR 111750.60), new order id.
INSERT INTO drm.legacy_gm_value_overrides
  (legacy_id, gm_entry_id, price, discount, extra_discount, ceo_extra_discout, extra_pkr_discount, order_id, note)
VALUES ('5545', 'beacf571-2a8e-4ac2-98c0-823cc2d3365f', '1759.00', '240', '403.84', '403.84', '111750.60',
        'P2612117093972341_1', 'User approved 2026-12-15: values from drm.gm_entries')
ON CONFLICT (legacy_id) DO NOTHING;

-- Athzonic Industries (pkAthz234343, old id 5202): order 1859 -> 1759, AB discount 140 -> 240,
-- customer 1262.22 -> 1258.50 at rate 278.11, extra 596.78 -> 500.50 (PKR 138783.00), new order id.
INSERT INTO drm.legacy_gm_value_overrides
  (legacy_id, gm_entry_id, price, discount, customer_dollars, dollar_rate, extra_discount, ceo_extra_discout, extra_pkr_discount, order_id, note)
VALUES ('5202', 'ce636f05-3b40-41a5-b4d4-19276dbde77f', '1759.00', '240', '1258.50', '278.11', '500.50', '500.50', '138783.00',
        'P2609094740927800_1', 'User approved 2026-12-15: values from drm.gm_entries')
ON CONFLICT (legacy_id) DO NOTHING;
COMMIT;
