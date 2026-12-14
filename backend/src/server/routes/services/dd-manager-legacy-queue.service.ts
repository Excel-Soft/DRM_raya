import { pool } from "../../db";
import { DEFAULT_TTL_MS, withPpLegacyCache } from "./pp-legacy-cache";

const LEGACY_DD_DEP_FILTER = `trim(coalesce(qs.dep_id, '')) = '10'`;

/** D&D catalog projects only — keeps legacy_archive scans bounded. */
const DD_CP_CTE = `
  dd_cp AS MATERIALIZED (
    SELECT btrim(cp.pro_id) AS pro_id,
           btrim(cp.project) AS project,
           btrim(cp.com_id) AS com_id
      FROM legacy_archive.webxl_create_project cp
     INNER JOIN legacy_archive.webxl_quotation_services qs
        ON btrim(qs.name) = btrim(cp.project)
       AND ${LEGACY_DD_DEP_FILTER}
     WHERE btrim(coalesce(cp.pro_id, '')) <> ''
  )
`;

const LEGACY_TS = (col: string) => `
  CASE
    WHEN btrim(${col}) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
     AND btrim(${col}) NOT LIKE '0000-%'
    THEN btrim(${col})::timestamptz
    ELSE NULL
  END`;

export type DdLegacyQueueRow = {
  id: string;
  projectId: string;
  projectNumber: string | null;
  company: string;
  project: string;
  invoiceNumber: string | null;
  qty: number | null;
  status: string;
  time: string;
  itemType: "LEGACY_DD";
  person?: string | null;
  deadline?: string | null;
  legacyReadOnly?: boolean;
  updatedAt?: string | null;
};

async function enrichLegacyInvoices(rows: DdLegacyQueueRow[]): Promise<void> {
  const ids = rows.filter((r) => !r.invoiceNumber && r.projectNumber).map((r) => String(r.projectNumber));
  if (!ids.length) return;
  const { rows: found } = await pool.query(
    `SELECT DISTINCT ON (btrim(cp.pro_id))
            btrim(cp.pro_id) AS pro_id,
            i._legacy_pk AS invoice,
            btrim(it.qty) AS qty
       FROM legacy_archive.webxl_create_project cp
       JOIN legacy_archive.webxl_invoice i ON btrim(i.com_id) = btrim(cp.com_id)
       JOIN legacy_archive.webxl_invoice_item it
         ON btrim(it.invoice_id) = i._legacy_pk AND lower(btrim(it.item)) = lower(btrim(cp.project))
      WHERE btrim(cp.pro_id) = ANY($1::text[])
      ORDER BY btrim(cp.pro_id), nullif(regexp_replace(i._legacy_pk, '[^0-9]', '', 'g'), '')::bigint DESC NULLS LAST`,
    [ids],
  );
  const byPro = new Map(found.map((f: any) => [String(f.pro_id), f]));
  for (const r of rows) {
    if (r.invoiceNumber || !r.projectNumber) continue;
    const f: any = byPro.get(String(r.projectNumber));
    if (!f) continue;
    r.invoiceNumber = f.invoice;
    const q = Number(String(f.qty || "").replace(/[^0-9.]/g, ""));
    if (!r.qty && q > 0) r.qty = q;
  }
}

function mapTime(raw: Date | string | null | undefined): string {
  if (!raw) return "-";
  const d = raw instanceof Date ? raw : new Date(raw);
  return Number.isNaN(d.getTime()) ? "-" : d.toLocaleDateString();
}

/** Old DRM D&D Manager → Pending Projects (allPmsSettingCompinesDash: link=verify, mag_verify=0). */
async function loadLegacyDdPendingQueue(limit = 120): Promise<DdLegacyQueueRow[]> {
  const { rows } = await pool.query(
    `
    WITH ${DD_CP_CTE},
    latest_ps AS (
      SELECT DISTINCT ON (btrim(ps.pro_id))
        btrim(ps.pro_id) AS pro_id,
        btrim(ps.status) AS status,
        btrim(coalesce(ps.mag_verify, '')) AS mag_verify,
        btrim(coalesce(ps.link, '')) AS link,
        ${LEGACY_TS("ps.upload_doc")} AS upload_doc,
        ${LEGACY_TS("ps.pro_update")} AS pro_update
      FROM legacy_archive.webxl_project_status ps
      INNER JOIN dd_cp d ON d.pro_id = btrim(ps.pro_id)
     WHERE ps._source_table = 'webxl_project_status'
     ORDER BY btrim(ps.pro_id), ps._legacy_pk::bigint DESC NULLS LAST
    ),
    open_dd AS (
      SELECT d.pro_id,
             d.project,
             d.com_id,
             coalesce(lp.upload_doc, lp.pro_update) AS sort_at
        FROM dd_cp d
        INNER JOIN latest_ps lp ON lp.pro_id = d.pro_id
       WHERE lp.link = 'verify'
         AND lp.mag_verify IN ('0', '', 'no', 'No', 'NO')
    )
    SELECT o.pro_id,
           o.project,
           coalesce(co.cname, 'Unknown') AS company,
           o.sort_at,
           m.modern_id AS modern_project_id
      FROM open_dd o
      LEFT JOIN legacy_archive.webxl_company co ON btrim(co.id) = o.com_id
      LEFT JOIN migration_meta.migration_legacy_ids m
        ON m.modern_table = 'projects'
       AND btrim(m.legacy_id) = o.pro_id
     ORDER BY o.sort_at DESC NULLS LAST, nullif(regexp_replace(o.pro_id, '[^0-9]', '', 'g'), '')::bigint DESC NULLS LAST
     LIMIT $1
    `,
    [limit],
  );

  const out: DdLegacyQueueRow[] = rows.map((r: any) => ({
    id: r.modern_project_id || `legacy-dd-${r.pro_id}`,
    projectId: r.modern_project_id || `legacy-dd-${r.pro_id}`,
    projectNumber: r.pro_id,
    company: r.company,
    project: r.project,
    invoiceNumber: null,
    qty: 1,
    status: "verify Data",
    time: mapTime(r.sort_at),
    updatedAt: r.sort_at ? new Date(r.sort_at).toISOString() : null,
    itemType: "LEGACY_DD",
    legacyReadOnly: !r.modern_project_id,
  }));
  await enrichLegacyInvoices(out);
  return out;
}

export function fetchLegacyDdPendingQueue(limit = 120): Promise<DdLegacyQueueRow[]> {
  return withPpLegacyCache(`dd-pending-queue:${limit}`, DEFAULT_TTL_MS, () => loadLegacyDdPendingQueue(limit));
}

async function loadLegacyDdDelayQueue(limit = 150): Promise<DdLegacyQueueRow[]> {
  const { rows } = await pool.query(
    `
    WITH ${DD_CP_CTE},
    candidate_assign AS (
      SELECT a.*
        FROM legacy_archive.webxl_task_assign a
        INNER JOIN dd_cp d ON d.pro_id = btrim(a.pro_id)
       WHERE lower(btrim(coalesce(a.stauts, ''))) = 'end'
         AND btrim(coalesce(a.mng_status, '')) IN ('', '0', '1')
         AND lower(btrim(coalesce(a.mng_status, ''))) NOT IN ('complete')
         AND (
           (
             btrim(a.assign_date) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
             AND btrim(a.assign_date) >= to_char((((now() AT TIME ZONE 'Asia/Karachi')::date) - interval '3 months')::date, 'YYYY-MM-DD')
           )
           OR left(btrim(coalesce(a.last_update, '')), 10) = to_char(((now() AT TIME ZONE 'Asia/Karachi')::date), 'YYYY-MM-DD')
         )
    ),
    latest_assign AS (
      SELECT DISTINCT ON (btrim(a.pro_id))
        btrim(a.pro_id) AS pro_id,
        btrim(a.user_id) AS user_id,
        lower(btrim(coalesce(a.stauts, ''))) AS status,
        btrim(coalesce(a.mng_status, '')) AS mng_status,
        ${LEGACY_TS("a.soft_task_due_date")} AS due_at,
        ${LEGACY_TS("a.assign_date")} AS assign_at,
        ${LEGACY_TS("a.last_update")} AS last_at,
        coalesce(${LEGACY_TS("a.last_update")}, ${LEGACY_TS("a.assign_date")}) AS activity_at
      FROM candidate_assign a
     ORDER BY btrim(a.pro_id), a._legacy_pk::bigint DESC NULLS LAST
    )
    SELECT la.pro_id,
           cp.project,
           coalesce(co.cname, 'Unknown') AS company,
           coalesce(wu.name, 'Unknown') AS person,
           la.due_at,
           la.activity_at,
           m.modern_id AS modern_project_id
      FROM latest_assign la
      INNER JOIN dd_cp cp ON cp.pro_id = la.pro_id
      LEFT JOIN legacy_archive.webxl_company co ON btrim(co.id) = btrim(cp.com_id)
      LEFT JOIN legacy_archive.webxl_user wu ON wu.user_id = la.user_id
      LEFT JOIN migration_meta.migration_legacy_ids m
        ON m.modern_table = 'projects'
       AND btrim(m.legacy_id) = la.pro_id
     -- newest first: oldest-first with LIMIT cut off every recent project (354 rows, limit 150)
     ORDER BY coalesce(la.activity_at, la.due_at) DESC NULLS LAST, la.pro_id DESC
     LIMIT $1
    `,
    [limit],
  );

  const out: DdLegacyQueueRow[] = rows.map((r: any) => ({
    id: r.modern_project_id || `legacy-dd-delay-${r.pro_id}`,
    projectId: r.modern_project_id || `legacy-dd-delay-${r.pro_id}`,
    projectNumber: r.pro_id,
    company: r.company,
    project: r.project,
    invoiceNumber: null,
    qty: 1,
    status: "Delay",
    time: mapTime(r.activity_at || r.due_at),
    itemType: "LEGACY_DD",
    person: r.person,
    deadline: r.due_at ? new Date(r.due_at).toISOString().slice(0, 10) : null,
    updatedAt: (r.activity_at || r.due_at) ? new Date(r.activity_at || r.due_at).toISOString() : null,
    legacyReadOnly: !r.modern_project_id,
  }));
  await enrichLegacyInvoices(out);
  return out;
}

export function fetchLegacyDdDelayQueue(limit = 150): Promise<DdLegacyQueueRow[]> {
  return withPpLegacyCache(`dd-delay-queue:${limit}`, DEFAULT_TTL_MS, () => loadLegacyDdDelayQueue(limit));
}

async function loadLegacyDdApprovedQueue(limit = 120): Promise<DdLegacyQueueRow[]> {
  const { rows } = await pool.query(
    `
    WITH ${DD_CP_CTE},
    latest_ps AS (
      SELECT DISTINCT ON (btrim(ps.pro_id))
        btrim(ps.pro_id) AS pro_id,
        btrim(coalesce(ps.mag_verify, '')) AS mag_verify,
        btrim(coalesce(ps.link, '')) AS link,
        ${LEGACY_TS("ps.vfy_date")} AS vfy_date,
        ${LEGACY_TS("ps.pro_update")} AS pro_update
      FROM legacy_archive.webxl_project_status ps
      INNER JOIN dd_cp d ON d.pro_id = btrim(ps.pro_id)
     WHERE ps._source_table = 'webxl_project_status'
     ORDER BY btrim(ps.pro_id), ps._legacy_pk::bigint DESC NULLS LAST
    )
    SELECT d.pro_id,
           d.project,
           coalesce(co.cname, 'Unknown') AS company,
           coalesce(lp.vfy_date, lp.pro_update) AS sort_at,
           m.modern_id AS modern_project_id
      FROM dd_cp d
      INNER JOIN latest_ps lp ON lp.pro_id = d.pro_id
      LEFT JOIN legacy_archive.webxl_company co ON btrim(co.id) = btrim(d.com_id)
      LEFT JOIN migration_meta.migration_legacy_ids m
        ON m.modern_table = 'projects'
       AND btrim(m.legacy_id) = d.pro_id
     WHERE lp.link = 'verify'
       AND lp.mag_verify IN ('1', 'yes', 'Yes', 'YES')
     ORDER BY sort_at DESC NULLS LAST, nullif(regexp_replace(d.pro_id, '[^0-9]', '', 'g'), '')::bigint DESC NULLS LAST
     LIMIT $1
    `,
    [limit],
  );

  const out: DdLegacyQueueRow[] = rows.map((r: any) => ({
    id: r.modern_project_id || `legacy-dd-approved-${r.pro_id}`,
    projectId: r.modern_project_id || `legacy-dd-approved-${r.pro_id}`,
    projectNumber: r.pro_id,
    company: r.company,
    project: r.project,
    invoiceNumber: null,
    qty: 1,
    status: "verify Data",
    time: mapTime(r.sort_at),
    updatedAt: r.sort_at ? new Date(r.sort_at).toISOString() : null,
    itemType: "LEGACY_DD",
    legacyReadOnly: !r.modern_project_id,
  }));
  await enrichLegacyInvoices(out);
  return out;
}

export function fetchLegacyDdApprovedQueue(limit = 120): Promise<DdLegacyQueueRow[]> {
  return withPpLegacyCache(`dd-approved-queue:${limit}`, DEFAULT_TTL_MS, () => loadLegacyDdApprovedQueue(limit));
}

async function loadLegacyDdOpenProjectCount(): Promise<number> {
  const { rows } = await pool.query(`
    SELECT count(*)::int AS total
      FROM legacy_archive.webxl_create_project cp
     INNER JOIN legacy_archive.webxl_quotation_services qs ON btrim(qs.name) = btrim(cp.project)
     WHERE btrim(coalesce(cp.pro_id, '')) <> ''
       AND ${LEGACY_DD_DEP_FILTER}
  `);
  return Number(rows[0]?.total || 0);
}

export function countLegacyDdOpenProjects(): Promise<number> {
  return withPpLegacyCache("dd-open-project-count", DEFAULT_TTL_MS, loadLegacyDdOpenProjectCount);
}

export type DdLegacyStatusCounts = {
  upcoming: number;
  inProgress: number;
  completed: number;
  delayProjects: number;
  qaVerification: number;
  depVerification: number;
};

async function loadDdLegacyStatusCounts(): Promise<DdLegacyStatusCounts> {
  const { rows } = await pool.query(`
    WITH dd_cp AS MATERIALIZED (
      SELECT btrim(cp.pro_id) AS pro_id
        FROM legacy_archive.webxl_create_project cp
       INNER JOIN legacy_archive.webxl_quotation_services qs ON btrim(qs.name) = btrim(cp.project)
       WHERE btrim(coalesce(cp.pro_id, '')) <> ''
         AND ${LEGACY_DD_DEP_FILTER}
    ),
    latest_assign AS (
      SELECT DISTINCT ON (btrim(a.pro_id))
        btrim(a.pro_id) AS pro_id,
        lower(btrim(coalesce(a.stauts, ''))) AS status,
        btrim(coalesce(a.qa_date, '')) AS qa_date,
        btrim(coalesce(a.fy_date, '')) AS fy_date,
        btrim(coalesce(a.assign_date, '')) AS assign_date,
        btrim(coalesce(a.fy_status, '')) AS fy_status
      FROM legacy_archive.webxl_task_assign a
      INNER JOIN dd_cp d ON d.pro_id = btrim(a.pro_id)
      ORDER BY btrim(a.pro_id),
        coalesce(
          NULLIF(trim(a.last_update), '')::timestamptz,
          NULLIF(trim(a.assign_date), '')::timestamptz,
          now()
        ) DESC
    )
    SELECT
      count(*) FILTER (
        WHERE status IN (
          '', 'todo', 'blocked', 'wait', 'waiting', 'assign', 'pending', 'panding', 'new', 'stop'
        )
      )::int AS upcoming,
      count(*) FILTER (
        WHERE status LIKE '%run%'
           OR status LIKE '%progress%'
           OR status IN ('inprogress', 'in progress', 'start', 'started', 'working')
      )::int AS in_progress,
      count(*) FILTER (
        WHERE status IN ('end', 'completed', 'done', 'finish', 'finished', 'closed')
      )::int AS completed,
      count(*) FILTER (
        WHERE status = 'task overdue'
           OR (
             coalesce(fy_status, '') <> '1'
             AND assign_date <> ''
             AND status NOT IN ('end', 'completed', 'done', 'finish', 'finished', 'closed')
           )
      )::int AS delay_projects,
      count(*) FILTER (
        WHERE assign_date <> ''
          AND qa_date = ''
          AND coalesce(fy_status, '') <> '1'
      )::int AS qa_verification,
      count(*) FILTER (
        WHERE qa_date <> ''
          AND fy_date = ''
          AND coalesce(fy_status, '') <> '1'
      )::int AS dep_verification
    FROM latest_assign
  `);
  const row = rows[0] || {};
  return {
    upcoming: Number(row.upcoming || 0),
    inProgress: Number(row.in_progress || 0),
    completed: Number(row.completed || 0),
    delayProjects: Number(row.delay_projects || 0),
    qaVerification: Number(row.qa_verification || 0),
    depVerification: Number(row.dep_verification || 0),
  };
}

export function fetchDdLegacyStatusCounts(): Promise<DdLegacyStatusCounts> {
  return withPpLegacyCache("dd-legacy-status-counts", DEFAULT_TTL_MS, loadDdLegacyStatusCounts);
}