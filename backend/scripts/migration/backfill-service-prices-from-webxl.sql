-- Quotation prices: drm.service_subservices.price was never filled from the old
-- legacy_archive.webxl_quotation_services (read-only source), so every product in the
-- quotation picker loaded with price 0. Fill ONLY NULL price / discount / min_day / max_day /
-- description, by exact name (case/space-insensitive) plus a few clearly equivalent names.
-- Previous values are saved in migration_meta.service_subservices_price_backfill_20261130.
BEGIN;

CREATE TEMP TABLE price_map ON COMMIT DROP AS
SELECT s.id AS sub_id, q.price, q.discount, q.min_day, q.max_day, q.detail
  FROM drm.service_subservices s
  JOIN legacy_archive.webxl_quotation_services q
    ON lower(btrim(q.name)) = lower(btrim(s.name))
UNION ALL
SELECT s.id, q.price, q.discount, q.min_day, q.max_day, q.detail
  FROM (VALUES
    ('Alibaba Membership', 'Basic',       'Basic Package'),
    ('Alibaba Membership', 'Basic Plus',  'Basic Plus Package'),
    ('Alibaba Membership', 'Standard',    'Standard Package'),
    ('Alibaba Membership', 'GGS Digital', 'GGS Digital Package'),
    ('Alibaba Membership', 'GGS Pro',     'GGS Pro package'),
    ('Alibaba Membership', 'China Trip',  'China Trip package'),
    ('Design Development', 'Etsy Basic',  'Etsy Basic Store Setup (Without Products Upload)'),
    ('Design Development', 'Etsy Stand',  'Etsy Standard Package (With Product Listing)'),
    ('Design Development', 'Etsy Premi',  'Etsy Premium / Complete Automation Package')
  ) AS m(parent, new_name, old_name)
  JOIN drm.services sv ON lower(btrim(sv.name)) = lower(m.parent)
  JOIN drm.service_subservices s ON s.service_id = sv.id AND lower(btrim(s.name)) = lower(m.new_name)
  JOIN legacy_archive.webxl_quotation_services q ON q.name = m.old_name;

CREATE TABLE IF NOT EXISTS migration_meta.service_subservices_price_backfill_20261130 AS
SELECT s.id, s.price, s.discount, s.min_day, s.max_day, s.description, now() AS backed_up_at
  FROM drm.service_subservices s
 WHERE s.id IN (SELECT sub_id FROM price_map);

UPDATE drm.service_subservices s SET
  price       = coalesce(s.price,    nullif(regexp_replace(coalesce(m.price, ''),    '[^0-9.]', '', 'g'), '')::numeric),
  discount    = coalesce(s.discount, nullif(regexp_replace(coalesce(m.discount, ''), '[^0-9.]', '', 'g'), '')::numeric),
  min_day     = coalesce(s.min_day,  nullif(regexp_replace(coalesce(m.min_day, ''),  '[^0-9]', '', 'g'), '')::int),
  max_day     = coalesce(s.max_day,  nullif(regexp_replace(coalesce(m.max_day, ''),  '[^0-9]', '', 'g'), '')::int),
  description = coalesce(nullif(btrim(s.description), ''), nullif(btrim(m.detail), ''))
  FROM price_map m
 WHERE s.id = m.sub_id;

COMMIT;
