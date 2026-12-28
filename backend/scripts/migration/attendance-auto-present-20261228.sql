-- 2026-12-28 (user-approved): people who never punch (CEO, Director, home / salary-distribution staff)
-- are marked Present every working day by the daily attendance processing. Additive only.
-- Rollback: attendance-auto-present-20261228.rollback.sql
BEGIN;
SET LOCAL statement_timeout = '60s';
CREATE TABLE IF NOT EXISTS drm.attendance_auto_present (
  user_id     uuid PRIMARY KEY REFERENCES drm.users(id),
  reason      text NULL,
  created_by  uuid NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO drm.attendance_auto_present (user_id, reason)
SELECT u.id, CASE WHEN btrim(u.attendance_id) = '102' THEN 'CEO'
                  WHEN btrim(u.attendance_id) = '103' THEN 'Director'
                  ELSE 'Home / salary distribution staff' END
  FROM drm.users u
 WHERE u.id IN (
   'b39609d3-6d27-450b-b359-431003775b17', -- M. Shahbaz
   '4ef15bda-6f1d-4333-9ef2-4576457d123a', -- Rubina
   '10bd6670-2774-4994-bafe-bb223fe5755d', '841b3e39-c987-46c9-ab99-1eb07079aa96', '0440682a-094b-41ce-a459-afc25a4d2a5a',
   '9b3e66b3-cb77-4ac3-994a-3f1e9dbefcb1', '7c97929a-b226-4ea3-b887-69f08671c30d', '29c91c7e-0f8d-435a-b4e6-477639290db1',
   '8db56696-e3cc-4bfa-95ee-ce3ac559ca52', 'c145b4ba-5c55-430a-bd05-808f7e4b406c', '8d6db70e-9356-4b53-9ab9-4fc2d0ba32b4',
   '78eb965a-7d35-476c-818c-6c18529ac277', '84f9f23d-4e5b-4eed-b401-6a279c5ba066', 'e34cd788-a33a-4db1-80fc-adc338811b44',
   '038cc00d-3267-4b12-b854-09b388ac9f21', 'ef90ddda-9acb-4daa-85d6-c6becfc24786', 'a97b6c9b-e214-4ed2-ac43-b510163045cd')
ON CONFLICT (user_id) DO NOTHING;
COMMIT;
