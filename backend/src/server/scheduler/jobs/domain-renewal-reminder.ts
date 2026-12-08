// Replaces old DRM emails/domain_renewal_reminder.php + cron_scripts/domain_renewal_reminder_cron.php
// (daily): CUSTOMER reminder for domain / hosting / SSL products that expire in exactly N days
// (N from option "intervals", default 90,60,45,25,7,1). One email per company per interval, like
// the old cron (domainRenewalProductsDueInDays grouped by com_id).
//
// Data:
//  - drm.it_domains (the app's IT -> Domains page): expiry_date / hosting_expiry_date /
//    ssl_expiry_date of Active domains, customer_id -> drm.customers.
//  - plus old-DRM products not in it_domains yet (legacy_archive.webxl_sell + webxl_sell_products,
//    pro_type domain/hosting/ssl, deactive_reason empty), matched by domain name; their company is
//    mapped to drm.customers through migration_meta.migration_legacy_ids (webxl_company).
//  - "Already invoiced" rule of domainRenewalActiveProductSqlWhere(): a company is skipped when it
//    has an invoice mentioning Domain / Hosting / SSL (or flagged domain_renewal) created within the
//    last year: drm.invoices (items text) and legacy_archive.webxl_invoice(+_item) for its old com_id.
//    (Old SQL: create_date >= end_date - 1 year OR >= now - 1 year; with end_date >= today this is
//    "within the last year".)
//  - Email: the company's contact (drm.customer_contacts, copied from old webxl_com_detail = the old
//    comDetail() email), else drm.customers.email / emails[]; for unmapped old companies the old
//    webxl_com_detail email. Only syntactically valid, non-placeholder addresses are used; companies
//    without one are skipped and counted.
//  - Attachment (old domainRenewalLatestInvoiceId): the company's latest invoice in drm.invoices
//    that mentions Domain / Hosting / SSL, else its latest invoice, attached as
//    "Renewal_Proposal_Invoice_<no>.pdf" (built only when the email is really sent).
// Sent log: drm.domain_renewal_reminder_log, one row per product per real send (manual / scheduled
// run; not test or dry run). A product already logged 'sent' for the same expiry date and interval
// is not emailed again, so a second run on the same day (or "Run now") never repeats it.
import { pool } from "../../db";
import { pktDate } from "../cron";
import type { JobBuildResult, JobMessage } from "../job-types";
import { catalogJob } from "./old-email-catalog";
import { invoiceFileName, invoicePdfAttachment } from "../../services/invoice-pdf.service";

/** Old signature (domain_renewal_reminder.php): "UAN +92-334-8086611". */
const SUPPORT_UAN = "+92-334-8086611";
const DEFAULT_INTERVALS = [90, 60, 45, 25, 7, 1];

const EMAIL_RE = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
// Placeholder / misspelt domains seen in the customer data.
const BAD_DOMAINS = new Set([
  "drm.migrated.local", "example.com", "example.org", "test.com", "email.com", "domain.com",
  "gmail.co", "gamil.com", "gmial.com", "gmai.com", "gmail.con", "gmail.cm", "gmal.com", "gmaill.com",
  "yahoo.co", "yaho.com", "yahoo.con", "hotmail.co", "hotmial.com", "outlok.com",
]);
export function cleanCustomerEmail(raw: string | null | undefined): string | null {
  for (const part of String(raw ?? "").split(/[,;/\s]+/)) {
    const e = part.trim().replace(/^mailto:/i, "").toLowerCase();
    if (!e || !EMAIL_RE.test(e)) continue;
    const dom = e.split("@")[1];
    if (BAD_DOMAINS.has(dom) || dom.endsWith(".local") || dom.endsWith(".example") || dom.startsWith("example.")) continue;
    return e;
  }
  return null;
}

export function parseIntervals(v: unknown): number[] {
  const list = String(v ?? "").split(/[\s,;]+/).filter((x) => /^\d+$/.test(x)).map((x) => Number(x)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 730);
  return Array.from(new Set(list.length ? list : DEFAULT_INTERVALS)).sort((a, b) => b - a);
}

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export type RenewalProduct = {
  days: number;
  companyKey: string; // customer uuid, or "legacy:<com_id>"
  customerId: string | null;
  legacyComId: string | null;
  domain: string;
  proType: "domain" | "hosting" | "ssl";
  endDate: string; // YYYY-MM-DD
  source: "new" | "old";
};

export type RenewalCompany = {
  companyKey: string;
  days: number;
  name: string;
  /** company name (name above is the contact person when known) */
  company: string;
  email: string | null;
  invoicedWithinYear: boolean;
  /** invoice attached to the reminder (latest Domain/Hosting/SSL invoice, else latest) */
  invoice: { id: string; number: string } | null;
  products: RenewalProduct[];
};

/**
 * Products expiring in exactly each of `days` (PKT calendar days from `today`), grouped per company
 * and interval, with contact + invoice-rule info and the invoice to attach. Products already in the
 * sent log for the same expiry date + interval are left out (counted in `skippedSent`). Read-only.
 */
export async function loadRenewalsDue(today: string, days: number[], skippedSent = { count: 0 }): Promise<RenewalCompany[]> {
  const dates = days.map((d) => addDays(today, d));
  const dayOf = new Map(dates.map((d, i) => [d, days[i]]));
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = 20000");
    const prod = (await client.query<{
      customer_id: string | null; com_id: string | null; domain: string; pro_type: RenewalProduct["proType"]; end_date: string; source: "new" | "old";
    }>(
      `WITH nd AS (
         SELECT d.customer_id::text, NULL::text AS com_id, lower(trim(d.domain_name)) AS domain, x.t AS pro_type,
                to_char(x.ed, 'YYYY-MM-DD') AS end_date, 'new'::text AS source
           FROM drm.it_domains d
          CROSS JOIN LATERAL (VALUES ('domain', d.expiry_date), ('hosting', d.hosting_expiry_date), ('ssl', d.ssl_expiry_date)) x(t, ed)
          WHERE d.status = 'Active' AND x.ed IS NOT NULL AND x.ed::date = ANY($1::date[])
       ), od AS (
         SELECT m.modern_id AS customer_id, btrim(s.com_id) AS com_id, lower(trim(s.domain_name)) AS domain,
                lower(btrim(p.pro_type)) AS pro_type, left(btrim(p.end_date), 10) AS end_date, 'old'::text AS source
           FROM legacy_archive.webxl_sell_products p
           JOIN legacy_archive.webxl_sell s ON s.id = p.sell_id
           LEFT JOIN migration_meta.migration_legacy_ids m
                  ON m.entity_type = 'customer' AND m.legacy_table = 'webxl_company' AND m.legacy_id = btrim(s.com_id)
          WHERE lower(btrim(p.pro_type)) IN ('domain', 'hosting', 'ssl')
            AND coalesce(btrim(p.deactive_reason), '') = ''
            AND left(btrim(p.end_date), 10) = ANY($2::text[])
            AND NOT EXISTS (SELECT 1 FROM drm.it_domains d WHERE lower(trim(d.domain_name)) = lower(trim(s.domain_name)))
       )
       SELECT DISTINCT * FROM (SELECT * FROM nd UNION ALL SELECT * FROM od) z
        WHERE domain <> '' ORDER BY end_date, domain, pro_type`,
      [dates, dates],
    )).rows;
    if (!prod.length) { await client.query("COMMIT"); return []; }

    const custIds = Array.from(new Set(prod.map((p) => p.customer_id).filter((x): x is string => !!x)));
    const cust = new Map<string, { name: string; company: string; email: string | null; legacy: string | null; invoiced: boolean }>();
    if (custIds.length) {
      const r = await client.query<{ id: string; company: string; person: string | null; contact_email: string | null; emails: string | null; legacy: string | null; invoiced: boolean }>(
        `SELECT c.id::text, coalesce(nullif(trim(c.company_name), ''), nullif(trim(c.company), ''), 'Customer') AS company,
                cc.person_name AS person, cc.email AS contact_email,
                concat_ws(',', c.email, array_to_string(c.emails, ',')) AS emails,
                (SELECT m.legacy_id FROM migration_meta.migration_legacy_ids m
                  WHERE m.modern_table = 'customers' AND m.modern_id = c.id::text AND m.legacy_table = 'webxl_company' LIMIT 1) AS legacy,
                EXISTS (SELECT 1 FROM drm.invoices i
                         WHERE (i.customer_id = c.id
                                OR lower(btrim(i.customer_name)) = lower(btrim(coalesce(nullif(trim(c.company_name), ''), c.company))))
                           AND i.issue_date >= now() - interval '1 year'
                           AND (i.items ILIKE '%domain%' OR i.items ILIKE '%hosting%' OR i.items ILIKE '%ssl%')) AS invoiced
           FROM drm.customers c
           LEFT JOIN LATERAL (SELECT person_name, email FROM drm.customer_contacts x WHERE x.customer_id = c.id
                               ORDER BY x.is_primary DESC, x.created_at LIMIT 1) cc ON true
          WHERE c.id = ANY($1::uuid[]) AND coalesce(c.is_deleted, false) = false`,
        [custIds],
      );
      for (const c of r.rows) {
        const person = String(c.person ?? "").trim();
        cust.set(c.id, {
          company: c.company,
          name: person && person.toLowerCase() !== "contact" ? person : c.company,
          email: cleanCustomerEmail(c.contact_email) ?? cleanCustomerEmail(c.emails),
          legacy: c.legacy,
          invoiced: c.invoiced,
        });
      }
    }
    // Old company ids: mapped customers + unmapped old products.
    const comIds = Array.from(new Set([
      ...Array.from(cust.values()).map((c) => c.legacy).filter((x): x is string => !!x),
      ...prod.filter((p) => !p.customer_id && p.com_id).map((p) => p.com_id!),
    ]));
    const oldInvoiced = new Set<string>();
    const oldDetail = new Map<string, { name: string; company: string; email: string | null }>();
    if (comIds.length) {
      (await client.query<{ com_id: string }>(
        `SELECT DISTINCT btrim(i.com_id) AS com_id
           FROM legacy_archive.webxl_invoice i
           LEFT JOIN legacy_archive.webxl_invoice_item ii ON ii.invoice_id = i.invoice_id
          WHERE btrim(i.com_id) = ANY($1::text[])
            AND i.create_date >= to_char(now() AT TIME ZONE 'Asia/Karachi' - interval '1 year', 'YYYY-MM-DD HH24:MI:SS')
            AND (btrim(i.domain_renewal) = '1'
                 OR ii.item ILIKE '%domain%' OR ii.detail ILIKE '%domain%'
                 OR ii.item ILIKE '%hosting%' OR ii.detail ILIKE '%hosting%'
                 OR ii.item ILIKE '%ssl%' OR ii.detail ILIKE '%ssl%')`,
        [comIds],
      )).rows.forEach((r) => oldInvoiced.add(r.com_id));
      const unmapped = prod.filter((p) => !p.customer_id && p.com_id).map((p) => p.com_id!);
      if (unmapped.length) {
        (await client.query<{ com_id: string; name: string | null; email: string | null; cname: string | null }>(
          `SELECT DISTINCT ON (btrim(w.com_id)) btrim(w.com_id) AS com_id, w.name, w.email, co.cname
             FROM legacy_archive.webxl_com_detail w
             LEFT JOIN legacy_archive.webxl_company co ON co.id = w.com_id
            WHERE btrim(w.com_id) = ANY($1::text[])
            ORDER BY btrim(w.com_id), w._archive_row_id`,
          [Array.from(new Set(unmapped))],
        )).rows.forEach((r) => oldDetail.set(r.com_id, {
          company: String(r.cname ?? "").trim() || String(r.name ?? "").trim() || "Customer",
          name: String(r.name ?? "").trim() || String(r.cname ?? "").trim() || "Customer",
          email: cleanCustomerEmail(r.email),
        }));
      }
    }
    const invoiceOf = new Map<string, { id: string; number: string }>();
    if (custIds.length) {
      (await client.query<{ customer_id: string; id: string; invoice_number: string }>(
        // own invoices first; same company name covers duplicate customer records of one company
        `SELECT DISTINCT ON (c.id) c.id::text AS customer_id, i.id, i.invoice_number
           FROM drm.customers c
           JOIN drm.invoices i
             ON i.customer_id = c.id
             OR lower(btrim(i.customer_name)) = lower(btrim(coalesce(nullif(trim(c.company_name), ''), c.company)))
          WHERE c.id = ANY($1::uuid[])
          ORDER BY c.id,
                   (i.items ILIKE '%domain%' OR i.items ILIKE '%hosting%' OR i.items ILIKE '%ssl%') DESC,
                   (i.customer_id = c.id) DESC,
                   i.issue_date DESC`,
        [custIds],
      )).rows.forEach((r) => invoiceOf.set(r.customer_id, { id: r.id, number: r.invoice_number }));
    }
    const alreadySent = new Set((await client.query<{ k: string }>(
      `SELECT domain || '|' || product_type || '|' || to_char(end_date, 'YYYY-MM-DD') || '|' || days_before AS k
         FROM drm.domain_renewal_reminder_log
        WHERE status = 'sent' AND end_date = ANY($1::date[])`,
      [dates],
    )).rows.map((r) => r.k));
    await client.query("COMMIT");

    const groups = new Map<string, RenewalCompany>();
    for (const p of prod) {
      const days = dayOf.get(p.end_date);
      if (days == null) continue;
      if (alreadySent.has(`${p.domain}|${p.pro_type}|${p.end_date}|${days}`)) { skippedSent.count++; continue; }
      const c = p.customer_id ? cust.get(p.customer_id) : undefined;
      if (p.customer_id && !c) continue; // deleted customer
      const companyKey = p.customer_id ?? `legacy:${p.com_id}`;
      const key = `${companyKey}|${days}`;
      let g = groups.get(key);
      if (!g) {
        const old = !c && p.com_id ? oldDetail.get(p.com_id) : undefined;
        const legacy = c?.legacy ?? p.com_id ?? null;
        g = {
          companyKey, days,
          name: c?.name ?? old?.name ?? "Customer",
          company: c?.company ?? old?.company ?? "Customer",
          email: c?.email ?? old?.email ?? null,
          invoicedWithinYear: !!c?.invoiced || (!!legacy && oldInvoiced.has(legacy)),
          invoice: p.customer_id ? invoiceOf.get(p.customer_id) ?? null : null,
          products: [],
        };
        groups.set(key, g);
      }
      if (!g.products.some((x) => x.domain === p.domain && x.proType === p.pro_type && x.endDate === p.end_date)) {
        g.products.push({
          days, companyKey, customerId: p.customer_id, legacyComId: c?.legacy ?? p.com_id ?? null,
          domain: p.domain, proType: p.pro_type, endDate: p.end_date, source: p.source,
        });
      }
    }
    return Array.from(groups.values()).sort((a, b) => b.days - a.days || a.name.localeCompare(b.name));
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

const TYPE_ORDER = { domain: 0, hosting: 1, ssl: 2 } as const;
const ddmmyyyy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Template data of one company email (same shape as the catalog sample). */
export function renewalMessage(c: RenewalCompany): JobMessage {
  const items = c.products
    .slice()
    .sort((a, b) => a.endDate.localeCompare(b.endDate) || a.domain.localeCompare(b.domain) || TYPE_ORDER[a.proType] - TYPE_ORDER[b.proType])
    .map((p) => ({
      domain: p.domain,
      typeLabel: p.proType === "domain" ? "" : p.proType.charAt(0).toUpperCase() + p.proType.slice(1),
      expiry: ddmmyyyy(p.endDate),
    }));
  const inv = c.invoice;
  return {
    to: c.email ? [c.email] : [],
    name: c.name,
    attachmentNames: inv ? [invoiceFileName(inv.number, "Renewal_Proposal_Invoice")] : undefined,
    attachments: inv
      ? async () => {
          const a = await invoicePdfAttachment(inv.id, "Renewal_Proposal_Invoice");
          return a ? [a] : [];
        }
      : undefined,
    afterSend: async ({ status, error, runId, jobId, to, cc }) => {
      const values: any[] = [];
      const rows = c.products.map((p, i) => {
        const b = i * 15;
        values.push(runId, jobId, c.companyKey, p.customerId, c.company, p.domain, p.proType, p.endDate, p.days,
          to.join(", ") || null, cc.join(", ") || null, inv?.id ?? null, inv?.number ?? null, status, error?.slice(0, 1000) ?? null);
        return `(${Array.from({ length: 15 }, (_, k) => `$${b + k + 1}`).join(", ")})`;
      });
      if (!rows.length) return;
      // a product already logged 'sent' (unique index) is ignored
      await pool.query(
        `INSERT INTO drm.domain_renewal_reminder_log
           (run_id, job_id, company_key, customer_id, company, domain, product_type, end_date, days_before,
            email_to, cc, invoice_id, invoice_number, status, error)
         VALUES ${rows.join(", ")}
         ON CONFLICT DO NOTHING`, values);
    },
    data: {
      customer: { name: c.name },
      report: { serviceWord: items.length > 1 ? "all" : "one" },
      items,
      company: { phone: SUPPORT_UAN },
    },
  };
}

export const domainRenewalReminderJob = catalogJob("domain_renewal_reminder", async ({ options, now }): Promise<JobBuildResult> => {
  const intervals = parseIntervals(options.intervals);
  const today = pktDate(now);
  const skippedSent = { count: 0 };
  const companies = await loadRenewalsDue(today, intervals, skippedSent);
  const invoiced = companies.filter((c) => c.invoicedWithinYear);
  const eligible = companies.filter((c) => !c.invoicedWithinYear);
  const noEmail = eligible.filter((c) => !c.email);
  const send = eligible.filter((c) => c.email);
  const messages = send.map(renewalMessage);
  const products = send.reduce((s, c) => s + c.products.length, 0);
  const perDay = intervals.map((d) => `${d}d:${send.filter((c) => c.days === d).length}`).join(" ");
  const withInvoice = send.filter((c) => c.invoice).length;
  return {
    messages,
    summary: `${messages.length} companies emailed (${products} products; ${perDay}; ${withInvoice} with invoice PDF); skipped ${invoiced.length} already invoiced within a year, ${noEmail.length} without a valid email, ${skippedSent.count} product(s) already reminded`,
    skipReason: messages.length === 0 ? `No renewal reminders due on ${today} (intervals ${intervals.join(",")})` : undefined,
  };
});
