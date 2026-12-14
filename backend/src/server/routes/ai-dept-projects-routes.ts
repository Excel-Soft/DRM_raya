// AI Department project routes — adapted from seo-smm-projects-routes.ts (same
// endpoint shapes, mounted at /api/ai-dept). Managers: ai_manager + ai_assistant_manager;
// executives: ai_executive.
import { Router, type Request, type Response } from "express";
import { pool } from "../db";
import { notifyUserIds } from "../utils/action-notify";
import { requireRole } from "../middleware/auth.middleware";
import { AuditLogService } from "./services/audit-log.service";
import { changeTaskStatus } from "./services/pms-transition.service";
import { sqlDepartmentFamilyIn } from "@shared/project-department-variants";
import { DEFAULT_TTL_MS, withPpLegacyCache } from "./services/pp-legacy-cache";

const AI_DEPT_SQL = sqlDepartmentFamilyIn("p.department_type", "ai" as any);

// AI manager's "Department Status Tracker" Pending/Approved tabs —
// sales-uploaded project documents routed to the AI department.
// department_type spellings for the AI family ('AI', 'AI_DEPARTMENT', 'AI Department')
// all come from shared/project-department-variants.ts.
// Mirrors it-assets-routes.ts's /api/it/projects + /api/it/documents/:id/verify
// (same underlying tables, same reject -> rework-history -> sales-exec-reupload
// loop), scoped to this department's own roles instead of IT's.
const router = Router();

const AI_ROLES = ["admin", "super_hod", "ai_manager", "ai_assistant_manager"];

function actorId(req: Request): string | null {
  return (req as any).user?.userId ?? null;
}

// GET /api/ai-dept/projects?status=pending|approved|in-progress
// "approved" = document approved and no task started yet (ToDo or unassigned).
// "in-progress" = document approved and the most recently assigned task has
// been started (InProgress) or finished (Completed) — this is what makes a
// project visually move from the Approved tab to the In Progress tab once
// the executive clicks "Start Working".
router.get("/projects", requireRole(...AI_ROLES), async (req: Request, res: Response) => {
  try {
    const statusParam = req.query.status === "approved" ? "APPROVED" : req.query.status === "in-progress" ? "IN_PROGRESS" : "PENDING";
    // "in-progress" is a task-status filter layered on top of an APPROVED
    // document, not a real drm.project_documents.status value.
    const docStatus = statusParam === "IN_PROGRESS" ? "APPROVED" : statusParam;
    const taskFilter = statusParam === "APPROVED"
      ? `and (lt.status is null or lt.status = 'ToDo')`
      : statusParam === "IN_PROGRESS"
      ? `and lt.status in ('InProgress', 'Completed')`
      : "";
    const { rows } = await pool.query(
      `select
         p.id as "projectId",
         p.name as project,
         coalesce(c.company_name, 'Unknown') as company,
         pd.id as "documentId",
         pd.document_url as "documentUrl",
         pd.status as "documentStatus",
         pd.created_at as "uploadedAt",
         pdet.package_name as "packageName",
         pdet.minisite_url as "minisiteUrl",
         pdet.phone as "phone",
         pdet.mobile as "mobile",
         pdet.address as "address",
         pdet.reference as "reference",
         pdet.categories as "categories",
         pdet.detail_notes as "detailNotes",
         lt.id as "taskId",
         lt.title as "taskTitle",
         lt.status as "taskStatus",
         lt.due_date as "taskDueDate",
         lt.timer_started_at as "taskTimerStartedAt"
       from drm.projects p
       join lateral (
         select * from drm.project_documents pd2
         where pd2.project_id = p.id
         order by pd2.created_at desc
         limit 1
       ) pd on true
       left join drm.customers c on c.id = p.customer_id
       left join drm.project_details pdet on pdet.project_id = p.id
       left join lateral (
         -- Only a task created for THIS approval cycle counts -- a project
         -- can be rejected and re-uploaded/re-approved multiple times, and
         -- tasks aren't tied to a specific document, so without this cutoff
         -- a leftover task from a PRIOR cycle (e.g. already InProgress or
         -- Completed) would wrongly make a freshly-approved document look
         -- like it had already been started.
         select * from drm.tasks t2
         where t2.project_id = p.id and coalesce(t2.is_deleted, false) = false
           and t2.created_at >= pd.updated_at
         order by t2.created_at desc
         limit 1
       ) lt on true
       where ${AI_DEPT_SQL}
         and pd.status = $1
         ${taskFilter}
       order by pd.created_at desc`,
      [docStatus],
    );
    res.json(rows);
  } catch (error) {
    console.error("Error fetching AI projects:", error);
    res.status(500).json({ error: "Failed to fetch projects" });
  }
});

/** Parse legacy MySQL datetime text (rejects 0000-00-00). */
const LEGACY_TS = (col: string) =>
  `case when btrim(${col}) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' and btrim(${col}) not like '0000-%' then btrim(${col})::timestamptz end`;

type AiLegacyState = {
  proId: string;
  status: string | null;
  magVerify: string | null;
  verifiedAt: string | null;
  proUpdate: string | null;
  openAssignees: string | null;
  openDueAt: string | null;
  openActivityAt: string | null;
  openCount: number;
};

// Old-DRM state for AI projects imported from legacy_archive (read-only):
// latest webxl_project_status row (status / mag_verify) and the open
// webxl_task_assign rows (latest per project x user, active in the last 90
// days — same "open" rule as pp-manager-legacy-queue.service.ts). Only ~40
// projects, cached for DEFAULT_TTL_MS.
async function fetchAiDeptLegacyState(): Promise<Map<string, AiLegacyState>> {
  const rows = await withPpLegacyCache("ai-dept-legacy-state", DEFAULT_TTL_MS, async () => {
    const r = await pool.query(`
      with sp as materialized (
        select p.id::text as project_id, btrim(m.legacy_id) as pro_id
          from drm.projects p
          join migration_meta.migration_legacy_ids m
            on m.modern_table = 'projects' and m.modern_id = p.id::text
         where coalesce(p.is_deleted, false) = false
           and ${AI_DEPT_SQL}
      ),
      lp as materialized (
        select distinct on (btrim(ps.pro_id))
               btrim(ps.pro_id) as pro_id,
               btrim(ps.status) as status,
               btrim(coalesce(ps.mag_verify, '')) as mv,
               ${LEGACY_TS("ps.vfy_date")} as vfy_at,
               ${LEGACY_TS("ps.pro_update")} as pro_update
          from legacy_archive.webxl_project_status ps
         where ps._source_table = 'webxl_project_status'
           and btrim(ps.pro_id) = any(array(select pro_id from sp))
         order by btrim(ps.pro_id), ps._legacy_pk::bigint desc nulls last
      ),
      la as materialized (
        select distinct on (btrim(ta.pro_id), btrim(ta.user_id))
               btrim(ta.pro_id) as pro_id,
               btrim(ta.user_id) as user_id,
               lower(btrim(coalesce(ta.stauts, ''))) as status,
               btrim(coalesce(ta.fy_status, '')) as fy,
               btrim(coalesce(ta.qa_status, '')) as qa,
               ${LEGACY_TS("ta.soft_task_due_date")} as due_at,
               coalesce(${LEGACY_TS("ta.last_update")}, ${LEGACY_TS("ta.assign_date")}) as activity_at
          from legacy_archive.webxl_task_assign ta
         where btrim(ta.pro_id) = any(array(select pro_id from sp))
         order by btrim(ta.pro_id), btrim(ta.user_id), ta._legacy_pk::bigint desc nulls last
      ),
      oa as (
        select la.pro_id,
               string_agg(distinct coalesce(nullif(btrim(u.full_name), ''), u.name, u.username, wu.name, 'Unknown'), ', ') as names,
               min(la.due_at) as due_at,
               max(la.activity_at) as activity_at,
               count(*)::int as n
          from la
          left join migration_meta.migration_legacy_ids um
            on um.legacy_table = 'webxl_user' and um.legacy_id = la.user_id
          left join drm.users u on u.id = um.modern_id::uuid
          left join legacy_archive.webxl_user wu on wu.user_id = la.user_id
         where la.fy <> '1'
           and la.status not in ('end', 'completed', 'done', 'finish', 'finished', 'closed')
           and not (la.status in ('stop', 'panding', 'pending') and la.qa = '1')
           and coalesce(la.activity_at, la.due_at) >= now() - interval '90 days'
         group by la.pro_id
      )
      select sp.project_id, sp.pro_id, lp.status, lp.mv, lp.vfy_at, lp.pro_update,
             oa.names, oa.due_at, oa.activity_at, coalesce(oa.n, 0)::int as open_n
        from sp
        left join lp on lp.pro_id = sp.pro_id
        left join oa on oa.pro_id = sp.pro_id
    `);
    return r.rows;
  });
  const map = new Map<string, AiLegacyState>();
  for (const row of rows as any[]) {
    map.set(String(row.project_id), {
      proId: row.pro_id,
      status: row.status ?? null,
      magVerify: row.mv ?? null,
      verifiedAt: row.vfy_at ? new Date(row.vfy_at).toISOString() : null,
      proUpdate: row.pro_update ? new Date(row.pro_update).toISOString() : null,
      openAssignees: row.names ?? null,
      openDueAt: row.due_at ? new Date(row.due_at).toISOString() : null,
      openActivityAt: row.activity_at ? new Date(row.activity_at).toISOString() : null,
      openCount: Number(row.open_n || 0),
    });
  }
  return map;
}

const LEGACY_VERIFIED = new Set(["1", "yes"]);
const LEGACY_APPROVED_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

// GET /api/ai-dept/projects/queue — the manager dashboard's 4-tab project
// section (Pending Approvals / Delay / Approved / Assigned), same shape as
// /api/product-posting/manager/queue: one row per AI project with
// `bucket` ("pending" | "approved" | "assigned") and `isDelay`.
//   pending  = latest sales-uploaded document status PENDING (old DRM: latest
//              project status 'verify Data' and mag_verify <> 1)
//   assigned = at least one open (non-Completed) task (old DRM: open
//              webxl_task_assign rows on a manager-verified project)
//   approved = latest document APPROVED and no task created since approval
//              (old DRM: mag_verify = 1, verified in the last 90 days, no work)
//   delay    = assigned and earliest open due date <= now + 3 days
// Rows keep the field names of GET /projects so the existing verify/assign
// modal works unchanged. Sorted newest project first.
router.get("/projects/queue", requireRole(...AI_ROLES), async (_req: Request, res: Response) => {
  try {
    const { rows } = await pool.query(`
      select
        p.id as "projectId",
        p.name as project,
        coalesce(c.company_name, 'Unknown') as company,
        p.created_at as "projectCreatedAt",
        p.updated_at as "updatedAt",
        coalesce(nullif(btrim(su.full_name), ''), su.name, su.username) as "salesPerson",
        pd.id as "documentId",
        pd.document_url as "documentUrl",
        pd.status as "documentStatus",
        pd.created_at as "uploadedAt",
        pdet.package_name as "packageName",
        pdet.minisite_url as "minisiteUrl",
        pdet.phone as "phone",
        pdet.mobile as "mobile",
        pdet.address as "address",
        pdet.reference as "reference",
        pdet.categories as "categories",
        pdet.detail_notes as "detailNotes",
        lt.id as "taskId",
        lt.title as "taskTitle",
        lt.status as "taskStatus",
        lt.due_date as "taskDueDate",
        lt.timer_started_at as "taskTimerStartedAt",
        coalesce(ot.open_tasks, 0)::int as "openTasks",
        coalesce(ot.total_tasks, 0)::int as "totalTasks",
        ot.due_at as "dueAt",
        ot.assignee_names as "assigneeName"
      from drm.projects p
      left join drm.customers c on c.id = p.customer_id
      left join drm.users su on su.id = p.created_by
      left join lateral (
        select * from drm.project_documents pd2
         where pd2.project_id = p.id
         order by pd2.created_at desc
         limit 1
      ) pd on true
      left join lateral (
        select * from drm.project_details pdet2
         where pdet2.project_id = p.id
         order by pdet2.updated_at desc nulls last
         limit 1
      ) pdet on true
      left join lateral (
        -- Latest task of the current approval cycle (see GET /projects).
        select * from drm.tasks t2
         where t2.project_id = p.id and coalesce(t2.is_deleted, false) = false
           and pd.id is not null and t2.created_at >= pd.updated_at
         order by t2.created_at desc
         limit 1
      ) lt on true
      left join lateral (
        select count(*) filter (where t.status::text not in ('Completed', 'Cancelled'))::int as open_tasks,
               count(*)::int as total_tasks,
               min(t.due_date) filter (where t.status::text not in ('Completed', 'Cancelled')) as due_at,
               string_agg(distinct coalesce(nullif(btrim(u.full_name), ''), u.name, u.username), ', ')
                 filter (where t.status::text not in ('Completed', 'Cancelled')) as assignee_names
          from drm.tasks t
          left join drm.users u on u.id = t.assigned_to_user_id
         where t.project_id = p.id and coalesce(t.is_deleted, false) = false
      ) ot on true
      where coalesce(p.is_deleted, false) = false
        and ${AI_DEPT_SQL}
    `);

    let legacy = new Map<string, AiLegacyState>();
    try {
      legacy = await fetchAiDeptLegacyState();
    } catch (legacyErr) {
      console.error("AI legacy queue state failed (non-fatal):", legacyErr);
    }

    const now = Date.now();
    const delayCutoff = now + 3 * 24 * 60 * 60 * 1000;
    const out: any[] = [];
    for (const r of rows as any[]) {
      const lg = legacy.get(String(r.projectId));
      let bucket: "pending" | "approved" | "assigned" | null = null;
      let legacyReadOnly = false;
      let dueAt: string | null = r.dueAt ? new Date(r.dueAt).toISOString() : null;
      let assigneeName: string | null = r.assigneeName || null;
      let activityAt: string | null = null;

      if (Number(r.openTasks) > 0) {
        bucket = "assigned";
      } else if (r.documentId) {
        if (r.documentStatus === "PENDING") bucket = "pending";
        else if (r.documentStatus === "APPROVED" && !r.taskId) bucket = "approved";
      } else if (lg) {
        const verified = LEGACY_VERIFIED.has(String(lg.magVerify || "").toLowerCase());
        legacyReadOnly = true;
        if (verified && lg.openCount > 0) {
          bucket = "assigned";
          dueAt = lg.openDueAt;
          assigneeName = lg.openAssignees;
          activityAt = lg.openActivityAt;
        } else if (lg.status === "verify Data" && !verified) {
          bucket = "pending";
          activityAt = lg.proUpdate;
        } else if (verified && Number(r.totalTasks) === 0) {
          const vAt = lg.verifiedAt || lg.proUpdate;
          if (vAt && now - new Date(vAt).getTime() <= LEGACY_APPROVED_WINDOW_MS) {
            bucket = "approved";
            activityAt = vAt;
          }
        }
      }
      if (!bucket) continue;

      const due = dueAt ? new Date(dueAt).getTime() : NaN;
      const sortSrc = r.projectCreatedAt || activityAt || r.updatedAt;
      out.push({
        ...r,
        dueAt,
        assigneeName,
        bucket,
        isDelay: bucket === "assigned" && Number.isFinite(due) && due <= delayCutoff,
        legacyReadOnly,
        legacyProjectNumber: lg?.proId ?? null,
        legacyStatus: lg?.status ?? null,
        lastActivityAt: activityAt || r.uploadedAt || r.updatedAt || null,
        sortAt: sortSrc ? new Date(sortSrc).toISOString() : null,
      });
    }
    out.sort((a, b) => String(b.sortAt || "").localeCompare(String(a.sortAt || "")));
    res.json({ success: true, data: out });
  } catch (error) {
    console.error("Error fetching AI project queue:", error);
    res.status(500).json({ error: "Failed to fetch project queue" });
  }
});

// PATCH /api/ai-dept/documents/:id/verify — { status: "APPROVED" | "REJECTED", reason?: string }
router.patch("/documents/:id/verify", requireRole(...AI_ROLES), async (req: Request, res: Response) => {
  try {
    const status = req.body?.status;
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    if (!["APPROVED", "REJECTED"].includes(status)) {
      return res.status(400).json({ error: "status must be APPROVED or REJECTED" });
    }
    if (status === "REJECTED" && !reason) {
      return res.status(400).json({ error: "A rejection reason is required." });
    }

    const docRes = await pool.query(
      `update drm.project_documents set status = $1, updated_at = now() where id = $2 returning id, project_id, uploaded_by_user_id`,
      [status, req.params.id],
    );
    if (docRes.rowCount === 0) return res.status(404).json({ error: "Document not found" });

    if (status === "REJECTED") {
      const wfRes = await pool.query(
        `select id, current_phase from drm.product_posting_workflows where project_id = $1`,
        [docRes.rows[0].project_id],
      );
      if (wfRes.rows[0]) {
        await pool.query(
          `insert into drm.product_posting_rework_history (workflow_id, from_phase, to_phase, action, remarks, actor_user_id)
           values ($1, $2, 'PENDING_PROJECT', 'DOCUMENT_REJECTED', $3, $4)`,
          [wfRes.rows[0].id, wfRes.rows[0].current_phase, reason, actorId(req)],
        );
      }
    }

    await AuditLogService.record({
      actorUserId: actorId(req) ?? undefined,
      action: "ai_document.verify",
      module: "ai_department",
      entityType: "project_document",
      entityId: req.params.id,
      after: { status, reason: reason || undefined },
      req,
    });
    void (async () => {
      const pr = await pool.query(`select name, owner_user_id from drm.projects where id = $1`, [docRes.rows[0].project_id]);
      const name = pr.rows[0]?.name || "project";
      await notifyUserIds([docRes.rows[0].uploaded_by_user_id, pr.rows[0]?.owner_user_id], {
        actorId: actorId(req),
        type: status === "APPROVED" ? "SUCCESS" : "WARNING",
        message: status === "APPROVED"
          ? `The document for project '${name}' was approved by the AI department.`
          : `The document for project '${name}' was rejected by the AI department. Please upload it again. Reason: ${reason}`,
        module: "pms", entityType: "project", entityId: String(docRes.rows[0].project_id), targetUrl: "/pms",
      });
    })().catch((e) => console.error("[AI Dept] document verify notify failed", e));
    res.json({ success: true });
  } catch (error) {
    console.error("Error verifying AI document:", error);
    res.status(500).json({ error: "Failed to verify document" });
  }
});

// GET /api/ai-dept/dashboard/summary — KPI cards scoped to AI projects only
// (not company-wide /api/hod/dashboard/important-stats or /api/pms/projects).
router.get("/dashboard/summary", requireRole(...AI_ROLES), async (_req: Request, res: Response) => {
  try {
    const taskRes = await pool.query(`
      SELECT
        COUNT(*) FILTER (WHERE t.status = 'InProgress' AND COALESCE(t.is_deleted, false) = false)::int AS "ongoingTasks",
        COUNT(*) FILTER (WHERE t.status = 'Completed' AND COALESCE(t.is_deleted, false) = false)::int AS "completedTasks",
        COUNT(*) FILTER (
          WHERE COALESCE(t.is_deleted, false) = false
            AND t.due_date IS NOT NULL
            AND t.due_date < NOW()
            AND t.status NOT IN ('Completed', 'Cancelled')
        )::int AS "criticalDelays"
      FROM drm.tasks t
      INNER JOIN drm.projects p ON p.id = t.project_id
      WHERE COALESCE(p.is_deleted, false) = false
        AND ${AI_DEPT_SQL}
    `);
    const projectRes = await pool.query(`
      SELECT
        COUNT(*)::int AS "totalManaged",
        COUNT(*) FILTER (WHERE LOWER(COALESCE(p.status, '')) = 'onhold')::int AS "onHoldProjects"
      FROM drm.projects p
      WHERE COALESCE(p.is_deleted, false) = false
        AND ${AI_DEPT_SQL}
    `);
    const t = taskRes.rows[0] || {};
    const p = projectRes.rows[0] || {};
    res.json({
      success: true,
      data: {
        ongoingTasks: Number(t.ongoingTasks || 0),
        totalManaged: Number(p.totalManaged || 0),
        completedTasks: Number(t.completedTasks || 0),
        criticalDelays: Number(t.criticalDelays || 0),
        onHoldProjects: Number(p.onHoldProjects || 0),
      },
    });
  } catch (error) {
    console.error("Error fetching AI dashboard summary:", error);
    res.status(500).json({ error: "Failed to fetch dashboard summary" });
  }
});

// GET /api/ai-dept/projects/overview — projects in AI dept with taskStats
router.get("/projects/overview", requireRole(...AI_ROLES), async (_req: Request, res: Response) => {
  try {
    const { rows } = await pool.query(`
      SELECT
        p.id,
        p.name,
        p.description,
        p.status,
        p.work_space AS "workSpace",
        p.start_date AS "startDate",
        p.end_date AS "endDate",
        COALESCE(c.company_name, 'Unknown') AS "companyName",
        COALESCE(stats.total, 0)::int AS "taskTotal",
        COALESCE(stats.to_do, 0)::int AS "taskToDo",
        COALESCE(stats.in_progress, 0)::int AS "taskInProgress",
        COALESCE(stats.blocked, 0)::int AS "taskBlocked",
        COALESCE(stats.completed, 0)::int AS "taskCompleted"
      FROM drm.projects p
      LEFT JOIN drm.customers c ON c.id = p.customer_id
      LEFT JOIN LATERAL (
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE t.status = 'ToDo')::int AS to_do,
          COUNT(*) FILTER (WHERE t.status = 'InProgress')::int AS in_progress,
          COUNT(*) FILTER (WHERE t.status = 'Blocked')::int AS blocked,
          COUNT(*) FILTER (WHERE t.status = 'Completed')::int AS completed
        FROM drm.tasks t
        WHERE t.project_id = p.id AND COALESCE(t.is_deleted, false) = false
      ) stats ON true
      WHERE COALESCE(p.is_deleted, false) = false
        AND ${AI_DEPT_SQL}
      ORDER BY p.updated_at DESC
      LIMIT 500
    `);
    res.json(
      rows.map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        status: r.status,
        workSpace: r.workSpace,
        companyName: r.companyName,
        startDate: r.startDate,
        endDate: r.endDate,
        taskStats: {
          total: r.taskTotal,
          toDo: r.taskToDo,
          inProgress: r.taskInProgress,
          blocked: r.taskBlocked,
          completed: r.taskCompleted,
        },
      })),
    );
  } catch (error) {
    console.error("Error fetching AI projects overview:", error);
    res.status(500).json({ error: "Failed to fetch projects overview" });
  }
});

// GET /api/ai-dept/daily-report?period=today|yesterday|weekly|monthly
router.get("/daily-report", requireRole(...AI_ROLES), async (req: Request, res: Response) => {
  try {
    const period = String(req.query.period || "today").toLowerCase();
    let dateFilter = "AND t.updated_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
    if (period === "yesterday") {
      dateFilter = "AND t.updated_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi') - INTERVAL '1 day' AND t.updated_at < (date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
    } else if (period === "weekly") {
      dateFilter = "AND t.updated_at >= (date_trunc('week', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
    } else if (period === "monthly") {
      dateFilter = "AND t.updated_at >= (date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
    }

    const { rows } = await pool.query(
      `
      SELECT
        t.id,
        COALESCE(NULLIF(TRIM(u.full_name), ''), NULLIF(TRIM(u.name), ''), u.username) AS name,
        COALESCE(c.company_name, 'Unknown') AS company,
        COALESCE(NULLIF(TRIM(p.name), ''), '—') AS project,
        t.title AS task,
        t.status,
        COALESCE(SUM(ttl.duration_minutes), 0)::int AS spent
      FROM drm.tasks t
      INNER JOIN drm.projects p ON p.id = t.project_id
      LEFT JOIN drm.users u ON u.id = t.assigned_to_user_id
      LEFT JOIN drm.customers c ON c.id = p.customer_id
      LEFT JOIN drm.task_time_logs ttl ON ttl.task_id = t.id
      WHERE COALESCE(t.is_deleted, false) = false
        AND COALESCE(p.is_deleted, false) = false
        AND ${AI_DEPT_SQL}
        ${dateFilter}
      GROUP BY t.id, u.full_name, u.name, u.username, c.company_name, p.name, t.title, t.status, t.updated_at
      ORDER BY t.updated_at DESC
      LIMIT 50
    `,
    );
    res.json({
      success: true,
      data: rows.map((row) => ({
        id: row.id,
        name: row.name || "Unassigned",
        company: row.company,
        project: row.project,
        task: row.task,
        status: row.status,
        spent: `${row.spent || 0} mins`,
      })),
    });
  } catch (error) {
    console.error("Error fetching AI daily report:", error);
    res.status(500).json({ success: false, message: "Failed to load daily report" });
  }
});

// GET /api/ai-dept/executives — assignable AI executives for the
// "Assign Task" dropdown on an approved document. Mirrors GET /api/it/executives.
router.get("/executives", requireRole(...AI_ROLES), async (req: Request, res: Response) => {
  try {
    const { rows } = await pool.query(
      `select id, coalesce(full_name, name, username) as name, email
       from drm.users
       where is_active = true
         and (role_id = 'ai_executive' or role = 'ai_executive' or 'ai_executive' = any(roles))
       order by coalesce(full_name, name, username)`,
    );
    res.json(rows);
  } catch (error) {
    console.error("Error fetching AI executives:", error);
    res.status(500).json({ error: "Failed to fetch executives" });
  }
});

const AI_WRITE_ROLES = ["admin", "super_hod", "ai_manager", "ai_assistant_manager"];

// PATCH /api/ai-dept/tasks/:id/status — { status: "ToDo" | "InProgress" | "READY_FOR_QA" }
// The AI executive's own "start working" / "submit for review" actions.
// Used to deliberately bypass the generic PMS task-transition service
// because it was a no-op stub; that's fixed now, so this routes through the
// same real changeTaskStatus() gate everything else does — Completed is no
// longer reachable from here (only the AI manager's review, via the
// central Kanban status endpoint, can move a submitted task to Completed).
const AI_MIN_WORK_SECONDS = 60;

router.patch("/tasks/:id/status", async (req: Request, res: Response) => {
  try {
    if (!(req as any).user) return res.status(401).json({ error: "Not authenticated" });
    const status = req.body?.status;
    if (!["ToDo", "InProgress", "READY_FOR_QA"].includes(status)) {
      return res.status(400).json({ error: "status must be ToDo, InProgress, or READY_FOR_QA" });
    }

    const taskRes = await pool.query(
      `select t.id, t.assigned_to_user_id, t.timer_started_at,
              coalesce((select sum(coalesce(l.time_spent_seconds, l.duration_minutes * 60))
                          from drm.task_time_logs l where l.task_id = t.id), 0)::int as logged_seconds
         from drm.tasks t where t.id = $1`,
      [req.params.id],
    );
    if (taskRes.rowCount === 0) return res.status(404).json({ error: "Task not found" });

    // Submit for review only after real work on the PMS Task System timer:
    // at least AI_MIN_WORK_SECONDS logged, and the timer must be stopped.
    if (status === "READY_FOR_QA") {
      if (taskRes.rows[0].timer_started_at) {
        return res.status(409).json({ error: "Stop the task timer in PMS Task System before submitting for review.", code: "TIMER_RUNNING" });
      }
      if (Number(taskRes.rows[0].logged_seconds || 0) < AI_MIN_WORK_SECONDS) {
        return res.status(409).json({ error: "Run the task timer in PMS Task System (at least 1 minute) before submitting for review.", code: "NO_WORK_LOGGED" });
      }
    }

    const userId = actorId(req);
    if (!userId) return res.status(401).json({ error: "Not authenticated" });
    const isAssignee = taskRes.rows[0].assigned_to_user_id === userId;
    const isWriteRole = AI_WRITE_ROLES.includes((req as any).user?.roleId) || ((req as any).user?.roles || []).some((r: string) => AI_WRITE_ROLES.includes(r));
    if (!isAssignee && !isWriteRole) {
      return res.status(403).json({ error: "Only the assigned executive or an AI manager can update this task." });
    }

    const roles = [(req as any).user?.activeRoleId, (req as any).user?.roleId, (req as any).user?.role, ...(((req as any).user?.roles) || [])].filter(Boolean);
    const transition = await changeTaskStatus({
      taskId: req.params.id,
      toStatus: status,
      actorUserId: userId,
      actorRoles: roles,
    });
    if (!transition.success) {
      return res.status(transition.status || 400).json({ error: transition.error, code: (transition as any).code });
    }

    // Starting the timer on entry into InProgress (never overwritten on a
    // later re-entry) is what the "In Progress" tab's countdown is measured
    // from — changeTaskStatus itself only ever clears timer_started_at, it
    // doesn't set one, so that's still done here.
    if (status === "InProgress") {
      await pool.query(`update drm.tasks set timer_started_at = coalesce(timer_started_at, now()) where id = $1`, [req.params.id]);
    }

    res.json({ success: true, status: transition.task.status });
  } catch (error) {
    console.error("Error updating AI task status:", error);
    res.status(500).json({ error: "Failed to update task status" });
  }
});

// ── AI executive's own dashboard ────────────────────────────────────────────
// Only tasks assigned to the signed-in user on AI Department projects (old-DRM
// tasks and other departments' tasks are left out).
const MY_AI_TASKS_FROM = `
  FROM drm.tasks t
  JOIN drm.projects p ON p.id::text = t.project_id::text
 WHERE t.assigned_to_user_id::text = $1::text
   AND coalesce(t.is_deleted, false) = false
   AND coalesce(p.is_deleted, false) = false
   AND ${AI_DEPT_SQL}`;

function periodStartSql(period: string): string | null {
  switch (period) {
    case "TD": case "LD": case "daily": return "(date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
    case "WK": case "weekly": return "(date_trunc('week', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
    case "MH": case "MO": case "monthly": return "(date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
    case "QU": return "(date_trunc('quarter', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
    default: return null;
  }
}

// GET /api/ai-dept/my-tasks?status=ToDo|InProgress|READY_FOR_QA|Completed
router.get("/my-tasks", async (req: Request, res: Response) => {
  try {
    const userId = actorId(req);
    if (!userId) return res.status(401).json({ error: "Not authenticated" });
    const status = typeof req.query.status === "string" ? req.query.status : null;
    const { rows } = await pool.query(
      `SELECT t.id, t.title, t.description, t.status, t.due_date AS "dueDate", t.project_id AS "projectId",
              t.created_at AS "createdAt", t.updated_at AS "updatedAt",
              t.timer_started_at AS "timerStartedAt",
              coalesce((SELECT sum(coalesce(l.time_spent_seconds, l.duration_minutes * 60))
                          FROM drm.task_time_logs l WHERE l.task_id = t.id), 0)::int AS "loggedSeconds",
              json_build_object('id', p.id, 'name', p.name) AS project
         ${MY_AI_TASKS_FROM}
         ${status ? "AND t.status::text = $2" : ""}
        ORDER BY t.updated_at DESC NULLS LAST
        LIMIT 500`,
      status ? [userId, status] : [userId],
    );
    res.json(rows);
  } catch (error) {
    console.error("Error fetching AI executive tasks:", error);
    res.status(500).json({ error: "Failed to fetch tasks" });
  }
});

// GET /api/ai-dept/my-summary?period=LD|WK|MH|QU — same keys as /api/dd-executive/summary.
router.get("/my-summary", async (req: Request, res: Response) => {
  try {
    const userId = actorId(req);
    if (!userId) return res.status(401).json({ error: "Not authenticated" });
    const start = periodStartSql(String(req.query.period ?? "MH"));
    const [tasks, leaves] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS "totalTasks",
                COUNT(*) FILTER (WHERE t.status IN ('ToDo', 'Blocked'))::int AS "pendingTasks",
                COUNT(*) FILTER (WHERE t.status = 'InProgress')::int AS "runningTasks",
                COUNT(*) FILTER (WHERE t.status = 'Completed')::int AS "completeTasks",
                COUNT(*) FILTER (WHERE t.due_date < now() AND t.status <> 'Completed')::int AS "overTimeTasks",
                COUNT(DISTINCT t.project_id) FILTER (WHERE t.status = 'InProgress')::int AS "runningProjects"
           ${MY_AI_TASKS_FROM}
           ${start ? `AND t.created_at >= ${start}` : ""}`,
        [userId],
      ),
      pool.query(
        `SELECT COUNT(*)::int AS n FROM drm.leave_requests WHERE user_id::text = $1::text AND status = 'Pending'`,
        [userId],
      ),
    ]);
    res.json({ ...tasks.rows[0], pendingLeaves: leaves.rows[0]?.n ?? 0 });
  } catch (error) {
    console.error("Error fetching AI executive summary:", error);
    res.status(500).json({ error: "Failed to fetch summary" });
  }
});

async function myAiTaskReport(userId: string, extraSql: string) {
  const { rows } = await pool.query(
    `SELECT c.company_name AS "companyName", p.name AS "projectName", t.status, t.updated_at,
            COALESCE((SELECT SUM(duration_minutes) FROM drm.task_time_logs WHERE task_id = t.id), 0)::int AS "spentMinutes"
       ${MY_AI_TASKS_FROM}
       ${extraSql}
      ORDER BY t.updated_at DESC
      LIMIT 200`,
    [userId],
  );
  return rows.map((r: any) => ({
    name: "u",
    company: r.companyName || "Unknown",
    project: r.projectName || "-",
    status: r.status,
    spent: `${r.spentMinutes || 0} mins`,
  }));
}

// GET /api/ai-dept/my-daily-report?period=daily|weekly|monthly
router.get("/my-daily-report", async (req: Request, res: Response) => {
  try {
    const userId = actorId(req);
    if (!userId) return res.status(401).json({ error: "Not authenticated" });
    const start = periodStartSql(String(req.query.period ?? "daily"));
    res.json(await myAiTaskReport(userId, start ? `AND t.updated_at >= ${start}` : ""));
  } catch (error) {
    console.error("Error fetching AI executive daily report:", error);
    res.status(500).json({ error: "Failed to fetch daily report" });
  }
});

// GET /api/ai-dept/my-monthly-complete?period=TD|WK|MO|QU
router.get("/my-monthly-complete", async (req: Request, res: Response) => {
  try {
    const userId = actorId(req);
    if (!userId) return res.status(401).json({ error: "Not authenticated" });
    const start = periodStartSql(String(req.query.period ?? "MO")) ?? "(date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')";
    res.json(await myAiTaskReport(userId, `AND t.status = 'Completed' AND t.updated_at >= ${start}`));
  } catch (error) {
    console.error("Error fetching AI executive completed tasks:", error);
    res.status(500).json({ error: "Failed to fetch completed tasks" });
  }
});

export default router;
