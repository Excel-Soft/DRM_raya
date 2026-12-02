// Department "Performance System" report (old DRM performance page, func.php user_id_monthly_rep_view,
// non-sales branch). For a manager's team, in a date range:
//   GET /api/pms/performance-report/users      Select User list (the manager's team)
//   GET /api/pms/performance-report?userId=All|<id>&startDate=&endDate=
//     All  -> one row per team member: working hours (8 x days without Sundays), task / spent / free time
//     user -> one row per task assigned in the range: date, company, task / spent / free time,
//             attendance in / out / late, links, status (+ totals)
// Tasks come from the old DRM (webxl_task_assign, via the user id mapping) and the new app (drm.tasks).
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { normalizeRole, isManagerialRole } from "../utils/role-utils";
import { DEPARTMENT_TEAM_ROLES, listDepartmentTeamIds } from "../middleware/penalty-permission";

const FULL_ACCESS = ["admin", "super_admin", "super_hod", "hod"];

function activeRole(req: Request): string {
  const u = req.user as any;
  return normalizeRole(u?.activeRoleId || u?.roleId || u?.role || "");
}

/** The people this viewer may report on: a department manager's team, everyone for admin / HOD, else self. */
async function allowedUserIds(req: Request): Promise<string[] | null> {
  const me = String((req.user as any)?.userId || "");
  const role = activeRole(req);
  const teamRoles = DEPARTMENT_TEAM_ROLES[role];
  if (teamRoles) return Array.from(new Set([me, ...(await listDepartmentTeamIds(teamRoles))]));
  if (FULL_ACCESS.includes(role)) return null;
  if (isManagerialRole(role)) {
    const { rows } = await pool.query(`SELECT id::text AS id FROM drm.users WHERE under_works = $1 AND is_active = true`, [me]);
    return Array.from(new Set([me, ...rows.map((r: any) => r.id)]));
  }
  return [me];
}

/** Days in [start, end] without Sundays (old report: 8 working hours per day). */
function workingDays(start: string, end: string): number {
  const s = new Date(`${start}T00:00:00Z`);
  const e = new Date(`${end}T00:00:00Z`);
  let n = 0;
  for (let d = s; d <= e; d = new Date(d.getTime() + 86_400_000)) if (d.getUTCDay() !== 0) n++;
  return n;
}

const hm = (min: number) => `${Math.floor(Math.max(0, min) / 60)}:${String(Math.round(Math.max(0, min) % 60)).padStart(2, "0")}`;

export function registerPmsPerformanceReportRoutes(app: Express) {
  app.get("/api/pms/performance-report/users", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const ids = await allowedUserIds(req);
      const { rows } = await pool.query(
        `SELECT id::text AS id, COALESCE(full_name, name, username) AS name
           FROM drm.users
          WHERE is_active = true AND ($1::text[] IS NULL OR id::text = ANY($1::text[]))
          ORDER BY 2`,
        [ids],
      );
      res.json(rows);
    } catch (error) {
      console.error("Error fetching performance users:", error);
      res.status(500).json({ error: "Failed to fetch users" });
    }
  });

  app.get("/api/pms/performance-report", async (req: Request, res: Response) => {
    const client = await pool.connect();
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const startDate = String(req.query.startDate || "");
      const endDate = String(req.query.endDate || "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
        return res.status(400).json({ error: "Choose a start and end date." });
      }
      const allowed = await allowedUserIds(req);
      const userId = String(req.query.userId || "All");
      let userIds: string[];
      if (userId === "All") {
        if (allowed === null) {
          const { rows } = await client.query(`SELECT id::text AS id FROM drm.users WHERE is_active = true`);
          userIds = rows.map((r: any) => r.id);
        } else userIds = allowed;
      } else {
        if (allowed !== null && !allowed.includes(userId)) return res.status(403).json({ error: "Not in your team." });
        userIds = [userId];
      }
      const days = workingDays(startDate, endDate);

      await client.query("BEGIN");
      await client.query("SET LOCAL jit = off");
      await client.query("SET LOCAL statement_timeout = '60s'");
      const { rows } = await client.query(
        `WITH legacy_users AS MATERIALIZED (
           SELECT btrim(m.legacy_id) AS legacy_uid, m.modern_id AS user_id
             FROM migration_meta.migration_legacy_ids m
            WHERE m.entity_type = 'user' AND m.modern_id = ANY($1::text[])
         ),
         legacy_tasks AS MATERIALIZED (
           SELECT lu.user_id, a._legacy_pk AS task_key, btrim(a.pro_id) AS pro_id,
                  CASE WHEN a.assign_date ~ '^\\d{4}-\\d{2}-\\d{2}' THEN left(a.assign_date, 19)::timestamp END AS assigned_at,
                  COALESCE(NULLIF(regexp_replace(coalesce(a.hours, ''), '[^0-9]', '', 'g'), '')::int, 0) * 60
                    + COALESCE(NULLIF(regexp_replace(coalesce(a.min, ''), '[^0-9]', '', 'g'), '')::int, 0) AS task_min,
                  -- totalTimespent is "h:m:s" or "Nd hh:mm:ss"
                  CASE
                    WHEN btrim(coalesce(a."totalTimespent", '')) ~ '^[0-9]+d [0-9]+:[0-9]+:[0-9]+$' THEN
                      split_part(btrim(a."totalTimespent"), 'd', 1)::int * 1440
                      + split_part(split_part(btrim(a."totalTimespent"), ' ', 2), ':', 1)::int * 60
                      + split_part(split_part(btrim(a."totalTimespent"), ' ', 2), ':', 2)::int
                    WHEN btrim(coalesce(a."totalTimespent", '')) ~ '^[0-9]+:[0-9]+(:[0-9]+)?$' THEN
                      split_part(btrim(a."totalTimespent"), ':', 1)::int * 60 + split_part(btrim(a."totalTimespent"), ':', 2)::int
                    ELSE 0
                  END AS spent_min,
                  nullif(btrim(a.stauts), '') AS status
             FROM legacy_archive.webxl_task_assign a
             JOIN legacy_users lu ON lu.legacy_uid = btrim(a.user_id)
            WHERE a.assign_date >= $2 AND a.assign_date < ($3::date + 1)::text
         ),
         legacy_links AS MATERIALIZED (
           SELECT btrim(l.task_id) AS task_key, count(*)::int AS n
             FROM legacy_archive.webxl_task_links l
            WHERE btrim(l.task_id) IN (SELECT task_key FROM legacy_tasks) AND btrim(coalesce(l.link, '')) <> ''
            GROUP BY 1
         ),
         -- company of each old project, looked up once (a per-row lookup scanned webxl_create_project each time)
         legacy_company AS MATERIALIZED (
           SELECT DISTINCT ON (btrim(cp.pro_id)) btrim(cp.pro_id) AS pro_id, c.cname
             FROM legacy_archive.webxl_create_project cp
             JOIN legacy_archive.webxl_company c ON c._legacy_pk = btrim(cp.com_id)
            WHERE btrim(cp.pro_id) IN (SELECT pro_id FROM legacy_tasks)
            ORDER BY btrim(cp.pro_id)
         ),
         tasks AS (
           SELECT lt.user_id, lt.assigned_at, lc.cname AS company, lt.task_min, lt.spent_min,
                  COALESCE(ll.n, 0) AS links, lt.status
             FROM legacy_tasks lt
             LEFT JOIN legacy_links ll ON ll.task_key = lt.task_key
             LEFT JOIN legacy_company lc ON lc.pro_id = lt.pro_id
           UNION ALL
           SELECT t.assigned_to_user_id::text, t.created_at,
                  COALESCE(cu.company_name, inv.company_name, p.name),
                  COALESCE(substring(coalesce(t.notes, '') from '"duration"\\s*:\\s*"?([0-9]+)')::int, 0),
                  COALESCE((SELECT sum(tl.duration_minutes) FROM drm.task_time_logs tl WHERE tl.task_id = t.id), 0)::int,
                  (SELECT count(*)::int FROM drm.task_files f WHERE f.task_id = t.id AND f.file_url IS NULL AND coalesce(f.description, '') <> ''),
                  t.status::text
             FROM drm.tasks t
             LEFT JOIN drm.projects p ON p.id = t.project_id
             LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
             LEFT JOIN drm.customers cu ON cu.id = COALESCE(p.customer_id, inv.customer_id)
            WHERE coalesce(t.is_deleted, false) = false
              AND t.assigned_to_user_id::text = ANY($1::text[])
              AND t.created_at >= $2::date AND t.created_at < ($3::date + 1)
         )
         SELECT t.*, COALESCE(u.full_name, u.name, u.username) AS user_name,
                att.check_in, att.check_out, att.late_minutes
           FROM tasks t
           LEFT JOIN drm.users u ON u.id::text = t.user_id
           LEFT JOIN drm.attendance att ON att.user_id::text = t.user_id AND att.date::date = t.assigned_at::date
          ORDER BY t.assigned_at DESC NULLS LAST`,
        [userIds, startDate, endDate],
      );
      await client.query("COMMIT");

      const free = (r: any) => Math.abs((Number(r.task_min) || 0) - (Number(r.spent_min) || 0));
      const workingHours = 8 * days;

      if (userId === "All") {
        const names = new Map<string, string>();
        const { rows: us } = await pool.query(
          `SELECT id::text AS id, COALESCE(full_name, name, username) AS name FROM drm.users WHERE id::text = ANY($1::text[]) AND is_active = true`,
          [userIds],
        );
        for (const u of us) names.set(u.id, u.name);
        const agg = new Map<string, { task: number; spent: number; free: number; tasks: number }>();
        for (const r of rows) {
          const a = agg.get(r.user_id) || { task: 0, spent: 0, free: 0, tasks: 0 };
          a.task += Number(r.task_min) || 0;
          a.spent += Number(r.spent_min) || 0;
          a.free += free(r);
          a.tasks += 1;
          agg.set(r.user_id, a);
        }
        const team = Array.from(names.entries())
          .map(([id, name]) => {
            const a = agg.get(id) || { task: 0, spent: 0, free: 0, tasks: 0 };
            return { userId: id, name, tasks: a.tasks, taskTime: hm(a.task), spentTime: hm(a.spent), freeTime: hm(a.free) };
          })
          .sort((x, y) => y.tasks - x.tasks || x.name.localeCompare(y.name));
        return res.json({ mode: "team", days, workingHours, rows: team });
      }

      let tTask = 0, tSpent = 0, tFree = 0, tLinks = 0;
      const out = rows.map((r: any, i: number) => {
        tTask += Number(r.task_min) || 0;
        tSpent += Number(r.spent_min) || 0;
        tFree += free(r);
        tLinks += Number(r.links) || 0;
        return {
          no: i + 1,
          date: r.assigned_at,
          company: r.company || "-",
          taskTime: hm(Number(r.task_min) || 0),
          spentTime: hm(Number(r.spent_min) || 0),
          freeTime: `${free(r)} minute`,
          checkIn: r.check_in,
          checkOut: r.check_out,
          lateMinutes: r.late_minutes,
          links: Number(r.links) || 0,
          status: r.status || "-",
        };
      });
      res.json({
        mode: "user",
        days,
        workingHours,
        rows: out,
        totals: { taskTime: hm(tTask), spentTime: hm(tSpent), freeTime: hm(tFree), links: tLinks },
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("Error building performance report:", error);
      res.status(500).json({ error: "Failed to build the performance report" });
    } finally {
      client.release();
    }
  });
}
