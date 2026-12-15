// Replaces old DRM emails/overall_dev_dep_report.php (17:32, D&D) and overall_posting_dep_report.php
// (17:35, P&P): today's 12 department dashboard sections.
// Data: the same rules as the app's department "Overall Report" (routes/pms-overall-report-routes.ts,
// GET /api/pms/overall-report?dep=&startDate=today&endDate=today), a port of the old
// all_pms_dash_*_date functions over the old-DRM archive (final as of 8 Dec 2026), plus the same
// sections from this app (loadNewAppSections).
// Department = projects / complaints whose service (webxl_quotation_services) has dep_id 10 / 9.
// Attendance: the department managers' first old-DRM login of the day (webxl_log_history, as the
// screen) plus their first login to this app today (drm.login_audit), whichever is earlier.
import type { PoolClient } from "pg";
import { catalogJob } from "./old-email-catalog";
import { fmtDayMon, fmtDmy, legacyCompanySql, pickDepartment, pktDay, readOnly } from "./pms-email-shared";
import { loadNewAppSections } from "../../utils/department-new-app-sections";

// Old all_pms_dash_log_history_date(): the department's managers (old user ids).
const ATTENDANCE_USERS: Record<string, string[]> = { "10": ["61", "112"], "9": ["52333", "68"] };

const day = (col: string) => `left(btrim(coalesce(${col}, '')), 10)`;
const DEP_SVC = `dep_svc AS MATERIALIZED (
  SELECT DISTINCT _legacy_pk AS id, btrim(name) AS name, nullif(btrim(min_day), '')::int AS min_day
    FROM legacy_archive.webxl_quotation_services WHERE btrim(coalesce(dep_id, '')) = $3)`;

type Row = Record<string, any>;

async function loadSections(c: PoolClient, depId: string, today: string, from: Date, to: Date) {
  const p = [today, today, depId]; // $1 = start, $2 = end, $3 = dep
  const q = async (sql: string, params: any[] = p): Promise<Row[]> => (await c.query(sql, params)).rows;

  const statusRows = (where: string, dateCol: string) => q(
    `WITH ${DEP_SVC}
     SELECT ${legacyCompanySql("s.com_id")} AS company, btrim(s.product) AS project, btrim(${dateCol}) AS date
       FROM legacy_archive.webxl_project_status s
      WHERE btrim(s.product) IN (SELECT name FROM dep_svc)
        AND ${day(dateCol)} >= $1 AND ${day(dateCol)} <= $2 ${where}
      ORDER BY s._legacy_pk::bigint DESC`,
  );
  const taskRows = (where: string, dateCol: string, extra = "") => q(
    `WITH ${DEP_SVC}
     SELECT ${legacyCompanySql("cp.com_id")} AS company, btrim(cp.project) AS project, ${day(dateCol)} AS date ${extra}
       FROM legacy_archive.webxl_task_assign a
       JOIN legacy_archive.webxl_create_project cp ON btrim(cp.pro_id) = btrim(a.pro_id)
      WHERE btrim(cp.project) IN (SELECT name FROM dep_svc)
        AND ${day(dateCol)} >= $1 AND ${day(dateCol)} <= $2 ${where}
      ORDER BY a._legacy_pk::bigint DESC`,
  );

  const managers = ATTENDANCE_USERS[depId] || [];
  const attendance = managers.length
    ? await q(
        `WITH m AS (
           SELECT l.legacy_id, l.modern_id FROM unnest($1::text[]) x(id)
             LEFT JOIN migration_meta.migration_legacy_ids l
               ON l.entity_type = 'user' AND l.legacy_table = 'webxl_user' AND l.legacy_id = x.id
         ),
         old AS (
           SELECT btrim(l.user_id) AS legacy_id, min(btrim(l.log_date)) AS at
             FROM legacy_archive.webxl_log_history l
            WHERE btrim(l.user_id) = ANY($1::text[]) AND left(l.log_date, 10) = $2
            GROUP BY 1
         ),
         app AS (
           SELECT m.legacy_id, to_char(min(a.created_at) AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI:SS') AS at
             FROM m JOIN drm.login_audit a ON a.user_id::text = m.modern_id
            WHERE a.event = 'login_success' AND a.created_at >= $3 AND a.created_at < $4
            GROUP BY 1
         )
         SELECT COALESCE(nullif(btrim(u.full_name), ''), u.name, btrim(wu.name), x.id) AS name,
                (SELECT min(v) FROM unnest(ARRAY[old.at, app.at]) v) AS date
           FROM unnest($1::text[]) x(id)
           LEFT JOIN m ON m.legacy_id = x.id
           LEFT JOIN drm.users u ON u.id::text = m.modern_id
           LEFT JOIN legacy_archive.webxl_user wu ON wu.user_id = x.id
           LEFT JOIN old ON old.legacy_id = x.id
           LEFT JOIN app ON app.legacy_id = x.id
          WHERE old.at IS NOT NULL OR app.at IS NOT NULL
          ORDER BY 2`,
        [managers, today, from, to],
      )
    : [];

  const received = await statusRows("", "s.upload_doc");
  const unApproved = await statusRows(`AND btrim(s.status) = 'verify Data' AND btrim(s.mag_verify) = '0'`, "s.upload_doc");
  const approved = await statusRows(`AND btrim(s.status) = 'Start Work' AND btrim(s.mag_verify) = '1'`, "s.vfy_date");

  // Total Running: tasks assigned today, one row per company (old GROUP BY com_id).
  const runningAll = await taskRows("", "a.assign_date", ", btrim(cp.com_id) AS com_id");
  const seen = new Set<string>();
  const running = runningAll.filter((r) => (seen.has(r.com_id) ? false : (seen.add(r.com_id), true)));

  const ended = `AND btrim(a.stauts) = 'End' AND btrim(a.mng_status) = 'complete'`;
  const qaReceived = await taskRows(ended, "a.mng_date");
  const qaApproved = await taskRows(`${ended} AND btrim(a.qa_status) = '1'`, "a.qa_date");
  const qaReject = await taskRows(`${ended} AND btrim(a.qa_status) = '0'`, "a.qa_date");
  const completed = await taskRows(
    `${ended} AND btrim(a.qa_status) = '1' AND btrim(a.fy_status) = '1'`, "a.fy_date",
    `, ${day("a.qa_date")} AS qa_date`,
  );

  // Delay: due date (created + service min_day) is today and verification isn't done.
  const delay = await q(
    `WITH ${DEP_SVC}
     SELECT ${legacyCompanySql("cp.com_id")} AS company, btrim(cp.project) AS project, to_char(due, 'YYYY-MM-DD') AS date
       FROM (
         SELECT DISTINCT ON (btrim(cp.pro_id)) cp.*,
                (left(cp.create_data, 10)::date + coalesce(sv.min_day, 0)) AS due
           FROM legacy_archive.webxl_create_project cp
           JOIN dep_svc sv ON sv.name = btrim(cp.project)
          WHERE btrim(coalesce(cp.pro_id, '')) <> '' AND cp.create_data ~ '^\\d{4}-\\d{2}-\\d{2}'
            AND btrim(cp.pro_id) NOT IN (
              SELECT btrim(a.pro_id) FROM legacy_archive.webxl_task_assign a
               WHERE btrim(coalesce(a.fy_status, '')) = '1' AND a.pro_id IS NOT NULL)
            -- verified in this app after the old DRM was shut down
            AND NOT EXISTS (
              SELECT 1 FROM migration_meta.migration_legacy_ids m JOIN drm.tasks t ON t.project_id = m.modern_id::uuid
               WHERE m.entity_type = 'create_project_row' AND m.legacy_table = 'webxl_create_project'
                 AND m.legacy_id = btrim(cp.pro_id) AND t.verification_reviewed_at IS NOT NULL)
          ORDER BY btrim(cp.pro_id)
       ) cp
      WHERE due >= $1::date AND due <= $2::date
      ORDER BY nullif(regexp_replace(cp.pro_id, '[^0-9]', '', 'g'), '')::bigint DESC NULLS LAST`,
  );

  const complaints = (where: string, dateCol: string) => q(
    `WITH ${DEP_SVC}
     SELECT ${legacyCompanySql("k.com_id")} AS company, btrim(coalesce(k.priority, '')) AS priority, ${day(dateCol)} AS date
       FROM legacy_archive.webxl_complaints k
      WHERE btrim(k.service) IN (SELECT id FROM dep_svc)
        AND ${day(dateCol)} >= $1 AND ${day(dateCol)} <= $2 ${where}
      ORDER BY k._legacy_pk::bigint DESC`,
  );
  const compliant = await complaints("", "k.create_date");
  const resolved = await complaints(`AND btrim(k.dep_status) = 'Resolved'`, "k.dep_resolved");

  return { delay, attendance, received, unApproved, approved, running, qaReceived, qaApproved, qaReject, completed, compliant, resolved };
}

const PROJECT_COLS = [{ name: "S.No" }, { name: "Company Name" }, { name: "Project" }, { name: "Date" }];
const cellsRow = (values: (string | number)[]) => ({ isGroup: false, groupLabel: "", cells: values.map((v) => ({ value: String(v ?? "") })) });
const section = (title: string, rows: ReturnType<typeof cellsRow>[], count: number, columns = PROJECT_COLS, isAlert = false) =>
  ({ title, count, isAlert, columns, rows });
const projectRows = (list: Row[], withTime = false) =>
  list.map((r, i) => cellsRow([i + 1, r.company || "-", r.project || "-", fmtDmy(r.date, withTime)]));

export const departmentDailyDashboardJob = catalogJob("department_daily_dashboard", async ({ options, now }) => {
  const dep = pickDepartment(options.department);
  const { day: today, from, to } = pktDay(now);
  const s = await readOnly(async (c) => {
    const old = await loadSections(c, dep.depId, today, from, to);
    const now = await loadNewAppSections(c, dep.depId, today, today);
    // Total Running: one row per company across both (old GROUP BY com_id).
    const seen = new Set(old.running.map((r) => String(r.company || "").toLowerCase()));
    const running = [...old.running, ...now.running.filter((r) => {
      const k = String(r.company || "").toLowerCase();
      return seen.has(k) ? false : (seen.add(k), true);
    })];
    return {
      attendance: old.attendance, running,
      delay: [...now.delay, ...old.delay], received: [...now.received, ...old.received],
      unApproved: [...now.unApproved, ...old.unApproved], approved: [...now.approved, ...old.approved],
      qaReceived: [...now.qaReceived, ...old.qaReceived], qaApproved: [...now.qaApproved, ...old.qaApproved],
      qaReject: [...now.qaReject, ...old.qaReject], completed: [...now.completed, ...old.completed],
      compliant: [...now.compliant, ...old.compliant], resolved: [...now.resolved, ...old.resolved],
    };
  });

  // Total Running: grouped by project (old email: sorted by project, "PROJECT (n)" headings).
  const running = [...s.running].sort((a, b) => String(a.project || "").localeCompare(String(b.project || "")));
  const perProject = new Map<string, number>();
  running.forEach((r) => perProject.set(r.project, (perProject.get(r.project) || 0) + 1));
  const runningRows: ReturnType<typeof cellsRow>[] = [];
  let current: string | null = null;
  running.forEach((r, i) => {
    if (r.project !== current) {
      current = r.project;
      runningRows.push({ isGroup: true, groupLabel: `${String(r.project || "-").toUpperCase()} (${perProject.get(r.project)})`, cells: [] });
    }
    runningRows.push(cellsRow([i + 1, r.company || "-", r.project || "-", fmtDmy(r.date)]));
  });

  const sections = [
    section("Delay Projects", projectRows(s.delay), s.delay.length, PROJECT_COLS, true),
    section("Drm Attendance Report", s.attendance.map((r, i) => cellsRow([i + 1, r.name || "-", fmtDmy(r.date, true)])),
      s.attendance.length, [{ name: "S.No" }, { name: "Name" }, { name: "Date" }]),
    section("Total Recieved", projectRows(s.received, true), s.received.length),
    section("Total Un-Approved", projectRows(s.unApproved), s.unApproved.length),
    section("Total Approved", projectRows(s.approved), s.approved.length),
    section("Total Running", runningRows, s.running.length),
    section("QA Recieved", projectRows(s.qaReceived), s.qaReceived.length),
    section("QA Approved", projectRows(s.qaApproved), s.qaApproved.length),
    section("QA Reject / Changing", projectRows(s.qaReject), s.qaReject.length),
    section("Total Completed Projects",
      s.completed.map((r, i) => cellsRow([i + 1, r.company || "-", r.project || "-", fmtDmy(r.qa_date), fmtDmy(r.date)])), s.completed.length),
    section("Total Compliant", s.compliant.map((r, i) => cellsRow([i + 1, r.company || "-", r.priority || "-", fmtDmy(r.date)])), s.compliant.length),
    section("Resolved Compliant", s.resolved.map((r, i) => cellsRow([i + 1, r.company || "-", r.priority || "-", fmtDmy(r.date)])), s.resolved.length),
  ];

  const data = { report: { date: fmtDayMon(today) }, department: { name: dep.short }, sections };
  return {
    messages: [{ data }],
    summary: `${dep.short}: ` + sections.map((x) => `${x.title} ${x.count}`).join(", "),
  };
});
