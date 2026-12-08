-- Rollback for add-newpage-slugs-to-menus.sql: restore the sub_urls saved before it ran.
BEGIN;

UPDATE drm.menu_permissions m
SET sub_urls = b.sub_urls
FROM migration_meta.newpage_slugs_backup b
WHERE b.id = m.id;

DROP TABLE IF EXISTS migration_meta.newpage_slugs_backup;

COMMIT;
