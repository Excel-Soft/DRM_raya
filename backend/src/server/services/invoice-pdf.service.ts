// Server-side invoice PDF (same layout as the app's InvoiceReceipt: logo, green "INVOICE" bar,
// From / To, items table, totals, footer). Used to attach invoices to emails, e.g. the domain /
// hosting renewal reminder ("Renewal_Proposal_Invoice_<no>.pdf", like the old DRM).
// Data: drm.invoices (+ drm.customers for phone / address). Two item formats exist:
//  - app invoices:      { name, detail, unitPrice ($), quantity, totalPkr }   subtotal/total in USD
//  - old DRM (LEG-...): { name, description, unitPrice ($), quantity, total }  subtotal/total in PKR
import fs from "node:fs";
import path from "node:path";
import { jsPDF } from "jspdf";
import { autoTable } from "jspdf-autotable";
import { pool } from "../db";

const FROM = {
  name: "Web Excels",
  whatsapp: "+92-334-8086611",
  phone: "+92-52-4271592",
  email: "Support@Webexcels.com",
  address: "Al-Amin Center, Paris Rd, Opposite The Sialkot Chamber Of Commerce, Sialkot 51310 Pakistan",
};
const GREEN: [number, number, number] = [0, 166, 90];
const DARK: [number, number, number] = [52, 58, 64];

export type InvoicePdfData = {
  id: string;
  invoiceNumber: string;
  date: string; // "YYYY-MM-DD HH:MM:SS"
  to: { name: string; phone: string; email: string; address: string };
  items: { name: string; detail: string; price: number; quantity: number; total: number }[];
  subTotalUsd: number;
  subTotalPkr: number;
  taxUsd: number;
  discountPkr: number;
  totalPkr: number;
};

const num = (v: unknown) => {
  const n = Number(String(v ?? "").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

function plain(html: unknown): string {
  return String(html ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/\r/g, "")
    .split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
}

/** Same as the app: invoice no shown as its digits (INV-00018 -> 00018). */
function invoiceNoLabel(n: string): string {
  const d = String(n || "").replace(/\D/g, "");
  return d || String(n || "");
}

export function invoiceFileName(invoiceNumber: string, prefix = "Invoice"): string {
  return `${prefix}_${String(invoiceNumber || "invoice").replace(/[^A-Za-z0-9_-]+/g, "_")}.pdf`;
}

export async function loadInvoicePdfData(invoiceId: string): Promise<InvoicePdfData | null> {
  const { rows: [r] } = await pool.query(
    `SELECT i.id, i.invoice_number, i.customer_name, i.customer_email, i.customer_address,
            i.subtotal, i.tax, i.total, i.dollar_rate, i.items,
            to_char(i.issue_date, 'YYYY-MM-DD HH24:MI:SS') AS date,
            coalesce(nullif(trim(c.mobile), ''), nullif(trim(c.phone), ''), '') AS phone,
            concat_ws(', ', nullif(trim(c.address), ''), nullif(trim(c.city), ''), nullif(trim(c.country), '')) AS c_address
       FROM drm.invoices i LEFT JOIN drm.customers c ON c.id = i.customer_id
      WHERE i.id = $1`, [invoiceId]);
  if (!r) return null;
  let raw: any[] = [];
  try { raw = JSON.parse(r.items || "[]"); } catch { raw = []; }
  if (!Array.isArray(raw)) raw = [];
  const rate = num(r.dollar_rate) || 280;
  const appFormat = raw.some((it) => it && it.totalPkr != null);
  const items = raw.map((it) => {
    const price = num(it?.unitPrice ?? it?.price);
    const quantity = num(it?.quantity ?? it?.qty) || 1;
    const total = it?.totalPkr != null ? num(it.totalPkr) : it?.total != null ? num(it.total) : price * quantity * rate;
    // "Service" = placeholder saved when the product was not found by id; productId then
    // holds the real product name (e.g. "Domain Registration").
    const pid = plain(it?.productId);
    const rawName = plain(it?.name);
    return {
      name: rawName && rawName.toLowerCase() !== "service" ? rawName
        : pid && !/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(pid) ? pid
        : rawName || plain(it?.detail).split("\n")[0] || "Service",
      detail: plain(it?.detail ?? it?.description).slice(0, 1500),
      price: round2(price), quantity, total: Math.round(total),
    };
  });
  const subTotalUsd = round2(items.reduce((s, it) => s + it.price * it.quantity, 0));
  const taxUsd = round2(num(r.tax));
  // app invoices store USD rounded to cents: x rate gives e.g. 80000.74 for an 80,000 Pkr deal,
  // so snap to the nearest 10 Pkr when within that rounding error
  const toPkr = (usd: number) => {
    const v = usd * rate;
    const ten = Math.round(v / 10) * 10;
    return Math.abs(v - ten) <= rate * 0.006 ? ten : Math.round(v);
  };
  const subTotalPkr = Math.round(appFormat ? num(r.subtotal) * rate : num(r.subtotal));
  const totalPkr = appFormat ? toPkr(num(r.total)) : Math.round(num(r.total));
  const discountPkr = Math.max(0, Math.round(subTotalPkr + (appFormat ? taxUsd * rate : 0) - totalPkr));
  const email = String(r.customer_email || "");
  return {
    id: r.id,
    invoiceNumber: r.invoice_number,
    date: r.date,
    to: {
      name: r.customer_name || "Customer",
      phone: r.phone || "",
      email: email.endsWith(".local") ? "" : email,
      address: String(r.customer_address || r.c_address || "").trim(),
    },
    items, subTotalUsd, subTotalPkr, taxUsd, discountPkr, totalPkr,
  };
}

let logoCache: Buffer | null | undefined;
function logo(): Buffer | null {
  if (logoCache !== undefined) return logoCache;
  const candidates = [
    path.resolve(process.cwd(), "../frontend/public/webexcels-logo.png"),
    path.resolve(process.cwd(), "frontend/public/webexcels-logo.png"),
    path.resolve(process.cwd(), "../frontend/dist/public/webexcels-logo.png"),
  ];
  logoCache = null;
  for (const p of candidates) {
    try { logoCache = fs.readFileSync(p); break; } catch { /* next */ }
  }
  return logoCache;
}

// Terms & conditions shared with the on-screen invoice (frontend/public/document-terms.json,
// old DRM document_terms_conditions.php) and the support-app banner beside them.
type DocTerm = { label: string; text: string };
type DocTerms = { title: string; items: DocTerm[]; note: string };
const PUBLIC_DIRS = [
  path.resolve(process.cwd(), "../frontend/public"),
  path.resolve(process.cwd(), "frontend/public"),
  path.resolve(process.cwd(), "../frontend/dist/public"),
];
function readPublicFile(name: string): Buffer | null {
  for (const dir of PUBLIC_DIRS) {
    try { return fs.readFileSync(path.join(dir, name)); } catch { /* next */ }
  }
  return null;
}
/** Terms are printed only on documents with a domain / hosting / SSL item; the banner on all. */
export function hasDomainHostingItem(items: { name?: string; detail?: string }[]): boolean {
  return items.some((it) => /\b(domain|hosting|ssl)\b/i.test(`${it.name ?? ""} ${it.detail ?? ""}`));
}
function documentTerms(): DocTerms | null {
  const raw = readPublicFile("document-terms.json");
  if (!raw) return null;
  try {
    const j = JSON.parse(raw.toString("utf8"));
    const items: DocTerm[] = Array.isArray(j?.items)
      ? j.items.map((t: any) => (typeof t === "string" ? { label: "", text: t } : { label: String(t?.label ?? ""), text: String(t?.text ?? "") }))
      : [];
    return items.length ? { title: String(j?.title ?? "TERMS & CONDITIONS"), items, note: String(j?.note ?? "") } : null;
  } catch {
    return null;
  }
}

export function renderInvoicePdf(d: InvoicePdfData): Buffer {
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const W = doc.internal.pageSize.getWidth();
  const M = 14;
  let y = 14;

  // header: logo left, invoice no / date right
  const img = logo();
  if (img) {
    const isPng = img[0] === 0x89 && img[1] === 0x50;
    doc.addImage(new Uint8Array(img), isPng ? "PNG" : "JPEG", M, y, 42, 18);
  } else {
    doc.setFont("helvetica", "bold").setFontSize(18).setTextColor(...GREEN).text("Web Excels", M, y + 11);
  }
  doc.setTextColor(31, 41, 55).setFontSize(9.5);
  doc.setFont("helvetica", "bold").text("Invoice No:", W - M - 52, y + 6);
  doc.setFont("helvetica", "normal").text(invoiceNoLabel(d.invoiceNumber), W - M, y + 6, { align: "right" });
  doc.setFont("helvetica", "bold").text("Date:", W - M - 52, y + 11);
  doc.setFont("helvetica", "normal").text(d.date, W - M, y + 11, { align: "right" });
  y += 26;

  // ---- INVOICE ---- bar
  doc.setFont("helvetica", "bold").setFontSize(18).setTextColor(31, 41, 55);
  const title = "INVOICE";
  const tw = doc.getTextWidth(title);
  const gap = 4;
  const barW = (W - 2 * M - tw - 2 * gap) / 2;
  doc.setFillColor(...GREEN);
  doc.rect(M, y, barW, 6, "F");
  doc.rect(W - M - barW, y, barW, 6, "F");
  doc.text(title, M + barW + gap, y + 5.4);
  y += 14;

  // From / To
  const colW = (W - 2 * M) / 2 - 4;
  const block = (x: number, align: "left" | "right", heading: string, lines: [string, boolean][]) => {
    let yy = y;
    doc.setFont("helvetica", "bold").setFontSize(9.5).setTextColor(31, 41, 55).text(heading, x, yy, { align });
    const hw = doc.getTextWidth(heading);
    doc.setDrawColor(209, 213, 219).setLineWidth(0.3);
    doc.line(align === "left" ? x : x - hw, yy + 1, align === "left" ? x + hw : x, yy + 1);
    yy += 5.5;
    for (const [text, bold] of lines) {
      doc.setFont("helvetica", bold ? "bold" : "normal").setFontSize(bold ? 9 : 8).setTextColor(bold ? 31 : 75, bold ? 41 : 85, bold ? 55 : 99);
      const wrapped = doc.splitTextToSize(text, colW) as string[];
      doc.text(wrapped, x, yy, { align });
      yy += wrapped.length * 3.8;
    }
    return yy;
  };
  const yFrom = block(M, "left", "FROM:", [
    [FROM.name, true], [`${FROM.whatsapp} (Whatsapp)`, false], [FROM.phone, false], [FROM.email, false], [FROM.address, false],
  ]);
  const yTo = block(W - M, "right", "TO:", [
    [d.to.name, true], [`Phone: ${d.to.phone || "..."}`, false], [`Email: ${d.to.email || "..."}`, false], [`Address: ${d.to.address || "..."}`, false],
  ]);
  y = Math.max(yFrom, yTo) + 2;
  doc.setDrawColor(243, 244, 246).line(M, y, W - M, y);
  y += 5;

  // items
  autoTable(doc, {
    startY: y,
    margin: { left: M, right: M },
    head: [["Sl.", "Item Description", "Price", "Qty", "Total"]],
    body: d.items.map((it, i) => [String(i + 1), { content: it.name + (it.detail ? `\n${it.detail}` : "") }, `$${fmt(it.price)}`, String(it.quantity), fmt(it.total)]),
    theme: "grid",
    styles: { font: "helvetica", fontSize: 8, cellPadding: 2, lineColor: [75, 85, 99], lineWidth: 0.2, textColor: [31, 41, 55], valign: "top" },
    headStyles: { fillColor: DARK, textColor: 255, fontStyle: "bold", halign: "center" },
    columnStyles: {
      0: { cellWidth: 12, halign: "center", fontStyle: "bold" },
      1: { cellWidth: "auto", fontSize: 7.5 },
      2: { cellWidth: 24, halign: "center" },
      3: { cellWidth: 16, halign: "center" },
      4: { cellWidth: 26, halign: "center", fontStyle: "bold" },
    },
  });
  y = (doc as any).lastAutoTable.finalY + 8;

  // totals (right column)
  if (y > 250) { doc.addPage(); y = 20; }
  const tx = W - M - 60;
  const blockTop = y;
  const blockPage = doc.getNumberOfPages();
  const line = (label: string, value: string) => {
    doc.setFont("helvetica", "bold").setFontSize(9).setTextColor(55, 65, 81);
    doc.text(label, tx, y);
    doc.text(value, W - M - 2, y, { align: "right" });
    y += 5;
  };
  line("Sub Total:", `$${fmt(d.subTotalUsd)}`);
  line("Sub Total:", `${fmt(d.subTotalPkr)} Pkr`);
  line("Tax:", `$${fmt(d.taxUsd)}`);
  line("Discount:", `${fmt(d.discountPkr)} Pkr`);
  y += 1;
  doc.setFillColor(...GREEN).rect(tx - 2, y - 4, W - M - tx + 2, 8, "F");
  doc.setTextColor(255).setFontSize(10).text("TOTAL:", tx, y + 1.5);
  doc.setFontSize(11).text(`${fmt(d.totalPkr)} Pkr`, W - M - 2, y + 1.5, { align: "right" });
  const totalsEnd = y + 8;

  // support-app banner + terms (left column, beside the totals; may flow onto new pages)
  const H = doc.internal.pageSize.getHeight();
  const leftW = tx - M - 8;
  let ly = blockTop - 4;
  let leftPage = blockPage;
  const ensureRoom = (h: number) => {
    if (ly + h > H - 14) { doc.addPage(); leftPage = doc.getNumberOfPages(); ly = 16; }
  };
  const banner = readPublicFile("support_app_banner.jpeg") ?? readPublicFile("support_app_banner.jpg") ?? readPublicFile("support_app_banner.png");
  if (banner) {
    try {
      const props = doc.getImageProperties(new Uint8Array(banner));
      const bw = Math.min(leftW, 95);
      const bh = (props.height / props.width) * bw;
      ensureRoom(bh);
      doc.addImage(new Uint8Array(banner), props.fileType, M, ly, bw, bh);
      ly += bh + 4;
    } catch { /* unreadable image: skip it */ }
  }
  const terms = hasDomainHostingItem(d.items) ? documentTerms() : null;
  if (terms) {
    const lh = 2.9;
    ensureRoom(6);
    doc.setFont("helvetica", "bold").setFontSize(8.5).setTextColor(17, 24, 39).text(terms.title, M, ly + 3);
    ly += 7;
    doc.setFontSize(6.5);
    terms.items.forEach((t, i) => {
      const num = `${i + 1}.`;
      const indent = 4;
      const bodyW = leftW - indent;
      doc.setFont("helvetica", "bold");
      const label = t.label ? `${t.label}: ` : "";
      const labelW = doc.getTextWidth(label);
      // first line: bold label then the start of the text; the rest wraps at full width
      doc.setFont("helvetica", "normal");
      const firstLines = doc.splitTextToSize(t.text, Math.max(10, bodyW - labelW)) as string[];
      const first = firstLines[0] ?? "";
      const rest = t.text.slice(first.length).trim();
      const restLines = rest ? (doc.splitTextToSize(rest, bodyW) as string[]) : [];
      ensureRoom(lh * (1 + restLines.length) + 1.2);
      doc.setTextColor(31, 41, 55).setFont("helvetica", "normal").text(num, M, ly);
      if (label) doc.setFont("helvetica", "bold").text(label, M + indent, ly);
      doc.setFont("helvetica", "normal").text(first, M + indent + labelW, ly);
      ly += lh;
      for (const l of restLines) { doc.text(l, M + indent, ly); ly += lh; }
      ly += 0.6;
    });
    if (terms.note) {
      doc.setFont("helvetica", "bold");
      const nl = "Note: ";
      const nw = doc.getTextWidth(nl);
      doc.setFont("helvetica", "normal");
      const lines = doc.splitTextToSize(terms.note, leftW - nw) as string[];
      ensureRoom(lh * lines.length + 1);
      doc.setFont("helvetica", "bold").text(nl, M, ly);
      doc.setFont("helvetica", "normal");
      lines.forEach((l, i) => { doc.text(l, M + nw, ly + i * lh); });
      ly += lh * lines.length;
    }
  }

  // continue below whichever column ends lower (terms may have moved to a later page)
  if (leftPage > blockPage) {
    doc.setPage(leftPage);
    y = ly + 10;
  } else {
    y = Math.max(totalsEnd, ly) + 10;
  }

  // footer
  if (y > 275) { doc.addPage(); y = 20; }
  doc.setDrawColor(...GREEN).setLineWidth(0.6).line(M, y, W - M, y);
  y += 7;
  const pre = "This Invoice Only For ";
  const post = ". Copyright 2026 Reserved By Webexcels.";
  doc.setFont("helvetica", "bold").setFontSize(9.5);
  const name = d.to.name;
  const total = doc.getTextWidth(pre + name + post);
  let x = (W - total) / 2;
  doc.setTextColor(31, 41, 55).text(pre, x, y); x += doc.getTextWidth(pre);
  doc.setTextColor(...GREEN).text(name, x, y); x += doc.getTextWidth(name);
  doc.setTextColor(31, 41, 55).text(post, x, y);

  return Buffer.from(doc.output("arraybuffer"));
}

/** Invoice as a PDF attachment, or null when the invoice does not exist. */
export async function invoicePdfAttachment(invoiceId: string, prefix = "Invoice") {
  const data = await loadInvoicePdfData(invoiceId);
  if (!data) return null;
  return { filename: invoiceFileName(data.invoiceNumber, prefix), content: renderInvoicePdf(data), contentType: "application/pdf" };
}
