/**
 * Bell notifications for workflow actions (approve / reject / assign / submit / verify / project
 * created ...), sent to whoever the action affects. Every helper here is fire-and-forget safe:
 * it never throws, so a failed notification can never fail the action that triggered it.
 *
 * Usage (after the action's own UPDATE succeeded):
 *   notifyFromSql(`select created_by as uid from drm.quotations where id = $1`, [id], {
 *     actorId: req.user.userId, message: "Your quotation ... was approved", type: "SUCCESS",
 *     module: "quotations", entityType: "quotation", entityId: id, targetUrl: "/sales/dashboard" });
 */
import { pool } from "../db";
import { NotificationService, type NotifyUsersOpts } from "../services/notification-service";
import { departmentTypeMatchesFamily, type ProjectDeptFamily } from "@shared/project-department-variants";

export type ActionNotifyOpts = NotifyUsersOpts;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Keep only values that look like drm.users ids (legacy rows sometimes hold names or ints). */
function onlyUserIds(ids: Array<string | null | undefined>): string[] {
  return ids.map((v) => String(v ?? "").trim()).filter((v) => UUID_RE.test(v));
}

/** Notify the given users. */
export async function notifyUserIds(ids: Array<string | null | undefined>, opts: ActionNotifyOpts): Promise<void> {
  try {
    const list = onlyUserIds(ids);
    if (list.length) await NotificationService.notifyUsers(list, opts);
  } catch (e) {
    console.error("[action-notify] notifyUserIds failed:", (e as any)?.message ?? e);
  }
}

/**
 * Notify every user id returned by `sql` (column `uid`; several columns uid, uid2, ... are all
 * used, so one query can return e.g. the assignee and the manager).
 */
export async function notifyFromSql(sql: string, params: unknown[], opts: ActionNotifyOpts): Promise<void> {
  try {
    const { rows } = await pool.query(sql, params as any[]);
    const ids: string[] = [];
    for (const r of rows) for (const [k, v] of Object.entries(r)) if (/^uid\d*$/.test(k) && v != null) ids.push(String(v));
    await notifyUserIds(ids, opts);
  } catch (e) {
    console.error("[action-notify] notifyFromSql failed:", (e as any)?.message ?? e);
  }
}

/**
 * Active users who hold one of `roles` as their main role, or in their roles[] list — but people
 * whose main role is admin / super_admin / hod / super_hod are only matched by their main role
 * (they carry every role in roles[] and would otherwise get every department's notifications).
 */
export async function notifyRoles(roles: string[], opts: ActionNotifyOpts): Promise<void> {
  try {
    const list = roles.map((r) => String(r || "").trim().toLowerCase()).filter(Boolean);
    if (!list.length) return;
    const { rows } = await pool.query<{ id: string }>(
      `select u.id::text as id
         from drm.users u
        where coalesce(u.is_active, true) = true
          and (lower(coalesce(u.role::text, '')) = any($1::text[])
               or (lower(coalesce(u.role::text, '')) not in ('admin', 'super_admin', 'hod', 'super_hod')
                   and exists (select 1 from unnest(coalesce(u.roles, '{}'::text[])) r where lower(r) = any($1::text[]))))
        limit 300`,
      [list],
    );
    await notifyUserIds(rows.map((r) => r.id), opts);
  } catch (e) {
    console.error("[action-notify] notifyRoles failed:", (e as any)?.message ?? e);
  }
}

/**
 * Something new reached the HOD approval queue (quotation confirmed / resubmitted, invoice
 * created as Pending, product-posting invoice PENDING_HOD). The queues are not department
 * scoped, so every active HOD / Super HOD (by main role) is told. Never throws.
 */
export async function notifyHodsOfSubmission(opts: {
  actorId?: string | null;
  what: string; // e.g. "quotation", "invoice INV-00019"
  company?: string | null;
  resubmitted?: boolean;
  module: string;
  entityType: string;
  entityId: string;
}): Promise<void> {
  try {
    let actorName = "";
    if (opts.actorId) {
      const { rows } = await pool.query<{ name: string | null }>(
        `select nullif(trim(name), '') as name from drm.users where id::text = $1::text limit 1`,
        [String(opts.actorId)],
      );
      actorName = rows[0]?.name || "";
    }
    const by = actorName ? `${actorName} ` : "A user ";
    const company = String(opts.company || "").trim();
    const verb = opts.resubmitted ? "resubmitted" : "submitted";
    await notifyRoles(["hod", "super_hod"], {
      actorId: opts.actorId,
      message: `${by}${verb} a ${opts.what}${company ? ` for '${company}'` : ""} for your approval.`,
      type: "INFO",
      module: opts.module,
      entityType: opts.entityType,
      entityId: opts.entityId,
      targetUrl: "/dashboard/hod",
    });
  } catch (e) {
    console.error("[action-notify] notifyHodsOfSubmission failed:", (e as any)?.message ?? e);
  }
}

const FAMILY_MANAGER_ROLES: Record<ProjectDeptFamily, string[]> = {
  product_posting: ["product_posting_manager", "posting_assistant_manager"],
  dnd: ["dd_manager", "dd_assistant_manager"],
  it: ["it_manager"],
  seo_smm: ["seo_smm_manager"],
  software: ["software_manager"],
  service: ["service_manager", "service_assistant_manager"],
  ai: ["ai_manager", "ai_assistant_manager"],
};

const FAMILY_LABEL: Record<ProjectDeptFamily, string> = {
  product_posting: "Product Posting",
  dnd: "D&D",
  it: "IT",
  seo_smm: "SEO/SMM",
  software: "Software",
  service: "Service",
  ai: "AI",
};

/** Manager roles for a project department_type (PRODUCT_POSTING, DND, LEGACY-10, IT, ...). */
export function managerRolesForDepartment(departmentType: string | null | undefined): { roles: string[]; label: string } | null {
  for (const fam of Object.keys(FAMILY_MANAGER_ROLES) as ProjectDeptFamily[]) {
    if (departmentTypeMatchesFamily(departmentType, fam)) return { roles: FAMILY_MANAGER_ROLES[fam], label: FAMILY_LABEL[fam] };
  }
  return null;
}

/**
 * A new project reached a PMS department: tell that department's manager(s), and the project
 * owner (sales person) that the project was created. Looks the project up by id.
 */
export async function notifyProjectCreated(projectId: string | null | undefined, actorId?: string | null): Promise<void> {
  try {
    if (!projectId) return;
    const { rows } = await pool.query(
      `select p.id::text as id, p.name, p.department_type, p.owner_user_id::text as owner,
              coalesce(nullif(trim(c.company_name), ''), nullif(trim(c.company), ''), p.name) as company
         from drm.projects p left join drm.customers c on c.id = p.customer_id
        where p.id::text = $1::text`,
      [String(projectId)],
    );
    const p = rows[0];
    if (!p) return;
    const dept = managerRolesForDepartment(p.department_type);
    if (dept) {
      await notifyRoles(dept.roles, {
        actorId,
        message: `New ${dept.label} project: '${p.name}' for ${p.company}. Please assign it to your team.`,
        type: "INFO",
        module: "pms",
        entityType: "project",
        entityId: p.id,
        targetUrl: "/pms",
      });
    }
  } catch (e) {
    console.error("[action-notify] notifyProjectCreated failed:", (e as any)?.message ?? e);
  }
}

/** Fire-and-forget wrapper: run without awaiting (the helpers above never throw). */
export function fireAndForget(p: Promise<unknown>): void {
  void p.catch(() => undefined);
}
