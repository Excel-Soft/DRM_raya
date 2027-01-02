// Marks the lines of a quotation line's detail that differ from the detail the form
// auto-loaded from the catalog, so approvers can see what the salesperson changed.
// Used only on screen; print / PDF stay black.

const norm = (line: string) => line.replace(/\s+/g, " ").trim().toLowerCase();

// "Domain: <url>" is added by the form itself, not typed by the salesperson.
const isAutoLine = (line: string) => /^domain:\s/i.test(line.trim());

export type DetailLine = { text: string; changed: boolean };

/** Splits `detail` into lines; `changed` = not found in `catalog`. No catalog → nothing marked. */
export function markChangedDetailLines(detail: string, catalog: string | null | undefined): DetailLine[] {
    const lines = String(detail ?? "").split(/\r?\n/);
    const cat = String(catalog ?? "").trim();
    if (!cat) return lines.map((text) => ({ text, changed: false }));
    const known = new Set(cat.split(/\r?\n/).map(norm).filter(Boolean));
    return lines.map((text) => ({
        text,
        changed: !!norm(text) && !isAutoLine(text) && !known.has(norm(text)),
    }));
}
