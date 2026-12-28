BEGIN;
DELETE FROM drm.attendance_auto_present WHERE user_id IN
  ('6523d55e-d291-42e2-b821-e5d344dcefd4', '8eaca3e5-84cb-4f9a-9610-da31cb3ec428', 'c6058a77-ec9e-424f-a627-c6a5914fdd5e');
COMMIT;
