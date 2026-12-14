import type { Express } from "express";
import { authMiddleware } from "../middleware/auth.middleware";
import { pool } from "../db";
import { sqlDepartmentFamilyIn } from "@shared/project-department-variants";

function tasksInDepartmentFamily(taskColumnPrefix: string, family: "dnd" | "product_posting"): string {
  return `${taskColumnPrefix}project_id::text IN (
    SELECT p.id::text FROM drm.projects p WHERE ${sqlDepartmentFamilyIn("p.department_type", family)}
  )`;
}

// Software Executive reuses these D&D Executive endpoints (same task-execution model),
// but must only ever see SOFTWARE-department projects, never D&D's — previously it was
// treated as an org-wide admin here, seeing every task regardless of department.
function resolveTaskFilter(user: any, userId: string, alias?: string) {
    const col = alias ? `${alias}.` : "";
    const roles = user?.roles || [];
    const isTrueAdmin = roles.includes("admin") || roles.includes("super_admin") || user?.roleId === "admin";
    const isSoftware = roles.includes("software_executive") || user?.roleId === "software_executive";
    const isPostingExec =
        roles.includes("product_posting_executive") ||
        roles.includes("posting_executive") ||
        user?.roleId === "product_posting_executive" ||
        user?.roleId === "posting_executive";
    const isDdExec = roles.includes("dd_executive") || user?.roleId === "dd_executive";
    if (isTrueAdmin) return { filterSql: "true", queryParams: [] as any[] };
    if (isSoftware) {
        return {
            filterSql: `${col}assigned_to_user_id::text = $1::text and ${col}project_id in (select id from drm.projects where department_type = 'SOFTWARE')`,
            queryParams: [userId] as any[],
        };
    }
    if (isPostingExec) {
        return {
            filterSql: `${col}assigned_to_user_id::text = $1::text AND ${tasksInDepartmentFamily(col, "product_posting")}`,
            queryParams: [userId] as any[],
        };
    }
    if (isDdExec) {
        return {
            filterSql: `${col}assigned_to_user_id::text = $1::text AND ${tasksInDepartmentFamily(col, "dnd")}`,
            queryParams: [userId] as any[],
        };
    }
    return { filterSql: `${col}assigned_to_user_id::text = $1::text`, queryParams: [userId] as any[] };
}

/**
 * Old DRM task assignments (webxl_task_assign, migrated to
 * drm.legacy_task_assignments) are shown to the plain D&D executive scope only —
 * not to admins (org-wide) and not to Software / Product Posting executives,
 * whose own department filter cannot be applied to old rows.
 */
function includeLegacyTasks(user: any): boolean {
    const roles = user?.roles || [];
    const isTrueAdmin = roles.includes("admin") || roles.includes("super_admin") || user?.roleId === "admin";
    const isSoftware = roles.includes("software_executive") || user?.roleId === "software_executive";
    const isPostingExec =
        roles.includes("product_posting_executive") ||
        roles.includes("posting_executive") ||
        user?.roleId === "product_posting_executive" ||
        user?.roleId === "posting_executive";
    return !isTrueAdmin && !isSoftware && !isPostingExec;
}

/** Old DRM stauts -> new task status (End = done; Working/Start/Stop = started; rest = pending). */
const LEGACY_TASK_STATUS_SQL = `CASE
    WHEN lower(btrim(coalesce(a.status, ''))) = 'end' THEN 'Completed'
    WHEN lower(btrim(coalesce(a.status, ''))) IN ('working', 'start', 'stop') THEN 'InProgress'
    ELSE 'ToDo' END`;

/** Old tasks the executive already started in the new system (POST /api/pms/legacy-tasks/:id/activate)
 *  now live in drm.tasks — skip them here so they are not counted twice. */
const LEGACY_TASK_NOT_MOVED_SQL = `NOT EXISTS (
    SELECT 1 FROM drm.legacy_task_reviews rv
      JOIN drm.tasks t2 ON t2.id = rv.task_id
      JOIN legacy_archive.webxl_task_assign a2
        ON a2._source_table = 'webxl_task_assign' AND a2._legacy_pk = rv.legacy_assign_id
     WHERE t2.assigned_to_user_id::text = a.user_id::text
       AND btrim(a2.pro_id) = btrim(a.legacy_pro_id::text)
       AND btrim(a2.task_id) = btrim(a.legacy_task_id::text))`;

/** Period start for the summary cards ("" = OverAll / no limit). */
function summaryPeriodStartSql(period: string): string {
    if (period === "TD" || period === "LD") return "(date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
    if (period === "WK") return "(date_trunc('week', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
    if (period === "MH") return "(date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
    if (period === "QU") return "(date_trunc('quarter', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
    return "";
}

export function registerDdExecutiveRoutes(app: Express) {
    app.use("/api/dd-executive", authMiddleware);

    // 1. Summary Stats
    app.get("/api/dd-executive/summary", async (req, res) => {
        try {
            const user = (req as any).user;
            const userId = user?.userId || user?.id;
            if (!userId) return res.status(401).json({ error: "User context not found" });

            const { filterSql, queryParams } = resolveTaskFilter(user, userId);

            // Period filter: TD/LD=Today, WK=Week, MH=Month, QU=Quarter.
            // The Top Selling dropdown's "Today" option is labeled "LD"
            // client-side — without this alias it matched no branch below,
            // silently applying no date filter at all (i.e. an all-time
            // total instead of today's).
            const period = (req.query.period as string) || "MH";
            let periodSql = "";
            if (period === "TD" || period === "LD") periodSql = "AND created_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
            else if (period === "WK") periodSql = "AND created_at >= (date_trunc('week', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
            else if (period === "MH") periodSql = "AND created_at >= (date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
            else if (period === "QU") periodSql = "AND created_at >= (date_trunc('quarter', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";

            // Fetch Task counts with period filter
            const tasksResult = await pool.query(`
                SELECT 
                    COUNT(*)::int as "totalTasks",
                    COUNT(*) FILTER (WHERE status IN ('ToDo', 'Blocked'))::int as "pendingTasks",
                    COUNT(*) FILTER (WHERE status = 'InProgress')::int as "runningTasks",
                    COUNT(*) FILTER (WHERE status = 'Completed')::int as "completeTasks",
                    COUNT(*) FILTER (WHERE due_date < NOW() AND status != 'Completed')::int as "overTimeTasks"
                FROM drm.tasks
                WHERE ${filterSql} ${periodSql}
            `, queryParams);

            // Fetch running projects count
            const projectsResult = await pool.query(`
                SELECT COUNT(DISTINCT project_id)::int as "runningProjects"
                FROM drm.tasks
                WHERE ${filterSql} AND status = 'InProgress' ${periodSql}
            `, queryParams);

            // Fetch Leave count (Pending)
            const leavesResult = await pool.query(`
                SELECT COUNT(*)::int as "pendingLeaves"
                FROM drm.leave_requests
                WHERE user_id::text = $1::text AND status = 'Pending'
            `, [userId]);

            // Fetch Attendance (Today's status)
            const attendanceResult = await pool.query(`
                SELECT status, check_in as "timeIn"
                FROM drm.attendance
                WHERE user_id::text = $1::text AND date::date = ((now() AT TIME ZONE 'Asia/Karachi')::date)
                LIMIT 1
            `, [userId]);

            // Fetch Portfolio counts (Real Data)
            const portfolioResult = await pool.query(`
                SELECT
                    COUNT(*)::int as "totalPortfolio",
                    COUNT(*) FILTER (WHERE created_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi'))::int as "addedToday"
                FROM drm.customers
                WHERE owner_user_id::text = $1::text
            `, [userId]);

            // Fetch unread notice count (Real Data)
            const noticeResult = await pool.query(`
                SELECT COUNT(*)::int as "unreadNotices"
                FROM drm.notice_assignments
                WHERE user_id::text = $1::text AND read_status = 'unread'
            `, [userId]);

            const taskStats = { ...(tasksResult.rows[0] || {}) };
            let runningProjects = projectsResult.rows[0]?.runningProjects || 0;

            // Old DRM tasks assigned to this user (period on the old assign date).
            if (includeLegacyTasks(user)) {
                const startSql = summaryPeriodStartSql(period);
                const legacy = await pool.query(`
                    SELECT
                        COUNT(*)::int AS total,
                        COUNT(*) FILTER (WHERE st = 'ToDo')::int AS pending,
                        COUNT(*) FILTER (WHERE st = 'InProgress')::int AS running,
                        COUNT(*) FILTER (WHERE st = 'Completed')::int AS complete,
                        COUNT(DISTINCT legacy_pro_id) FILTER (WHERE st = 'InProgress')::int AS running_projects
                    FROM (
                        SELECT ${LEGACY_TASK_STATUS_SQL} AS st, a.legacy_pro_id
                          FROM drm.legacy_task_assignments a
                         WHERE a.user_id::text = $1::text
                           AND ${LEGACY_TASK_NOT_MOVED_SQL}
                           ${startSql ? `AND a.assign_date >= ${startSql}` : ""}
                    ) x
                `, [userId]);
                const l = legacy.rows[0] || {};
                taskStats.totalTasks = (taskStats.totalTasks || 0) + (l.total || 0);
                taskStats.pendingTasks = (taskStats.pendingTasks || 0) + (l.pending || 0);
                taskStats.runningTasks = (taskStats.runningTasks || 0) + (l.running || 0);
                taskStats.completeTasks = (taskStats.completeTasks || 0) + (l.complete || 0);
                runningProjects += l.running_projects || 0;
            }
            const pendingLeaves = leavesResult.rows[0]?.pendingLeaves || 0;
            const attendance = attendanceResult.rows[0];
            const portfolio = portfolioResult.rows[0];
            const notice = noticeResult.rows[0];

            res.json({
                totalTasks: taskStats?.totalTasks || 0,
                pendingTasks: taskStats?.pendingTasks || 0,
                runningTasks: taskStats?.runningTasks || 0,
                completeTasks: taskStats?.completeTasks || 0,
                overTimeTasks: taskStats?.overTimeTasks || 0,
                runningProjects: runningProjects,
                pendingLeaves: pendingLeaves,
                attendanceStatus: attendance?.status || "Not Marked",
                important: {
                    notice: notice?.unreadNotices || 0,
                    portfolio: `${portfolio?.totalPortfolio || 0}(${(portfolio?.totalPortfolio || 0) * 200})`, 
                    addPortfolio: portfolio?.addedToday || 0,
                    loginTime: attendance?.timeIn ? new Date(attendance.timeIn).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : "Not Marked"
                }
            });
        } catch (error) {
            console.error("Error fetching D&D Executive summary:", error);
            res.status(500).json({ error: "Failed to fetch summary" });
        }
    });

    // 2. Task Status Lists (Today, Waiting)
    app.get("/api/dd-executive/tasks/:statusType", async (req, res) => {
        try {
            const user = (req as any).user;
            const userId = user?.userId || user?.id;
            if (!userId) return res.status(401).json({ error: "User context not found" });

            const { statusType } = req.params;
            const { filterSql, queryParams } = resolveTaskFilter(user, userId, "t");
            let statusSql = filterSql;

            if (statusType === "today") {
                statusSql += " AND t.updated_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
            } else if (statusType === "waiting") {
                statusSql += " AND t.status IN ('ToDo', 'Blocked')";
            }

            const listResult = await pool.query(`
                SELECT
                    t.id,
                    t.project_id as "projectId",
                    t.title as "taskTitle",
                    t.description,
                    t.due_date as "dueDate",
                    p.name as "projectName",
                    COALESCE(c.company_name, inv.company_name, 'No Company') as "companyName",
                    t.status,
                    t.priority,
                    t.created_at as "createdAt",
                    t.updated_at as "updatedAt"
                FROM drm.tasks t
                LEFT JOIN drm.projects p ON p.id::text = t.project_id::text
                LEFT JOIN drm.customers c ON c.id::text = p.customer_id::text
                LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
                WHERE ${statusSql}
                  AND (inv.id IS NULL OR inv.status = 'APPROVED')
                ORDER BY t.updated_at DESC
                LIMIT 500
            `, queryParams);
            
            const rows: any[] = listResult.rows.map((row) => ({
                id: row.id,
                projectId: row.projectId,
                company: row.companyName || "No Company",
                project: row.projectName || "No Project",
                task: row.taskTitle,
                description: row.description || "",
                dueDate: row.dueDate ? new Date(row.dueDate).toLocaleDateString() : "-",
                status: row.status,
                priority: row.priority || "Medium",
                assignedDate: row.createdAt ? new Date(row.createdAt).toLocaleDateString() : "-",
                time: row.updatedAt ? new Date(row.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : "-",
                sortAt: row.updatedAt ? new Date(row.updatedAt).getTime() : 0,
                isLegacy: false,
            }));

            // Old DRM tasks assigned to this user. Names are looked up in a second
            // step by id (legacy tables have no planner stats, so no big joins).
            if (includeLegacyTasks(user)) {
                let legacyWhere = "";
                if (statusType === "today") legacyWhere = "AND a.assign_date >= (date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
                else if (statusType === "waiting") legacyWhere = `AND ${LEGACY_TASK_STATUS_SQL} = 'ToDo'`;
                const legacy = await pool.query(`
                    SELECT a.id::text AS id, a.legacy_task_id, a.legacy_pro_id, a.assign_date, a.hours, a.min,
                           ${LEGACY_TASK_STATUS_SQL} AS status
                      FROM drm.legacy_task_assignments a
                     WHERE a.user_id::text = $1::text AND ${LEGACY_TASK_NOT_MOVED_SQL} ${legacyWhere}
                     ORDER BY a.assign_date DESC NULLS LAST
                     LIMIT 2000
                `, [userId]);
                if (legacy.rows.length > 0) {
                    const proIds = Array.from(new Set(legacy.rows.map((r: any) => String(r.legacy_pro_id || "").trim()).filter(Boolean)));
                    const taskIds = Array.from(new Set(legacy.rows.map((r: any) => String(r.legacy_task_id || "").trim()).filter(Boolean)));
                    const projects = proIds.length
                        ? (await pool.query(
                            `SELECT btrim(cp.pro_id::text) AS pro_id, cp.project, btrim(cp.com_id::text) AS com_id
                               FROM legacy_archive.webxl_create_project cp
                              WHERE btrim(cp.pro_id::text) = ANY($1::text[])`, [proIds])).rows
                        : [];
                    const comIds = Array.from(new Set(projects.map((r: any) => String(r.com_id || "")).filter(Boolean)));
                    const companies = comIds.length
                        ? (await pool.query(
                            `SELECT btrim(w.id::text) AS id, w.cname FROM legacy_archive.webxl_company w
                              WHERE btrim(w.id::text) = ANY($1::text[])`, [comIds])).rows
                        : [];
                    const taskNames = taskIds.length
                        ? (await pool.query(
                            `SELECT btrim(tl.id::text) AS id, tl.name FROM legacy_archive.webxl_tasks_list tl
                              WHERE btrim(tl.id::text) = ANY($1::text[])`, [taskIds])).rows
                        : [];
                    const modernIds = proIds.length
                        ? (await pool.query(
                            `SELECT btrim(m.legacy_id) AS pro_id, m.modern_id
                               FROM migration_meta.migration_legacy_ids m
                              WHERE m.modern_table = 'projects' AND btrim(m.legacy_id) = ANY($1::text[])`, [proIds])).rows
                        : [];
                    const modernBy = new Map(modernIds.map((r: any) => [String(r.pro_id), String(r.modern_id)]));
                    const projBy = new Map(projects.map((r: any) => [String(r.pro_id), r]));
                    const comBy = new Map(companies.map((r: any) => [String(r.id), String(r.cname || "").trim()]));
                    const taskBy = new Map(taskNames.map((r: any) => [String(r.id), String(r.name || "").trim()]));
                    for (const r of legacy.rows) {
                        const proj: any = projBy.get(String(r.legacy_pro_id || "").trim());
                        const projectName = String(proj?.project || "").trim();
                        const hrs = Number(r.hours) || 0;
                        const mins = Number(r.min) || 0;
                        const at = r.assign_date ? new Date(r.assign_date) : null;
                        rows.push({
                            id: `legacy-${r.id}`,
                            projectId: modernBy.get(String(r.legacy_pro_id || "").trim()) || null,
                            company: (proj && comBy.get(String(proj.com_id))) || "No Company",
                            project: projectName || "No Project",
                            task: taskBy.get(String(r.legacy_task_id || "").trim()) || projectName || "-",
                            description: `Old DRM task (project #${r.legacy_pro_id || "-"}), ${hrs}h ${mins}m`,
                            dueDate: "-",
                            status: r.status,
                            priority: "Medium",
                            assignedDate: at ? at.toLocaleDateString() : "-",
                            time: at ? at.toLocaleDateString() : "-",
                            sortAt: at ? at.getTime() : 0,
                            isLegacy: true,
                        });
                    }
                }
            }

            rows.sort((x, y) => (y.sortAt || 0) - (x.sortAt || 0));
            res.json(rows.slice(0, 50).map(({ sortAt, ...rest }) => rest));
        } catch (error) {
            console.error("Error fetching tasks for Executive:", error);
            res.status(500).json({ error: "Failed to fetch tasks" });
        }
    });

    // 3. Daily Report (Recent activity)
    app.get("/api/dd-executive/daily-report", async (req, res) => {
        try {
            const user = (req as any).user;
            const userId = user?.userId || user?.id;
            if (!userId) return res.status(401).json({ error: "User context not found" });

            const { filterSql, queryParams } = resolveTaskFilter(user, userId, "t");

            const period = (req.query.period as string) || "daily";
            let periodSql = "";
            if (period === "daily") periodSql = "AND t.updated_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
            else if (period === "weekly") periodSql = "AND t.updated_at >= (date_trunc('week', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
            else if (period === "monthly") periodSql = "AND t.updated_at >= (date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";

            const reportResult = await pool.query(`
                SELECT
                    u.name as "userName",
                    u.email as "userEmail",
                    c.company_name as "companyName",
                    p.name as "projectName",
                    t.status,
                    t.updated_at as "updatedAt",
                    COALESCE((SELECT SUM(duration_minutes) FROM drm.task_time_logs WHERE task_id = t.id), 0)::int as "spentMinutes"
                FROM drm.tasks t
                LEFT JOIN drm.users u ON u.id::text = t.assigned_to_user_id::text
                LEFT JOIN drm.projects p ON p.id::text = t.project_id::text
                LEFT JOIN drm.customers c ON c.id::text = p.customer_id::text
                WHERE ${filterSql} ${periodSql}
                ORDER BY t.updated_at DESC
                LIMIT 20
            `, queryParams);

            res.json(reportResult.rows.map(row => ({
                name: row.userName?.charAt(0).toLowerCase() || "u",
                company: row.companyName || "Unknown",
                project: row.projectName || "-",
                status: row.status,
                spent: `${row.spentMinutes || 0} mins`
            })));
        } catch (error) {
            console.error("Error fetching daily report:", error);
            res.status(500).json({ error: "Failed to fetch daily report" });
        }
    });

    // 4. Monthly Complete Project
    app.get("/api/dd-executive/monthly-complete", async (req, res) => {
        try {
            const user = (req as any).user;
            const userId = user?.userId || user?.id;
            if (!userId) return res.status(401).json({ error: "User context not found" });

            const { filterSql, queryParams } = resolveTaskFilter(user, userId, "t");

            const period = (req.query.period as string) || "MO";
            let periodStartSql = "(date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
            if (period === "TD") periodStartSql = "(date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
            else if (period === "WK") periodStartSql = "(date_trunc('week', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
            else if (period === "MH" || period === "MO") periodStartSql = "(date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
            else if (period === "QU") periodStartSql = "(date_trunc('quarter', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";

            const result = await pool.query(`
                SELECT
                    u.name as "userName",
                    c.company_name as "companyName",
                    p.name as "projectName",
                    t.status,
                    t.updated_at as "updatedAt",
                    COALESCE((SELECT SUM(duration_minutes) FROM drm.task_time_logs WHERE task_id = t.id), 0)::int as "spentMinutes"
                FROM drm.tasks t
                LEFT JOIN drm.users u ON u.id::text = t.assigned_to_user_id::text
                LEFT JOIN drm.projects p ON p.id::text = t.project_id::text
                LEFT JOIN drm.customers c ON c.id::text = p.customer_id::text
                WHERE ${filterSql}
                  AND t.status = 'Completed'
                  AND t.updated_at >= ${periodStartSql}
                ORDER BY t.updated_at DESC
            `, queryParams);

            const legacyResult = await pool.query(
                `
                SELECT
                    u.name as "userName",
                    coalesce(nullif(trim(a.soft_task_cname), ''), 'Unknown') as "companyName",
                    coalesce(nullif(trim(tl.name), ''), nullif(trim(a.soft_task_name), ''), '-') as "projectName",
                    CASE
                      WHEN lower(coalesce(a.stauts, '')) IN ('end', 'completed', 'done', 'finish', 'finished') THEN 'Completed'
                      ELSE coalesce(nullif(trim(a.stauts), ''), 'Completed')
                    END as status,
                    coalesce(
                      NULLIF(trim(a.last_update), '')::timestamptz,
                      NULLIF(trim(a.assign_date), '')::timestamptz,
                      now()
                    ) as "updatedAt",
                    0::int as "spentMinutes"
                FROM legacy_archive.webxl_task_assign a
                LEFT JOIN legacy_archive.webxl_tasks_list tl
                  ON trim(tl._legacy_pk) = trim(a.task_id) OR trim(tl.id) = trim(a.task_id)
                JOIN migration_meta.migration_legacy_ids um
                  ON um.legacy_table = 'webxl_user'
                 AND um.legacy_id = trim(a.user_id)
                 AND um.modern_id::text = $1::text
                LEFT JOIN drm.users u ON u.id = um.modern_id::uuid
                WHERE lower(coalesce(a.stauts, '')) IN ('end', 'completed', 'done', 'finish', 'finished')
                  AND coalesce(
                        NULLIF(trim(a.last_update), '')::timestamptz,
                        NULLIF(trim(a.assign_date), '')::timestamptz,
                        now()
                      ) >= ${periodStartSql}
                ORDER BY 5 DESC
                LIMIT 100
                `,
                [userId],
            );

            const mapRow = (row: {
                userName?: string;
                companyName?: string;
                projectName?: string;
                status?: string;
                spentMinutes?: number;
            }) => ({
                name: row.userName?.charAt(0).toLowerCase() || "u",
                company: row.companyName || "Unknown",
                project: row.projectName || "-",
                status: row.status,
                spent: `${row.spentMinutes || 0} mins`,
            });

            const merged = [...result.rows, ...legacyResult.rows].map(mapRow);
            const seen = new Set<string>();
            const deduped = merged.filter((row) => {
                const key = `${row.company}|${row.project}|${row.status}`;
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            });

            res.json(deduped);
        } catch (error) {
            console.error("Error fetching monthly complete:", error);
            res.status(500).json({ error: "Failed to fetch monthly complete" });
        }
    });
}
