import { pool } from "../../db";
import { sqlDepartmentFamilyIn } from "@shared/project-department-variants";
import { DEFAULT_TTL_MS, withPpLegacyCache } from "./pp-legacy-cache";

const PP_PROJECT_SQL = sqlDepartmentFamilyIn("p.department_type", "product_posting");

/** Old webxl_task_links use qa_status, send_to_qa, verify, and qa_com — all must align with summary counts. */
export const LEGACY_LINK_IS_REJECTED_SQL = `(
  lower(btrim(coalesce(l.qa_status, ''))) IN ('reject', 'rejected', '0')
  OR lower(btrim(coalesce(l.verify, ''))) IN ('0', 'reject', 'rejected', 'no')
  OR nullif(btrim(coalesce(l.qa_com, '')), '') IS NOT NULL
)`;

/** Rejection must win over stale verify='Yes' when QA left qa_com (common in legacy data). */
export const LEGACY_LINK_STATUS_SQL = `
  CASE
    WHEN ${LEGACY_LINK_IS_REJECTED_SQL}
    THEN 'rejected'
    WHEN lower(btrim(coalesce(l.qa_status, ''))) IN ('approved', '1', 'yes')
    THEN 'approved'
    WHEN lower(btrim(coalesce(l.send_to_qa, ''))) IN ('1', 'yes') THEN 'pending_qa'
    ELSE 'unsent'
  END`;

/** Parse legacy MySQL datetime text (rejects 0000-00-00). */
const LEGACY_TS = (col: string) => `
  CASE
    WHEN btrim(${col}) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
     AND btrim(${col}) NOT LIKE '0000-%'
    THEN btrim(${col})::timestamptz
    ELSE NULL
  END`;

/** open_pp_assign only — Links for QA does not need latest_ps (saves a full status scan). */
const OPEN_PP_ASSIGN_CTE = `
  latest_pp_assign AS (
    SELECT DISTINCT ON (btrim(ta.pro_id), btrim(ta.user_id))
      btrim(ta.pro_id) AS pro_id,
      btrim(ta.user_id) AS user_id,
      lower(btrim(coalesce(ta.stauts, ''))) AS status,
      btrim(coalesce(ta.fy_status, '')) AS fy_status,
      btrim(coalesce(ta.qa_status, '')) AS qa_status,
      ${LEGACY_TS("ta.soft_task_due_date")} AS due_at,
      coalesce(
        ${LEGACY_TS("ta.last_update")},
        ${LEGACY_TS("ta.assign_date")}
      ) AS activity_at
    FROM legacy_archive.webxl_task_assign ta
    INNER JOIN legacy_archive.webxl_tasks_list tl
      ON trim(tl.id) = trim(ta.task_id) OR trim(tl._legacy_pk) = trim(ta.task_id)
    WHERE lower(btrim(coalesce(tl.department_id, ''))) LIKE 'product posting%'
    ORDER BY btrim(ta.pro_id), btrim(ta.user_id), ta._legacy_pk::bigint DESC
  ),
  open_pp_assign AS (
    SELECT pro_id, user_id, status, due_at, activity_at
    FROM latest_pp_assign la
    WHERE la.fy_status <> '1'
      AND la.status NOT IN ('end', 'completed', 'done', 'finish', 'finished', 'closed')
      AND NOT (
        la.status IN ('stop', 'panding', 'pending')
        AND la.qa_status = '1'
      )
  )`;

const LATEST_PP_ASSIGN_CTE = `${OPEN_PP_ASSIGN_CTE},
  latest_ps AS (
    SELECT DISTINCT ON (btrim(ps.pro_id))
      btrim(ps.pro_id) AS pro_id,
      btrim(ps.status) AS status,
      btrim(coalesce(ps.mag_verify, '')) AS mag_verify,
      NULLIF(btrim(ps.upload_doc), '') AS upload_doc,
      NULLIF(btrim(ps.pro_update), '') AS pro_update
    FROM legacy_archive.webxl_project_status ps
    WHERE ps._source_table = 'webxl_project_status'
      AND btrim(ps.status) = 'Start Work'
    ORDER BY btrim(ps.pro_id), ps._legacy_pk::bigint DESC NULLS LAST
  )`;

/** Old drm Product Posting Manager → Pending Projects (verify Data, manager not verified). */
export async function fetchLegacyPpManagerVerificationQueue(limit = 150) {
  return withPpLegacyCache(`pp-verify-queue:${limit}`, DEFAULT_TTL_MS, async () => {
  const { rows } = await pool.query(
    `
    WITH latest_ps AS (
      SELECT DISTINCT ON (btrim(ps.pro_id))
        btrim(ps.pro_id) AS pro_id,
        btrim(ps.status) AS status,
        btrim(coalesce(ps.mag_verify, '')) AS mag_verify,
        NULLIF(btrim(ps.upload_doc), '') AS upload_doc,
        NULLIF(btrim(ps.pro_update), '') AS pro_update
      FROM legacy_archive.webxl_project_status ps
      WHERE ps._source_table = 'webxl_project_status'
        AND btrim(ps.status) = 'verify Data'
      ORDER BY btrim(ps.pro_id), ps._legacy_pk::bigint DESC NULLS LAST
    )
    SELECT
      p.id AS project_id,
      p.name AS project_name,
      COALESCE(c.company_name, p.name) AS company_name,
      m.legacy_id AS project_number,
      lp.status AS legacy_status,
      lp.upload_doc,
      COALESCE(lp.upload_doc::timestamptz, lp.pro_update::timestamptz, p.updated_at) AS sort_at
    FROM drm.projects p
    INNER JOIN migration_meta.migration_legacy_ids m
      ON m.modern_table = 'projects' AND m.modern_id = p.id::text
    INNER JOIN latest_ps lp ON btrim(lp.pro_id) = btrim(m.legacy_id)
    LEFT JOIN drm.customers c ON c.id = p.customer_id
    WHERE coalesce(p.is_deleted, false) = false
      AND ${PP_PROJECT_SQL}
      AND btrim(lp.status) = 'verify Data'
      AND btrim(lp.mag_verify) IN ('0', '', 'no', 'No', 'NO')
      AND NOT EXISTS (
        SELECT 1 FROM drm.product_posting_workflows wf WHERE wf.project_id = p.id
      )
    ORDER BY sort_at DESC NULLS LAST
    LIMIT $1
    `,
    [limit],
  );
  return rows.map((row: any) => ({
    workflowId: `legacy-verify-${row.project_number}`,
    currentPhase: "LEGACY_VERIFY_DATA",
    phaseLabel: "verify Data",
    taskId: null,
    executiveSubmittedAt: row.upload_doc || null,
    updatedAt: row.sort_at || null,
    overtimeRequestedMinutes: 0,
    overtimeApprovedMinutes: 0,
    overtimeReason: null,
    overtimeExceededBy: 0,
    documents: [],
    invoiceProjectName: row.project_name,
    legacyReadOnly: true,
    project: {
      id: row.project_id,
      name: row.project_name,
      companyName: row.company_name,
      projectNumber: row.project_number,
      departmentType: "PRODUCT_POSTING",
    },
  }));
  });
}

/** Old delay tab — open PP assigns past soft_task_due_date on Start Work projects. */
export async function fetchLegacyPpManagerDelayQueue(limit = 100) {
  return withPpLegacyCache(`pp-delay-queue:${limit}`, DEFAULT_TTL_MS, async () => {
  const { rows } = await pool.query(
    `
    WITH ${LATEST_PP_ASSIGN_CTE}
    SELECT
      p.id AS project_id,
      p.name AS project_name,
      COALESCE(c.company_name, p.name) AS company_name,
      m.legacy_id AS project_number,
      COALESCE(u.full_name, u.name, u.username, wu.name, 'Unknown') AS tasker_name,
      la.activity_at AS assign_at,
      la.due_at AS deadline_at
    FROM open_pp_assign la
    INNER JOIN latest_ps lp ON lp.pro_id = la.pro_id
    INNER JOIN migration_meta.migration_legacy_ids m
      ON m.modern_table = 'projects' AND btrim(m.legacy_id) = la.pro_id
    INNER JOIN drm.projects p ON p.id = m.modern_id::uuid
    LEFT JOIN drm.customers c ON c.id = p.customer_id
    LEFT JOIN migration_meta.migration_legacy_ids um
      ON um.legacy_table = 'webxl_user' AND um.legacy_id = la.user_id
    LEFT JOIN drm.users u ON u.id = um.modern_id::uuid
    LEFT JOIN legacy_archive.webxl_user wu ON wu.user_id = la.user_id
    WHERE coalesce(p.is_deleted, false) = false
      AND ${PP_PROJECT_SQL}
      AND btrim(lp.status) = 'Start Work'
      AND btrim(lp.mag_verify) IN ('1', 'yes', 'Yes', 'YES')
      AND la.due_at IS NOT NULL
      AND la.due_at <= now()
      AND coalesce(la.activity_at, la.due_at) >= now() - interval '60 days'
      AND (
        la.status = 'task overdue'
        OR la.status IN ('pending', 'panding', 'stop', 'run', 'running', 'inprogress', 'in progress', 'start', 'started', 'working')
      )
    ORDER BY la.due_at ASC NULLS LAST
    LIMIT $1
    `,
    [limit],
  );
  return rows.map((row: any) => ({
    workflowId: `legacy-delay-${row.project_number}-${row.tasker_name}`,
    currentPhase: "LEGACY_ASSIGNMENT_DELAY",
    phaseLabel: "Delay",
    taskId: null,
    executiveSubmittedAt: null,
    updatedAt: row.deadline_at || row.assign_at,
    overtimeRequestedMinutes: 0,
    overtimeApprovedMinutes: 0,
    overtimeReason: row.tasker_name,
    overtimeExceededBy: 0,
    documents: [],
    invoiceProjectName: row.project_name,
    legacyReadOnly: true,
    legacyDeadline: row.deadline_at,
    project: {
      id: row.project_id,
      name: row.project_name,
      companyName: row.company_name,
      projectNumber: row.project_number,
      departmentType: "PRODUCT_POSTING",
    },
  }));
  });
}

/** Links for QA / Rejected — latest open PP assign + webxl_task_links (not task_files). */
export async function fetchLegacyPpLinksSummary(mode: "qa" | "reject", limit = 200) {
  return withPpLegacyCache(`pp-links-summary:${mode}:${limit}`, DEFAULT_TTL_MS, async () => {
  const havingClause =
    mode === "reject"
      ? `HAVING count(*) FILTER (WHERE ${LEGACY_LINK_IS_REJECTED_SQL}) > 0`
      : `HAVING count(*) FILTER (
           WHERE lower(btrim(coalesce(l.send_to_qa, ''))) NOT IN ('1', 'yes')
             AND lower(btrim(coalesce(l.qa_status, ''))) NOT IN ('1', 'approved', 'yes')
             AND coalesce(nullif(btrim(l.link), ''), nullif(btrim(l.detail), '')) IS NOT NULL
         ) > 0`;

  const { rows } = await pool.query(
    `
    WITH ${OPEN_PP_ASSIGN_CTE},
    link_stats AS (
      SELECT
        btrim(l.pro_id) AS pro_id,
        btrim(l.user_id) AS user_id,
        count(*) FILTER (
          WHERE lower(btrim(coalesce(l.qa_status, ''))) IN ('1', 'yes', 'approved')
        )::int AS approved_qty,
        count(*) FILTER (
          WHERE lower(btrim(coalesce(l.send_to_qa, ''))) NOT IN ('1', 'yes')
            AND lower(btrim(coalesce(l.qa_status, ''))) NOT IN ('1', 'approved', 'yes')
            AND coalesce(nullif(btrim(l.link), ''), nullif(btrim(l.detail), '')) IS NOT NULL
        )::int AS unsent_qty,
        count(*) FILTER (WHERE ${LEGACY_LINK_IS_REJECTED_SQL})::int AS rejected_qty
      FROM legacy_archive.webxl_task_links l
      INNER JOIN open_pp_assign oa
        ON oa.pro_id = btrim(l.pro_id) AND oa.user_id = btrim(l.user_id)
      WHERE coalesce(nullif(btrim(l.link), ''), nullif(btrim(l.detail), '')) IS NOT NULL
      GROUP BY btrim(l.pro_id), btrim(l.user_id)
      ${havingClause}
    ),
    assign_links AS (
      SELECT btrim(ta.pro_id) AS pro_id, btrim(ta.user_id) AS user_id,
             max(NULLIF(regexp_replace(coalesce(ta.links, ''), '[^0-9]', '', 'g'), '')::bigint) AS required_qty
        FROM legacy_archive.webxl_task_assign ta
       WHERE btrim(ta.pro_id) IN (SELECT pro_id FROM link_stats)
       GROUP BY 1, 2
    )
    SELECT
      ls.pro_id,
      ls.user_id,
      p.id AS project_id,
      p.name AS project_name,
      COALESCE(c.company_name, p.name) AS company_name,
      COALESCE(u.full_name, u.name, u.username, 'Unknown') AS tasker_name,
      um.modern_id::uuid AS tasker_id,
      ls.approved_qty,
      ls.unsent_qty,
      ls.rejected_qty,
      coalesce(al.required_qty, 0) AS required_qty
    FROM link_stats ls
    LEFT JOIN assign_links al ON al.pro_id = ls.pro_id AND al.user_id = ls.user_id
    INNER JOIN migration_meta.migration_legacy_ids pm
      ON pm.modern_table = 'projects' AND btrim(pm.legacy_id) = ls.pro_id
    INNER JOIN drm.projects p ON p.id = pm.modern_id::uuid
    LEFT JOIN drm.customers c ON c.id = p.customer_id
    LEFT JOIN migration_meta.migration_legacy_ids um
      ON um.legacy_table = 'webxl_user' AND um.legacy_id = ls.user_id
    LEFT JOIN drm.users u ON u.id = um.modern_id::uuid
    WHERE coalesce(p.is_deleted, false) = false
      AND ${PP_PROJECT_SQL}
    ORDER BY ls.unsent_qty DESC, company_name ASC
    LIMIT $1
    `,
    [limit],
  );

  const mapped = rows.map((r: any) => ({
    taskId: `legacy-links-${r.pro_id}-${r.user_id}`,
    projectId: r.project_id,
    projectName: r.project_name,
    companyName: r.company_name,
    taskerId: r.tasker_id,
    taskerName: r.tasker_name,
    requiredQty: Number(r.required_qty) || 0,
    approvedQty: r.approved_qty,
    unsentQty: r.unsent_qty,
    rejectedQty: r.rejected_qty,
    legacyReadOnly: true,
    legacyProId: r.pro_id,
    legacyUserId: r.user_id,
  }));

  return mapped;
  });
}
/**
 * Old DRM PP Manager → Assigned: one row per project with an open executive assignment
 * (latest assign per project+user still open, active in the last 90 days). The earliest
 * open due date drives the Delay tab (due within 3 days or already passed).
 */
export async function fetchLegacyPpManagerAssignedQueue(limit = 300) {
  return withPpLegacyCache(`pp-assigned-queue:${limit}`, DEFAULT_TTL_MS, async () => {
  const { rows } = await pool.query(
    `
    WITH ${LATEST_PP_ASSIGN_CTE}
    SELECT
      p.id AS project_id,
      p.name AS project_name,
      COALESCE(c.company_name, p.name) AS company_name,
      m.legacy_id AS project_number,
      string_agg(DISTINCT COALESCE(u.full_name, u.name, u.username, wu.name, 'Unknown'), ', ') AS tasker_names,
      min(la.due_at) AS due_at,
      max(la.activity_at) AS activity_at
    FROM open_pp_assign la
    INNER JOIN latest_ps lp ON lp.pro_id = la.pro_id
    INNER JOIN migration_meta.migration_legacy_ids m
      ON m.modern_table = 'projects' AND btrim(m.legacy_id) = la.pro_id
    INNER JOIN drm.projects p ON p.id = m.modern_id::uuid
    LEFT JOIN drm.customers c ON c.id = p.customer_id
    LEFT JOIN migration_meta.migration_legacy_ids um
      ON um.legacy_table = 'webxl_user' AND um.legacy_id = la.user_id
    LEFT JOIN drm.users u ON u.id = um.modern_id::uuid
    LEFT JOIN legacy_archive.webxl_user wu ON wu.user_id = la.user_id
    WHERE coalesce(p.is_deleted, false) = false
      AND ${PP_PROJECT_SQL}
      AND btrim(lp.mag_verify) IN ('1', 'yes', 'Yes', 'YES')
      AND coalesce(la.activity_at, la.due_at) >= now() - interval '90 days'
    GROUP BY p.id, p.name, c.company_name, m.legacy_id
    ORDER BY max(la.activity_at) DESC NULLS LAST
    LIMIT $1
    `,
    [limit],
  );
  return rows.map((row: any) => ({
    workflowId: `legacy-assigned-${row.project_number}`,
    currentPhase: "LEGACY_ASSIGNED",
    phaseLabel: "Assigned",
    taskId: null,
    executiveSubmittedAt: null,
    updatedAt: row.activity_at || row.due_at,
    overtimeRequestedMinutes: 0,
    overtimeApprovedMinutes: 0,
    overtimeReason: null,
    overtimeExceededBy: 0,
    documents: [],
    invoiceProjectName: row.project_name,
    legacyReadOnly: true,
    assigneeName: row.tasker_names || null,
    dueAt: row.due_at || null,
    project: {
      id: row.project_id,
      name: row.project_name,
      companyName: row.company_name,
      projectNumber: row.project_number,
      departmentType: "PRODUCT_POSTING",
    },
  }));
  });
}

/** Old DRM PP Manager → Approved: manager-verified projects (mag_verify = 1) verified in the last 90 days. */
export async function fetchLegacyPpManagerApprovedQueue(limit = 300) {
  return withPpLegacyCache(`pp-approved-queue:${limit}`, DEFAULT_TTL_MS, async () => {
  const { rows } = await pool.query(
    `
    WITH pp AS MATERIALIZED (
      SELECT p.id, p.name, p.customer_id, btrim(m.legacy_id) AS pro_id
        FROM drm.projects p
        INNER JOIN migration_meta.migration_legacy_ids m
          ON m.modern_table = 'projects' AND m.modern_id = p.id::text
       WHERE coalesce(p.is_deleted, false) = false
         AND ${PP_PROJECT_SQL}
    ),
    latest_ps AS MATERIALIZED (
      SELECT DISTINCT ON (btrim(ps.pro_id))
        btrim(ps.pro_id) AS pro_id,
        btrim(coalesce(ps.mag_verify, '')) AS mag_verify,
        ${LEGACY_TS("ps.vfy_date")} AS vfy_at,
        ${LEGACY_TS("ps.pro_update")} AS pro_update
      FROM legacy_archive.webxl_project_status ps
      WHERE ps._source_table = 'webxl_project_status'
        AND btrim(ps.pro_id) IN (SELECT pro_id FROM pp)
      ORDER BY btrim(ps.pro_id), ps._legacy_pk::bigint DESC NULLS LAST
    )
    SELECT pp.id AS project_id, pp.name AS project_name,
           COALESCE(c.company_name, pp.name) AS company_name,
           pp.pro_id AS project_number,
           coalesce(lp.vfy_at, lp.pro_update) AS verified_at
      FROM pp
      INNER JOIN latest_ps lp ON lp.pro_id = pp.pro_id
      LEFT JOIN drm.customers c ON c.id = pp.customer_id
     WHERE lp.mag_verify IN ('1', 'yes', 'Yes', 'YES')
       AND coalesce(lp.vfy_at, lp.pro_update) >= now() - interval '90 days'
     ORDER BY coalesce(lp.vfy_at, lp.pro_update) DESC NULLS LAST
     LIMIT $1
    `,
    [limit],
  );
  return rows.map((row: any) => ({
    workflowId: `legacy-approved-${row.project_number}`,
    currentPhase: "LEGACY_APPROVED",
    phaseLabel: "Approved",
    taskId: null,
    executiveSubmittedAt: null,
    updatedAt: row.verified_at || null,
    overtimeRequestedMinutes: 0,
    overtimeApprovedMinutes: 0,
    overtimeReason: null,
    overtimeExceededBy: 0,
    documents: [],
    invoiceProjectName: row.project_name,
    legacyReadOnly: true,
    project: {
      id: row.project_id,
      name: row.project_name,
      companyName: row.company_name,
      projectNumber: row.project_number,
      departmentType: "PRODUCT_POSTING",
    },
  }));
  });
}
