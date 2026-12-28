/**
 * Remote Application (user decision 2026-12-28).
 *
 * An employee applies for any past date they worked remotely, with a report (text and/or a
 * file). The request goes to their manager (drm.user_team_members, seeded from the old DRM
 * "underWork"); people with no manager go to the HODs. Approved = that day becomes Present
 * (Remote) in drm.attendance. No fixed remote days: every remote day is its own request.
 * Table: scripts/migration/remote-applications-20261228.sql.
 */
import type { Express, Request } from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import { pool } from "../db";
import { reprocessDayAfterApproval } from "../services/attendance-engine.service";
import { normalizeRole } from "../utils/role-utils";
import { notifyRoles, notifyUserIds } from "../utils/action-notify";
import { approverRoleFor, approverRoleMatchSql, approverRoleMatches, roleLabel } from "../utils/request-role-routing";

const UPLOAD_DIR = path.join(process.cwd(), "uploads", "remote-reports");
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
    filename: (_req, file, cb) =>
      cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(file.originalname).slice(0, 10)}`),
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
}).single("file");

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HOD_ROLES = new Set(["hod", "super_hod", "admin", "super_admin"]);

function uid(req: Request): string {
  return String((req as any).user?.userId || (req as any).user?.id || "");
}
function activeRole(req: Request): string {
  const u = (req as any).user || {};
  return normalizeRole(String(u.activeRoleId ?? u.roleId ?? u.role ?? "")) || "";
}
function isHod(req: Request): boolean {
  return HOD_ROLES.has(activeRole(req));
}
/** Today in Pakistan (YYYY-MM-DD). */
function pkToday(): string {
  return new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
}

const SELECT_SQL = `
  SELECT r.id, r.user_id AS "userId", to_char(r.work_date, 'YYYY-MM-DD') AS "workDate",
         r.report, r.attachment_url AS "attachmentUrl", r.attachment_name AS "attachmentName",
         r.status, r.decision_note AS "decisionNote", r.created_at AS "createdAt", r.decided_at AS "decidedAt",
         coalesce(nullif(btrim(u.full_name), ''), u.name) AS "userName", u.attendance_id AS "attendanceId",
         u.department, u.branch,
         r.approver_id AS "approverId",
         coalesce(nullif(btrim(a.full_name), ''), a.name, 'HOD') AS "approverName",
         r.applicant_role AS "applicantRole", r.approver_role AS "approverRole",
         coalesce(nullif(btrim(d.full_name), ''), d.name) AS "decidedByName"
    FROM drm.remote_applications r
    JOIN drm.users u ON u.id = r.user_id
    LEFT JOIN drm.users a ON a.id = r.approver_id
    LEFT JOIN drm.users d ON d.id = r.decided_by`;

export function registerRemoteApplicationRoutes(app: Express) {
  /** My applications. */
  app.get("/api/remote-applications/mine", async (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    try {
      const { rows } = await pool.query(
        `${SELECT_SQL} WHERE r.user_id = $1 ORDER BY r.work_date DESC, r.created_at DESC LIMIT 200`,
        [uid(req)],
      );
      const mgr = await pool.query(
        `SELECT coalesce(nullif(btrim(m.full_name), ''), m.name) AS name
           FROM drm.user_team_members t JOIN drm.users m ON m.id = t.manager_id
          WHERE t.member_id = $1 AND m.id <> $1 AND coalesce(m.is_active, true)
          ORDER BY t.added_at LIMIT 1`,
        [uid(req)],
      );
      res.json({ items: rows, approverName: mgr.rows[0]?.name || "HOD" });
    } catch (e: any) {
      console.error("[remote-applications] mine", e);
      res.status(500).json({ error: "Failed to load remote applications" });
    }
  });

  /** Apply for a remote day: workDate (any date up to today) + report text and/or file. */
  app.post(
    "/api/remote-applications",
    (req, res, next) => {
      upload(req as any, res as any, (err: any) => {
        if (err) return res.status(400).json({ error: err.message || "File upload failed" });
        next();
      });
    },
    async (req: any, res) => {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const file = req.file as Express.Multer.File | undefined;
      const dropFile = () => { if (file) fs.promises.unlink(file.path).catch(() => {}); };
      const workDate = String(req.body?.workDate ?? "").trim();
      const report = String(req.body?.report ?? "").trim().slice(0, 5000);
      if (!DATE_RE.test(workDate) || Number.isNaN(Date.parse(workDate))) {
        dropFile();
        return res.status(400).json({ error: "Select the date you worked remotely." });
      }
      if (workDate > pkToday()) {
        dropFile();
        return res.status(400).json({ error: "You can apply only for today or a past date." });
      }
      if (!report && !file) {
        return res.status(400).json({ error: "Write the work report or attach the report file." });
      }
      const me = uid(req);
      try {
        const mgr = await pool.query<{ id: string }>(
          `SELECT t.manager_id AS id FROM drm.user_team_members t JOIN drm.users m ON m.id = t.manager_id
            WHERE t.member_id = $1 AND t.manager_id <> $1 AND coalesce(m.is_active, true)
            ORDER BY t.added_at LIMIT 1`,
          [me],
        );
        const approverId = mgr.rows[0]?.id ?? null;
        const { rows } = await pool.query(
          `INSERT INTO drm.remote_applications (user_id, work_date, report, attachment_url, attachment_name, approver_id,
                                                applicant_role, approver_role)
           VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [
            me, workDate, report || null,
            file ? `/uploads/remote-reports/${file.filename}` : null,
            file ? String(file.originalname).slice(0, 200) : null,
            approverId,
            activeRole(req) || null,
            approverId ? approverRoleFor(activeRole(req)) : null,
          ],
        );
        const nameRes = await pool.query(
          `SELECT coalesce(nullif(btrim(full_name), ''), name) AS n FROM drm.users WHERE id = $1`, [me]);
        const opts = {
          actorId: me,
          message: `${nameRes.rows[0]?.n || "An employee"} applied for a remote day (${workDate})`
            + (approverId && approverRoleFor(activeRole(req)) ? ` — open it as ${roleLabel(approverRoleFor(activeRole(req)))}.` : "."),
          type: "INFO" as const,
          module: "hr",
          entityType: "remote_application",
          entityId: rows[0].id,
          targetUrl: "/hr/leave-request?tab=remote",
        };
        if (approverId) void notifyUserIds([approverId], opts);
        else void notifyRoles(["hod", "super_hod"], opts);
        res.json({ ok: true, id: rows[0].id });
      } catch (e: any) {
        dropFile();
        if (e?.code === "23505") {
          return res.status(409).json({ error: "You already have a pending or approved remote application for this date." });
        }
        console.error("[remote-applications] create", e);
        res.status(500).json({ error: "Failed to submit remote application" });
      }
    },
  );

  /** Cancel my own pending application. */
  app.patch("/api/remote-applications/:id/cancel", async (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    try {
      const { rowCount } = await pool.query(
        `UPDATE drm.remote_applications SET status = 'Cancelled', updated_at = now()
          WHERE id::text = $1 AND user_id = $2 AND status = 'Pending'`,
        [req.params.id, uid(req)],
      );
      if (!rowCount) return res.status(400).json({ error: "Only your own pending application can be cancelled." });
      res.json({ ok: true });
    } catch (e: any) {
      res.status(500).json({ error: "Failed to cancel" });
    }
  });

  /**
   * Applications I can decide: my team's (I am their manager) and, for a HOD / admin active
   * role, those of people with no manager. Admin sees all. status=Pending (default) or all.
   */
  app.get("/api/remote-applications/to-approve", async (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    const me = uid(req);
    const role = activeRole(req);
    const all = role === "admin" || role === "super_admin";
    const hod = isHod(req);
    const pendingOnly = String(req.query.status ?? "Pending") === "Pending";
    try {
      const { rows } = await pool.query(
        `${SELECT_SQL}
          WHERE ($3::boolean
                 OR (r.approver_id = $1 AND ${approverRoleMatchSql("$5")})
                 OR ($2::boolean AND r.approver_id IS NULL))
            AND r.user_id <> $1
            AND ($4::boolean = false OR r.status = 'Pending')
            AND r.status <> 'Cancelled'
          ORDER BY (r.status = 'Pending') DESC, r.work_date DESC, r.created_at DESC
          LIMIT 300`,
        [me, hod, all, pendingOnly, role],
      );
      res.json({ items: rows, canApprove: hod || rows.length > 0 });
    } catch (e: any) {
      console.error("[remote-applications] to-approve", e);
      res.status(500).json({ error: "Failed to load applications" });
    }
  });

  /** Approve or reject. Approve writes that day as Present (Remote) in drm.attendance. */
  app.patch("/api/remote-applications/:id/decide", async (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    const decision = String(req.body?.decision ?? "");
    if (decision !== "approve" && decision !== "reject") {
      return res.status(400).json({ error: "decision must be approve or reject" });
    }
    const note = String(req.body?.note ?? "").trim().slice(0, 1000) || null;
    const me = uid(req);
    const role = activeRole(req);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const cur = await client.query(
        `SELECT r.id, r.user_id, r.approver_id, r.status, r.approver_role, a.roles AS approver_roles,
                to_char(r.work_date, 'YYYY-MM-DD') AS work_date
           FROM drm.remote_applications r LEFT JOIN drm.users a ON a.id = r.approver_id
          WHERE r.id::text = $1 FOR UPDATE OF r`,
        [req.params.id],
      );
      const r = cur.rows[0];
      if (!r) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Application not found." }); }
      if (r.status !== "Pending") {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: `This application is already ${r.status}.` });
      }
      const allowed =
        role === "admin" || role === "super_admin" ||
        (r.approver_id && String(r.approver_id) === me && approverRoleMatches(r.approver_role, role, r.approver_roles)) ||
        (!r.approver_id && isHod(req));
      if (!allowed || String(r.user_id) === me) {
        await client.query("ROLLBACK");
        return res.status(403).json({ error: "You cannot decide this application." });
      }

      let attendanceId: string | null = null;
      let prev: any = null;
      if (decision === "approve") {
        const ex = await client.query(
          `SELECT id, status::text AS status, notes FROM drm.attendance
            WHERE user_id = $1 AND date::date = $2::date ORDER BY created_at LIMIT 1 FOR UPDATE`,
          [r.user_id, r.work_date],
        );
        if (ex.rows[0]) {
          attendanceId = ex.rows[0].id;
          prev = { status: ex.rows[0].status, notes: ex.rows[0].notes };
          await client.query(
            `UPDATE drm.attendance
                SET status = 'Present',
                    notes = CASE WHEN coalesce(notes, '') ~ 'remote=yes' THEN notes
                                 ELSE concat_ws('; ', nullif(notes, ''), 'remote=yes') END,
                    updated_at = now()
              WHERE id = $1`,
            [attendanceId],
          );
        } else {
          const ins = await client.query(
            `INSERT INTO drm.attendance (user_id, date, status, notes)
             VALUES ($1, $2::date, 'Present', 'remote=yes') RETURNING id`,
            [r.user_id, r.work_date],
          );
          attendanceId = ins.rows[0].id;
        }
      }
      await client.query(
        `UPDATE drm.remote_applications
            SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4,
                attendance_id = $5, attendance_prev = $6::jsonb, updated_at = now()
          WHERE id = $1`,
        [r.id, decision === "approve" ? "Approved" : "Rejected", me, note, attendanceId, prev ? JSON.stringify(prev) : null],
      );
      await client.query("COMMIT");
      if (decision === "approve") {
        void reprocessDayAfterApproval(String(r.user_id), String(r.work_date), me)
          .catch((e) => console.error("[remote-applications] reprocess day", e?.message || e));
      }
      void notifyUserIds([r.user_id], {
        actorId: me,
        message: `Your remote application for ${r.work_date} was ${decision === "approve" ? "approved" : "rejected"}${note ? `: ${note}` : "."}`,
        type: decision === "approve" ? "SUCCESS" : "WARNING",
        module: "hr",
        entityType: "remote_application",
        entityId: r.id,
        targetUrl: "/hr/leave-request?tab=remote",
      } as any);
      res.json({ ok: true });
    } catch (e: any) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("[remote-applications] decide", e);
      res.status(500).json({ error: "Failed to save the decision" });
    } finally {
      client.release();
    }
  });
}
