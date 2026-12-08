// DRM Setting → Security → MAC Addresses (drm.allowed_macs, scripts/migration/add-allowed-macs.sql).
// A managed list of allowed device MAC addresses, like the DRM IP list.
// NOT enforced at login yet: a browser cannot read a device's MAC address, so enforcing
// it will need a device-side agent. This module only keeps the list.
//
//   GET    /api/settings/allowed-macs
//   POST   /api/settings/allowed-macs          {mac_address, device_name?, description?, user_id?, user_name?, is_active?}
//   PATCH  /api/settings/allowed-macs/:id      same fields, all optional
//   DELETE /api/settings/allowed-macs/:id
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { requireRole } from "../middleware/auth.middleware";
import { recordAuditLog } from "../services/activity-service";

const BASE = "/api/settings/allowed-macs";
const ADMIN = requireRole("admin", "super_admin");
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BAD_MAC = "Enter a valid MAC address, e.g. AA:BB:CC:DD:EE:FF";

/** "aa-bb-cc-dd-ee-ff", "AABB.CCDD.EEFF", "aabbccddeeff" -> "AA:BB:CC:DD:EE:FF"; null if invalid. */
export function normalizeMac(input: unknown): string | null {
  const hex = String(input ?? "").trim().replace(/[\s:.\-]/g, "").toUpperCase();
  if (!/^[0-9A-F]{12}$/.test(hex)) return null;
  return hex.match(/.{2}/g)!.join(":");
}

const text = (v: unknown, max: number) => {
  const s = String(v ?? "").trim();
  return s ? s.slice(0, max) : null;
};
const actorId = (req: Request) => (req.user as any)?.userId ?? null;
const actorRole = (req: Request) => (req.user as any)?.activeRoleId ?? (req.user as any)?.roleId;

const SELECT = `
  SELECT m.id, m.mac_address, m.device_name, m.description, m.user_id,
         COALESCE(NULLIF(m.user_name, ''), u.full_name, u.name) AS user_name,
         m.is_active, m.created_at AS "createdAt", m.updated_at AS "updatedAt",
         COALESCE(cb.full_name, cb.name) AS "createdByName"
    FROM drm.allowed_macs m
    LEFT JOIN drm.users u ON u.id = m.user_id
    LEFT JOIN drm.users cb ON cb.id = m.created_by`;

async function findOne(id: string) {
  const { rows } = await pool.query(`${SELECT} WHERE m.id = $1`, [id]);
  return rows[0] ?? null;
}

async function validUser(userId: unknown): Promise<string | null | undefined> {
  if (userId === undefined) return undefined;
  if (userId === null || userId === "") return null;
  const id = String(userId);
  if (!UUID_RE.test(id)) throw Object.assign(new Error("Invalid user"), { status: 400 });
  const { rows } = await pool.query(`SELECT 1 FROM drm.users WHERE id = $1`, [id]);
  if (!rows[0]) throw Object.assign(new Error("User not found"), { status: 400 });
  return id;
}

function fail(res: Response, e: any, what: string) {
  if (e?.code === "23505") return res.status(409).json({ error: "This MAC address is already in the list." });
  const status = e?.status ?? 500;
  if (status >= 500) console.error(`[allowed-macs] ${what}:`, e);
  res.status(status).json({ error: e?.status ? e.message : `Failed to ${what}` });
}

function audit(req: Request, action: string, entityId: string, before?: unknown, after?: unknown) {
  recordAuditLog({
    actorUserId: actorId(req) ?? undefined,
    activeRole: actorRole(req),
    action,
    module: "Security",
    entityType: "allowed_mac",
    entityId,
    before,
    after,
    req,
  }).catch(() => {});
}

export function registerAllowedMacsRoutes(app: Express) {
  app.get(BASE, ADMIN, async (_req, res) => {
    try {
      const { rows } = await pool.query(`${SELECT} ORDER BY m.created_at DESC`);
      res.json(rows);
    } catch (e) { fail(res, e, "load MAC addresses"); }
  });

  app.post(BASE, ADMIN, async (req, res) => {
    try {
      const mac = normalizeMac(req.body?.mac_address);
      if (!mac) return res.status(400).json({ error: BAD_MAC });
      const userId = await validUser(req.body?.user_id);
      const { rows } = await pool.query(
        `INSERT INTO drm.allowed_macs (mac_address, device_name, description, user_id, user_name, is_active, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [mac, text(req.body?.device_name, 120), text(req.body?.description, 500), userId ?? null,
         text(req.body?.user_name, 150), req.body?.is_active !== false, actorId(req)],
      );
      const row = await findOne(rows[0].id);
      audit(req, "allowed_mac.create", row.id, undefined, row);
      res.status(201).json(row);
    } catch (e) { fail(res, e, "add MAC address"); }
  });

  app.patch(`${BASE}/:id`, ADMIN, async (req, res) => {
    try {
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: "Not found" });
      const before = await findOne(req.params.id);
      if (!before) return res.status(404).json({ error: "Not found" });
      const sets: string[] = [];
      const vals: unknown[] = [];
      const put = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
      const b = req.body ?? {};
      if (b.mac_address !== undefined) {
        const mac = normalizeMac(b.mac_address);
        if (!mac) return res.status(400).json({ error: BAD_MAC });
        put("mac_address", mac);
      }
      if (b.device_name !== undefined) put("device_name", text(b.device_name, 120));
      if (b.description !== undefined) put("description", text(b.description, 500));
      const userId = await validUser(b.user_id);
      if (userId !== undefined) put("user_id", userId);
      if (b.user_name !== undefined) put("user_name", text(b.user_name, 150));
      if (b.is_active !== undefined) put("is_active", !!b.is_active);
      if (!sets.length) return res.json(before);
      vals.push(req.params.id);
      await pool.query(
        `UPDATE drm.allowed_macs SET ${sets.join(", ")}, updated_at = now() WHERE id = $${vals.length}`,
        vals,
      );
      const after = await findOne(req.params.id);
      audit(req, "allowed_mac.update", req.params.id, before, after);
      res.json(after);
    } catch (e) { fail(res, e, "update MAC address"); }
  });

  app.delete(`${BASE}/:id`, ADMIN, async (req, res) => {
    try {
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: "Not found" });
      const before = await findOne(req.params.id);
      if (!before) return res.status(404).json({ error: "Not found" });
      await pool.query(`DELETE FROM drm.allowed_macs WHERE id = $1`, [req.params.id]);
      audit(req, "allowed_mac.delete", req.params.id, before);
      res.json({ ok: true });
    } catch (e) { fail(res, e, "delete MAC address"); }
  });
}
