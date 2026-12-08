-- Domain / hosting / SSL renewal reminder: sent log + attachment names on the email log.
-- Additive only. Rollback: add-domain-renewal-reminder-log.rollback.sql
BEGIN;

-- One row per product per reminder email (a company email with 3 products = 3 rows).
-- A product is not emailed again for the same expiry date and interval once a row is 'sent'.
CREATE TABLE IF NOT EXISTS drm.domain_renewal_reminder_log (
  id            bigserial PRIMARY KEY,
  run_id        bigint,
  job_id        varchar,
  company_key   text NOT NULL,          -- drm.customers.id, or "legacy:<old com_id>"
  customer_id   uuid,
  company       text,
  domain        text NOT NULL,
  product_type  text NOT NULL CHECK (product_type IN ('domain', 'hosting', 'ssl')),
  end_date      date NOT NULL,
  days_before   int  NOT NULL,
  email_to      text,
  cc            text,
  invoice_id    text,                   -- drm.invoices.id attached as PDF (null = no invoice found)
  invoice_number text,
  status        text NOT NULL CHECK (status IN ('sent', 'failed', 'not_sent')),
  error         text,
  sent_at       timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS domain_renewal_reminder_log_sent_uq
  ON drm.domain_renewal_reminder_log (domain, product_type, end_date, days_before)
  WHERE status = 'sent';
CREATE INDEX IF NOT EXISTS domain_renewal_reminder_log_sent_at_idx
  ON drm.domain_renewal_reminder_log (sent_at DESC);
CREATE INDEX IF NOT EXISTS domain_renewal_reminder_log_customer_idx
  ON drm.domain_renewal_reminder_log (customer_id);

ALTER TABLE drm.email_send_log ADD COLUMN IF NOT EXISTS attachments text;

COMMIT;
