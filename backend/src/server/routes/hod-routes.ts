import type { Express, Request, Response, NextFunction } from "express";
import { Router } from "express";
import { z } from "zod";
import { hodRepository, getDateFromForPeriod } from "../repositories/hod.repository";
import { projectsRepository } from "../repositories/projects.repository";
import { pool } from "../db";
import { reopenAccountRejectedGm } from "./services/gm-account-reopen.service";
import { isHodAllowed, normalizeRole, isManagerialRole } from "../utils/role-utils";
import { getDepartmentFilterUserIds } from "./dashboard-routes";
import { registerHodQuickActionRoutes } from "./hod-quick-actions.routes";
import { generateInvoicesAfterFinalGmApproval } from "./services/gm-invoice-generation.service";
import { startProjectsOnFirstInstallment } from "./services/partial-gm-auto-approve.service";
import { resolveOrCreateCanonicalDrmId } from "../utils/drm-id-utils";
import { GM_INVOICE_GENERATION_TIMING } from "../../shared/gm-sales-constants";
import { NotificationService } from "./services/notification-service";
import { notifyFromSql, notifyUserIds } from "../utils/action-notify";
import { fetchTopSellingMetrics } from "../services/top-selling-metrics.service";
import { fetchHodLegacyDailyReport } from "../services/hod-dashboard-legacy.service";
import { fetchPpExecutiveLegacyDailyReport } from "./services/pp-executive-legacy.service";
import { pkMidnight, pkTodayYmd } from "../utils/pk-time";

// Bell notification to the GM owner (sales person > creator > customer owner), plus an
// optional extra column (withdrawal / update requester). Fire-and-forget; never throws.
function notifyHodGmAction(
  gmId: string,
  actorId: string | undefined,
  build: (company: string) => string,
  type: string,
  extraUserCol?: "withdrawal_requested_by" | "update_requested_by",
): void {
  void (async () => {
    try {
      const extra = extraUserCol ? `g.${extraUserCol}::text as uid2,` : "";
      const { rows } = await pool.query(
        `select coalesce(
           case when g.sales_person_id::text ~* '^[0-9a-f]{8}-' then g.sales_person_id::text end,
           case when g.created_by::text ~* '^[0-9a-f]{8}-' then g.created_by::text end,
           c.owner_user_id::text) as uid, ${extra}
         coalesce(nullif(trim(g.company_name), ''), 'Unknown') as company
         from drm.gm_entries g left join drm.customers c on c.id = g.customer_id
         where g.id::text = $1::text`,
        [String(gmId)],
      );
      const r = rows[0];
      if (!r) return;
      await notifyUserIds([r.uid, r.uid2], {
        actorId,
        message: build(r.company),
        type,
        module: "gm",
        entityType: "gm_entry",
        entityId: String(gmId),
        targetUrl: "/sales/dashboard",
      });
    } catch (e) {
      console.error("[hod] notifyHodGmAction failed:", (e as Error)?.message || e);
    }
  })();
}


const router = Router();

// Accepts HOD/Admin/Manager as elevated roles for these routes
// NOTE: If a user's role is updated in DB, they must log out/in to refresh the JWT payload.
function requireHod(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    return res.status(401).json({ success: false, message: "Not authenticated" });
  }
  
  // Bypass role check in local dev when MOCK_AUTH is enabled to avoid UI sync issues
  if (process.env.MOCK_AUTH === "true") {
    return next();
  }
  const rawRole = req.user.roleId;
  const tokenRole = normalizeRole(rawRole);
  if (!isHodAllowed(tokenRole)) {
    console.warn(
      `[${new Date().toISOString()}] HOD_GUARD 403 ${req.method} ${req.originalUrl} userId=${req.user.userId} rawRole="${rawRole}" tokenRole="${tokenRole}" allowed="${["hod", "admin", "manager"].join(",")}"`,
    );
    return res
      .status(403)
      .json({
        success: false,
        message:
          "Access denied: HOD/Admin required. If your role was changed in DB, logout/login (or refresh token) to update your access.",
      });
  }
  // ensure normalized role propagates
  req.user.roleId = tokenRole;
  next();
}

function logApi(req: Request, status: number, payload: unknown) {
  const ts = new Date().toISOString();
  console.log(`[${ts}] ${req.method} ${req.originalUrl}`);
  console.log(`Status: ${status}`);
  console.log(`Body: ${JSON.stringify(req.body)}`);
  console.log(`Response: ${JSON.stringify(payload)}`);
}


router.get("/daily-report", async (req, res) => {
  try {
    const client = await pool.connect();
    try {
      const role = req.user!.roleId;
      // Allow broader access for the Product Posting Dashboard
      const isManager = isManagerialRole(role) || isHodAllowed(role);

      // Report window in Pakistan time. A task is listed when it was actually worked on inside the
      // window: timer time logged, links/files submitted, status changed, timer running now, or
      // assigned in the window. "Spent" = time worked inside the window only.
      //   daily = today · yesterday = yesterday · weekly = this week (Mon..now) · all = everything
      const period = String(req.query.period || "daily").toLowerCase();
      const todayStart = pkMidnight(pkTodayYmd());
      const DAY = 864e5;
      let winFrom: Date;
      let winTo: Date = new Date();
      if (period === "yesterday") {
        winFrom = new Date(todayStart.getTime() - DAY);
        winTo = todayStart;
      } else if (period === "weekly" || period === "wk") {
        const [y, m, d] = pkTodayYmd().split("-").map(Number);
        const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
        winFrom = new Date(todayStart.getTime() - (dow === 0 ? 6 : dow - 1) * DAY);
      } else if (period === "all" || period === "overall") {
        winFrom = new Date(0);
      } else {
        winFrom = todayStart;
      }
      const isAll = period === "all" || period === "overall";

      const params: any[] = [winFrom, winTo, isAll];
      if (!isManager) params.push(req.user!.userId);
      const queryText = `
        SELECT
          t.id::text,
          COALESCE(NULLIF(TRIM(u.full_name), ''), NULLIF(TRIM(u.name), ''), u.username) as "name",
          COALESCE(c.company_name, i.company_name, 'Unknown') as "company",
          COALESCE(NULLIF(TRIM(p.workspace), ''), p.name, '-') as "project",
          CASE
            WHEN COALESCE(i.amount, 0)::numeric = 0
              OR lower(trim(coalesce(i.payment_method, ''))) = 'free' THEN '1'
            ELSE '0'
          END as "free",
          t.title as "task",
          t.status,
          coalesce(lk.n, 0)::text as "run",
          round(coalesce(tl.m, 0) + coalesce(rt.m, 0))::int as "spent",
          greatest(tl.last_at, lk.last_at, hs.last_at,
                   CASE WHEN rt.m > 0 THEN now() END,
                   CASE WHEN t.created_at >= $1 AND t.created_at < $2 THEN t.created_at END,
                   CASE WHEN $3 THEN greatest(t.updated_at, t.created_at) END) as "createdAt",
          p.id as "projectId"
        FROM drm.tasks t
        LEFT JOIN drm.users u ON t.assigned_to_user_id = u.id
        LEFT JOIN drm.projects p ON t.project_id = p.id
        LEFT JOIN drm.customers c ON p.customer_id = c.id
        LEFT JOIN drm.product_posting_invoices i ON p.invoice_id = i.id
        LEFT JOIN LATERAL (
          SELECT sum(coalesce(l.time_spent_seconds / 60.0, l.duration_minutes::float, 0)) AS m, max(l.start_at) AS last_at
            FROM drm.task_time_logs l
           WHERE l.task_id = t.id AND l.start_at >= $1 AND l.start_at < $2
             AND ($3 OR coalesce(l.notes, '') <> 'Old DRM time')
        ) tl ON true
        LEFT JOIN LATERAL (
          SELECT count(*) AS n, max(f.created_at) AS last_at
            FROM drm.task_files f
           WHERE f.task_id = t.id AND f.created_at >= $1 AND f.created_at < $2
        ) lk ON true
        LEFT JOIN LATERAL (
          SELECT max(h.changed_at) AS last_at
            FROM drm.task_status_history h
           WHERE h.task_id = t.id AND h.changed_at >= $1 AND h.changed_at < $2
             AND coalesce(h.notes, '') NOT LIKE '%moved into the new flow automatically%'
        ) hs ON true
        LEFT JOIN LATERAL (
          SELECT CASE WHEN t.timer_started_at IS NOT NULL AND t.timer_started_at < $2
                      THEN greatest(0, extract(epoch from (least(now(), $2::timestamptz) - greatest(t.timer_started_at, $1::timestamptz))) / 60.0)
                 END AS m
        ) rt ON true
        WHERE coalesce(t.is_deleted, false) = false
        ${isManager ? "" : "AND t.assigned_to_user_id = $4::uuid"}
          AND ($3 OR tl.m > 0 OR lk.n > 0 OR hs.last_at IS NOT NULL OR rt.m > 0
               OR (t.created_at >= $1 AND t.created_at < $2))
        ORDER BY "createdAt" DESC NULLS LAST
        LIMIT ${isAll ? 300 : 200}
      `;
      const result = await client.query(queryText, params);

      const modernRows = result.rows.map((row) => ({
        ...row,
        spent: `${Number(row.spent || 0)} mins`,
      }));

      let legacyRows = isManager ? await fetchHodLegacyDailyReport(period) : [];
      const roleId = String(req.user!.roleId || "");
      if (!isManager && roleId === "product_posting_executive") {
        legacyRows = await fetchPpExecutiveLegacyDailyReport(req.user!.userId, period, winFrom, winTo);
      }

      const merged = [...modernRows, ...legacyRows]
        .sort(
          (a, b) =>
            new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime(),
        )
        .slice(0, isAll ? 300 : 200);

      const response = { success: true, data: merged };
      logApi(req, 200, response);
      return res.json(response);
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("HOD daily report fetch error:", error);
    const response = { success: false, message: "Failed to load daily report" };
    logApi(req, 500, response);
    return res.status(500).json(response);
  }
});

async function fetchOrgLegacyActivityCounts(dateFrom: Date | null): Promise<{
  distinctProjects: number;
  completed: number;
  upcoming: number;
  inProgress: number;
  delay: number;
}> {
  try {
    const params: any[] = [];
    let periodSql = "";
    if (dateFrom) {
      params.push(dateFrom);
      periodSql = `
        AND coalesce(
          NULLIF(trim(a.last_update), '')::timestamptz,
          NULLIF(trim(a.assign_date), '')::timestamptz,
          now()
        ) >= $1`;
    }
    const { rows } = await pool.query(
      `
        WITH latest_assign AS (
          SELECT DISTINCT ON (trim(a.pro_id))
            lower(trim(coalesce(a.stauts, ''))) AS status,
            trim(coalesce(a.qa_date, '')) AS qa_date,
            trim(coalesce(a.fy_date, '')) AS fy_date,
            trim(coalesce(a.assign_date, '')) AS assign_date,
            trim(coalesce(a.fy_status, '')) AS fy_status
          FROM legacy_archive.webxl_task_assign a
          WHERE trim(coalesce(a.pro_id, '')) <> ''
            ${periodSql}
          ORDER BY trim(a.pro_id),
            coalesce(
              NULLIF(trim(a.last_update), '')::timestamptz,
              NULLIF(trim(a.assign_date), '')::timestamptz,
              now()
            ) DESC
        )
        SELECT
          count(*)::int AS distinct_projects,
          count(*) FILTER (
            WHERE status IN ('end', 'completed', 'done', 'finish', 'finished', 'closed')
          )::int AS completed,
          count(*) FILTER (
            WHERE status IN (
              '', 'todo', 'blocked', 'wait', 'waiting', 'assign', 'pending', 'panding', 'new', 'stop'
            )
          )::int AS upcoming,
          count(*) FILTER (
            WHERE status LIKE '%run%'
               OR status LIKE '%progress%'
               OR status IN ('inprogress', 'in progress', 'start', 'started', 'working')
          )::int AS in_progress,
          count(*) FILTER (
            WHERE status = 'task overdue'
               OR (
                 coalesce(fy_status, '') <> '1'
                 AND assign_date <> ''
                 AND status NOT IN ('end', 'completed', 'done', 'finish', 'finished', 'closed')
               )
          )::int AS delay_projects
        FROM latest_assign
      `,
      params,
    );
    const row = rows[0] || {};
    return {
      distinctProjects: Number(row.distinct_projects || 0),
      completed: Number(row.completed || 0),
      upcoming: Number(row.upcoming || 0),
      inProgress: Number(row.in_progress || 0),
      delay: Number(row.delay_projects || 0),
    };
  } catch (err) {
    console.error("HOD legacy activity counts failed (non-fatal):", err);
    return { distinctProjects: 0, completed: 0, upcoming: 0, inProgress: 0, delay: 0 };
  }
}

router.get("/dashboard/important-stats", async (req, res) => {
  try {
    const client = await pool.connect();
    try {
      const period = typeof req.query.period === "string" ? req.query.period : undefined;
      const dateFrom = getDateFromForPeriod(period);

      // This endpoint is shared by the real HOD/Super HOD dashboards (which
      // should see company-wide numbers) AND several department-manager
      // dashboards (SEO/SMM, Product Posting, Verification, QA) that were
      // previously getting the exact same unscoped, company-wide project
      // counts under their own department's header. getDepartmentFilterUserIds
      // returns null only for true global roles — a department manager gets
      // back their own team's user ids instead.
      const activeRoleForScope = (req.user as any)?.activeRoleId || req.user?.roleId;
      const allowedProjectUserIds = isManagerialRole(activeRoleForScope)
        ? await getDepartmentFilterUserIds(req)
        : null;
      const projectScopeParams: any[] = [];
      let projectScopeSql = "";
      if (allowedProjectUserIds) {
        projectScopeParams.push(allowedProjectUserIds);
        projectScopeSql = `AND (owner_user_id = ANY($1::uuid[]) OR (owner_user_id IS NULL AND created_by = ANY($1::uuid[])))`;
      }

      let periodSql = "";
      if (dateFrom) {
        projectScopeParams.push(dateFrom);
        periodSql = ` AND coalesce(p.updated_at, p.created_at) >= $${projectScopeParams.length}`;
      }

      // Real statistics queries (modern drm.projects)
      const statsQuery = await client.query(
        `
        SELECT
          COUNT(*)::int as "total",
          COUNT(*) FILTER (
            WHERE LOWER(status::text) IN ('completed', 'success', 'approved')
          )::int as "completed",
          COUNT(*) FILTER (
            WHERE LOWER(status::text) IN ('in progress', 'in_progress', 'active', 'running')
          )::int as "in_progress",
          COUNT(*) FILTER (
            WHERE LOWER(status::text) IN (
              'pending', 'waiting', 'ready_for_qa', 'todo', 'blocked', 'onhold'
            )
          )::int as "pending_queue",
          COUNT(*) FILTER (
            WHERE (end_date < NOW())
              AND LOWER(status::text) IN ('active', 'in progress', 'in_progress', 'pending', 'running')
          )::int as "delayed"
        FROM drm.projects p
        WHERE coalesce(p.is_deleted, false) = false
          ${projectScopeSql}
          ${periodSql}
      `,
        projectScopeParams,
      );
      const upcomingQuery = await client.query(
        `
        SELECT COUNT(*)::int as count
        FROM drm.projects p
        WHERE coalesce(p.is_deleted, false) = false
          AND p.end_date >= NOW() AND p.end_date <= NOW() + INTERVAL '7 days'
          ${projectScopeSql}
          ${periodSql.replace(/\bp\./g, "p.")}
      `,
        projectScopeParams,
      );

      const legacy = await fetchOrgLegacyActivityCounts(dateFrom);

      // Get GM Verification Pending count
      const gmPendingQuery = await client.query(`
        SELECT COUNT(*) as count FROM drm.gm_entries 
        WHERE (approval_status IS NULL OR approval_status = 'pending_hod')
        AND COALESCE(is_deleted, false) = false
      `);

      // Get Leave application count (strictly pending)
      const leaveCount = await client.query(`
        SELECT COUNT(*) as count
        FROM drm.leave_requests
        WHERE status = 'Pending'
      `);

      // Get active team count (users)
      const activeTeam = await client.query(`
        SELECT COUNT(*) as count
        FROM drm.users
        WHERE is_active = true
      `);

      // Get real QA-verification-pending count (tasks actually awaiting QA,
      // not a re-labeled copy of the project "pending" count).
      const qaVerificationQuery = await client.query(`
        SELECT COUNT(*) as count
        FROM drm.tasks
        WHERE status = 'READY_FOR_QA'
      `);

      const row = statsQuery.rows[0];
      const total = parseInt(row.total || "0", 10);
      const completed = parseInt(row.completed || "0", 10) + legacy.completed;
      const pendingQueue = parseInt(row.pending_queue || "0", 10);
      const delayed = parseInt(row.delayed || "0", 10) + legacy.delay;
      const inProgress =
        parseInt(row.in_progress || "0", 10) + legacy.inProgress;
      const pendingOps = pendingQueue + inProgress + legacy.upcoming;
      const activitiesTotal = dateFrom
        ? Math.max(total, completed + pendingOps + delayed)
        : Math.max(total, legacy.distinctProjects);
      const upcoming =
        parseInt(upcomingQuery.rows[0]?.count || "0", 10) + legacy.upcoming;
      const gmPending = parseInt(gmPendingQuery.rows[0]?.count || "0");
      const leaves = parseInt(leaveCount.rows[0]?.count || "0");
      const activeUsers = parseInt(activeTeam.rows[0]?.count || "0");
      const qaVerification = parseInt(qaVerificationQuery.rows[0]?.count || "0");
      const topSelling = await fetchTopSellingMetrics(dateFrom);

      const stats = {
        delayProjects: delayed,
        upcoming,
        completed,
        inProgress,
        pending: pendingOps,
        qaVerification,
        leaveApplication: leaves,
        activeTeam: activeUsers,
        depVerification: gmPending,
        topSelling,
        activities: {
          totalProjects: activitiesTotal,
          complete: completed,
          pending: pendingOps,
          delay: delayed,
          free: Math.max(0, activitiesTotal - completed - pendingOps - delayed),
        },
      };

      const response = { success: true, data: stats };
      logApi(req, 200, response);
      return res.json(response);
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("HOD important stats error:", error);
    const response = { success: false, message: "Failed to load important stats" };
    logApi(req, 500, response);
    return res.status(500).json(response);
  }
});

router.get("/projects/delayed", async (req, res) => {
  try {
    const { fetchLegacyDelayProjectsDetailed } = await import("../utils/delay-project-legacy");
    const section = typeof req.query.section === "string" ? req.query.section : "all";
    const departmentId = typeof req.query.departmentId === "string" ? req.query.departmentId : undefined;
    const userId = typeof req.query.userId === "string" ? req.query.userId : undefined;
    const startDate = typeof req.query.startDate === "string" ? req.query.startDate : undefined;
    const endDate = typeof req.query.endDate === "string" ? req.query.endDate : undefined;
    const search = typeof req.query.search === "string" ? req.query.search : undefined;
    const page = req.query.page ? Number(req.query.page) : 1;
    const pageSize = req.query.pageSize ? Number(req.query.pageSize) : 50;

    const legacy = await fetchLegacyDelayProjectsDetailed({
      section: section as any,
      departmentId,
      userId,
      startDate,
      endDate,
      search,
      page: Number.isFinite(page) ? page : 1,
      pageSize: Number.isFinite(pageSize) ? pageSize : 50,
    });

    if (legacy.total > 0) {
      return res.json({
        success: true,
        data: legacy.rows,
        total: legacy.total,
        page: Number.isFinite(page) ? page : 1,
        pageSize: Number.isFinite(pageSize) ? pageSize : 50,
        source: "legacy",
      });
    }

    const data = await projectsRepository.getDetailedDelayedProjects();
    return res.json({ success: true, data, total: data.length, source: "modern" });
  } catch (error) {
    console.error("HOD detailed delayed projects error:", error);
    return res.status(500).json({ success: false, message: "Failed to load detailed delayed projects" });
  }
});

router.get("/projects/upcoming", async (req, res) => {
  try {
    const data = await projectsRepository.getDetailedUpcomingProjects();
    return res.json({ success: true, data });
  } catch (error) {
    console.error("HOD detailed upcoming projects error:", error);
    return res.status(500).json({ success: false, message: "Failed to load detailed upcoming projects" });
  }
});

router.use(requireHod);

router.get("/dashboard/summary", async (req, res) => {
  try {
    const period = typeof req.query.period === "string" ? req.query.period : undefined;
    const data = await hodRepository.getSummary(period);
    const response = { success: true, data };
    logApi(req, 200, response);
    return res.json(response);
  } catch (error) {
    console.error("HOD summary error:", error);
    const response = { success: false, message: "Failed to load summary" };
    logApi(req, 500, response);
    return res.status(500).json(response);
  }
});

router.get("/approvals", async (req, res) => {
  try {
    const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit ?? "20"), 10) || 20));
    const type = typeof req.query.type === "string" ? req.query.type : undefined;
    const search = typeof req.query.search === "string" ? req.query.search : undefined;

    const { items, total } = await hodRepository.getPendingApprovals(page, limit, type, search);

    const response = {
      success: true,
      data: items,
      meta: { total, page, limit },
    };
    logApi(req, 200, response);
    return res.json(response);
  } catch (error) {
    console.error("HOD approvals error:", error);
    const response = { success: false, message: "Failed to load approvals" };
    logApi(req, 500, response);
    return res.status(500).json(response);
  }
});

router.post("/approvals/:id/approve", async (req, res) => {
  try {
    const approvalId = req.params.id;
    const updated = await hodRepository.approveApproval(approvalId, req.user!.userId);
    if (!updated) {
      const response = { success: false, message: "Approval not found or already processed" };
      logApi(req, 404, response);
      return res.status(404).json(response);
    }
    const response = { success: true, message: "Approved successfully", data: updated };
    logApi(req, 200, response);

    // The 2 default invoices are no longer generated here on HOD approval —
    // per explicit request, they're only generated once the Account Manager
    // approves this GM entry (see gm-pool-routes.ts's account-manager-approve
    // handler), not as soon as HOD approves it via this generic queue.

    return res.json(response);



  } catch (error) {
    console.error("HOD approve error:", error);
    const response = { success: false, message: "Failed to approve" };
    logApi(req, 500, response);
    return res.status(500).json(response);
  }
});

router.post("/approvals/:id/reject", async (req, res) => {
  try {
    const approvalId = req.params.id;
    const reason = typeof req.body?.reason === "string" ? req.body.reason : undefined;
    const updated = await hodRepository.rejectApproval(approvalId, req.user!.userId, reason);
    if (!updated) {
      const response = { success: false, message: "Approval not found or already processed" };
      logApi(req, 404, response);
      return res.status(404).json(response);
    }
    const response = { success: true, message: "Rejected successfully", data: updated };
    logApi(req, 200, response);
    return res.json(response);



  } catch (error) {
    console.error("HOD reject error:", error);
    const response = { success: false, message: "Failed to reject" };
    logApi(req, 500, response);
    return res.status(500).json(response);
  }
});

// Quick actions
const leaveApproveSchema = z.object({ leaveId: z.string().uuid() });
router.post("/leaves/approve", async (req, res) => {
  try {
    const { leaveId } = leaveApproveSchema.parse(req.body);
    await pool.query(
      `update drm.leave_requests
       set status = 'Approved', approved_by = $2, updated_at = now()
       where id = $1`,
      [leaveId, req.user!.userId],
    );
    void notifyFromSql(
      `select user_id::text as uid,
              coalesce(nullif(trim(leave_type::text), ''), 'Leave') as lt
         from drm.leave_requests where id = $1`,
      [leaveId],
      {
        actorId: req.user!.userId,
        message: "Your leave request was approved by HOD.",
        type: "SUCCESS",
        module: "leave",
        entityType: "leave_request",
        entityId: String(leaveId),
        targetUrl: "/hr/leave-request",
      },
    );
    const response = { success: true, message: "Leave approved" };
    logApi(req, 200, response);
    return res.json(response);
  } catch (error) {
    console.error("HOD leave approve error:", error);
    const response = { success: false, message: "Failed to approve leave" };
    logApi(req, 400, response);
    return res.status(400).json(response);
  }
});

router.post("/projects/escalate", async (req, res) => {
  const response = { success: true, message: "Project escalation recorded" };
  logApi(req, 200, response);
  return res.json(response);
});

router.post("/gm/reassign", async (req, res) => {
  const response = { success: true, message: "GM reassignment recorded" };
  logApi(req, 200, response);
  return res.json(response);
});

router.post("/notify-sales", async (req, res) => {
  const response = { success: true, message: "Sales team notified" };
  logApi(req, 200, response);
  return res.json(response);
});

router.post("/reports", async (req, res) => {
  const response = { success: true, message: "Report request queued" };
  logApi(req, 200, response);
  return res.json(response);
});

router.post("/sync", async (req, res) => {
  const response = { success: true, message: "Sync triggered" };
  logApi(req, 200, response);
  return res.json(response);
});

// Verification endpoints
router.get("/verification/gms", async (req, res) => {
  try {
    const client = await pool.connect();
    try {
      const result = await client.query(`
        SELECT 
          ge.id,
          ge.drm_id as "drmId",
          ge.member_id as "memberId",
          ge.order_id as "orderId",
          ge.company_name as "company",
          ge.sales_person_name as "salePerson",
          ge.added_by_name as "servicePerson",
          ge.package_type as "package",
          ge.entry_type as "type",
          ge.amount_usd as "orderDollar",
          ge.package_price_usd as "packagePrice",
          ge.customer_dollar as "customerDollar",
          ge.dollar_rate as "dollarRate",
          ge.amount_pkr as "pkr",
          ge.alibaba_discount_usd as "alibabaDiscount",
          ge.extra_discount_usd as "extraDiscount",
          ge.extra_discount_pkr as "extraDiscountPkr",
          ge.extra_discount_hod as "extraDiscountHod",
          ge.final_order_usd as "finalOrder",
          ge.is_partial_payment as "isPartial",
          ge.is_loan as "isLoan",
          ge.canonical_gm_type as "canonicalGmType",
          ge.status,
          ge.hod_status as "hodStatus",
          ge.accountant_status as "accountantStatus",
          ge.payment_status as "paymentStatus",
          ge.payment_proof_url as "paymentProofUrl",
          ge.installments as "installments",
          ge.created_at as "createdAt",
          ge.updated_at as "updatedAt"
        FROM drm.gm_entries ge
        WHERE (ge.approval_status IS NULL OR ge.approval_status = 'pending_hod')
        ORDER BY ge.created_at DESC
        LIMIT 100
      `);

      // Simplified logging to avoid potential runtime errors
      console.log(`[DEBUG] Found ${result.rows.length} GM entries.`);
      if (result.rows.length > 0) {
        console.log("First entry status:", result.rows[0].status);
      }

      const response = { success: true, data: result.rows };
      logApi(req, 200, response);
      return res.json(response);
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("HOD GMs fetch error:", error);
    const response = { success: false, message: "Failed to load GM pool entries" };
    logApi(req, 500, response);
    return res.status(500).json(response);
  }
});

// Phase 3 — the financial fields below (discounts, dollar rate, PKR/USD
// amounts, installments) previously flowed straight from req.body into the
// (already-parameterized) UPDATE below with no validation at all.
const gmVerificationInstallmentSchema = z
  .object({
    dollar: z.coerce.number().finite().nonnegative().optional(),
    pkr: z.coerce.number().finite().nonnegative().optional(),
    chequeNo: z.string().trim().max(100).optional(),
    payDate: z.string().trim().max(40).optional(),
  })
  .strict();

export const gmVerificationStatusSchema = z
  .object({
    status: z.enum(["Approved", "Rejected"]),
    installments: z.array(gmVerificationInstallmentSchema).max(60).optional(),
    extraDiscountHod: z.coerce.number().finite().nonnegative().max(1_000_000_000).optional(),
    extraDiscountPkr: z.coerce.number().finite().nonnegative().max(1_000_000_000).optional(),
    extraDiscount: z.coerce.number().finite().nonnegative().max(1_000_000_000).optional(),
    alibabaDiscount: z.coerce.number().finite().nonnegative().max(1_000_000_000).optional(),
    dollarRate: z.coerce.number().finite().positive().max(10_000).optional(),
    pkr: z.coerce.number().finite().nonnegative().max(1_000_000_000_000).optional(),
    orderDollar: z.coerce.number().finite().nonnegative().max(1_000_000_000).optional(),
    customerDollar: z.coerce.number().finite().nonnegative().max(1_000_000_000).optional(),
    notes: z.string().trim().max(2000).optional(),
    accountType: z.string().trim().max(60).optional(),
  })
  .strict();

router.post("/verification/gms/:id/status", async (req, res) => {
  try {
    const { id } = req.params;
    const parsed = gmVerificationStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ success: false, message: "Invalid request payload", details: parsed.error.errors });
    }
    const { status, installments, extraDiscountHod, extraDiscountPkr, extraDiscount,
      alibabaDiscount, dollarRate, pkr, orderDollar, customerDollar, notes, accountType } = parsed.data;

    const client = await pool.connect();
    try {
      // Approval is gated server-side (not just in the UI) on Extra Discount HOD
      // exactly matching the Sales-requested Extra Discount — mirrors the check
      // in handleSaveGmStatus on the client, but re-validated here against the
      // entry's own stored extra_discount_usd so it can't be bypassed by a
      // direct API call that skips or spoofs the client-side check.
      if (status === "Approved") {
        const currentRes = await client.query(
          `SELECT COALESCE(extra_discount_usd, 0)::numeric AS extra_discount_usd,
                  COALESCE(final_order_usd, amount_usd, 0)::numeric AS final_order_usd,
                  COALESCE(dollar_rate, 0)::numeric AS dollar_rate,
                  COALESCE(amount_pkr, 0)::numeric AS amount_pkr
             FROM drm.gm_entries WHERE id = $1`,
          [id],
        );
        if (currentRes.rows.length === 0) {
          const response = { success: false, message: "GM entry not found" };
          logApi(req, 404, response);
          return res.status(404).json(response);
        }
        const row = currentRes.rows[0];
        const rate = Number(row.dollar_rate ?? 0);
        const finalOrder = Number(row.final_order_usd ?? 0);
        const pkr = Number(row.amount_pkr ?? 0);
        const expectedExtraPkr = rate > 0 ? Math.max(0, Math.round(finalOrder * rate - pkr)) : 0;
        const requestedDiscount =
          rate > 0 ? Number((expectedExtraPkr / rate).toFixed(2)) : Number(row.extra_discount_usd ?? 0);
        if (extraDiscountHod === undefined) {
          const response = {
            success: false,
            message: "Extra Discount HOD is required before this GM entry can be approved.",
          };
          logApi(req, 400, response);
          return res.status(400).json(response);
        }
        if (Math.abs(extraDiscountHod - requestedDiscount) > 0.01) {
          const response = {
            success: false,
            message: `Extra Discount HOD (${extraDiscountHod}) must exactly match the requested Extra Discount (${requestedDiscount}) before this GM entry can be approved.`,
          };
          logApi(req, 400, response);
          return res.status(400).json(response);
        }
      }

      // Build dynamic SET clauses for optional fields
      const setClauses: string[] = [
        "status = $1",
        "hod_status = $1",
        "updated_at = now()"
      ];
      const params: any[] = [status, id];
      let paramIdx = 3;

      // When HOD approves, move to next stage so Account Manager can see it
      if (status === "Approved") {
        setClauses.push("approval_status = 'pending_managers'");
        setClauses.push("account_manager_status = 'pending'");
        setClauses.push(`hod_approved_by = $${paramIdx++}`);
        setClauses.push(`hod_approved_at = now()`);
        params.push(req.user!.userId); // becomes $3
      }


      if (installments !== undefined) {
        setClauses.push(`installments = $${paramIdx++}`);
        params.push(JSON.stringify(installments));
      }
      if (extraDiscountHod !== undefined) {
        setClauses.push(`extra_discount_hod = $${paramIdx++}`);
        params.push(extraDiscountHod || 0);
      }
      if (extraDiscountPkr !== undefined) {
        setClauses.push(`extra_discount_pkr = $${paramIdx++}`);
        params.push(extraDiscountPkr || 0);
      }
      if (extraDiscount !== undefined) {
        setClauses.push(`extra_discount_usd = $${paramIdx++}`);
        params.push(extraDiscount || 0);
      }
      if (alibabaDiscount !== undefined) {
        setClauses.push(`alibaba_discount_usd = $${paramIdx++}`);
        params.push(alibabaDiscount || 0);
      }
      if (dollarRate !== undefined) {
        setClauses.push(`dollar_rate = $${paramIdx++}`);
        params.push(dollarRate || 0);
      }
      if (pkr !== undefined) {
        setClauses.push(`amount_pkr = $${paramIdx++}`);
        params.push(pkr || 0);
      }
      if (orderDollar !== undefined) {
        setClauses.push(`amount_usd = $${paramIdx++}`);
        params.push(orderDollar || 0);
      }
      if (customerDollar !== undefined) {
        setClauses.push(`customer_dollar = $${paramIdx++}`);
        params.push(customerDollar || 0);
      }
      if (notes !== undefined) {
        setClauses.push(`notes = $${paramIdx++}`);
        params.push(notes || '');
      }
      if (accountType !== undefined) {
        setClauses.push(`entry_type = $${paramIdx++}`);
        params.push(accountType || 'New');
      }

      const updateResult = await client.query(
        `UPDATE drm.gm_entries SET ${setClauses.join(', ')} WHERE id = $2
         RETURNING company_name, created_by, sales_person_id, sales_person_name, customer_id`,
        params
      );

      // Send notification to the GM entry creator
      const entry = updateResult.rows[0];
      if (entry) {
        // Resolve the user to notify: sales_person_id > customer owner > sales_person_name match > created_by
        let notifyUserId = entry.sales_person_id || null;

        if (!notifyUserId && entry.customer_id) {
          const custRes = await client.query(
            "SELECT owner_user_id FROM drm.customers WHERE id = $1",
            [entry.customer_id]
          );
          if (custRes.rows[0]?.owner_user_id) notifyUserId = custRes.rows[0].owner_user_id;
        }

        if (!notifyUserId && entry.sales_person_name) {
          const userRes = await client.query(
            "SELECT id FROM drm.users WHERE lower(full_name) = lower($1) OR lower(name) = lower($1) OR lower(username) = lower($1) LIMIT 1",
            [entry.sales_person_name.trim()]
          );
          if (userRes.rows[0]?.id) notifyUserId = userRes.rows[0].id;
        }

        // Final fallback: notify the person who created the GM entry
        if (!notifyUserId && entry.created_by) {
          notifyUserId = entry.created_by;
        }

        if (notifyUserId) {
          const companyName = entry.company_name || 'Unknown';
          const notifMsg = status === "Approved"
            ? `Your GM entry for '${companyName}' has been approved by the HOD. It has been forwarded to the Account Department for further review.`
            : `Your GM entry for '${companyName}' has been rejected by the HOD. Please contact your manager for further details.`;

          try {
            await NotificationService.notify({
              userId: String(notifyUserId),
              message: notifMsg,
              type: status === "Approved" ? "SUCCESS" : "ERROR",
              targetUrl: "/account/gm-entries"
            });
            console.log(`[HOD] Notification sent to user ${notifyUserId} for GM ${id} - ${status}`);
          } catch (notifErr) {
            console.error("[HOD] Failed to send GM status notification:", notifErr);
          }
        } else {
          console.warn(`[HOD] Could not resolve notifyUserId for GM entry ${id}`);
        }
      }

      // The 2 default invoices are no longer generated here on HOD approval —
      // per explicit request, they're only generated once the Account
      // Manager approves this GM entry (see gm-pool-routes.ts's
      // account-manager-approve handler), not as soon as HOD approves it via
      // this GM-verification screen.

      // Partial / Loan GM whose first installment is already received: create its Listing Page / Minisite invoices.
      if (status === "Approved") await startProjectsOnFirstInstallment(String(id), req.user!.userId, req);

      const response = { success: true, message: `GM entry ${status} successfully` };
      logApi(req, 200, response);
      return res.json(response);
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("HOD GM status update error:", error);
    const response = { success: false, message: "Failed to update GM status" };
    logApi(req, 500, response);
    return res.status(500).json(response);
  }
});


router.get("/verification/leave-requests", async (req, res) => {
  try {
    const client = await pool.connect();
    try {
      const result = await client.query(`
        SELECT 
          lr.id,
          lr.user_id as "userId",
          COALESCE(
            NULLIF(TRIM(u.full_name), ''),
            NULLIF(TRIM(u.name), ''),
            NULLIF(TRIM(u.username), '')
          ) as "userName",
          u.email as "userEmail",
          lr.from_date as "fromDate",
          lr.to_date as "toDate",
          lr.leave_type as type,
          lr.purpose,
          lr.leave_type as "leaveType",
          lr.description as reason,
          lr.status,
          lr.approved_by_user_id as "approvedBy",
          lr.created_at as "createdAt"
        FROM drm.leave_requests lr
        LEFT JOIN drm.users u ON lr.user_id = u.id
        ORDER BY lr.created_at DESC
        LIMIT 100
      `);

      const response = { success: true, data: result.rows };
      logApi(req, 200, response);
      return res.json(response);
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("HOD leave requests fetch error:", error);
    const response = { success: false, message: "Failed to load leave requests" };
    logApi(req, 500, response);
    return res.status(500).json(response);
  }
});

router.get("/verification/waiting", async (req, res) => {
  try {
    const client = await pool.connect();
    try {
      const result = await client.query(`
        SELECT
          ge.id,
          ge.company_name as "companyName",
          ge.drm_id as "drmId",
          ge.status,
          ge.created_at as "createdAt",
          u.username as "createdByName"
        FROM drm.gm_entries ge
        LEFT JOIN drm.users u ON ge.created_by = u.id
        WHERE ge.approval_status IS NULL OR LOWER(ge.approval_status) IN ('pending', 'pending_hod')
        ORDER BY ge.created_at DESC
        LIMIT 100
      `);

      const response = { success: true, data: result.rows };
      logApi(req, 200, response);
      return res.json(response);
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("HOD waiting projects fetch error:", error);
    const response = { success: false, message: "Failed to load waiting projects" };
    logApi(req, 500, response);
    return res.status(500).json(response);
  }
});

router.get("/verification/update-requests", async (req, res) => {
  try {
    const client = await pool.connect();
    try {
      // Fetch Refund GM entries with creator name
      const refundGms = await client.query(`
        SELECT 
          r.id, 
          'Refund GM' as type,
          r.company_name as "company",
          u.username as "salePerson",
          r.amount,
          r.amount_type,
          r.comment as reason,
          r.created_at as "createdAt",
          r.status
        FROM drm.refund_gm_entries r
        LEFT JOIN drm.users u ON r.created_by_user_id = u.id
        WHERE r.status IN ('pending', 'Pending')
      `);

      // Fetch GM entries with active update requests
      const gmUpdateRequests = await client.query(`
        SELECT 
          ge.id,
          'GM Update' as type,
          ge.company_name as "company",
          ge.sales_person_name as "salePerson",
          ge.amount_usd as "orderDollar",
          ge.package_type as "package",
          ge.dollar_rate as "dollarRate",
          ge.amount_pkr as "pkr",
          ge.alibaba_discount_usd as "alibabaDiscount",
          ge.extra_discount_usd as "extraDiscount",
          ge.payment_status as "status",
          ge.accountant_status as "accountantStatus",
          ge.created_at as "createdAt",
          ge.drm_id as "drmId"
        FROM drm.gm_entries ge
        WHERE ge.update_request_status IS NOT NULL
      `);

      const mapToGmStructure = (item: any) => {
        const alibaba = parseFloat(item.alibabaDiscount || 0);
        const extra = parseFloat(item.extraDiscount || 0);
        const totalDiscount = alibaba + extra;
        const amount = parseFloat(item.orderDollar || item.amount || 0);

        // Calculate percentages if possible
        const alibabaPct = amount > 0 ? Math.round((alibaba / (amount + totalDiscount)) * 100) : 0;
        const extraPct = amount > 0 ? Math.round((extra / (amount + totalDiscount)) * 100) : 0;
        const totalPct = alibabaPct + extraPct;

        return {
          id: item.id,
          drmId: item.drmId || "-",
          companyName: item.company,
          salePerson: item.salePerson,
          package: item.package || "Basic",
          type: item.type || "New",
          orderDollar: amount,
          dollarRate: item.dollarRate || "0",
          pkr: item.pkr || item.amount || "0",
          discount: `$${alibaba} (${alibabaPct}%)`,
          extraDiscount: `$${extra} (${extraPct}%)`,
          totalDiscount: `$${totalDiscount} (${totalPct}%)`,
          status: item.status || "Pending",
          accountantStatus: item.accountantStatus || "Pending",
          createdAt: item.createdAt,
          reason: item.reason || ""
        };
      };

      const allRequests = [
        ...refundGms.rows.map(mapToGmStructure),
        ...gmUpdateRequests.rows.map(mapToGmStructure)
      ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      console.log(`[DEBUG] Update Requests: Refund=${refundGms.rowCount}, GM=${gmUpdateRequests.rowCount}, Total=${allRequests.length}`);
      if (allRequests.length === 0) {
        console.log("[DEBUG] Refund GMs Query Result:", JSON.stringify(refundGms.rows));
      }

      const response = { success: true, data: allRequests };
      logApi(req, 200, response);
      return res.json(response);
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("HOD update requests fetch error:", error);
    const response = { success: false, message: "Failed to load update requests" };
    logApi(req, 500, response);
    return res.status(500).json(response);
  }
});

router.get("/verification/temp-gm", async (req, res) => {
  try {
    const client = await pool.connect();
    try {
      const result = await client.query(`
        SELECT
          t.id,
          t.company_name AS "companyName",
          t.person_name AS "personName",
          t.amount,
          t.amount_type AS "amountType",
          t.reason,
          t.comment,
          t.status,
          t.created_at AS "createdAt",
          COALESCE(u.full_name, u.username, u.name, t.person_name) AS "requestedBy"
        FROM drm.temp_gm_entries t
        LEFT JOIN drm.users u ON u.id = COALESCE(t.created_by_user_id, t.created_by)
        WHERE COALESCE(t.is_deleted, false) = false
          AND lower(COALESCE(t.status, '')) IN ('pending')
        ORDER BY t.created_at ASC
      `);
      return res.json({ success: true, data: result.rows });
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("HOD temp GM fetch error:", error);
    return res.status(500).json({ success: false, message: "Failed to load Temp GM requests" });
  }
});

router.post("/verification/temp-gm/:id/approve", async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ success: false, message: "Not authenticated" });
    const { id } = req.params;
    const result = await pool.query(
      `UPDATE drm.temp_gm_entries
       SET status = 'approved', hod_approved_at = NOW(), updated_at = NOW()
       WHERE id = $1
         AND COALESCE(is_deleted, false) = false
         AND lower(COALESCE(status, '')) = 'pending'
       RETURNING id, company_name, person_name`,
      [id],
    );
    if (!result.rowCount) {
      return res.status(404).json({ success: false, message: "No pending Temp GM found" });
    }
    void notifyFromSql(
      `select created_by_user_id::text as uid, created_by::text as uid2
         from drm.temp_gm_entries where id::text = $1::text`,
      [String(id)],
      {
        actorId: req.user.userId,
        message: `Your Temp GM for '${result.rows[0]?.company_name || "Unknown"}' was approved by HOD.`,
        type: "SUCCESS",
        module: "gm",
        entityType: "temp_gm_entry",
        entityId: String(id),
        targetUrl: "/sales/dashboard",
      },
    );
    return res.json({ success: true, message: "Temp GM approved" });
  } catch (error) {
    console.error("HOD temp GM approve error:", error);
    return res.status(500).json({ success: false, message: "Failed to approve Temp GM" });
  }
});

router.post("/verification/temp-gm/:id/reject", async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ success: false, message: "Not authenticated" });
    const { id } = req.params;
    const reason = String(req.body?.reason || req.body?.rejectReason || "").trim();
    if (!reason) {
      return res.status(400).json({ success: false, message: "Rejection reason is required" });
    }
    const result = await pool.query(
      `UPDATE drm.temp_gm_entries
       SET status = 'rejected', hod_reject_reason = $2, updated_at = NOW()
       WHERE id = $1
         AND COALESCE(is_deleted, false) = false
         AND lower(COALESCE(status, '')) = 'pending'
       RETURNING id, company_name, created_by, created_by_user_id, person_name`,
      [id, reason],
    );
    if (!result.rowCount) {
      return res.status(404).json({ success: false, message: "No pending Temp GM found" });
    }
    const entry = result.rows[0];
    const creatorId = entry.created_by_user_id || entry.created_by;
    if (creatorId) {
      await NotificationService.notify({
        userId: String(creatorId),
        message: `Temp GM for '${entry.company_name}' was rejected by HOD. Reason: ${reason}`,
        type: "ERROR",
        targetUrl: "/account/temp-gm",
      }).catch(() => {});
    }
    return res.json({ success: true, message: "Temp GM rejected" });
  } catch (error) {
    console.error("HOD temp GM reject error:", error);
    return res.status(500).json({ success: false, message: "Failed to reject Temp GM" });
  }
});

router.get("/verification/withdrawals", async (req, res) => {
  try {
    const client = await pool.connect();
    try {
      // Fetch GM entries with pending withdrawal requests
      const result = await client.query(`
        SELECT 
          ge.id,
          ge.entry_type as type,
          ge.company_name as "company",
          ge.drm_id as "drmId",
          ge.member_id as "memberId",
          ge.order_id as "orderId",
          COALESCE(NULLIF(btrim(ge.sales_person_name), ''), sp.name, cu.name) as "salePerson",
          ge.account_manager_status as "accountStatus",
          ge.amount_usd as "amount",
          'USD' as amount_type,
          ge.amount_pkr as pkr,
          ge.withdrawal_reason as reason,
          ge.withdrawal_requested_at as "createdAt",
          ge.status,
          u.username as "requestedByName"
        FROM drm.gm_entries ge
        LEFT JOIN drm.users u ON ge.withdrawal_requested_by = u.id
        LEFT JOIN drm.users sp ON sp.id = ge.sales_person_id
        LEFT JOIN drm.users cu ON cu.id = ge.created_by
        WHERE ge.withdrawal_status = 'pending_hod'
          AND COALESCE(ge.is_deleted, false) = false
        ORDER BY ge.withdrawal_requested_at ASC
      `);

      const response = { success: true, data: result.rows };
      logApi(req, 200, response);
      return res.json(response);
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("HOD withdrawals fetch error:", error);
    const response = { success: false, message: "Failed to load withdrawals" };
    logApi(req, 500, response);
    return res.status(500).json(response);
  }
});

// HOD approves withdrawal request. Treated exactly like a real HOD rejection
// (approval_status = 'rejected_by_hod', not 'pending_hod'): must not reappear
// in HOD's normal pending-approval queue, must show "HOD Rejected" to Sales,
// and Edit already becomes "Resubmit to HOD" for that status with zero extra
// frontend logic. Invoices already generated for this GM are hard-deleted in
// the same transaction so a later resubmit-and-reapprove cycle regenerates a
// clean set instead of duplicating them.
router.post("/verification/withdrawals/:id/approve", async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE drm.gm_entries
       SET withdrawal_status = 'approved',
           -- gm_entry_status has no 'Withdrawn' value (writing it made every approve 500);
           -- withdrawal_status = 'approved' marks the withdrawal. account_manager_status is
           -- kept so the sales person may delete only while the GM account has not approved it.
           status = 'Rejected',
           approval_status = 'rejected_by_hod',
           hod_status = 'Rejected',
           final_status = 'rejected',
           super_hod_status = NULL,
           hod_approved_at = NULL,
           hod_approved_by = NULL,
           account_manager_approved_at = NULL,
           account_manager_approved_by = NULL,
           withdrawal_actioned_by = $2,
           withdrawal_actioned_at = NOW(),
           updated_at = NOW()
       WHERE id = $1 AND withdrawal_status = 'pending_hod'
       RETURNING id`,
      [id, req.user!.userId]
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ success: false, message: "No pending withdrawal request found" });
    }
    const invoicesDeleted = await client.query(
      `DELETE FROM drm.product_posting_invoices WHERE gm_id = $1 RETURNING id`,
      [id]
    );
    await client.query("COMMIT");
    notifyHodGmAction(
      String(id),
      req.user?.userId,
      (co) => `Your withdrawal request for GM '${co}' was approved by HOD. The entry is now withdrawn.`,
      "SUCCESS",
      "withdrawal_requested_by",
    );
    const response = {
      success: true,
      message: "Withdrawal approved. Entry marked as Withdrawn and returned to Sales as HOD Rejected.",
      invoicesDeleted: invoicesDeleted.rowCount,
    };
    logApi(req, 200, response);
    return res.json(response);
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    console.error("HOD withdraw approve error:", error);
    return res.status(500).json({ success: false, message: "Failed to approve withdrawal" });
  } finally {
    client.release();
  }
});

// HOD rejects withdrawal request
router.post("/verification/withdrawals/:id/reject", async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query(
      `UPDATE drm.gm_entries
       SET withdrawal_status = 'rejected',
           withdrawal_actioned_by = $2,
           withdrawal_actioned_at = NOW(),
           updated_at = NOW()
       WHERE id = $1 AND withdrawal_status = 'pending_hod'
       RETURNING id`,
      [id, req.user!.userId]
    );
    if (!result.rowCount) return res.status(404).json({ success: false, message: "No pending withdrawal request found" });
    const wdReason = String(req.body?.reason || req.body?.comment || "").trim();
    notifyHodGmAction(
      String(id),
      req.user?.userId,
      (co) => `Your withdrawal request for GM '${co}' was rejected by HOD.${wdReason ? ` Reason: ${wdReason}` : ""}`,
      "WARNING",
      "withdrawal_requested_by",
    );
    const response = { success: true, message: "Withdrawal request rejected." };
    logApi(req, 200, response);
    return res.json(response);
  } catch (error) {
    console.error("HOD withdraw reject error:", error);
    return res.status(500).json({ success: false, message: "Failed to reject withdrawal" });
  }
});

// ─── SUPER HOD: GM Update Requests ─────────────────────────────────────────

// Fetch all pending update requests for Super HOD (separate from HOD route above)
router.get("/verification/super-hod-update-requests", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        ge.id,
        ge.drm_id as "drmId",
        ge.member_id as "memberId",
        ge.order_id as "orderId",
        ge.company_name as "companyName",
        ge.sales_person_name as "salePerson",
        ge.sales_person_name as "salesPersonName",
        ge.package_type as "package",
        ge.entry_type as "type",
        ge.entry_type as "entryType",
        -- GM copied from the old DRM: amount_usd was often filled with the customer dollar,
        -- so the order amount (and AB discount) come from the old DRM row + overrides.
        COALESCE(lg.price, ge.amount_usd) as "orderDollar",
        ge.customer_dollar as "customerDollar",
        ge.dollar_rate as "dollarRate",
        ge.amount_pkr as "pkr",
        COALESCE(lg.discount, ge.alibaba_discount_usd) as "discount",
        COALESCE(lg.discount, ge.alibaba_discount_usd) as "abDiscount",
        ge.extra_discount_usd as "extraDiscount",
        ge.extra_discount_pkr as "extraPkrDiscount",
        ge.extra_discount_hod as "extraDiscountHod",
        COALESCE(ge.alibaba_discount_usd, 0) + COALESCE(ge.extra_discount_usd, 0) as "totalDiscount",
        ge.payment_status as "status",
        ge.payment_status as "paymentStatus",
        ge.accountant_status as "accountantStatus",
        ge.status as "gmStatus",
        ge.notes as "notes",
        ge.installments as "installments",
        -- Partial GM: the received installments (Partial Receipts) so the Super HOD can
        -- correct them together with the GM in the same update request.
        (SELECT coalesce(json_agg(json_build_object(
                  'id', r.id, 'amountUsd', r.amount_usd, 'amountPkr', r.amount_pkr,
                  'dollarRate', r.dollar_rate, 'receiptDate', to_char(r.receipt_date, 'YYYY-MM-DD'),
                  'method', r.method, 'reference', r.reference
                ) ORDER BY r.receipt_date, r.created_at), '[]'::json)
           FROM drm.gm_partial_receipts r WHERE r.gm_id = ge.id::text) as "partialReceipts",
        ge.update_request_status as "updateRequestStatus",
        ge.update_request_note as "updateRequestNote",
        ge.update_requested_at as "createdAt",
        ge.created_at as "gmCreatedAt",
        ge.package_price_usd as "packagePrice",
        ge.final_order_usd as "finalOrderUsd",
        COALESCE(ge.canonical_gm_type,
          CASE WHEN coalesce(ge.is_loan, 0) <> 0 THEN 'LOAN' WHEN coalesce(ge.is_partial_payment, 0) <> 0 THEN 'PARTIAL' ELSE 'FULL' END) as "gmPaymentType",
        ge.approval_status as "approvalStatus",
        ge.hod_status as "hodStatus",
        ge.account_manager_status as "accountManagerStatus",
        ge.dropout as "dropout",
        ge.extension as "extension",
        COALESCE(u.full_name, u.username, u.email) as "requestedBy"
      FROM drm.gm_entries ge
      LEFT JOIN drm.users u ON ge.update_requested_by = u.id
      LEFT JOIN LATERAL (
        SELECT CASE WHEN w.price ~ '^[0-9]+(\\.[0-9]+)?$' THEN w.price::numeric END AS price,
               CASE WHEN w.discount ~ '^[0-9]+(\\.[0-9]+)?$' THEN w.discount::numeric END AS discount
          FROM migration_meta.migration_legacy_ids l
          JOIN drm.webxl_verify_gm_effective w ON w.id = l.legacy_id
         WHERE l.modern_table = 'gm_entries' AND l.legacy_table = 'webxl_verify_gm'
           AND l.modern_id = ge.id::text
         LIMIT 1
      ) lg ON true
      WHERE ge.update_request_status = 'pending_super_hod'
        AND COALESCE(ge.is_deleted, false) = false
      ORDER BY ge.update_requested_at ASC
    `);
    return res.json({ success: true, data: result.rows });
  } catch (error) {
    console.error("Super HOD update-requests fetch error:", error);
    return res.status(500).json({ success: false, message: "Failed to load update requests" });
  }
});

// Super HOD approves update request → Delete becomes visible for Sales Executive
router.post("/verification/update-requests/:id/approve", async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    const { id } = req.params;
    const result = await pool.query(
      `UPDATE drm.gm_entries
       SET update_request_status = 'super_hod_approved',
           super_hod_status = 'approved',
           super_hod_actioned_by = $2,
           super_hod_actioned_at = NOW(),
           updated_at = NOW()
       WHERE id = $1 AND update_request_status = 'pending_super_hod'
       RETURNING id`,
      [id, req.user.userId]
    );
    if (!result.rowCount) return res.status(404).json({ success: false, message: "No pending update request found" });
    // If Accounts had rejected this GM, the approved edit sends it back to the
    // Account Manager's approval queue (out of Account Rejected).
    const reopened = await reopenAccountRejectedGm({
      id: String(id),
      actorUserId: req.user.userId,
      note: "Re-opened for Account approval after Super HOD approved the update request",
    }).catch((e) => { console.error("Reopen after update approval failed:", e); return null; });
    notifyHodGmAction(
      String(id),
      req.user.userId,
      (co) => `Your update request for GM '${co}' was approved by the Super HOD.${reopened ? " It is back with Accounts for approval." : ""}`,
      "SUCCESS",
      "update_requested_by",
    );
    return res.json({ success: true, message: "Update request marked done." });
  } catch (error) {
    console.error("Super HOD update-request approve error:", error);
    return res.status(500).json({ success: false, message: "Failed to approve update request" });
  }
});

// Super HOD rejects update request → Both delete and update options hidden
router.post("/verification/update-requests/:id/reject", async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    const { id } = req.params;
    const result = await pool.query(
      `UPDATE drm.gm_entries
       SET update_request_status = 'super_hod_rejected',
           super_hod_status = 'rejected',
           super_hod_actioned_by = $2,
           super_hod_actioned_at = NOW(),
           updated_at = NOW()
       WHERE id = $1 AND update_request_status = 'pending_super_hod'
       RETURNING id`,
      [id, req.user.userId]
    );
    if (!result.rowCount) return res.status(404).json({ success: false, message: "No pending update request found" });
    const urReason = String(req.body?.reason || req.body?.comment || "").trim();
    notifyHodGmAction(
      String(id),
      req.user.userId,
      (co) => `Your update request for GM '${co}' was rejected by the Super HOD.${urReason ? ` Reason: ${urReason}` : ""}`,
      "WARNING",
      "update_requested_by",
    );
    return res.json({ success: true, message: "Update request rejected." });
  } catch (error) {
    console.error("Super HOD update-request reject error:", error);
    return res.status(500).json({ success: false, message: "Failed to reject update request" });
  }
});

router.post("/verification/update-requests/:id/action", async (req, res) => {
  try {
    const { id } = req.params;
    // status: Approved/Rejected
    // type: 'Temp GM' | 'Refund GM'
    // data: { ...fields } (updated values from form)
    const { status, type, data } = req.body;

    if (!status || !["Approved", "Rejected"].includes(status)) {
      return res.status(400).json({ success: false, message: "Invalid status. Must be 'Approved' or 'Rejected'" });
    }

    const client = await pool.connect();
    try {
      if (type === 'Temp GM') {
        if (status === 'Approved') {
          const canonicalDrmId = data.drmId || await resolveOrCreateCanonicalDrmId(client, {
            companyName: data.company,
            email: data.email,
            phone: data.phone,
          });

          // Create real GM entry
          await client.query(`
                INSERT INTO drm.gm_entries (
                  drm_id, member_id, order_id, company_name, sales_person_name, package_type,
                  amount_usd, customer_dollar, dollar_rate, amount_pkr,
                  alibaba_discount_usd, extra_discount_usd, extra_discount_pkr, extra_discount_hod,
                  installments, status, hod_status, notes, created_by_user_id, entry_type
                ) VALUES (
                   $1, $2, $3, $4, $5, $6, 
                   $7, $8, $9, $10,
                   $11, $12, $13, $14,
                   $15, 'Pending', 'Approved', $16, $17, 'GM'
                )
             `, [
            canonicalDrmId,
            data.memberId,
            data.orderId,
            data.company,
            data.salePerson,
            data.package || 'Standard',
            data.orderDollar || 0,
            data.customerDollar || 0,
            data.dollarRate || 0,
            data.pkr || 0,
            data.alibabaDiscount || 0,
            data.extraDiscount || 0,
            data.extraDiscountPkr || 0,
            data.extraDiscountHod || 0,
            JSON.stringify(data.installments || []),
            data.reason,
          ]);
          
          // Automatically create the default product-posting invoices (Patch 5
          // Stage 4 / P6). Delegated to the generation service: idempotent,
          // canonical types, gated by configured timing (default ON_GM_CREATION
          // preserves prior behavior). Best-effort: never throws.
          const creatorRes = await client.query('SELECT created_by_user_id FROM drm.temp_gm_entries WHERE id = $1', [id]);
          const creatorId = creatorRes.rows[0]?.created_by_user_id;
          await generateInvoicesAfterFinalGmApproval(String(id), creatorId || (req.user as any)?.userId, req);

          // Update temp entry to Approved
          await client.query('UPDATE drm.temp_gm_entries SET status = $1, hod_approved_at = NOW(), updated_at = NOW() WHERE id = $2', ['Approved', id]);
          void notifyFromSql(
            `select created_by_user_id::text as uid, created_by::text as uid2
               from drm.temp_gm_entries where id::text = $1::text`,
            [String(id)],
            {
              actorId: (req.user as any)?.userId,
              message: `Your Temp GM entry for '${data?.company || "Company"}' was approved by HOD.`,
              type: "SUCCESS",
              module: "gm",
              entityType: "temp_gm_entry",
              entityId: String(id),
              targetUrl: "/sales/dashboard",
            },
          );

        } else {
          // Just update status to Rejected
          const rowRes = await client.query('UPDATE drm.temp_gm_entries SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *', ['Rejected', id]);
          const entry = rowRes.rows[0];
          if (entry) {
            const creatorId = entry.created_by_user_id || entry.sales_person_id;
            const companyName = entry.company_name || data?.company || "Company";
            const reason = data?.reason || data?.comment || "No reason provided";

            if (creatorId) {
              await NotificationService.notify({
                userId: String(creatorId),
                message: `Your Temp GM entry for '${companyName}' was rejected by HOD. Reason: ${reason}`,
                type: "ERROR",
                targetUrl: "/sales/gm-pool",
              }).catch(() => {});
            }

            await NotificationService.notifyRole(
              "admin",
              `Temp GM entry for '${companyName}' was rejected by HOD. Reason: ${reason}`,
              "ERROR",
              { targetUrl: "/hod/verification" }
            ).catch(() => {});
          }
        }
      } else if (type === 'Refund GM') {
        // For Refund GM, update status and notify
        const rRes = await client.query('UPDATE drm.refund_gm_entries SET status = $1, comment = $2 WHERE id = $3 RETURNING *',
          [status, data.reason || '', id]);
        const entry = rRes.rows[0];
        if (status === 'Approved' && entry?.created_by_user_id) {
          void notifyUserIds([String(entry.created_by_user_id)], {
            actorId: (req.user as any)?.userId,
            message: `Your Refund GM entry for '${entry.company_name || data?.company || "Company"}' was approved by HOD.`,
            type: "SUCCESS",
            module: "gm",
            entityType: "refund_gm_entry",
            entityId: String(id),
            targetUrl: "/sales/dashboard",
          });
        }
        if (status === 'Rejected' && entry) {
          const creatorId = entry.created_by_user_id || entry.sales_person_id;
          const companyName = entry.company_name || data?.company || "Company";
          const reason = data?.reason || data?.comment || "No reason provided";
          if (creatorId) {
            await NotificationService.notify({
              userId: String(creatorId),
              message: `Your Refund GM entry for '${companyName}' was rejected by HOD. Reason: ${reason}`,
              type: "ERROR",
              targetUrl: "/sales/gm-pool",
            }).catch(() => {});
          }
          await NotificationService.notifyRole(
            "admin",
            `Refund GM entry for '${companyName}' was rejected by HOD. Reason: ${reason}`,
            "ERROR",
            { targetUrl: "/hod/verification" }
          ).catch(() => {});
        }
      } else {
        return res.status(400).json({ success: false, message: "Invalid request type" });
      }

      const response = { success: true, message: `Request ${status} successfully` };
      logApi(req, 200, response);
      return res.json(response);
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("HOD update request action error:", error);
    const response = { success: false, message: "Failed to process request" };
    logApi(req, 500, response);
    return res.status(500).json(response);
  }
});


// Get project deadlines
router.get("/dashboard/project-deadlines", async (req, res) => {
  try {
    const filter = (req.query.filter as string) || "WK";
    const role = req.user!.roleId;
    const orgWide = isManagerialRole(role) || isHodAllowed(role);
    const data = await hodRepository.getProjectDeadlines(
      filter,
      orgWide ? undefined : req.user!.userId,
    );
    const response = { success: true, data };
    logApi(req, 200, response);
    return res.json(response);
  } catch (error) {
    console.error("[HOD] getProjectDeadlines failed", { error });
    const response = { success: false, message: "Failed to load project deadlines" };
    logApi(req, 500, response);
    return res.status(500).json(response);
  }
});

// Super HOD Dashboard Statistics
router.get("/super-stats", async (req, res) => {
  try {
    // Get all GM entries statistics
    const gmStatsQuery = await pool.query(`
      SELECT 
        COUNT(*) as total_entries,
        COUNT(CASE WHEN approval_status = 'approved' OR final_status = 'approved' OR approval_status = 'approved_by_account' THEN 1 END) as approved_count,
        COUNT(CASE WHEN approval_status LIKE 'rejected%' OR final_status = 'rejected' OR status = 'Rejected' THEN 1 END) as rejected_count,
        COUNT(CASE WHEN (approval_status IS NULL OR approval_status = 'pending_hod') AND status = 'Pending' THEN 1 END) as pending_hod,
        COUNT(CASE WHEN approval_status = 'pending_managers' THEN 1 END) as pending_managers,
        COUNT(CASE WHEN approval_status = 'pending_super_hod' THEN 1 END) as pending_super_hod,
        SUM(CASE WHEN approval_status = 'approved' OR final_status = 'approved' OR approval_status = 'approved_by_account' THEN COALESCE(amount_usd, 0) ELSE 0 END) as total_revenue
      FROM drm.gm_entries
    `);

    // Get pending at each stage
    const pendingAccountManagerQuery = await pool.query(`
      SELECT COUNT(*) as count
      FROM drm.gm_entries
      WHERE approval_status = 'pending_managers'
      AND hod_approved_at IS NOT NULL
      AND account_manager_approved_at IS NULL
    `);

    const pendingSalesManagerQuery = await pool.query(`
      SELECT COUNT(*) as count
      FROM drm.gm_entries
      WHERE approval_status = 'pending_managers'
      AND account_manager_approved_at IS NOT NULL
      AND sales_manager_approved_at IS NULL
    `);

    // Get team member counts by role
    const teamStatsQuery = await pool.query(`
      SELECT 
        role_id,
        COUNT(*) as count
      FROM drm.users
      WHERE role_id IN ('sales_executive', 'account_manager', 'sales_manager', 'Sales Executive', 'Account Manager', 'Sales Manager')
      GROUP BY role_id
    `);

    // Calculate average processing time (approved entries only)
    const avgProcessingQuery = await pool.query(`
      SELECT 
        AVG(EXTRACT(EPOCH FROM (COALESCE(super_hod_approved_at, sales_manager_approved_at, updated_at) - created_at)) / 86400) as avg_days
      FROM drm.gm_entries
      WHERE (approval_status = 'approved' OR final_status = 'approved' OR approval_status = 'approved_by_account')
      AND created_at IS NOT NULL
    `);

    const gmStats = gmStatsQuery.rows[0];
    const totalEntries = parseInt(gmStats.total_entries) || 0;
    const approvedCount = parseInt(gmStats.approved_count) || 0;
    const rejectedCount = parseInt(gmStats.rejected_count) || 0;
    const pendingHOD = parseInt(gmStats.pending_hod) || 0;
    const pendingAccountManager = parseInt(pendingAccountManagerQuery.rows[0]?.count) || 0;
    const pendingSalesManager = parseInt(pendingSalesManagerQuery.rows[0]?.count) || 0;
    const pendingSuperHOD = parseInt(gmStats.pending_super_hod) || 0;
    const totalRevenue = parseFloat(gmStats.total_revenue) || 0;

    // Calculate approval rate
    const approvalRate = totalEntries > 0
      ? ((approvedCount / totalEntries) * 100).toFixed(1)
      : "0.0";

    // Calculate average processing time
    const avgDays = parseFloat(avgProcessingQuery.rows[0]?.avg_days) || 0;
    const avgProcessingTime = avgDays > 0
      ? `${avgDays.toFixed(1)} days`
      : "N/A";

    // Process team stats
    const teamStats = teamStatsQuery.rows.reduce((acc: any, row: any) => {
      const role = row.role_id.toLowerCase().replace(/\s+/g, '_');
      acc[role] = parseInt(row.count) || 0;
      return acc;
    }, {});

    const response = {
      success: true,
      data: {
        totalGMEntries: totalEntries,
        pendingHOD: pendingHOD,
        pendingAccountManager: pendingAccountManager,
        pendingSalesManager: pendingSalesManager,
        pendingSuperHOD: pendingSuperHOD,
        approved: approvedCount,
        rejected: rejectedCount,
        approvalRate: parseFloat(approvalRate),
        avgProcessingTime: avgProcessingTime,
        totalRevenue: totalRevenue,
        teamPerformance: {
          salesExecutives: teamStats.sales_executive || 0,
          accountManagers: teamStats.account_manager || 0,
          salesManagers: teamStats.sales_manager || 0,
        },
      },
    };

    logApi(req, 200, response);
    return res.json(response);
  } catch (error) {
    console.error("[HOD] super-stats failed", { error });
    const response = { success: false, message: "Failed to load super stats" };
    logApi(req, 500, response);
    return res.status(500).json(response);
  }
});


export function registerHodRoutes(app: Express) {
  console.log("[startup] HOD routes mounted at /api/hod");
  registerHodQuickActionRoutes(router);
  app.use("/api/hod", router);
}
