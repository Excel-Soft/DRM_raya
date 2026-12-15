// Department "Overall Report" (old DRM dep_all_report_dep, func.php all_pms_dash_*_date): for one
// department and a date range, the old-DRM project pipeline section by section.
//   GET /api/pms/overall-report/departments      departments the viewer may pick (own, or all for admin / HOD)
//   GET /api/pms/overall-report?dep=&startDate=&endDate=
// Department scoping is the old one: a project / complaint belongs to a department when its service
// (webxl_quotation_services) has that dep_id. Data comes from the old-DRM archive (final as of 8 Dec
// 2026, when the old DRM was shut down) plus the same sections from this app
// (utils/department-new-app-sections.ts), read only.
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { normalizeRole } from "../utils/role-utils";
import { loadNewAppSections } from "../utils/department-new-app-sections";

/** Old department id of the viewer's active role; null = may choose any (admin / HOD / account manager). */
function ownDepId(role: string): string | null | undefined {
  const r = String(role || "").toLowerCase();
  if (["admin", "super_admin", "super_hod", "hod", "account_manager"].includes(r)) return null;
  const map: [string, string][] = [
    ["product_posting", "9"], ["posting_", "9"], ["dd_", "10"], ["dnd", "10"], ["seo_smm", "8"],
    ["it_", "13"], ["software", "27"], ["service", "5"], ["qa_", "20"], ["verification", "21"], ["media", "24"],
  ];
  for (const [p, id] of map) if (r.startsWith(p)) return id;
  return undefined;
}

// Old all_pms_dash_log_history_date(): the department's managers' first DRM login per day.
const ATTENDANCE_USERS: Record<string, string[]> = { "10": ["61", "112"], "9": ["52333", "68"] };

const day = (col: string) => `left(btrim(coalesce(${col}, '')), 10)`;

export function registerPmsOverallReportRoutes(app: Express) {
  app.get("/api/pms/overall-report/departments", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const own = ownDepId(normalizeRole((req.user as any).activeRoleId || (req.user as any).roleId || ""));
      const { rows } = await pool.query(
        `SELECT _legacy_pk AS id, regexp_replace(name, '^\\s+|\\s+$', '', 'g') AS name
           FROM legacy_archive.webxl_department ORDER BY _legacy_pk::int`,
      );
      res.json(own === null ? rows : rows.filter((r: any) => r.id === own));
    } catch (error) {
      console.error("Error fetching overall report departments:", error);
      res.status(500).json({ error: "Failed to fetch departments" });
    }
  });

  app.get("/api/pms/overall-report", async (req: Request, res: Response) => {
    const client = await pool.connect();
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const own = ownDepId(normalizeRole((req.user as any).activeRoleId || (req.user as any).roleId || ""));
      if (own === undefined) return res.status(403).json({ error: "Only department managers can view this report." });
      const dep = own ?? String(req.query.dep || "10");
      const start = String(req.query.startDate || "");
      const end = String(req.query.endDate || "");
      if (!/^\d+$/.test(dep) || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
        return res.status(400).json({ error: "Choose a start and end date." });
      }

      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = '60s'");
      await client.query("SET LOCAL jit = off");
      const p = [start, end]; // section queries: $1 = start, $2 = end
      const q = async (sql: string, params: any[] = p) => (await client.query(sql, params)).rows;

      // Services of the department; project names match on them (old LEFT JOIN ... ON name = project).
      await client.query(
        `CREATE TEMP TABLE dep_svc ON COMMIT DROP AS
           SELECT DISTINCT _legacy_pk AS id, btrim(name) AS name, nullif(btrim(min_day), '')::int AS min_day
             FROM legacy_archive.webxl_quotation_services WHERE btrim(coalesce(dep_id, '')) = $1`,
        [dep],
      );
      const company = (col: string) =>
        `(SELECT btrim(c.cname) FROM legacy_archive.webxl_company c
          WHERE c._source_table = 'webxl_company' AND c._legacy_pk = btrim(${col}) LIMIT 1)`;

      const statusRows = (where: string, dateCol: string) => q(
        `SELECT ${company("s.com_id")} AS company, btrim(s.product) AS project, ${day(dateCol)} AS date
           FROM legacy_archive.webxl_project_status s
          WHERE btrim(s.product) IN (SELECT name FROM dep_svc)
            AND ${day(dateCol)} >= $1 AND ${day(dateCol)} <= $2 ${where}
          ORDER BY s._legacy_pk::bigint DESC`,
      );
      // task_assign rows of the department's projects (webxl_create_project.project = service name)
      const taskRows = (where: string, dateCol: string, extra = "") => q(
        `SELECT ${company("cp.com_id")} AS company, btrim(cp.project) AS project, ${day(dateCol)} AS date ${extra}
           FROM legacy_archive.webxl_task_assign a
           JOIN legacy_archive.webxl_create_project cp ON btrim(cp.pro_id) = btrim(a.pro_id)
          WHERE btrim(cp.project) IN (SELECT name FROM dep_svc)
            AND ${day(dateCol)} >= $1 AND ${day(dateCol)} <= $2 ${where}
          ORDER BY a._legacy_pk::bigint DESC`,
      );

      const attendanceUsers = ATTENDANCE_USERS[dep] || [];
      // old-DRM logins (webxl_log_history) + logins to this app (drm.login_audit), one row per manager per day
      const attendance = attendanceUsers.length
        ? await q(
            `WITH m AS (
               SELECT x.id AS legacy_id, l.modern_id FROM unnest($1::text[]) x(id)
                 LEFT JOIN migration_meta.migration_legacy_ids l
                   ON l.entity_type = 'user' AND l.legacy_table = 'webxl_user' AND l.legacy_id = x.id
             ),
             ev AS (
               SELECT btrim(l.user_id) AS legacy_id, left(l.log_date, 10) AS date
                 FROM legacy_archive.webxl_log_history l
                WHERE btrim(l.user_id) = ANY($1::text[]) AND left(l.log_date, 10) >= $2 AND left(l.log_date, 10) <= $3
               UNION ALL
               SELECT m.legacy_id, to_char(a.created_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD')
                 FROM m JOIN drm.login_audit a ON a.user_id::text = m.modern_id
                WHERE a.event = 'login_success'
                  AND (a.created_at AT TIME ZONE 'Asia/Karachi')::date BETWEEN $2::date AND $3::date
             )
             SELECT DISTINCT ON (ev.legacy_id, ev.date)
                    COALESCE(nullif(btrim(du.full_name), ''), btrim(u.name), ev.legacy_id) AS name, ev.date
               FROM ev
               LEFT JOIN legacy_archive.webxl_user u ON u.user_id = ev.legacy_id
               LEFT JOIN m ON m.legacy_id = ev.legacy_id
               LEFT JOIN drm.users du ON du.id::text = m.modern_id
              ORDER BY ev.legacy_id, ev.date`,
            [attendanceUsers, start, end],
          )
        : [];

      const received = await statusRows("", "s.upload_doc");
      const unApproved = await statusRows(`AND btrim(s.status) = 'verify Data' AND btrim(s.mag_verify) = '0'`, "s.upload_doc");
      const approved = await statusRows(`AND btrim(s.status) = 'Start Work' AND btrim(s.mag_verify) = '1'`, "s.vfy_date");

      // Total Running: tasks assigned in the range, one row per company (old GROUP BY com_id).
      const runningAll = await taskRows("", "a.assign_date", ", btrim(cp.com_id) AS com_id");
      const seen = new Set<string>();
      const running = runningAll.filter((r: any) => (seen.has(r.com_id) ? false : (seen.add(r.com_id), true)));

      const ended = `AND btrim(a.stauts) = 'End' AND btrim(a.mng_status) = 'complete'`;
      const qaReceived = await taskRows(ended, "a.mng_date");
      const qaApproved = await taskRows(`${ended} AND btrim(a.qa_status) = '1'`, "a.qa_date");
      const qaReject = await taskRows(`${ended} AND btrim(a.qa_status) = '0'`, "a.qa_date");
      const completed = await taskRows(
        `${ended} AND btrim(a.qa_status) = '1' AND btrim(a.fy_status) = '1'`, "a.fy_date",
        `, ${day("a.qa_date")} AS qa_date`,
      );

      // Delay: due date (created + service min_day) falls in the range and verification isn't done.
      const delay = await q(
        `SELECT ${company("cp.com_id")} AS company, btrim(cp.project) AS project, to_char(due, 'YYYY-MM-DD') AS date
           FROM (
             SELECT DISTINCT ON (btrim(cp.pro_id)) cp.*,
                    (left(cp.create_data, 10)::date + coalesce(sv.min_day, 0)) AS due
               FROM legacy_archive.webxl_create_project cp
               JOIN dep_svc sv ON sv.name = btrim(cp.project)
              WHERE btrim(coalesce(cp.pro_id, '')) <> '' AND cp.create_data ~ '^\\d{4}-\\d{2}-\\d{2}'
                -- verification not done (one set, not a lookup per project)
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
        `SELECT ${company("k.com_id")} AS company, btrim(coalesce(k.priority, '')) AS priority, ${day(dateCol)} AS date
           FROM legacy_archive.webxl_complaints k
          WHERE btrim(k.service) IN (SELECT id FROM dep_svc)
            AND ${day(dateCol)} >= $1 AND ${day(dateCol)} <= $2 ${where}
          ORDER BY k._legacy_pk::bigint DESC`,
      );
      const compliant = await complaints("", "k.create_date");
      const resolved = await complaints(`AND btrim(k.dep_status) = 'Resolved'`, "k.dep_resolved");

      // The old DRM was shut down after 8 Dec 2026: add the same sections from this app.
      const n = await loadNewAppSections(client, dep, start, end);
      await client.query("COMMIT");
      const asDay = (rows: any[]) => rows.map((r) => ({
        ...r, date: String(r.date || "").slice(0, 10), ...(r.qa_date !== undefined ? { qa_date: String(r.qa_date || "").slice(0, 10) } : {}),
      }));
      // Total Running stays one row per company across both
      const runningCompanies = new Set(running.map((r: any) => String(r.company || "").toLowerCase()));
      const runningNew = n.running.filter((r) => {
        const k = String(r.company || "").toLowerCase();
        return runningCompanies.has(k) ? false : (runningCompanies.add(k), true);
      });

      res.json({
        dep,
        sections: {
          attendance,
          received: [...asDay(n.received), ...received],
          unApproved: [...asDay(n.unApproved), ...unApproved],
          approved: [...asDay(n.approved), ...approved],
          running: [...asDay(runningNew), ...running],
          qaReceived: [...asDay(n.qaReceived), ...qaReceived],
          qaApproved: [...asDay(n.qaApproved), ...qaApproved],
          qaReject: [...asDay(n.qaReject), ...qaReject],
          delay: [...asDay(n.delay), ...delay],
          completed: [...asDay(n.completed), ...completed],
          compliant: [...asDay(n.compliant), ...compliant],
          resolved: [...asDay(n.resolved), ...resolved],
        },
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("Error building overall report:", error);
      res.status(500).json({ error: "Failed to build the overall report" });
    } finally {
      client.release();
    }
  });
}
