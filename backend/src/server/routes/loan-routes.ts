import type { Express } from "express";
import { loanRepository } from "../repositories/loan.repository";
import { insertLoanRequestSchema, insertLoanRequestAdminSchema } from "@shared/schema";
import { db, pool } from "../db";
import { users } from "@shared/schema";
import { eq } from "drizzle-orm";
import { isManagerialRole, isHodAllowed, normalizeRole, ROLES } from "../utils/role-utils";
import { requireActionPermission } from "./middleware/action-permission";
import { ActivityLogService } from "./services/activity-service";
import { z } from "zod";
import { DEPARTMENT_TEAM_ROLES, listDepartmentTeamIds } from "../middleware/penalty-permission";
import { notifyFromSql, notifyUserIds } from "../utils/action-notify";

const loanRejectSchema = z.object({ reason: z.string().trim().max(2000).optional() }).strict();
// Old DRM "Pay Loan" form: Remaning (editable), Pay, Status (Pending/Complete).
const loanPayInstallmentSchema = z.object({
  amount: z.coerce.number().min(0, "Valid payment amount is required"),
  remaining: z.coerce.number().min(0).optional(),
  status: z.enum(["Pending", "Complete"]).optional(),
}).strict();

// Resolve the caller's effective (active) role from the auth payload.
function callerRole(req: any): string {
  return (req.user?.activeRoleId ?? req.user?.roleId ?? req.user?.role ?? "") as string;
}

export function registerLoanRoutes(app: Express) {
  // GET /api/loans - Get all loan requests for the current user
  app.get("/api/loans", async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const userId = req.user.userId;
      const records = await loanRepository.findByUserId(userId);
      res.json(records);
    } catch (error) {
      console.error("Error fetching loan requests:", error);
      res.status(500).json({ error: "Failed to fetch loan requests" });
    }
  });

  // GET /api/admin/loans - Get all loan requests (HOD/admin only — returns all)
  app.get("/api/admin/loans", async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      // Check if user has admin permissions
      const userRole = normalizeRole(req.user.activeRoleId ?? req.user.roleId ?? "");
      const isAdmin = isManagerialRole(userRole);

      if (!isAdmin) {
        console.error("[LOAN_ADMIN] Non-admin user attempted access to GET /api/admin/loans:", req.user.userId, userRole);
        return res.status(403).json({ error: "Admin access required" });
      }

      const records = await loanRepository.findAll();
      res.json(records);
    } catch (error) {
      console.error("Error fetching all loan requests:", error);
      res.status(500).json({ error: "Failed to fetch loan requests" });
    }
  });

  // GET /api/admin/loans/team - Manager sees ONLY their direct team members' loans
  // For any manager/assistant-manager tier: scoped to users whose
  // drm.users.under_works points at the caller (see loan.repository.ts).
  // For HOD / super_hod / admin: falls back to all loans (same as /api/admin/loans).
  app.get("/api/admin/loans/team", async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const userRole = normalizeRole(req.user.activeRoleId ?? req.user.roleId ?? "");
      const isHodLevel = userRole === ROLES.ADMIN || userRole === ROLES.SUPER_HOD || userRole === ROLES.HOD;
      const isManagerLevel = !isHodLevel && isManagerialRole(userRole);

      if (!isManagerLevel && !isHodLevel) {
        console.error("[LOAN_TEAM] Unauthorized access attempt:", req.user.userId, userRole);
        return res.status(403).json({ error: "Manager or higher access required" });
      }

      let records;
      if (isHodLevel) {
        // HOD/admin see everything
        records = await loanRepository.findAll();
      } else {
        // Manager sees only their team members' loans: direct reports, plus — for a department
        // manager — the department's role-based team (same team as Add Penalty / Task System).
        const teamRoles = DEPARTMENT_TEAM_ROLES[userRole];
        const teamIds = teamRoles ? await listDepartmentTeamIds(teamRoles) : [];
        records = await loanRepository.findByManagerTeam(req.user.userId, teamIds);
      }

      console.log(`[LOAN_TEAM] Fetched ${records.length} loans for ${userRole} ${req.user.userId}`);
      res.json(records);
    } catch (error) {
      console.error("Error fetching team loan requests:", error);
      res.status(500).json({ error: "Failed to fetch team loan requests" });
    }
  });

  // GET /api/loans/stats - Get loan statistics for the current user
  app.get("/api/loans/stats", async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const userId = req.user.userId;
      const stats = await loanRepository.getStats(userId);
      res.json(stats);
    } catch (error) {
      console.error("Error fetching loan stats:", error);
      res.status(500).json({ error: "Failed to fetch loan statistics" });
    }
  });

  // GET /api/loans/active - Get active loan for the current user
  app.get("/api/loans/active", async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const userId = req.user.userId;
      const activeLoan = await loanRepository.getActiveLoan(userId);
      res.json(activeLoan);
    } catch (error) {
      console.error("Error fetching active loan:", error);
      res.status(500).json({ error: "Failed to fetch active loan" });
    }
  });

  // GET /api/loans/history?userId=&start=&end= — old DRM "Loan History":
  // pay-loan rows (webxl_pay_loan copy + new payments) for one person in a date range.
  // Old rows' paid_at holds Pakistan wall-clock stored as Berlin; new rows are real instants.
  app.get("/api/loans/history", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const role = normalizeRole(callerRole(req));
      const requested = String(req.query.userId || "");
      const userId = isManagerialRole(role) && requested ? requested : req.user.userId;
      const dateRe = /^\d{4}-\d{2}-\d{2}$/;
      const start = dateRe.test(String(req.query.start || "")) ? String(req.query.start) : "1970-01-01";
      const end = dateRe.test(String(req.query.end || "")) ? String(req.query.end) : "2999-12-31";
      // Every pay row of the person (all time, so each pay can be matched to its loan), in
      // Pakistan time. Old DRM wrote a Rs 0 row on every monthly salary run; those carry no
      // payment and are left out.
      const pays = await pool.query(
        `SELECT lp.id, lp.amount::float8 AS pay, lp.legacy_loan_id,
                CASE WHEN lp.legacy_loan_id ~ '^[0-9a-f-]{36}$'
                     THEN lp.paid_at AT TIME ZONE 'Asia/Karachi'
                     ELSE lp.paid_at AT TIME ZONE 'Europe/Berlin' END AS pk_time
           FROM drm.legacy_loan_payments lp
          WHERE lp.user_id = $1 AND coalesce(lp.amount, 0) <> 0
          ORDER BY pk_time, lp.id`,
        [userId],
      );
      // All loans of the person. created_at is UTC; +5h gives the Pakistan date.
      const loansRes = await pool.query(
        `SELECT lr.id, lr.amount::float8 AS amount, lr.installment_amount::float8 AS installment,
                lr.remaining_amount::float8 AS remaining, lr.status, lr.detail,
                to_char(lr.created_at + interval '5 hours', 'YYYY-MM-DD') AS date
           FROM drm.loan_requests lr
          WHERE lr.user_id = $1
          ORDER BY lr.created_at, lr.id`,
        [userId],
      );
      const person = (await pool.query(`SELECT name FROM drm.users WHERE id = $1`, [userId])).rows[0]?.name ?? "";

      type LoanRow = { id: string; amount: number; installment: number; remaining: number; status: string; detail: string | null; date: string };
      const loans: LoanRow[] = loansRes.rows;
      // Taken = approved by HOD (still running or completed). Pending/Rejected are listed only.
      const isTaken = (l: LoanRow) => l.status === "HODApproved" || l.status === "Completed";
      const open = new Map<string, number>();
      for (const l of loans) if (isTaken(l)) open.set(l.id, Number(l.amount || 0));
      const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const fmt = (d: Date) => {
        const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()];
        const h = d.getHours() % 12 || 12;
        return `${String(d.getDate()).padStart(2, "0")} ${mon} ${d.getFullYear()} ${String(h).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "AM" : "PM"}`;
      };
      // Old DRM pay rows were not linked to a loan: give each pay to the oldest loan, taken on or
      // before the pay date, that still has an unpaid balance (spilling over to the next one).
      // A pay with no such loan was a salary deduction without an advance record in old DRM.
      const allRows = pays.rows.map((p: any) => {
        const t: Date = p.pk_time;
        const day = ymd(t);
        let left = Number(p.pay || 0);
        const parts: LoanRow[] = [];
        const take = (l: LoanRow) => {
          const bal = open.get(l.id) ?? 0;
          if (left <= 0 || bal <= 0) return;
          const used = Math.min(bal, left);
          open.set(l.id, bal - used);
          left -= used;
          parts.push(l);
        };
        const direct = loans.find((l) => l.id === p.legacy_loan_id);
        if (direct) { parts.push(direct); open.set(direct.id, Math.max(0, (open.get(direct.id) ?? 0) - left)); left = 0; }
        else for (const l of loans) if (isTaken(l) && l.date <= day) take(l);
        const loan = parts[0];
        return {
          id: p.id, pay: Number(p.pay || 0), day, date: fmt(t),
          loanId: loan?.id ?? null,
          loanDate: loan?.date ?? null,
          loanAmount: loan?.amount ?? null,
          detail: loan ? (loan.detail || "Advance salary") : "Salary deduction (no advance record)",
        };
      });
      const rows = allRows.filter((r: any) => r.day >= start && r.day <= end).reverse();
      const totalPay = rows.reduce((s: number, r: any) => s + r.pay, 0);
      const taken = loans.filter(isTaken);
      const totalTaken = taken.reduce((s, l) => s + Number(l.amount || 0), 0);
      const remaining = taken.reduce((s, l) => s + Number(l.remaining || 0), 0);
      res.json({
        person,
        remaining,
        totalTaken,
        totalRepaid: totalTaken - remaining,
        totalPay,
        loans: loans.map((l) => ({
          ...l,
          paid: isTaken(l) ? Number(l.amount || 0) - Number(l.remaining || 0) : 0,
          // a loan HOD approved whose balance is cleared counts as completed
          status: l.status === "HODApproved" && Number(l.remaining || 0) <= 0 ? "Completed" : l.status,
        })).reverse(),
        rows,
      });
    } catch (error) {
      console.error("Error fetching loan history:", error);
      res.status(500).json({ error: "Failed to fetch loan history" });
    }
  });

  // GET /api/loans/:id - Get a specific loan request
  app.get("/api/loans/:id", async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const userId = req.user.userId;
      const record = await loanRepository.findById(req.params.id);

      if (!record) {
        return res.status(404).json({ error: "Loan request not found" });
      }

      if (record.userId !== userId) {
        return res.status(403).json({ error: "Not authorized to view this request" });
      }

      res.json(record);
    } catch (error) {
      console.error("Error fetching loan request:", error);
      res.status(500).json({ error: "Failed to fetch loan request" });
    }
  });

  // POST /api/loans - Submit a new loan request
  app.post("/api/loans", async (req, res) => {
    try {
      if (!req.user) {
        console.error("[LOAN] Unauthorized access attempt");
        return res.status(401).json({ error: "Not authenticated" });
      }

      const userId = req.user.userId;
      const { amount, detail, installmentAmount } = req.body ?? {};
      const parseResult = insertLoanRequestSchema.safeParse({
        amount,
        detail,
        installmentAmount,
        userId,
      });

      if (!parseResult.success) {
        console.error("[LOAN] Validation failed:", parseResult.error.errors);
        return res.status(400).json({
          error: "Invalid request data",
          details: parseResult.error.errors,
        });
      }

      console.log(`[LOAN] Creating request for user:`, userId);
      const record = await loanRepository.create(parseResult.data);
      console.log(`[LOAN] Created successfully:`, record.id);
      await ActivityLogService.log({
        userId,
        action: "LOAN_REQUEST_CREATED",
        resourceType: "loan_request",
        resourceId: record.id,
        details: `Requested amount: ${record.amount}, installment: ${record.installmentAmount}`,
      });
      res.status(201).json(record);
    } catch (error) {
      console.error("[LOAN] Error creating loan request:", error);
      // Amount / instalment rule failures from LoanRepository.create: show the real reason.
      const msg = error instanceof Error ? error.message : "";
      if (/must be greater than zero|cannot be negative|cannot exceed total amount/.test(msg)) {
        return res.status(400).json({ error: msg });
      }
      res.status(500).json({ error: "Failed to create loan request" });
    }
  });

  // POST /api/admin/loans - Admin submits loan on behalf of any user
  app.post("/api/admin/loans", async (req, res) => {
    try {
      if (!req.user) {
        console.error("[LOAN_ADMIN] Unauthorized access attempt");
        return res.status(401).json({ error: "Not authenticated" });
      }

      // Check if user has admin/managerial permissions — consistent with
      // every other role gate in this file (isManagerialRole), rather than a
      // separate hand-rolled list that (among other gaps) omitted
      // account_manager entirely.
      const userRole = callerRole(req);
      const isAdmin = isManagerialRole(userRole);

      if (!isAdmin) {
        console.error("[LOAN_ADMIN] Non-admin user attempted access:", req.user.userId, userRole);
        return res.status(403).json({ error: "Admin access required" });
      }

      // Validate the request with userId from request body
      const parseResult = insertLoanRequestAdminSchema.safeParse(req.body);

      if (!parseResult.success) {
        console.error("[LOAN_ADMIN] Validation failed:", parseResult.error.errors);
        return res.status(400).json({
          error: "Invalid request data",
          details: parseResult.error.errors,
        });
      }

      // Verify the target user exists
      const targetUser = await db.select().from(users).where(eq(users.id, parseResult.data.userId)).limit(1);
      if (!targetUser[0]) {
        console.error("[LOAN_ADMIN] Employee not found:", parseResult.data.userId);
        return res.status(404).json({ error: "Employee not found" });
      }

      // The creator already holds loan-decision authority (manager tier or
      // HOD tier) — auto-approve straight through rather than making them
      // queue behind their own submission.
      const autoApprove = isManagerialRole(userRole) || isHodAllowed(userRole);
      console.log(`[LOAN_ADMIN] Creating loan for user: ${parseResult.data.userId} by admin: ${req.user.userId} (autoApprove=${autoApprove})`);
      const record = await loanRepository.create(parseResult.data, autoApprove ? req.user.userId : undefined);
      console.log(`[LOAN_ADMIN] Created successfully:`, record.id);
      await ActivityLogService.log({
        userId: req.user.userId,
        action: "LOAN_REQUEST_CREATED_BY_ADMIN",
        resourceType: "loan_request",
        resourceId: record.id,
        details: `Requested on behalf of ${parseResult.data.userId}. Amount: ${record.amount}`,
      });
      res.status(201).json(record);
    } catch (error) {
      console.error("[LOAN_ADMIN] Error creating loan request:", error);
      // Amount / instalment rule failures from LoanRepository.create: show the real reason.
      const msg = error instanceof Error ? error.message : "";
      if (/must be greater than zero|cannot be negative|cannot exceed total amount/.test(msg)) {
        return res.status(400).json({ error: msg });
      }
      res.status(500).json({ error: "Failed to create loan request" });
    }
  });

  // DELETE /api/loans/:id - Delete a pending loan request
  app.delete("/api/loans/:id", async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const userId = req.user.userId;
      const record = await loanRepository.cancel(req.params.id, userId);

      if (!record) {
        return res.status(400).json({
          error: "Cannot delete this request. It may not exist, not belong to you, or is no longer pending."
        });
      }

      await ActivityLogService.log({
        userId,
        action: "LOAN_REQUEST_CANCELLED",
        resourceType: "loan_request",
        resourceId: req.params.id,
        details: `Cancelled by owner`,
      });

      res.json({ message: "Loan request deleted successfully" });
    } catch (error) {
      console.error("Error deleting loan request:", error);
      res.status(500).json({ error: "Failed to delete loan request" });
    }
  });

  // PATCH /api/loans/:id/manager-approve - Manager approves a loan request
  app.patch("/api/loans/:id/manager-approve", requireActionPermission("loan.managerApprove", { allowRole: isManagerialRole, message: "You are not authorized to approve loan requests." }), async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const userId = req.user.userId;
      // Only managerial roles may perform manager-level approval.
      if (!isManagerialRole(callerRole(req))) {
        return res.status(403).json({ error: "You are not authorized to approve loan requests." });
      }
      // Segregation of duties: a non-admin may not approve their own request.
      const existingLoan = await loanRepository.findById(req.params.id);
      if (
        existingLoan &&
        existingLoan.userId === userId &&
        normalizeRole(callerRole(req)) !== ROLES.ADMIN
      ) {
        return res.status(403).json({ error: "You cannot approve your own loan request." });
      }
      const record = await loanRepository.managerApprove(req.params.id, userId);

      if (!record) {
        return res.status(400).json({
          error: "Cannot approve this request. It may not exist or is not in pending state."
        });
      }

      await ActivityLogService.log({
        userId,
        action: "LOAN_MANAGER_APPROVED",
        resourceType: "loan_request",
        resourceId: req.params.id,
        details: `Manager-approved by role ${normalizeRole(callerRole(req))}`,
      });

      {
      const loanAmt = Number((record as any).amount) || 0;
      const loanWhat = loanAmt ? `loan request of Rs ${Math.round(loanAmt).toLocaleString()}` : "loan request";
      void notifyUserIds([(record as any).userId], {
        actorId: req.user.userId,
        message: `Your ${loanWhat} was approved by your manager and sent to HOD.`,
        type: "SUCCESS", module: "hr", entityType: "loan_request", entityId: req.params.id, targetUrl: "/hr/loan",
      });
      }

      res.json(record);
    } catch (error) {
      console.error("Error approving loan request (manager):", error);
      res.status(500).json({ error: "Failed to approve loan request" });
    }
  });

  // PATCH /api/loans/:id/hod-approve - HOD approves a loan request
  app.patch("/api/loans/:id/hod-approve", requireActionPermission("loan.hodApprove", { allowRole: isHodAllowed, message: "You are not authorized to perform HOD approval." }), async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const userId = req.user.userId;
      // HOD-level approval is limited to HOD/super_hod/admin (and sales_manager per role model).
      if (!isHodAllowed(callerRole(req))) {
        return res.status(403).json({ error: "You are not authorized to perform HOD approval." });
      }
      // Segregation of duties: a non-admin may not approve their own request.
      const existingLoanHod = await loanRepository.findById(req.params.id);
      if (
        existingLoanHod &&
        existingLoanHod.userId === userId &&
        normalizeRole(callerRole(req)) !== ROLES.ADMIN
      ) {
        return res.status(403).json({ error: "You cannot approve your own loan request." });
      }
      const record = await loanRepository.hodApprove(req.params.id, userId);

      if (!record) {
        return res.status(400).json({
          error: "Cannot approve this request. It may not exist or is not in manager-approved state."
        });
      }

      await ActivityLogService.log({
        userId,
        action: "LOAN_HOD_APPROVED",
        resourceType: "loan_request",
        resourceId: req.params.id,
        details: `HOD-approved by role ${normalizeRole(callerRole(req))}`,
      });

      {
      const loanAmt = Number((record as any).amount) || 0;
      const loanWhat = loanAmt ? `loan request of Rs ${Math.round(loanAmt).toLocaleString()}` : "loan request";
      void notifyUserIds([(record as any).userId], {
        actorId: req.user.userId,
        message: `Your ${loanWhat} was approved by HOD.`,
        type: "SUCCESS", module: "hr", entityType: "loan_request", entityId: req.params.id, targetUrl: "/hr/loan",
      });
      }

      res.json(record);
    } catch (error) {
      console.error("Error approving loan request (HOD):", error);
      res.status(500).json({ error: "Failed to approve loan request" });
    }
  });

  // PATCH /api/loans/:id/reject - Reject a loan request
  app.patch("/api/loans/:id/reject", requireActionPermission("loan.reject", { allowRole: isManagerialRole, message: "You are not authorized to reject loan requests." }), async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const userId = req.user.userId;
      const _rejParsed = loanRejectSchema.safeParse(req.body);
      const reason = _rejParsed.success ? _rejParsed.data.reason : undefined;

      // Only managerial roles may reject loan requests.
      if (!isManagerialRole(callerRole(req))) {
        return res.status(403).json({ error: "You are not authorized to reject loan requests." });
      }
      // Segregation of duties: a non-admin may not reject their own request.
      const existingLoanR = await loanRepository.findById(req.params.id);
      if (
        existingLoanR &&
        existingLoanR.userId === userId &&
        normalizeRole(callerRole(req)) !== ROLES.ADMIN
      ) {
        return res.status(403).json({ error: "You cannot reject your own loan request." });
      }
      const record = await loanRepository.reject(req.params.id, userId, reason);

      if (!record) {
        return res.status(400).json({
          error: "Cannot reject this request. It may not exist or is already processed."
        });
      }

      await ActivityLogService.log({
        userId,
        action: "LOAN_REJECTED",
        resourceType: "loan_request",
        resourceId: req.params.id,
        details: `Rejected by role ${normalizeRole(callerRole(req))}`,
      });

      {
      const loanAmt = Number((record as any).amount) || 0;
      const loanWhat = loanAmt ? `loan request of Rs ${Math.round(loanAmt).toLocaleString()}` : "loan request";
      void notifyUserIds([(record as any).userId], {
        actorId: req.user.userId,
        message: `Your ${loanWhat} was rejected${reason ? `: ${reason}` : "."}`,
        type: "WARNING", module: "hr", entityType: "loan_request", entityId: req.params.id, targetUrl: "/hr/loan",
      });
      }

      res.json(record);
    } catch (error) {
      console.error("Error rejecting loan request:", error);
      res.status(500).json({ error: "Failed to reject loan request" });
    }
  });

  // PATCH /api/loans/:id/complete - Mark loan as completed
  app.patch("/api/loans/:id/complete", requireActionPermission("loan.complete", { allowRole: isManagerialRole, message: "You are not authorized to complete loans." }), async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      // Marking a loan complete is a managerial/accounts action.
      if (!isManagerialRole(callerRole(req))) {
        return res.status(403).json({ error: "You are not authorized to complete loans." });
      }
      const record = await loanRepository.markAsCompleted(req.params.id);

      if (!record) {
        return res.status(400).json({
          error: "Cannot complete this loan. It may not exist or is not fully approved."
        });
      }

      await ActivityLogService.log({
        userId: req.user.userId,
        action: "LOAN_COMPLETED",
        resourceType: "loan_request",
        resourceId: req.params.id,
        details: `Marked completed by admin`,
      });

      {
      const loanAmt = Number((record as any).amount) || 0;
      const loanWhat = loanAmt ? `loan request of Rs ${Math.round(loanAmt).toLocaleString()}` : "loan request";
      void notifyUserIds([(record as any).userId], {
        actorId: req.user.userId,
        message: `Your loan${loanAmt ? ` of Rs ${Math.round(loanAmt).toLocaleString()}` : ""} is marked completed.`,
        type: "SUCCESS", module: "hr", entityType: "loan_request", entityId: req.params.id, targetUrl: "/hr/loan",
      });
      }

      res.json(record);
    } catch (error) {
      console.error("Error completing loan:", error);
      res.status(500).json({ error: "Failed to complete loan" });
    }
  });

  // PATCH /api/loans/:id/pay-installment - Record an installment payment
  app.patch("/api/loans/:id/pay-installment", requireActionPermission("loan.payInstallment", { allowRole: isManagerialRole, message: "You are not authorized to record loan payments." }), async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      // Recording installment payments is a managerial/accounts action.
      if (!isManagerialRole(callerRole(req))) {
        return res.status(403).json({ error: "You are not authorized to record loan payments." });
      }

      const _payParsed = loanPayInstallmentSchema.safeParse(req.body);
      if (!_payParsed.success) {
        return res.status(400).json({ error: "Valid payment amount is required", issues: _payParsed.error.issues });
      }
      const { amount, remaining, status } = _payParsed.data;

      const loan = await loanRepository.findById(req.params.id);
      if (!loan) {
        return res.status(404).json({ error: "Loan not found" });
      }

      if (loan.status !== "HODApproved") {
        return res.status(400).json({ error: "Loan is not active" });
      }
      if (!(amount > 0) && status !== "Complete") {
        return res.status(400).json({ error: "Valid payment amount is required" });
      }

      // Same as old func.php (user_id_loan): remaining = posted Remaning - Pay,
      // status as chosen; a payment row is written to the pay-loan history.
      const currentRemaining = remaining ?? (parseFloat(loan.remainingAmount as string) || 0);
      const paymentAmount = Number(amount);
      const newRemaining = Math.max(0, currentRemaining - paymentAmount);
      const newStatus = status === "Complete" || newRemaining <= 0 ? "Completed" : "HODApproved";

      const client = await pool.connect();
      let record: any;
      try {
        await client.query("BEGIN");
        const upd = await client.query(
          `UPDATE drm.loan_requests SET remaining_amount = $2, status = $3::drm.loan_status, updated_at = now()
            WHERE id = $1 AND status = 'HODApproved'
            RETURNING id, user_id AS "userId", amount, installment_amount AS "installmentAmount",
                      remaining_amount AS "remainingAmount", detail, status`,
          [req.params.id, String(newRemaining), newStatus],
        );
        record = upd.rows[0];
        if (!record) {
          await client.query("ROLLBACK");
          return res.status(400).json({ error: "Failed to update loan" });
        }
        if (paymentAmount > 0) {
          await client.query(
            `INSERT INTO drm.legacy_loan_payments (user_id, legacy_loan_id, amount, paid_at)
             VALUES ($1, $2, $3, now())`,
            [loan.userId, req.params.id, paymentAmount],
          );
        }
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }

      await ActivityLogService.log({
        userId: req.user.userId,
        action: "LOAN_INSTALLMENT_PAID",
        resourceType: "loan_request",
        resourceId: req.params.id,
        details: `Installment amount: ${paymentAmount}, new remaining: ${newRemaining}, status: ${newStatus}`,
      });

      void notifyUserIds([loan.userId], {
        actorId: req.user.userId,
        message: newStatus === "Completed"
          ? `Loan installment${paymentAmount > 0 ? ` of Rs ${Math.round(paymentAmount).toLocaleString()}` : ""} recorded. Your loan is now fully paid.`
          : `Loan installment of Rs ${Math.round(paymentAmount).toLocaleString()} recorded. Remaining: Rs ${Math.round(newRemaining).toLocaleString()}.`,
        type: "INFO", module: "hr", entityType: "loan_request", entityId: req.params.id, targetUrl: "/hr/loan",
      });

      res.json(record);
    } catch (error) {
      console.error("Error recording installment payment:", error);
      res.status(500).json({ error: "Failed to record installment payment" });
    }
  });
}
