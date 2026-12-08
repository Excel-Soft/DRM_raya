-- Rollback for seed-old-email-templates.sql: removes only the templates it inserted
-- (a template already used by a job is kept; pick another template on that job first).
BEGIN;
DELETE FROM drm.email_templates t USING migration_meta.seeded_email_templates s
 WHERE t.id = s.id AND NOT EXISTS (SELECT 1 FROM drm.scheduled_jobs j WHERE j.template_id = t.id);
DELETE FROM migration_meta.seeded_email_templates s WHERE NOT EXISTS (SELECT 1 FROM drm.email_templates t WHERE t.id = s.id);
COMMIT;
