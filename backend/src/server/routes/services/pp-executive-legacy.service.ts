import { pool } from "../../db";
import { sqlDepartmentFamilyIn } from "@shared/project-department-variants";
import { DEFAULT_TTL_MS, withPpLegacyCache } from "./pp-legacy-cache";

const PP_PROJECT_SQL = sqlDepartmentFamilyIn("p.department_type", "product_posting");

/** Same open-assign rules as pms-routes LEGACY_ASSIGN_OPEN_SQL / PP manager queue. */
export const LEGACY_PP_EXEC_ASSIGN_OPEN_SQL = `
  trim(coalesce(a.fy_status, '')) <> '1'
  AND lower(trim(coalesce(a.stauts, ''))) NOT IN (
    'end', 'completed', 'done', 'finish', 'finished', 'closed'
  )
  AND NOT (
    trim(coalesce(a.qa_status, '')) = '1'
    AND lower(trim(coalesce(a.stauts, ''))) IN ('stop', 'panding', 'pending')
  )
`;

const LEGACY_TS = (col: string) => `
  CASE
    WHEN btrim(${col}) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
     AND btrim(${col}) NOT LIKE '0000-%'
    THEN btrim(${col})::timestamptz
    ELSE NULL
  END`;

export type PpExecutiveExecutionRow = {
  id: string;
  taskId: string;
  projectId: string;
  title: string;
  status: string;
  timerStartedAt: string | null;
  createdAt: string;
  dueDate: string | null;
  companyName: string;
  workSpace: string;
  completedAt: string | null;
  legacyReadOnly: boolean;
  timeSpentSeconds?: number;
};

/** Old DRM time text ("0d 00:00:03", "3d 7:54:52", "1:20:05", "80:0") → seconds; 0 when unknown. */
export function legacyTimeTextToSeconds(raw: unknown): number {
  const t = String(raw ?? "").trim();
  if (!t) return 0;
  const d = t.match(/^([0-9]+)d\s+([0-9]+):([0-9]+):([0-9]+)$/);
  if (d) return Number(d[1]) * 86400 + Number(d[2]) * 3600 + Number(d[3]) * 60 + Number(d[4]);
  const hms = t.match(/^([0-9]+):([0-9]+):([0-9]+)$/);
  if (hms) return Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]);
  return 0;
}

async function resolveLegacyUserId(modernUserId: string): Promise<string | null> {
  const { rows } = await pool.query<{ legacy_id: string }>(
    `SELECT legacy_id FROM migration_meta.migration_legacy_ids
      WHERE legacy_table = 'webxl_user' AND modern_id = $1::text LIMIT 1`,
    [modernUserId],
  );
  return rows[0]?.legacy_id?.trim() ?? null;
}

/** Projects where this PP executive has an open legacy webxl_task_assign. */
export function ppExecutiveLegacyProjectExistsSql(modernUserId: string): string {
  const safeId = modernUserId.replace(/'/g, "''");
  return `EXISTS (
    SELECT 1
    FROM migration_meta.migration_legacy_ids um_exec
    JOIN legacy_archive.webxl_task_assign a
      ON trim(a.user_id) = trim(um_exec.legacy_id)
    JOIN migration_meta.migration_legacy_ids pm
      ON pm.modern_table = 'projects' AND trim(pm.legacy_id) = trim(a.pro_id)
    WHERE um_exec.legacy_table = 'webxl_user'
      AND um_exec.modern_id = '${safeId}'
      AND pm.modern_id = p.id::text
      AND (${LEGACY_PP_EXEC_ASSIGN_OPEN_SQL})
  )`;
}

/**
 * One row per project (latest assign) for the Product Posting executive dashboard
 * and GET /api/tasks/my-executions merge.
 */
export async function fetchLegacyPpExecutiveMyExecutions(
  modernUserId: string,
  limit = 2000,
): Promise<PpExecutiveExecutionRow[]> {
  return withPpLegacyCache(`pp-exec-exec:${modernUserId}:${limit}`, DEFAULT_TTL_MS, async () => {
    const legacyUserId = await resolveLegacyUserId(modernUserId);
    if (!legacyUserId) return [];

    const { rows } = await pool.query(
      `
      SELECT *
      FROM (
        SELECT DISTINCT ON (btrim(a.pro_id))
          ('legacy-assign-' || a._legacy_pk) AS id,
          ('legacy-assign-' || a._legacy_pk) AS "taskId",
          p.id::text AS "projectId",
          COALESCE(
            NULLIF(trim(p.name), ''),
            NULLIF(trim(a.soft_task_name), ''),
            'Project'
          ) AS title,
          CASE
            WHEN lower(coalesce(a.stauts, '')) IN ('end', 'completed', 'done', 'finish', 'finished')
              OR trim(coalesce(a.mng_status, '')) IN ('1', 'yes')
              OR trim(coalesce(a.qa_status, '')) IN ('1', 'yes')
            THEN 'READY_FOR_QA'
            WHEN lower(coalesce(a.stauts, '')) IN ('progress', 'start', 'run', 'running', 'active')
              THEN 'InProgress'
            ELSE 'ToDo'
          END AS status,
          NULL::timestamptz AS "timerStartedAt",
          coalesce(
            ${LEGACY_TS("a.assign_date")},
            ${LEGACY_TS("a.last_update")},
            p.updated_at
          ) AS "createdAt",
          ${LEGACY_TS("a.soft_task_due_date")} AS "dueDate",
          COALESCE(c.company_name, inv.company_name, p.name, 'N/A') AS "companyName",
          COALESCE(NULLIF(trim(p.name), ''), 'N/A') AS "workSpace",
          CASE
            WHEN lower(coalesce(a.stauts, '')) IN ('end', 'completed', 'done', 'finish', 'finished')
              OR trim(coalesce(a.mng_status, '')) IN ('1', 'yes')
              OR trim(coalesce(a.qa_status, '')) IN ('1', 'yes')
            THEN coalesce(
              ${LEGACY_TS("a.last_update")},
              ${LEGACY_TS("a.assign_date")},
              p.updated_at
            )
            ELSE NULL
          END AS "completedAt",
          true AS "legacyReadOnly",
          nullif(trim(coalesce(a."totalTimespent", a.timespent, '')), '') AS "legacyTimeText"
        FROM legacy_archive.webxl_task_assign a
        JOIN migration_meta.migration_legacy_ids pm
          ON pm.modern_table = 'projects' AND trim(pm.legacy_id) = trim(a.pro_id)
        JOIN drm.projects p ON p.id = pm.modern_id::uuid
        LEFT JOIN drm.customers c ON c.id = p.customer_id
        LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
        WHERE trim(a.user_id) = $1
          AND coalesce(p.is_deleted, false) = false
          AND (${PP_PROJECT_SQL} OR p.invoice_id IS NOT NULL)
          AND (
            (${LEGACY_PP_EXEC_ASSIGN_OPEN_SQL})
            OR lower(trim(coalesce(a.stauts, ''))) IN ('end', 'completed', 'done', 'finish', 'finished')
          )
        ORDER BY btrim(a.pro_id), a._legacy_pk::bigint DESC NULLS LAST
      ) latest_per_project
      ORDER BY "createdAt" DESC NULLS LAST
      LIMIT $2
      `,
      [legacyUserId, limit],
    );

    return rows.map(({ legacyTimeText, ...r }) => ({
      ...r,
      timeSpentSeconds: legacyTimeTextToSeconds(legacyTimeText),
      createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : new Date().toISOString(),
      completedAt: r.completedAt ? new Date(r.completedAt).toISOString() : null,
      dueDate: r.dueDate ? new Date(r.dueDate).toISOString() : null,
    }));
  });
}

/** Open legacy assigns only (today / waiting tabs). */
export function isOpenLegacyPpExecution(row: PpExecutiveExecutionRow): boolean {
  return row.status !== "Completed" && row.status !== "READY_FOR_QA";
}

export type PpExecutiveDailyReportRow = {
  id: string;
  name: string;
  company: string;
  project: string;
  free: string;
  task: string;
  status: string;
  run: string;
  spent: string;
  createdAt?: Date | string;
};

function executiveDailyPeriodSql(period: string): string {
  const p = period.toLowerCase();
  if (p === "yesterday") {
    return `AND coalesce(
      NULLIF(trim(a.last_update), '')::timestamptz,
      NULLIF(trim(a.assign_date), '')::timestamptz,
      now()
    ) >= (date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi') - INTERVAL '1 day'
    AND coalesce(
      NULLIF(trim(a.last_update), '')::timestamptz,
      NULLIF(trim(a.assign_date), '')::timestamptz,
      now()
    ) < (date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')`;
  }
  if (p === "weekly" || p === "wk") {
    return `AND coalesce(
      NULLIF(trim(a.last_update), '')::timestamptz,
      NULLIF(trim(a.assign_date), '')::timestamptz,
      now()
    ) >= (date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi') - INTERVAL '30 days'`;
  }
  return `AND coalesce(
    NULLIF(trim(a.last_update), '')::timestamptz,
    NULLIF(trim(a.assign_date), '')::timestamptz,
    now()
  ) >= (date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi') - INTERVAL '7 days'`;
}

/** Legacy daily-report rows for one PP executive (mirrors hod legacy report, scoped to user). */
export async function fetchPpExecutiveLegacyDailyReport(
  modernUserId: string,
  period: string,
  winFrom?: Date,
  winTo?: Date,
): Promise<PpExecutiveDailyReportRow[]> {
  const legacyUserId = await resolveLegacyUserId(modernUserId);
  if (!legacyUserId) return [];

  // Exact report window (PK time) when given; old tasks moved into the new flow are skipped
  // (they are listed as drm.tasks rows). Fallback: the old rolling windows.
  const actAt = `coalesce(NULLIF(trim(a.last_update), '')::timestamptz, NULLIF(trim(a.assign_date), '')::timestamptz, now())`;
  const periodSql = (winFrom && winTo
    ? `AND ${actAt} >= '${winFrom.toISOString()}'::timestamptz AND ${actAt} < '${winTo.toISOString()}'::timestamptz`
    : executiveDailyPeriodSql(period))
    + ` AND NOT EXISTS (SELECT 1 FROM drm.legacy_task_reviews rv WHERE rv.legacy_assign_id = a._legacy_pk AND rv.task_id IS NOT NULL)`;
  const { rows } = await pool.query<PpExecutiveDailyReportRow>(
    `
    SELECT
      'L-' || trim(a._legacy_pk) AS id,
      COALESCE(NULLIF(trim(u.full_name), ''), NULLIF(trim(u.name), ''), '—') AS name,
      COALESCE(c.company_name, inv.company_name, p.name, 'Unknown') AS company,
      COALESCE(NULLIF(trim(p.name), ''), NULLIF(trim(a.soft_task_name), ''), '-') AS project,
      CASE
        WHEN COALESCE(inv.amount, 0)::numeric = 0
          OR lower(trim(coalesce(inv.payment_method, ''))) = 'free' THEN '1'
        ELSE '0'
      END AS free,
      COALESCE(NULLIF(trim(a.soft_task_name), ''), 'Task') AS task,
      CASE
        WHEN lower(trim(coalesce(a.stauts, ''))) IN ('end', 'completed', 'done', 'finish', 'finished', 'closed')
          THEN 'Completed'
        WHEN lower(trim(coalesce(a.stauts, ''))) IN ('progress', 'start', 'run', 'running', 'active')
          THEN 'InProgress'
        ELSE 'Pending'
      END AS status,
      '0' AS run,
      COALESCE(
        nullif(regexp_replace(trim(coalesce(a.min, '')), '[^0-9]', '', 'g'), '')::int,
        0
      )::text || ' mins' AS spent,
      coalesce(
        NULLIF(trim(a.last_update), '')::timestamptz,
        NULLIF(trim(a.assign_date), '')::timestamptz,
        now()
      ) AS "createdAt"
    FROM legacy_archive.webxl_task_assign a
    JOIN migration_meta.migration_legacy_ids pm
      ON pm.modern_table = 'projects' AND trim(pm.legacy_id) = trim(a.pro_id)
    JOIN drm.projects p ON p.id = pm.modern_id::uuid
    LEFT JOIN drm.customers c ON c.id = p.customer_id
    LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
    LEFT JOIN drm.users u ON u.id = $2::uuid
    WHERE trim(a.user_id) = $1
      AND coalesce(p.is_deleted, false) = false
      AND (${PP_PROJECT_SQL} OR p.invoice_id IS NOT NULL)
      ${periodSql}
    ORDER BY coalesce(
      NULLIF(trim(a.last_update), '')::timestamptz,
      NULLIF(trim(a.assign_date), '')::timestamptz,
      now()
    ) DESC
    LIMIT 40
    `,
    [legacyUserId, modernUserId],
  );
  return rows;
}
/**
 * Old-DRM task counts for the Product Posting executive's "Top Selling" cards (GET /api/pms/stats).
 * One row per webxl_task_assign of this user on a PP project, bucketed like the Assigned Project
 * list (ended / manager / QA approved = Completed, progress/start/run = InProgress, else ToDo).
 * Optional from/to filter the assign date (OverAll = no limit). Old tasks already moved into the
 * new flow (drm.legacy_task_reviews) are skipped — they are counted as drm.tasks.
 */
export async function fetchLegacyPpExecutiveTaskStats(
  modernUserId: string,
  from?: Date,
  to?: Date,
): Promise<{ total: number; toDo: number; inProgress: number; completed: number }> {
  const key = `pp-exec-stats:${modernUserId}:${from?.toISOString() ?? ""}:${to?.toISOString() ?? ""}`;
  return withPpLegacyCache(key, DEFAULT_TTL_MS, async () => {
    const legacyUserId = await resolveLegacyUserId(modernUserId);
    if (!legacyUserId) return { total: 0, toDo: 0, inProgress: 0, completed: 0 };
    const { rows } = await pool.query(
      `
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE st = 'Completed')::int AS completed,
        count(*) FILTER (WHERE st = 'InProgress')::int AS in_progress,
        count(*) FILTER (WHERE st = 'ToDo')::int AS to_do
      FROM (
        SELECT
          CASE
            WHEN lower(coalesce(a.stauts, '')) IN ('end', 'completed', 'done', 'finish', 'finished')
              OR trim(coalesce(a.mng_status, '')) IN ('1', 'yes')
              OR trim(coalesce(a.qa_status, '')) IN ('1', 'yes')
            THEN 'Completed'
            WHEN lower(coalesce(a.stauts, '')) IN ('progress', 'start', 'run', 'running', 'active')
              THEN 'InProgress'
            ELSE 'ToDo'
          END AS st,
          coalesce(${LEGACY_TS("a.assign_date")}, ${LEGACY_TS("a.last_update")}) AS at
        FROM legacy_archive.webxl_task_assign a
        JOIN migration_meta.migration_legacy_ids pm
          ON pm.modern_table = 'projects' AND trim(pm.legacy_id) = trim(a.pro_id)
        JOIN drm.projects p ON p.id = pm.modern_id::uuid
        WHERE a._source_table = 'webxl_task_assign'
          AND trim(a.user_id) = $1
          AND coalesce(p.is_deleted, false) = false
          AND (${PP_PROJECT_SQL} OR p.invoice_id IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM drm.legacy_task_reviews rv WHERE rv.legacy_assign_id = a._legacy_pk)
      ) x
      WHERE ($2::timestamptz IS NULL OR x.at >= $2::timestamptz)
        AND ($3::timestamptz IS NULL OR x.at <= $3::timestamptz)
      `,
      [legacyUserId, from ?? null, to ?? null],
    );
    const r = rows[0] || {};
    return {
      total: Number(r.total || 0),
      toDo: Number(r.to_do || 0),
      inProgress: Number(r.in_progress || 0),
      completed: Number(r.completed || 0),
    };
  });
}
