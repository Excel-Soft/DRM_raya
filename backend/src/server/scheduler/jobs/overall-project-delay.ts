// Replaces old DRM emails/overallprojectdelay.php ("URGENT: N Projects Delayed"): every open
// project of the last 3 months with at least one delayed stage, with the days per stage.
// Data: the rules of the app's Delay Projects screen (GET /api/drm/delay-projects ->
// utils/delay-project-legacy.ts fetchLegacyDelayProjectsDetailed, section "all"): old-DRM projects
// created in the last 3 months, not verified (no task with fy_status 1), hosting/domain services
// excluded; each stage's start/finish from the latest status_hod / project_status / task_assign row;
// badge = days past start + offset. A project is delayed when any badge is more than 0 (old rule).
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

// Same parsing / badge math as the util (parseTs, delayBadge).
function parseTs(raw: string | null | undefined): Date | null {
  if (!raw || !String(raw).trim()) return null;
  const d = new Date(String(raw).trim().replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? null : d;
}
function delayDays(start: Date | null, finish: Date | null, offsetDays: number, now: Date): number {
  if (!start) return 0;
  const deadline = new Date(start);
  deadline.setUTCDate(deadline.getUTCDate() + offsetDays);
  const end = finish ?? now;
  if (finish && end.getTime() <= deadline.getTime()) return 0;
  return Math.max(0, Math.ceil((end.getTime() - deadline.getTime()) / 86_400_000));
}
/** The old wall-clock text was parsed as server-local time; read it back the same way. */
const wallDate = (d: Date | null) =>
  d ? `${String(d.getDate()).padStart(2, "0")}-${String(d.getMonth() + 1).padStart(2, "0")}-${d.getFullYear()}` : "";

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
  hod AS (
    SELECT DISTINCT ON (h.com_id) h.com_id, h.create_date, h.update_date
      FROM legacy_archive.webxl_status_hod h
     WHERE h.com_id IN (SELECT com_id FROM open_projects)
     ORDER BY h.com_id, NULLIF(trim(h.id), '')::bigint DESC NULLS LAST
  ),
  ps AS (
    SELECT DISTINCT ON (s.com_id, s.pro_id) s.com_id, s.pro_id, s.pro_update, s.upload_doc, s.vfy_date, s.assign_date
      FROM legacy_archive.webxl_project_status s
     WHERE s.pro_id IN (SELECT pro_id FROM open_projects)
     ORDER BY s.com_id, s.pro_id, NULLIF(trim(s.id), '')::bigint DESC NULLS LAST
  ),
  ta AS (
    SELECT DISTINCT ON (a.pro_id) a.pro_id, a.assign_date, a.last_update, a.qa_date, a.fy_date
      FROM legacy_archive.webxl_task_assign a
     WHERE a.pro_id IN (SELECT pro_id FROM open_projects)
     ORDER BY a.pro_id, NULLIF(trim(a.id), '')::bigint DESC NULLS LAST
  )
  SELECT b.pro_id, b.project, b.create_data, b.company, b.dep_name, b.min_day,
         hod.create_date AS hod_create, hod.update_date AS hod_update,
         ps.pro_update AS vas_start, ps.upload_doc AS vas_finish, ps.vfy_date AS dep_app_finish, ps.assign_date AS dep_na_finish,
         ta.assign_date AS task_start, ta.last_update AS task_finish, ta.qa_date, ta.fy_date
    FROM open_projects b
    LEFT JOIN hod ON hod.com_id = b.com_id
    LEFT JOIN ps ON ps.com_id = b.com_id AND ps.pro_id = b.pro_id
    LEFT JOIN ta ON ta.pro_id = b.pro_id
   ORDER BY NULLIF(trim(b.pro_id), '')::bigint DESC NULLS LAST`;

export const overallProjectDelayJob = catalogJob("overall_project_delay", async ({ now }) => {
  const { day } = pktDay(now);
  const { rows, utilTotal } = await readOnly(async (c) => {
    const rows = (await c.query(SQL, [EXCLUDED_PROJECTS])).rows;
    const util = await fetchLegacyDelayProjectsDetailed({ section: "all", page: 1, pageSize: 1 }, c as unknown as Pool);
    return { rows, utilTotal: util.total };
  }, true);

  const stageCounts: Record<string, number> = {
    hod: 0, vasDocs: 0, depApp: 0, notAssigned: 0, notStarted: 0, qaPending: 0, verification: 0, deadline: 0,
  };
  const projects = rows.flatMap((r: any) => {
    const createDate = parseTs(r.create_data);
    const minDay = parseInt(String(r.min_day || "0"), 10) || 0;
    const qaStart = parseTs(r.task_finish); // util: qa_start = task last_update
    // [stage label, stageCounts key (null = not in the old email's stats), days] in the old email's order
    const stages: [string, string | null, number][] = [
      ["HOD Approval", "hod", delayDays(parseTs(r.hod_create), parseTs(r.hod_update), 1, now)],
      ["VAS Documents", "vasDocs", delayDays(parseTs(r.vas_start), parseTs(r.vas_finish), 1, now)],
      ["Department Approval", "depApp", delayDays(parseTs(r.vas_finish), parseTs(r.dep_app_finish), 1, now)],
      ["Department Not Assigned", "notAssigned", delayDays(parseTs(r.dep_app_finish), parseTs(r.dep_na_finish), 2, now)],
      ["Task Not Started", "notStarted", delayDays(parseTs(r.task_start), parseTs(r.task_finish), 1, now)],
      ["Department Not Ended", null, delayDays(qaStart, parseTs(r.qa_date), 1, now)],
      ["QA Pending", "qaPending", delayDays(qaStart, parseTs(r.qa_date), 1, now)],
      ["Verification Pending", "verification", delayDays(parseTs(r.qa_date), parseTs(r.fy_date), 1, now)],
      ["Project Deadline", "deadline", delayDays(createDate, parseTs(r.fy_date), minDay || 1, now)],
    ];
    const delays = stages.filter(([, , d]) => d > 0);
    if (!delays.length) return [];
    delays.forEach(([, key]) => { if (key) stageCounts[key]++; });
    return [{
      createdDate: wallDate(createDate),
      company: String(r.company || "N/A"),
      project: String(r.project || ""),
      department: String(r.dep_name || "N/A").replace(/\s+/g, " ").trim(),
      delays: delays.map(([stage, , days]) => ({ stage, days })),
    }];
  });

  const data = { report: { date: fmtDayMonDash(day) }, delayed: { count: projects.length }, stageCounts, projects };
  const check = rows.length === utilTotal ? "" : ` (Delay Projects screen counts ${utilTotal} open projects)`;
  return {
    messages: [{ data }],
    summary: `${projects.length} delayed of ${rows.length} open projects${check}`,
    // the old cron sent nothing when no project was delayed
    skipReason: projects.length === 0 ? "No delayed projects" : undefined,
  };
});
