// Super HOD / Admin "Follow-up Unlock" (2026-12-17).
//
// A service of a company is locked for 60 days to the person whose follow-up / quotation /
// invoice on it is the latest (services/public-pool-followup.service.ts). When the lock comes
// from follow-ups only — no quotation or invoice on that service in the 60 days — Super HOD /
// Admin may unlock it, so anyone can follow it up again. Nothing is deleted: each unlock is a row
// in drm.followup_service_unlocks and the lock is ignored while that unlock is newer than the
// latest follow-up. A new follow-up after the unlock locks the service again (for its writer).
//
//   GET  /api/followup-unlock/customers?search=       find a company
//   GET  /api/followup-unlock/customers/:id/locks     its locked services
//   POST /api/followup-unlock/customers/:id/unlock    { sub, reason }
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { normalizeRole } from "../utils/role-utils";
import {
  rawServiceLocksForCustomer,
  latestServiceUnlocks,
  normServiceName,
} from "../services/public-pool-followup.service";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED = new Set(["super_hod", "admin", "super_admin"]);

function guard(req: Request, res: Response): string | null {
  const u = req.user as any;
  if (!u) { res.status(401).json({ error: "Not authenticated" }); return null; }
  const role = normalizeRole(u.activeRoleId || u.roleId || "");
  if (!ALLOWED.has(role)) { res.status(403).json({ error: "Only Super HOD / Admin can unlock follow-ups." }); return null; }
  return String(u.userId ?? u.id);
}

async function lockRows(customerId: string) {
  const subs = await pool.query(`SELECT id::text AS id, name FROM drm.service_subservices ORDER BY name`);
  const byNorm = new Map<string, { id: string; name: string }>();
  for (const r of subs.rows) {
    const k = normServiceName(String(r.name));
    if (!byNorm.has(k)) byNorm.set(k, { id: String(r.id), name: String(r.name) });
  }
  const [locks, unlocks] = await Promise.all([
    rawServiceLocksForCustomer(customerId, Array.from(byNorm.values()).map((s) => s.name)),
    latestServiceUnlocks(customerId),
  ]);
  return Array.from(locks.values())
    .map((l) => {
      const un = unlocks.get(l.sub);
      const unlocked = !!un && !l.dealAt && un.at >= l.at;
      return {
        sub: l.sub,
        serviceName: byNorm.get(l.sub)?.name ?? l.sub,
        lockedByUserId: l.userId,
        lockedByName: l.userName || "Unknown",
        lastActivityAt: l.at.toISOString(),
        lockedUntil: l.until.toISOString(),
        hasQuotationOrInvoice: !!l.dealAt,
        dealAt: l.dealAt ? l.dealAt.toISOString() : null,
        unlocked,
        unlockedAt: unlocked ? un!.at.toISOString() : null,
        unlockedByName: unlocked ? un!.byName : null,
        unlockReason: unlocked ? un!.reason : null,
        canUnlock: !l.dealAt && !unlocked,
      };
    })
    .sort((a, b) => a.serviceName.localeCompare(b.serviceName));
}

export function registerFollowupUnlockRoutes(app: Express) {
  app.get("/api/followup-unlock/customers", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const search = String(req.query.search ?? "").trim();
    if (search.length < 2) return res.json({ items: [] });
    try {
      const { rows } = await pool.query(
        `SELECT c.id::text AS id, c.company_name AS company, c.drm_id AS "drmId", c.pool_type AS pool,
                coalesce(nullif(trim(u.full_name), ''), u.name) AS owner
           FROM drm.customers c
           LEFT JOIN drm.users u ON u.id = c.owner_user_id
          WHERE coalesce(c.is_deleted, false) = false
            AND (c.company_name ILIKE $1 OR c.account_name ILIKE $1 OR c.drm_id ILIKE $1
                 OR c.phone ILIKE $1 OR c.mobile ILIKE $1 OR c.email ILIKE $1)
          ORDER BY (lower(c.company_name) = lower($2)) DESC, c.company_name
          LIMIT 25`,
        [`%${search}%`, search],
      );
      res.json({ items: rows });
    } catch (e) {
      console.error("[followup-unlock] search failed", e);
      res.status(500).json({ error: "Search failed" });
    }
  });

  app.get("/api/followup-unlock/customers/:id/locks", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const id = String(req.params.id);
    if (!UUID_RE.test(id)) return res.status(400).json({ error: "Invalid customer id" });
    try {
      res.json({ locks: await lockRows(id) });
    } catch (e) {
      console.error("[followup-unlock] locks failed", e);
      res.status(500).json({ error: "Failed to load locks" });
    }
  });

  app.post("/api/followup-unlock/customers/:id/unlock", async (req: Request, res: Response) => {
    const userId = guard(req, res);
    if (!userId) return;
    const id = String(req.params.id);
    const sub = String(req.body?.sub ?? "").trim();
    const reason = String(req.body?.reason ?? "").trim().slice(0, 500) || null;
    if (!UUID_RE.test(id) || !sub) return res.status(400).json({ error: "customer and service are required" });
    try {
      const lock = (await lockRows(id)).find((l) => l.sub === sub);
      if (!lock) return res.status(404).json({ error: "This service is not locked." });
      if (lock.hasQuotationOrInvoice) {
        return res.status(409).json({ error: "A quotation / invoice exists on this service, so it cannot be unlocked." });
      }
      if (lock.unlocked) return res.status(409).json({ error: "Already unlocked." });
      await pool.query(
        `INSERT INTO drm.followup_service_unlocks
           (customer_id, sub, service_name, locked_user_id, locked_user_name, lock_at, unlocked_by, reason)
         VALUES ($1::uuid, $2, $3, $4::uuid, $5, $6::timestamptz, $7::uuid, $8)`,
        [id, sub, lock.serviceName, UUID_RE.test(lock.lockedByUserId) ? lock.lockedByUserId : null,
         lock.lockedByName, lock.lastActivityAt, userId, reason],
      );
      res.json({ success: true, locks: await lockRows(id) });
    } catch (e) {
      console.error("[followup-unlock] unlock failed", e);
      res.status(500).json({ error: "Unlock failed" });
    }
  });
}
