// Reports each page a logged-in user opens to the audit log (Admin → Audit Logs, "Viewed").
// Fire-and-forget: never blocks or breaks the page, and a failed call never logs anyone out.
import { getAuthHeader } from "@/lib/queryClient";
import { findRouteByPath } from "@/routes/route-registry";

const REPEAT_MS = 30_000;
let last = { path: "", at: 0 };

function titleFromPath(path: string): string {
  const words = path.split("/").filter(Boolean)
    .filter((s) => !/^(\d+|[0-9a-f-]{20,})$/i.test(s))
    .map((s) => s.replace(/[-_]+/g, " "));
  if (!words.length) return "Dashboard";
  return words.map((w) => w.replace(/\b\w/g, (c) => c.toUpperCase())).join(" / ");
}

export function reportPageView(path: string): void {
  if (!path || path === "/auth") return;
  const now = Date.now();
  if (last.path === path && now - last.at < REPEAT_MS) return;
  last = { path, at: now };
  let title = titleFromPath(path);
  let module: string | undefined;
  try {
    const r = findRouteByPath(path);
    if (r) { title = r.title || title; module = r.module; }
  } catch { /* registry lookup is best-effort */ }
  try {
    fetch("/api/audit/page-view", {
      method: "POST",
      headers: { ...getAuthHeader(), "Content-Type": "application/json" },
      credentials: "include",
      keepalive: true,
      body: JSON.stringify({ path, title, module }),
    }).catch(() => {});
  } catch { /* ignore */ }
}
