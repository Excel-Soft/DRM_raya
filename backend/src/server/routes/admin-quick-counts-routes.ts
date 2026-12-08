/**
 * Counts shown next to the Admin dashboard "Quick Entries" (old DRM admin
 * "Important" box). Only counts whose old func.php formula is known are served:
 *
 *   penalties   AccountDashPenalty(): this month's penalties → "count(amount)"
 *               (old webxl_penalty, MONTH/YEAR(date) = now; here drm.penalties,
 *               excluding deleted / voided rows), Pakistan calendar month.
 *   activeTeam  AccountDashActiveStaff(): users whose roleId != 54
 *               (drm.users.role_id keeps the old roleId).
 *
 * The other old counts (Increment, In Service, Delay Projects, Loan Request,
 * Related Customer, Target Overview) come from the old admin dashboard view,
 * which is not available yet; they are left out rather than guessed.
 */
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { normalizeRole } from "../utils/role-utils";

const ALLOWED_ROLES = new Set(["admin", "super_admin", "super_hod", "hod"]);

export function registerAdminQuickCountsRoutes(app: Express) {
  app.get("/api/dashboard/admin-quick-counts", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ success: false, message: "Not authenticated" });
      const role = normalizeRole((req.user as any).activeRoleId || (req.user as any).roleId);
      if (!ALLOWED_ROLES.has(role)) return res.status(403).json({ success: false, message: "Not allowed" });

      const [penalties, activeTeam] = await Promise.all([
        pool.query(
          `WITH m AS (SELECT date_trunc('month', (now() AT TIME ZONE 'Asia/Karachi'))::date AS start)
           SELECT count(*)::int AS n, coalesce(sum(p.amount), 0)::float AS amount
             FROM drm.penalties p, m
            WHERE p.deleted_at IS NULL AND p.voided_at IS NULL
              AND coalesce(p.penalty_date, p.created_at::date) >= m.start
              AND coalesce(p.penalty_date, p.created_at::date) < (m.start + interval '1 month')::date`,
        ),
        pool.query(`SELECT count(*)::int AS n FROM drm.users WHERE btrim(coalesce(role_id, '')) <> '54'`),
      ]);

      const pen = penalties.rows[0] ?? {};
      res.json({
        success: true,
        counts: {
          penalties: `${Number(pen.n ?? 0)}(${Math.round(Number(pen.amount ?? 0))})`,
          activeTeam: String(Number(activeTeam.rows[0]?.n ?? 0)),
        },
      });
    } catch (err) {
      console.error("Error loading admin quick counts", err);
      res.status(500).json({ success: false, message: "Failed to load counts" });
    }
  });
}
