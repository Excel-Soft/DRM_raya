-- Rollback of add-domain-renewal-reminder-log.sql (drops the renewal sent log and its history).
BEGIN;
DROP TABLE IF EXISTS drm.domain_renewal_reminder_log;
ALTER TABLE drm.email_send_log DROP COLUMN IF EXISTS attachments;
COMMIT;
