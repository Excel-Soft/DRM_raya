/**
 * Leave lists / decisions for managers are limited to their own team (2026-12-28, user):
 * a Software Manager (or any manager role) sees only the leaves of people whose manager they
 * are in drm.user_team_members (seeded from the old DRM "underWork"). Admin, HOD, Super HOD
 * and Account Manager (HR / payroll) still see everyone.
 */
import type { Request } from "express";
import { pool } from "../db";
import { normalizeRole } from "./role-utils";

const SEES_ALL = new Set(["admin", "super_admin", "hod", "super_hod", "account_manager"]);

export function leaveSeesAll(req: Request): boolean {
  const u: any = (req as any).user || {};
  return SEES_ALL.has(normalizeRole(String(u.activeRoleId ?? u.roleId ?? u.role ?? "")) || "");
}

/** drm.users ids of my team members. */
export async function myTeamMemberIds(req: Request): Promise<Set<string>> {
  const me = String((req as any).user?.userId || "");
  if (!me) return new Set();
  const { rows } = await pool.query<{ id: string }>(
    `SELECT member_id::text AS id FROM drm.user_team_members WHERE manager_id::text = $1 AND member_id::text <> $1`,
    [me],
  );
  return new Set(rows.map((r) => r.id));
}

/** True when the caller may decide this leave request (everyone-roles, or it is a team member's). */
export async function canDecideLeave(req: Request, leaveId: string): Promise<boolean> {
  if (leaveSeesAll(req)) return true;
  const { rows } = await pool.query<{ uid: string }>(
    `SELECT user_id::text AS uid FROM drm.leave_requests WHERE id::text = $1`, [leaveId]);
  if (!rows[0]) return true; // let the route answer "not found"/no-op as before
  return (await myTeamMemberIds(req)).has(rows[0].uid);
}
