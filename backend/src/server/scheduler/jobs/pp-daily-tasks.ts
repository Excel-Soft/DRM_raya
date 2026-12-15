// Replaces old DRM emails/dailytaskemail_posting_dep.php (17:00, "Daily Task Report PP"): every
// task on Product Posting (old dep_id 9) projects that was worked on today.
// Data: old-DRM webxl_task_assign rows with last_update today (old rule; none after the old DRM was
// shut down on 8 Dec 2026) + new-app drm.tasks on P&P projects worked on today (time logged, status
// changed, timer started, or created today; an old task moved into this app is not "worked on" by
// the move itself). Free time follows the Daily Report screen
// (routes/dd-team-daily-report-routes.ts, dep=9): min(now - max(login, 09:00), 450) - time spent
// on the tasks assigned today, per employee.
import { sqlDepartmentFamilyIn } from "@shared/project-department-variants";
import { catalogJob } from "./old-email-catalog";
import {
  ampm, durMinutes, fetchLoginTimes, fetchTodayDepartmentTasks, fmtDayMon, freeMinutes, groupBy, hhmm, hms,
  legacyCompanySql, pktDay, readOnly,
} from "./pms-email-shared";

const NEW_STATUS: Record<string, string> = {
  ToDo: "Pending", InProgress: "Working", Blocked: "Stop", READY_FOR_QA: "Ready for QA", Completed: "Completed",
};
const hm = (min: number) => `${Math.floor(Math.max(0, min) / 60)}:${String(Math.round(Math.max(0, min)) % 60).padStart(2, "0")}`;

export const ppDailyTasksJob = catalogJob("pp_daily_tasks", async ({ now }) => {
  const { day, from, to, nowMin } = pktDay(now);
  const { rows, freeTasks, logins } = await readOnly(async (c) => {
    const legacy = (await c.query(
      `WITH dep_svc AS MATERIALIZED (
         SELECT DISTINCT btrim(name) AS name FROM legacy_archive.webxl_quotation_services WHERE btrim(coalesce(dep_id, '')) = '9'
       )
       SELECT a._legacy_pk AS id, mli.modern_id AS user_id, ${legacyCompanySql("cp.com_id")} AS company,
              btrim(cp.project) AS project, btrim(tl.name) AS task_name, nullif(btrim(tl.detail), '') AS detail,
              btrim(coalesce(a.hours, '')) AS hours, btrim(coalesce(a.min, '')) AS min,
              btrim(coalesce(a.stauts, '')) AS status, btrim(coalesce(a.timespent, '')) AS run_time,
              btrim(coalesce(a."totalTimespent", '')) AS total_spent
         FROM legacy_archive.webxl_task_assign a
         JOIN legacy_archive.webxl_create_project cp ON btrim(cp.pro_id) = btrim(a.pro_id)
         JOIN dep_svc sv ON sv.name = btrim(cp.project)
         LEFT JOIN legacy_archive.webxl_tasks_list tl ON tl._legacy_pk = btrim(a.task_id)
         JOIN migration_meta.migration_legacy_ids mli ON mli.entity_type = 'user' AND mli.legacy_id = btrim(a.user_id)
        WHERE left(btrim(coalesce(a.last_update, '')), 10) = $1
        ORDER BY nullif(regexp_replace(a._legacy_pk, '[^0-9]', '', 'g'), '')::bigint DESC NULLS LAST`,
      [day],
    )).rows;
    const modern = (await c.query(
      `SELECT t.id::text AS id, t.assigned_to_user_id::text AS user_id,
              COALESCE(cu.company_name, inv.company_name, p.name) AS company,
              COALESCE(NULLIF(inv.project_name, ''), p.name) AS project, t.title AS task_name,
              nullif(btrim(t.description), '') AS detail, t.status::text AS status,
              COALESCE(substring(coalesce(t.notes, '') from '"duration"\\s*:\\s*"?([0-9]+)')::int, 0) AS task_min,
              (SELECT COALESCE(sum(x.duration_minutes), 0)::int FROM drm.task_time_logs x WHERE x.task_id = t.id) AS total_min,
              (SELECT COALESCE(sum(COALESCE(x.time_spent_seconds, x.duration_minutes * 60)), 0)::int
                 FROM drm.task_time_logs x WHERE x.task_id = t.id AND x.start_at >= $1 AND x.start_at < $2) AS today_sec,
              CASE WHEN t.timer_started_at IS NOT NULL THEN extract(epoch FROM (now() - t.timer_started_at))::int ELSE 0 END AS running_sec
         FROM drm.tasks t
         JOIN drm.projects p ON p.id = t.project_id
         LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
         LEFT JOIN drm.customers cu ON cu.id = COALESCE(p.customer_id, inv.customer_id)
        WHERE coalesce(t.is_deleted, false) = false AND t.assigned_to_user_id IS NOT NULL
          AND ${sqlDepartmentFamilyIn("p.department_type", "product_posting")}
          -- worked on today: time logged, a status change (not the first ToDo row an old task gets when it
          -- is moved into this app), the timer started, or a new task created today
          AND (EXISTS (SELECT 1 FROM drm.task_time_logs x WHERE x.task_id = t.id AND x.start_at >= $1 AND x.start_at < $2)
               OR EXISTS (SELECT 1 FROM drm.task_status_history h WHERE h.task_id = t.id AND h.from_status IS NOT NULL
                            AND h.changed_at >= $1 AND h.changed_at < $2)
               OR (t.timer_started_at >= $1 AND t.timer_started_at < $2)
               OR (t.created_at >= $1 AND t.created_at < $2
                   AND NOT EXISTS (SELECT 1 FROM drm.legacy_task_reviews r WHERE r.task_id = t.id)))
        ORDER BY t.updated_at DESC`,
      [from, to],
    )).rows;
    const names = new Map((await c.query(
      `SELECT id::text, COALESCE(nullif(btrim(full_name), ''), name, username) AS name FROM drm.users WHERE id::text = ANY($1::text[])`,
      [Array.from(new Set([...legacy, ...modern].map((r: any) => String(r.user_id))))],
    )).rows.map((r: any) => [r.id, r.name] as [string, string]));
    const rows = [
      ...legacy.map((r: any) => ({
        userId: String(r.user_id), userName: names.get(String(r.user_id)) || "Unknown", company: r.company, project: r.project,
        taskName: r.task_name, detail: r.detail, allotted: `${r.hours || 0}:${r.min || 0}`, status: r.status,
        runTime: r.run_time, totalSpent: r.total_spent ? hm(durMinutes(r.total_spent)) : "",
      })),
      ...modern.map((r: any) => ({
        userId: String(r.user_id), userName: names.get(String(r.user_id)) || "Unknown", company: r.company, project: r.project,
        taskName: r.task_name, detail: r.detail,
        allotted: `${Math.floor((Number(r.task_min) || 0) / 60)}:${(Number(r.task_min) || 0) % 60}`,
        status: NEW_STATUS[r.status] || r.status,
        runTime: hms((Number(r.today_sec) || 0) + (Number(r.running_sec) || 0)),
        totalSpent: hm(Number(r.total_min) || 0),
      })),
    ];
    const freeTasks = await fetchTodayDepartmentTasks(c, "9", now);
    const logins = await fetchLoginTimes(c, Array.from(new Set(rows.map((r) => r.userId))), now);
    return { rows, freeTasks, logins };
  });

  const tasksToday = groupBy(freeTasks, (t) => t.userId);
  const freeByUser = new Map<string, string>();
  for (const id of new Set(rows.map((r) => r.userId))) {
    freeByUser.set(id, hhmm(freeMinutes(logins.get(id), tasksToday.get(id) || [], nowMin)));
  }
  const tasks = rows.map((r) => ({
    employeeName: r.userName,
    loginTime: ampm(logins.get(r.userId)),
    company: r.company || "-",
    project: r.project || "-",
    taskName: r.taskName || "-",
    detail: r.detail || "",
    freeTime: freeByUser.get(r.userId) || "00:00",
    allotted: r.allotted,
    status: r.status || "-",
    runTime: r.runTime || "",
    totalSpent: r.totalSpent || "",
  }));

  const data = { report: { date: fmtDayMon(day) }, department: { name: "Product Posting" }, tasks };
  return {
    messages: [{ data }],
    summary: `${tasks.length} P&P tasks worked on today by ${freeByUser.size} employees`,
  };
});
