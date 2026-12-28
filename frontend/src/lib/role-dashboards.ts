import { canonicalRoleKey } from "@/lib/legacy-role-keys";

/** Default landing path when switching to or operating as a given role. */
export const ROLE_HOME_PATH: Record<string, string> = {
  admin: "/admin",
  super_admin: "/admin",
  administrator: "/admin",
  super_hod: "/dashboard/super-hod",
  hod: "/dashboard/hod",
  sales_manager: "/dashboard/sales-manager",
  sales_assistant_manager: "/dashboard/sales-assistant-manager",
  sales_executive: "/dashboard/sales-executive",
  account_manager: "/dashboard/account-manager",
  service_manager: "/dashboard/service-manager",
  service_assistant_manager: "/dashboard/service-assistant-manager",
  service_executive: "/dashboard/service-executive",
  developer: "/dashboard/developer",
  dd_manager: "/dashboard/dd-manager",
  dd_assistant_manager: "/dashboard/dd-manager",
  dd_executive: "/dashboard/dd-executive",
  product_posting_manager: "/product-posting",
  product_posting_executive: "/product-posting",
  posting_executive: "/product-posting",
  qa_manager: "/qa/manager",
  verification_manager: "/verification/manager",
  reception_manager: "/dashboard/reception",
  software_manager: "/dashboard/software-manager",
  software_executive: "/dashboard/software-executive",
  lead_manager: "/dashboard/lead-manager",
  lead_executive: "/dashboard/lead-executive",
  marketing_manager: "/dashboard/marketing-manager",
  it_manager: "/dashboard/it-manager",
  it_executive: "/dashboard/it-executive",
  seo_smm_manager: "/dashboard/seo-smm",
  seo_smm_executive: "/dashboard/seo-smm-executive",
  ai_manager: "/dashboard/ai-manager",
  ai_assistant_manager: "/dashboard/ai-assistant-manager",
  ai_executive: "/dashboard/ai-executive",
  complaint_manager: "/dashboard/complaint-manager",
  // Only page of this role; also an admin page, so it is not a "role home" (see below).
  expense_editor: "/office/expenses",
};

/** Homes that are ordinary pages other roles use too: never redirect away from them. */
const SHARED_HOME_PATHS = new Set(["/office/expenses"]);

/**
 * Exact paths of the real dashboard pages — where each role's sidebar
 * "Dashboard" link goes (app-sidebar ROLE_SIDEBAR_DASHBOARDS, "/" for admin and
 * roles without their own). The My Complaints widget is shown only here, at the
 * end of the page. ROLE_HOME_PATH is not used for this: it also contains work
 * pages such as /admin (Admin settings) and /product-posting.
 */
const ROLE_DASHBOARD_PATHS = new Set<string>([
  "/",
  "/dashboard",
  "/dashboard/super-hod",
  "/dashboard/hod",
  "/dashboard/sales-manager",
  "/dashboard/sales-assistant-manager",
  "/dashboard/sales-executive",
  "/dashboard/account-manager",
  "/dashboard/service-manager",
  "/dashboard/service-assistant-manager",
  "/dashboard/service-executive",
  "/dashboard/developer",
  "/dashboard/dd-manager",
  "/dashboard/dd-executive",
  "/dashboard/ai-manager",
  "/dashboard/ai-assistant-manager",
  "/dashboard/ai-executive",
  "/dashboard/reception",
  "/dashboard/software-manager",
  "/dashboard/software-executive",
  "/dashboard/lead-manager",
  "/dashboard/lead-executive",
  "/dashboard/marketing-manager",
  "/dashboard/it-manager",
  "/dashboard/it-executive",
  "/dashboard/seo-smm",
  "/dashboard/seo-smm-executive",
  "/dashboard/complaint-manager",
  "/qa/manager",
  "/verification/manager",
  "/product-posting/manager",
  "/product-posting/executive",
]);

export function isRoleDashboardPath(path: string): boolean {
  const p = (path.split("?")[0] || "/").replace(/\/+$/, "") || "/";
  return ROLE_DASHBOARD_PATHS.has(p);
}

export function getRoleHome(role: string): string {
  const key = canonicalRoleKey(role);
  return ROLE_HOME_PATH[key] || "/";
}

/** True when the URL is another role's primary dashboard (not general app pages). */
export function isOnRoleHomeDashboard(location: string, homePath: string): boolean {
  if (homePath === "/") {
    return location === "/" || location === "/dashboard";
  }
  return location === homePath || location.startsWith(`${homePath}/`);
}

export function findMismatchedRoleHome(location: string, activeRoleHome: string): string | null {
  for (const path of Object.values(ROLE_HOME_PATH)) {
    if (path === activeRoleHome || SHARED_HOME_PATHS.has(path)) continue;
    if (isOnRoleHomeDashboard(location, path)) {
      return activeRoleHome;
    }
  }
  return null;
}
