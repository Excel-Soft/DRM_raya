import { Router, type Request, type Response } from "express";
import { logTaskFileQaHistory } from "../utils/task-file-qa-history";
import multer from "multer";
import path from "path";
import fs from "fs";
import { pool } from "../db";
import { taskTimeLogsRepository } from "../repositories/task-time-logs.repository";
import { changeTaskStatus } from "./services/pms-transition.service";
import { isManagerialRole } from "../utils/role-utils";
import { taskLinkDuplicateMessage, requiredLinksForTask } from "../utils/task-link-utils";
import { notifyTaskSubmittedForReview } from "../utils/task-notifications";
import { anyRoleCanExecutePmsTasks } from "@shared/pms-task-permissions";
import { departmentTypeMatchesFamily } from "@shared/project-department-variants";
import {
  fetchLegacyPpExecutiveMyExecutions,
} from "./services/pp-executive-legacy.service";
import { activateLegacyAssign } from "../utils/legacy-task-activate";

/** Unfinished old-DRM tasks assigned within this many days are moved into the new flow. */
const LEGACY_AUTO_MOVE_DAYS = 90;

// ALTER TABLE ... ADD COLUMN IF NOT EXISTS takes an exclusive lock on drm.task_files even when
// the column already exists. Run per request it queued behind long link reports and froze
// every task_files read (2026-12-15). Now it runs once per server process.
let taskFileQaColumnsReady: Promise<void> | null = null;
function ensureTaskFileQaColumns(): Promise<void> {
  if (!taskFileQaColumnsReady) {
    taskFileQaColumnsReady = (async () => {
      const { rows } = await pool.query(
        `select count(*)::int as n from information_schema.columns
          where table_schema = 'drm' and table_name = 'task_files'
            and column_name in ('send_to_qa','qa_status','qa_comment','qa_reject_image_url','qa_reviewed_at','qa_reviewed_by')`);
      if (Number(rows[0]?.n) === 6) return;
      await pool.query(`alter table drm.task_files add column if not exists send_to_qa boolean not null default false`);
      await pool.query(`alter table drm.task_files add column if not exists qa_status text null`);
      await pool.query(`alter table drm.task_files add column if not exists qa_comment text null`);
      await pool.query(`alter table drm.task_files add column if not exists qa_reject_image_url text null`);
      await pool.query(`alter table drm.task_files add column if not exists qa_reviewed_at timestamptz null`);
      await pool.query(`alter table drm.task_files add column if not exists qa_reviewed_by uuid null`);
    })().catch((e) => { taskFileQaColumnsReady = null; throw e; });
  }
  return taskFileQaColumnsReady;
}

async function existingTaskLinkDescriptions(taskId: string, excludeFileId?: string): Promise<string[]> {
  const { rows } = await pool.query(
    `select id, description from drm.task_files
     where task_id = $1 and file_url is null and description is not null and trim(description) <> ''`,
    [taskId],
  );
  return rows
    .filter((r) => !excludeFileId || String(r.id) !== String(excludeFileId))
    .map((r) => String(r.description || ""));
}

// Mirrors the frontend's assigned-time derivation (pms-tasks.tsx /
// pms-status.tsx): task.notes.duration (minutes) when set at assign-task
// time, else the gap between due_date and created_at for tasks assigned
// before that field existed.
export function getAssignedSeconds(row: { notes: string | null; due_date: Date | string | null; created_at: Date | string | null }): number {
  try {
    if (row.notes) {
      const mins = parseInt(JSON.parse(row.notes)?.duration);
      if (Number.isFinite(mins) && mins > 0) return mins * 60;
    }
  } catch { /* notes isn't JSON — no duration to read */ }
  if (row.due_date && row.created_at) {
    const diffMs = new Date(row.due_date).getTime() - new Date(row.created_at).getTime();
    if (diffMs > 0) return Math.round(diffMs / 1000);
  }
  return 0;
}

function actorRoles(req: Request): string[] {
  const u = (req as any).user;
  if (!u) return [];
  const out: string[] = [];
  for (const v of [u.activeRoleId, u.roleId, u.role]) if (v) out.push(String(v));
  if (Array.isArray(u.roles)) for (const r of u.roles) if (r) out.push(String(r));
  return out;
}

function assertTaskExecutionRole(req: Request, res: Response): boolean {
  if (!anyRoleCanExecutePmsTasks(actorRoles(req))) {
    res.status(403).json({
      error: "Your role cannot run tasks on Task System. Only department executives (Posting, D&D, IT, SEO/SMM, etc.) may start timers.",
    });
    return false;
  }
  return true;
}

// Backs the "Assigned Project" (Today/Waiting) widget and the per-task
// timer controls on product-posting-executive-widget.tsx (and any other
// executive dashboard reusing the same pattern). This router used to be an
// empty stub -- every route below 404'd, which is why a freshly-assigned
// task never showed up here even though it was created successfully.
const router = Router();

// Real disk-backed file storage for the Task System "Files" modal — mirrors
// project-doc-routes.ts's established multer setup.
const TASK_FILES_UPLOAD_DIR = path.join(process.cwd(), "uploads", "task-files");
fs.mkdirSync(TASK_FILES_UPLOAD_DIR, { recursive: true });
const taskFilesUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, TASK_FILES_UPLOAD_DIR),
    filename: (_req, file, cb) => {
      const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
      cb(null, `${unique}${path.extname(file.originalname)}`);
    },
  }),
  limits: { fileSize: 15 * 1024 * 1024 }, // 15MB
}).array("files", 10);

function userId(req: Request): string | null {
  return (req as any).user?.userId ?? null;
}

// GET /api/tasks/my-executions — tasks assigned to the current user, most
// recent first. Same underlying data as GET /api/hod/daily-report (drm.tasks
// filtered by assigned_to_user_id), just shaped for this widget instead of
// a daily activity log.
router.get("/my-executions", async (req: Request, res: Response) => {
  try {
    const uid = userId(req);
    if (!uid) return res.status(401).json({ error: "Not authenticated" });

    const roles = actorRoles(req);
    const isPpExecutive = roles.some(
      (r) => r === "product_posting_executive" || r.startsWith("posting_executive"),
    );

    // Old-DRM tasks in the new flow: an unfinished old task assigned in the last 3 months is
    // moved once into a normal new task (links + time carried over), so the executive works and
    // submits it exactly like a new one. Older unfinished ones are not moved; they are listed as
    // "Old unfinished" (legacyStale) instead of Waiting. Best-effort: never blocks the list.
    let legacyRowsAll: any[] = [];
    if (isPpExecutive) {
      legacyRowsAll = await fetchLegacyPpExecutiveMyExecutions(uid);
      const cutoff = Date.now() - LEGACY_AUTO_MOVE_DAYS * 864e5;
      const recentOpen = legacyRowsAll.filter(
        (r: any) => r.status !== "READY_FOR_QA" && r.createdAt && new Date(r.createdAt).getTime() >= cutoff,
      );
      if (recentOpen.length) {
        const pks = recentOpen.map((r: any) => String(r.id).replace(/^legacy-assign-/, ""));
        const done = await pool.query(
          `select legacy_assign_id from drm.legacy_task_reviews where legacy_assign_id = any($1::text[])`, [pks]);
        const doneSet = new Set(done.rows.map((r: any) => String(r.legacy_assign_id)));
        // Old DRM re-assigns some projects every day; one moved task per project is enough.
        const movedProj = await pool.query(
          `select distinct t.project_id::text as id from drm.tasks t
            where t.assigned_to_user_id = $1 and coalesce(t.is_deleted, false) = false
              and t.notes like '%legacyAssignId%'`, [uid]);
        const movedProjects = new Set(movedProj.rows.map((r: any) => String(r.id)));
        const projOf = new Map(recentOpen.map((r: any) => [String(r.id).replace(/^legacy-assign-/, ""), String(r.projectId)]));
        for (const pk of pks.filter((x) => !doneSet.has(x) && !movedProjects.has(projOf.get(x) || ""))) {
          const client = await pool.connect();
          try {
            await client.query("BEGIN");
            await client.query("SET LOCAL statement_timeout = '20s'");
            const r = await activateLegacyAssign(client, pk, uid, `Old DRM task #${pk} moved into the new flow automatically`);
            await client.query("taskId" in r ? "COMMIT" : "ROLLBACK");
          } catch (e) {
            await client.query("ROLLBACK").catch(() => {});
            console.error(`[my-executions] auto-move of old task ${pk} failed (non-fatal):`, e);
          } finally {
            client.release();
          }
        }
      }
    }

    const { rows } = await pool.query(
      `select
         t.id,
         t.id as "taskId",
         t.project_id as "projectId",
         t.title,
         t.status,
         t.timer_started_at as "timerStartedAt",
         t.created_at as "createdAt",
         t.due_date as "dueDate",
         t.notes as "_notes",
         coalesce(c.company_name, p.name, 'N/A') as "companyName",
         p.name as "workSpace",
         -- Total time worked: logged sessions (old-DRM time carried over included) + the running one.
         (coalesce((select sum(coalesce(l.time_spent_seconds, l.duration_minutes * 60))
                      from drm.task_time_logs l where l.task_id = t.id), 0)
          + case when t.timer_started_at is not null
                 then greatest(0, extract(epoch from (now() - t.timer_started_at)))::int else 0 end
         )::int as "timeSpentSeconds",
         -- When the executive finished it (submitted to the manager / completed).
         case when t.status in ('READY_FOR_QA', 'Completed') then
           coalesce(
             (select max(h.changed_at) from drm.task_status_history h
               where h.task_id = t.id and h.to_status in ('READY_FOR_QA', 'Completed')),
             t.updated_at)
         end as "completedAt"
       from drm.tasks t
       left join drm.projects p on p.id = t.project_id
       left join drm.customers c on c.id = p.customer_id
       where t.assigned_to_user_id = $1 and coalesce(t.is_deleted, false) = false
       -- open tasks first so finished ones never push them out of the limit
       order by (t.status in ('READY_FOR_QA', 'Completed')), t.created_at desc
       limit 300`,
      [uid],
    );

    // Old-DRM assignments that were already started in the new system (the new task keeps
    // notes.legacyAssignId) must not show again as a separate old row — that was the
    // "duplicate project" in the executive's Assigned Project list.
    const startedLegacyIds = new Set<string>();
    const startedLegacyProjects = new Set<string>();
    for (const r of rows) {
      try {
        const n = typeof r._notes === "string" ? JSON.parse(r._notes) : r._notes;
        if (n && n.legacyAssignId) {
          startedLegacyIds.add(`legacy-assign-${String(n.legacyAssignId).trim()}`);
          if (r.projectId) startedLegacyProjects.add(String(r.projectId));
        }
      } catch { /* notes not JSON */ }
    }

    const modern = rows.map(({ _notes, ...r }) => ({
      ...r,
      phaseLabel: r.status,
      timerStatus: r.timerStartedAt ? "RUNNING" : "STOPPED",
      evidenceLinks: [],
    }));

    let legacy: typeof modern = [];
    if (isPpExecutive) {
      const staleCutoff = Date.now() - LEGACY_AUTO_MOVE_DAYS * 864e5;
      const legacyRows = legacyRowsAll.filter(
        (r: any) => !startedLegacyIds.has(String(r.id)) && !startedLegacyProjects.has(String(r.projectId)),
      );
      legacy = legacyRows.map((r: any) => ({
        ...r,
        // Unfinished and older than the auto-move window -> "Old unfinished", not Waiting.
        legacyStale: r.status !== "READY_FOR_QA" && (!r.createdAt || new Date(r.createdAt).getTime() < staleCutoff),
        phaseLabel: r.status,
        timerStatus: "STOPPED",
        evidenceLinks: [] as string[],
      }));
    }

    const seen = new Set<string>();
    const merged = [...modern, ...legacy]
      .filter((r) => {
        const key = String(r.id);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => {
        const aDone = a.status === "READY_FOR_QA" || a.status === "Completed";
        const bDone = b.status === "READY_FOR_QA" || b.status === "Completed";
        if (aDone !== bDone) return aDone ? 1 : -1;
        return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
      })
      .slice(0, 300);

    res.json({ success: true, data: merged });
  } catch (error) {
    console.error("Error fetching task executions:", error);
    res.status(500).json({ error: "Failed to fetch assigned tasks" });
  }
});

// POST /api/tasks/:id/timers/start — only the task's own assignee can start
// its timer. No-ops (returns the existing start time) if already running,
// so a duplicate click can't lose the original start time. Also moves the
// task into InProgress if it isn't already (ToDo -> InProgress on first
// start, Blocked -> InProgress when the executive resumes work after a
// manager rejection) — routed through the real PMS transition gate so a
// task still awaiting manager review (READY_FOR_QA) correctly can't be
// silently reopened this way.
router.post("/:id/timers/start", async (req: Request, res: Response) => {
  try {
    const uid = userId(req);
    if (!uid) return res.status(401).json({ error: "Not authenticated" });
    if (!assertTaskExecutionRole(req, res)) return;

    const taskRes = await pool.query(`select id, assigned_to_user_id, status, timer_started_at from drm.tasks where id = $1`, [req.params.id]);
    if (taskRes.rowCount === 0) return res.status(404).json({ error: "Task not found" });
    if (taskRes.rows[0].assigned_to_user_id !== uid) {
      return res.status(403).json({ error: "Only the assigned executive can start this task's timer." });
    }

    if (taskRes.rows[0].status !== "InProgress") {
      const transition = await changeTaskStatus({
        taskId: req.params.id,
        toStatus: "InProgress",
        actorUserId: uid,
        actorRoles: actorRoles(req),
      });
      if (!transition.success) {
        return res.status(transition.status || 400).json({ error: transition.error, code: (transition as any).code });
      }
    }

    const result = await pool.query(
      `update drm.tasks set timer_started_at = coalesce(timer_started_at, now()), updated_at = now() where id = $1 returning timer_started_at as "timerStartedAt"`,
      [req.params.id],
    );
    res.json({ success: true, timerStartedAt: result.rows[0].timerStartedAt });
  } catch (error) {
    console.error("Error starting task timer:", error);
    res.status(500).json({ error: "Failed to start timer" });
  }
});

// POST /api/tasks/:id/timers/stop — logs the elapsed time as a real
// drm.task_time_logs row (the same table GET /api/hod/daily-report's
// "spent" column already sums from) and clears the running timer.
router.post("/:id/timers/stop", async (req: Request, res: Response) => {
  try {
    const uid = userId(req);
    if (!uid) return res.status(401).json({ error: "Not authenticated" });
    if (!assertTaskExecutionRole(req, res)) return;

    await pool.query(`alter table drm.tasks add column if not exists remaining_seconds integer`);

    // Elapsed time is computed entirely in Postgres (now() - timer_started_at,
    // both DB-side) rather than Date.now() [[Node]] - timer_started_at
    // [[Postgres]] — this backend and the DB run on different hosts with
    // clocks that were found to drift by ~110s, which was silently
    // corrupting every timer-stop calculation (the exact source of the
    // countdown badge jumping instead of resuming from where it paused).
    const taskRes = await pool.query(
      `select id, assigned_to_user_id, timer_started_at, notes, due_date, created_at, remaining_seconds,
              extract(epoch from (now() - timer_started_at))::int as elapsed_seconds
       from drm.tasks where id = $1`,
      [req.params.id],
    );
    if (taskRes.rowCount === 0) return res.status(404).json({ error: "Task not found" });
    const task = taskRes.rows[0];
    if (task.assigned_to_user_id !== uid) {
      return res.status(403).json({ error: "Only the assigned executive can stop this task's timer." });
    }

    if (task.timer_started_at) {
      const elapsedSeconds = Math.max(0, task.elapsed_seconds || 0);
      const elapsedMinutes = Math.max(0, Math.round(elapsedSeconds / 60));
      await taskTimeLogsRepository.create({
        taskId: req.params.id,
        userId: uid,
        timeSpentMinutes: elapsedMinutes,
        timeSpentSeconds: elapsedSeconds,
        logDate: new Date(task.timer_started_at),
      } as any);

      // task_time_logs only stores whole minutes (rounded, used for
      // reporting elsewhere) — that rounding was also causing the countdown
      // badge to jump by up to ~30s on resume instead of continuing from
      // exactly where it was paused. remaining_seconds tracks the budget
      // with full second precision instead, decremented here and read back
      // by GET /api/pms/project-tasks/:projectId for the live countdown.
      const baseline = task.remaining_seconds ?? getAssignedSeconds(task);
      const newRemaining = Math.max(0, baseline - elapsedSeconds);
      await pool.query(`update drm.tasks set timer_started_at = null, remaining_seconds = $2, updated_at = now() where id = $1`, [req.params.id, newRemaining]);
    } else {
      await pool.query(`update drm.tasks set timer_started_at = null, updated_at = now() where id = $1`, [req.params.id]);
    }
    res.json({ success: true });
  } catch (error) {
    console.error("Error stopping task timer:", error);
    res.status(500).json({ error: "Failed to stop timer" });
  }
});

// GET /api/tasks/:id/files — the task's owner/assignee, or any managerial
// role, can see what's been submitted against it. The manager reviewing a
// task in the "Pending My Review" queue is very often neither the owner nor
// the assignee (e.g. a different manager assigned it, or it was created by
// an admin), so owner/assignee-only here left the review modal stuck loading
// on a silent 403 for exactly the people who need to read it.
router.get("/:id/files", async (req: Request, res: Response) => {
  try {
    const uid = userId(req);
    if (!uid) return res.status(401).json({ error: "Not authenticated" });

    const legacyAssignMatch = /^legacy-assign-(.+)$/.exec(req.params.id);
    if (legacyAssignMatch) {
      const assignLegacyPk = legacyAssignMatch[1];
      const role = (req as any).user?.activeRoleId || (req as any).user?.roleId || (req as any).user?.role;
      const isManager =
        isManagerialRole(role) || ((req as any).user?.roles || []).some((r: string) => isManagerialRole(r));

      const assignRes = await pool.query(
        `
        SELECT trim(a.pro_id) AS pro_id, trim(a.task_id) AS task_id, um.modern_id::text AS assignee_modern_id
          FROM legacy_archive.webxl_task_assign a
          LEFT JOIN migration_meta.migration_legacy_ids um
            ON um.legacy_table = 'webxl_user' AND um.legacy_id = trim(a.user_id)
         WHERE trim(a._legacy_pk) = trim($1::text)
         LIMIT 1
        `,
        [assignLegacyPk],
      );
      if (assignRes.rowCount === 0) {
        return res.status(404).json({ error: "Task not found" });
      }
      const { pro_id: proId, task_id: legacyTaskId, assignee_modern_id: assigneeModernId } = assignRes.rows[0];
      if (!isManager && assigneeModernId !== uid) {
        return res.status(403).json({ error: "You don't have access to this task's files." });
      }

      const { rows } = await pool.query(
        `
        SELECT
          ('legacy-link-' || l._legacy_pk) AS id,
          null::text AS "fileUrl",
          null::text AS "fileName",
          coalesce(nullif(trim(l.link), ''), nullif(trim(l.detail), '')) AS description,
          coalesce(NULLIF(trim(l.create_at), '')::timestamptz, now()) AS "createdAt",
          coalesce(u.full_name, u.name, u.username) AS "uploadedByName",
          CASE
            WHEN trim(coalesce(l.verify, '')) IN ('1', 'yes', 'Yes', 'verified', 'Verified') THEN 'approved'
            WHEN trim(coalesce(l.verify, '')) IN ('0', 'reject', 'Rejected', 'no', 'No') THEN 'rejected'
            ELSE null
          END AS "qaStatus",
          nullif(trim(l.qa_com), '') AS "qaComment"
        FROM legacy_archive.webxl_task_links l
        LEFT JOIN migration_meta.migration_legacy_ids um
          ON um.legacy_table = 'webxl_user' AND um.legacy_id = trim(l.user_id)
        LEFT JOIN drm.users u ON u.id = um.modern_id::uuid
        WHERE trim(l.pro_id) = trim($1::text)
          AND (
            trim(l.task_id) = trim($2::text)
            OR trim(l.task_id) = trim($3::text)
          )
          AND coalesce(nullif(trim(l.link), ''), nullif(trim(l.detail), '')) IS NOT NULL
        ORDER BY coalesce(NULLIF(trim(l.create_at), '')::timestamptz, now()) DESC
        `,
        [proId, legacyTaskId, assignLegacyPk],
      );
      return res.json({ success: true, data: rows });
    }

    const taskRes = await pool.query(`select id, owner_user_id, assigned_to_user_id from drm.tasks where id = $1`, [req.params.id]);
    if (taskRes.rowCount === 0) return res.status(404).json({ error: "Task not found" });
    const task = taskRes.rows[0];
    const role = (req as any).user?.activeRoleId || (req as any).user?.roleId || (req as any).user?.role;
    const isManager = isManagerialRole(role) || ((req as any).user?.roles || []).some((r: string) => isManagerialRole(r));
    if (task.owner_user_id !== uid && task.assigned_to_user_id !== uid && !isManager) {
      return res.status(403).json({ error: "You don't have access to this task's files." });
    }

    // Product Posting link-QA columns may not exist on older DBs.
    await ensureTaskFileQaColumns();

    const { rows } = await pool.query(
      `select f.id, f.file_url as "fileUrl", f.file_name as "fileName", f.description, f.created_at as "createdAt",
              coalesce(u.full_name, u.name, u.username) as "uploadedByName",
              f.qa_status as "qaStatus", f.qa_comment as "qaComment"
       from drm.task_files f
       left join drm.users u on u.id = f.uploaded_by_user_id
       where f.task_id = $1
       order by f.created_at desc`,
      [req.params.id],
    );
    res.json({ success: true, data: rows });
  } catch (error) {
    console.error("Error fetching task files:", error);
    res.status(500).json({ error: "Failed to fetch files" });
  }
});

// PATCH /api/tasks/:id/files/:fileId — executive updates a submitted link URL
// while the task is back in rework (ToDo / InProgress / Blocked after Manager,
// QA, or VM rejection). Clears per-link QA state so the link must go through
// Send-to-QA + QA approval again.
router.patch("/:id/files/:fileId", async (req: Request, res: Response) => {
  try {
    const uid = userId(req);
    if (!uid) return res.status(401).json({ error: "Not authenticated" });

    const description = typeof req.body?.description === "string" ? req.body.description.trim() : "";
    if (!description) return res.status(400).json({ error: "Link URL is required." });

    const taskRes = await pool.query(
      `select id, assigned_to_user_id, status from drm.tasks where id = $1`,
      [req.params.id],
    );
    if (taskRes.rowCount === 0) return res.status(404).json({ error: "Task not found" });
    const task = taskRes.rows[0];
    if (task.assigned_to_user_id !== uid) {
      return res.status(403).json({ error: "Only the assigned executive can update links for this task." });
    }
    if (task.status === "READY_FOR_QA" || task.status === "Completed") {
      return res.status(409).json({ error: "This task is under review — links cannot be edited.", code: "TASK_LOCKED" });
    }

    const dupMsg = taskLinkDuplicateMessage(description, await existingTaskLinkDescriptions(req.params.id, req.params.fileId));
    if (dupMsg) {
      return res.status(409).json({ error: dupMsg, code: "DUPLICATE_LINK" });
    }

    const fileRes = await pool.query(
      `select id, file_url from drm.task_files where id = $1 and task_id = $2`,
      [req.params.fileId, req.params.id],
    );
    if (fileRes.rowCount === 0) return res.status(404).json({ error: "Link not found" });
    if (fileRes.rows[0].file_url) {
      return res.status(400).json({ error: "Only link submissions can be edited here." });
    }

    await ensureTaskFileQaColumns();

    const updated = await pool.query(
      `update drm.task_files
          set description = $1,
              send_to_qa = false,
              qa_status = null,
              qa_reviewed_at = null,
              qa_reviewed_by = null
        where id = $2 and task_id = $3
        returning id, file_url as "fileUrl", file_name as "fileName", description, created_at as "createdAt",
                  qa_status as "qaStatus", qa_comment as "qaComment"`,
      [description, req.params.fileId, req.params.id],
    );
    void logTaskFileQaHistory([String(req.params.fileId)], "edited", (req as any).user?.userId);
    res.json({ success: true, data: updated.rows[0] });
  } catch (error) {
    console.error("Error updating task link:", error);
    res.status(500).json({ error: "Failed to update link" });
  }
});

// POST /api/tasks/:id/files — multipart form: files[] + description. Only
// the task's own assignee submits their work here (matches the same
// ownership rule as timers/complete above).
router.post("/:id/files", (req, res, next) => {
  taskFilesUpload(req as any, res as any, (err: any) => {
    if (err) {
      console.error("Error uploading task files:", err);
      return res.status(400).json({ error: err.message || "Failed to upload files" });
    }
    next();
  });
}, async (req: Request, res: Response) => {
  try {
    const uid = userId(req);
    if (!uid) return res.status(401).json({ error: "Not authenticated" });
    if (!assertTaskExecutionRole(req, res)) return;

    const taskRes = await pool.query(`select id, title, assigned_to_user_id, status, notes from drm.tasks where id = $1`, [req.params.id]);
    if (taskRes.rowCount === 0) return res.status(404).json({ error: "Task not found" });
    if (taskRes.rows[0].assigned_to_user_id !== uid) {
      return res.status(403).json({ error: "Only the assigned executive can submit files for this task." });
    }
    if (taskRes.rows[0].status === "READY_FOR_QA" || taskRes.rows[0].status === "Completed") {
      return res.status(409).json({ error: "This task has already been submitted for review.", code: "TASK_LOCKED" });
    }

    const description = typeof req.body?.description === "string" ? req.body.description.trim() : "";
    const files = ((req as any).files as Express.Multer.File[] | undefined) || [];

    if (files.length === 0 && !description) {
      return res.status(400).json({ error: "Attach at least one file or add a description." });
    }

    // Product Posting's link-only submissions (no file, just a description
    // holding the URL) are capped at the manager's required count — mirrors
    // pms-tasks.tsx's AddLinksModal client-side cap, but authoritative here.
    if (files.length === 0) {
      const requiredLinks = requiredLinksForTask(taskRes.rows[0].notes, taskRes.rows[0].title);
      if (requiredLinks > 0) {
        const countRes = await pool.query(
          `select count(*)::int as count from drm.task_files where task_id = $1 and file_url is null and description is not null and description <> ''`,
          [req.params.id],
        );
        if ((countRes.rows[0]?.count || 0) >= requiredLinks) {
          return res.status(409).json({
            error: `The required ${requiredLinks} link(s) have already been submitted.`,
            code: "LINKS_LIMIT_REACHED",
          });
        }
      }
      const dupMsg = taskLinkDuplicateMessage(description, await existingTaskLinkDescriptions(req.params.id));
      if (dupMsg) {
        console.warn(`[task-links] duplicate rejected task=${req.params.id} user=${uid} link=${description.slice(0, 200)}`);
        return res.status(409).json({ error: dupMsg, code: "DUPLICATE_LINK" });
      }
    }

    const inserted: any[] = [];
    if (files.length > 0) {
      for (const file of files) {
        const row = await pool.query(
          `insert into drm.task_files (task_id, uploaded_by_user_id, file_url, file_name, description)
           values ($1, $2, $3, $4, $5) returning id, file_url as "fileUrl", file_name as "fileName", description, created_at as "createdAt"`,
          [req.params.id, uid, `/uploads/task-files/${file.filename}`, file.originalname, description || null],
        );
        inserted.push(row.rows[0]);
      }
    } else {
      const row = await pool.query(
        `insert into drm.task_files (task_id, uploaded_by_user_id, description)
         values ($1, $2, $3) returning id, file_url as "fileUrl", file_name as "fileName", description, created_at as "createdAt"`,
        [req.params.id, uid, description],
      );
      inserted.push(row.rows[0]);
    }

    res.status(201).json({ success: true, data: inserted });
  } catch (error) {
    console.error("Error saving task files:", error);
    res.status(500).json({ error: "Failed to save files" });
  }
});

// POST /api/tasks/:id/complete — { linksPosted, outputNotes }
// The executive's "submit for review" action — records a drm.task_results
// row (linksPosted + total time actually spent, summed from the real
// task_time_logs rows the timer start/stop endpoints above create), then
// moves the task to READY_FOR_QA (not straight to Completed — that would
// skip the manager's review/QA-handoff step entirely). The manager then
// approves (-> Completed) or rejects (-> Blocked, back to this executive)
// from the PMS Task History review queue via the same transition gate.
router.post("/:id/complete", async (req: Request, res: Response) => {
  try {
    const uid = userId(req);
    if (!uid) return res.status(401).json({ error: "Not authenticated" });
    if (!assertTaskExecutionRole(req, res)) return;

    const taskRes = await pool.query(
      `select t.id, t.title, t.assigned_to_user_id, t.owner_user_id, t.project_id, t.notes,
              coalesce(u.full_name, u.name, u.username) as executive_name
         from drm.tasks t
         left join drm.users u on u.id = t.assigned_to_user_id
        where t.id = $1`,
      [req.params.id],
    );
    if (taskRes.rowCount === 0) return res.status(404).json({ error: "Task not found" });
    const taskRow = taskRes.rows[0];
    if (taskRow.assigned_to_user_id !== uid) {
      return res.status(403).json({ error: "Only the assigned executive can complete this task.", code: "WORKFLOW_OWNERSHIP_FORBIDDEN" });
    }

    // Product Posting: the manager assigns a required link count in
    // task.notes.links at assign-task time (product-posting-workflow-routes.ts).
    // Mirrors the client-side guard in pms-tasks.tsx, but authoritative here
    // since that one is UI-only and can't stop a direct API call.
    const requiredLinks = requiredLinksForTask(taskRow.notes, taskRow.title);
    if (requiredLinks > 0) {
      const linkCountRes = await pool.query(
        `select count(*)::int as count from drm.task_files where task_id = $1 and file_url is null and description is not null and description <> ''`,
        [req.params.id],
      );
      const submittedCount = linkCountRes.rows[0]?.count || 0;
      if (submittedCount < requiredLinks) {
        return res.status(400).json({
          error: `This task requires ${requiredLinks} link(s) — only ${submittedCount} submitted.`,
          code: "LINKS_REQUIREMENT_NOT_MET",
        });
      }
    }

    const linksPosted = Number(req.body?.linksPosted) || 0;
    const totalDurationMinutes = await taskTimeLogsRepository.getTotalTimeByTask(req.params.id);

    await pool.query(
      `insert into drm.task_results (task_id, links_posted, total_duration_minutes, created_at, updated_at)
       values ($1, $2, $3, now(), now())
       on conflict (task_id) do update set links_posted = excluded.links_posted, total_duration_minutes = excluded.total_duration_minutes, updated_at = now()`,
      [req.params.id, linksPosted, totalDurationMinutes],
    );

    const notes = typeof req.body?.outputNotes === "string" && req.body.outputNotes.trim() ? req.body.outputNotes : null;
    const transition = await changeTaskStatus({
      taskId: req.params.id,
      toStatus: "READY_FOR_QA",
      actorUserId: uid,
      actorRoles: actorRoles(req),
      notes,
      notify: false, // notifyTaskSubmittedForReview below tells the manager
    });
    if (!transition.success) {
      return res.status(transition.status || 400).json({ error: transition.error, code: (transition as any).code });
    }

    // Product Posting has no manager "Pending My Review" step: a submitted task is approved
    // automatically and lands in the manager's Completed Projects, where the manager's
    // "Send to QA" (Complete -> QA / Changing -> back to the executive) is the review.
    let finalStatus = transition.task.status;
    try {
      const pp = await pool.query(
        `select p.department_type,
                exists (select 1 from drm.product_posting_invoices i where i.id = p.invoice_id) as has_pp_invoice
           from drm.projects p where p.id = $1`,
        [taskRow.project_id],
      );
      const proj = pp.rows[0];
      const isProductPosting = !!proj && (
        departmentTypeMatchesFamily(proj.department_type, "product_posting")
        || (!proj.department_type && proj.has_pp_invoice)
      );
      if (isProductPosting) {
        const approved = await changeTaskStatus({
          taskId: req.params.id,
          toStatus: "Completed",
          actorUserId: uid,
          actorRoles: ["product_posting_manager"],
          notes: JSON.stringify({ reason: "Auto-approved (Product Posting)", autoManagerApproved: true }),
          notify: false, // automatic step, the executive is the actor
        });
        if (approved.success) finalStatus = approved.task.status;
        else console.error("[tasks/complete] PP auto-approve failed:", approved.error);
      }
    } catch (autoErr) {
      console.error("[tasks/complete] PP auto-approve error:", autoErr);
    }

    try {
      let managerId: string | null = taskRow.owner_user_id ?? null;
      if (!managerId && taskRow.project_id) {
        const proj = await pool.query(
          `select owner_user_id, created_by from drm.projects where id = $1 limit 1`,
          [taskRow.project_id],
        );
        managerId = proj.rows[0]?.owner_user_id ?? proj.rows[0]?.created_by ?? null;
      }
      await notifyTaskSubmittedForReview({
        taskId: req.params.id,
        taskTitle: taskRow.title,
        projectId: taskRow.project_id,
        executiveUserId: uid,
        managerUserId: managerId,
        executiveName: taskRow.executive_name,
      });
    } catch (notifyErr) {
      console.error("[tasks/complete] manager notification failed:", notifyErr);
    }

    res.json({ success: true, status: finalStatus });
  } catch (error) {
    console.error("Error completing task:", error);
    res.status(500).json({ error: "Failed to complete task" });
  }
});

// POST /api/tasks/:id/extensions — { requestedTimeMinutes, reason }
// Validation order and error codes match the regression spec in
// tests/task-extension-routes.test.ts: ownership before payload validation,
// then minutes, then reason, then the one-pending-request-at-a-time rule.
router.post("/:id/extensions", async (req: Request, res: Response) => {
  try {
    const uid = userId(req);
    if (!uid) return res.status(401).json({ error: "Not authenticated" });
    if (!assertTaskExecutionRole(req, res)) return;

    const taskRes = await pool.query(`select id, assigned_to_user_id from drm.tasks where id = $1`, [req.params.id]);
    if (taskRes.rowCount === 0) return res.status(404).json({ error: "Task not found" });
    if (taskRes.rows[0].assigned_to_user_id !== uid) {
      return res.status(403).json({ error: "Only the assigned executive can request overtime for this task.", code: "WORKFLOW_OWNERSHIP_FORBIDDEN" });
    }

    const requestedTimeMinutes = Number(req.body?.requestedTimeMinutes);
    if (!Number.isFinite(requestedTimeMinutes) || requestedTimeMinutes <= 0) {
      return res.status(400).json({ error: "requestedTimeMinutes must be a positive number.", code: "EXTENSION_MINUTES_INVALID" });
    }

    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    if (!reason) {
      return res.status(400).json({ error: "A reason is required.", code: "EXTENSION_REASON_REQUIRED" });
    }

    const pending = await pool.query(`select id from drm.task_time_extensions where task_id = $1 and status = 'PENDING'`, [req.params.id]);
    if ((pending.rowCount ?? 0) > 0) {
      return res.status(400).json({ error: "A request is already pending for this task.", code: "EXTENSION_DUPLICATE_PENDING" });
    }

    const inserted = await pool.query(
      `insert into drm.task_time_extensions (task_id, requested_time_minutes, reason, status)
       values ($1, $2, $3, 'PENDING') returning id`,
      [req.params.id, requestedTimeMinutes, reason],
    );
    res.status(201).json({ success: true, id: inserted.rows[0].id });
  } catch (error) {
    console.error("Error requesting task extension:", error);
    res.status(500).json({ error: "Failed to request overtime" });
  }
});

export const taskExecutionRouter = router;
