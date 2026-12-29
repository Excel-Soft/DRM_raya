-- 2026-12-29: a reference added under a buyer that still lives only in the old DRM
-- (Buyer Detail ids "legacy-buyer-N") cannot use the uuid parent_id; keep that id here.
ALTER TABLE drm.attributes ADD COLUMN IF NOT EXISTS legacy_parent_ref text;
