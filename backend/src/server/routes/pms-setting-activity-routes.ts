// PMS Setting for department managers (old DRM pms-setting.php "List of Project Activity").
//
//   GET /api/pms/setting/activity   read-only
//
// Old rule: webxl_project_status rows with mag_verify = 1 whose project name (webxl_create_project.project)
// is one of the user's department's services (webxl_quotation_services.dep_id = the role's department).
// Department = the active role's department (Product Posting, D&D, SEO/SMM, Software, …).
// Plus projects a manager approved in the new app (project document APPROVED, or the workflow moved
// past verification), newest approval first.
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { departmentCandidatesForRole } from "@shared/project-department-variants";

export function registerPmsSettingActivityRoutes(app: Express) {
  app.get("/api/pms/setting/activity", async (req: Request, res: Response) => {
    try {
      const u = req.user as any;
      if (!u) return res.status(401).json({ error: "Not authenticated" });
      const role = String(u.activeRoleId || u.roleId || u.role || "").toLowerCase();
      const dept = (await pool.query("SELECT department FROM drm.users WHERE id = $1", [u.userId])).rows[0]?.department || "";
      const candidates = departmentCandidatesForRole(role, dept).map((c) => String(c).trim().toLowerCase());
      if (candidates.length === 0) return res.json({ items: [] });

      const { rows } = await pool.query(
        `WITH dep AS (
           SELECT d._legacy_pk AS id FROM legacy_archive.webxl_department d
            WHERE d._source_table = 'webxl_department'
              AND (d._legacy_pk = ANY($1::text[]) OR lower(btrim(d.name)) = ANY($1::text[]))
         ),
         svc AS (
           SELECT DISTINCT lower(btrim(q.name)) AS n FROM legacy_archive.webxl_quotation_services q
            WHERE q._source_table = 'webxl_quotation_services' AND q.dep_id IN (SELECT id FROM dep)
              AND btrim(coalesce(q.name, '')) <> ''
         ),
         legacy AS (
         SELECT s._legacy_pk AS id, s.pro_id AS "legacyProId", s.com_id AS "comId",
                coalesce(nullif(btrim(c.cname), ''), '-') AS company,
                coalesce(nullif(btrim(usr.name), ''), '-') AS person,
                btrim(p.project) AS project,
                coalesce(nullif(btrim(s.status), ''), '-') AS status,
                migration_meta.mig_ts(s.pro_update) AS "docUpload",
                migration_meta.mig_ts(s.vfy_date) AS "depApproved",
                pm.modern_id AS "projectId"
           FROM legacy_archive.webxl_project_status s
           JOIN legacy_archive.webxl_create_project p
             ON p._source_table = 'webxl_create_project' AND p.pro_id = s.pro_id
           LEFT JOIN legacy_archive.webxl_company c ON c._source_table = 'webxl_company' AND c._legacy_pk = s.com_id
           LEFT JOIN legacy_archive.webxl_user usr ON usr._source_table = 'webxl_user' AND usr._legacy_pk = btrim(p.user_id)
           LEFT JOIN migration_meta.migration_legacy_ids pm
             ON pm.entity_type = 'create_project_row' AND pm.legacy_table = 'webxl_create_project'
            AND pm.legacy_id = s.pro_id AND pm.modern_table = 'projects'
          WHERE s._source_table = 'webxl_project_status' AND btrim(s.mag_verify) = '1'
            AND lower(btrim(p.project)) IN (SELECT n FROM svc)
         ),
         -- New app: approved by the department manager (document APPROVED or the workflow past
         -- verification), for this department's services or department_type.
         approvals AS (
           SELECT pd.project_id, max(coalesce(pd.updated_at, pd.created_at)) AS approved_at,
                  min(pd.created_at) AS uploaded_at
             FROM drm.project_documents pd WHERE pd.status = 'APPROVED' GROUP BY pd.project_id
           UNION ALL
           SELECT wf.project_id, wf.updated_at, NULL
             FROM drm.product_posting_workflows wf
            WHERE wf.current_phase IN ('VERIFICATION_COMPLETE', 'PROJECT_OVERVIEW', 'RUNNING_PROJECT')
              AND EXISTS (SELECT 1 FROM drm.project_documents d WHERE d.project_id = wf.project_id AND d.status = 'APPROVED')
         ),
         modern AS (
           SELECT 'new-' || p.id::text AS id,
                  COALESCE(lm.legacy_id,
                           (SELECT lx.legacy_id FROM migration_meta.migration_legacy_ids lx
                             WHERE lx.modern_table = 'projects' AND lx.modern_id = p.id::text LIMIT 1),
                           NULLIF(p.project_number, '')) AS "legacyProId",
                  NULL::text AS "comId",
                  COALESCE(c.company_name, inv.company_name, p.name, '-') AS company,
                  COALESCE(ou.full_name, ou.name, '-') AS person,
                  COALESCE(NULLIF(inv.project_name, ''), p.name) AS project,
                  CASE WHEN EXISTS (SELECT 1 FROM drm.tasks t WHERE t.project_id = p.id AND coalesce(t.is_deleted, false) = false)
                       THEN 'Start Work' ELSE 'Verified' END AS status,
                  min(a.uploaded_at) AS "docUpload",
                  max(a.approved_at) AS "depApproved",
                  p.id::text AS "projectId"
             FROM approvals a
             JOIN drm.projects p ON p.id = a.project_id AND coalesce(p.is_deleted, false) = false
             LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
             LEFT JOIN drm.customers c ON c.id = COALESCE(p.customer_id, inv.customer_id)
             LEFT JOIN drm.users ou ON ou.id = COALESCE(c.owner_user_id, p.owner_user_id)
             LEFT JOIN migration_meta.migration_legacy_ids lm
               ON lm.modern_table = 'projects' AND lm.modern_id = p.id::text AND lm.entity_type = 'create_project_row'
            WHERE lower(btrim(COALESCE(NULLIF(inv.project_name, ''), p.name, ''))) IN (SELECT n FROM svc)
               OR lower(btrim(coalesce(p.department_type, ''))) = ANY($1::text[])
            GROUP BY p.id, lm.legacy_id, p.project_number, c.company_name, inv.company_name, p.name,
                     ou.full_name, ou.name, inv.project_name
         )
         SELECT * FROM (
         SELECT * FROM modern m
          WHERE NOT EXISTS (SELECT 1 FROM legacy l WHERE l."projectId" = m."projectId")
         UNION ALL
         SELECT * FROM legacy
         ) u
         -- most recently approved on top
         ORDER BY "depApproved" DESC NULLS LAST, "docUpload" DESC NULLS LAST,
                  CASE WHEN "legacyProId" ~ '^[0-9]+$' THEN "legacyProId"::bigint END DESC NULLS LAST`,
        [candidates],
      );
      res.json({ items: rows });
    } catch (error) {
      console.error("Error fetching PMS setting activity:", error);
      res.status(500).json({ error: "Failed to fetch project activity" });
    }
  });
}
