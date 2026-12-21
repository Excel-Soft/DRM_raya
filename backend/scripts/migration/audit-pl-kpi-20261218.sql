-- 2026-12-18: Audit Reports "Profit & Loss KPI" (per person).
--   audit_kpi_targets      quarterly targets per person from the management sheet
--                          "Q3_AB_Performance_Master_Sheet_2026-27_v8.xlsx" (Staff + Service Performance).
--                          NC target in the report comes from the DRM Target System when set; the
--                          sheet's NC/VM/VAS/RC targets fill the rest and are shown for comparison.
--   audit_kpi_rebates      company share (%) of an AB package sale (Alibaba rebate), set by admin.
--   audit_report_employee_roles  primary role of a person (attendance ID) for the report.
-- Additive only. Rollback: audit-pl-kpi-20261218.rollback.sql
BEGIN;
SET LOCAL statement_timeout = '15s';
CREATE TABLE IF NOT EXISTS drm.audit_kpi_targets (
  period_start   date NOT NULL,
  excel_name     text NOT NULL,
  kind           text NOT NULL DEFAULT 'sales',
  team           text NULL,
  nc_target      numeric NULL,
  vm_target      numeric NULL,
  vas_target     numeric NULL,
  rc1_target     numeric NULL,
  rcn_target     numeric NULL,
  attendance_id  text NULL,
  updated_by     uuid NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (period_start, excel_name, kind)
);
INSERT INTO drm.audit_kpi_targets (period_start, excel_name, kind, team, nc_target, vm_target, vas_target, rc1_target, rcn_target, attendance_id)
VALUES ('2026-10-01','Rehman Faisal','sales','Sir Shahbaz/Kashif',15.0,3.0,800000.0,NULL,NULL,NULL),
  ('2026-10-01','Waqas Ahmed','sales','Sir Shahbaz/Kashif',15.0,3.0,800000.0,NULL,NULL,NULL),
  ('2026-10-01','m.Salman','sales','Sir Shahbaz/Kashif',15.0,3.0,800000.0,NULL,NULL,NULL),
  ('2026-10-01','Saim Tariq','sales','Sir Shahbaz/Kashif',15.0,3.0,800000.0,NULL,NULL,NULL),
  ('2026-10-01','Zohaib Nisar Ahmad','sales','Sir Shahbaz/Kashif',15.0,3.0,800000.0,NULL,NULL,NULL),
  ('2026-10-01','M. Arslan Janjua','sales','Sir Shahbaz/Kashif',15.0,3.0,800000.0,NULL,NULL,NULL),
  ('2026-10-01','Ghazanfar Ali','sales','Sir Shahbaz/Kashif',6.0,3.0,1200000.0,NULL,NULL,NULL),
  ('2026-10-01','Jibran','sales','Sir Shahbaz/Kashif',6.0,3.0,800000.0,NULL,NULL,NULL),
  ('2026-10-01','Muhammad Uzair','sales','Masood Abbas',6.0,0,120000.0,NULL,NULL,NULL),
  ('2026-10-01','Abu Baker Saeed Upal','sales','Masood Abbas',6.0,0,120000.0,NULL,NULL,NULL),
  ('2026-10-01','Muhammad Umair','sales','Masood Abbas',8.0,1.0,120000.0,NULL,NULL,NULL),
  ('2026-10-01','Rohina Munir','sales','Usman Sb',15.0,3.0,600000.0,NULL,NULL,NULL),
  ('2026-10-01','Zill E Huma','sales','Usman Sb',12.0,3.0,450000.0,NULL,NULL,NULL),
  ('2026-10-01','Khadija jamil','sales','Usman Sb',11.0,1.0,300000.0,NULL,NULL,NULL),
  ('2026-10-01','Warda Akhtar','sales','Usman Sb',9.0,0,300000.0,NULL,NULL,NULL),
  ('2026-10-01','Hareem Tariq','sales','Usman Sb',9.0,0,300000.0,NULL,NULL,NULL),
  ('2026-10-01','Sarosh Farid','sales','Usman Sb',9.0,0,300000.0,NULL,NULL,NULL),
  ('2026-10-01','Maira Butt','sales','Usman Sb',9.0,0,300000.0,NULL,NULL,NULL),
  ('2026-10-01','Fareha','sales','Usman Sb',9.0,0,300000.0,NULL,NULL,NULL),
  ('2026-10-01','Hafsa Naseer','sales','Usman Sb',9.0,0,300000.0,NULL,NULL,NULL),
  ('2026-10-01','Atia Rani','sales','Usman Sb',9.0,0,300000.0,NULL,NULL,NULL),
  ('2026-10-01','Faiza Khalid','sales','Service Dept \ Usman Sb',5.0,1.0,450000.0,NULL,NULL,NULL),
  ('2026-10-01','Fatima Zubair','sales','Usman Sb',6.0,0,100000.0,NULL,NULL,NULL),
  ('2026-10-01','Hifsa Abid','sales','Usman Sb',6.0,0,150000.0,NULL,NULL,NULL),
  ('2026-10-01','Simran Hina','sales','Usman Sb',6.0,0,150000.0,NULL,NULL,NULL),
  ('2026-10-01','Amina Naseer','sales','Usman Sb',6.0,0,150000.0,NULL,NULL,NULL),
  ('2026-10-01','Makhdoma','sales','Usman Sb',6.0,0,150000.0,NULL,NULL,NULL),
  ('2026-10-01','Mehwish','sales','Usman Sb',3.0,0,150000.0,NULL,NULL,NULL),
  ('2026-10-01','Amina Saleem','sales','Usman Sb',3.0,0,150000.0,NULL,NULL,NULL),
  ('2026-10-01','Muhammad Shehroze Sarwar','sales','Usman Sb',3.0,0,150000.0,NULL,NULL,NULL),
  ('2026-10-01','Tahir Mehmood Bhatti','sales','Sir Shahbaz/Kashif',15.0,3.0,450000.0,NULL,NULL,NULL),
  ('2026-10-01','Mehreena Moeed','sales','Service Dept \ Usman Sb',3.0,0,0,NULL,NULL,NULL),
  ('2026-10-01','Kainat','sales','Junaid',3.0,0,100000.0,NULL,NULL,NULL),
  ('2026-10-01','Sadaf Umar','sales','Usman Sb',3.0,0,150000.0,NULL,NULL,NULL),
  ('2026-10-01','Usama Khalid','sales','Masood Abbas',3.0,0,0,NULL,NULL,NULL),
  ('2026-10-01','Muhammad Jawad','sales','Masood Abbas',6.0,0,90000.0,NULL,NULL,NULL),
  ('2026-10-01','Muhammad Arslan Nadeem','sales','Usman Sb',3.0,0,0,NULL,NULL,NULL),
  ('2026-10-01','Hussnain Khalil','sales','Service Dept \ Usman Sb',0,0,0,NULL,NULL,NULL),
  ('2026-10-01','Hina Arij','sales','Service Dept \ Usman Sb',0,0,0,NULL,NULL,NULL),
  ('2026-10-01','Sajawal','sales','Service Dept \ Usman Sb',0,0,0,NULL,NULL,NULL),
  ('2026-10-01','Izhaq Ravis','sales','Service Dept \ Usman Sb',0,0,0,NULL,NULL,NULL),
  ('2026-10-01','Hifza','sales','Usman Sb',8.0,1.0,300000.0,NULL,NULL,NULL),
  ('2026-10-01','ASIF JAHANGEER','sales','Masood Abbas',0,0,300000.0,NULL,NULL,NULL),
  ('2026-10-01','Amir Ishaq','sales','Masood Abbas',0,0,300000.0,NULL,NULL,NULL),
  ('2026-10-01','Amina BiBi','sales','',0,0,0,NULL,NULL,NULL),
  ('2026-10-01','M Sajawal','sales','',0,0,0,NULL,NULL,NULL),
  ('2026-10-01','Usman Anwar Mirza','sales','',0,0,0,NULL,NULL,NULL),
  ('2026-10-01','Hafiz Akhtar Ali','sales','',0,0,0,NULL,NULL,NULL),
  ('2026-10-01','Ayesha Rashid','sales','',0,0,0,NULL,NULL,NULL),
  ('2026-10-01','Zarish Mubeen','sales','',0,0,0,NULL,NULL,NULL),
  ('2026-10-01','Jannat Fatima','sales','Junaid',0,0,100000.0,NULL,NULL,NULL),
  ('2026-10-01','Jibran Razzaq','sales','',0,0,0,NULL,NULL,NULL),
  ('2026-10-01','Sundas Nabi Ahmed','sales','',0,0,0,NULL,NULL,NULL),
  ('2026-10-01','Abdul Qadir','sales','',0,0,0,NULL,NULL,NULL),
  ('2026-10-01','Junaid Sahib','sales','',0,0,200000.0,NULL,NULL,NULL),
  ('2026-10-01','Faiza Khalid','service','Sialkot',NULL,2.0,150000.0,1.0,20.0,NULL),
  ('2026-10-01','Hina Arij','service','Sialkot',NULL,2.0,150000.0,11.0,10.0,NULL),
  ('2026-10-01','Mehreena Moeed','service','Sialkot',NULL,2.0,150000.0,22.0,14.0,NULL),
  ('2026-10-01','Izhaq Ravis','service','Sialkot',NULL,2.0,150000.0,0,17.0,NULL),
  ('2026-10-01','Hussnain Khalil','service','Sialkot',NULL,2.0,150000.0,6.0,17.0,NULL),
  ('2026-10-01','Arsalan Nadeem','service','',NULL,2.0,150000.0,11.0,25.0,NULL),
  ('2026-10-01','Sajawal','service','Sialkot',NULL,2.0,150000.0,31.0,3.0,NULL),
  ('2026-10-01','Furqan Tahir','service','Sialkot',NULL,2.0,150000.0,44.0,1.0,NULL),
  ('2026-10-01','Ume Arooba','service','Sialkot',NULL,0,150000.0,1.0,0,NULL),
  ('2026-10-01','Aqsa Gul','service','Sialkot',NULL,2.0,150000.0,16.0,2.0,NULL),
  ('2026-10-01','Amina','service','Sialkot',NULL,0,150000.0,0,0,NULL)
ON CONFLICT (period_start, excel_name, kind) DO NOTHING;
-- Attendance ID by exact name (one person only; ambiguous names stay unmatched for the admin).
UPDATE drm.audit_kpi_targets t SET attendance_id = m.att
  FROM (SELECT lower(regexp_replace(btrim(full_name), '\s+', ' ', 'g')) AS n, min(btrim(attendance_id)) AS att
          FROM drm.users
         WHERE nullif(btrim(attendance_id), '') IS NOT NULL AND btrim(attendance_id) NOT IN ('0', '-')
         GROUP BY 1 HAVING count(DISTINCT btrim(attendance_id)) = 1) m
 WHERE t.attendance_id IS NULL AND m.n = lower(regexp_replace(btrim(t.excel_name), '\s+', ' ', 'g'));

CREATE TABLE IF NOT EXISTS drm.audit_kpi_rebates (
  package_pattern text PRIMARY KEY,
  rebate_pct      numeric NULL,
  updated_by      uuid NULL,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
INSERT INTO drm.audit_kpi_rebates (package_pattern) VALUES
  ('*'), ('Basic'), ('Basic Plus'), ('GGS Pro'), ('GGS Digital'), ('Verified Supplier Package'),
  ('DigiSME Plus package'), ('DigiSME Basic package')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS drm.audit_report_employee_roles (
  attendance_id text PRIMARY KEY,
  primary_role  text NOT NULL,
  updated_by    uuid NULL,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
COMMIT;
-- Names written differently in the sheet (checked by hand on 2026-12-18; active account only).
UPDATE drm.audit_kpi_targets t SET attendance_id = v.att
  FROM (VALUES ('Amina BiBi','424'),('Jibran','125'),('Sajawal','1106'),('Ume Arooba','367')) v(n, att)
 WHERE t.attendance_id IS NULL AND t.excel_name = v.n;
-- Share (%) of a VAS invoice credited to the seller in the report; the delivering department keeps the rest.
INSERT INTO drm.audit_kpi_rebates (package_pattern, rebate_pct) VALUES ('#vas_seller_share', 30) ON CONFLICT DO NOTHING;
