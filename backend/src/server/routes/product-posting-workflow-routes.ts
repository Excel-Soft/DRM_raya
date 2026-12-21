import { Router } from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import { pool } from "../db";
import { NotificationService } from "./services/notification-service";
import { notifyProjectCreated, notifyRoles, notifyUserIds, notifyHodsOfSubmission } from "../utils/action-notify";
import { notifyTaskParties } from "./services/pms-transition.service";
import { projectsRepository } from "../repositories/projects.repository";
import { tasksRepository } from "../repositories/tasks.repository";
import { taskStatusHistoryRepository } from "../repositories/task-status-history.repository";
import { insertTaskSchema } from "@shared/schema";
import {
    getStatsPeriodRange,
    LEGACY_ASSIGN_CHANGING_SQL,
    LEGACY_ASSIGN_COMPLETED_SQL,
} from "./pms-routes";
import {
    fetchLegacyPpManagerVerificationQueue,
    fetchLegacyPpManagerAssignedQueue,
    fetchLegacyPpManagerApprovedQueue,
    fetchLegacyPpLinksSummary,
    LEGACY_LINK_IS_REJECTED_SQL,
    LEGACY_LINK_STATUS_SQL,
} from "./services/pp-manager-legacy-queue.service";
import { DEFAULT_TTL_MS, invalidatePpLegacyCache, withPpLegacyCache } from "./services/pp-legacy-cache";
import { sqlDepartmentFamilyIn, sqlDepartmentFamiliesIn } from "@shared/project-department-variants";
import { canonicalRoleKey } from "@shared/legacy-role-keys";
import { logTaskFileQaHistory } from "../utils/task-file-qa-history";
import {
    completeLegacyQa,
    countLegacyQaPending,
    listLegacyQaCompleted,
    listLegacyQaQueue,
} from "./services/legacy-qa-queue.service";
import { legacyProjectInvoices, qtyFromTitle } from "./services/legacy-project-invoice";

const router = Router();

// Per-link QA review — a legacy workflow (sale&servicereport-style PHP spec
// supplied by the user) layered on top of the EXISTING link submission
// mechanism (drm.task_files description-only rows, see task-execution-routes.ts),
// not a replacement for the existing whole-task QA flow above (qa/queue,
// qa-review) — that one stays exactly as-is. This adds per-LINK state so a
// Product Posting Manager can forward individual submitted links to QA, and
// QA can approve/reject each one independently, matching the legacy
// "Links for QA" / "Rejected Links" / "Per-Link Verification" tabs.
let ensuredLinkQaColumns = false;
async function ensureLinkQaColumns() {
    if (ensuredLinkQaColumns) return;
    try {
        await pool.query(`alter table drm.task_files add column if not exists send_to_qa boolean not null default false`);
        await pool.query(`alter table drm.task_files add column if not exists qa_status text null`);
        await pool.query(`alter table drm.task_files add column if not exists qa_comment text null`);
        await pool.query(`alter table drm.task_files add column if not exists qa_reject_image_url text null`);
        await pool.query(`alter table drm.task_files add column if not exists qa_reviewed_at timestamptz null`);
        await pool.query(`alter table drm.task_files add column if not exists qa_reviewed_by uuid null`);
    } catch (err) {
        console.error("Failed ensuring per-link QA columns (continuing):", err);
    } finally {
        ensuredLinkQaColumns = true;
    }
}

function isProductPostingManagerRole(req: any): boolean {
    const role = String(req.user?.activeRoleId || req.user?.roleId || req.user?.role || "").toLowerCase();
    return role === "product_posting_manager" || role === "admin" || role === "super_admin";
}

const QA_REJECT_IMAGE_DIR = path.join(process.cwd(), "uploads", "qa-reject-images");
fs.mkdirSync(QA_REJECT_IMAGE_DIR, { recursive: true });
const qaRejectImageUpload = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, QA_REJECT_IMAGE_DIR),
        filename: (_req, file, cb) => cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(file.originalname)}`),
    }),
    limits: { fileSize: 8 * 1024 * 1024 }, // 8MB
}).single("image");

// Same department scope as GET /manager/queue above, so a submitted link
// "lands with the manager" via the identical, already-working mechanism —
// not a new manager_id/under_works relationship this department doesn't use.
const PRODUCT_POSTING_DEPARTMENT_TYPES_SQL = sqlDepartmentFamilyIn(
  "p.department_type",
  "product_posting",
);

// GET /api/product-posting/manager/links/summary?mode=qa|reject — one row
// per (task, tasker) with aggregate counts, matching the legacy "Links for
// QA" / "Rejected Links" tabs exactly: Company/Project/Tasker/Pending Qty
// (the manager's required-link target from task.notes)/status counts, with
// a "View Links" action that opens the full per-link list (see
// /manager/links/by-task/:taskId below).
router.get("/manager/links/summary", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        const mode = String(req.query.mode || "qa") === "reject" ? "reject" : "qa";
        const limit = Math.min(200, Math.max(10, Number(req.query.limit) || 50));
        // "Links for QA (Today)": only links submitted today (Pakistan time). The old DRM closed
        // on 8 Dec, so its links can never be from today and are left out of this tab (they also
        // cannot be sent to QA: their ids are not drm.task_files ids). Rejected Links keeps them.
        const legacyRows = mode === "reject" ? await fetchLegacyPpLinksSummary(mode, limit) : [];
        const TODAY_START_SQL = `((date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi') AT TIME ZONE current_setting('TimeZone'))`;

        // New-app-only rows (no legacy open assign): keep task_files path for tasks created after go-live.
        await ensureLinkQaColumns();
        const { rows } = await pool.query(`
            select t.id as "taskId", t.notes as "taskNotes",
                   p.id as "projectId", p.name as "projectName",
                   coalesce(c.company_name, p.name) as "companyName",
                   f.uploaded_by_user_id as "taskerId",
                   coalesce(u.full_name, u.name, u.username) as "taskerName",
                   count(*) filter (where f.qa_status = 'approved')::int as "approvedQty",
                   count(*) filter (where f.send_to_qa = false and f.qa_status is null
                                      ${mode === "qa" ? `and f.created_at >= ${TODAY_START_SQL}` : ""})::int as "unsentQty",
                   count(*) filter (where f.qa_status = 'rejected')::int as "rejectedQty"
              from drm.task_files f
              join drm.tasks t on t.id = f.task_id
              join drm.projects p on p.id = t.project_id
              left join drm.customers c on c.id = p.customer_id
              left join drm.users u on u.id = f.uploaded_by_user_id
             where ${PRODUCT_POSTING_DEPARTMENT_TYPES_SQL}
               and f.file_url is null and f.description is not null and f.description <> ''
               -- Projects migrated from the old DRM are included too: work done on them in the
               -- new app is stored in drm.task_files like any other project.
             group by t.id, t.notes, p.id, p.name, c.company_name, f.uploaded_by_user_id, u.full_name, u.name, u.username
             ${mode === "qa"
               ? `having count(*) filter (where f.send_to_qa = false and f.qa_status is null and f.created_at >= ${TODAY_START_SQL}) > 0`
               : `having count(*) filter (where f.qa_status = 'rejected') > 0`}
             order by max(f.created_at) desc
             limit $1
        `, [limit]);

        const modernMapped = rows.map((r) => {
            let requiredQty = 0;
            try { requiredQty = Number(JSON.parse(r.taskNotes || "{}")?.links) || 0; } catch { /* not JSON */ }
            return {
                taskId: r.taskId,
                projectId: r.projectId,
                projectName: r.projectName,
                companyName: r.companyName,
                taskerId: r.taskerId,
                taskerName: r.taskerName,
                requiredQty,
                approvedQty: r.approvedQty,
                unsentQty: r.unsentQty,
                rejectedQty: r.rejectedQty,
            };
        });
        const modernFiltered = mode === "reject"
            ? modernMapped.filter((r) => r.rejectedQty > 0)
            : modernMapped.filter((r) => r.unsentQty > 0);

        res.json({ success: true, data: [...legacyRows, ...modernFiltered] });
    } catch (error) {
        console.error("Error fetching links summary:", error);
        res.status(500).json({ error: "Failed to fetch links summary" });
    }
});

// Legacy webxl_task_links list for "View Links" on migrated PP rows.
router.get("/manager/links/by-legacy/:proId/:userId", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        const proId = String(req.params.proId || "").trim();
        const userId = String(req.params.userId || "").trim();
        if (!proId || !userId) return res.status(400).json({ error: "Invalid legacy link scope" });
        const mode = String(req.query.mode || "").toLowerCase();
        const rejectOnly = mode === "reject" || mode === "rejected";

        const { rows } = await pool.query(
            `
            SELECT coalesce(nullif(btrim(l.id), ''), l._legacy_pk::text) AS id,
                   coalesce(nullif(btrim(l.link), ''), nullif(btrim(l.detail), '')) AS link,
                   NULLIF(btrim(l.create_at), '')::timestamptz AS "createdAt",
                   coalesce(nullif(btrim(l.qa_com), ''), nullif(btrim(l.note), '')) AS "qaComment",
                   l.qa_reject_image AS "qaRejectImageUrl",
                   ${LEGACY_LINK_STATUS_SQL} AS status
              FROM legacy_archive.webxl_task_links l
             WHERE btrim(l.pro_id) = $1 AND btrim(l.user_id) = $2
               AND coalesce(nullif(btrim(l.link), ''), nullif(btrim(l.detail), '')) IS NOT NULL
               ${rejectOnly ? `AND ${LEGACY_LINK_IS_REJECTED_SQL}` : ""}
             ORDER BY l._legacy_pk::bigint ASC
             LIMIT 500
            `,
            [proId, userId],
        );
        res.json({ success: true, data: rows });
    } catch (error) {
        console.error("Error fetching legacy links:", error);
        res.status(500).json({ error: "Failed to fetch legacy links" });
    }
});

// GET /api/product-posting/manager/links/by-task/:taskId — every submitted
// link for one task (all statuses), for the "View Links" / "View Rejected
// Links" modal.
router.get("/manager/links/by-task/:taskId", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        const taskId = String(req.params.taskId || "");
        if (taskId.startsWith("legacy-links-")) {
            return res.status(400).json({
                error: "Use legacy link endpoint",
                message: "This row is from legacy data; open with legacy pro/user ids.",
            });
        }
        await ensureLinkQaColumns();
        const rejectOnly = ["reject", "rejected"].includes(String(req.query.mode || "").toLowerCase());
        const { rows } = await pool.query(`
            select f.id, f.description as link, f.send_to_qa as "sendToQa", f.qa_status as "qaStatus",
                   f.qa_comment as "qaComment", f.qa_reject_image_url as "qaRejectImageUrl",
                   f.created_at as "createdAt"
              from drm.task_files f
              join drm.tasks t on t.id = f.task_id
              join drm.projects p on p.id = t.project_id
             where f.task_id = $1
               and ${PRODUCT_POSTING_DEPARTMENT_TYPES_SQL}
               and f.file_url is null and f.description is not null and f.description <> ''
               ${rejectOnly ? `and lower(coalesce(f.qa_status, '')) = 'rejected'` : ""}
             order by f.created_at asc
        `, [req.params.taskId]);

        const norm = (v: string | null | undefined) => String(v ?? "").toLowerCase();
        const data = rows.map((r) => ({
            id: r.id,
            link: r.link,
            createdAt: r.createdAt,
            qaComment: r.qaComment,
            qaRejectImageUrl: r.qaRejectImageUrl,
            status:
                norm(r.qaStatus) === "approved"
                    ? "approved"
                    : norm(r.qaStatus) === "rejected"
                      ? "rejected"
                      : r.sendToQa
                        ? "pending_qa"
                        : "unsent",
        }));
        res.json({ success: true, data });
    } catch (error) {
        console.error("Error fetching links for task:", error);
        res.status(500).json({ error: "Failed to fetch links" });
    }
});

// POST /api/product-posting/manager/links/send-to-qa — { linkIds: string[] }
router.post("/manager/links/send-to-qa", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        if (!isProductPostingManagerRole(req)) return res.status(403).json({ error: "Only the Product Posting Manager can send links to QA." });
        await ensureLinkQaColumns();
        const linkIds = Array.isArray(req.body?.linkIds) ? req.body.linkIds.filter(Boolean) : [];
        if (linkIds.length === 0) return res.status(400).json({ error: "linkIds is required" });
        const result = await pool.query(
            `update drm.task_files set send_to_qa = true
               where id = any($1::uuid[]) and send_to_qa = false and qa_status is null
             returning id`,
            [linkIds],
        );
        invalidatePpLegacyCache("pp-links-summary");
        if (result.rowCount) {
            void notifyRoles(["qa_manager"], {
                actorId: req.user.userId,
                message: `${result.rowCount} Product Posting link(s) were sent to QA for review.`,
                module: "pms", entityType: "task_link", targetUrl: "/pms",
            });
        }
        res.json({ success: true, sent: result.rowCount });
    } catch (error) {
        console.error("Error sending links to QA:", error);
        res.status(500).json({ error: "Failed to send links to QA" });
    }
});

// POST /api/product-posting/manager/links/:id/resubmit — { link? } optionally
// corrects the link text, then resends it to QA (same as the legacy
// "Resubmit" action).
router.post("/manager/links/:id/resubmit", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        if (!isProductPostingManagerRole(req)) return res.status(403).json({ error: "Only the Product Posting Manager can resubmit a link." });
        await ensureLinkQaColumns();
        const newLink = typeof req.body?.link === "string" ? req.body.link.trim() : "";
        const result = await pool.query(
            `update drm.task_files
                set description = coalesce(nullif($2, ''), description),
                    send_to_qa = true, qa_status = null, qa_reviewed_at = null, qa_reviewed_by = null
              where id = $1 and qa_status = 'rejected'
             returning id`,
            [req.params.id, newLink],
        );
        if (result.rowCount === 0) return res.status(404).json({ error: "Rejected link not found" });
        // The QA comment + proof image stay on the row and in drm.task_file_qa_history.
        void logTaskFileQaHistory([req.params.id], "resubmitted", getUserId(req));
        invalidatePpLegacyCache("pp-links-summary");
        void notifyRoles(["qa_manager"], {
            actorId: req.user.userId,
            message: "A rejected Product Posting link was corrected and resubmitted to QA.",
            module: "pms", entityType: "task_link", entityId: String(req.params.id), targetUrl: "/pms",
        });
        res.json({ success: true });
    } catch (error) {
        console.error("Error resubmitting link:", error);
        res.status(500).json({ error: "Failed to resubmit link" });
    }
});

// ---------------------------------------------------------------------------
// PP Manager "QA Changing" tab — new-flow Product Posting tasks with at least
// one link QA rejected. Each row carries the rejected links (comment + proof
// image) and the manager can either reassign the task to the executive or
// submit the rejected links to QA again. Old-DRM rows are not included here
// (legacy_archive is read-only); they stay in the "Rejected Links" tab.
// ---------------------------------------------------------------------------
router.get("/manager/qa-changing", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        await ensureLinkQaColumns();
        const { rows } = await pool.query(`
            select t.id::text as "taskId", t.status::text as "taskStatus",
                   p.id::text as "projectId", p.name as "projectName",
                   coalesce(c.company_name, inv.company_name, p.name) as "companyName",
                   t.assigned_to_user_id::text as "assigneeId",
                   coalesce(u.full_name, u.name, u.username) as "assigneeName",
                   count(*)::int as "totalLinks",
                   count(*) filter (where f.qa_status = 'rejected')::int as "rejectedQty",
                   count(*) filter (where f.qa_status = 'approved')::int as "approvedQty",
                   max(f.qa_reviewed_at) filter (where f.qa_status = 'rejected') as "changedAt",
                   coalesce(json_agg(json_build_object(
                        'id', f.id, 'link', f.description, 'comment', f.qa_comment,
                        'imageUrl', f.qa_reject_image_url, 'reviewedAt', f.qa_reviewed_at,
                        'history', (
                            select coalesce(json_agg(json_build_object(
                                       'action', h.action, 'comment', h.comment, 'imageUrl', h.image_url,
                                       'link', h.link, 'at', h.acted_at,
                                       'by', coalesce(hu.full_name, hu.name, hu.username)
                                   ) order by h.acted_at desc), '[]'::json)
                              from drm.task_file_qa_history h
                              left join drm.users hu on hu.id = h.acted_by
                             where h.task_file_id = f.id
                        )
                   ) order by f.qa_reviewed_at desc) filter (where f.qa_status = 'rejected'), '[]'::json) as "rejectedLinks"
              from drm.task_files f
              join drm.tasks t on t.id = f.task_id
              join drm.projects p on p.id = t.project_id
              left join drm.customers c on c.id = p.customer_id
              left join drm.product_posting_invoices inv on inv.id = p.invoice_id
              left join drm.users u on u.id = t.assigned_to_user_id
             where ${PRODUCT_POSTING_DEPARTMENT_TYPES_SQL}
               and coalesce(t.is_deleted, false) = false
               and f.file_url is null and coalesce(f.description, '') <> ''
             group by t.id, t.status, p.id, p.name, c.company_name, inv.company_name, u.full_name, u.name, u.username
            having count(*) filter (where f.qa_status = 'rejected') > 0
             order by max(f.qa_reviewed_at) filter (where f.qa_status = 'rejected') desc nulls last
             limit 500
        `);
        // Old DRM: PP assignments QA sent back (mng_status = changing) that are still
        // unresolved — only the executive's LATEST assignment on that project, the
        // project never closed (fy_status = 1), and not already moved into the new flow.
        const legacyRows = await withPpLegacyCache("pp-manager-qa-changing-legacy", 10 * 60_000, async () => {
          // Hard cap: this scans legacy_archive — never let it hold locks for minutes.
          const client = await pool.connect();
          try {
            await client.query("BEGIN");
            await client.query("SET LOCAL statement_timeout = '15s'");
            const r = await client.query(`
                with latest as materialized (
                    select btrim(pro_id) as pro_id, btrim(user_id) as user_id,
                           max(_legacy_pk::bigint) as maxpk
                      from legacy_archive.webxl_task_assign
                     where _legacy_pk ~ '^[0-9]+$'
                     group by 1, 2
                ),
                closed as materialized (
                    select distinct btrim(pro_id) as pro_id
                      from legacy_archive.webxl_task_assign
                     where btrim(coalesce(fy_status, '')) = '1'
                ),
                -- small candidate set first (a few hundred rows), joins after — the planner
                -- otherwise nested-loops migration_legacy_ids per row and runs for minutes.
                cand as materialized (
                    select a._legacy_pk, btrim(a.pro_id) as pro_id, btrim(a.user_id) as user_id,
                           a.qa_com, a.after_qa_changing, a.qa_date, a.last_update
                      from legacy_archive.webxl_task_assign a
                      join latest l on l.pro_id = btrim(a.pro_id) and l.user_id = btrim(a.user_id)
                     where a._legacy_pk ~ '^[0-9]+$'
                       and l.maxpk = a._legacy_pk::bigint
                       and lower(btrim(coalesce(a.mng_status, ''))) in ('changing', 'change')
                       and btrim(coalesce(a.fy_status, '')) <> '1'
                       and btrim(coalesce(a.qa_status, '')) <> '1'
                       and btrim(a.pro_id) not in (select pro_id from closed)
                ),
                pmap as materialized (
                    select btrim(legacy_id) as pro_id, modern_id
                      from migration_meta.migration_legacy_ids
                     where modern_table = 'projects'
                       and btrim(legacy_id) in (select pro_id from cand)
                ),
                umap as materialized (
                    select legacy_id, modern_id
                      from migration_meta.migration_legacy_ids
                     where legacy_table = 'webxl_user'
                       and legacy_id in (select user_id from cand)
                )
                select ('legacy-assign-' || a._legacy_pk)::text as "taskId",
                       'legacy'::text as "taskStatus",
                       p.id::text as "projectId", p.name as "projectName",
                       coalesce(c.company_name, p.name) as "companyName",
                       null::text as "assigneeId",
                       coalesce(u.full_name, u.name, u.username, wu.name) as "assigneeName",
                       nullif(trim(coalesce(a.qa_com, a.after_qa_changing, '')), '') as "qaComment",
                       coalesce(
                           case when btrim(a.qa_date) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' and btrim(a.qa_date) not like '0000-%' then btrim(a.qa_date)::timestamptz end,
                           case when btrim(a.last_update) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' and btrim(a.last_update) not like '0000-%' then btrim(a.last_update)::timestamptz end
                       ) as "changedAt"
                  from cand a
                  join pmap pm on pm.pro_id = a.pro_id
                  join drm.projects p on p.id = pm.modern_id::uuid
                  left join drm.customers c on c.id = p.customer_id
                  left join umap um on um.legacy_id = a.user_id
                  left join drm.users u on u.id = um.modern_id::uuid
                  left join legacy_archive.webxl_user wu on wu.user_id = a.user_id
                 where coalesce(p.is_deleted, false) = false
                   and ${PRODUCT_POSTING_DEPARTMENT_TYPES_SQL}
                   and not exists (
                       select 1 from drm.legacy_task_reviews r
                        where r.legacy_assign_id = a._legacy_pk::text
                   )
                 order by "changedAt" desc nulls last
                 limit 1000
            `);
            await client.query("COMMIT");
            // Last 6 months only — older changing rows are stale.
            const cutoff = Date.now() - 183 * 24 * 60 * 60 * 1000;
            return r.rows.filter((x: any) => x.changedAt && new Date(x.changedAt).getTime() >= cutoff);
          } catch (legacyErr) {
            await client.query("ROLLBACK").catch(() => {});
            console.error("[pp] legacy QA changing skipped:", (legacyErr as any)?.message || legacyErr);
            return [] as any[];
          } finally {
            client.release();
          }
        });
        const legacyMapped = legacyRows.map((r: any) => ({
            ...r,
            isLegacy: true,
            totalLinks: null,
            rejectedQty: null,
            rejectedLinks: r.qaComment
                ? [{ id: r.taskId, comment: r.qaComment, imageUrl: null, reviewedAt: r.changedAt, history: [] }]
                : [],
        }));

        const all = [...rows, ...legacyMapped];
        res.json({ success: true, data: all, total: all.length });
    } catch (error) {
        console.error("Error fetching PP QA changing:", error);
        res.status(500).json({ error: "Failed to fetch QA changing projects" });
    }
});

// POST /api/product-posting/manager/tasks/:id/reassign-executive — send a QA
// rejected task back to its executive (status ToDo) to fix the links.
router.post("/manager/tasks/:id/reassign-executive", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        if (!isProductPostingManagerRole(req)) return res.status(403).json({ error: "Only the Product Posting Manager can reassign." });
        const note = typeof req.body?.note === "string" ? req.body.note.trim() : "";
        const cur = await pool.query(
            `select id, status::text as status, assigned_to_user_id from drm.tasks where id::text = $1 and coalesce(is_deleted, false) = false`,
            [req.params.id],
        );
        if (!cur.rows[0]) return res.status(404).json({ error: "Task not found" });
        const task = cur.rows[0];
        if (task.status === "ToDo" || task.status === "InProgress") {
            return res.json({ success: true, alreadyWithExecutive: true });
        }
        await pool.query(
            `update drm.tasks set status = 'ToDo', sent_to_qa_at = null, updated_at = now() where id = $1`,
            [task.id],
        );
        await pool.query(
            `insert into drm.task_status_history (task_id, user_id, from_status, to_status, notes)
             values ($1, $2, $3::drm.task_status, 'ToDo', $4)`,
            [task.id, getUserId(req), task.status, JSON.stringify({ reason: note || "QA changes — reassigned to executive by PP Manager", managerReassign: true })],
        );
        if (task.assigned_to_user_id) {
            void notifyUserIds([task.assigned_to_user_id], {
                actorId: req.user.userId, type: "WARNING",
                message: `QA rejected some of your links. The task was reassigned to you — please fix them.${note ? " Note: " + note : ""}`,
                module: "pms", entityType: "task", entityId: String(task.id), targetUrl: "/pms",
            });
        }
        invalidatePpLegacyCache("pp-links-summary");
        res.json({ success: true });
    } catch (error) {
        console.error("Error reassigning PP task:", error);
        res.status(500).json({ error: "Failed to reassign task" });
    }
});

// POST /api/product-posting/manager/tasks/:id/resubmit-qa — send every
// rejected link of the task back to QA again.
router.post("/manager/tasks/:id/resubmit-qa", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        if (!isProductPostingManagerRole(req)) return res.status(403).json({ error: "Only the Product Posting Manager can submit to QA." });
        await ensureLinkQaColumns();
        const result = await pool.query(
            `update drm.task_files
                set send_to_qa = true, qa_status = null, qa_reviewed_at = null, qa_reviewed_by = null
              where task_id::text = $1 and qa_status = 'rejected'
             returning id`,
            [req.params.id],
        );
        if (result.rowCount === 0) return res.status(404).json({ error: "No rejected links on this task" });
        // QA comments + proof images are kept (row + drm.task_file_qa_history), never wiped.
        void logTaskFileQaHistory(result.rows.map((r: any) => String(r.id)), "resubmitted", getUserId(req));
        invalidatePpLegacyCache("pp-links-summary");
        void notifyRoles(["qa_manager"], {
            actorId: req.user.userId,
            message: `${result.rowCount} corrected Product Posting link(s) were resubmitted to QA.`,
            module: "pms", entityType: "task", entityId: String(req.params.id), targetUrl: "/pms",
        });
        res.json({ success: true, resubmitted: result.rowCount });
    } catch (error) {
        console.error("Error resubmitting PP task to QA:", error);
        res.status(500).json({ error: "Failed to resubmit to QA" });
    }
});

// Helper to get userId from req (if not present, fallback for safe typing)
function getUserId(req: any): string {
    return req.user?.userId || req.user?.id || "";
}

// Maps a product_posting_invoices.invoice_type value to its matching
// /drm/attributes "Service for Quotation" catalog entry (drm.services.name),
// so project creation can look up the real, admin-configured project_department.
const INVOICE_TYPE_TO_SERVICE_NAME: Record<string, string> = {
    LISTING_PAGE: 'Listing Page',
    MINIWEBSITE: 'Alibaba Minisite',
    PRODUCT_POSTING: 'Alibaba Product Posting',
};

// GET /api/product-posting-invoices - List product posting invoices
router.get("/", async (req: any, res: any) => {
    try {
        const userId = getUserId(req);
        const role = String(req.user?.activeRoleId || req.user?.roleId || "").toLowerCase();
        
        let query = `SELECT p.id, p.customer_id as "customerId", p.invoice_number as "invoiceNumber",
                    p.invoice_type as "invoiceType", p.project_name as "projectName",
                    p.company_name as "companyName", p.sales_exec_id as "salesExecId",
                    COALESCE(u.name, u.username) as "personName", p.amount,
                    p.status, p.created_at as "createdAt",
                    p.auto_generated as "autoGenerated", p.payment_method as "paymentMethod",
                    p.gm_id as "gmId", gm.approval_status as "gmApprovalStatus",
                    (gm.approval_status = 'approved'
                     OR ((coalesce(gm.is_partial_payment, 0) <> 0 OR coalesce(gm.is_loan, 0) <> 0)
                         AND gm.approval_status = 'pending_managers'
                         AND lower(coalesce(gm.hod_status, '')) = 'approved')) as "gmOk",
                    c.email as "customerEmail", c.phone as "customerPhone", c.address as "customerAddress"
             FROM drm.product_posting_invoices p
             LEFT JOIN drm.users u ON u.id = p.sales_exec_id
             LEFT JOIN drm.gm_entries gm ON gm.id::text = p.gm_id
             LEFT JOIN drm.customers c ON c.id = p.customer_id`;
             
        let params = [];
        // Cancelled / removed invoices (soft-deleted) are not listed.
        query += ` WHERE coalesce(p.is_deleted, false) = false`;
        if (role === 'sales_executive') {
            query += ` AND p.sales_exec_id = $1`;
            params.push(userId);
        }
        
        query += ` ORDER BY p.created_at DESC`;

        const { rows } = await pool.query(query, params);
        return res.json({ success: true, data: rows });
    } catch (error) {
        console.error("Error fetching product posting invoices:", error);
        return res.status(500).json({ error: "Failed to fetch invoices" });
    }
});

// POST /api/product-posting-invoices - Create new manual product posting invoice
router.post("/", async (req: any, res: any) => {
    try {
        const { companyName, invoiceType, customerId, amount, paymentMethod } = req.body;
        const userId = getUserId(req);
        const { rows } = await pool.query(
            `INSERT INTO drm.product_posting_invoices (
                invoice_number, amount, sales_exec_id, customer_id, project_name,
                company_name, status, invoice_type, auto_generated, payment_method, generated_by, generated_at
             ) VALUES (
                'INV-' || LPAD(nextval('drm.global_invoice_number_seq')::text, 5, '0'),
                $1, $2, $3, $4, $5, 'PENDING_HOD', $4, false, $6, $2, now()
             ) RETURNING *`,
            [amount || 0, userId, customerId || null, invoiceType || 'Product Posting', companyName || '', paymentMethod || null]
        );
        if (rows[0]) {
            void notifyHodsOfSubmission({
                actorId: userId,
                what: `invoice ${rows[0].invoice_number || ""}`.trim(),
                company: rows[0].company_name,
                module: "invoice-workflow",
                entityType: "invoice",
                entityId: String(rows[0].id),
            });
        }
        return res.json(rows[0]);
    } catch (error) {
        console.error("Error creating product posting invoice:", error);
        return res.status(500).json({ error: "Failed to create invoice" });
    }
});

// PATCH /api/product-posting-invoices/:id - Update invoice details (e.g. from Action Modal)
router.patch("/:id", async (req: any, res: any) => {
    try {
        const { id } = req.params;
        const { amount, paymentMethod } = req.body;
        
        let updates = [];
        let params = [];
        let paramIdx = 1;
        
        if (amount !== undefined) {
            updates.push(`amount = $${paramIdx++}`);
            params.push(amount);
        }
        if (paymentMethod !== undefined) {
            updates.push(`payment_method = $${paramIdx++}`);
            params.push(paymentMethod);
        }
        
        if (updates.length === 0) return res.json({ success: true });
        
        params.push(id);
        const { rows } = await pool.query(
            `UPDATE drm.product_posting_invoices SET ${updates.join(', ')} WHERE id = $${paramIdx} RETURNING *`,
            params
        );
        return res.json({ success: true, data: rows[0] });
    } catch (error) {
        console.error("Error updating invoice:", error);
        return res.status(500).json({ error: "Failed to update invoice" });
    }
});

// POST /api/product-posting-invoices/:id/hod-approve - Approve by HOD
router.post("/:id/hod-approve", async (req: any, res: any) => {
    try {
        const { id } = req.params;
        const userId = getUserId(req);

        // HOD approval requires the invoice to be free (amount = 0)
        const checkRes = await pool.query(`SELECT amount, sales_exec_id, company_name FROM drm.product_posting_invoices WHERE id = $1`, [id]);
        if (!checkRes.rows.length) return res.status(404).json({ error: "Invoice not found" });

        if (Number(checkRes.rows[0].amount) > 0) {
            return res.status(400).json({ error: "Invoice must be marked as Free before HOD can approve." });
        }

        const { rows } = await pool.query(
            `UPDATE drm.product_posting_invoices
             SET status = 'PENDING_ACCOUNT', hod_approved_by = $2, hod_approved_at = NOW()
             WHERE id = $1 RETURNING *`,
            [id, userId || null]
        );

        if (rows[0]?.sales_exec_id) {
            void notifyUserIds([rows[0].sales_exec_id], {
                actorId: userId || null,
                type: "SUCCESS",
                message: `Your product posting invoice for ${rows[0].company_name || "the company"} was approved by HOD and sent to Accounts.`,
                module: "product_posting", entityType: "product_posting_invoice", entityId: String(id),
                targetUrl: "/product-posting/invoices",
            });
        }
        return res.json({ success: true, data: rows[0] });
    } catch (error) {
        console.error("Error in hod-approve:", error);
        return res.status(500).json({ error: "Failed to approve" });
    }
});

// POST /api/product-posting-invoices/:id/hod-reject - Reject by HOD
router.post("/:id/hod-reject", async (req: any, res: any) => {
    try {
        const { id } = req.params;
        const { reason } = req.body;
        const userId = getUserId(req);
        const { rows } = await pool.query(
            `UPDATE drm.product_posting_invoices
             SET status = 'REJECTED_HOD', rejected_by = $2, rejected_at = NOW(), rejection_reason = $3
             WHERE id = $1 RETURNING *`,
            [id, userId || null, reason || null]
        );
        
        // Notify sales executive
        if (rows[0] && rows[0].sales_exec_id) {
            await NotificationService.notify({
                userId: rows[0].sales_exec_id,
                message: `Your product posting invoice for ${rows[0].company_name} was rejected by HOD. Reason: ${reason || 'N/A'}`,
                type: "ERROR",
                targetUrl: "/product-posting/invoices"
            }).catch((e: any) => console.error("Notification failed", e));
        }
        
        return res.json({ success: true, data: rows[0] });
    } catch (error) {
        console.error("Error in hod-reject:", error);
        return res.status(500).json({ error: "Failed to reject" });
    }
});

// POST /api/product-posting-invoices/:id/account-approve - Approve by Account Manager
router.post("/:id/account-approve", async (req: any, res: any) => {
    try {
        const { id } = req.params;
        const userId = getUserId(req);

        const gateRes = await pool.query(
            `SELECT p.gm_id AS "gmId", gm.approval_status AS "gmApprovalStatus",
                    CASE WHEN gm.approval_status = 'approved' THEN true
                         -- Partial / Loan GM: Accounts approves the GM only after all installments,
                         -- but its invoices may be approved once the HOD has approved the GM.
                         WHEN (coalesce(gm.is_partial_payment, 0) <> 0 OR coalesce(gm.is_loan, 0) <> 0)
                          AND gm.approval_status = 'pending_managers'
                          AND lower(coalesce(gm.hod_status, '')) = 'approved' THEN true
                         ELSE false END AS "gmOk"
             FROM drm.product_posting_invoices p
             LEFT JOIN drm.gm_entries gm ON gm.id::text = p.gm_id
             WHERE p.id = $1`,
            [id]
        );
        if (!gateRes.rows.length) return res.status(404).json({ error: "Invoice not found" });
        const { gmId, gmOk } = gateRes.rows[0];
        // Partial / Loan GM: HOD-approved is enough to approve its invoices.
        if (gmId && gmOk !== true) {
            return res.status(400).json({
                error: "This invoice's GM entry has not been approved by the Account Manager yet. Approve the GM itself before approving this invoice."
            });
        }

        const { rows } = await pool.query(
            `UPDATE drm.product_posting_invoices
             SET status = 'APPROVED', accounts_approved_by = $2, accounts_approved_at = NOW()
             WHERE id = $1 RETURNING *`,
            [id, userId || null]
        );

        // Generate project for the invoice automatically on Account Approval
        if (rows[0]) {
            const invoice = rows[0];
            try {
                // Fallback guess, used only if the catalog lookup below finds nothing.
                let deptType = 'PRODUCT_POSTING';
                if (/minisite|miniwebsite|listing/i.test(String(invoice.invoice_type || ''))) {
                    deptType = 'DND';
                }
                // Real source of truth: the "Project Department" configured for this
                // service on the /drm/attributes catalog (drm.services.project_department).
                const catalogServiceName = invoice.invoice_type
                    ? INVOICE_TYPE_TO_SERVICE_NAME[String(invoice.invoice_type).toUpperCase()]
                    : null;
                if (catalogServiceName) {
                    const svcRes = await pool.query(
                        `SELECT project_department FROM (SELECT name, project_department FROM drm.services
                          UNION ALL SELECT name, project_department FROM drm.service_subservices) x
                      WHERE x.name = $1 AND x.project_department IS NOT NULL LIMIT 1`,
                        [catalogServiceName]
                    );
                    if (svcRes.rows[0]?.project_department) {
                        // Attributes saves a department CODE (e.g. "LEGACY-9" = Product Posting);
                        // projects.department_type expects PRODUCT_POSTING / DND, so map by name.
                        const raw = String(svcRes.rows[0].project_department);
                        const nameRes = await pool.query(
                            `SELECT name FROM drm.departments WHERE code = $1 LIMIT 1`, [raw]);
                        const deptName = String(nameRes.rows[0]?.name ?? raw).toLowerCase();
                        if (deptName.includes('posting')) deptType = 'PRODUCT_POSTING';
                        else if (/d\s*&\s*d|dnd/.test(deptName)) deptType = 'DND';
                        else if (!nameRes.rows[0]) deptType = raw;
                    }
                }

                const newProj = await pool.query(
                    `INSERT INTO drm.projects (
                        invoice_id, name, customer_id, owner_user_id, status, department_type, invoice_type, created_at, updated_at
                    ) VALUES (
                        $1, $2, $3, $4, 'Active', $5, $6, now(), now()
                    ) RETURNING id`,
                    [
                        invoice.id,
                        invoice.project_name || invoice.invoice_type || 'Product Posting',
                        invoice.customer_id,
                        invoice.sales_exec_id,
                        deptType,
                        invoice.invoice_type
                    ]
                );
                
                void notifyProjectCreated(newProj.rows[0]?.id, userId || null);

                // Notify sales executive
                if (invoice.sales_exec_id) {
                    await NotificationService.notify({
                        userId: invoice.sales_exec_id,
                        message: `Your product posting invoice for ${invoice.company_name} was approved by Accounts. Project has been generated!`,
                        type: "SUCCESS",
                        targetUrl: "/pms"
                    }).catch((e: any) => console.error("Notification failed", e));
                }
            } catch (err) {
                console.error("Failed to generate project during account approval:", err);
            }
        }
        
        return res.json({ success: true, data: rows[0] });
    } catch (error) {
        console.error("Error in account-approve:", error);
        return res.status(500).json({ error: "Failed to approve" });
    }
});

// POST /api/product-posting-invoices/:id/account-reject - Reject by Account Manager
router.post("/:id/account-reject", async (req: any, res: any) => {
    try {
        const { id } = req.params;
        const { reason } = req.body;
        const userId = getUserId(req);
        const { rows } = await pool.query(
            `UPDATE drm.product_posting_invoices
             SET status = 'REJECTED_ACCOUNT', rejected_by = $2, rejected_at = NOW(), rejection_reason = $3
             WHERE id = $1 RETURNING *`,
            [id, userId || null, reason || null]
        );
        
        // Notify sales executive
        if (rows[0] && rows[0].sales_exec_id) {
            await NotificationService.notify({
                userId: rows[0].sales_exec_id,
                message: `Your product posting invoice for ${rows[0].company_name} was rejected by Accounts. Reason: ${reason || 'N/A'}`,
                type: "ERROR",
                targetUrl: "/product-posting/invoices"
            }).catch((e: any) => console.error("Notification failed", e));
        }
        
        return res.json({ success: true, data: rows[0] });
    } catch (error) {
        console.error("Error in account-reject:", error);
        return res.status(500).json({ error: "Failed to reject" });
    }
});

// POST /api/product-posting-invoices/:id/mark-free - Mark an invoice as Free
router.post("/:id/mark-free", async (req: any, res: any) => {
    try {
        const { id } = req.params;
        const { rows } = await pool.query(
            `UPDATE drm.product_posting_invoices SET amount = 0, payment_method = 'Free' WHERE id = $1 RETURNING *`,
            [id]
        );
        return res.json({ success: true, data: rows[0] });
    } catch (error) {
        console.error("Error in mark-free:", error);
        return res.status(500).json({ error: "Failed to mark as free" });
    }
});

// POST /api/product-posting-invoices/:id/generate-project - Idempotent project generation
router.post("/:id/generate-project", async (req: any, res: any) => {
    try {
        const { id } = req.params;
        
        // Check if project already exists
        const projRes = await pool.query(`SELECT id FROM drm.projects WHERE invoice_id = $1`, [id]);
        if (projRes.rows.length > 0) {
            return res.json({ success: true, data: { status: 'Active', held: false, linked: true, created: false }});
        }
        
        const invRes = await pool.query(`SELECT * FROM drm.product_posting_invoices WHERE id = $1`, [id]);
        if (!invRes.rows.length) return res.status(404).json({ error: "Invoice not found" });
        const invoice = invRes.rows[0];
        
        // Fallback guess, used only if the catalog lookup below finds nothing.
        let deptType = 'PRODUCT_POSTING';
        if (/minisite|miniwebsite|listing/i.test(String(invoice.invoice_type || ''))) {
            deptType = 'DND';
        }
        // Real source of truth: the "Project Department" configured for this
        // service on the /drm/attributes catalog (drm.services.project_department).
        const genCatalogServiceName = invoice.invoice_type
            ? INVOICE_TYPE_TO_SERVICE_NAME[String(invoice.invoice_type).toUpperCase()]
            : null;
        if (genCatalogServiceName) {
            const svcRes = await pool.query(
                `SELECT project_department FROM (SELECT name, project_department FROM drm.services
                          UNION ALL SELECT name, project_department FROM drm.service_subservices) x
                      WHERE x.name = $1 AND x.project_department IS NOT NULL LIMIT 1`,
                [genCatalogServiceName]
            );
            if (svcRes.rows[0]?.project_department) {
                deptType = svcRes.rows[0].project_department;
            }
        }

        const newProj = await pool.query(
            `INSERT INTO drm.projects (
                invoice_id, name, customer_id, owner_user_id, status, department_type, invoice_type, created_at, updated_at
            ) VALUES (
                $1, $2, $3, $4, 'Active', $5, $6, now(), now()
            ) RETURNING id`,
            [
                invoice.id,
                invoice.project_name || invoice.invoice_type || 'Product Posting',
                invoice.customer_id,
                invoice.sales_exec_id,
                deptType,
                invoice.invoice_type
            ]
        );
        void notifyProjectCreated(newProj.rows[0]?.id, getUserId(req) || null);

        return res.json({ success: true, data: { status: 'Active', held: false, linked: true, created: true }});
    } catch (error) {
        console.error("Error in generate-project:", error);
        return res.status(500).json({ error: "Failed to generate project" });
    }
});

// POST /api/product-posting-invoices/:id/resubmit - Resubmit to HOD
router.post("/:id/resubmit", async (req: any, res: any) => {
    try {
        const { id } = req.params;
        const { rows } = await pool.query(
            `UPDATE drm.product_posting_invoices SET status = 'PENDING_HOD' WHERE id = $1 RETURNING *`,
            [id]
        );
        return res.json({ success: true, data: rows[0] });
    } catch (error) {
        console.error("Error in resubmit:", error);
        return res.status(500).json({ error: "Failed to resubmit" });
    }
});

// GET /api/product-posting/manager/project-stats
router.get("/manager/project-stats", async (req: any, res: any) => {
    try {
        const { rows } = await pool.query(`
            SELECT
                COUNT(*)::integer as total,
                SUM(CASE WHEN p.status = 'Active' THEN 1 ELSE 0 END)::integer as pending,
                SUM(CASE WHEN p.status = 'Completed' THEN 1 ELSE 0 END)::integer as complete,
                SUM(CASE WHEN p.status = 'OnHold' THEN 1 ELSE 0 END)::integer as free
            FROM drm.projects p
            WHERE ${PRODUCT_POSTING_DEPARTMENT_TYPES_SQL}
        `);
        return res.json(rows[0] || { total: 0, pending: 0, complete: 0, free: 0 });
    } catch (error) {
        console.error("Error fetching project stats:", error);
        return res.status(500).json({ error: "Failed to fetch stats" });
    }
});

// GET /api/product-posting/manager/daily-submissions
router.get("/manager/daily-submissions", async (req: any, res: any) => {
    try {
        const { rows } = await pool.query(`
            SELECT 
                u.name, 
                COUNT(*)::integer as submitted_count, 
                MAX(w.executive_submitted_at) as last_submitted_at,
                (
                    SELECT p.name 
                    FROM drm.projects p 
                    JOIN drm.product_posting_workflows w2 ON w2.project_id = p.id
                    WHERE w2.executive_user_id = w.executive_user_id 
                    ORDER BY w2.executive_submitted_at DESC LIMIT 1
                ) as last_task_title
            FROM drm.product_posting_workflows w
            JOIN drm.users u ON u.id = w.executive_user_id
            JOIN drm.projects p ON p.id = w.project_id
            WHERE w.executive_submitted_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')
              AND ${PRODUCT_POSTING_DEPARTMENT_TYPES_SQL}
            GROUP BY u.name, w.executive_user_id
        `);
        return res.json({ success: true, data: rows });
    } catch (error) {
        console.error("Error fetching daily submissions:", error);
        return res.status(500).json({ error: "Failed to fetch daily submissions" });
    }
});

type PpQueueInvoiceInfo = { createdAt: string | null; invoiceNumber: string | null; invoiceDate: string | null; productQty: number | null; salesPerson: string | null };

const PP_PENDING_PHASES = new Set(["PENDING_PROJECT", "PROJECT_CREATED", "DATA_VERIFY", "VERIFICATION_PENDING", "VERIFICATION_REVIEW", ""]);

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Per project: its creation date, and the invoice it was made from with the product quantity.
 * New projects use their own product_posting_invoices row. Old-DRM projects have no invoice id, so
 * (as in old DRM) the invoice is the latest one of the same company whose item is the project's
 * service, created before the project. A qty above 1 is the product count. Otherwise old posting
 * invoices keep the count in the detail ("product posting 300 per month") with qty 1, so that number
 * wins over unit_price x qty. The detail text is often a stale template ("200 per month" on a
 * qty-500 invoice), so it must never override a real qty.
 * legacy_archive is read only.
 */
async function fetchPpQueueInvoiceInfo(projectIds: string[]): Promise<Map<string, PpQueueInvoiceInfo>> {
    const ids = Array.from(new Set(projectIds.filter((id) => UUID_RX.test(id)))).sort();
    const out = new Map<string, PpQueueInvoiceInfo>();
    if (!ids.length) return out;
    const base = await pool.query(
        `SELECT DISTINCT ON (p.id) p.id::text AS id, p.created_at,
                (SELECT u.name FROM drm.users u WHERE u.id = p.created_by) AS sales_person,
                btrim(m.legacy_id) AS pro_id,
                coalesce(ppi.invoice_number, inv.invoice_number) AS invoice_number,
                coalesce(ppi.created_at, inv.created_at) AS inv_created,
                -- Invoice made in this app from a quotation (drm.invoices, linked by
                -- legacy_source_id): product count = quantity of its posting item(s). When a
                -- line has qty 1 the count was typed elsewhere (as in old DRM): the number in
                -- the detail ("product posting 300"), else unit price x qty ($1 per product,
                -- e.g. unit price 300 x 1 on INV-00009).
                (SELECT coalesce(
                          sum(x.cnt) FILTER (WHERE it->>'name' ILIKE '%posting%' OR it->>'productId' ILIKE '%posting%'),
                          max(x.cnt))::int
                   FROM jsonb_array_elements(CASE WHEN pg_input_is_valid(inv.items, 'jsonb') AND left(btrim(inv.items), 1) = '[' THEN inv.items::jsonb ELSE '[]'::jsonb END) it
                  CROSS JOIN LATERAL (
                    SELECT CASE
                             WHEN (it->>'quantity')::numeric > 1 THEN (it->>'quantity')::numeric
                             WHEN substring(coalesce(it->>'detail', '') from '(?i)posting\\s*([0-9]+)') IS NOT NULL
                               THEN substring(it->>'detail' from '(?i)posting\\s*([0-9]+)')::numeric
                             WHEN coalesce(it->>'unitPrice', '') ~ '^[0-9]+([.][0-9]+)?$'
                                  AND round((it->>'unitPrice')::numeric * (it->>'quantity')::numeric) > 1
                               THEN round((it->>'unitPrice')::numeric * (it->>'quantity')::numeric)
                             ELSE (it->>'quantity')::numeric
                           END AS cnt
                  ) x
                  WHERE (it->>'quantity') ~ '^[0-9]+([.][0-9]+)?$') AS app_inv_qty
           FROM drm.projects p
           LEFT JOIN migration_meta.migration_legacy_ids m
             ON m.modern_table = 'projects' AND m.modern_id = p.id::text
           LEFT JOIN drm.product_posting_invoices ppi ON ppi.id = p.invoice_id
           LEFT JOIN drm.invoices inv
             ON ppi.id IS NULL AND coalesce(inv.is_deleted, false) = false
            AND inv.id = coalesce(p.legacy_source_id, p.invoice_id::text)
          WHERE p.id = ANY($1::uuid[])
          ORDER BY p.id, m.legacy_id`,
        [ids],
    );
    const proIds = Array.from(new Set(base.rows.map((r: any) => String(r.pro_id || "")).filter(Boolean))).sort();
    const legacy = proIds.length
        ? await withPpLegacyCache(`pp-queue-invoice:${proIds.join(",")}`, DEFAULT_TTL_MS, async () => {
            const { rows } = await pool.query(
                `WITH pr AS MATERIALIZED (
                   SELECT DISTINCT ON (btrim(cp.pro_id)) btrim(cp.pro_id) AS pro, btrim(cp.com_id) AS com,
                          lower(btrim(cp.project)) AS proj, btrim(cp.create_data) AS created
                     FROM legacy_archive.webxl_create_project cp
                    WHERE cp._source_table = 'webxl_create_project' AND btrim(cp.pro_id) = ANY($1::text[])
                    ORDER BY btrim(cp.pro_id), cp._legacy_pk::bigint DESC
                 ), inv AS MATERIALIZED (
                   SELECT btrim(i.com_id) AS com, btrim(i.invoice_id) AS invoice_id, btrim(i.create_date) AS inv_date,
                          lower(btrim(it.item)) AS item, it.detail, btrim(it.unit_price) AS unit_price, btrim(it.qty) AS qty
                     FROM legacy_archive.webxl_invoice i
                     JOIN legacy_archive.webxl_invoice_item it
                       ON btrim(it.invoice_id) = btrim(i.invoice_id) AND it._source_table = 'webxl_invoice_item'
                    WHERE i._source_table = 'webxl_invoice' AND btrim(i.com_id) IN (SELECT com FROM pr)
                 )
                 SELECT pr.pro, m.invoice_id, m.inv_date,
                        coalesce(
                          CASE WHEN m.qty ~ '^[0-9]+$' AND m.qty::int > 1 THEN m.qty::int END,
                          substring(m.detail from '(?i)posting\\s*([0-9]+)')::int,
                          CASE WHEN m.unit_price ~ '^[0-9]+([.][0-9]+)?$' AND m.qty ~ '^[0-9]+$'
                               THEN round(m.unit_price::numeric * m.qty::numeric)::int END,
                          CASE WHEN m.qty ~ '^[0-9]+$' THEN m.qty::int END
                        ) AS product_qty
                   FROM pr
                   LEFT JOIN LATERAL (
                     SELECT inv.* FROM inv
                      WHERE inv.com = pr.com AND inv.item = pr.proj
                      ORDER BY (inv.inv_date <= pr.created) DESC, inv.inv_date DESC
                      LIMIT 1
                   ) m ON true`,
                [proIds],
            );
            return rows;
        })
        : [];
    const byPro = new Map<string, any>(legacy.map((r: any) => [String(r.pro), r]));
    for (const r of base.rows as any[]) {
        const l = r.pro_id ? byPro.get(String(r.pro_id)) : undefined;
        out.set(String(r.id), {
            createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
            invoiceNumber: r.invoice_number || l?.invoice_id || null,
            invoiceDate: r.inv_created ? new Date(r.inv_created).toISOString() : (l?.inv_date || null),
            productQty: l?.product_qty != null ? Number(l.product_qty) : (r.app_inv_qty != null ? Number(r.app_inv_qty) : null),
            salesPerson: r.sales_person || null,
        });
    }
    return out;
}

// GET /api/product-posting/manager/queue
router.get("/manager/queue", async (req: any, res: any) => {
    try {
        const { rows } = await pool.query(`
            SELECT 
                w.id as workflow_id, w.current_phase as "currentPhase", w.task_id as "taskId",
                w.executive_submitted_at as "executiveSubmittedAt", w.updated_at as "updatedAt",
                w.overtime_requested_minutes as "overtimeRequestedMinutes",
                w.overtime_approved_minutes as "overtimeApprovedMinutes",
                w.overtime_reason as "overtimeReason",
                p.id as project_id, p.name as project_name, COALESCE(c.company_name, i.company_name) as company_name, COALESCE(
                    (
                      SELECT mli.legacy_id
                      FROM migration_meta.migration_legacy_ids mli
                      WHERE mli.modern_table = 'projects' AND mli.modern_id = p.id::text
                      LIMIT 1
                    ),
                    NULLIF(p.project_number, '')
                ) as project_number, p.department_type as department_type,
                i.project_name as invoice_project_name,
                p.created_at as project_created_at,
                (SELECT u.name FROM drm.users u WHERE u.id = p.created_by) as sales_person,
                ot.open_tasks, ot.due_at, ot.assignee_names,
                COALESCE((
                    SELECT json_agg(json_build_object('id', d.id, 'documentUrl', d.document_url))
                    FROM (
                      SELECT d2.id, d2.document_url
                        FROM drm.project_documents d2
                       WHERE d2.project_id = w.project_id
                       ORDER BY d2.created_at DESC NULLS LAST
                       LIMIT 3
                    ) d
                ), '[]'::json) as documents
            FROM drm.product_posting_workflows w
            JOIN drm.projects p ON p.id = w.project_id
            LEFT JOIN drm.customers c ON c.id = p.customer_id
            LEFT JOIN drm.product_posting_invoices i ON i.id = p.invoice_id
            LEFT JOIN LATERAL (
                SELECT count(*)::int AS open_tasks, min(t.due_date) AS due_at,
                       string_agg(DISTINCT u.name, ', ') AS assignee_names
                  FROM drm.tasks t
                  LEFT JOIN drm.users u ON u.id = t.assigned_to_user_id
                 WHERE t.project_id = p.id
                   AND coalesce(t.is_deleted, false) = false
                   -- Underprocess: executive still working, OR the task is done but
                   -- not all of its links have gone to QA yet. Once every link is
                   -- sent the whole project has moved to QA and leaves this tab.
                   AND (
                        t.status::text <> 'Completed'
                        OR EXISTS (
                            SELECT 1 FROM drm.task_files f
                             WHERE f.task_id = t.id
                               AND f.file_url IS NULL
                               AND coalesce(f.description, '') <> ''
                               AND coalesce(f.send_to_qa, false) = false
                               AND f.qa_status IS NULL
                        )
                   )
            ) ot ON true
            WHERE ${PRODUCT_POSTING_DEPARTMENT_TYPES_SQL}
            ORDER BY w.updated_at DESC
        `);

        // Format data to match frontend expectations
        const workflowData = rows.map(row => ({
            workflowId: row.workflow_id,
            currentPhase: row.currentPhase || "PENDING_PROJECT",
            phaseLabel: row.currentPhase ? row.currentPhase.replace(/_/g, ' ') : "PENDING PROJECT",
            taskId: row.taskId,
            executiveSubmittedAt: row.executiveSubmittedAt,
            updatedAt: row.updatedAt,
            overtimeRequestedMinutes: row.overtimeRequestedMinutes || 0,
            overtimeApprovedMinutes: row.overtimeApprovedMinutes || 0,
            overtimeReason: row.overtimeReason,
            overtimeExceededBy: 0, // Calculate this properly if needed based on duration
            documents: row.documents || [],
            invoiceProjectName: row.invoice_project_name,
            salesPerson: row.sales_person || null,
            openTasks: Number(row.open_tasks || 0),
            assigneeName: row.assignee_names || null,
            dueAt: row.due_at || null,
            project: {
                id: row.project_id,
                name: row.project_name,
                companyName: row.company_name,
                projectNumber: row.project_number,
                departmentType: row.department_type
            }
        }));

        const [legacyVerify, legacyAssigned, legacyApproved] = await Promise.all([
            fetchLegacyPpManagerVerificationQueue(),
            fetchLegacyPpManagerAssignedQueue(),
            fetchLegacyPpManagerApprovedQueue(),
        ]);
        const seenProjectIds = new Set(workflowData.map((d: any) => String(d.project.id)));
        const addLegacy = (list: any[]) => list.filter((d: any) => {
            const id = String(d.project.id);
            if (seenProjectIds.has(id)) return false;
            seenProjectIds.add(id);
            return true;
        });
        // Order matters: a project with open work is "assigned", not "approved".
        const merged: any[] = [
            ...workflowData,
            ...addLegacy(legacyVerify),
            ...addLegacy(legacyAssigned),
            ...addLegacy(legacyApproved),
        ];

        // Creation date, invoice number and product quantity for each row (best-effort).
        try {
            const info = await fetchPpQueueInvoiceInfo(merged.map((d: any) => String(d?.project?.id || "")));
            for (const d of merged as any[]) {
                const x = info.get(String(d?.project?.id || ""));
                if (!x) continue;
                d.projectCreatedAt = x.createdAt;
                d.invoiceNumber = x.invoiceNumber;
                d.invoiceDate = x.invoiceDate;
                d.productQty = x.productQty;
                if (!d.salesPerson) d.salesPerson = x.salesPerson;
            }
        } catch (infoErr) {
            console.error("PP manager queue invoice info failed (non-fatal):", infoErr);
        }

        // "Approved" = verified by the manager but NEVER assigned to anyone yet. A project that
        // ever had a task (new app drm.tasks, or old DRM webxl_task_assign) has left Approved and
        // lives in PMS from then on. Two set-based lookups (no per-row subqueries on legacy).
        const everAssigned = new Set<string>();
        try {
            const ids = merged.map((d: any) => String(d?.project?.id || "")).filter(Boolean);
            const proIds = Array.from(new Set(merged.map((d: any) => String(d?.project?.projectNumber || "").trim()).filter(Boolean)));
            const [modernT, legacyT] = await Promise.all([
                ids.length
                    ? pool.query(
                        `SELECT DISTINCT t.project_id::text AS id FROM drm.tasks t
                          WHERE t.project_id::text = ANY($1::text[]) AND coalesce(t.is_deleted, false) = false`,
                        [ids],
                    )
                    : Promise.resolve({ rows: [] as any[] }),
                proIds.length
                    ? pool.query(
                        `SELECT DISTINCT btrim(a.pro_id) AS pro_id FROM legacy_archive.webxl_task_assign a
                          WHERE a._source_table = 'webxl_task_assign' AND btrim(a.pro_id) = ANY($1::text[])`,
                        [proIds],
                    )
                    : Promise.resolve({ rows: [] as any[] }),
            ]);
            const legacyPro = new Set(legacyT.rows.map((r: any) => String(r.pro_id)));
            for (const r of modernT.rows) everAssigned.add(String(r.id));
            for (const d of merged as any[]) {
                const pn = String(d?.project?.projectNumber || "").trim();
                if (pn && legacyPro.has(pn)) everAssigned.add(String(d.project.id));
            }
        } catch (assignErr) {
            console.error("PP manager queue assigned lookup failed (non-fatal):", assignErr);
        }

        // Tabs: pending (sales submitted, manager not verified) / approved (verified, never assigned) /
        // assigned (open executive work). Delay = open work due within 3 days or already overdue.
        const delayCutoff = Date.now() + 3 * 24 * 60 * 60 * 1000;
        for (const d of merged) {
            const phase = String(d.currentPhase || "");
            const hasDocs = Array.isArray(d.documents) && d.documents.some((x: any) => x?.documentUrl);
            let bucket: "pending" | "approved" | "assigned" | null;
            if (phase === "LEGACY_VERIFY_DATA") bucket = "pending";
            else if (phase === "LEGACY_ASSIGNED") bucket = "assigned";
            else if (phase === "LEGACY_APPROVED") bucket = "approved";
            else if (Number(d.openTasks || 0) > 0) bucket = "assigned";
            // Rejected by the manager -> back with sales; leaves the manager's Pending tab and
            // comes back (PENDING_PROJECT) only when sales uploads the documents again.
            else if (phase === "RETURNED_FOR_CHANGE") bucket = null;
            else if (PP_PENDING_PHASES.has(phase)) bucket = hasDocs ? "pending" : null;
            else bucket = "approved";
            // Already assigned once (work done/closed) -> no longer "Approved"; it is in PMS now.
            if (bucket === "approved" && everAssigned.has(String(d?.project?.id || ""))) bucket = null;
            d.bucket = bucket;
            const due = d.dueAt ? new Date(d.dueAt).getTime() : NaN;
            d.isDelay = bucket === "assigned" && Number.isFinite(due) && due <= delayCutoff;
            const sortSrc = d.projectCreatedAt || d.updatedAt;
            d.sortAt = sortSrc ? new Date(sortSrc).toISOString() : null;
        }
        merged.sort((a: any, b: any) => String(b.sortAt || "").localeCompare(String(a.sortAt || "")));

        // Underprocess / Delay: per-project QA link counts (total / sent to QA / approved / rejected).
        try {
            const assignedRows = merged.filter((d: any) => d.bucket === "assigned");
            const modernIds = assignedRows.filter((d: any) => !d.legacyReadOnly).map((d: any) => String(d.project.id));
            const legacyPro = Array.from(new Set(
                assignedRows.filter((d: any) => d.legacyReadOnly)
                    .map((d: any) => String(d?.project?.projectNumber || "").trim()).filter(Boolean),
            )).sort();
            const [modernStats, legacyStats] = await Promise.all([
                modernIds.length
                    ? pool.query(
                        `select t.project_id::text as key,
                                count(*)::int as total,
                                count(*) filter (where coalesce(f.send_to_qa, false) = true or f.qa_status is not null)::int as sent,
                                count(*) filter (where f.qa_status = 'approved')::int as approved,
                                count(*) filter (where f.qa_status = 'rejected')::int as rejected
                           from drm.task_files f
                           join drm.tasks t on t.id = f.task_id
                          where t.project_id::text = any($1::text[])
                            and coalesce(t.is_deleted, false) = false
                            and f.file_url is null and coalesce(f.description, '') <> ''
                          group by t.project_id`,
                        [modernIds],
                    ).then((r) => r.rows)
                    : Promise.resolve([] as any[]),
                legacyPro.length
                    ? withPpLegacyCache(`pp-assigned-linkstats:${legacyPro.join(",")}`, DEFAULT_TTL_MS, async () =>
                        (await pool.query(
                            `select btrim(l.pro_id) as key,
                                    count(*)::int as total,
                                    count(*) filter (where (${LEGACY_LINK_STATUS_SQL}) in ('pending_qa', 'approved', 'rejected'))::int as sent,
                                    count(*) filter (where (${LEGACY_LINK_STATUS_SQL}) = 'approved')::int as approved,
                                    count(*) filter (where (${LEGACY_LINK_STATUS_SQL}) = 'rejected')::int as rejected
                               from legacy_archive.webxl_task_links l
                              where btrim(l.pro_id) = any($1::text[])
                                and coalesce(nullif(btrim(l.link), ''), nullif(btrim(l.detail), '')) is not null
                              group by btrim(l.pro_id)`,
                            [legacyPro],
                        )).rows)
                    : Promise.resolve([] as any[]),
            ]);
            const mMap = new Map(modernStats.map((r: any) => [String(r.key), r]));
            const lMap = new Map(legacyStats.map((r: any) => [String(r.key), r]));
            for (const d of assignedRows as any[]) {
                const r: any = d.legacyReadOnly
                    ? lMap.get(String(d?.project?.projectNumber || "").trim())
                    : mMap.get(String(d.project.id));
                d.linkStats = {
                    total: Number(r?.total || 0),
                    sent: Number(r?.sent || 0),
                    approved: Number(r?.approved || 0),
                    rejected: Number(r?.rejected || 0),
                };
            }
        } catch (statsErr) {
            console.error("PP manager queue link stats failed (non-fatal):", statsErr);
        }

        return res.json({ success: true, data: merged });
    } catch (error) {
        console.error("Error fetching manager queue:", error);
        return res.status(500).json({ error: "Failed to fetch manager queue" });
    }
});

// POST /api/product-posting/projects/:id/assign-task — { assigneeId, title,
// description?, links?, dueDate?, assignedDurationMinutes? }
// This route never existed (confirmed via grep -- only referenced in
// comments and a forward-looking UAT spec that was never wired up), so every
// "Assign Task" click here, on dd-manager-dashboard.tsx, and on
// product-posting-executive-widget.tsx always failed with "Assignment
// failed / Failed to assign task". Fixed by reusing the exact same real,
// working insertTaskSchema + tasksRepository mechanism POST /api/pms/tasks
// already uses. The widget that shows this project's assignment status
// re-fetches GET /api/pms/projects?withStats=true on success (see its
// onSuccess handler), which is backed by the same drm.tasks table, so a
// plain task row on the SAME project is sufficient -- no separate
// product_posting_workflows/SUBPROJECT row is created. (The generic
// endpoint's own optional `ensureProductPostingWorkflow` ->
// getOrCreateProductPostingWorkflow path is itself an unimplemented stub;
// deliberately not relied on here for the same reason.)
router.post("/projects/:id/assign-task", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        const projectId = req.params.id;
        const { assigneeId, title, description, links, dueDate, assignedDurationMinutes } = req.body || {};
        if (!assigneeId || !title) {
            return res.status(400).json({ error: "assigneeId and title are required" });
        }

        const projRes = await pool.query(`select id from drm.projects where id = $1`, [projectId]);
        if (projRes.rowCount === 0) return res.status(404).json({ error: "Project not found" });

        const combinedDescription = [description, links ? `Links: ${links}` : null].filter(Boolean).join("\n\n") || undefined;
        const minutes = Number(assignedDurationMinutes) || 0;
        const computedDueDate = dueDate || (minutes > 0 ? new Date(Date.now() + minutes * 60_000).toISOString() : undefined);
        const userId = getUserId(req);

        const validated = insertTaskSchema.parse({
            projectId,
            title,
            description: combinedDescription,
            assignedToUserId: assigneeId,
            dueDate: computedDueDate,
            notes: JSON.stringify({ duration: minutes, links: links || 0 }),
            ownerUserId: userId,
        });

        const task = await tasksRepository.create({
            ...validated,
            createdBy: userId,
        } as any);

        if (minutes > 0) {
            await pool.query(
                `ALTER TABLE drm.tasks ADD COLUMN IF NOT EXISTS remaining_seconds integer`,
            );
            await pool.query(
                `UPDATE drm.tasks SET remaining_seconds = $2 WHERE id = $1`,
                [task.id, minutes * 60],
            );
        }

        try {
            await pool.query(
                `UPDATE drm.product_posting_workflows
                    SET executive_user_id = COALESCE(executive_user_id, $2::uuid),
                        task_id = COALESCE(task_id, $3::uuid),
                        assigned_at = COALESCE(assigned_at, now()),
                        current_phase = CASE
                          WHEN current_phase IN ('VERIFICATION_COMPLETE', 'PROJECT_OVERVIEW', 'TASK_ASSIGNMENT')
                            THEN 'RUNNING_PROJECT'
                          ELSE current_phase
                        END,
                        updated_at = now()
                  WHERE project_id = $1`,
                [projectId, assigneeId, task.id],
            );
        } catch (wfErr) {
            console.error("[assign-task] workflow update (non-fatal):", wfErr);
        }

        res.status(201).json({ taskId: task.id, ...task });
    } catch (error: any) {
        console.error("Error assigning product posting task:", error);
        if (error?.name === "ZodError") {
            return res.status(400).json({ error: "Invalid request", details: error.issues });
        }
        res.status(500).json({ error: "Failed to assign task" });
    }
});

// ---------------------------------------------------------------------------
// QA Manager dashboard (frontend/src/components/qa-manager-widget.tsx,
// served at /qa/manager) — previously called three endpoints that never
// existed anywhere in the backend (GET /qa/queue, GET /qa/stats, POST
// /tasks/:id/qa-review all 404'd via the SPA fallback), so the page was
// permanently empty regardless of any real data. Built for real here,
// sourced from drm.tasks.sent_to_qa_at (see PATCH .../send-to-qa in
// pms-routes.ts) — deliberately department-agnostic, not tied to
// product_posting_workflows, since "Send to QA" on PMS Task History works
// for any department's tasks, not just Product Posting.
// ---------------------------------------------------------------------------

// QA department tabs use one code per family (LEGACY-9 / "Product Posting" -> PRODUCT_POSTING, …).
const QA_DEPT_CANON_SQL = `CASE
                    WHEN ${sqlDepartmentFamilyIn("p.department_type", "product_posting")} THEN 'PRODUCT_POSTING'
                    WHEN ${sqlDepartmentFamilyIn("p.department_type", "dnd")} THEN 'DND'
                    WHEN ${sqlDepartmentFamilyIn("p.department_type", "seo_smm")} THEN 'SEO_SMM'
                    WHEN ${sqlDepartmentFamilyIn("p.department_type", "ai")} THEN 'AI'
                    ELSE p.department_type END`;

// Completed (manager-approved) PP / D&D / SEO-SMM / AI tasks show in QA even when the
// manager never pressed "Send to QA" — unless QA or the Verification Manager already
// reviewed them. Alias: t = drm.tasks, p = drm.projects.
const QA_AUTO_PENDING_SQL = `t.status = 'Completed' AND t.sent_to_qa_at IS NULL AND t.qa_reviewed_at IS NULL
                  AND t.verification_reviewed_at IS NULL
                  AND ${sqlDepartmentFamiliesIn("p.department_type", ["product_posting", "dnd", "seo_smm", "ai"])}
                  AND NOT EXISTS (SELECT 1 FROM drm.task_status_history h WHERE h.task_id = t.id AND h.notes LIKE '%"qaReturn":true%')`;

function isQaManagerRole(req: any): boolean {
    const role = canonicalRoleKey(
        String(req.user?.activeRoleId || req.user?.roleId || req.user?.role || ""),
    );
    return role === "qa_manager" || role === "admin" || role === "super_admin";
}

// GET /api/product-posting/qa/queue — tasks a manager has sent to QA that
// QA hasn't reviewed yet (this is the "Pending Reviews" queue + Project
// List / Changing Projects table data).
router.get("/qa/queue", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });

        // ?completed=true — the QA dashboard's "Complete Project" tab: tasks QA has completed
        // (qa_reviewed_at set), newest first, instead of the waiting queue.
        const completed = String(req.query.completed || "").toLowerCase() === "true";
        const scope = completed
            ? `t.qa_reviewed_at IS NOT NULL`
            : `(
                  (t.sent_to_qa_at IS NOT NULL AND t.qa_reviewed_at IS NULL)
                  OR
                  (${QA_AUTO_PENDING_SQL})
                  OR
                  (t.status = 'Blocked' AND t.sent_to_qa_at IS NULL AND EXISTS (SELECT 1 FROM drm.task_status_history h WHERE h.task_id = t.id AND h.to_status = 'Blocked' AND h.notes LIKE '%"qaReturn":true%'))
              )`;
        const order = completed ? `t.qa_reviewed_at DESC LIMIT 200` : `COALESCE(t.sent_to_qa_at, t.updated_at) DESC`;

        const { rows } = await pool.query(`
            SELECT
                t.id as "taskId",
                t.qa_reviewed_at as "qaReviewedAt",
                t.title,
                t.status,
                t.notes,
                COALESCE(t.sent_to_qa_at, t.updated_at) as "executiveSubmittedAt",
                'modern'::text as source,
                ${QA_DEPT_CANON_SQL} as "departmentType",
                p.project_number as "legacyProId",
                t.updated_at as "updatedAt",
                COALESCE(c.company_name, inv.company_name, rinv.customer_name, p.name) as "companyName",
                p.id as "projectId",
                COALESCE(inv.invoice_number, rinv.invoice_number) as "invoiceNumber",
                (SELECT COALESCE(SUM((item->>'quantity')::numeric), 0)
                   FROM jsonb_array_elements(COALESCE(rinv.items::jsonb, '[]'::jsonb)) AS item) as "qty",
                jsonb_build_object('id', au.id, 'name', COALESCE(au.full_name, au.name, au.username)) as "assignee",
                (SELECT count(*) FROM drm.task_status_history h
                   WHERE h.task_id = t.id AND h.to_status = 'Blocked'
                     AND h.notes LIKE '%"qaReturn":true%') as "returnCount",
                -- Whichever "sent back with a reason" event is most recent — the
                -- pre-existing document-rejection path, or this session's new
                -- Verification-Manager return (task_status_history, flagged
                -- verificationReturn:true — see /tasks/:id/verification-review).
                (SELECT reason_text FROM (
                    SELECT rh.remarks as reason_text, rh.created_at as ts
                      FROM drm.product_posting_rework_history rh
                      JOIN drm.product_posting_workflows wf ON wf.id = rh.workflow_id
                     WHERE wf.project_id = t.project_id AND rh.action = 'DOCUMENT_REJECTED'
                    UNION ALL
                    SELECT (h.notes::jsonb ->> 'reason') as reason_text, h.changed_at as ts
                      FROM drm.task_status_history h
                     WHERE h.task_id = t.id AND h.notes LIKE '%"verificationReturn":true%'
                 ) combined ORDER BY ts DESC LIMIT 1) as "vmComment"
            FROM drm.tasks t
            JOIN drm.projects p ON p.id = t.project_id
            LEFT JOIN drm.customers c ON c.id = p.customer_id
            LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
            LEFT JOIN drm.invoices rinv ON rinv.id::text = p.legacy_source_id
            LEFT JOIN drm.users au ON au.id = t.assigned_to_user_id
            WHERE COALESCE(t.is_deleted, false) = false
              AND ${scope}
            ORDER BY ${order}
        `);

        // Projects copied from old DRM have no invoice link in the new app: find the
        // old invoice (and quantity) from the project's company + service.
        const needInv = rows.filter((r: any) => !r.invoiceNumber && r.legacyProId).map((r: any) => String(r.legacyProId));
        const legacyInv = needInv.length
            ? await legacyProjectInvoices(needInv).catch((e) => {
                  console.error("[qa/queue] legacy invoices failed:", e);
                  return new Map();
              })
            : new Map();
        for (const r of rows as any[]) {
            const li = r.legacyProId ? legacyInv.get(String(r.legacyProId)) : undefined;
            if (!r.invoiceNumber && li) r.invoiceNumber = li.invoiceNumber;
            const titleQty = r.departmentType === "PRODUCT_POSTING" ? qtyFromTitle(r.title) : null;
            if (!(Number(r.qty) > 0)) r.qty = titleQty ?? li?.qty ?? r.qty;
        }

        if (completed) {
            // Old-DRM tasks QA completed in the new app (drm.legacy_task_qa_reviews).
            const legacyDone = await listLegacyQaCompleted(200).catch((e) => {
                console.error("[qa/queue] legacy completed failed:", e);
                return [] as any[];
            });
            const merged = [...rows, ...legacyDone]
                .sort((a: any, b: any) => new Date(b.qaReviewedAt || 0).getTime() - new Date(a.qaReviewedAt || 0).getTime())
                .slice(0, 200);
            return res.json({ success: true, data: merged });
        }

        res.json({ success: true, data: rows });
    } catch (error) {
        console.error("Error fetching QA queue:", error);
        res.status(500).json({ error: "Failed to fetch QA queue" });
    }
});

// GET /api/product-posting/qa/legacy-queue?search=&department=&limit=&offset=
// Old-DRM tasks the executive ended that QA never reviewed and the Verification
// Manager never closed (see services/legacy-qa-queue.service.ts).
router.get("/qa/legacy-queue", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        const result = await listLegacyQaQueue({
            search: String(req.query.search || ""),
            department: String(req.query.department || ""),
            limit: Number(req.query.limit) || 50,
            offset: Number(req.query.offset) || 0,
        });
        res.json({ success: true, ...result });
    } catch (error) {
        console.error("Error fetching legacy QA queue:", error);
        res.status(500).json({ error: "Failed to fetch old DRM QA queue" });
    }
});

// POST /api/product-posting/qa/legacy/:pk/complete — { level?, remarks? }
// legacy_archive is read-only, so the decision goes to drm.legacy_task_qa_reviews.
router.post("/qa/legacy/:pk/complete", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        if (!isQaManagerRole(req)) {
            return res.status(403).json({ error: "Only QA can review this task." });
        }
        const pk = String(req.params.pk || "").replace(/^legacy-qa-/, "").trim();
        if (!/^[0-9A-Za-z_-]{1,40}$/.test(pk)) return res.status(400).json({ error: "Invalid task id" });
        const { level, remarks } = req.body || {};
        const row = await completeLegacyQa(pk, getUserId(req) || null, level, remarks);
        if (!row) return res.status(400).json({ error: "This old DRM task isn't waiting on a QA review." });
        if (row.assignee.id) {
            void notifyUserIds([row.assignee.id], {
                message: `Old DRM task ${row.title} (${row.companyName}) was approved by QA.`,
                type: "SUCCESS",
                actorId: getUserId(req) || null,
            }).catch(() => {});
        }
        res.json({ success: true });
    } catch (error) {
        console.error("Error completing legacy QA review:", error);
        res.status(500).json({ error: "Failed to record QA review" });
    }
});

// GET /api/product-posting/qa/changing — projects QA sent back to DD/PP for rework:
// modern tasks (qaReturn in task_status_history) plus legacy webxl_task_assign rows
// in QA/manager "changing" state (same signals as old qa_vfy_dash.php).
router.get("/qa/changing", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });

        const limit = Math.min(Math.max(parseInt(String(req.query.limit || "50"), 10) || 50, 1), 200);
        const offset = Math.max(parseInt(String(req.query.offset || "0"), 10) || 0, 0);
        const search = String(req.query.search || "").trim();
        const searchLike = search ? `%${search}%` : null;

        const modernParams: unknown[] = [limit, offset];
        let modernSearchSql = "";
        if (searchLike) {
            modernParams.push(searchLike);
            modernSearchSql = ` AND (
                COALESCE(c.company_name, inv.company_name, rinv.customer_name, p.name) ILIKE $${modernParams.length}
                OR COALESCE(au.full_name, au.name, au.username, '') ILIKE $${modernParams.length}
                OR COALESCE(p.name, t.title, '') ILIKE $${modernParams.length}
            )`;
        }

        const modernRes = await pool.query(
            `
            SELECT
                t.id::text AS "taskId",
                'modern'::text AS source,
                t.title,
                t.status,
                p.id AS "projectId",
                p.name AS "projectName",
                p.department_type AS "departmentType",
                COALESCE(c.company_name, inv.company_name, rinv.customer_name, p.name) AS "companyName",
                jsonb_build_object(
                    'id', au.id,
                    'name', COALESCE(au.full_name, au.name, au.username, 'Unknown')
                ) AS assignee,
                COALESCE(t.updated_at, t.sent_to_qa_at) AS "changedAt",
                (
                    SELECT (h.notes::jsonb ->> 'reason')
                      FROM drm.task_status_history h
                     WHERE h.task_id = t.id
                       AND h.to_status = 'Blocked'
                       AND h.notes LIKE '%"qaReturn":true%'
                     ORDER BY h.changed_at DESC
                     LIMIT 1
                ) AS "qaComment",
                (
                    SELECT count(*)::int FROM drm.task_status_history h
                     WHERE h.task_id = t.id AND h.to_status = 'Blocked'
                       AND h.notes LIKE '%"qaReturn":true%'
                ) AS "returnCount"
            FROM drm.tasks t
            JOIN drm.projects p ON p.id = t.project_id
            LEFT JOIN drm.customers c ON c.id = p.customer_id
            LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
            LEFT JOIN drm.invoices rinv ON rinv.id::text = p.legacy_source_id
            LEFT JOIN drm.users au ON au.id = t.assigned_to_user_id
            WHERE COALESCE(t.is_deleted, false) = false
              AND t.status = 'Blocked'
              AND t.sent_to_qa_at IS NULL
              AND EXISTS (
                    SELECT 1 FROM drm.task_status_history h
                     WHERE h.task_id = t.id
                       AND h.to_status = 'Blocked'
                       AND h.notes LIKE '%"qaReturn":true%'
              )
              ${modernSearchSql}
            ORDER BY COALESCE(t.updated_at, t.sent_to_qa_at) DESC
            LIMIT $1 OFFSET $2
            `,
            modernParams,
        );

        const legacyLimit = Math.max(0, limit - modernRes.rows.length);
        const legacyOffset = modernRes.rows.length > 0 ? 0 : offset;

        const legacyParams: unknown[] = [legacyLimit, legacyOffset];
        let legacySearchSql = "";
        if (searchLike) {
            legacyParams.push(searchLike);
            legacySearchSql = ` AND (
                COALESCE(c.company_name, inv.company_name, p.name, '') ILIKE $${legacyParams.length}
                OR COALESCE(u.full_name, u.name, u.username, '') ILIKE $${legacyParams.length}
                OR COALESCE(p.name, '') ILIKE $${legacyParams.length}
                OR COALESCE(tl.name, a.soft_task_name, '') ILIKE $${legacyParams.length}
            )`;
        }

        const legacyRes = legacyLimit > 0
            ? await pool.query(
                `
                SELECT
                    ('legacy-assign-' || a._legacy_pk)::text AS "taskId",
                    'legacy'::text AS source,
                    coalesce(
                        nullif(trim(tl.name), ''),
                        nullif(trim(a.soft_task_name), ''),
                        'Task ' || coalesce(a.task_id, a._legacy_pk)
                    ) AS title,
                    CASE
                        WHEN trim(coalesce(a.qa_status, '')) = '1'
                          AND lower(trim(coalesce(a.stauts, ''))) IN ('stop', 'panding', 'pending')
                        THEN 'Blocked'
                        ELSE 'Changing'
                    END AS status,
                    p.id AS "projectId",
                    p.name AS "projectName",
                    p.department_type AS "departmentType",
                    COALESCE(c.company_name, inv.company_name, p.name) AS "companyName",
                    jsonb_build_object(
                        'id', um.modern_id,
                        'name', COALESCE(u.full_name, u.name, u.username, 'Unknown')
                    ) AS assignee,
                    COALESCE(
                        NULLIF(trim(a.last_update), '')::timestamptz,
                        NULLIF(trim(a.assign_date), '')::timestamptz,
                        now()
                    ) AS "changedAt",
                    nullif(trim(coalesce(a.qa_com, a.after_qa_changing, '')), '') AS "qaComment",
                    0::int AS "returnCount"
                FROM legacy_archive.webxl_task_assign a
                JOIN migration_meta.migration_legacy_ids pm
                  ON pm.modern_table = 'projects' AND trim(pm.legacy_id) = trim(a.pro_id)
                JOIN drm.projects p ON p.id = pm.modern_id::uuid
                LEFT JOIN drm.customers c ON c.id = p.customer_id
                LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
                LEFT JOIN legacy_archive.webxl_tasks_list tl
                  ON trim(tl._legacy_pk) = trim(a.task_id) OR trim(tl.id) = trim(a.task_id)
                LEFT JOIN migration_meta.migration_legacy_ids um
                  ON um.legacy_table = 'webxl_user' AND um.legacy_id = trim(a.user_id)
                LEFT JOIN drm.users u ON u.id = um.modern_id::uuid
                WHERE ${LEGACY_ASSIGN_COMPLETED_SQL}
                  AND (${LEGACY_ASSIGN_CHANGING_SQL})
                  AND (
                    nullif(trim(coalesce(a.qa_com, '')), '') IS NOT NULL
                    OR nullif(trim(coalesce(a.after_qa_changing, '')), '') IS NOT NULL
                    OR (
                        trim(coalesce(a.qa_status, '')) = '1'
                        AND lower(trim(coalesce(a.stauts, ''))) IN ('stop', 'panding', 'pending')
                    )
                    OR lower(trim(coalesce(a.mng_status, ''))) IN ('changing', 'change')
                  )
                  ${legacySearchSql}
                ORDER BY COALESCE(
                    NULLIF(trim(a.last_update), '')::timestamptz,
                    NULLIF(trim(a.assign_date), '')::timestamptz,
                    now()
                ) DESC
                LIMIT $1 OFFSET $2
                `,
                legacyParams,
            )
            : { rows: [] as any[] };

        const countSearchParams = searchLike ? [searchLike] : [];
        const modernCountSearchSql = searchLike
            ? ` AND (
                COALESCE(c.company_name, inv.company_name, rinv.customer_name, p.name) ILIKE $1
                OR COALESCE(au.full_name, au.name, au.username, '') ILIKE $1
                OR COALESCE(p.name, t.title, '') ILIKE $1
            )`
            : "";
        const legacyCountSearchSql = searchLike
            ? ` AND (
                COALESCE(c.company_name, inv.company_name, p.name, '') ILIKE $1
                OR COALESCE(u.full_name, u.name, u.username, '') ILIKE $1
                OR COALESCE(p.name, '') ILIKE $1
                OR COALESCE(tl.name, a.soft_task_name, '') ILIKE $1
            )`
            : "";

        const [modernCountRes, legacyCountRes] = await Promise.all([
            pool.query(
                `
                SELECT count(*)::int AS total
                FROM drm.tasks t
                JOIN drm.projects p ON p.id = t.project_id
                LEFT JOIN drm.customers c ON c.id = p.customer_id
                LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
                LEFT JOIN drm.invoices rinv ON rinv.id::text = p.legacy_source_id
                LEFT JOIN drm.users au ON au.id = t.assigned_to_user_id
                WHERE COALESCE(t.is_deleted, false) = false
                  AND t.status = 'Blocked'
                  AND t.sent_to_qa_at IS NULL
                  AND EXISTS (
                        SELECT 1 FROM drm.task_status_history h
                         WHERE h.task_id = t.id
                           AND h.to_status = 'Blocked'
                           AND h.notes LIKE '%"qaReturn":true%'
                  )
                  ${modernCountSearchSql}
                `,
                countSearchParams,
            ),
            pool.query(
                `
                SELECT count(*)::int AS total
                FROM legacy_archive.webxl_task_assign a
                JOIN migration_meta.migration_legacy_ids pm
                  ON pm.modern_table = 'projects' AND trim(pm.legacy_id) = trim(a.pro_id)
                JOIN drm.projects p ON p.id = pm.modern_id::uuid
                LEFT JOIN drm.customers c ON c.id = p.customer_id
                LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
                LEFT JOIN legacy_archive.webxl_tasks_list tl
                  ON trim(tl._legacy_pk) = trim(a.task_id) OR trim(tl.id) = trim(a.task_id)
                LEFT JOIN migration_meta.migration_legacy_ids um
                  ON um.legacy_table = 'webxl_user' AND um.legacy_id = trim(a.user_id)
                LEFT JOIN drm.users u ON u.id = um.modern_id::uuid
                WHERE ${LEGACY_ASSIGN_COMPLETED_SQL}
                  AND (${LEGACY_ASSIGN_CHANGING_SQL})
                  AND (
                    nullif(trim(coalesce(a.qa_com, '')), '') IS NOT NULL
                    OR nullif(trim(coalesce(a.after_qa_changing, '')), '') IS NOT NULL
                    OR (
                        trim(coalesce(a.qa_status, '')) = '1'
                        AND lower(trim(coalesce(a.stauts, ''))) IN ('stop', 'panding', 'pending')
                    )
                    OR lower(trim(coalesce(a.mng_status, ''))) IN ('changing', 'change')
                  )
                  ${legacyCountSearchSql}
                `,
                countSearchParams,
            ),
        ]);

        const data = [...modernRes.rows, ...legacyRes.rows];
        const total =
            (modernCountRes.rows[0]?.total ?? 0) + (legacyCountRes.rows[0]?.total ?? 0);

        res.json({ success: true, data, total });
    } catch (error) {
        console.error("Error fetching QA changing projects:", error);
        res.status(500).json({ error: "Failed to fetch changing projects" });
    }
});

// GET /api/product-posting/qa/dashboard-stats?period=X
router.get("/qa/dashboard-stats", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });

        const { from, to } = getStatsPeriodRange(req.query.period as string | undefined);
        let timeFilter = "";
        const params: any[] = [];
        if (from) {
            params.push(from);
            timeFilter += ` AND COALESCE(t.sent_to_qa_at, t.qa_reviewed_at, t.updated_at) >= $${params.length}`;
        }
        if (to) {
            params.push(to);
            timeFilter += ` AND COALESCE(t.sent_to_qa_at, t.qa_reviewed_at, t.updated_at) <= $${params.length}`;
        }

        const [statsRes, legacyChangingRes] = await Promise.all([
            pool.query(
                `
            SELECT
                COUNT(*) FILTER (WHERE t.sent_to_qa_at IS NOT NULL OR t.qa_reviewed_at IS NOT NULL OR EXISTS (SELECT 1 FROM drm.task_status_history h WHERE h.task_id = t.id AND h.to_status = 'Blocked' AND h.notes LIKE '%"qaReturn":true%'))::int as total,
                COUNT(*) FILTER (WHERE (t.sent_to_qa_at IS NOT NULL AND t.qa_reviewed_at IS NULL) OR (${QA_AUTO_PENDING_SQL}))::int as pending,
                COUNT(*) FILTER (WHERE t.qa_reviewed_at IS NOT NULL)::int as complete,
                COUNT(*) FILTER (WHERE t.status = 'Blocked' AND t.sent_to_qa_at IS NULL AND EXISTS (SELECT 1 FROM drm.task_status_history h WHERE h.task_id = t.id AND h.to_status = 'Blocked' AND h.notes LIKE '%"qaReturn":true%'))::int as changing
            FROM drm.tasks t
            JOIN drm.projects p ON p.id = t.project_id
            WHERE coalesce(t.is_deleted, false) = false ${timeFilter}
        `,
                params,
            ),
            pool.query(
                `
                SELECT count(*)::int AS total
                FROM legacy_archive.webxl_task_assign a
                JOIN migration_meta.migration_legacy_ids pm
                  ON pm.modern_table = 'projects' AND trim(pm.legacy_id) = trim(a.pro_id)
                JOIN drm.projects p ON p.id = pm.modern_id::uuid
                WHERE ${LEGACY_ASSIGN_COMPLETED_SQL}
                  AND (${LEGACY_ASSIGN_CHANGING_SQL})
                  AND (
                    nullif(trim(coalesce(a.qa_com, '')), '') IS NOT NULL
                    OR nullif(trim(coalesce(a.after_qa_changing, '')), '') IS NOT NULL
                    OR (
                        trim(coalesce(a.qa_status, '')) = '1'
                        AND lower(trim(coalesce(a.stauts, ''))) IN ('stop', 'panding', 'pending')
                    )
                    OR lower(trim(coalesce(a.mng_status, ''))) IN ('changing', 'change')
                  )
                `,
            ),
        ]);

        const rows = statsRes.rows;
        const legacyChanging = legacyChangingRes.rows[0]?.total ?? 0;
        // Old-DRM tasks waiting on QA all ended before 2026-12-08: count them only
        // for the all-time view, not for a today/week period.
        const legacyPending = from
            ? 0
            : await countLegacyQaPending().catch((e) => {
                  console.error("[qa/dashboard-stats] legacy pending failed:", e);
                  return 0;
              });

        res.json({
            total: rows[0]?.total ?? 0,
            pending: (rows[0]?.pending ?? 0) + legacyPending,
            complete: rows[0]?.complete ?? 0,
            changing: (rows[0]?.changing ?? 0) + legacyChanging,
        });
    } catch (error) {
        console.error("Error fetching QA stats:", error);
        res.status(500).json({ error: "Failed to fetch QA stats" });
    }
});

// POST /api/product-posting/tasks/:id/qa-review — { action: "complete" |
// "return", remarks?, level? }. "complete" finalizes the task (records QA's
// level/remarks, task stays Completed). "return" reopens it for rework —
// the same Blocked status + reason the manager's own reject already uses on
// PMS Task History, so the executive sees it exactly the same way regardless
// of who sent it back.
router.post("/tasks/:id/qa-review", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        if (!isQaManagerRole(req)) {
            return res.status(403).json({ error: "Only QA can review this task." });
        }

        const { action, remarks, level } = req.body || {};
        if (!["complete", "return"].includes(action)) {
            return res.status(400).json({ error: "action must be complete or return" });
        }

        const taskRes = await pool.query(
            `SELECT t.id, t.status, t.sent_to_qa_at, t.qa_reviewed_at,
                    (${QA_AUTO_PENDING_SQL}) AS auto_pending
               FROM drm.tasks t JOIN drm.projects p ON p.id = t.project_id
              WHERE t.id = $1`,
            [req.params.id],
        );
        if (taskRes.rowCount === 0) return res.status(404).json({ error: "Task not found" });
        const task = taskRes.rows[0];
        if ((!task.sent_to_qa_at && !task.auto_pending) || task.qa_reviewed_at) {
            return res.status(400).json({ error: "This task isn't waiting on a QA review." });
        }

        const userId = getUserId(req);

        if (action === "complete") {
            await pool.query(
                `UPDATE drm.tasks SET qa_reviewed_at = now(), qa_level = $2, qa_remarks = $3 WHERE id = $1`,
                [req.params.id, level || null, remarks || null],
            );
            // Same no-op-status audit entry the "return" branch below already
            // uses — otherwise QA approving (as opposed to returning) a task
            // leaves no trace on the Workflow Timeline at all.
            await taskStatusHistoryRepository.create({
                taskId: req.params.id,
                userId,
                fromStatus: "Completed" as any,
                toStatus: "Completed" as any,
                notes: JSON.stringify({ reason: remarks || "Approved by QA", level: level || undefined, qaComplete: true }),
            } as any);
            void notifyTaskParties(req.params.id, {
                assignee: true, manager: true, actorId: userId || null, type: "SUCCESS",
                message: (l) => `Task ${l} was approved by QA.`,
            });
            return res.json({ success: true });
        }

        // action === "return" — reopen for rework. Completed has no legal
        // outgoing transition in the normal PMS state machine (it's meant to
        // be terminal for the manager's own flow), so this is a deliberate,
        // QA-only exception applied directly rather than through
        // changeTaskStatus. sent_to_qa_at is cleared so the task can be sent
        // back to QA again once resubmitted and re-approved.
        await pool.query(
            `UPDATE drm.tasks SET status = 'Blocked', sent_to_qa_at = null, timer_started_at = null WHERE id = $1`,
            [req.params.id],
        );
        await taskStatusHistoryRepository.create({
            taskId: req.params.id,
            userId,
            fromStatus: "Completed" as any,
            toStatus: "Blocked" as any,
            notes: JSON.stringify({ reason: remarks || "Returned by QA", qaReturn: true }),
        } as any);
        void notifyTaskParties(req.params.id, {
            assignee: true, manager: true, actorId: userId || null, type: "WARNING",
            message: (l) => `Task ${l} was returned by QA for changes.${remarks ? ` Reason: ${remarks}` : ""}`,
        });

        res.json({ success: true });
    } catch (error) {
        console.error("Error recording QA review:", error);
        res.status(500).json({ error: "Failed to record QA review" });
    }
});

// GET /api/product-posting/qa/links/summary — per-link review queue, grouped
// by (task, tasker) exactly like qa_vfy_dash.php's own "Per-Link
// Verification" tab (Company/Project/Tasker/Pending Qty/Action="View
// Links", not a flat per-link list). Scoped to Product Posting only, same
// department clause the manager's own queue uses — a deliberately separate,
// narrower concept from the whole-task qa/queue above, which is
// department-agnostic. The individual links for a row are fetched via the
// existing /manager/links/by-task/:taskId (shared with the manager's own
// modal, no department/role check beyond auth so QA can call it too).
router.get("/qa/links/summary", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        if (!isQaManagerRole(req)) return res.status(403).json({ error: "Only QA can review links." });
        await ensureLinkQaColumns();
        const { rows } = await pool.query(`
            select t.id as "taskId", t.notes as "taskNotes",
                   p.id as "projectId", p.name as "projectName",
                   coalesce(c.company_name, p.name) as "companyName",
                   f.uploaded_by_user_id as "taskerId",
                   coalesce(u.full_name, u.name, u.username) as "taskerName",
                   count(*) filter (where f.send_to_qa = true and f.qa_status is null)::int as "pendingQty",
                   count(*) filter (where f.qa_status = 'approved')::int as "approvedQty",
                   count(*)::int as "submittedQty"
              from drm.task_files f
              join drm.tasks t on t.id = f.task_id
              join drm.projects p on p.id = t.project_id
              left join drm.customers c on c.id = p.customer_id
              left join drm.users u on u.id = f.uploaded_by_user_id
             where ${PRODUCT_POSTING_DEPARTMENT_TYPES_SQL}
               and f.file_url is null and f.description is not null and f.description <> ''
             group by t.id, t.notes, p.id, p.name, c.company_name, f.uploaded_by_user_id, u.full_name, u.name, u.username
            having count(*) filter (where f.send_to_qa = true and f.qa_status is null) > 0
        `);
        // totalQty prefers the assign-task required links target; falls back to
        // how many links this tasker has actually submitted for the task.
        const data = rows.map((r: any) => {
            let requiredQty = 0;
            try { requiredQty = Number(JSON.parse(r.taskNotes || "{}")?.links) || 0; } catch { /* not JSON */ }
            return {
                taskId: r.taskId,
                projectId: r.projectId,
                projectName: r.projectName,
                companyName: r.companyName,
                taskerId: r.taskerId,
                taskerName: r.taskerName,
                pendingQty: r.pendingQty,
                approvedQty: r.approvedQty,
                totalQty: requiredQty > 0 ? requiredQty : r.submittedQty,
            };
        });
        res.json({ success: true, data });
    } catch (error) {
        console.error("Error fetching QA's links summary:", error);
        res.status(500).json({ error: "Failed to fetch links summary" });
    }
});

// POST /api/product-posting/qa/links/:id/approve
router.post("/qa/links/:id/approve", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        if (!isQaManagerRole(req)) return res.status(403).json({ error: "Only QA can review links." });
        await ensureLinkQaColumns();
        const result = await pool.query(
            `update drm.task_files set qa_status = 'approved', qa_reviewed_at = now(), qa_reviewed_by = $2
               where id = $1 and send_to_qa = true and qa_status is null
             returning id, task_id`,
            [req.params.id, getUserId(req)],
        );
        if (result.rowCount === 0) return res.status(404).json({ error: "Link not found or already reviewed" });
        void logTaskFileQaHistory([req.params.id], "approved", getUserId(req));
        void (async () => {
            const taskId = result.rows[0].task_id;
            const left = await pool.query(
                `select count(*)::int as n from drm.task_files where task_id = $1 and send_to_qa = true and qa_status is null`,
                [taskId],
            );
            if ((left.rows[0]?.n ?? 1) === 0) {
                await notifyTaskParties(taskId, {
                    roles: ["product_posting_manager", "posting_assistant_manager"], actorId: req.user.userId, type: "SUCCESS",
                    message: (l) => `All pending links on task ${l} were approved by QA. The task can now be sent to QA.`,
                });
            }
        })().catch((e) => console.error("[pp] link-approve notify failed", e));

        // Do NOT auto-set sent_to_qa_at / qa_reviewed_at when the last link
        // is approved. Product Posting managers must manually click
        // "Send to QA" on Task Complete once every link is QA-approved —
        // that button stays disabled until then, then enables for a deliberate
        // hand-off (see POST /api/pms/tasks/:id/send-to-qa).

        res.json({ success: true });
    } catch (error) {
        console.error("Error approving link:", error);
        res.status(500).json({ error: "Failed to approve link" });
    }
});

// POST /api/product-posting/qa/links/:id/reject — multipart: comment (required)
// + image (required) — mirrors the legacy spec's mandatory rejection-proof image.
router.post("/qa/links/:id/reject", (req: any, res: any, next: any) => {
    qaRejectImageUpload(req, res, (err: any) => {
        if (err) {
            console.error("Error uploading QA reject image:", err);
            return res.status(400).json({ error: err.message || "Failed to upload image" });
        }
        next();
    });
}, async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        if (!isQaManagerRole(req)) return res.status(403).json({ error: "Only QA can review links." });
        await ensureLinkQaColumns();
        const comment = typeof req.body?.comment === "string" ? req.body.comment.trim() : "";
        if (!comment) return res.status(400).json({ error: "A rejection comment is required." });
        const file = (req as any).file as Express.Multer.File | undefined;
        if (!file) return res.status(400).json({ error: "A proof image is required to reject a link." });
        const imageUrl = `/uploads/qa-reject-images/${file.filename}`;
        const result = await pool.query(
            `update drm.task_files
                set qa_status = 'rejected', qa_comment = $2, qa_reject_image_url = $3,
                    qa_reviewed_at = now(), qa_reviewed_by = $4
              where id = $1 and send_to_qa = true and qa_status is null
             returning id, task_id, uploaded_by_user_id`,
            [req.params.id, comment, imageUrl, getUserId(req)],
        );
        if (result.rowCount === 0) return res.status(404).json({ error: "Link not found or already reviewed" });
        await logTaskFileQaHistory([req.params.id], "rejected", getUserId(req));
        void notifyUserIds([result.rows[0].uploaded_by_user_id], {
            actorId: req.user.userId, type: "WARNING",
            message: `QA rejected a link you submitted. Reason: ${comment}`,
            module: "pms", entityType: "task", entityId: String(result.rows[0].task_id ?? ""), targetUrl: "/pms",
        });
        void notifyRoles(["product_posting_manager", "posting_assistant_manager"], {
            actorId: req.user.userId, type: "WARNING",
            message: `QA rejected a Product Posting link. Reason: ${comment}`,
            module: "pms", entityType: "task", entityId: String(result.rows[0].task_id ?? ""), targetUrl: "/pms",
        });
        res.json({ success: true });
    } catch (error) {
        console.error("Error rejecting link:", error);
        res.status(500).json({ error: "Failed to reject link" });
    }
});

// ---------------------------------------------------------------------------
// Verification Manager dashboard (frontend/src/components/verification-manager-widget.tsx,
// served at /verification/manager) — same never-existed-anywhere-in-the-backend
// problem as the QA dashboard above (GET /verification/queue, GET
// /verification/stats, POST /tasks/:id/verification-review all 404'd). Built
// the same way: sourced from drm.tasks, one step downstream of QA. A task
// enters this queue once QA marks it reviewed (qaReviewedAt set) and leaves
// once Verification marks it reviewed too. "Return" here is a check on QA's
// OWN review, not the executive's work — it clears qaReviewedAt (not
// sentToQaAt/status), which simply drops the task back into QA's own /qa/queue
// for QA to look at again, rather than reopening it for the executive.
// ---------------------------------------------------------------------------

function isVerificationManagerRole(req: any): boolean {
    const role = String(req.user?.activeRoleId || req.user?.roleId || req.user?.role || "").toLowerCase();
    return role === "verification_manager" || role === "admin" || role === "super_admin";
}

// GET /api/product-posting/verification/queue — tasks QA has reviewed that
// Verification hasn't reviewed yet.
router.get("/verification/queue", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });

        const { rows } = await pool.query(`
            SELECT
                t.id as "taskId",
                t.title,
                t.status,
                t.notes,
                t.qa_reviewed_at as "qaReviewedAt",
                t.updated_at as "updatedAt",
                COALESCE(c.company_name, inv.company_name, rinv.customer_name, p.name) as "companyName",
                p.id as "projectId",
                COALESCE(inv.invoice_number, rinv.invoice_number) as "invoiceNumber",
                jsonb_build_object('id', au.id, 'name', COALESCE(au.full_name, au.name, au.username)) as "assignee",
                (SELECT count(*) FROM drm.task_status_history h
                   WHERE h.task_id = t.id AND h.notes LIKE '%"verificationReturn":true%') as "returnCount"
            FROM drm.tasks t
            JOIN drm.projects p ON p.id = t.project_id
            LEFT JOIN drm.customers c ON c.id = p.customer_id
            LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
            LEFT JOIN drm.invoices rinv ON rinv.id::text = p.legacy_source_id
            LEFT JOIN drm.users au ON au.id = t.assigned_to_user_id
            WHERE COALESCE(t.is_deleted, false) = false
              AND t.qa_reviewed_at IS NOT NULL
              AND t.verification_reviewed_at IS NULL
            ORDER BY t.qa_reviewed_at DESC
        `);

        res.json({ success: true, data: rows });
    } catch (error) {
        console.error("Error fetching verification queue:", error);
        res.status(500).json({ error: "Failed to fetch verification queue" });
    }
});

// GET /api/product-posting/verification/stats?period=X — distinct tasks that
// have ever reached Verification (i.e. QA has reviewed them), same "total"
// convention as /qa/dashboard-stats.
router.get("/verification/stats", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });

        const { from, to } = getStatsPeriodRange(req.query.period as string | undefined);
        let timeFilter = "";
        const params: any[] = [];
        if (from) { params.push(from); timeFilter += ` AND t.qa_reviewed_at >= $${params.length}`; }
        if (to) { params.push(to); timeFilter += ` AND t.qa_reviewed_at <= $${params.length}`; }

        const { rows } = await pool.query(`
            SELECT count(*)::int as total
            FROM drm.tasks t
            WHERE t.qa_reviewed_at IS NOT NULL AND coalesce(t.is_deleted, false) = false ${timeFilter}
        `, params);

        res.json({ total: rows[0]?.total ?? 0 });
    } catch (error) {
        console.error("Error fetching verification stats:", error);
        res.status(500).json({ error: "Failed to fetch verification stats" });
    }
});

// POST /api/product-posting/tasks/:id/verification-review — { action:
// "complete" | "return", remarks?, level? }. "complete" finalizes
// verification (task stays Completed). "return" bounces the task all the way
// back to the Product Posting Manager (not straight back into QA's queue) —
// same Blocked state + cleared sent_to_qa_at that QA's own "return" already
// uses, so the manager sees it in Completed Projects, gets it reworked, and
// explicitly resends it to QA via the existing /send-to-qa action. A task
// only ever reaches Verification after QA has approved it, so a
// Verification return must go through QA's approval again too — never
// straight back to Verification.
router.post("/tasks/:id/verification-review", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        if (!isVerificationManagerRole(req)) {
            return res.status(403).json({ error: "Only Verification can review this task." });
        }

        const { action, remarks, level } = req.body || {};
        if (!["complete", "return"].includes(action)) {
            return res.status(400).json({ error: "action must be complete or return" });
        }

        const taskRes = await pool.query(
            `SELECT id, qa_reviewed_at, verification_reviewed_at FROM drm.tasks WHERE id = $1`,
            [req.params.id],
        );
        if (taskRes.rowCount === 0) return res.status(404).json({ error: "Task not found" });
        const task = taskRes.rows[0];
        if (!task.qa_reviewed_at || task.verification_reviewed_at) {
            return res.status(400).json({ error: "This task isn't waiting on a verification review." });
        }

        const userId = getUserId(req);

        if (action === "complete") {
            await pool.query(
                `UPDATE drm.tasks SET verification_reviewed_at = now(), verification_level = $2, verification_remarks = $3 WHERE id = $1`,
                [req.params.id, level || null, remarks || null],
            );
            await taskStatusHistoryRepository.create({
                taskId: req.params.id,
                userId,
                fromStatus: "Completed" as any,
                toStatus: "Completed" as any,
                notes: JSON.stringify({ reason: remarks || "Approved by Verification", level: level || undefined, verificationComplete: true }),
            } as any);
            void notifyTaskParties(req.params.id, {
                assignee: true, manager: true, actorId: userId || null, type: "SUCCESS",
                message: (l) => `Task ${l} was approved by Verification.`,
            });
            return res.json({ success: true });
        }

        // action === "return" — send back to the Product Posting Manager,
        // the same Blocked + sent_to_qa_at-cleared state QA's own "return"
        // uses (see /tasks/:id/qa-review above). qa_reviewed_at is cleared
        // too so the task needs QA's approval again before it can ever come
        // back to Verification.
        await pool.query(
            `UPDATE drm.tasks SET status = 'Blocked', sent_to_qa_at = null, timer_started_at = null,
                    qa_reviewed_at = null, qa_level = null, qa_remarks = null
              WHERE id = $1`,
            [req.params.id],
        );
        await taskStatusHistoryRepository.create({
            taskId: req.params.id,
            userId,
            fromStatus: "Completed" as any,
            toStatus: "Blocked" as any,
            notes: JSON.stringify({ reason: remarks || "Returned by Verification", verificationReturn: true }),
        } as any);
        void notifyTaskParties(req.params.id, {
            assignee: true, manager: true, actorId: userId || null, type: "WARNING",
            message: (l) => `Task ${l} was returned by Verification for changes.${remarks ? ` Reason: ${remarks}` : ""}`,
        });

        res.json({ success: true });
    } catch (error) {
        console.error("Error recording verification review:", error);
        res.status(500).json({ error: "Failed to record verification review" });
    }
});

// Dummy endpoints to satisfy WorkflowTimeline component which expects them
router.get("/task/:id/rework-history", async (req: any, res: any) => {
    res.json({ success: true, data: [] });
});

// Evidence links submitted for one task (WorkflowTimeline).
router.get("/task/:id/report-links", async (req: any, res: any) => {
    try {
        const { rows } = await pool.query(
            `SELECT id, workflow_id AS "workflowId", project_id AS "projectId", task_id AS "taskId",
                    url, label, link_type AS "linkType", created_by_user_id AS "createdByUserId",
                    created_at AS "createdAt", updated_at AS "updatedAt"
             FROM drm.product_posting_evidence_links
             WHERE task_id::text = $1
             ORDER BY created_at DESC`,
            [String(req.params.id)],
        );
        res.json({ success: true, data: rows });
    } catch (error: any) {
        console.error("[product-posting] task report-links error", error);
        res.status(500).json({ success: false, error: "Failed to fetch report links" });
    }
});

// GET /report-links — Posting Data "link report" list (restored: it was lost in
// the MVC refactor, so the page's request fell through and returned 500).
// ?userFilter=<userId>|all &startDate= &endDate=  (YYYY-MM-DD, end inclusive).
// Shape kept from the original: { id, title (project name), keywords (url), createdAt }.
router.get("/report-links", async (req: any, res: any) => {
    try {
        const { userFilter, startDate, endDate } = req.query as Record<string, string | undefined>;
        const where: string[] = [];
        const params: unknown[] = [];
        if (userFilter && userFilter !== "all") {
            params.push(String(userFilter));
            where.push(`l.created_by_user_id::text = $${params.length}`);
        }
        if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
            params.push(startDate);
            where.push(`l.created_at >= $${params.length}::date`);
        }
        if (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
            params.push(endDate);
            where.push(`l.created_at < ($${params.length}::date + 1)`);
        }
        const { rows } = await pool.query(
            `SELECT l.id, COALESCE(p.name, 'Unknown Project') AS title, l.url AS keywords, l.created_at AS "createdAt"
             FROM drm.product_posting_evidence_links l
             LEFT JOIN drm.projects p ON p.id = l.project_id
             ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
             ORDER BY l.created_at DESC`,
            params,
        );
        res.json({ success: true, data: rows });
    } catch (error: any) {
        console.error("[product-posting] report-links error", error);
        res.status(500).json({ success: false, error: "Failed to fetch report links" });
    }
});

// GET /api/product-posting/commission/me — posting executive dashboard card
router.get("/commission/me", async (req: any, res) => {
    try {
        const userId = req.user?.userId || req.user?.id;
        if (!userId) {
            return res.status(401).json({ success: false, message: "Not authenticated" });
        }

        let postCount = 0;
        try {
            const countRes = await pool.query(
                `SELECT COUNT(*)::int AS n
                 FROM drm.product_posting_evidence_links
                 WHERE created_by_user_id = $1::uuid
                   AND created_at >= (date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')`,
                [userId],
            );
            postCount = countRes.rows[0]?.n ?? 0;
        } catch {
            postCount = 0;
        }

        let tierName = "—";
        let ratePercent = 0;
        try {
            const slabRes = await pool.query(
                `SELECT name, commission_rate::float8 AS rate
                 FROM drm.product_posting_commission_slabs
                 WHERE is_active = true
                   AND effective_from <= now()
                   AND (effective_to IS NULL OR effective_to > now())
                   AND min_value <= $1::int
                   AND (max_value IS NULL OR max_value >= $1::int)
                 ORDER BY min_value DESC
                 LIMIT 1`,
                [postCount],
            );
            if (slabRes.rows[0]) {
                tierName = slabRes.rows[0].name || "—";
                ratePercent = Number(slabRes.rows[0].rate) || 0;
            }
        } catch {
            /* slabs table may be empty on stage */
        }

        let paidTotal = 0;
        try {
            const paidRes = await pool.query(
                `SELECT COALESCE(SUM(paid_amount), 0)::float8 AS total
                 FROM drm.product_posting_invoices
                 WHERE sales_exec_id = $1::uuid
                   AND COALESCE(LOWER(status::text), '') IN ('paid', 'completed', 'approved')`,
                [userId],
            );
            paidTotal = Number(paidRes.rows[0]?.total) || 0;
        } catch {
            paidTotal = 0;
        }

        const commissionAmount = paidTotal * (ratePercent / 100);

        return res.json({
            success: true,
            data: {
                postCount,
                tierName,
                ratePercent,
                paidTotal,
                commissionAmount,
            },
        });
    } catch (error: any) {
        console.error("[product-posting] commission/me error", error);
        return res.status(500).json({ success: false, message: "Failed to load commission" });
    }
});

export const productPostingWorkflowRouter = router;
