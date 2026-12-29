// Role Definitions — re-exported from shared/roles.ts (the single source of
// truth) so that shared/ modules can depend on ROLES without importing
// server/, while every existing consumer of this module keeps working
// unchanged.
export { ROLES, type RoleKey } from "@shared/roles";
import { ROLES, type RoleKey } from "@shared/roles";
import { canonicalRoleKey, LEGACY_ROLE_KEYS } from "@shared/legacy-role-keys";

/** Canonical keys from ROLES + legacy L-map — must not pass through fuzzy rules below. */
const KNOWN_ROLE_KEYS = new Set<string>([
  ...Object.values(ROLES),
  ...Object.values(LEGACY_ROLE_KEYS),
]);

export function normalizeRole(role: string): RoleKey {
  if (!role) return ROLES.SALES_EXECUTIVE;
  role = canonicalRoleKey(role);
  if (!role) return ROLES.SALES_EXECUTIVE;
  if (KNOWN_ROLE_KEYS.has(role)) return role as RoleKey;

  // Unify separators (spaces AND hyphens) so hyphenated and spaced variants
  // normalize identically (e.g. "super-hod" -> "super_hod"), and collapse the
  // various "design & development" spellings (d&d / dnd / d_d / d-d) to "dd".
  let normalized = role.toLowerCase().trim()
    .replace(/d\s*&\s*d/g, 'dd') // 'd & d' / 'd&d' -> 'dd'
    .replace(/&/g, '')
    .replace(/[\s-]+/g, '_')      // spaces AND hyphens -> '_'
    .replace(/_+/g, '_')
    .replace(/(^|_)d_?n_?d(?=_|$)/g, '$1dd') // 'dnd' / 'd_n_d' -> 'dd'
    .replace(/(^|_)d_d(?=_|$)/g, '$1dd');    // 'd_d' (incl former 'd-d') -> 'dd'

  if (normalized === "admin" || normalized === "administrator" || normalized === "adm" || normalized === "super_admin") return ROLES.ADMIN;
  if (normalized === "super_hod" || normalized.includes("super_hod")) return ROLES.SUPER_HOD;
  if (normalized === "hod" || normalized.includes("head")) return ROLES.HOD;
  if (normalized === "service_executive") return ROLES.SERVICE_EXECUTIVE;
  if (normalized === "service_manager" || normalized === "service") return ROLES.SERVICE_MANAGER;
  if (normalized === "service_executive" || normalized.includes("service") && normalized.includes("exec")) return ROLES.SERVICE_EXECUTIVE;
  // AI Department: "AI Manager" / "ai_assistant_manager" / "AI Executive". Must run before
  // the generic "assistant" → sales_assistant_manager fallback below.
  if (/^ai(_|$)/.test(normalized)) {
    if (normalized.includes("exec")) return ROLES.AI_EXECUTIVE;
    if (normalized.includes("assistant")) return ROLES.AI_ASSISTANT_MANAGER;
    return ROLES.AI_MANAGER;
  }
  // VA Department: "VA Manager" / "VA Assistant Manager" / "VA Executive" (same reason as AI).
  if (/^va(_|$)/.test(normalized)) {
    if (normalized.includes("exec")) return ROLES.VA_EXECUTIVE;
    if (normalized.includes("assistant")) return ROLES.VA_ASSISTANT_MANAGER;
    return ROLES.VA_MANAGER;
  }
  if (normalized.includes("seo") || normalized.includes("smm")) {
    if (normalized.includes("exec")) return ROLES.SEO_SMM_EXECUTIVE;
    return ROLES.SEO_SMM_MANAGER;
  }

  if (normalized.includes("sales") && normalized.includes("manager") && !normalized.includes("assistant")) return ROLES.SALES_MANAGER;
  if (normalized === "manager") return ROLES.SALES_MANAGER; // Map generic manager to sales manager

  if (normalized.includes("dd")) {
    if (normalized.includes("exec")) return ROLES.DD_EXECUTIVE;
    if (normalized.includes("assistant")) return "dd_assistant_manager" as RoleKey;
    if (normalized.includes("manager")) return ROLES.DD_MANAGER;
    return ROLES.DD_MANAGER; // Default for dd if neither found
  }
  if (normalized.includes("service") && normalized.includes("assistant")) {
    return ROLES.SERVICE_ASSISTANT_MANAGER;
  }
  if (normalized.includes("assistant")) return ROLES.SALES_ASSISTANT_MANAGER;
  if (normalized.includes("account")) return ROLES.ACCOUNT_MANAGER;
  if (normalized.includes("developer") || normalized.includes("dev")) return ROLES.DEVELOPER;
  if (normalized.includes("product") && normalized.includes("exec")) return ROLES.PRODUCT_POSTING_EXECUTIVE;
  if (normalized.includes("product") && (normalized.includes("manage") || normalized.includes("manager"))) return ROLES.PRODUCT_POSTING_MANAGER;
  if (normalized.includes("software") && normalized.includes("manager")) return ROLES.SOFTWARE_MANAGER;
  if (normalized.includes("software") && (normalized.includes("exec") || normalized.includes("exce"))) return ROLES.SOFTWARE_EXECUTIVE;
  if (normalized.includes("posting") && normalized.includes("exec")) return ROLES.PRODUCT_POSTING_EXECUTIVE;
  if (normalized.includes("posting") && normalized.includes("manager")) return ROLES.PRODUCT_POSTING_MANAGER;
  if (normalized.includes("marketing") && normalized.includes("exec")) return ROLES.MARKETING_EXECUTIVE;
  if (normalized.includes("marketing") && normalized.includes("manager")) return ROLES.MARKETING_MANAGER;

  // Clean up and collapse underscores
  normalized = normalized.replace(/[^a-z0-9_]/g, '').replace(/_+/g, '_').replace(/^_+|_+$/g, '');

  return (normalized || ROLES.SALES_EXECUTIVE) as RoleKey;
}

export function isHodAllowed(role?: string | null): boolean {
  if (!role) return false;
  const n = normalizeRole(role);
  return (
    n === ROLES.SUPER_HOD ||
    n === ROLES.HOD ||
    n === ROLES.ADMIN ||
    n === ROLES.SALES_MANAGER
  );
}

export const HOD_ALLOWED_ROLES = ["super_hod", "hod", "admin", "manager", "seo_smm_manager"];

/**
 * P02-002 fix: the authoritative explicit managerial-role list, extracted out
 * of `isManagerialRole` (below) into its own export so any OTHER code that
 * needs a static role array (e.g. `report-permission.ts`'s
 * `REPORT_PERMISSION_MATRIX`) can reference the exact same list instead of
 * hand-maintaining a second, driftable copy. `isManagerialRole` itself is
 * unchanged in behavior — this is a pure extraction, not a logic change —
 * and still additionally treats any role string containing "manager"/
 * "admin"/"hod"/"head"/"supervisor" (and not "exec") as managerial even if
 * it isn't in this explicit list (e.g. the ungoverned literal "hr_manager" —
 * see RBAC_ACTION_MATRIX.md's Table 4 finding on that role). That fallback
 * exists to catch legacy/ungoverned role strings outside the central `ROLES`
 * registry and is intentionally NOT reproduced in this static array, since a
 * static list cannot express a substring match — REPORT_PERMISSION_MATRIX
 * consumers should treat this list as the "known managerial roles" baseline,
 * not a byte-for-byte guarantee against every possible role string.
 *
 * NOTE: `ROLES.ACCOUNT_MANAGER` is included explicitly here even though the
 * original inline array (before this P02-002 extraction) omitted it — that
 * was a latent gap: `isManagerialRole("account_manager")` already returned
 * `true` today, but ONLY via the fallback substring match (the string
 * "account_manager" contains "manager"), not explicit membership. Found by
 * `report-permission-reconciliation.test.ts` comparing this list against the
 * live route gates. Adding it here is output-preserving for
 * `isManagerialRole` (still `true` for every caller, just via a robust path
 * instead of an accidental one) and is what makes `account_manager` correctly
 * appear in `MANAGERIAL_ROLES`-derived static lists like
 * `REPORT_PERMISSION_MATRIX`, which cannot express the substring fallback.
 */
export const MANAGERIAL_ROLES: string[] = [
  ROLES.ADMIN,
  ROLES.ACCOUNT_MANAGER,
  ROLES.SALES_MANAGER,
  ROLES.SALES_ASSISTANT_MANAGER,
  ROLES.HOD,
  ROLES.SERVICE_MANAGER,
  ROLES.SERVICE_ASSISTANT_MANAGER,
  ROLES.SUPER_HOD,
  ROLES.QA_MANAGER,
  ROLES.VERIFICATION_MANAGER,
  ROLES.PRODUCT_POSTING_MANAGER,
  ROLES.DD_MANAGER,
  ROLES.IT_MANAGER,
  ROLES.RECEPTION_MANAGER,
  ROLES.SEO_SMM_MANAGER,
  ROLES.SOFTWARE_MANAGER,
  ROLES.AI_MANAGER,
  ROLES.AI_ASSISTANT_MANAGER,
  ROLES.VA_MANAGER,
  ROLES.VA_ASSISTANT_MANAGER,
  ROLES.LEAD_MANAGER,
  ROLES.MARKETING_MANAGER,
];

/** Private / lead pool: org-wide customer & follow-up visibility (not team-scoped). */
export function isLeadPoolOrgWideViewer(role?: string | null): boolean {
  const n = normalizeRole(role || "");
  return (
    n === ROLES.ADMIN ||
    n === "super_admin" ||
    n === ROLES.SUPER_HOD ||
    n === ROLES.HOD
  );
}

export function isManagerialRole(role?: string | null): boolean {
  if (!role) return false;
  const n = normalizeRole(role);
  const managerTerms = ["manager", "admin", "hod", "head", "supervisor"];

  const isManager = MANAGERIAL_ROLES.includes(n as any);

  if (isManager) return true;

  // Additional check for manager terms, but EXCLUDE executives
  if (n.toLowerCase().includes("exec")) return false;

  return managerTerms.some(term => n.toLowerCase().includes(term));
}

/** Check Duplication lead distribution to another user (not Private Pool ownership). */
export function canDistributeLeadsToOtherUsers(role?: string | null): boolean {
  const n = normalizeRole(role || "");
  return n === ROLES.ADMIN || n === "super_admin" || n === ROLES.LEAD_MANAGER;
}

// A Lead Executive's job is to feed the pipeline for a Lead Manager to
// distribute to Sales Executives — unlike other non-managerial roles (e.g.
// sales_executive), what they add/import should NOT auto-assign to
// themselves, or it never reaches the Lead Manager's unowned Distribute queue.
// Used by /api/customers/add, /api/sales/customers, and the bulk leads
// importer wherever they'd otherwise default ownerUserId to the creator.
export function shouldSkipLeadAutoOwnership(role?: string | null): boolean {
  if (!role) return false;
  return isManagerialRole(role) || normalizeRole(role) === ROLES.LEAD_EXECUTIVE;
}

/** Role the user was acting as when creating a lead (JWT activeRoleId preferred). */
export function resolveActingRole(user: { activeRoleId?: string; roleId?: string; role?: string } | null | undefined): RoleKey {
  const raw = user?.activeRoleId || user?.roleId || user?.role || "";
  return normalizeRole(String(raw));
}

const PRIMARY_ROLE_PRIORITY: RoleKey[] = [
  ROLES.ADMIN,
  ROLES.SUPER_HOD,
  ROLES.HOD,
  ROLES.SALES_MANAGER,
  ROLES.SERVICE_MANAGER,
  ROLES.ACCOUNT_MANAGER,
  ROLES.LEAD_MANAGER,
  ROLES.DEVELOPER,
  ROLES.SALES_EXECUTIVE,
];

/** Legacy JWTs sometimes stored comma-separated legacy role ids in activeRoleId. */
export function looksLikeLegacyRoleCsv(value: string | undefined | null): boolean {
  if (!value) return false;
  return /^\d+(\s*,\s*\d+)+$/.test(String(value).trim());
}

export function pickPrimaryRole(roleKeys: string[]): RoleKey {
  const uniq = [...new Set(roleKeys.filter(Boolean).map((r) => normalizeRole(r)))];
  for (const p of PRIMARY_ROLE_PRIORITY) {
    if (uniq.includes(p)) return p;
  }
  return (uniq[0] || ROLES.SALES_EXECUTIVE) as RoleKey;
}

export function resolveActiveRoleId(
  rawActive: string | undefined | null,
  dbRole: string,
  roles: string[] | undefined,
): RoleKey {
  const normalizedDb = normalizeRole(dbRole);
  const userRoles =
    roles && roles.length > 0
      ? roles.map((r) => normalizeRole(r))
      : [normalizedDb];

  if (!rawActive || looksLikeLegacyRoleCsv(rawActive)) {
    return pickPrimaryRole(userRoles);
  }

  const active = normalizeRole(String(rawActive));
  const activeLooksCorrupt =
    looksLikeLegacyRoleCsv(String(rawActive)) ||
    (/^\d+$/.test(active) && active.length > 4);

  if (activeLooksCorrupt) {
    return pickPrimaryRole(userRoles);
  }

  if (userRoles.includes(active)) return active;
  return normalizedDb;
}

const ROLE_DISPLAY_LABELS: Record<string, string> = {
  [ROLES.ADMIN]: "Admin",
  [ROLES.SALES_MANAGER]: "Sales Manager",
  [ROLES.SALES_ASSISTANT_MANAGER]: "Sales Assistant Manager",
  [ROLES.SALES_EXECUTIVE]: "Sales Executive",
  [ROLES.ACCOUNT_MANAGER]: "Account Manager",
  [ROLES.DEVELOPER]: "Developer",
  [ROLES.HOD]: "HOD",
  [ROLES.SUPER_HOD]: "Super HOD",
  [ROLES.SERVICE_MANAGER]: "Service Manager",
  [ROLES.SERVICE_ASSISTANT_MANAGER]: "Service Assistant Manager",
  [ROLES.SERVICE_EXECUTIVE]: "Service Executive",
  [ROLES.PRODUCT_POSTING_EXECUTIVE]: "Product Posting Executive",
  [ROLES.PRODUCT_POSTING_MANAGER]: "Product Posting Manager",
  [ROLES.QA_MANAGER]: "QA Manager",
  [ROLES.VERIFICATION_MANAGER]: "Verification Manager",
  [ROLES.DD_MANAGER]: "D&D Manager",
  [ROLES.DD_EXECUTIVE]: "D&D Executive",
  [ROLES.IT_MANAGER]: "IT Manager",
  [ROLES.RECEPTION_MANAGER]: "Reception Manager",
  [ROLES.SEO_SMM_MANAGER]: "SEO/SMM Manager",
  [ROLES.SOFTWARE_MANAGER]: "Software Manager",
  [ROLES.SOFTWARE_EXECUTIVE]: "Software Executive",
  [ROLES.AI_MANAGER]: "AI Manager",
  [ROLES.AI_ASSISTANT_MANAGER]: "AI Assistant Manager",
  [ROLES.AI_EXECUTIVE]: "AI Executive",
  [ROLES.VA_MANAGER]: "VA Manager",
  [ROLES.VA_ASSISTANT_MANAGER]: "VA Assistant Manager",
  [ROLES.VA_EXECUTIVE]: "VA Executive",
  [ROLES.LEAD_MANAGER]: "Lead Manager",
  [ROLES.LEAD_EXECUTIVE]: "Lead Executive",
  [ROLES.MARKETING_MANAGER]: "Marketing Manager",
  [ROLES.COMPLAINT_MANAGER]: "Complaint Manager",
  [ROLES.EXPENSE_EDITOR]: "Expense Editor",
};

export function formatRoleLabel(role: string | undefined | null): string {
  if (!role) return "Sales Executive";
  const key = normalizeRole(role);
  if (ROLE_DISPLAY_LABELS[key]) return ROLE_DISPLAY_LABELS[key];
  if (looksLikeLegacyRoleCsv(role)) {
    return formatRoleLabel(key);
  }
  return key
    .split("_")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}
