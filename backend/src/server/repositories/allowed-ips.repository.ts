import { db, pool } from "../db";
import { allowedIps, users, type AllowedIp, type InsertAllowedIp } from "@shared/schema";
import { eq, desc } from "drizzle-orm";
import { ensureAllowedIpUserColumns } from "../utils/allowed-ips-user-columns";

export type AllowedIpWithCreator = AllowedIp & {
  createdBy?: typeof users.$inferSelect;
};

export class AllowedIpsRepository {
  async create(data: InsertAllowedIp): Promise<AllowedIp> {
    const [allowedIp] = await db.insert(allowedIps).values(data as any).returning();
    return allowedIp;
  }

  async findById(id: string): Promise<AllowedIp | undefined> {
    const [result] = await db
      .select()
      .from(allowedIps)
      .where(eq(allowedIps.id, id));

    return result;
  }

  async findByIp(ip_cidr: string): Promise<AllowedIp | undefined> {
    const [allowedIp] = await db.select().from(allowedIps).where(eq(allowedIps.ip_cidr, ip_cidr));
    return allowedIp;
  }

  async findAll(): Promise<
    (AllowedIp & {
      user_id?: string | null;
      user_name?: string | null;
      user_display?: string | null;
    })[]
  > {
    await ensureAllowedIpUserColumns(pool);
    const rows = await db
      .select({
        id: allowedIps.id,
        ip_cidr: allowedIps.ip_cidr,
        description: allowedIps.description,
        is_active: allowedIps.is_active,
        createdAt: allowedIps.createdAt,
        updatedAt: allowedIps.updatedAt,
        userId: allowedIps.userId,
        userName: allowedIps.userName,
        linkedUserName: users.fullName,
        linkedUserNameAlt: users.name,
      })
      .from(allowedIps)
      .leftJoin(users, eq(allowedIps.userId, users.id))
      .orderBy(desc(allowedIps.createdAt));

    return rows.map((r) => {
      const display =
        r.userName?.trim() ||
        r.linkedUserName?.trim() ||
        r.linkedUserNameAlt?.trim() ||
        null;
      return {
        id: r.id,
        ip_cidr: r.ip_cidr,
        description: r.description,
        is_active: r.is_active,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        userId: r.userId,
        userName: r.userName,
        user_id: r.userId,
        user_name: display,
        user_display: display,
      } as AllowedIp & { user_id?: string | null; user_name?: string | null; user_display?: string | null };
    });
  }

  async update(id: string, data: Partial<InsertAllowedIp>): Promise<AllowedIp | undefined> {
    const [updated] = await db
      .update(allowedIps)
      .set(data)
      .where(eq(allowedIps.id, id))
      .returning();
    return updated;
  }

  async delete(id: string): Promise<boolean> {
    const result = await db.delete(allowedIps).where(eq(allowedIps.id, id));
    return result.rowCount! > 0;
  }
  /** Login gate: true when `ip` matches an ACTIVE row (exact IP or IPv4 CIDR like 10.0.0.0/24). */
  async isLoginIpAllowed(ip: string): Promise<boolean> {
    const clean = String(ip || "").trim().replace(/^::ffff:/, "");
    if (!clean) return false;
    const { rows } = await pool.query(
      `SELECT ip_cidr FROM drm.allowed_ips WHERE is_active IS TRUE`,
    );
    return rows.some((r: any) => ipMatches(clean, String(r.ip_cidr || "")));
  }

  async isIpAllowed(ip: string): Promise<boolean> {
    const allowedIp = await this.findByIp(ip);
    return !!allowedIp;
  }
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null;
    n = n * 256 + Number(p);
  }
  return n;
}

function ipMatches(ip: string, rule: string): boolean {
  const r = rule.trim().replace(/^::ffff:/, "");
  if (!r) return false;
  if (!r.includes("/")) return r === ip;
  const [base, bitsStr] = r.split("/");
  const bits = Number(bitsStr);
  const a = ipv4ToInt(ip);
  const b = ipv4ToInt(base);
  if (a === null || b === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  if (bits === 0) return true;
  const shift = 32 - bits;
  return Math.floor(a / 2 ** shift) === Math.floor(b / 2 ** shift);
}

export const allowedIpsRepository = new AllowedIpsRepository();
