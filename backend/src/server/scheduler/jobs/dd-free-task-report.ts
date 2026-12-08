// Replaces old DRM emails/autotaskmail.php ("Free task Email", 09:00): today's D&D tasks per
// employee with task counts by status, assigned time, time spent and free time.
// Data: the D&D manager "Daily Report" (routes/dd-team-daily-report-routes.ts, period=today):
// old-DRM webxl_task_assign rows assigned today on dep 10 projects + new-app tasks created today
// on D&D projects, and the same free-time rule (shift 09:00, 450 working minutes).
import { catalogJob } from "./old-email-catalog";
import {
  fetchLoginTimes, fetchTodayDepartmentTasks, fmtLong, freeMinutes, groupBy, hhmm, ampm, pktDay, readOnly,
} from "./pms-email-shared";

const DONE = new Set(["end", "completed", "complete", "done", "ready_for_qa", "finish", "finished"]);
const WORKING = new Set(["working", "inprogress", "in progress", "start", "started", "running"]);

export const ddFreeTaskReportJob = catalogJob("dd_free_task_report", async ({ now }) => {
  const { day, nowMin } = pktDay(now);
  const { tasks, logins } = await readOnly(async (c) => {
    const tasks = await fetchTodayDepartmentTasks(c, "10", now);
    const logins = await fetchLoginTimes(c, Array.from(new Set(tasks.map((t) => t.userId))), now);
    return { tasks, logins };
  });

  let totalTaskMin = 0;
  let totalFreeMin = 0;
  const employees = Array.from(groupBy(tasks, (t) => t.userId).entries()).map(([userId, list]) => {
    const free = freeMinutes(logins.get(userId), list, nowMin);
    const assigned = list.reduce((s, t) => s + t.taskMin, 0);
    totalTaskMin += assigned;
    totalFreeMin += free;
    const st = (t: (typeof list)[number]) => t.status.toLowerCase().trim();
    const projects = Array.from(new Set(list.map((t) => `${t.company || "-"} - ${t.project || "-"}`)));
    return {
      name: list[0].userName,
      email: list[0].email || "No email",
      loginTime: ampm(logins.get(userId)),
      taskCount: list.length,
      doneCount: list.filter((t) => DONE.has(st(t))).length,
      workingCount: list.filter((t) => WORKING.has(st(t))).length,
      pendingCount: list.filter((t) => !DONE.has(st(t)) && !WORKING.has(st(t))).length,
      assigned: hhmm(assigned),
      // raw total time spent per task, as the old email listed it (new-app tasks: logged h:mm:ss)
      timespents: list
        .map((t) => (t.src === "new" ? (Number(t.totalSpent) ? `${Math.floor(Number(t.totalSpent) / 60)}:${String(Number(t.totalSpent) % 60).padStart(2, "0")}:00` : "") : String(t.totalSpent || "").trim()))
        .filter((v) => v !== "")
        .map((value) => ({ value })),
      freeTime: hhmm(free),
      isHigh: free > 180,
      isMedium: free > 120 && free <= 180,
      projects: projects.slice(0, 2).map((name) => ({ name })),
      moreProjects: Math.max(0, projects.length - 2),
    };
  });

  const data = {
    report: { date: fmtLong(day) },
    summary: { activeUsers: employees.length, totalTaskTime: hhmm(totalTaskMin), totalFreeTime: hhmm(totalFreeMin) },
    employees,
  };
  // Sent even with no tasks, as the old cron did ("No D&D Department tasks found for today").
  return {
    messages: [{ data }],
    summary: `${employees.length} D&D employees, ${tasks.length} tasks today, free ${data.summary.totalFreeTime}`,
  };
});
