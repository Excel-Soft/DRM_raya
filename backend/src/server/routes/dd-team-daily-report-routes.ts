// D&D manager dashboard "Daily Report" (old DRM monthlyComFiilterddPP = "Daily Report"):
// today's tasks of the department's projects, grouped per executive.
//   GET /api/dd-manager/team-daily-report?dep=10
// Old rules: shift 09:00, 450 working minutes (9h - 1.5h break). A person's free time =
// min(now - max(login, 09:00), 450) - time spent on today's tasks (never negative); each task row
// shows that free time split evenly over the person's tasks. Tasks: old-DRM webxl_task_assign rows
// assigned today on the department's projects + new-app tasks created today on D&D projects.
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { sqlDepartmentFamilyIn } from "@shared/project-department-variants";
import { normalizeRole, isManagerialRole } from "../utils/role-utils";
import { DEPARTMENT_TEAM_ROLES, listDepartmentTeamIds } from "../middleware/penalty-permission";
import { taskStatusHistoryRepository } from "../repositories/task-status-history.repository";
import { notifyTaskAssignee } from "../utils/task-notifications";
import { taskTimeLogsRepository } from "../repositories/task-time-logs.repository";
import { getAssignedSeconds } from "./task-execution-routes";

/** Start of the report period: today, this week (Monday) or this month. */
function periodStart(period: string): Date {
  const pk = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Karachi" }));
  pk.setHours(0, 0, 0, 0);
  if (period === "yesterday") pk.setDate(pk.getDate() - 1);
  if (period === "week") pk.setDate(pk.getDate() - ((pk.getDay() + 6) % 7));
  if (period === "month") pk.setDate(1);
  return pk;
}
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Working days (no Sundays) from start to today, inclusive. */
function workingDaysSince(start: Date): number {
  const today = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Karachi" }));
  let n = 0;
  for (let d = new Date(start); d <= today; d.setDate(d.getDate() + 1)) if (d.getDay() !== 0) n++;
  return n;
}

const SHIFT_START_MIN = 9 * 60;
const WORK_MINUTES = 9 * 60 - 90;

const hhmm = (min: number) => {
  const m = Math.max(0, Math.round(min));
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

/** "Nd hh:mm:ss" / "h:m:s" -> minutes */
function durMinutes(v: string | null | undefined): number {
  const s = String(v || "").trim();
  let m = /^(\d+)d\s+(\d+):(\d+):(\d+)$/.exec(s);
  if (m) return +m[1] * 1440 + +m[2] * 60 + +m[3] + +m[4] / 60;
  m = /^(\d+):(\d+)(?::(\d+))?$/.exec(s);
  if (m) return +m[1] * 60 + +m[2] + (m[3] ? +m[3] / 60 : 0);
  return 0;
}

export function registerDdTeamDailyReportRoutes(app: Express) {
  app.get("/api/dd-manager/team-daily-report", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const dep = /^\d+$/.test(String(req.query.dep || "")) ? String(req.query.dep) : "10";
      // today | yesterday | week | month | live (old DRM: Daily / Yesterday / Weekly / Live)
      const requested = String(req.query.period || "today");
      const period = ["today", "yesterday", "week", "month", "live"].includes(requested) ? requested : "today";
      const isLive = period === "live";
      const dayLike = period === "today" || period === "yesterday" || isLive;
      const start = periodStart(isLive ? "today" : period);
      const startYmd = ymd(start);
      // Yesterday is one closed day: [yesterday, today).
      const endYmd = period === "yesterday" ? ymd(periodStart("today")) : null;
      // Old PP (role 35) Daily / Yesterday report listed tasks WORKED that day (last_update),
      // every other case lists tasks ASSIGNED in the period (assign_date).
      const byLastUpdate = dep === "9" && dayLike;
      const legacyDate = byLastUpdate ? "coalesce(nullif(btrim(a.last_update), ''), a.assign_date)" : "a.assign_date";
      const modernDate = byLastUpdate ? "t.updated_at" : "t.created_at";

      const { rows } = await pool.query(
        `WITH dep_svc AS MATERIALIZED (
           SELECT DISTINCT btrim(name) AS name FROM legacy_archive.webxl_quotation_services WHERE btrim(coalesce(dep_id, '')) = $1
         ),
         legacy AS (
           SELECT a._legacy_pk AS task_id, mli.modern_id AS user_id, btrim(cp.com_id) AS com_key,
                  (SELECT btrim(c.cname) FROM legacy_archive.webxl_company c
                    WHERE c._source_table = 'webxl_company' AND c._legacy_pk = btrim(cp.com_id) LIMIT 1) AS company,
                  btrim(cp.project) AS project, btrim(tl.name) AS task_name, nullif(btrim(tl.detail), '') AS detail,
                  btrim(coalesce(a.stauts, '')) AS status,
                  COALESCE(NULLIF(regexp_replace(coalesce(a.hours, ''), '[^0-9]', '', 'g'), '')::int, 0) * 60
                    + COALESCE(NULLIF(regexp_replace(coalesce(a.min, ''), '[^0-9]', '', 'g'), '')::int, 0) AS task_min,
                  a.timespent AS remaining, a."totalTimespent" AS total_spent, a.assign_date AS at
             FROM legacy_archive.webxl_task_assign a
             JOIN legacy_archive.webxl_create_project cp ON btrim(cp.pro_id) = btrim(a.pro_id)
             JOIN dep_svc sv ON sv.name = btrim(cp.project)
             LEFT JOIN legacy_archive.webxl_tasks_list tl ON tl._legacy_pk = btrim(a.task_id)
             JOIN migration_meta.migration_legacy_ids mli ON mli.entity_type = 'user' AND mli.legacy_id = btrim(a.user_id)
            WHERE left(coalesce(${legacyDate}, ''), 10) >= $2
              AND ($3::text IS NULL OR left(coalesce(${legacyDate}, ''), 10) < $3::text)
         ),
         modern AS (
           SELECT t.id::text AS task_id, t.assigned_to_user_id::text AS user_id, COALESCE(p.customer_id, inv.customer_id)::text AS com_key,
                  COALESCE(cu.company_name, inv.company_name, p.name) AS company,
                  COALESCE(NULLIF(inv.project_name, ''), p.name) AS project, t.title AS task_name,
                  nullif(btrim(t.description), '') AS detail, t.status::text AS status,
                  COALESCE(substring(coalesce(t.notes, '') from '"duration"\\s*:\\s*"?([0-9]+)')::int, 0) AS task_min,
                  NULL::text AS remaining,
                  (SELECT COALESCE(sum(x.duration_minutes), 0)::int FROM drm.task_time_logs x WHERE x.task_id = t.id)::text AS total_spent,
                  t.created_at::text AS at
             FROM drm.tasks t
             JOIN drm.projects p ON p.id = t.project_id
             LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
             LEFT JOIN drm.customers cu ON cu.id = COALESCE(p.customer_id, inv.customer_id)
            WHERE coalesce(t.is_deleted, false) = false AND t.assigned_to_user_id IS NOT NULL
              AND ${modernDate} >= $2::date
              AND ($3::date IS NULL OR ${modernDate} < $3::date)
              AND ($1 <> '10' OR ${sqlDepartmentFamilyIn("p.department_type", "dnd")})
              AND ($1 <> '9' OR ${sqlDepartmentFamilyIn("p.department_type", "product_posting")})
              AND $1 IN ('9', '10')
         ),
         all_tasks AS (SELECT *, 'legacy' AS src FROM legacy UNION ALL SELECT *, 'new' AS src FROM modern)
         SELECT at2.*, COALESCE(u.full_name, u.name, u.username) AS user_name,
                att.check_in,
                (SELECT min(la.created_at) FROM drm.login_audit la
                  WHERE la.user_id::text = at2.user_id AND la.event = 'login_success'
                    AND (la.created_at AT TIME ZONE 'Asia/Karachi')::date = (now() AT TIME ZONE 'Asia/Karachi')::date) AS first_login
           FROM all_tasks at2
           LEFT JOIN drm.users u ON u.id::text = at2.user_id
           LEFT JOIN drm.attendance att ON att.user_id::text = at2.user_id AND att.date::date = ((now() AT TIME ZONE 'Asia/Karachi')::date)
          ORDER BY user_name, at2.at`,
        [dep, startYmd, endYmd],
      );

      const now = new Date();
      const pkNow = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Karachi" }));
      const nowMin = pkNow.getHours() * 60 + pkNow.getMinutes();

      const byUser = new Map<string, any[]>();
      for (const r of rows) {
        if (!byUser.has(r.user_id)) byUser.set(r.user_id, []);
        byUser.get(r.user_id)!.push(r);
      }

      let totalTaskMin = 0;
      let totalFreeMin = 0;
      const people = Array.from(byUser.entries()).map(([userId, tasks]) => {
        // Login time: attendance check-in, else the first successful app login today (old DRM: webxl_login).
        const checkIn: Date | null = tasks[0].check_in ? new Date(tasks[0].check_in)
          : tasks[0].first_login ? new Date(tasks[0].first_login) : null;
        let loginMin = SHIFT_START_MIN;
        if (checkIn) {
          const pk = new Date(checkIn.toLocaleString("en-US", { timeZone: "Asia/Karachi" }));
          loginMin = Math.max(SHIFT_START_MIN, pk.getHours() * 60 + pk.getMinutes());
        }
        // Today: time since login (or 09:00) capped at the shift; a week / month: full shifts per working day.
        const worked = period === "today" || isLive
          ? (checkIn ? Math.min(Math.max(0, nowMin - loginMin), WORK_MINUTES) : 0)
          : period === "yesterday"
            ? WORK_MINUTES
            : workingDaysSince(start) * WORK_MINUTES;
        const spent = tasks.reduce((s, t) => s + (t.src === "new" ? Number(t.total_spent) || 0 : durMinutes(t.total_spent)), 0);
        const free = Math.max(0, worked - spent);
        const taskMin = tasks.reduce((s, t) => s + (Number(t.task_min) || 0), 0);
        totalTaskMin += taskMin;
        totalFreeMin += free;
        const perTaskFree = tasks.length ? free / tasks.length : 0;
        return {
          userId,
          name: tasks[0].user_name || "Unknown",
          loginTime: (period === "today" || isLive) && checkIn ? checkIn.toLocaleTimeString("en-US", { timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit" }) : null,
          freeTime: hhmm(free),
          companies: new Set(tasks.map((t) => t.com_key || t.company)).size,
          projects: new Set(tasks.map((t) => t.project)).size,
          statuses: new Set(tasks.map((t) => t.status)).size,
          taskTime: hhmm(taskMin),
          tasks: tasks.map((t) => ({
            id: String(t.task_id),
            movable: t.src === "new" && !["READY_FOR_QA", "Completed"].includes(t.status),
            company: t.company || "-",
            project: t.project || "-",
            task: t.task_name || "-",
            detail: t.detail || "",
            status: t.status || "-",
            taskTime: `${Math.floor((Number(t.task_min) || 0) / 60)}:${String((Number(t.task_min) || 0) % 60).padStart(2, "0")}`,
            remaining: t.src === "legacy" && t.status === "Working" ? t.remaining || "" : "",
            freeTime: hhmm(perTaskFree),
            totalSpent: t.src === "new" ? `${t.total_spent || 0} min` : t.total_spent || "-",
          })),
        };
      });

      if (isLive) {
        // Live: every team member who has marked attendance today — free time, login time, shift hours.
        const teamKey = dep === "9" ? "product_posting_manager" : "dd_manager";
        const teamIds = await listDepartmentTeamIds(DEPARTMENT_TEAM_ROLES[teamKey]);
        const { rows: present } = await pool.query(
          `SELECT u.id::text AS id, COALESCE(u.full_name, u.name, u.username) AS name, min(la.created_at) AS check_in
             FROM drm.users u
             JOIN drm.login_audit la ON la.user_id = u.id AND la.event = 'login_success'
              AND (la.created_at AT TIME ZONE 'Asia/Karachi')::date = (now() AT TIME ZONE 'Asia/Karachi')::date
            WHERE u.id::text = ANY($1::text[])
            GROUP BY u.id, u.full_name, u.name, u.username
            ORDER BY 2`,
          [teamIds],
        );
        const byId = new Map(people.map((p) => [p.userId, p]));
        let liveFree = 0;
        const live = present.map((r: any) => {
          const p = byId.get(r.id);
          const checkIn = new Date(r.check_in);
          const pk = new Date(checkIn.toLocaleString("en-US", { timeZone: "Asia/Karachi" }));
          const loginMin = Math.max(SHIFT_START_MIN, pk.getHours() * 60 + pk.getMinutes());
          const worked = Math.min(Math.max(0, nowMin - loginMin), WORK_MINUTES);
          const spent = p ? byUser.get(r.id)!.reduce((sm, t) => sm + (t.src === "new" ? Number(t.total_spent) || 0 : durMinutes(t.total_spent)), 0) : 0;
          const free = Math.max(0, worked - spent);
          liveFree += free;
          return {
            userId: r.id,
            name: r.name || "Unknown",
            freeTime: hhmm(free),
            loginTime: checkIn.toLocaleTimeString("en-US", { timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit" }),
            workHours: hhmm(WORK_MINUTES),
            tasks: p ? p.tasks.length : 0,
          };
        });
        return res.json({ period, from: startYmd, totalTaskTime: hhmm(totalTaskMin), totalFree: hhmm(liveFree), people: [], live });
      }

      res.json({ period, from: startYmd, totalTaskTime: hhmm(totalTaskMin), totalFree: hhmm(totalFreeMin), people });
    } catch (error) {
      console.error("Error building team daily report:", error);
      res.status(500).json({ error: "Failed to build the daily report" });
    }
  });

  // GET /api/dd-manager/move-task/team — people a task can be moved to (the manager's team).
  app.get("/api/dd-manager/move-task/team", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const ids = await moveTargets(req);
      const { rows } = await pool.query(
        `SELECT id::text AS id, COALESCE(full_name, name, username) AS name FROM drm.users
          WHERE is_active = true AND ($1::text[] IS NULL OR id::text = ANY($1::text[])) ORDER BY 2`,
        [ids],
      );
      res.json(rows);
    } catch (error) {
      console.error("Error fetching move-task team:", error);
      res.status(500).json({ error: "Failed to fetch team" });
    }
  });

  // POST /api/dd-manager/tasks/:id/move — { assigneeId, reason? }
  app.post("/api/dd-manager/tasks/:id/move", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const role = normalizeRole((req.user as any).activeRoleId || (req.user as any).roleId || "");
      if (!isManagerialRole(role)) return res.status(403).json({ error: "Only a manager can move a task." });
      const assigneeId = String(req.body?.assigneeId || "");
      if (!assigneeId) return res.status(400).json({ error: "Choose the person to move the task to." });
      const allowed = await moveTargets(req);
      if (allowed !== null && !allowed.includes(assigneeId)) {
        return res.status(403).json({ error: "That person is not in your team." });
      }
      const { rows } = await pool.query(
        `SELECT id, title, status, assigned_to_user_id, project_id, timer_started_at,
                notes, due_date, created_at, remaining_seconds,
                extract(epoch from (now() - timer_started_at))::int AS elapsed_seconds
           FROM drm.tasks
          WHERE id::text = $1 AND coalesce(is_deleted, false) = false`,
        [req.params.id],
      );
      const task = rows[0];
      if (!task) return res.status(404).json({ error: "Task not found (old-DRM tasks can only be moved in the old DRM)." });
      if (["READY_FOR_QA", "Completed"].includes(task.status)) {
        return res.status(400).json({ error: "This task is already submitted / completed." });
      }
      if (String(task.assigned_to_user_id) === assigneeId) return res.json({ success: true });

      // Executive's timer still running (often they just closed the tab): stop it the same
      // way the executive's own Stop does — log the time so far to them and keep the
      // remaining budget — then move. The new person starts their own timer.
      let stoppedMinutes: number | null = null;
      if (task.timer_started_at) {
        const elapsedSeconds = Math.max(0, Number(task.elapsed_seconds) || 0);
        stoppedMinutes = Math.round(elapsedSeconds / 60);
        if (task.assigned_to_user_id) {
          await taskTimeLogsRepository.create({
            taskId: task.id,
            userId: task.assigned_to_user_id,
            timeSpentMinutes: stoppedMinutes,
            timeSpentSeconds: elapsedSeconds,
            logDate: new Date(task.timer_started_at),
          } as any);
        }
        const baseline = task.remaining_seconds ?? getAssignedSeconds(task);
        await pool.query(
          `UPDATE drm.tasks SET timer_started_at = NULL, remaining_seconds = $2, updated_at = now() WHERE id = $1`,
          [task.id, Math.max(0, baseline - elapsedSeconds)],
        );
      }

      await pool.query(`UPDATE drm.tasks SET assigned_to_user_id = $2, updated_at = now() WHERE id = $1`, [task.id, assigneeId]);
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
      await taskStatusHistoryRepository.create({
        taskId: task.id,
        userId: (req.user as any).userId,
        fromStatus: task.status,
        toStatus: task.status,
        notes: JSON.stringify({
          reason: reason || "Task moved by manager", moved: true, from: task.assigned_to_user_id, to: assigneeId,
          ...(stoppedMinutes !== null ? { timerStoppedMinutes: stoppedMinutes } : {}),
        }),
      } as any);
      try {
        await notifyTaskAssignee({
          assigneeUserId: assigneeId,
          taskId: task.id,
          taskTitle: task.title,
          projectId: task.project_id,
          previousAssigneeId: task.assigned_to_user_id,
        });
      } catch (e) {
        console.error("[move-task] notification failed:", e);
      }
      res.json({ success: true });
    } catch (error) {
      console.error("Error moving task:", error);
      res.status(500).json({ error: "Failed to move the task" });
    }
  });
}

/** Who a task can be moved to: the department manager's team; admin / HOD: anyone. */
async function moveTargets(req: Request): Promise<string[] | null> {
  const role = normalizeRole((req.user as any).activeRoleId || (req.user as any).roleId || "");
  const teamRoles = DEPARTMENT_TEAM_ROLES[role];
  if (teamRoles) return listDepartmentTeamIds(teamRoles);
  if (["admin", "super_admin", "super_hod", "hod"].includes(role)) return null;
  return listDepartmentTeamIds(DEPARTMENT_TEAM_ROLES.dd_manager);
}
