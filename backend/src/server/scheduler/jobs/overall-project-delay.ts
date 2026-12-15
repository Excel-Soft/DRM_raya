// Replaces old DRM emails/overallprojectdelay.php ("URGENT: N Projects Delayed"): every open
// project of the last 3 months with at least one delayed stage, with the days per stage.
// Data: the rules of the app's Delay Projects screen (GET /api/drm/delay-projects ->
// utils/delay-project-legacy.ts fetchLegacyDelayProjectsDetailed, section "all"): old-DRM projects
// created in the last 3 months, not verified (no task with fy_status 1), hosting/domain services
// excluded. Each stage's start/finish comes from the row the old func.php helper picks (see the
// CTEs below) and its days follow calculateDelay (whole days past start + offset); a project is
// delayed when any stage has more than 0 days (old rule).
//
// Why not just page through fetchLegacyDelayProjectsDetailed: its list query looks up the latest
// rows with correlated sub-selects on unindexed old tables (~165 ms per project, and OFFSET pages
// pay for every skipped row too), so the full list (~450 projects) cannot fit the 20 s statement
// limit. The same CTE and lookups are run here set-based (one pass per table); the util itself is
// still called (page size 1) for its project total, which must equal ours.
import type { Pool } from "pg";
import { fetchLegacyDelayProjectsDetailed } from "../../utils/delay-project-legacy";
import { catalogJob } from "./old-email-catalog";
import { fmtDayMonDash, pktDay, readOnly } from "./pms-email-shared";

// Same list as utils/delay-project-legacy.ts (not exported there).
const EXCLUDED_PROJECTS = [
  "Domain Registration", "1 Year", "country Base Domain", "On Request (Custom Price)", "Pk Domain (2 Years)",
  "Hosting Plan", "Aluminum Hosting Plan", "Copper Hosting Plan", "Silver Hosting Plan", "Gold Hosting Plan",
  "Diamond Hosting Plan", "Platinum Hosting Plan", "SSL Certificate", "Cloud Vps Professional", "Cloud Vps Business",
];

// Old func.php calculateDelay works on whole days (dates formatted d-m-Y, today at midnight):
// no start -> no delay; deadline = start + offset days; finished on/before it -> 0, otherwise
// the days from the deadline to the finish (or today when not finished).
// New-app timestamps (timestamptz -> Date) are read as Pakistan dates; old-DRM text is wall-clock.
type Ts = string | Date | null | undefined;
const pktIso = (d: Date) => new Date(d.getTime() + 5 * 3_600_000).toISOString().slice(0, 10);
function dayNum(raw: Ts): number | null {
  const text = raw instanceof Date ? (Number.isNaN(raw.getTime()) ? "" : pktIso(raw)) : String(raw ?? "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (!m || m[1] === "0000") return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86_400_000;
}
function delayDays(start: Ts, finish: Ts, offsetDays: number, today: number): number {
  const s = dayNum(start);
  if (s === null) return 0;
  const deadline = s + offsetDays;
  const f = dayNum(finish);
  return Math.max(0, (f ?? today) - deadline);
}
const wallDate = (raw: Ts) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw instanceof Date ? pktIso(raw) : String(raw ?? "").trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : "";
};

const SQL = `
  WITH open_projects AS MATERIALIZED (
    SELECT cp.pro_id, cp.com_id, cp.project, cp.create_data, co.cname AS company, qs.min_day, d.name AS dep_name
      FROM legacy_archive.webxl_create_project cp
      LEFT JOIN legacy_archive.webxl_company co ON co.id = cp.com_id
      LEFT JOIN legacy_archive.webxl_quotation_services qs ON qs.name = cp.project
      LEFT JOIN legacy_archive.webxl_department d ON d.id = qs.dep_id
      LEFT JOIN legacy_archive.webxl_user u ON u.user_id = cp.user_id
      LEFT JOIN legacy_archive.webxl_task_assign ta ON ta.pro_id = cp.pro_id
     WHERE cp.pro_id IS NOT NULL AND trim(cp.pro_id) <> ''
       AND cp.project <> ALL ($1::text[])
       AND NULLIF(trim(cp.create_data), '')::timestamp > NOW() - INTERVAL '3 months'
     GROUP BY cp.pro_id, cp.com_id, cp.project, cp.create_data, cp.user_id, co.cname, qs.dep_id, qs.min_day, d.name, u.name
    HAVING COALESCE(SUM(CASE WHEN trim(coalesce(ta.fy_status, '')) = '1' THEN 1 ELSE 0 END), 0) = 0
  ),
  -- One row per stage, picked like the old func.php helpers: HodDayDEP_PopUp takes the latest
  -- status_hod row; the others take the first row (lowest id) their WHERE matches.
  hod AS (
    SELECT DISTINCT ON (h.com_id) h.com_id, h.create_date, h.update_date
      FROM legacy_archive.webxl_status_hod h
     WHERE h.com_id IN (SELECT com_id FROM open_projects)
     ORDER BY h.com_id, NULLIF(trim(h.id), '')::bigint DESC NULLS LAST
  ),
  ps_rows AS MATERIALIZED (
    SELECT s.id, s.com_id, s.pro_id, s.status, s.mag_verify, s.pro_update, s.upload_doc, s.vfy_date, s.assign_date
      FROM legacy_archive.webxl_project_status s
     WHERE s.pro_id IN (SELECT pro_id FROM open_projects)
  ),
  ps AS (          -- VASDOcDay2 / VASDOcDayDEP2
    SELECT DISTINCT ON (com_id, pro_id) com_id, pro_id, pro_update, upload_doc, vfy_date
      FROM ps_rows ORDER BY com_id, pro_id, NULLIF(trim(id), '')::bigint ASC NULLS LAST
  ),
  psw AS (         -- DepAssginDayDEP2: status 'Start Work' and manager verified
    SELECT DISTINCT ON (com_id, pro_id) com_id, pro_id, vfy_date, assign_date
      FROM ps_rows WHERE status = 'Start Work' AND trim(coalesce(mag_verify, '')) = '1'
     ORDER BY com_id, pro_id, NULLIF(trim(id), '')::bigint ASC NULLS LAST
  ),
  ta_rows AS MATERIALIZED (
    SELECT a.id, a.pro_id, a.assign_date, a.last_update, a.stauts, a.mng_status, a.mng_date, a.qa_status, a.qa_date, a.fy_date
      FROM legacy_archive.webxl_task_assign a
     WHERE a.pro_id IN (SELECT pro_id FROM open_projects)
  ),
  ta AS (          -- DepAssginDayUSERSide2: any task
    SELECT DISTINCT ON (pro_id) pro_id, assign_date, last_update
      FROM ta_rows ORDER BY pro_id, NULLIF(trim(id), '')::bigint ASC NULLS LAST
  ),
  ta_end AS (      -- Dep_Not_Assign_Qa: task ended by the executive, not 'Just Task End'
    SELECT DISTINCT ON (pro_id) pro_id, last_update, mng_date
      FROM ta_rows WHERE stauts = 'End' AND mng_status <> 'Just Task End'
     ORDER BY pro_id, NULLIF(trim(id), '')::bigint ASC NULLS LAST
  ),
  ta_mng AS (      -- DepAssginDayUSERSideQA2: manager completed
    SELECT DISTINCT ON (pro_id) pro_id, mng_date, qa_date
      FROM ta_rows WHERE mng_status = 'complete'
     ORDER BY pro_id, NULLIF(trim(id), '')::bigint ASC NULLS LAST
  ),
  ta_qa AS (       -- DepAssginDayUSERSideVerify2: QA approved
    SELECT DISTINCT ON (pro_id) pro_id, qa_date, fy_date
      FROM ta_rows WHERE trim(coalesce(qa_status, '')) = '1'
     ORDER BY pro_id, NULLIF(trim(id), '')::bigint ASC NULLS LAST
  )
  SELECT b.pro_id, b.project, b.create_data, b.company, b.dep_name, b.min_day,
         hod.create_date AS hod_create, hod.update_date AS hod_update,
         ps.pro_update AS vas_start, ps.upload_doc AS vas_finish, ps.vfy_date AS dep_app_finish,
         psw.vfy_date AS dna_start, psw.assign_date AS dna_finish,
         ta.assign_date AS task_start, ta.last_update AS task_finish,
         ta_end.last_update AS dne_start, ta_end.mng_date AS dne_finish,
         ta_mng.mng_date AS qa_start, ta_mng.qa_date AS qa_finish,
         ta_qa.qa_date AS vfy_start, ta_qa.fy_date AS vfy_finish
    FROM open_projects b
    LEFT JOIN hod ON hod.com_id = b.com_id
    LEFT JOIN ps ON ps.com_id = b.com_id AND ps.pro_id = b.pro_id
    LEFT JOIN psw ON psw.com_id = b.com_id AND psw.pro_id = b.pro_id
    LEFT JOIN ta ON ta.pro_id = b.pro_id
    LEFT JOIN ta_end ON ta_end.pro_id = b.pro_id
    LEFT JOIN ta_mng ON ta_mng.pro_id = b.pro_id
    LEFT JOIN ta_qa ON ta_qa.pro_id = b.pro_id
   ORDER BY NULLIF(trim(b.pro_id), '')::bigint DESC NULLS LAST`;

// Projects created in this app (not migrated from the old DRM), same stages and old rules:
// HOD = invoice/GM created -> HOD approved (the project only exists once approved, so its
// creation counts as the approval when the date is missing); VAS = project created -> first
// document upload; Department Approval = upload -> documents approved; Not Assigned = approved ->
// executive assigned / first task; then the first task's status history (InProgress,
// READY_FOR_QA -> Completed), QA (sent_to_qa_at -> qa_reviewed_at) and verification
// (qa_reviewed_at -> verification_reviewed_at). Open = no verified task (like fy_status 1).
// min_day / department come from the old quotation services by service name, like the old cron.
const MODERN_SQL = `
WITH np AS MATERIALIZED (
  SELECT p.id, p.created_at, p.customer_id, p.invoice_id, p.gm_id, p.department_type,
         coalesce(nullif(trim(p.service_type), ''), nullif(trim(inv.service_type), ''), p.name) AS project,
         coalesce(nullif(trim(c.company_name), ''), nullif(trim(inv.company_name), ''), nullif(trim(g.company_name), '')) AS company,
         coalesce(inv.created_at, g.created_at) AS hod_start, coalesce(inv.hod_approved_at, g.hod_approved_at, p.created_at) AS hod_finish
    FROM drm.projects p
    LEFT JOIN drm.customers c ON c.id = p.customer_id
    LEFT JOIN drm.product_posting_invoices inv ON inv.id::text = p.invoice_id::text
    LEFT JOIN drm.gm_entries g ON g.id::text = p.gm_id::text
   WHERE p.created_at > NOW() - INTERVAL '3 months'
     AND NOT coalesce(p.is_deleted, false)
     AND coalesce(p.status, '') NOT IN ('Cancelled', 'Completed')
     AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids m
                      WHERE m.entity_type = 'create_project_row' AND m.legacy_table = 'webxl_create_project'
                        AND m.modern_id = p.id::text)
),
t AS MATERIALIZED (
  SELECT tk.id, tk.project_id, tk.created_at, tk.timer_started_at, tk.sent_to_qa_at, tk.qa_reviewed_at, tk.verification_reviewed_at
    FROM drm.tasks tk WHERE tk.project_id IN (SELECT id FROM np) AND NOT coalesce(tk.is_deleted, false)
),
open_np AS (   -- old rule: a project with any verified task is closed
  SELECT np.* FROM np WHERE NOT EXISTS (SELECT 1 FROM t WHERE t.project_id = np.id AND t.verification_reviewed_at IS NOT NULL)
),
h AS MATERIALIZED (
  SELECT x.task_id, x.to_status, min(x.changed_at) AS at
    FROM drm.task_status_history x WHERE x.task_id IN (SELECT id FROM t) GROUP BY 1, 2
),
docs AS (
  SELECT d.project_id, min(d.created_at) AS uploaded, max(d.updated_at) FILTER (WHERE d.status = 'APPROVED') AS approved
    FROM drm.project_documents d WHERE d.project_id IN (SELECT id FROM np) GROUP BY 1
),
ft AS (        -- first task of the project (old helpers take the first task_assign row)
  SELECT DISTINCT ON (project_id) * FROM t ORDER BY project_id, created_at, id
),
wf AS (SELECT w.project_id, min(w.assigned_at) AS assigned_at FROM drm.product_posting_workflows w WHERE w.project_id IN (SELECT id FROM np) GROUP BY 1)
SELECT o.id AS pro_id, o.project, o.company, o.department_type,
       qs.min_day, coalesce(dn.name, dq.name) AS dep_name,
       o.created_at AS create_ts, o.hod_start, o.hod_finish,
       o.created_at AS vas_start, docs.uploaded AS vas_finish, docs.approved AS dep_app_finish,
       docs.approved AS dna_start, coalesce(wf.assigned_at, ft.created_at) AS dna_finish,
       ft.created_at AS task_start, coalesce((SELECT h.at FROM h WHERE h.task_id = ft.id AND h.to_status = 'InProgress'), ft.timer_started_at) AS task_finish,
       (SELECT h.at FROM h WHERE h.task_id = ft.id AND h.to_status = 'READY_FOR_QA') AS dne_start,
       (SELECT h.at FROM h WHERE h.task_id = ft.id AND h.to_status = 'Completed') AS dne_finish,
       ft.sent_to_qa_at AS qa_start, ft.qa_reviewed_at AS qa_finish,
       ft.qa_reviewed_at AS vfy_start, ft.verification_reviewed_at AS vfy_finish
  FROM open_np o
  LEFT JOIN docs ON docs.project_id = o.id
  LEFT JOIN ft ON ft.project_id = o.id
  LEFT JOIN wf ON wf.project_id = o.id
  LEFT JOIN LATERAL (SELECT s.min_day, s.dep_id FROM legacy_archive.webxl_quotation_services s WHERE lower(s.name) = lower(o.project) LIMIT 1) qs ON true
  LEFT JOIN legacy_archive.webxl_department dq ON dq.id = qs.dep_id
  LEFT JOIN legacy_archive.webxl_department dn ON o.department_type ~ '^LEGACY-[0-9]+$' AND dn.id = substring(o.department_type FROM 8)
 WHERE o.project <> ALL ($1::text[])
 ORDER BY o.created_at DESC`;

// The old DRM was shut down after 8 Dec 2026: old projects still open then carry on in this app
// (documents uploaded here, old tasks moved into drm.tasks). Per old project (legacy pro_id):
// what happened here, used to fill the stages the old data left unfinished.
const CONTINUED_SQL = `
  WITH m AS MATERIALIZED (
    SELECT m.legacy_id AS pro_id, m.modern_id::uuid AS pid
      FROM migration_meta.migration_legacy_ids m
     WHERE m.entity_type = 'create_project_row' AND m.legacy_table = 'webxl_create_project'
       AND m.legacy_id = ANY($1::text[])
  ),
  t AS MATERIALIZED (
    SELECT tk.id, tk.project_id, tk.created_at, tk.timer_started_at, tk.sent_to_qa_at, tk.qa_reviewed_at, tk.verification_reviewed_at
      FROM drm.tasks tk WHERE tk.project_id IN (SELECT pid FROM m) AND NOT coalesce(tk.is_deleted, false)
  ),
  h AS MATERIALIZED (
    SELECT x.task_id, x.to_status, min(x.changed_at) AS at
      FROM drm.task_status_history x WHERE x.task_id IN (SELECT id FROM t) GROUP BY 1, 2
  ),
  ft AS (SELECT DISTINCT ON (project_id) * FROM t ORDER BY project_id, created_at, id),
  docs AS (
    SELECT d.project_id, min(d.created_at) AS uploaded, max(d.updated_at) FILTER (WHERE d.status = 'APPROVED') AS approved
      FROM drm.project_documents d WHERE d.project_id IN (SELECT pid FROM m) GROUP BY 1
  ),
  wf AS (SELECT w.project_id, min(w.assigned_at) AS assigned_at FROM drm.product_posting_workflows w WHERE w.project_id IN (SELECT pid FROM m) GROUP BY 1)
  SELECT m.pro_id,
         EXISTS (SELECT 1 FROM t WHERE t.project_id = m.pid AND t.verification_reviewed_at IS NOT NULL) AS verified,
         docs.uploaded, docs.approved, coalesce(wf.assigned_at, ft.created_at) AS assigned,
         ft.created_at AS task_start,
         coalesce((SELECT h.at FROM h WHERE h.task_id = ft.id AND h.to_status = 'InProgress'), ft.timer_started_at) AS task_finish,
         (SELECT h.at FROM h WHERE h.task_id = ft.id AND h.to_status = 'READY_FOR_QA') AS dne_start,
         (SELECT h.at FROM h WHERE h.task_id = ft.id AND h.to_status = 'Completed') AS dne_finish,
         ft.sent_to_qa_at AS qa_start, ft.qa_reviewed_at AS qa_finish, ft.verification_reviewed_at AS vfy_finish
    FROM m
    LEFT JOIN docs ON docs.project_id = m.pid
    LEFT JOIN ft ON ft.project_id = m.pid
    LEFT JOIN wf ON wf.project_id = m.pid`;

const blank = (v: unknown) => v === null || v === undefined || String(v).trim() === "";
/** Fill an old project's unfinished stages with what happened in this app after the shutdown. */
function continueInNewApp(r: any, n: any) {
  const fill = (k: string, v: unknown) => { if (blank(r[k]) && !blank(v)) r[k] = v; };
  fill("vas_finish", n.uploaded);
  fill("dep_app_finish", n.approved);
  fill("dna_finish", n.assigned);
  if (blank(r.task_start)) { fill("task_start", n.task_start); }
  fill("task_finish", n.task_finish);
  if (blank(r.dne_start)) { fill("dne_start", n.dne_start); }
  fill("dne_finish", n.dne_finish);
  if (blank(r.qa_start)) { fill("qa_start", n.qa_start); }
  fill("qa_finish", n.qa_finish);
  if (blank(r.vfy_start)) { fill("vfy_start", n.qa_finish); }
  fill("vfy_finish", n.vfy_finish);
}

const DEPT_LABEL: Record<string, string> = { DND: "D&D Department", PRODUCT_POSTING: "Product Posting", SOFTWARE: "Software", IT: "IT", AI: "AI" };

export const overallProjectDelayJob = catalogJob("overall_project_delay", async ({ now }) => {
  const { day } = pktDay(now);
  const today = dayNum(day)!;
  let closedHere = 0;
  const { rows, legacyCount, modernCount, utilTotal } = await readOnly(async (c) => {
    const oldRows = (await c.query(SQL, [EXCLUDED_PROJECTS])).rows;
    const continued = new Map<string, any>(
      (await c.query(CONTINUED_SQL, [oldRows.map((r: any) => String(r.pro_id).trim())])).rows.map((n: any) => [String(n.pro_id), n]),
    );
    // verified in this app = closed (like fy_status 1); otherwise fill the unfinished stages
    const legacyRows = oldRows.filter((r: any) => {
      const n = continued.get(String(r.pro_id).trim());
      if (!n) return true;
      if (n.verified) return false;
      continueInNewApp(r, n);
      return true;
    });
    closedHere = oldRows.length - legacyRows.length;
    const modernRows = (await c.query(MODERN_SQL, [EXCLUDED_PROJECTS])).rows.map((r: any) => ({
      ...r,
      create_data: r.create_ts,
      dep_name: r.dep_name || DEPT_LABEL[String(r.department_type || "")] || r.department_type,
      isNew: true,
    }));
    const rows = [...modernRows, ...legacyRows];
    const util = await fetchLegacyDelayProjectsDetailed({ section: "all", page: 1, pageSize: 1 }, c as unknown as Pool);
    return { rows, legacyCount: oldRows.length, modernCount: modernRows.length, utilTotal: util.total };
  }, true);

  const stageCounts: Record<string, number> = {
    hod: 0, vasDocs: 0, depApp: 0, notAssigned: 0, notStarted: 0, qaPending: 0, verification: 0, deadline: 0,
  };
  const projects = rows.flatMap((r: any) => {
    // old: min_day of the quotation service, 0 when missing; finish = verification finish
    const minDay = parseInt(String(r.min_day || "0"), 10) || 0;
    // [stage label, stageCounts key (null = not in the old email's stats), days] in the old email's order
    const stages: [string, string | null, number][] = [
      ["HOD Approval", "hod", delayDays(r.hod_create, r.hod_update, 1, today)],
      ["VAS Documents", "vasDocs", delayDays(r.vas_start, r.vas_finish, 1, today)],
      ["Department Approval", "depApp", delayDays(r.vas_finish, r.dep_app_finish, 1, today)],
      ["Department Not Assigned", "notAssigned", delayDays(r.dna_start, r.dna_finish, 2, today)],
      ["Task Not Started", "notStarted", delayDays(r.task_start, r.task_finish, 1, today)],
      ["Department Not Ended", null, delayDays(r.dne_start, r.dne_finish, 1, today)],
      ["QA Pending", "qaPending", delayDays(r.qa_start, r.qa_finish, 1, today)],
      ["Verification Pending", "verification", delayDays(r.vfy_start, r.vfy_finish, 1, today)],
      ["Project Deadline", "deadline", delayDays(r.create_data, r.vfy_finish, minDay, today)],
    ];
    const delays = stages.filter(([, , d]) => d > 0);
    if (!delays.length) return [];
    delays.forEach(([, key]) => { if (key) stageCounts[key]++; });
    return [{
      createdDate: wallDate(r.create_data),
      company: String(r.company || "N/A"),
      project: String(r.project || ""),
      department: String(r.dep_name || "N/A").replace(/\s+/g, " ").trim(),
      delays: delays.map(([stage, , days]) => ({ stage, days })),
      isNew: !!r.isNew,
    }];
  });

  const data = { report: { date: fmtDayMonDash(day) }, delayed: { count: projects.length }, stageCounts, projects };
  const check = legacyCount === utilTotal ? "" : ` (Delay Projects screen counts ${utilTotal} old-DRM open projects)`;
  const newDelayed = projects.filter((p) => p.isNew).length;
  return {
    messages: [{ data }],
    summary: `${projects.length} delayed of ${rows.length} open projects (new app: ${newDelayed} of ${modernCount}; ${closedHere} old projects verified in the new app left out)${check}`,
    // the old cron sent nothing when no project was delayed
    skipReason: projects.length === 0 ? "No delayed projects" : undefined,
  };
});
