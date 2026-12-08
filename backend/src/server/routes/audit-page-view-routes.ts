// Page-view audit: the app reports every page a logged-in user opens, so Admin → Audit Logs
// shows "viewed" entries next to the add / edit / delete entries written by auto-audit.
// Only pages are logged (not every API call, which would flood the log with polling).
// Same user + same page within 30 s is written once.
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { setPresencePage } from "../services/presence.service";

const MAX_PATH = 300;

export function registerAuditPageViewRoutes(app: Express) {
  app.post("/api/audit/page-view", async (req: Request, res: Response) => {
    try {
      const u = req.user as any;
      const actor = u?.impersonatorId || u?.userId;
      if (!actor) return res.status(401).json({ error: "Not authenticated" });
      const path = String(req.body?.path ?? "").trim().slice(0, MAX_PATH);
      if (!path.startsWith("/") || path.startsWith("/auth")) return res.status(204).end();
      const title = String(req.body?.title ?? "").trim().slice(0, 150) || path;
      const module = String(req.body?.module ?? "").trim().slice(0, 60) || null;
      setPresencePage(actor, path, title);
      const details = JSON.stringify({
        module,
        source: "view",
        title,
        path,
        activeRole: u?.activeRoleId || u?.roleId,
        ...(u?.impersonatorId ? { impersonatedUserId: u.userId } : {}),
        ip: String(req.ip || "").replace(/^::ffff:/, ""),
        userAgent: String(req.headers["user-agent"] || "").slice(0, 300),
      });
      await pool.query(
        `INSERT INTO drm.activity_logs (user_id, action, resource_type, resource_id, details)
         SELECT $1::uuid, 'page.view', 'page', $2::text, $3
          WHERE EXISTS (SELECT 1 FROM drm.users WHERE id = $1::uuid)
            AND NOT EXISTS (SELECT 1 FROM drm.activity_logs
                             WHERE user_id = $1::uuid AND action = 'page.view' AND resource_id = $2::text
                               AND created_at > now() - interval '30 seconds')`,
        [actor, path, details],
      );
      res.status(204).end();
    } catch (err) {
      console.warn("[audit] page view failed:", (err as Error)?.message);
      res.status(204).end(); // never disturb the page for an audit write
    }
  });
}
