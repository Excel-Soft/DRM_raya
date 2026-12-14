-- Additive: remember which role (active dashboard role) a quotation was created from.
-- Used by the IT Quotation Report to keep sales-role quotations out.
SET lock_timeout = '5s';
SET statement_timeout = '15s';
ALTER TABLE drm.quotations ADD COLUMN IF NOT EXISTS created_role text NULL;
