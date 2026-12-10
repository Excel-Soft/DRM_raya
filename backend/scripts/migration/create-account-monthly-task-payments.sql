-- Account dashboard -> Create Project -> Monthly Task "Pay" mark (old func.php
-- account_monthly_task_id -> INSERT webxl_acc_month_task). One row per task per due date.
-- Additive. Rollback: create-account-monthly-task-payments.rollback.sql
CREATE TABLE IF NOT EXISTS drm.account_monthly_task_payments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attribute_id uuid NOT NULL,
  task_name    text,
  due_date     date NOT NULL,
  note         text,
  paid_by      uuid,
  paid_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (attribute_id, due_date)
);
