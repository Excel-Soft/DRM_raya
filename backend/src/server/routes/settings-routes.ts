import { Router, type Request, type Response, type Express } from "express";
import { authMiddleware, requireRole } from "../middleware/auth.middleware";
import { ATTRIBUTE_DELETE_ROLES, ATTRIBUTE_WRITE_ROLES } from "../utils/attribute-roles";

// Roles copied from the old DRM are named "<Title> [L<n>]"; users point at them through
// the legacy number n in users.role_id ("25" or "25,65"), so the tag must stay on rename.
const LEGACY_ROLE_TAG = /\s*\[L(\d+)\]\s*$/;
import { rolesRepository } from "../repositories/roles.repository";
import { urlPermissionsRepository } from "../repositories/url-permissions.repository";
import { policiesRepository } from "../repositories/policies.repository";
import { allowedIpsRepository } from "../repositories/allowed-ips.repository";
import { ensureAllowedIpUserColumns } from "../utils/allowed-ips-user-columns";
import { pool } from "../db";
import {
  insertRoleSchema,
  insertUrlPermissionSchema,
  insertPolicySchema,
  insertAllowedIpSchema,
} from "@shared/schema";
import { ActivityLogService } from "./services/activity-service";
import { getConfig, patchConfig } from "./services/gm-sales-config.service";
import { AuditLogService } from "./services/audit-log.service";

// Accepts a bare IPv4/IPv6 address or a CIDR block (e.g. 192.168.1.0/24,
// 2001:db8::/32). Kept intentionally conservative — it rejects obviously
// malformed input rather than guaranteeing canonical form.
function isValidIpOrCidr(value: string): boolean {
  const input = (value || "").trim();
  if (!input) return false;
  const [addr, prefix, ...rest] = input.split("/");
  if (rest.length > 0) return false;

  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
  const ipv4Match = addr.match(ipv4);
  if (ipv4Match) {
    const octetsOk = ipv4Match.slice(1).every((o) => Number(o) >= 0 && Number(o) <= 255);
    if (!octetsOk) return false;
    if (prefix === undefined) return true;
    const p = Number(prefix);
    return Number.isInteger(p) && p >= 0 && p <= 32;
  }

  // Loose IPv6 check: hex groups separated by ':' (allowing :: compression).
  const ipv6 = /^[0-9a-fA-F:]+$/;
  if (addr.includes(":") && ipv6.test(addr) && addr.length >= 2) {
    if (prefix === undefined) return true;
    const p = Number(prefix);
    return Number.isInteger(p) && p >= 0 && p <= 128;
  }

  return false;
}

export function registerSettingsRoutes(app: Express) {
  // Auth is enforced globally in `server/routes.ts` (or via MOCK_AUTH when enabled).
  app.use("/api/settings", authMiddleware);

  const settingsRouter = Router();

  // ========================================
  // Roles Routes
  // ========================================

  settingsRouter.get("/roles", async (req: Request, res: Response) => {
    try {
      // Assignable DRM roles only — Job Designation attributes (CEO, Manager, …)
      // live under /api/attributes and must not appear in the role picker.
      const roles = await rolesRepository.findAll();
      res.json(roles);
    } catch (error: any) {
      console.error("Error fetching roles:", error);
      res.status(500).json({ error: "Failed to fetch roles" });
    }
  });

  settingsRouter.get("/roles/:id", async (req: Request, res: Response) => {
    try {
      const role = await rolesRepository.findById(req.params.id);
      if (!role) {
        return res.status(404).json({ error: "Role not found" });
      }
      res.json(role);
    } catch (error: any) {
      console.error("Error fetching role:", error);
      res.status(500).json({ error: "Failed to fetch role" });
    }
  });

  settingsRouter.post("/roles", requireRole(...ATTRIBUTE_WRITE_ROLES), async (req: Request, res: Response) => {
    try {
      const data = insertRoleSchema.parse(req.body);
      data.name = String(data.name ?? "").trim();
      if (!data.name) return res.status(400).json({ error: "Role name is required" });
      if (await rolesRepository.findByName(data.name)) {
        return res.status(409).json({ error: "A role with this name already exists" });
      }
      const role = await rolesRepository.create(data);
      await AuditLogService.record({
        actorUserId: (req as any).user?.userId, action: "roles.create", module: "roles",
        entityType: "Role", entityId: role.id, after: { name: role.name, description: role.description }, req,
      });
      res.status(201).json(role);
    } catch (error: any) {
      console.error("Error creating role:", error);
      res.status(400).json({ error: error.message || "Failed to create role" });
    }
  });

  settingsRouter.patch("/roles/:id", requireRole(...ATTRIBUTE_WRITE_ROLES), async (req: Request, res: Response) => {
    try {
      const data = insertRoleSchema.partial().parse(req.body);
      const existing = await rolesRepository.findById(req.params.id);
      if (!existing) {
        return res.status(404).json({ error: "Role not found" });
      }
      if (data.name !== undefined) {
        let name = String(data.name).trim().replace(LEGACY_ROLE_TAG, "");
        if (!name) return res.status(400).json({ error: "Role name is required" });
        const tag = existing.name.match(LEGACY_ROLE_TAG);
        if (tag) name = `${name} [L${tag[1]}]`;
        const clash = await rolesRepository.findByName(name);
        if (clash && clash.id !== existing.id) {
          return res.status(409).json({ error: "A role with this name already exists" });
        }
        data.name = name;
      }
      const role = await rolesRepository.update(req.params.id, { ...data, updatedAt: new Date() } as any);
      if (!role) {
        return res.status(404).json({ error: "Role not found" });
      }
      await AuditLogService.record({
        actorUserId: (req as any).user?.userId, action: "roles.update", module: "roles",
        entityType: "Role", entityId: role.id,
        before: { name: existing.name, description: existing.description },
        after: { name: role.name, description: role.description }, req,
      });
      res.json(role);
    } catch (error: any) {
      console.error("Error updating role:", error);
      res.status(400).json({ error: error.message || "Failed to update role" });
    }
  });

  settingsRouter.delete("/roles/:id", requireRole(...ATTRIBUTE_DELETE_ROLES), async (req: Request, res: Response) => {
    try {
      const existing = await rolesRepository.findById(req.params.id);
      if (!existing) {
        return res.status(404).json({ error: "Role not found" });
      }
      const tag = existing.name.match(LEGACY_ROLE_TAG);
      if (tag) {
        const { rows } = await pool.query(
          `SELECT count(*)::int AS n FROM drm.users
            WHERE $1 = ANY(string_to_array(replace(coalesce(role_id, ''), ' ', ''), ','))`,
          [tag[1]],
        );
        if (rows[0]?.n > 0) {
          return res.status(409).json({
            error: `This role is assigned to ${rows[0].n} user${rows[0].n === 1 ? "" : "s"}. Change their role first.`,
          });
        }
      }
      const deleted = await rolesRepository.delete(req.params.id);
      if (deleted) {
        await AuditLogService.record({
          actorUserId: (req as any).user?.userId, action: "roles.delete", module: "roles",
          entityType: "Role", entityId: existing.id,
          before: { name: existing.name, description: existing.description }, req,
        });
      }
      if (!deleted) {
        return res.status(404).json({ error: "Role not found" });
      }
      res.status(204).send();
    } catch (error: any) {
      console.error("Error deleting role:", error);
      res.status(500).json({ error: "Failed to delete role" });
    }
  });

  // ========================================
  // URL Permissions Routes
  // ========================================

  settingsRouter.get("/url-permissions", async (req: Request, res: Response) => {
    try {
      const permissions = await urlPermissionsRepository.findAll();
      res.json(permissions);
    } catch (error: any) {
      console.error("Error fetching URL permissions:", error);
      res.status(500).json({ error: "Failed to fetch URL permissions" });
    }
  });

  settingsRouter.get("/url-permissions/:id", async (req: Request, res: Response) => {
    try {
      const permission = await urlPermissionsRepository.findById(req.params.id);
      if (!permission) {
        return res.status(404).json({ error: "URL permission not found" });
      }
      res.json(permission);
    } catch (error: any) {
      console.error("Error fetching URL permission:", error);
      res.status(500).json({ error: "Failed to fetch URL permission" });
    }
  });

  settingsRouter.post("/url-permissions", async (req: Request, res: Response) => {
    try {
      const data = insertUrlPermissionSchema.parse(req.body);
      // Upsert by path (create if not exists, update if exists)
      const permission = await urlPermissionsRepository.upsertByPath(data.path, data);
      res.status(201).json(permission);
    } catch (error: any) {
      console.error("Error creating/updating URL permission:", error);
      res.status(400).json({ error: error.message || "Failed to create/update URL permission" });
    }
  });

  settingsRouter.patch("/url-permissions/:id", async (req: Request, res: Response) => {
    try {
      const data = insertUrlPermissionSchema.partial().parse(req.body);
      const permission = await urlPermissionsRepository.update(req.params.id, data);
      if (!permission) {
        return res.status(404).json({ error: "URL permission not found" });
      }
      res.json(permission);
    } catch (error: any) {
      console.error("Error updating URL permission:", error);
      res.status(400).json({ error: error.message || "Failed to update URL permission" });
    }
  });

  settingsRouter.delete("/url-permissions/:id", async (req: Request, res: Response) => {
    try {
      const deleted = await urlPermissionsRepository.delete(req.params.id);
      if (!deleted) {
        return res.status(404).json({ error: "URL permission not found" });
      }
      res.status(204).send();
    } catch (error: any) {
      console.error("Error deleting URL permission:", error);
      res.status(500).json({ error: "Failed to delete URL permission" });
    }
  });

  // ========================================
  // Policies Routes
  // ========================================

  settingsRouter.get("/policies", async (req: Request, res: Response) => {
    try {
      const policies = await policiesRepository.findAll();
      res.json(policies);
    } catch (error: any) {
      console.error("Error fetching policies:", error);
      res.status(500).json({ error: "Failed to fetch policies" });
    }
  });

  settingsRouter.get("/policies/:key", async (req: Request, res: Response) => {
    try {
      const policy = await policiesRepository.findByKey(req.params.key);
      if (!policy) {
        return res.status(404).json({ error: "Policy not found" });
      }
      res.json(policy);
    } catch (error: any) {
      console.error("Error fetching policy:", error);
      res.status(500).json({ error: "Failed to fetch policy" });
    }
  });

  settingsRouter.post("/policies", async (req: Request, res: Response) => {
    try {
      const data = insertPolicySchema.parse(req.body);
      // Upsert by key (create if not exists, update if exists)
      const policy = await policiesRepository.upsertByKey(data.key, data);
      res.status(201).json(policy);
    } catch (error: any) {
      console.error("Error creating/updating policy:", error);
      res.status(400).json({ error: error.message || "Failed to create/update policy" });
    }
  });

  settingsRouter.patch("/policies/:key", async (req: Request, res: Response) => {
    try {
      const existing = await policiesRepository.findByKey(req.params.key);
      if (!existing) {
        return res.status(404).json({ error: "Policy not found" });
      }
      const data = insertPolicySchema.partial().parse(req.body);
      const policy = await policiesRepository.update(existing.id, data);
      res.json(policy);
    } catch (error: any) {
      console.error("Error updating policy:", error);
      res.status(400).json({ error: error.message || "Failed to update policy" });
    }
  });

  settingsRouter.delete("/policies/:key", async (req: Request, res: Response) => {
    try {
      const existing = await policiesRepository.findByKey(req.params.key);
      if (!existing) {
        return res.status(404).json({ error: "Policy not found" });
      }
      const deleted = await policiesRepository.delete(existing.id);
      if (!deleted) {
        return res.status(404).json({ error: "Policy not found" });
      }
      res.status(204).send();
    } catch (error: any) {
      console.error("Error deleting policy:", error);
      res.status(500).json({ error: "Failed to delete policy" });
    }
  });

  // ========================================
  // Allowed IPs Routes
  // ========================================

  async function resolveAllowedIpUserFields(body: {
    user_id?: string | null;
    userId?: string | null;
    user_name?: string | null;
    userName?: string | null;
  }): Promise<{ userId: string | null; userName: string | null }> {
    const rawId = body.user_id ?? body.userId ?? null;
    const userId = rawId && String(rawId).trim() ? String(rawId).trim() : null;
    let userName =
      body.user_name != null
        ? String(body.user_name).trim()
        : body.userName != null
          ? String(body.userName).trim()
          : "";
    if (userId) {
      const u = await pool.query(
        `SELECT coalesce(full_name, name, username) AS n FROM drm.users WHERE id = $1 LIMIT 1`,
        [userId],
      );
      if (u.rows[0]?.n) userName = String(u.rows[0].n).trim();
    }
    return { userId, userName: userName || null };
  }

  settingsRouter.get("/allowed-ips", async (req: Request, res: Response) => {
    try {
      await ensureAllowedIpUserColumns(pool);
      const allowedIps = await allowedIpsRepository.findAll();
      res.json(allowedIps);
    } catch (error: any) {
      console.error("Error fetching allowed IPs:", error);
      res.status(500).json({ error: "Failed to fetch allowed IPs" });
    }
  });

  settingsRouter.get("/allowed-ips/:id", async (req: Request, res: Response) => {
    try {
      const allowedIp = await allowedIpsRepository.findById(req.params.id);
      if (!allowedIp) {
        return res.status(404).json({ error: "Allowed IP not found" });
      }
      res.json(allowedIp);
    } catch (error: any) {
      console.error("Error fetching allowed IP:", error);
      res.status(500).json({ error: "Failed to fetch allowed IP" });
    }
  });

  settingsRouter.post("/allowed-ips", async (req: Request, res: Response) => {
    try {
      await ensureAllowedIpUserColumns(pool);
      const data = insertAllowedIpSchema.parse(req.body);
      const { userId, userName } = await resolveAllowedIpUserFields(req.body);
      const ipCidr = data.ip_cidr?.trim();
      if (!ipCidr || !isValidIpOrCidr(ipCidr)) {
        return res.status(400).json({ error: "Enter a valid IP address or CIDR block (e.g. 203.0.113.5 or 192.168.1.0/24)." });
      }
      const existing = await allowedIpsRepository.findByIp(ipCidr);
      if (existing) {
        return res.status(409).json({ error: "This IP/CIDR is already in the allowed list." });
      }
      const allowedIp = await allowedIpsRepository.create({
        ...data,
        ip_cidr: ipCidr,
        userId,
        userName,
      });
      await ActivityLogService.log({
        userId: req.user?.userId,
        action: "allowed_ip.create",
        resourceType: "allowed_ip",
        resourceId: allowedIp.id,
        details: `Added allowed IP ${allowedIp.ip_cidr}`,
      });
      res.status(201).json(allowedIp);
    } catch (error: any) {
      console.error("Error creating allowed IP:", error);
      res.status(400).json({ error: error.message || "Failed to create allowed IP" });
    }
  });

  settingsRouter.patch("/allowed-ips/:id", async (req: Request, res: Response) => {
    try {
      await ensureAllowedIpUserColumns(pool);
      const data = insertAllowedIpSchema.partial().parse(req.body);
      const userFields =
        "user_id" in req.body || "userId" in req.body || "user_name" in req.body || "userName" in req.body
          ? await resolveAllowedIpUserFields(req.body)
          : null;
      if (data.ip_cidr !== undefined) {
        const ipCidr = data.ip_cidr?.trim();
        if (!ipCidr || !isValidIpOrCidr(ipCidr)) {
          return res.status(400).json({ error: "Enter a valid IP address or CIDR block (e.g. 203.0.113.5 or 192.168.1.0/24)." });
        }
        const existing = await allowedIpsRepository.findByIp(ipCidr);
        if (existing && existing.id !== req.params.id) {
          return res.status(409).json({ error: "This IP/CIDR is already in the allowed list." });
        }
        data.ip_cidr = ipCidr;
      }
      const allowedIp = await allowedIpsRepository.update(req.params.id, {
        ...data,
        ...(userFields ? { userId: userFields.userId, userName: userFields.userName } : {}),
        updatedAt: new Date(),
      } as any);
      if (!allowedIp) {
        return res.status(404).json({ error: "Allowed IP not found" });
      }
      await ActivityLogService.log({
        userId: req.user?.userId,
        action: "allowed_ip.update",
        resourceType: "allowed_ip",
        resourceId: allowedIp.id,
        details: `Updated allowed IP ${allowedIp.ip_cidr} (active=${allowedIp.is_active})`,
      });
      res.json(allowedIp);
    } catch (error: any) {
      console.error("Error updating allowed IP:", error);
      res.status(400).json({ error: error.message || "Failed to update allowed IP" });
    }
  });

  settingsRouter.delete("/allowed-ips/:id", async (req: Request, res: Response) => {
    try {
      const target = await allowedIpsRepository.findById(req.params.id);
      const deleted = await allowedIpsRepository.delete(req.params.id);
      if (!deleted) {
        return res.status(404).json({ error: "Allowed IP not found" });
      }
      await ActivityLogService.log({
        userId: req.user?.userId,
        action: "allowed_ip.delete",
        resourceType: "allowed_ip",
        resourceId: req.params.id,
        details: `Removed allowed IP ${target?.ip_cidr ?? req.params.id}`,
      });
      res.status(204).send();
    } catch (error: any) {
      console.error("Error deleting allowed IP:", error);
      res.status(500).json({ error: "Failed to delete allowed IP" });
    }
  });

  // ========================================
  // GM Sales Workflow Config Routes (MD-8 Admin Feature Toggle Controls)
  // ========================================
  settingsRouter.get("/gm-sales-config", async (req: Request, res: Response) => {
    try {
      const data = await getConfig();
      res.json(data);
    } catch (error: any) {
      console.error("Error fetching GM sales config:", error);
      res.status(500).json({ error: "Failed to fetch GM sales config" });
    }
  });

  settingsRouter.patch("/gm-sales-config", async (req: Request, res: Response) => {
    try {
      const userId = (req.user as any)?.userId;
      const userRole = String((req.user as any)?.activeRoleId || (req.user as any)?.roleId || "").toLowerCase();
      if (!["admin", "super_hod"].includes(userRole)) {
        return res.status(403).json({ error: "Only Admins and Super HODs can update GM sales configuration." });
      }

      const result = await patchConfig(req.body, userId);
      await AuditLogService.record({
        actorUserId: userId,
        actorRole: userRole,
        action: "gm_sales_config.update",
        module: "settings",
        entityType: "gm_sales_config",
        entityId: "system",
        after: result.config,
        reason: "Administrative configuration update",
        req,
      });

      res.json({ success: true, ...result });
    } catch (error: any) {
      console.error("Error updating GM sales config:", error);
      res.status(400).json({ error: error.message || "Failed to update GM sales config" });
    }
  });

  // Register the settings router
  app.use("/api/settings", settingsRouter);
}
