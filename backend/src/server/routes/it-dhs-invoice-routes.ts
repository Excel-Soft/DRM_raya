/**
 * IT → Domain / Hosting / SSL Invoices (2026-12-19).
 * Every invoice line of the "Domain Hosting" service (domain, hosting plans, SSL, VPS) in a
 * date range, old-DRM and new-app invoices together, each marked New or Renewal:
 *   Renewal when the old DRM marked it renewal (domain_renewal = 1), the quotation type is
 *   Renewal, an earlier (30+ days) not-rejected Domain Hosting line exists for the same domain
 *   or for the same company and product kind, or the domain was in drm.it_domains 30+ days
 *   before. The old-DRM flag alone is not trusted for New: sales often left it at 0 on renewals.
 *   typeReason says why.
 * lastInvoiceId/Number/Date: the earlier invoice of the same product kind (else the one that made
 * it a renewal); lastPkr / diffPkr: that line after its discount and this line minus it.
 * Amount: each line's share of the invoice after discount (line PKR x invoice total / all
 * lines PKR); grossPkr is the line before discount.
 * accountStatus: Approved (Accounts Paid), Pending, Rejected (Not Pay / HOD Cancel / Cancelled).
 * Viewers: IT Manager, HOD, Admin (same as the IT Quotation Report).
 *
 * basis=paid (2026-12-24): money RECEIVED in the range instead of invoices made — one row per
 * payment x Domain Hosting line, dated by the payment, amount = payment x the line's share of
 * its invoice (line PKR / all lines PKR), the same split as Audit → Expense Report, so the
 * month totals match its IT Department. Old DRM webxl_payments + new-app ledger 'Invoice
 * Payment' credits not copied from it; Free / Delay payments are not money and are left out.
 */
import type { Express } from "express";
import { pool } from "../db";

const VIEW_ROLES = new Set(["it_manager", "hod", "super_hod", "admin", "super_admin"]);
const YMD = /^\d{4}-\d{2}-\d{2}$/;

const DHS_INVOICES_SQL = `
with dhs_names as (
  select distinct on (id) id::text as pid, lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')) as k,
         btrim(regexp_replace(name, '\\s+', ' ', 'g')) as name
    from drm.service_subservices where service_id = '7da77c39-6c7d-4494-8d51-b4a2ad94df92'
),
dhs_keys as (select distinct on (k) k, name from dhs_names order by k, name),
leg as (
  select distinct on (w.invoice_id::text) w.invoice_id::text as lid, btrim(w.domain_renewal) as flag,
         btrim(coalesce(w.account, '')) as account, btrim(coalesce(w.hod, '')) as hod,
         (btrim(coalesce(w.pay, '')) ~ '^[0-9.]+$' and btrim(w.pay)::numeric > 0
          or exists (select 1 from legacy_archive.webxl_payments p where p.invoice_id = w._legacy_pk)) as has_pay
    from legacy_archive.webxl_invoice w order by w.invoice_id::text
),
-- Every Domain Hosting line of every invoice (all dates): the report rows and their history.
items as (
  select i.id as invoice_id, i.invoice_number, i.created_at, i.customer_id, i.customer_name, i.status, i.notes,
         i.currency, i.created_by_user_id, i.quotation_id, it.ord,
         coalesce(dn.name, dk.name, dk2.name) as product,
         nullif(btrim(coalesce(nullif(it.j->>'detail', ''), it.j->>'description', '')), '') as detail,
         coalesce(nullif(it.j->>'unitPrice', '')::numeric, 0) * coalesce(nullif(it.j->>'quantity', '')::numeric, 1) as usd,
         coalesce(nullif(it.j->>'totalPkr', '')::numeric, nullif(it.j->>'total', '')::numeric, 0) as pkr
    from drm.invoices i
   cross join lateral jsonb_array_elements(i.items::jsonb) with ordinality it(j, ord)
   cross join lateral (select
           lower(regexp_replace(btrim(coalesce(nullif(it.j->>'productId', ''), it.j->>'name', '')), '\\s+', ' ', 'g')) as k1,
           lower(regexp_replace(btrim(coalesce(it.j->>'name', '')), '\\s+', ' ', 'g')) as k2) kk
    left join dhs_names dn on dn.pid = it.j->>'productId'
    left join dhs_keys dk on dk.k = kk.k1
    left join dhs_keys dk2 on dk2.k = kk.k2
   where not coalesce(i.is_deleted, false)
     and (dn.pid is not null or dk.k is not null or dk2.k is not null)
),
xd as (
  select it.*,
         case when it.product ~* 'ssl' then 'SSL' when it.product ~* 'vps' then 'VPS'
              when it.product ~* 'host|disk' then 'Hosting' else 'Domain' end as category,
         lower(regexp_replace(regexp_replace(substring(coalesce(it.detail, '') from '([a-zA-Z0-9][a-zA-Z0-9-]*(\\.[a-zA-Z0-9-]+)*\\.[a-zA-Z]{2,})'),
               '^www\\.', '', 'i'), '/.*$', '')) as domain0,
         lower(regexp_replace(coalesce(it.customer_name, ''), '[^a-zA-Z0-9]', '', 'g')) as cname,
         leg.flag as legacy_flag, leg.account as leg_account, leg.hod as leg_hod, leg.has_pay as leg_has_pay,
         q.quotation_type,
         -- Accounts approval. Old DRM: account Paid (HOD not Cancel); before the approval steps
         -- (up to 2024-11-19) an invoice with a payment counts. New app: status Paid.
         case
           when it.invoice_number ~ '^LEG-\\d+$' then
             case when leg.hod = 'Cancel' or leg.account in ('Not Pay', 'Rejected') then 'Rejected'
                  when leg.account = 'Paid' then 'Approved'
                  when leg.account = '' and leg.hod <> 'Pending' and it.created_at < '2024-11-20'
                       and coalesce(leg.has_pay, false) then 'Approved'
                  else 'Pending' end
           when it.status::text = 'Paid' then 'Approved'
           when it.status::text = 'Cancelled' or lower(it.status::text) like '%reject%'
                or coalesce(it.notes, '') like '%"accountStatus":"Not Pay"%' then 'Rejected'
           else 'Pending'
         end as account_status
    from items it
    left join drm.quotations q on q.id = it.quotation_id
    left join leg on it.invoice_number ~ '^LEG-\\d+$' and leg.lid = regexp_replace(it.invoice_number, '^LEG-0*', '')
),
-- A line without a domain (e.g. "Hosting (1GB) For 1 Year") takes its invoice's domain.
x as (
  select xd.*, coalesce(xd.domain0, max(xd.domain0) over (partition by xd.invoice_id)) as domain from xd
),
-- Report rows, with each line's share of its invoice after discount:
-- line PKR x (invoice PKR / all lines PKR of the invoice).
r as (
  select x.*,
         case when t.lines_pkr > 0 then least(1, t.inv_pkr / t.lines_pkr) else 1 end as ratio,
         t.inv_pkr, t.item_count, t.lines_pkr
    from x
    join drm.invoices i on i.id = x.invoice_id
   cross join lateral (select
           i.total::numeric * case when upper(coalesce(i.currency, 'PKR')) = 'USD' then coalesce(nullif(i.dollar_rate, 0), 1) else 1 end as inv_pkr,
           (select sum(coalesce(nullif(l->>'totalPkr', '')::numeric, nullif(l->>'total', '')::numeric, 0))
              from jsonb_array_elements(i.items::jsonb) l) as lines_pkr,
           jsonb_array_length(i.items::jsonb) as item_count) t
   where x.created_at >= $1::date and x.created_at < $2::date + 1
),
-- Renewal evidence: an earlier (30+ days) not-rejected Domain Hosting invoice line of the same
-- domain, or of the same company (customer or name) for the same product kind; or the domain in
-- the IT Domains list 30+ days before.
prev as (
  select r.invoice_id, r.ord, p.invoice_id as prev_invoice_id, p.invoice_number as prev_invoice, to_char(p.created_at, 'YYYY-MM-DD') as prev_date
    from r
    join lateral (
      select h.invoice_id, h.invoice_number, h.created_at from x h
       where h.created_at < r.created_at - interval '30 days' and h.account_status <> 'Rejected'
         and ((r.domain is not null and h.domain = r.domain)
              or (h.category = r.category and (h.customer_id = r.customer_id or (r.cname <> '' and h.cname = r.cname))))
       order by h.created_at desc limit 1) p on true
),
-- Last earlier line of the same product kind (same domain, customer or company name):
-- its amount after that invoice's discount, for the price difference.
last_same as (
  select r.invoice_id, r.ord, h.invoice_id as last_id, h.invoice_number as last_number,
         to_char(h.created_at, 'YYYY-MM-DD') as last_date,
         h.pkr * (case when t.lines_pkr > 0 then least(1, t.inv_pkr / t.lines_pkr) else 1 end) as last_pkr
    from r
    join lateral (
      select h.invoice_id, h.invoice_number, h.created_at, h.pkr from x h
       where h.created_at < r.created_at - interval '30 days' and h.account_status <> 'Rejected'
         and h.category = r.category
         and ((r.domain is not null and h.domain = r.domain)
              or h.customer_id = r.customer_id or (r.cname <> '' and h.cname = r.cname))
       order by h.created_at desc limit 1) h on true
    join drm.invoices i on i.id = h.invoice_id
   cross join lateral (select
           i.total::numeric * case when upper(coalesce(i.currency, 'PKR')) = 'USD' then coalesce(nullif(i.dollar_rate, 0), 1) else 1 end as inv_pkr,
           (select sum(coalesce(nullif(l->>'totalPkr', '')::numeric, nullif(l->>'total', '')::numeric, 0))
              from jsonb_array_elements(i.items::jsonb) l) as lines_pkr) t
),
dom as (
  select r.invoice_id, r.ord, min(d.created_at) as since
    from r join drm.it_domains d
      on r.domain is not null
     and lower(regexp_replace(regexp_replace(regexp_replace(regexp_replace(btrim(d.domain_name), '^https?://', '', 'i'), '/.*$', ''), '^www\\.', '', 'i'), '[^a-zA-Z0-9.-]', '', 'g')) = r.domain
     and d.created_at < r.created_at - interval '30 days'
   group by 1, 2
)
select r.invoice_id as "invoiceId", r.invoice_number as "invoiceNumber", to_char(r.created_at, 'YYYY-MM-DD') as date,
       r.customer_name as company, r.product, r.category, r.domain, r.detail, r.status, r.currency,
       round(r.usd * r.ratio, 2)::float as usd, round(r.pkr * r.ratio)::float as pkr, round(r.pkr)::float as "grossPkr",
       r.account_status as "accountStatus",
       round(r.inv_pkr)::float as "invoicePkr", r.item_count::int as "invoiceItems",
       coalesce(r.lines_pkr, 0)::float as "invoiceLinesPkr",
       (count(*) over (partition by r.invoice_id))::int as "invoiceDhsLines",
       coalesce(nullif(btrim(u.full_name), ''), u.name, u.username) as "createdBy",
       case when r.legacy_flag = '1' or initcap(btrim(coalesce(r.quotation_type, ''))) = 'Renewal'
              or prev.prev_invoice is not null or dom.since is not null then 'Renewal' else 'New' end as type,
       case when r.legacy_flag = '1' then 'Marked renewal in old DRM'
            when initcap(btrim(coalesce(r.quotation_type, ''))) = 'Renewal' then 'Renewal quotation'
            when prev.prev_invoice is not null then 'Invoiced before: ' || prev.prev_invoice || ' (' || prev.prev_date || ')'
            when dom.since is not null then 'In Domains list since ' || to_char(dom.since, 'YYYY-MM-DD')
            else 'No earlier invoice for this domain/company' end as "typeReason",
       coalesce(ls.last_id, prev.prev_invoice_id) as "lastInvoiceId",
       coalesce(ls.last_number, prev.prev_invoice) as "lastInvoiceNumber",
       coalesce(ls.last_date, prev.prev_date) as "lastInvoiceDate",
       round(ls.last_pkr)::float as "lastPkr",
       case when ls.last_pkr is not null then (round(r.pkr * r.ratio) - round(ls.last_pkr))::float end as "diffPkr"
  from r
  left join prev on prev.invoice_id = r.invoice_id and prev.ord = r.ord
  left join dom on dom.invoice_id = r.invoice_id and dom.ord = r.ord
  left join last_same ls on ls.invoice_id = r.invoice_id and ls.ord = r.ord
  left join drm.users u on u.id = r.created_by_user_id
 order by r.created_at desc, r.invoice_number, r.ord
`;

/** Payments received in [$1, $2] (Pakistan dates). key: L:<old invoice id> or I:<new-app invoice id>. */
const PAYMENTS_SQL = `
  select 'L:' || btrim(p.invoice_id::text) as key, left(p.create_date::text, 10) as paid_on,
         coalesce(substring(replace(p.amount::text, ',', '') from '-?[0-9]+(?:[.][0-9]+)?')::numeric, 0)::float as amount,
         case lower(btrim(coalesce(p.method::text, ''))) when 'cash' then 'Cash' when 'bank transfar' then 'Bank Transfer'
              when '' then 'Not set' else initcap(btrim(p.method::text)) end as method,
         nullif(nullif(btrim(p.receipt_number::text), ''), '0') as receipt,
         (select case when i.create_date::text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' and left(i.create_date::text, 4) <> '0000'
                      then left(i.create_date::text, 10) end
            from legacy_archive.webxl_invoice i where i.invoice_id::text = p.invoice_id::text limit 1) as inv_on
    from legacy_archive.webxl_payments p
   where p.create_date::text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' and left(p.create_date::text, 4) <> '0000'
     and left(p.create_date::text, 10)::date between $1::date and $2::date
     and lower(btrim(coalesce(p.method::text, ''))) not in ('free', 'delay')
  union all
  select 'I:' || le.reference_id::text,
         to_char(((coalesce(le.date, le.entry_date, le.created_at) at time zone current_setting('TimeZone')) at time zone 'Asia/Karachi')::date, 'YYYY-MM-DD'),
         le.amount::float,
         case when coalesce(inv.payment_method, '') ~* 'cash' then 'Cash'
              when coalesce(inv.payment_method, '') ~* 'bank|transf|online' then 'Bank Transfer'
              when coalesce(btrim(inv.payment_method), '') = '' then 'Not set' else initcap(btrim(inv.payment_method)) end,
         nullif(nullif(btrim(le.receipt_number::text), ''), '0'),
         to_char(((inv.created_at at time zone current_setting('TimeZone')) at time zone 'Asia/Karachi')::date, 'YYYY-MM-DD')
    from drm.ledger_entries le
    join drm.invoices inv on inv.id::text = le.reference_id::text
   where le.reference_type = 'Invoice' and le.category = 'Invoice Payment' and le.entry_type = 'Credit'
     and le.reversal_of_id is null
     and coalesce(inv.payment_method, '') !~* '^\\s*(free|delay)\\s*$'
     and not exists (select 1 from migration_meta.migration_legacy_ids lm
                      where lm.modern_table = 'ledger_entries' and lm.modern_id = le.id::text)
     and ((coalesce(le.date, le.entry_date, le.created_at) at time zone current_setting('TimeZone')) at time zone 'Asia/Karachi')::date
         between $1::date and $2::date`;

/** Invoice lines -> one row per payment received in the range (see basis=paid above). */
function linesByPayment(lines: any[], payments: any[]) {
  const byKey = new Map<string, any[]>();
  const add = (k: string, r: any) => byKey.set(k, [...(byKey.get(k) ?? []), r]);
  for (const r of lines) {
    add(`I:${r.invoiceId}`, r);
    const m = /^LEG-0*(\d+)$/.exec(String(r.invoiceNumber || ""));
    if (m) add(`L:${m[1]}`, r);
  }
  const out: any[] = [];
  for (const p of payments) {
    for (const r of byKey.get(p.key) ?? []) {
      const share = r.invoiceLinesPkr > 0 ? Math.min(1, r.grossPkr / r.invoiceLinesPkr) : 1 / Math.max(1, r.invoiceItems || 1);
      out.push({
        ...r,
        invoiceDate: r.date, date: p.paid_on,
        pkr: Math.round(p.amount * share), usd: 0,
        paidAmount: p.amount, paidShare: Math.round(share * 1000) / 1000, paidMethod: p.method, paidReceipt: p.receipt,
      });
    }
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : String(a.invoiceNumber).localeCompare(String(b.invoiceNumber))));
}

export function registerItDhsInvoiceRoutes(app: Express) {
  app.get("/api/reports/it-dhs-invoices", async (req, res) => {
    const u = req.user as any;
    if (!u) return res.status(401).json({ error: "Not authenticated" });
    const roles = [u.activeRoleId, u.roleId, ...(u.roles || [])].filter(Boolean).map((r: string) => String(r).toLowerCase());
    if (!roles.some((r) => VIEW_ROLES.has(r))) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Only IT Manager, HOD or Admin can view this report" });
    }
    const start = String(req.query.startDate ?? "");
    const end = String(req.query.endDate ?? "");
    if (!YMD.test(start) || !YMD.test(end)) {
      return res.status(400).json({ error: "BadRequest", message: "startDate and endDate are required (YYYY-MM-DD)" });
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SET LOCAL statement_timeout = '${String(req.query.basis ?? "") === "paid" ? 45 : 30}s'`);
      // JIT compiling this query costs ~3.5s; the query itself runs in under 1s.
      await client.query("SET LOCAL jit = off");
      let rows: any[];
      if (String(req.query.basis ?? "") === "paid") {
        // A payment can be for an older invoice: load lines from the oldest paid invoice (less a
        // week for date-basis slack; the whole history takes ~25s, a few months well under 5s).
        const pays = (await client.query(PAYMENTS_SQL, [start, end])).rows;
        const oldest = pays.map((p: any) => p.inv_on).filter(Boolean).sort()[0] ?? start;
        const from = new Date(Date.parse(`${oldest < start ? oldest : start}T00:00:00Z`) - 7 * 864e5).toISOString().slice(0, 10);
        const lines = pays.length ? (await client.query(DHS_INVOICES_SQL, [from, end])).rows : [];
        rows = linesByPayment(lines, pays);
      } else {
        rows = (await client.query(DHS_INVOICES_SQL, [start, end])).rows;
      }
      await client.query("COMMIT");
      res.json({ rows });
    } catch (e: any) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("Error loading IT domain/hosting/SSL invoices", e);
      res.status(500).json({ error: "InternalError", message: "Failed to load the report" });
    } finally {
      client.release();
    }
  });
}
