-- Attributes page CRUD (2026-12-14): Alibaba Packages and Portfolio Categories move from the
-- read-only legacy archive into editable drm tables (legacy rows are COPIED, never changed;
-- legacy_pk keeps the link), and drm.departments gets the legacy department e-mails.
-- Additive only. Rollback: attributes-crud-20261214.rollback.sql
BEGIN;
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS drm.ab_packages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legacy_pk   text UNIQUE,
  parent_id   uuid REFERENCES drm.ab_packages(id),
  name        text NOT NULL,
  price       numeric(12,2),
  kind        text NOT NULL DEFAULT 'package',
  is_deleted  boolean NOT NULL DEFAULT false,
  created_by  uuid,
  updated_by  uuid,
  deleted_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);

CREATE TABLE IF NOT EXISTS drm.portfolio_categories (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legacy_pk   text UNIQUE,
  parent_id   uuid REFERENCES drm.portfolio_categories(id),
  name        text NOT NULL,
  is_deleted  boolean NOT NULL DEFAULT false,
  created_by  uuid,
  updated_by  uuid,
  deleted_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);

INSERT INTO drm.ab_packages (legacy_pk, name, price, kind)
SELECT l._legacy_pk::text, trim(l.name),
       nullif(regexp_replace(coalesce(l.price, ''), '[^0-9.]', '', 'g'), '')::numeric,
       coalesce(nullif(lower(trim(l.packag_service)), ''), 'package')
  FROM legacy_archive.webxl_ab_packages l
 WHERE nullif(trim(l.name), '') IS NOT NULL
ON CONFLICT (legacy_pk) DO NOTHING;

UPDATE drm.ab_packages c
   SET parent_id = p.id
  FROM legacy_archive.webxl_ab_packages l
  JOIN legacy_archive.webxl_ab_packages lp ON trim(lp.id) = trim(l.ref_id)
  JOIN drm.ab_packages p ON p.legacy_pk = lp._legacy_pk::text
 WHERE c.legacy_pk = l._legacy_pk::text
   AND trim(coalesce(l.ref_id, '0')) NOT IN ('', '0')
   AND c.parent_id IS NULL;

INSERT INTO drm.portfolio_categories (legacy_pk, name)
SELECT l._legacy_pk::text, trim(l.name)
  FROM legacy_archive.webxl_portfolio_categories l
 WHERE nullif(trim(l.name), '') IS NOT NULL
ON CONFLICT (legacy_pk) DO NOTHING;

UPDATE drm.portfolio_categories c
   SET parent_id = p.id
  FROM legacy_archive.webxl_portfolio_categories l
  JOIN legacy_archive.webxl_portfolio_categories lp ON trim(lp.id) = trim(l.ref_id)
  JOIN drm.portfolio_categories p ON p.legacy_pk = lp._legacy_pk::text
 WHERE c.legacy_pk = l._legacy_pk::text
   AND trim(coalesce(l.ref_id, '0')) NOT IN ('', '0')
   AND c.parent_id IS NULL;

ALTER TABLE drm.departments ADD COLUMN IF NOT EXISTS email text;
UPDATE drm.departments d
   SET email = nullif(trim(l.email), '')
  FROM legacy_archive.webxl_department l
 WHERE d.code = 'LEGACY-' || l._legacy_pk::text
   AND d.email IS NULL
   AND nullif(trim(l.email), '') IS NOT NULL;

COMMIT;
