/**
 * IT → Domain / Hosting / SSL Invoices (2026-12-19).
 * Every invoice line of the "Domain Hosting" service (domain, hosting plans, SSL, VPS) in a
 * date range, old-DRM and new-app invoices together, each marked New or Renewal:
 *   - old-DRM invoices (LEG-<id>): old invoice's domain_renewal flag (1 = Renewal).
 *   - new-app invoices: quotation type New/Renewal if set; else Renewal when the line's domain
 *     (or, with no domain in the line, any domain of the customer) was already in drm.it_domains
 *     before the invoice date; else New.
 * Viewers: IT Manager, HOD, Admin (same as the IT Quotation Report).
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
inv as (
  select i.* from drm.invoices i
   where not coalesce(i.is_deleted, false)
     and i.created_at >= $1::date and i.created_at < $2::date + 1
),
items as (
  select i.id as invoice_id, i.invoice_number, i.created_at, i.customer_id, i.customer_name, i.status,
         i.currency, i.dollar_rate, i.created_by_user_id, i.quotation_id, it.ord,
         coalesce(dn.k, dk.k) as product_key,
         coalesce(dn.name, dk.name) as product,
         nullif(btrim(coalesce(nullif(it.j->>'detail', ''), it.j->>'description', '')), '') as detail,
         coalesce(nullif(it.j->>'unitPrice', '')::numeric, 0) * coalesce(nullif(it.j->>'quantity', '')::numeric, 1) as usd,
         coalesce(nullif(it.j->>'totalPkr', '')::numeric, nullif(it.j->>'total', '')::numeric, 0) as pkr
    from inv i
   cross join lateral jsonb_array_elements(i.items::jsonb) with ordinality it(j, ord)
    left join dhs_names dn on dn.pid = it.j->>'productId'
    left join dhs_names dk on dk.k = lower(regexp_replace(btrim(coalesce(nullif(it.j->>'productId', ''), it.j->>'name', '')), '\\s+', ' ', 'g'))
                           or dk.k = lower(regexp_replace(btrim(coalesce(it.j->>'name', '')), '\\s+', ' ', 'g'))
   where dn.pid is not null or dk.k is not null
),
leg as (
  select distinct on (invoice_id::text) invoice_id::text as lid, btrim(domain_renewal) as flag
    from legacy_archive.webxl_invoice order by invoice_id::text
),
items1 as (select distinct on (invoice_id, ord) * from items order by invoice_id, ord),
x as (
  select it.*,
         lower(regexp_replace(regexp_replace(substring(coalesce(it.detail, '') from '([a-zA-Z0-9][a-zA-Z0-9-]*(\\.[a-zA-Z0-9-]+)*\\.[a-zA-Z]{2,})'),
               '^www\\.', '', 'i'), '/.*$', '')) as domain,
         leg.flag as legacy_flag,
         q.quotation_type
    from items1 it
    left join drm.quotations q on q.id = it.quotation_id
    left join leg on it.invoice_number ~ '^LEG-\\d+$' and leg.lid = regexp_replace(it.invoice_number, '^LEG-0*', '')
)
select x.invoice_id as "invoiceId", x.invoice_number as "invoiceNumber", to_char(x.created_at, 'YYYY-MM-DD') as date,
       x.customer_name as company, x.product,
       case when x.product ~* 'ssl' then 'SSL' when x.product ~* 'vps' then 'VPS'
            when x.product ~* 'host|disk' then 'Hosting' else 'Domain' end as category,
       x.domain, x.detail, x.status, x.currency, round(x.usd, 2)::float as usd, round(x.pkr)::float as pkr,
       coalesce(nullif(btrim(u.full_name), ''), u.name, u.username) as "createdBy",
       case
         when x.invoice_number ~ '^LEG-\\d+$' then case when x.legacy_flag = '1' then 'Renewal' else 'New' end
         when initcap(btrim(coalesce(x.quotation_type, ''))) = 'Renewal' then 'Renewal'
         when initcap(btrim(coalesce(x.quotation_type, ''))) = 'New' then 'New'
         when x.domain is not null and exists (
           select 1 from drm.it_domains d
            where lower(regexp_replace(regexp_replace(regexp_replace(regexp_replace(btrim(d.domain_name), '^https?://', '', 'i'), '/.*$', ''), '^www\\.', '', 'i'), '[^a-zA-Z0-9.-]', '', 'g')) = x.domain
              and d.created_at < x.created_at) then 'Renewal'
         when x.domain is null and exists (
           select 1 from drm.it_domains d where d.customer_id = x.customer_id and d.created_at < x.created_at) then 'Renewal'
         else 'New'
       end as type
  from x
  left join drm.users u on u.id = x.created_by_user_id
 order by x.created_at desc, x.invoice_number, x.ord`;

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
      await client.query("SET LOCAL statement_timeout = '30s'");
      const { rows } = await client.query(DHS_INVOICES_SQL, [start, end]);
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
