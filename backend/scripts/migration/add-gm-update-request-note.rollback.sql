SET lock_timeout = '3s';
ALTER TABLE drm.gm_entries DROP COLUMN IF EXISTS update_request_note;
