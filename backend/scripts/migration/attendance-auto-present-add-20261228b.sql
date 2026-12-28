-- 2026-12-28 (user-approved): add Seerat Shahbaz (Director), Mufzalah Saleem (works remote),
-- Ghufaar Gard (always present) to drm.attendance_auto_present.
-- Rollback: attendance-auto-present-add-20261228b.rollback.sql
BEGIN;
INSERT INTO drm.attendance_auto_present (user_id, reason) VALUES
  ('6523d55e-d291-42e2-b821-e5d344dcefd4', 'Director'),
  ('8eaca3e5-84cb-4f9a-9610-da31cb3ec428', 'Works remote'),
  ('c6058a77-ec9e-424f-a627-c6a5914fdd5e', 'Guard - always present')
ON CONFLICT (user_id) DO NOTHING;
COMMIT;
