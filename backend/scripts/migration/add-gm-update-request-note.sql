-- GM "Request Update": the requester describes the changes they need (rich text),
-- shown to the Super HOD with the request. Additive, nullable, no default (instant).
SET lock_timeout = '3s';
ALTER TABLE drm.gm_entries ADD COLUMN IF NOT EXISTS update_request_note text;
