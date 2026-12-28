/**
 * Late Minute Adjustment (user plan 2026-12-18, built 2026-12-28).
 *
 * An employee asks to adjust N late minutes of a day, with a reason. Step 1: their manager
 * (drm.user_team_members, from the old DRM "underWork"; HOD when there is none) approves.
 * Step 2: the Account Manager approves. Approved minutes are taken off that day's late minutes
 * by the attendance processing — drm.late_minute_adjustments (status Approved) is the source.
 * Admin may act at either step. Table: scripts/migration/late-minute-adjustments-20261228.sql.
 */
import type { Express, Request } from "express";
import { pool } from "../db";
import { reprocessDayAfterApproval } from "../services/attendance-engine.service";
import { normalizeRole } from "../utils/role-utils";
import { approverRoleFor, approverRoleMatchSql, approverRoleMatches, roleLabel } from "../utils/request-role-routing";
import { notifyRoles, notifyUserIds } from "../utils/action-notify";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HOD_ROLES = new Set(["hod", "super_hod", "admin", "super_admin"]);
const TARGET = "/hr/overtime?tab=late";

function uid(req: Request): string {
  return String((req as any).user?.userId || (req as any).user?.id || "");
}
function activeRole(req: Request): string {
  const u = (req as any).user || {};
  return normalizeRole(String(u.activeRoleId ?? u.roleId ?? u.role ?? "")) || "";
}
const isAdmin = (req: Request) => ["admin", "super_admin"].includes(activeRole(req));
const isHod = (req: Request) => HOD_ROLES.has(activeRole(req));
const isAccount = (req: Request) => activeRole(req) === "account_manager" || isAdmin(req);
function pkToday(): string {
  return new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
}

const SELECT_SQL = `
  SELECT r.id, r.user_id AS "userId", to_char(r.work_date, 'YYYY-MM-DD') AS "workDate",
         r.minutes, r.reason, r.status, r.decision_note AS "decisionNote", r.created_at AS "createdAt",
         coalesce(nullif(btrim(u.full_name), ''), u.name) AS "userName", u.attendance_id AS "attendanceId",
         u.department, u.branch, r.approver_id AS "approverId",
         coalesce(nullif(btrim(a.full_name), ''), a.name, 'HOD') AS "approverName",
         r.applicant_role AS "applicantRole", r.approver_role AS "approverRole",
         coalesce(nullif(btrim(md.full_name), ''), md.name) AS "managerDecidedByName",
         coalesce(nullif(btrim(ad.full_name), ''), ad.name) AS "accountDecidedByName",
         (SELECT substring(at.notes from 'late_absent=([0-9]+:[0-9]+)')
            FROM drm.attendance at WHERE at.user_id = r.user_id AND at.date::date = r.work_date
           ORDER BY at.created_at LIMIT 1) AS "dayLate"
    FROM drm.late_minute_adjustments r
    JOIN drm.users u ON u.id = r.user_id
    LEFT JOIN drm.users a ON a.id = r.approver_id
    LEFT JOIN drm.users md ON md.id = r.manager_decided_by
    LEFT JOIN drm.users ad ON ad.id = r.account_decided_by`;

async function userName(id: string): Promise<string> {
  const { rows } = await pool.query(`SELECT coalesce(nullif(btrim(full_name), ''), name) AS n FROM drm.users WHERE id = $1`, [id]);
  return rows[0]?.n || "An employee";
}

export function registerLateAdjustmentRoutes(app: Express) {
  app.get("/api/late-adjustments/mine", async (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    try {
      const { rows } = await pool.query(
        `${SELECT_SQL} WHERE r.user_id = $1 ORDER BY r.work_date DESC, r.created_at DESC LIMIT 200`, [uid(req)]);
      const mgr = await pool.query(
        `SELECT coalesce(nullif(btrim(m.full_name), ''), m.name) AS name
           FROM drm.user_team_members t JOIN drm.users m ON m.id = t.manager_id
          WHERE t.member_id = $1 AND m.id <> $1 AND coalesce(m.is_active, true)
          ORDER BY t.added_at LIMIT 1`, [uid(req)]);
      res.json({ items: rows, approverName: mgr.rows[0]?.name || "HOD" });
    } catch (e: any) {
      console.error("[late-adjustments] mine", e);
      res.status(500).json({ error: "Failed to load late minute adjustments" });
    }
  });

  app.post("/api/late-adjustments", async (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    const workDate = String(req.body?.workDate ?? "").trim();
    const minutes = Math.round(Number(req.body?.minutes));
    const reason = String(req.body?.reason ?? "").trim().slice(0, 2000);
    if (!DATE_RE.test(workDate) || Number.isNaN(Date.parse(workDate))) return res.status(400).json({ error: "Select the date." });
    if (workDate > pkToday()) return res.status(400).json({ error: "You can ask only for today or a past date." });
    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 600) return res.status(400).json({ error: "Late minutes must be between 1 and 600." });
    if (!reason) return res.status(400).json({ error: "Write the reason." });
    const me = uid(req);
    try {
      const mgr = await pool.query<{ id: string }>(
        `SELECT t.manager_id AS id FROM drm.user_team_members t JOIN drm.users m ON m.id = t.manager_id
          WHERE t.member_id = $1 AND t.manager_id <> $1 AND coalesce(m.is_active, true)
          ORDER BY t.added_at LIMIT 1`, [me]);
      const approverId = mgr.rows[0]?.id ?? null;
      const { rows } = await pool.query(
        `INSERT INTO drm.late_minute_adjustments (user_id, work_date, minutes, reason, approver_id, applicant_role, approver_role)
         VALUES ($1, $2::date, $3, $4, $5, $6, $7) RETURNING id`,
        [me, workDate, minutes, reason, approverId, activeRole(req) || null, approverId ? approverRoleFor(activeRole(req)) : null]);
      const opts = {
        actorId: me,
        message: `${await userName(me)} asked to adjust ${minutes} late minutes on ${workDate}`
          + (approverId && approverRoleFor(activeRole(req)) ? ` (open it as ${roleLabel(approverRoleFor(activeRole(req)))}).` : "."),
        type: "INFO", module: "hr", entityType: "late_minute_adjustment", entityId: rows[0].id, targetUrl: TARGET,
      };
      if (approverId) void notifyUserIds([approverId], opts);
      else void notifyRoles(["hod", "super_hod"], opts);
      res.json({ ok: true, id: rows[0].id });
    } catch (e: any) {
      if (e?.code === "23505") return res.status(409).json({ error: "You already have an open late minute request for this date." });
      console.error("[late-adjustments] create", e);
      res.status(500).json({ error: "Failed to submit the request" });
    }
  });

  app.patch("/api/late-adjustments/:id/cancel", async (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    try {
      const { rowCount } = await pool.query(
        `UPDATE drm.late_minute_adjustments SET status = 'Cancelled', updated_at = now()
          WHERE id::text = $1 AND user_id = $2 AND status = 'Pending'`, [req.params.id, uid(req)]);
      if (!rowCount) return res.status(400).json({ error: "Only your own pending request can be cancelled." });
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: "Failed to cancel" });
    }
  });

  /** Requests waiting for me: manager step (my team / HOD for no-manager people) and Account step. */
  app.get("/api/late-adjustments/to-approve", async (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    const me = uid(req);
    const pendingOnly = String(req.query.status ?? "Pending") === "Pending";
    try {
      const { rows } = await pool.query(
        `${SELECT_SQL}
          WHERE r.user_id <> $1 AND r.status <> 'Cancelled'
            AND (
              $4::boolean
              OR (r.approver_id = $1 AND ${approverRoleMatchSql("$6")})
              OR ($2::boolean AND r.approver_id IS NULL)
              OR ($3::boolean AND r.status IN ('Manager Approved', 'Approved'))
            )
            AND (NOT $5::boolean
                 OR (r.status = 'Pending' AND ($4::boolean OR (r.approver_id = $1 AND ${approverRoleMatchSql("$6")}) OR ($2::boolean AND r.approver_id IS NULL)))
                 OR (r.status = 'Manager Approved' AND $3::boolean))
          ORDER BY (r.status IN ('Pending', 'Manager Approved')) DESC, r.work_date DESC, r.created_at DESC
          LIMIT 300`,
        [me, isHod(req), isAccount(req), isAdmin(req), pendingOnly, activeRole(req)]);
      res.json({ items: rows, canApprove: isHod(req) || isAccount(req) || rows.length > 0 });
    } catch (e: any) {
      console.error("[late-adjustments] to-approve", e);
      res.status(500).json({ error: "Failed to load requests" });
    }
  });

  app.patch("/api/late-adjustments/:id/decide", async (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    const decision = String(req.body?.decision ?? "");
    if (decision !== "approve" && decision !== "reject") return res.status(400).json({ error: "decision must be approve or reject" });
    const note = String(req.body?.note ?? "").trim().slice(0, 1000) || null;
    const me = uid(req);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const cur = await client.query(
        `SELECT r.id, r.user_id, r.approver_id, r.status, r.minutes, r.approver_role, a.roles AS approver_roles,
                to_char(r.work_date, 'YYYY-MM-DD') AS work_date
           FROM drm.late_minute_adjustments r LEFT JOIN drm.users a ON a.id = r.approver_id
          WHERE r.id::text = $1 FOR UPDATE OF r`, [req.params.id]);
      const r = cur.rows[0];
      if (!r) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Request not found." }); }
      if (String(r.user_id) === me) { await client.query("ROLLBACK"); return res.status(403).json({ error: "You cannot decide your own request." }); }
      let next: string;
      let step: "manager" | "account";
      if (r.status === "Pending") {
        const ok = isAdmin(req)
          || (r.approver_id && String(r.approver_id) === me && approverRoleMatches(r.approver_role, activeRole(req), r.approver_roles))
          || (!r.approver_id && isHod(req));
        if (!ok) { await client.query("ROLLBACK"); return res.status(403).json({ error: "Only the employee's manager can approve this step." }); }
        step = "manager";
        next = decision === "approve" ? "Manager Approved" : "Rejected";
      } else if (r.status === "Manager Approved") {
        if (!isAccount(req)) { await client.query("ROLLBACK"); return res.status(403).json({ error: "This step is for the Account Manager." }); }
        step = "account";
        next = decision === "approve" ? "Approved" : "Rejected";
      } else {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: `This request is already ${r.status}.` });
      }
      await client.query(
        step === "manager"
          ? `UPDATE drm.late_minute_adjustments SET status = $2, manager_decided_by = $3, manager_decided_at = now(),
                    decision_note = coalesce($4, decision_note), updated_at = now() WHERE id = $1`
          : `UPDATE drm.late_minute_adjustments SET status = $2, account_decided_by = $3, account_decided_at = now(),
                    decision_note = coalesce($4, decision_note), updated_at = now() WHERE id = $1`,
        [r.id, next, me, note]);
      await client.query("COMMIT");
      if (next === "Approved") {
        void reprocessDayAfterApproval(String(r.user_id), String(r.work_date), me)
          .catch((e) => console.error("[late-adjustments] reprocess day", e?.message || e));
      }

      const base = { actorId: me, module: "hr", entityType: "late_minute_adjustment", entityId: r.id, targetUrl: TARGET };
      if (next === "Manager Approved") {
        void notifyRoles(["account_manager"], {
          ...base, type: "INFO",
          message: `${await userName(r.user_id)}: ${r.minutes} late minutes on ${r.work_date} approved by the manager, waiting for Account approval.`,
        });
        void notifyUserIds([r.user_id], { ...base, type: "INFO", message: `Your late minute request for ${r.work_date} was approved by your manager; now with Accounts.` });
      } else {
        void notifyUserIds([r.user_id], {
          ...base, type: next === "Approved" ? "SUCCESS" : "WARNING",
          message: `Your late minute request (${r.minutes} min, ${r.work_date}) was ${next === "Approved" ? "approved" : "rejected"}${note ? `: ${note}` : "."}`,
        });
      }
      res.json({ ok: true, status: next });
    } catch (e: any) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("[late-adjustments] decide", e);
      res.status(500).json({ error: "Failed to save the decision" });
    } finally {
      client.release();
    }
  });
}
