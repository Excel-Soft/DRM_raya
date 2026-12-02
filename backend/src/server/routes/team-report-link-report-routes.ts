/**
 * Team Report → LINK REPORT routes.
 *
 * Real, DB-backed. Mounted AFTER auth + IP + URL-permission middleware, so all
 * routes require an authenticated user. Access is additionally scoped here:
 *   - admin / super_hod / hod / account_manager -> all users in dropdown
 *   - product_posting_manager -> Product Posting team (executives + managers)
 *   - everyone else -> self only (and cannot verify commission unless managerial)
 *
 * Base path:  /api/team-report/link-report
 * Alias path: /api/posting-data/link-report   (compatibility with the page URL)
 */
import type { Express, Request, Response } from "express";
import { normalizeRole, isManagerialRole, ROLES } from "../utils/role-utils";
import {
  listUsersForReport,
  listLinkReport,
  getVerification,
  verifyCommission,
  confirmCommission,
  createLinkReport,
  verifyLink,
  getLinkReportSummary,
} from "./services/link-report.service";
import { ActivityLogService } from "./services/activity-service";
import { pool } from "../db";
import { DEPARTMENT_TEAM_ROLES, listDepartmentTeamIds } from "../middleware/penalty-permission";

/** Roles that may pick any user on Link Report (legacy linkreport.php admin/HOD/account view). */
const LINK_REPORT_ALL_USERS_ROLES: string[] = [
  ROLES.ADMIN,
  ROLES.SUPER_HOD,
  ROLES.HOD,
  ROLES.ACCOUNT_MANAGER,
];

function getUserId(req: Request): string | undefined {
  return (req.user as any)?.userId || (req.user as any)?.id;
}
function getActiveRole(req: Request): string {
  return normalizeRole((req.user as any)?.activeRoleId || (req.user as any)?.roleId);
}
function canListAllUsersForLinkReport(role: string): boolean {
  return LINK_REPORT_ALL_USERS_ROLES.includes(role);
}
function isHod(role: string): boolean {
  return role === ROLES.HOD;
}
/**
 * Who may verify commission: full-access, HOD, and managerial roles (not
 * executives). Exported (P02-002) so it can be tested directly against
 * `report-permission.ts`'s `link_report` matrix entry, the same way
 * `project-report-routes.ts` already exports `canViewProjectReport` for that
 * purpose — proves the two can't silently drift again, rather than just
 * asserting they currently happen to agree.
 */
export function canVerify(role: string): boolean {
  return canListAllUsersForLinkReport(role) || isManagerialRole(role);
}

/** Returns the list of user ids this requester may view, or null for "all". */
async function getAllowedUserIds(req: Request): Promise<string[] | null> {
  const myId = getUserId(req);
  if (!myId) return [];
  const role = getActiveRole(req);
  if (canListAllUsersForLinkReport(role)) return null;
  if (role === ROLES.PRODUCT_POSTING_MANAGER) {
    const team = await listProductPostingTeamIds();
    return Array.from(new Set([String(myId), ...team]));
  }
  // Every other department manager (D&D, SEO/SMM, IT, Software) sees their own team — the same
  // role-based team the Add Penalty and Task System pickers use.
  const teamRoles = DEPARTMENT_TEAM_ROLES[role];
  if (teamRoles) {
    const team = await listDepartmentTeamIds(teamRoles);
    return Array.from(new Set([String(myId), ...team]));
  }
  return [String(myId)];
}

/**
 * Product Posting team for the manager's Link Report: active users holding the
 * Product Posting Executive or Product Posting Manager role — old DRM role ids
 * 37 / 35 in users.role_id ("35,36,37") or the role keys.
 */
async function listProductPostingTeamIds(): Promise<string[]> {
  const { rows } = await pool.query(
    `SELECT id::text AS id
       FROM drm.users
      WHERE is_active = true
        AND (
          EXISTS (
            SELECT 1 FROM unnest(string_to_array(coalesce(role_id, ''), ',')) AS r(v)
             WHERE lower(btrim(r.v)) IN ('35', '37', 'product_posting_executive', 'product_posting_manager')
          )
          OR lower(coalesce(role, '')) IN ('product_posting_executive', 'product_posting_manager')
        )`,
  );
  return rows.map((r: any) => String(r.id));
}

function canViewUser(allowed: string[] | null, userId: string): boolean {
  if (allowed === null) return true;
  return allowed.includes(String(userId));
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function badRequest(res: Response, message: string) {
  return res.status(400).json({ error: "BadRequest", message });
}

function registerLinkReportRoutes(app: Express, base: string) {
  // GET users for the dropdown (scoped).
  app.get(`${base}/users`, async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      const allowed = await getAllowedUserIds(req);
      const users = await listUsersForReport(allowed);
      res.json({ users });
    } catch (err) {
      console.error("[link-report] /users error", err);
      res.status(500).json({ error: "InternalError", message: "Failed to fetch users" });
    }
  });

  // GET the link report for a user + date range.
  app.get(`${base}`, async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      const role = getActiveRole(req);
      const myId = getUserId(req);
      const allowed = await getAllowedUserIds(req);

      // Self-only callers always view their own report.
      let userId = req.query.userId ? String(req.query.userId) : "";
      if (allowed !== null && allowed.length === 1 && allowed[0] === String(myId)) {
        userId = String(myId);
      }
      if (!userId) return badRequest(res, "userId is required");
      if (!canViewUser(allowed, userId)) {
        return res.status(403).json({ error: "Forbidden", message: "You cannot view this user's report" });
      }

      const startDate = req.query.startDate ? String(req.query.startDate) : "";
      const endDate = req.query.endDate ? String(req.query.endDate) : "";
      if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate)) {
        return badRequest(res, "startDate and endDate are required (YYYY-MM-DD)");
      }
      if (startDate > endDate) {
        return badRequest(res, "startDate must be on or before endDate");
      }

      const rows = await listLinkReport(userId, startDate, endDate);
      const verification = await getVerification(userId, startDate, endDate);
      const summary = await getLinkReportSummary(userId, startDate, endDate);

      res.json({
        filters: { userId, startDate, endDate },
        rows,
        summary: {
          total: summary.actualLinks,
          totalLinks: summary.totalLinks,
          totalDuplicates: summary.totalDuplicates,
          actualLinks: summary.actualLinks,
          reward: verification ? Number(verification.reward) : summary.reward,
          commissionVerified: verification?.status === "Verified",
          commissionPending: verification?.status === "Pending",
          verificationId: verification ? verification.id : null,
        },
        canVerify: canVerify(role),
        isSelf: String(myId) === userId,
      });
    } catch (err) {
      console.error("[link-report] list error", err);
      res.status(500).json({ error: "InternalError", message: "Failed to fetch link report" });
    }
  });

  // POST verify commission for a user + date range.
  app.post(`${base}/verify-commission`, async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      const role = getActiveRole(req);
      if (!canVerify(role)) {
        return res.status(403).json({ error: "Forbidden", message: "You are not authorized to verify commission" });
      }
      const myId = getUserId(req);
      const allowed = await getAllowedUserIds(req);

      const userId = req.body?.userId ? String(req.body.userId) : "";
      const startDate = req.body?.startDate ? String(req.body.startDate) : "";
      const endDate = req.body?.endDate ? String(req.body.endDate) : "";

      if (!userId) return badRequest(res, "userId is required");
      if (!canViewUser(allowed, userId)) {
        return res.status(403).json({ error: "Forbidden", message: "You cannot verify this user's report" });
      }
      if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate)) {
        return badRequest(res, "startDate and endDate are required (YYYY-MM-DD)");
      }
      if (startDate > endDate) {
        return badRequest(res, "startDate must be on or before endDate");
      }

      const result = await verifyCommission({
        userId,
        verifiedByUserId: String(myId),
        startDate,
        endDate,
      });
      // Audit fix (P00): verify-commission is a financial approval-like action
      // that previously had no audit trail at all.
      void ActivityLogService.log({
        userId: String(myId),
        action: "link_report.verify_commission",
        resourceType: "link_report_verification",
        resourceId: result?.id ? String(result.id) : userId,
        details: JSON.stringify({ forUserId: userId, startDate, endDate, reward: result?.reward }),
      });
      res.json({ success: true, verification: result });
    } catch (err: any) {
      if (err?.statusCode === 400) return badRequest(res, err.message);
      console.error("[link-report] verify-commission error", err);
      res.status(500).json({ error: "InternalError", message: "Failed to verify commission" });
    }
  });

  // POST the link-submitter's own confirmation of a Pending commission request.
  app.post(`${base}/:id/confirm`, async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      const myId = getUserId(req);
      const result = await confirmCommission(req.params.id, String(myId));
      void ActivityLogService.log({
        userId: String(myId),
        action: "link_report.confirm_commission",
        resourceType: "link_report_verification",
        resourceId: req.params.id,
        details: JSON.stringify({ reward: result?.reward }),
      });
      res.json({ success: true, verification: result });
    } catch (err: any) {
      if (err?.statusCode === 403) return res.status(403).json({ error: "Forbidden", message: err.message });
      if (err?.statusCode === 404) return res.status(404).json({ error: "NotFound", message: err.message });
      console.error("[link-report] confirm-commission error", err);
      res.status(500).json({ error: "InternalError", message: "Failed to confirm commission" });
    }
  });

  // PATCH verify/reject a single link (legacy's per-row Verify/Reject on
  // webxl_task_links) — distinct from verify-commission above, which
  // authorizes paying out a whole date-range batch.
  app.patch(`${base}/:id/verify`, async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      const role = getActiveRole(req);
      if (!canVerify(role)) {
        return res.status(403).json({ error: "Forbidden", message: "You are not authorized to verify links" });
      }
      const myId = getUserId(req);
      const linkId = req.params.id;
      const status = req.body?.status === "Rejected" ? "Rejected" : req.body?.status === "Verified" ? "Verified" : null;
      if (!status) return badRequest(res, "status must be 'Verified' or 'Rejected'");
      const note = typeof req.body?.note === "string" ? req.body.note : undefined;

      const updated = await verifyLink({ linkId, status, verifiedByUserId: String(myId), note });
      void ActivityLogService.log({
        userId: String(myId),
        action: "link_report.verify_link",
        resourceType: "link_report_link",
        resourceId: linkId,
        details: JSON.stringify({ status, note }),
      });
      res.json({ success: true, link: updated });
    } catch (err: any) {
      if (err?.statusCode === 404) return res.status(404).json({ error: "NotFound", message: err.message });
      console.error("[link-report] verify-link error", err);
      res.status(500).json({ error: "InternalError", message: "Failed to verify link" });
    }
  });

  // POST create a manual link report row (optional).
  app.post(`${base}`, async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      const myId = getUserId(req);
      const linkUrl = req.body?.linkUrl ? String(req.body.linkUrl) : "";
      const companyName = req.body?.companyName ? String(req.body.companyName) : "";
      if (!linkUrl) return badRequest(res, "linkUrl is required");
      const created = await createLinkReport({
        submittedByUserId: String(myId),
        companyName,
        linkUrl,
        companyId: req.body?.companyId ? String(req.body.companyId) : null,
      });
      res.status(201).json({ ok: true, ...created });
    } catch (err) {
      console.error("[link-report] create error", err);
      res.status(500).json({ error: "InternalError", message: "Failed to create link report" });
    }
  });
}

export function registerTeamReportLinkReportRoutes(app: Express) {
  registerLinkReportRoutes(app, "/api/team-report/link-report");
  registerLinkReportRoutes(app, "/api/posting-data/link-report");
}
