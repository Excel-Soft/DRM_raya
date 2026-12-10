import { pool } from "../../db";
import { sqlDepartmentFamilyIn } from "@shared/project-department-variants";
import { DEFAULT_TTL_MS, withPpLegacyCache } from "./pp-legacy-cache";

const IT_PROJECT_SQL = sqlDepartmentFamilyIn("p.department_type", "it");

/**
 * Old DRM IT Manager → Pending Approvals: latest webxl_project_status row is
 * 'verify Data' with mag_verify = 0 (sales submitted, manager not verified).
 * Limited to projects created in the last 180 days (old DRM has ~500 stale
 * IT rows in this state). Projects that already have modern documents are
 * skipped — those are handled by the modern drm.project_documents flow.
 *
 * Old DRM has no IT verify/assign activity after 2021 (no mag_verify = 1,
 * no 'Start Work', no IT webxl_task_assign rows), so only the pending queue
 * is bridged from legacy data.
 */
export async function fetchLegacyItManagerPendingQueue(limit = 200) {
  return withPpLegacyCache(`it-pending-queue:${limit}`, DEFAULT_TTL_MS, async () => {
    const { rows } = await pool.query(
      `
      WITH itp AS MATERIALIZED (
        SELECT p.id, p.name, p.customer_id, p.created_at, p.created_by, btrim(m.legacy_id) AS pro_id
          FROM drm.projects p
          INNER JOIN migration_meta.migration_legacy_ids m
            ON m.modern_table = 'projects' AND m.modern_id = p.id::text
         WHERE coalesce(p.is_deleted, false) = false
           AND ${IT_PROJECT_SQL}
           AND p.created_at >= now() - interval '180 days'
           AND NOT EXISTS (SELECT 1 FROM drm.project_documents d WHERE d.project_id = p.id)
      ),
      arr AS MATERIALIZED (SELECT coalesce(array_agg(pro_id), '{}') AS a FROM itp),
      latest_ps AS MATERIALIZED (
        SELECT DISTINCT ON (btrim(ps.pro_id))
          btrim(ps.pro_id) AS pro_id,
          btrim(ps.status) AS status,
          btrim(coalesce(ps.mag_verify, '')) AS mag_verify,
          CASE
            WHEN btrim(ps.upload_doc) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' AND btrim(ps.upload_doc) NOT LIKE '0000-%'
            THEN btrim(ps.upload_doc)::timestamptz
            ELSE NULL
          END AS upload_at
        FROM legacy_archive.webxl_project_status ps, arr
        WHERE ps._source_table = 'webxl_project_status'
          AND btrim(ps.pro_id) = ANY(arr.a)
        ORDER BY btrim(ps.pro_id), ps._legacy_pk::bigint DESC NULLS LAST
      )
      SELECT itp.id AS project_id,
             itp.name AS project_name,
             COALESCE(c.company_name, itp.name) AS company_name,
             itp.pro_id AS project_number,
             itp.created_at,
             lp.upload_at,
             u.name AS sales_person
        FROM itp
        INNER JOIN latest_ps lp ON lp.pro_id = itp.pro_id
        LEFT JOIN drm.customers c ON c.id = itp.customer_id
        LEFT JOIN drm.users u ON u.id = itp.created_by
       WHERE lp.status = 'verify Data'
         AND lp.mag_verify IN ('0', '', 'no', 'No', 'NO')
       ORDER BY itp.created_at DESC NULLS LAST
       LIMIT $1
      `,
      [limit],
    );
    return rows.map((row: any) => ({
      projectId: row.project_id,
      project: row.project_name,
      company: row.company_name,
      projectNumber: row.project_number,
      salesPerson: row.sales_person || null,
      projectCreatedAt: row.created_at || null,
      uploadedAt: row.upload_at || null,
      documentId: null,
      documentUrl: null,
      documentStatus: null,
      documents: [],
      openTasks: 0,
      assigneeName: null,
      dueAt: null,
      legacyReadOnly: true,
      legacyStatus: "verify Data",
    }));
  });
}
