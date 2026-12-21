import { getRoleHome } from "@/lib/role-dashboards";

/**
 * Where a notification should open. Some notifications were saved with links to pages that
 * do not exist (e.g. "/sales/dashboard", "/pms", "/gm-pool", "/hod/verification"), which
 * opened a 404. Map those to the real page; every other link is used as saved.
 */
export function resolveNotificationLink(n: any): string | null {
  const raw = String(n?.link || n?.targetUrl || n?.target_url || "").trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  const path = (raw.split("?")[0] || "").replace(/\/+$/, "");
  const entityType = String(n?.entityType ?? n?.entity_type ?? "");
  const entityId = String(n?.entityId ?? n?.entity_id ?? "");
  const roleHome = () => {
    const role = sessionStorage.getItem("userRole")?.toLowerCase().replace(/\s+/g, "_") || "";
    return getRoleHome(role) || "/";
  };
  switch (path) {
    case "/pms":
      return entityType === "project" && entityId ? `/pms/tasks?projectId=${encodeURIComponent(entityId)}` : "/pms/tasks";
    case "/gm-pool":
    case "/sales/gm-pool":
      return "/gm-pool/add-gm";
    case "/sales/dashboard":
    case "/hod/verification":
      return roleHome();
    default:
      return raw;
  }
}
