export function normalizeTaskLinkKey(raw: string): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const u = new URL(withProto);
    const host = u.hostname.replace(/^www\./i, "").toLowerCase();
    const path = u.pathname.replace(/\/+$/, "") || "";
    const port =
      u.port && !((u.protocol === "https:" && u.port === "443") || (u.protocol === "http:" && u.port === "80"))
        ? `:${u.port}`
        : "";
    return `${u.protocol}//${host}${port}${path}${u.search}${u.hash}`.toLowerCase();
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, "");
  }
}

export function taskLinkDuplicateMessage(
  description: string,
  existingDescriptions: string[],
): string | null {
  const key = normalizeTaskLinkKey(description);
  if (!key) return null;
  const seen = new Set<string>();
  for (const other of existingDescriptions) {
    const otherKey = normalizeTaskLinkKey(other);
    if (otherKey) seen.add(otherKey);
  }
  if (seen.has(key)) {
    return "This link is already submitted for this task. Each URL must be unique.";
  }
  return null;
}
/**
 * Total links a Product Posting task requires. New tasks carry it in notes.links (set by the
 * manager at assign time). Old-DRM tasks moved into the new flow (notes.legacyAssignId) don't:
 * old DRM's webxl_task_assign.links held the *remaining* count, while the task's own name is the
 * total ("100", "200 products", "1000 products"), so read the total from the title.
 * 0 = no requirement.
 */
export function requiredLinksForTask(notes: unknown, title: unknown): number {
  let parsed: any = null;
  try { parsed = typeof notes === "string" ? JSON.parse(notes || "{}") : notes; } catch { parsed = null; }
  const fromNotes = Number(parsed?.links);
  if (Number.isFinite(fromNotes) && fromNotes > 0) return Math.floor(fromNotes);
  if (parsed && parsed.legacyAssignId) {
    const m = /^\s*(\d{1,5})\s*(products?|links?)?\s*$/i.exec(String(title ?? ""));
    const n = m ? Number(m[1]) : 0;
    if (n > 0) return n;
  }
  return 0;
}
