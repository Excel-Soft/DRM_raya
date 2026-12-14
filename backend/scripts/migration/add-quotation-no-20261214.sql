-- Additive: short human quotation number for quotations made in the new app.
-- Migrated quotations keep showing their old-DRM number (migration_legacy_ids);
-- new ones start at 10001 so they never collide with old-DRM numbers (max 6608 today).
SET lock_timeout = '5s';
SET statement_timeout = '15s';
BEGIN;
CREATE SEQUENCE IF NOT EXISTS drm.quotation_no_seq START 10001;
ALTER TABLE drm.quotations ADD COLUMN IF NOT EXISTS quotation_no bigint NULL;
UPDATE drm.quotations q SET quotation_no = n.no
  FROM (SELECT q2.id, nextval('drm.quotation_no_seq') AS no
          FROM (SELECT id FROM drm.quotations x
                 WHERE x.quotation_no IS NULL
                   AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids m
                                    WHERE m.modern_table = 'quotations' AND m.modern_id = x.id::text)
                 ORDER BY x.created_at, x.id) q2) n
 WHERE q.id = n.id;
ALTER TABLE drm.quotations ALTER COLUMN quotation_no SET DEFAULT nextval('drm.quotation_no_seq');
ALTER SEQUENCE drm.quotation_no_seq OWNED BY drm.quotations.quotation_no;
CREATE UNIQUE INDEX IF NOT EXISTS uq_quotations_quotation_no ON drm.quotations(quotation_no);
COMMIT;
