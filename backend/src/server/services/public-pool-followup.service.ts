// Public Pool (Follow up) — old func.php get_*_no_followup_* rules, with the
// 2026-11-30 change: leads never leave the sales person's Private pool any more;
// instead each SERVICE of a company becomes open for follow-up by anyone when it
// had no follow-up for 60 days (and the company had no quotation / invoice in 60
// days). The company stays assigned to its owner.
//
// Follow-up service history comes from two places:
//   * drm.follow_up_service_lines     — old DRM follow-ups (service_type = name)
//   * drm.followup_subservice_details — new DRM follow-ups (subservice_id)
// Names are compared after dropping a trailing "Package" (old "Basic Package" =
// new "Basic", old "KWA-KAP" = new "KWA-KAP Package").
import { pool } from "../db";

export const OPEN_SERVICE_DAYS = 60;

const norm = (expr: string) => `lower(btrim(regexp_replace(${expr}, '\\s*package\\s*$', '', 'i')))`;

export function normServiceName(name: string): string {
  return name.trim().replace(/\s*package\s*$/i, "").trim().toLowerCase();
}

/** customer_id + normalized sub-service name of every follow-up in the last 60 days. */
export const RECENT_SERVICE_FOLLOWUPS_SQL = `
  SELECT l.customer_id, ${norm("l.service_type")} AS sub
    FROM drm.follow_up_service_lines l
   WHERE l.customer_id IS NOT NULL AND l.service_type IS NOT NULL
     AND coalesce(l.legacy_created_at, l.created_at) >= now() - interval '${OPEN_SERVICE_DAYS} days'
  UNION
  SELECT f.customer_id, ${norm("ss.name")} AS sub
    FROM drm.followup_subservice_details d
    JOIN drm.follow_ups f ON f.id = d.followup_id
    JOIN drm.service_subservices ss ON ss.id = d.subservice_id
   WHERE coalesce(d.activity_at, d.created_at) >= now() - interval '${OPEN_SERVICE_DAYS} days'
`;

/** Customers with a quotation or invoice in the last 60 days (nothing is open for them). */
export const RECENT_DEAL_CUSTOMERS_SQL = `
  SELECT q.customer_id::uuid AS customer_id FROM drm.quotations q
   WHERE q.created_at >= now() - interval '${OPEN_SERVICE_DAYS} days'
     AND q.customer_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  UNION
  SELECT i.customer_id FROM drm.invoices i
   WHERE i.created_at >= now() - interval '${OPEN_SERVICE_DAYS} days' AND i.customer_id IS NOT NULL
`;

/** Of the given sub-service names, those NOT open for this customer (followed-up / dealt in 60 days). */
export async function closedServicesForCustomer(customerId: string, subNames: string[]): Promise<string[]> {
  if (!subNames.length) return [];
  const deal = await pool.query(
    `SELECT 1 FROM (${RECENT_DEAL_CUSTOMERS_SQL}) x WHERE x.customer_id = $1::uuid LIMIT 1`,
    [customerId],
  );
  if ((deal.rowCount ?? 0) > 0) return subNames;
  const { rows } = await pool.query(
    `SELECT DISTINCT sub FROM (${RECENT_SERVICE_FOLLOWUPS_SQL}) r WHERE r.customer_id = $1::uuid`,
    [customerId],
  );
  const recent = new Set(rows.map((r: any) => String(r.sub)));
  return subNames.filter((n) => recent.has(normServiceName(n)));
}
