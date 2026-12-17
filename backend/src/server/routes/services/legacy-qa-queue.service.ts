import { pool } from "../../db";
import { invalidatePpLegacyCache, withPpLegacyCache } from "./pp-legacy-cache";
import { legacyProjectInvoices, qtyFromTitle } from "./legacy-project-invoice";
import { departmentTypeMatchesFamily, type ProjectDeptFamily } from "@shared/project-department-variants";

/**
 * Old-DRM (legacy_archive.webxl_task_assign) tasks that the executive ended but QA
 * never reviewed, for the QA dashboard's "Old DRM" tab.
 *
 * Old DRM was shut down on 2026-12-08, so these rows never change any more — only
 * QA's own decisions (drm.legacy_task_qa_reviews) do. The candidate list is cached
 * for 10 minutes and reviewed tasks are removed on every read.
 *
 * A task is a candidate when:
 *  - stauts = 'End' (executive finished it), qa_date empty (QA never done),
 *    fy_status <> '1' and fy_date empty (Verification Manager hasn't closed the task);
 *  - its project has no task with fy_status = '1' (Verification Manager hasn't
 *    closed the project — same "project closed" rule as the Delay Project report);
 *  - the project is a D&D / Product Posting / SEO-SMM / AI project;
 *  - it ended on or after LEGACY_QA_FROM.
 */
export const LEGACY_QA_FROM = "2026-09-01";
const DEPARTMENTS: Array<[ProjectDeptFamily, string]> = [
  ["product_posting", "PRODUCT_POSTING"],
  ["dnd", "DND"],
  ["seo_smm", "SEO_SMM"],
  ["ai", "AI"],
];
/** One code per department family (LEGACY-9 -> PRODUCT_POSTING, …); null when not a QA department. */
function qaDept(dept: string | null | undefined): string | null {
  for (const [fam, code] of DEPARTMENTS) if (departmentTypeMatchesFamily(dept, fam)) return code;
  return null;
}
const CACHE_KEY = "legacy-qa-candidates";
const CACHE_TTL_MS = 10 * 60_000;

export type LegacyQaRow = {
  taskId: string;
  legacyTaskPk: string;
  legacyProId: string;
  source: "legacy";
  title: string;
  projectName: string;
  status: string;
  managerApproved: boolean;
  departmentType: string;
  companyName: string;
  projectId: string;
  assignee: { id: string | null; name: string };
  executiveSubmittedAt: string | null;
  links: string[];
  invoiceNumber: string | null;
  qty: number | null;
};

async function loadCandidates(): Promise<LegacyQaRow[]> {
  // Done in small steps: one big join over legacy_archive (no indexes on the trimmed
  // text keys) planned badly and took 5-10s; each step here is an index lookup or a
  // single seq scan of a small table.
  const q = async (sql: string, params: unknown[]) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = '20s'");
      const r = await client.query(sql, params);
      await client.query("COMMIT");
      return r.rows as any[];
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  };

  const tasks = await q(
    `SELECT a._legacy_pk::text AS pk, btrim(a.pro_id) AS pro, btrim(a.user_id) AS uid, btrim(a.task_id) AS tid,
            nullif(btrim(coalesce(a.soft_task_name, '')), '') AS soft_name,
            lower(btrim(coalesce(a.mng_status, ''))) AS mng,
            nullif(btrim(a.last_update), '') AS last_update,
            btrim(coalesce(nullif(btrim(a.final_links), ''), nullif(btrim(a.links), ''), '')) AS links
       FROM legacy_archive.webxl_task_assign a
      WHERE a._source_table = 'webxl_task_assign'
        AND btrim(coalesce(a.stauts, '')) = 'End'
        AND btrim(coalesce(a.qa_date, '')) = ''
        AND btrim(coalesce(a.fy_status, '')) <> '1'
        AND btrim(coalesce(a.fy_date, '')) = ''
        AND btrim(coalesce(a.last_update, '')) >= $1
      ORDER BY btrim(a.last_update) DESC, a._legacy_pk DESC`,
    [LEGACY_QA_FROM],
  );
  if (!tasks.length) return [];
  const pros = Array.from(new Set(tasks.map((t) => t.pro)));

  const [fyClosed, projMap, cps] = await Promise.all([
    // Verification Manager closed the project (any of its tasks has fy_status = 1).
    q(
      `SELECT DISTINCT btrim(a.pro_id) AS pro FROM legacy_archive.webxl_task_assign a
        WHERE btrim(coalesce(a.fy_status, '')) = '1' AND btrim(a.pro_id) = ANY($1::text[])`,
      [pros],
    ),
    q(
      `SELECT m.legacy_id AS pro, p.id::text AS project_id, p.name, p.department_type, p.customer_id::text AS customer_id
         FROM migration_meta.migration_legacy_ids m
         JOIN drm.projects p ON p.id = m.modern_id::uuid
        WHERE m.entity_type = 'create_project_row' AND m.legacy_table = 'webxl_create_project'
          AND m.legacy_id = ANY($1::text[])`,
      [pros],
    ),
    q(
      `SELECT DISTINCT ON (btrim(cp.pro_id)) btrim(cp.pro_id) AS pro, btrim(cp.com_id) AS com_id
         FROM legacy_archive.webxl_create_project cp WHERE btrim(cp.pro_id) = ANY($1::text[])`,
      [pros],
    ),
  ]);
  const closed = new Set(fyClosed.map((r) => r.pro));
  const proj = new Map<string, any>();
  for (const r of projMap) {
    const code = qaDept(r.department_type);
    if (code && !proj.has(r.pro)) proj.set(r.pro, { ...r, department_type: code });
  }
  const keep = tasks.filter((t) => !closed.has(t.pro) && proj.has(t.pro));
  if (!keep.length) return [];

  const comIds = Array.from(new Set(cps.map((r) => r.com_id).filter(Boolean)));
  const tids = Array.from(new Set(keep.map((t) => t.tid).filter(Boolean)));
  const uids = Array.from(new Set(keep.map((t) => t.uid).filter(Boolean)));
  const custIds = Array.from(new Set(Array.from(proj.values()).map((p) => p.customer_id).filter(Boolean)));
  const [coms, tls, wus, ums, custs] = await Promise.all([
    comIds.length
      ? q(`SELECT btrim(id) AS id, cname FROM legacy_archive.webxl_company WHERE btrim(id) = ANY($1::text[])`, [comIds])
      : Promise.resolve([]),
    tids.length
      ? q(`SELECT btrim(id) AS id, name FROM legacy_archive.webxl_tasks_list WHERE btrim(id) = ANY($1::text[])`, [tids])
      : Promise.resolve([]),
    uids.length
      ? q(`SELECT btrim(user_id) AS id, name FROM legacy_archive.webxl_user WHERE btrim(user_id) = ANY($1::text[])`, [uids])
      : Promise.resolve([]),
    uids.length
      ? q(
          `SELECT m.legacy_id AS id, u.id::text AS user_id, coalesce(u.full_name, u.name, u.username) AS name
             FROM migration_meta.migration_legacy_ids m
             JOIN drm.users u ON u.id = m.modern_id::uuid
            WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = ANY($1::text[])`,
          [uids],
        )
      : Promise.resolve([]),
    custIds.length
      ? q(`SELECT id::text AS id, company_name FROM drm.customers WHERE id = ANY($1::uuid[])`, [custIds])
      : Promise.resolve([]),
  ]);
  const comOfPro = new Map(cps.map((r) => [r.pro, r.com_id]));
  const comName = new Map(coms.map((r) => [r.id, r.cname]));
  const taskName = new Map(tls.map((r) => [r.id, r.name]));
  const legacyUser = new Map(wus.map((r) => [r.id, r.name]));
  const modernUser = new Map(ums.map((r) => [r.id, r]));
  const custName = new Map(custs.map((r) => [r.id, r.company_name]));

  const invoices = await legacyProjectInvoices(Array.from(new Set(keep.map((t) => t.pro))));

  const seen = new Set<string>();
  const out: LegacyQaRow[] = [];
  for (const t of keep) {
    if (seen.has(t.pk)) continue;
    seen.add(t.pk);
    const p = proj.get(t.pro);
    const mu = modernUser.get(t.uid);
    const links = String(t.links || "")
      .split(/[\s,]+/)
      .map((x) => x.trim())
      .filter((x) => /^https?:\/\//i.test(x));
    const ts = t.last_update ? new Date(String(t.last_update).replace(" ", "T") + "+05:00") : null;
    out.push({
      taskId: `legacy-qa-${t.pk}`,
      legacyTaskPk: t.pk,
      legacyProId: t.pro,
      source: "legacy",
      title: String(String(taskName.get(t.tid) || "").trim() || t.soft_name || `Task ${t.tid}`),
      projectName: String(p.name || ""),
      status: "End",
      managerApproved: t.mng === "complete",
      departmentType: String(p.department_type || ""),
      companyName: String(custName.get(p.customer_id) || comName.get(comOfPro.get(t.pro)) || p.name || "N/A"),
      projectId: String(p.project_id),
      assignee: { id: mu?.user_id || null, name: String(mu?.name || legacyUser.get(t.uid) || "Unknown") },
      executiveSubmittedAt: ts && !Number.isNaN(ts.getTime()) ? ts.toISOString() : null,
      links,
      invoiceNumber: invoices.get(t.pro)?.invoiceNumber || null,
      qty: (p.department_type === "PRODUCT_POSTING" ? qtyFromTitle(taskName.get(t.tid) || t.soft_name) : null)
        ?? invoices.get(t.pro)?.qty ?? null,
    });
  }
  return out;
}

function getCandidates(): Promise<LegacyQaRow[]> {
  return withPpLegacyCache(CACHE_KEY, CACHE_TTL_MS, loadCandidates);
}

async function reviewedPks(): Promise<Set<string>> {
  const { rows } = await pool.query(`SELECT legacy_task_pk FROM drm.legacy_task_qa_reviews`);
  return new Set(rows.map((r: any) => String(r.legacy_task_pk)));
}

/** Pending old-DRM tasks for QA (not yet reviewed in the new app). */
export async function listLegacyQaQueue(opts: {
  search?: string;
  department?: string;
  limit?: number;
  offset?: number;
}): Promise<{ data: LegacyQaRow[]; total: number; deptCounts: Record<string, number> }> {
  const [all, done] = await Promise.all([getCandidates(), reviewedPks()]);
  const q = String(opts.search || "").trim().toLowerCase();
  const dep = String(opts.department || "").trim().toUpperCase();
  const searched = all.filter((r) => {
    if (done.has(r.legacyTaskPk)) return false;
    if (!q) return true;
    return [r.companyName, r.title, r.projectName, r.assignee.name, r.legacyProId, r.invoiceNumber]
      .some((s) => String(s || "").toLowerCase().includes(q));
  });
  const deptCounts: Record<string, number> = { all: searched.length };
  for (const r of searched) deptCounts[r.departmentType] = (deptCounts[r.departmentType] || 0) + 1;
  const filtered = dep && dep !== "ALL" ? searched.filter((r) => r.departmentType === dep) : searched;
  const limit = Math.min(Math.max(Number(opts.limit) || 50, 1), 200);
  const offset = Math.max(Number(opts.offset) || 0, 0);
  return { data: filtered.slice(offset, offset + limit), total: filtered.length, deptCounts };
}

export async function countLegacyQaPending(): Promise<number> {
  const [all, done] = await Promise.all([getCandidates(), reviewedPks()]);
  return all.filter((r) => !done.has(r.legacyTaskPk)).length;
}

/** QA marks an old-DRM task complete. Returns null when the task isn't a pending candidate. */
export async function completeLegacyQa(
  legacyTaskPk: string,
  userId: string | null,
  level?: string | null,
  remarks?: string | null,
): Promise<LegacyQaRow | null> {
  const all = await getCandidates();
  const row = all.find((r) => r.legacyTaskPk === legacyTaskPk);
  if (!row) return null;
  const { rowCount } = await pool.query(
    `INSERT INTO drm.legacy_task_qa_reviews
       (legacy_task_pk, legacy_pro_id, modern_project_id, action, qa_level, qa_remarks, reviewed_by)
     VALUES ($1, $2, $3::uuid, 'complete', $4, $5, $6::uuid)
     ON CONFLICT (legacy_task_pk) DO NOTHING`,
    [legacyTaskPk, row.legacyProId, row.projectId, level || null, remarks || null, userId || null],
  );
  return rowCount ? row : null;
}

/** Old-DRM tasks QA completed in the new app, newest first (for the "Complete" tab). */
export async function listLegacyQaCompleted(limit = 200): Promise<any[]> {
  const { rows } = await pool.query(
    `SELECT r.legacy_task_pk, r.legacy_pro_id, r.qa_level, r.qa_remarks, r.reviewed_at,
            p.name AS project_name, coalesce(c.company_name, p.name) AS company_name
       FROM drm.legacy_task_qa_reviews r
       LEFT JOIN drm.projects p ON p.id = r.modern_project_id
       LEFT JOIN drm.customers c ON c.id = p.customer_id
      ORDER BY r.reviewed_at DESC
      LIMIT $1`,
    [limit],
  );
  const byPk = new Map((await getCandidates()).map((r) => [r.legacyTaskPk, r]));
  return rows.map((r: any) => {
    const c = byPk.get(String(r.legacy_task_pk));
    return {
      taskId: `legacy-qa-${r.legacy_task_pk}`,
      source: "legacy",
      qaReviewedAt: r.reviewed_at,
      title: c?.title || r.project_name || `Old DRM task ${r.legacy_task_pk}`,
      name: c?.title || r.project_name,
      companyName: r.company_name || c?.companyName || "N/A",
      projectId: c?.projectId || null,
      assignee: c?.assignee || { id: null, name: "Unknown" },
      vmComment: r.qa_remarks || "",
      departmentType: c?.departmentType || null,
      legacyProId: r.legacy_pro_id,
      qty: c?.qty ?? null,
      invoiceNumber: c?.invoiceNumber || null,
    };
  });
}

export function invalidateLegacyQaCache() {
  invalidatePpLegacyCache(CACHE_KEY);
}
