-- New-app pages (sidebar `newPage`) currently show for everyone who has the menu,
-- because no permission row lists their slug. List them on the menu's main row so the
-- DRM Permission page shows them and admins can take them away per row.
-- Visibility does not change: same rows, same departments/roles see the same pages.
-- Previous sub_urls are kept in migration_meta.newpage_slugs_backup for the rollback.

BEGIN;

CREATE SCHEMA IF NOT EXISTS migration_meta;

CREATE TABLE IF NOT EXISTS migration_meta.newpage_slugs_backup (
    id varchar PRIMARY KEY,
    name text NOT NULL,
    sub_urls jsonb,
    backed_up_at timestamptz NOT NULL DEFAULT now()
);

WITH adds(name, items) AS (
    VALUES
        ('Account',        '["AB Report → ab-report", "Dollar System → dollar-system"]'::jsonb),
        ('Office Account', '["General Ledger → general-ledger", "Journal Voucher → journal-voucher"]'::jsonb),
        ('Reports',        '["Employee Bonuses → salary-bonuses", "Balance Report → balance-report"]'::jsonb)
)
INSERT INTO migration_meta.newpage_slugs_backup (id, name, sub_urls)
SELECT m.id, m.name, m.sub_urls
FROM drm.menu_permissions m JOIN adds a ON a.name = m.name
ON CONFLICT (id) DO NOTHING;

WITH adds(name, items) AS (
    VALUES
        ('Account',        '["AB Report → ab-report", "Dollar System → dollar-system"]'::jsonb),
        ('Office Account', '["General Ledger → general-ledger", "Journal Voucher → journal-voucher"]'::jsonb),
        ('Reports',        '["Employee Bonuses → salary-bonuses", "Balance Report → balance-report"]'::jsonb)
)
UPDATE drm.menu_permissions m
SET sub_urls = jsonb_set(
        COALESCE(m.sub_urls, '{"isRoot": true}'::jsonb),
        '{items}',
        COALESCE(m.sub_urls->'items', '[]'::jsonb) || (
            SELECT COALESCE(jsonb_agg(x), '[]'::jsonb)
            FROM jsonb_array_elements_text(a.items) x
            WHERE NOT (COALESCE(m.sub_urls->'items', '[]'::jsonb) ? x)
        )
    )
FROM adds a
WHERE a.name = m.name;

COMMIT;
