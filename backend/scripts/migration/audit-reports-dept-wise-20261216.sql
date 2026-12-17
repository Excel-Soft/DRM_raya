-- Audit Reports: Dept. Wise Performance (admin only). Additive; rollback in
-- audit-reports-dept-wise-20261216.rollback.sql. Seeded from
-- "Dept. Wise Performance - Jan-Jun 2026.xlsx" (Emp. List + Administrative Expenses Details).
SET lock_timeout = '5s';
SET statement_timeout = '60s';
BEGIN;

CREATE TABLE drm.audit_report_departments (
  name text PRIMARY KEY,
  sort_order integer NOT NULL DEFAULT 0,
  office_share boolean NOT NULL DEFAULT true,        -- charged a share of admin expenses
  vas_revenue boolean NOT NULL DEFAULT false,        -- team's own paid invoices count as revenue (VAS)
  sales_metrics boolean NOT NULL DEFAULT false,      -- NC / extra discount columns (GM sellers)
  project_departments text[] NOT NULL DEFAULT '{}',  -- service_subservices.project_department codes -> Invoice Earned
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE drm.audit_report_employee_departments (
  attendance_id text PRIMARY KEY,
  department text NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- category: 'ADMIN' (shared office expense), 'EXCLUDE', or a department name (that department's own cost)
CREATE TABLE drm.audit_report_expense_heads (
  account_head_id text PRIMARY KEY,
  category text NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO drm.audit_report_departments (name, sort_order, office_share, vas_revenue, sales_metrics, project_departments) VALUES
  ('Sales Dept.', 1, true, true, true, ARRAY[]::text[]),
  ('Customer Service - AB', 2, true, true, true, ARRAY[]::text[]),
  ('Posting Dept.', 3, true, false, false, ARRAY['LEGACY-9']::text[]),
  ('D & D Dept.', 4, true, false, false, ARRAY['LEGACY-10']::text[]),
  ('Software Development', 5, true, false, false, ARRAY['AI']::text[]),
  ('Marketing Dept.', 6, true, false, false, ARRAY['LEGACY-8']::text[]),
  ('IT Dept.', 7, true, false, false, ARRAY['LEGACY-13']::text[]),
  ('WELC', 8, true, false, false, ARRAY['LEGACY-17']::text[]),
  ('Customer Service - VATs', 9, true, true, false, ARRAY[]::text[]),
  ('Lead Department/Customer Care', 10, true, false, false, ARRAY[]::text[]),
  ('QA Department', 11, true, false, false, ARRAY[]::text[]),
  ('Accounts', 12, true, false, false, ARRAY[]::text[]),
  ('HR', 13, true, false, false, ARRAY[]::text[]),
  ('Top Management', 14, true, false, false, ARRAY[]::text[]),
  ('Trade Assurance Dept.', 15, true, false, false, ARRAY[]::text[]),
  ('Networking', 16, true, false, false, ARRAY[]::text[]),
  ('Office Receptionist', 17, true, false, false, ARRAY[]::text[]),
  ('Office Support', 18, true, false, false, ARRAY[]::text[]),
  ('Home', 19, false, false, false, ARRAY[]::text[]);

INSERT INTO drm.audit_report_employee_departments (attendance_id, department) VALUES
  ('102', 'Top Management'),
  ('103', 'Top Management'),
  ('104', 'Sales Dept.'),
  ('105', 'Sales Dept.'),
  ('106', 'Sales Dept.'),
  ('107', 'D & D Dept.'),
  ('108', 'Customer Service - AB'),
  ('109', 'D & D Dept.'),
  ('112', 'IT Dept.'),
  ('116', 'Home'),
  ('124', 'Sales Dept.'),
  ('125', 'D & D Dept.'),
  ('129', 'QA Department'),
  ('131', 'Sales Dept.'),
  ('133', 'D & D Dept.'),
  ('134', 'Office Support'),
  ('137', 'Home'),
  ('138', 'Sales Dept.'),
  ('139', 'Home'),
  ('141', 'Sales Dept.'),
  ('145', 'Home'),
  ('159', 'D & D Dept.'),
  ('166', 'Customer Service - AB'),
  ('168', 'D & D Dept.'),
  ('179', 'Sales Dept.'),
  ('181', 'Home'),
  ('207', 'Posting Dept.'),
  ('212', 'Customer Service - AB'),
  ('221', 'Sales Dept.'),
  ('260', 'Posting Dept.'),
  ('262', 'IT Dept.'),
  ('271', 'Top Management'),
  ('275', 'Sales Dept.'),
  ('287', 'Software Development'),
  ('293', 'Posting Dept.'),
  ('295', 'Customer Service - AB'),
  ('298', 'Posting Dept.'),
  ('299', 'Posting Dept.'),
  ('300', 'Posting Dept.'),
  ('314', 'Customer Service - AB'),
  ('319', 'Office Receptionist'),
  ('333', 'Posting Dept.'),
  ('334', 'Sales Dept.'),
  ('342', 'Posting Dept.'),
  ('345', 'IT Dept.'),
  ('346', 'Sales Dept.'),
  ('347', 'Posting Dept.'),
  ('349', 'Sales Dept.'),
  ('351', 'Sales Dept.'),
  ('352', 'Sales Dept.'),
  ('356', 'Sales Dept.'),
  ('357', 'Sales Dept.'),
  ('360', 'Customer Service - AB'),
  ('364', 'Lead Department/Customer Care'),
  ('367', 'Customer Service - AB'),
  ('368', 'Posting Dept.'),
  ('369', 'Posting Dept.'),
  ('373', 'WELC'),
  ('379', 'Posting Dept.'),
  ('383', 'Posting Dept.'),
  ('384', 'Posting Dept.'),
  ('390', 'Sales Dept.'),
  ('392', 'Posting Dept.'),
  ('395', 'Posting Dept.'),
  ('398', 'Office Support'),
  ('400', 'D & D Dept.'),
  ('402', 'Posting Dept.'),
  ('403', 'Posting Dept.'),
  ('405', 'Sales Dept.'),
  ('406', 'Posting Dept.'),
  ('407', 'Posting Dept.'),
  ('408', 'Sales Dept.'),
  ('409', 'IT Dept.'),
  ('410', 'Sales Dept.'),
  ('411', 'Sales Dept.'),
  ('416', 'Sales Dept.'),
  ('420', 'WELC'),
  ('422', 'Customer Service - AB'),
  ('423', 'Office Receptionist'),
  ('424', 'Sales Dept.'),
  ('425', 'Sales Dept.'),
  ('426', 'Trade Assurance Dept.'),
  ('427', 'Sales Dept.'),
  ('428', 'Office Receptionist'),
  ('431', 'Office Receptionist'),
  ('501', 'Home'),
  ('502', 'Home'),
  ('503', 'Home'),
  ('504', 'Home'),
  ('505', 'Home'),
  ('506', 'Home'),
  ('507', 'Home'),
  ('508', 'Home'),
  ('1001', 'Marketing Dept.'),
  ('1007', 'Accounts'),
  ('1011', 'D & D Dept.'),
  ('1021', 'D & D Dept.'),
  ('1027', 'D & D Dept.'),
  ('1030', 'Customer Service - AB'),
  ('1036', 'D & D Dept.'),
  ('1040', 'Accounts'),
  ('1041', 'Posting Dept.'),
  ('1049', 'D & D Dept.'),
  ('1051', 'Accounts'),
  ('1064', 'Office Support'),
  ('1067', 'D & D Dept.'),
  ('1075', 'D & D Dept.'),
  ('1083', 'D & D Dept.'),
  ('1084', 'Software Development'),
  ('1093', 'D & D Dept.'),
  ('1099', 'D & D Dept.'),
  ('1101', 'D & D Dept.'),
  ('1106', 'Customer Service - AB'),
  ('1116', 'Accounts'),
  ('1118', 'D & D Dept.'),
  ('1120', 'Lead Department/Customer Care'),
  ('1123', 'Trade Assurance Dept.'),
  ('1128', 'D & D Dept.'),
  ('1130', 'Posting Dept.'),
  ('1138', 'Sales Dept.'),
  ('1139', 'Posting Dept.'),
  ('1140', 'Posting Dept.'),
  ('1141', 'Lead Department/Customer Care'),
  ('1144', 'Marketing Dept.'),
  ('1159', 'D & D Dept.'),
  ('1160', 'D & D Dept.'),
  ('1164', 'Office Support'),
  ('1171', 'Networking'),
  ('1172', 'WELC'),
  ('1180', 'Customer Service - AB'),
  ('1189', 'D & D Dept.'),
  ('1201', 'Office Support'),
  ('1206', 'D & D Dept.'),
  ('1208', 'Sales Dept.'),
  ('1211', 'D & D Dept.'),
  ('5002', 'Customer Service - AB'),
  ('5003', 'Marketing Dept.'),
  ('5004', 'Marketing Dept.'),
  ('5005', 'Office Support'),
  ('5019', 'Marketing Dept.'),
  ('5022', 'HR'),
  ('5034', 'Software Development'),
  ('5039', 'Sales Dept.'),
  ('5050', 'Sales Dept.'),
  ('5055', 'Sales Dept.'),
  ('5056', 'Software Development'),
  ('5062', 'Customer Service - VATs'),
  ('5063', 'Office Support'),
  ('5064', 'Customer Service - VATs'),
  ('5066', 'Sales Dept.'),
  ('5068', 'Software Development'),
  ('5069', 'Top Management'),
  ('5070', 'Top Management'),
  ('5078', 'Sales Dept.'),
  ('5086', 'Software Development'),
  ('5087', 'Customer Service - VATs'),
  ('5088', 'Software Development'),
  ('5090', 'Software Development'),
  ('5092', 'Networking'),
  ('5095', 'Software Development'),
  ('5096', 'Software Development'),
  ('5098', 'Software Development'),
  ('5099', 'Software Development'),
  ('5100', 'Software Development'),
  ('5101', 'Software Development'),
  ('5104', 'Software Development'),
  ('5105', 'Software Development'),
  ('5107', 'Marketing Dept.'),
  ('5108', 'Marketing Dept.'),
  ('5109', 'Customer Service - VATs'),
  ('5110', 'Software Development'),
  ('5111', 'Software Development'),
  ('5112', 'Software Development'),
  ('5113', 'Software Development'),
  ('5114', 'Software Development'),
  ('5115', 'Software Development'),
  ('5116', 'Software Development'),
  ('5117', 'Customer Service - VATs'),
  ('5119', 'Software Development'),
  ('5120', 'Software Development'),
  ('5121', 'Software Development'),
  ('5122', 'Customer Service - VATs'),
  ('5123', 'Sales Dept.'),
  ('5124', 'Software Development'),
  ('5125', 'Software Development'),
  ('5126', 'Software Development'),
  ('5128', 'Software Development'),
  ('5129', 'Software Development'),
  ('6007', 'HR'),
  ('20000', 'Office Support'),
  ('5130', 'Sales Dept.'),
  ('5131', 'Sales Dept.'),
  ('5132', 'Sales Dept.'),
  ('5133', 'Sales Dept.'),
  ('5134', 'Sales Dept.'),
  ('5143', 'Marketing Dept.'),
  ('5144', 'Marketing Dept.');

INSERT INTO drm.audit_report_expense_heads (account_head_id, category) VALUES
  ('4eec1b50-c339-47ac-a9f0-7225b734ebe0', 'Software Development'),  -- 30601-2
  ('21fb682b-5c07-4ed3-80e3-8da1d2429f91', 'Marketing Dept.'),  -- 30202-1
  ('9a47b21d-2500-483d-8563-b79ea6de12a4', 'ADMIN'),  -- 30401-1
  ('74ad40e7-ec64-4817-ac8e-703bade7f6b5', 'ADMIN'),  -- 30102-1
  ('a0ccc176-8b86-414f-8d4f-90286ea00ee3', 'ADMIN'),  -- 30204-1
  ('ab4e25fa-bec9-4b94-b27b-ef6b6c9c49d2', 'EXCLUDE'),  -- 30115-1
  ('191cdc93-e893-442b-b727-a4b75760fe88', 'ADMIN'),  -- 30305-1
  ('1d1d6b2a-2b2c-4ebf-ad02-41af64662757', 'ADMIN'),  -- 30301-1
  ('3d741876-38a7-4099-b543-9de700b96ba7', 'ADMIN'),  -- 30102-2
  ('ad8bbe4d-67a5-407d-a7b7-a36b6570a130', 'ADMIN'),  -- 30302-1
  ('00c7deef-0189-4af2-aa05-bf8390cd352a', 'ADMIN'),  -- 30104-1
  ('1972eb0b-4e2d-4f68-b30f-de1e7bac6401', 'ADMIN'),  -- 30103-1
  ('8a2588c8-0877-41f1-bd2a-4e18b3f9a2df', 'ADMIN'),  -- 30108-2
  ('2937b45f-d5ef-4f02-8ddc-613a607c15f1', 'ADMIN'),  -- 30404-1
  ('08c8bd03-ddd1-4954-a2a8-b2726f92dee2', 'ADMIN'),  -- 30110-2
  ('a7988315-ca35-4d4f-9ebc-208b9c17d8cd', 'ADMIN'),  -- 30402-1
  ('54b9c681-69f7-4af5-b202-3aea334f3617', 'ADMIN'),  -- 30110-1
  ('8072f0ce-985f-4707-a1cc-d0344284a086', 'ADMIN'),  -- 30205-1
  ('e5d99cf3-fe73-4373-888e-9bfe1474b90f', 'ADMIN'),  -- 30101-1
  ('b4c8caa9-a4ad-40ff-a026-7f294e2008cd', 'ADMIN'),  -- 30101-2
  ('25f65cd9-0014-43ef-9ecc-fbe13f6687e9', 'ADMIN'),  -- 30101-3
  ('fad8eb94-66cb-4222-b2c7-16c8cf8275ac', 'ADMIN'),  -- 30112-1
  ('2a3e16bb-682a-4ab2-b86c-551a9b09d2f4', 'ADMIN'),  -- 30701-1
  ('ccdd4ce7-b927-4b1b-ab49-8fcb8411d76d', 'ADMIN'),  -- 30111-1
  ('0b16d473-43e6-43b0-aef5-c2d1594f6809', 'ADMIN'),  -- 30304-1
  ('685c0aa9-5ab3-41ad-9ced-808a8a39fe64', 'ADMIN'),  -- 30103-2
  ('cda55e5f-5cd8-4a12-b469-b4bdbb6cea5c', 'ADMIN'),  -- 30403-1
  ('f7f316bc-d38e-4156-a881-80b6212da4da', 'EXCLUDE'),  -- 30508-2
  ('01b72493-d622-43f0-bb15-c53d879d5eb1', 'ADMIN'),  -- 30105-1
  ('b5fb9d9e-a9ed-4ed6-aead-d03344de8472', 'ADMIN'),  -- 30203-1
  ('66f033c2-2230-431d-b019-41c90a612d92', 'ADMIN'),  -- 30110-3
  ('fa3b3711-dfab-4b6a-bc13-8f2ba52fefbc', 'ADMIN'),  -- 30113-1
  ('6ec09be9-1316-45d6-b528-3d0cec1f8d10', 'IT Dept.'),  -- 30602-1
  ('7bc8d508-2c21-4340-ba2e-3443e2775bca', 'ADMIN'),  -- 30203-2
  ('365981c6-06fa-4563-8c6f-e9658cf87913', 'ADMIN'),  -- 30802-2
  ('d2d25660-9f43-44c5-be9a-ea9f9f11f40f', 'ADMIN'),  -- 30501-1
  ('771f9025-9492-49a5-9e3f-636ed5c24a28', 'IT Dept.'),  -- 30604-1
  ('7d36d436-5f6f-483e-8cc5-582acbcb2da9', 'ADMIN'),  -- 30106-1
  ('1b5ba841-e4e9-463a-88a7-8c9bda421ef7', 'EXCLUDE'),  -- 30803-1
  ('65cf8bf2-288b-4c49-9d3f-8d41050625bf', 'ADMIN'),  -- 30804-1
  ('fbb039f6-3491-4ec9-8183-b1978b345b7d', 'ADMIN'),  -- 30114-1
  ('1ae125d6-9e85-4d0d-80e6-4e815bb04414', 'ADMIN'),  -- 30501-5
  ('bbdc5cb5-c3d0-42d1-a708-dfa5c9caa68f', 'ADMIN'),  -- 31001-1
  ('5010c046-20c1-475e-95b1-2a9fd9fed1d8', 'ADMIN'),  -- 30502-2
  ('5bdcbd54-766a-458b-8e9e-5371b85c7d6f', 'ADMIN'),  -- 30502-1
  ('9b1df83d-9560-4da1-8eae-20085c5d52d4', 'ADMIN'),  -- 30107-2
  ('c3a1797a-da9a-4688-997c-0857ca0f45c8', 'ADMIN'),  -- 30603-1
  ('f7146f2c-dfb4-4318-9e3e-31e19f91ad15', 'ADMIN');  -- 30303-1

COMMIT;
