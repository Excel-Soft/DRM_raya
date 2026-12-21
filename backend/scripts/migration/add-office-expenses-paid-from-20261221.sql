-- Office expenses: where the money came from. 'AB Cash' = paid from the Alibaba (AB) funds and
-- counted in the AB Report "Other Admin Payments"; 'CEO / Bank' = paid from a CEO cheque or
-- bank, not from AB cash, so the AB Report leaves it out. Additive only.
ALTER TABLE drm.office_expenses ADD COLUMN IF NOT EXISTS paid_from text NOT NULL DEFAULT 'AB Cash';
