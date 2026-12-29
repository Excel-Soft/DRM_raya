/**
 * Role routing for Remote Application / Late Minute Adjustment (user decision 2026-12-28):
 * a request sent from an executive role goes to the manager's matching manager role —
 * software_executive → software_manager, sales_executive → sales_manager (or sales assistant
 * manager), service_executive → service_manager, …  The manager sees and decides it only while
 * using that role. When the manager does not hold that role (or the applicant's role is not an
 * executive role) it shows in every role, as before.
 */
export function approverRoleFor(applicantRole: string | null | undefined): string | null {
  const r = String(applicantRole ?? "").trim().toLowerCase();
  if (!r.endsWith("_executive")) return null;
  return r.replace(/_executive$/, "_manager");
}

/**
 * SQL condition: the request row (alias `r`, approver user alias `a` by default) is for the caller's active
 * role. `activeRoleParam` is the placeholder holding the caller's active role, e.g. "$6".
 */
export function approverRoleMatchSql(activeRoleParam: string, approverAlias = "a"): string {
  return `(r.approver_role IS NULL
           OR r.approver_role = ${activeRoleParam}
           OR (r.approver_role IN ('sales_manager', 'va_manager') AND ${activeRoleParam} = replace(r.approver_role, '_manager', '_assistant_manager'))
           OR NOT (r.approver_role = ANY(coalesce(${approverAlias}.roles, '{}'::text[]))))`;
}

/** Same check in JS for the decide endpoints. */
export function approverRoleMatches(approverRole: string | null, activeRole: string, approverRoles: string[] | null): boolean {
  if (!approverRole) return true;
  if (approverRole === activeRole) return true;
  if ((approverRole === "sales_manager" || approverRole === "va_manager") && activeRole === approverRole.replace(/_manager$/, "_assistant_manager")) return true;
  return !(approverRoles ?? []).includes(approverRole);
}

export const roleLabel = (r: string | null | undefined) =>
  String(r ?? "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\bDd\b/, "D&D").replace(/\bSeo Smm\b/, "SEO/SMM").replace(/\bAi\b/, "AI").replace(/\bVa\b/, "VA").replace(/\bIt\b/, "IT").replace(/\bQa\b/, "QA");
