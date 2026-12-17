import { pool } from "../../db";
import { withPpLegacyCache } from "./pp-legacy-cache";

/**
 * Invoice number + quantity for old-DRM projects (legacy_archive.webxl_create_project).
 *
 * Old DRM never stored which invoice a project came from. Its projects were created
 * from an invoice item of the same company, so the match is: same company (com_id),
 * invoice item name = project name, invoice created no later than 2 days after the
 * project; the latest such invoice wins.
 *
 * Old DRM is frozen (2026-12-08), so the whole lookup (~6k projects, ~10k invoice
 * items) is loaded once and cached for 10 minutes; matching happens in memory.
 */
export type LegacyProjectInvoice = { invoiceNumber: string; qty: number | null };

type Data = {
  projects: Map<string, { comId: string; project: string; createdAt: number }>;
  itemsByCom: Map<string, Array<{ invoiceId: string; at: number; item: string; qty: number | null }>>;
};

const norm = (s: unknown) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const ts = (s: unknown) => {
  const t = Date.parse(String(s ?? "").trim().replace(" ", "T"));
  return Number.isNaN(t) ? 0 : t;
};

async function load(): Promise<Data> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = '20s'");
    const [cp, items] = await Promise.all([
      client.query(
        `SELECT btrim(pro_id) AS pro, btrim(com_id) AS com, project, create_data
           FROM legacy_archive.webxl_create_project WHERE btrim(coalesce(pro_id, '')) <> ''`,
      ),
      client.query(
        `SELECT btrim(i.com_id) AS com, btrim(i.invoice_id) AS invoice_id, i.create_date, ii.item, ii.qty
           FROM legacy_archive.webxl_invoice i
           JOIN legacy_archive.webxl_invoice_item ii ON btrim(ii.invoice_id) = btrim(i.invoice_id)`,
      ),
    ]);
    await client.query("COMMIT");
    const projects: Data["projects"] = new Map();
    for (const r of cp.rows) projects.set(r.pro, { comId: r.com, project: norm(r.project), createdAt: ts(r.create_data) });
    const itemsByCom: Data["itemsByCom"] = new Map();
    for (const r of items.rows) {
      const q = parseInt(String(r.qty ?? "").trim(), 10);
      const arr = itemsByCom.get(r.com) || [];
      arr.push({ invoiceId: r.invoice_id, at: ts(r.create_date), item: norm(r.item), qty: Number.isFinite(q) ? q : null });
      itemsByCom.set(r.com, arr);
    }
    return { projects, itemsByCom };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Map legacy pro_id -> { invoiceNumber, qty } (missing when no matching invoice). */
export async function legacyProjectInvoices(proIds: string[]): Promise<Map<string, LegacyProjectInvoice>> {
  const out = new Map<string, LegacyProjectInvoice>();
  const ids = proIds.map((p) => String(p ?? "").trim()).filter(Boolean);
  if (!ids.length) return out;
  const data = await withPpLegacyCache("legacy-project-invoice-index", 10 * 60_000, load);
  const TWO_DAYS = 2 * 86_400_000;
  for (const pro of ids) {
    const p = data.projects.get(pro);
    if (!p) continue;
    const items = data.itemsByCom.get(p.comId) || [];
    let best: (typeof items)[number] | null = null;
    for (const it of items) {
      if (it.item !== p.project) continue;
      if (p.createdAt && it.at && it.at > p.createdAt + TWO_DAYS) continue;
      if (!best || it.at > best.at) best = it;
    }
    if (best) out.set(pro, { invoiceNumber: best.invoiceId, qty: best.qty });
  }
  return out;
}

/** Product Posting task titles hold the posting quantity ("200 products", "500"). */
export function qtyFromTitle(title: unknown): number | null {
  const m = /^\s*(\d{1,5})\b/.exec(String(title ?? ""));
  return m ? parseInt(m[1], 10) : null;
}
