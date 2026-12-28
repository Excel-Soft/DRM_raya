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

/**
 * Reserved clients (user decision 2026-12-28): a company added through Add Client
 * by one of these users is booked for that user on EVERY service — nobody else
 * (admins included) may add a follow-up on it. Value = display name for the message.
 */
const RESERVED_CLIENT_CREATORS: Record<string, string> = {
  "ece1f8fa-c068-4c05-b9b1-c6e2a945632c": "Muhammad Junaid Aazar",
};

/** Message when `userId` may not follow up this customer, else null. */
export async function reservedClientFollowupBlock(customerId: string, userId: string | null | undefined): Promise<string | null> {
  const ids = Object.keys(RESERVED_CLIENT_CREATORS);
  if (!customerId || !ids.length) return null;
  const { rows } = await pool.query<{ created_by: string }>(
    `select created_by::text from drm.customers where id::text = $1 and created_by::text = any($2::text[])`,
    [String(customerId), ids],
  );
  const creator = rows[0]?.created_by;
  if (!creator) return null;
  if (userId && String(userId).toLowerCase() === creator.toLowerCase()) return null;
  return "Already booked — this client is reserved. No one else can add a follow-up on any service.";
}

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

/** True when this customer has at least one sub-service open on Public Pool (Follow up). */
export async function customerHasOpenPublicPoolFollowup(customerId: string): Promise<boolean> {
  const deal = await pool.query(
    `SELECT 1 FROM (${RECENT_DEAL_CUSTOMERS_SQL}) x WHERE x.customer_id = $1::uuid LIMIT 1`,
    [customerId],
  );
  if ((deal.rowCount ?? 0) > 0) return false;
  const { rows } = await pool.query(
    `SELECT 1
       FROM drm.service_subservices ss
      WHERE NOT EXISTS (
        SELECT 1 FROM (${RECENT_SERVICE_FOLLOWUPS_SQL}) r
         WHERE r.customer_id = $1::uuid AND r.sub = ${norm("ss.name")}
      )
      LIMIT 1`,
    [customerId],
  );
  return rows.length > 0;
}

// ---------------------------------------------------------------------------
// Per-service lock (user decision 2026-12-10): anyone may follow up any company,
// but a SERVICE of a company belongs for 60 days to the person whose follow-up,
// quotation or (direct) invoice on that service is the latest. Other people —
// the company owner included — cannot follow up that service until 60 days pass;
// every other service of the company stays open to everyone. Admin-level roles
// are not locked (checked by the caller).

export type ServiceLock = {
  sub: string; userId: string; userName: string | null; at: Date; until: Date;
  /** Latest quotation / direct invoice on this service in the 60 days (null = follow-ups only). */
  dealAt?: Date | null;
};

/** Latest Super HOD / Admin unlock per sub-service of this customer (drm.followup_service_unlocks). */
async function latestUnlocks(customerId: string): Promise<Map<string, { at: Date; byName: string | null; reason: string | null }>> {
  const out = new Map<string, { at: Date; byName: string | null; reason: string | null }>();
  try {
    const { rows } = await pool.query(
      `SELECT DISTINCT ON (x.sub) x.sub, x.unlocked_at, x.reason,
              coalesce(nullif(trim(u.full_name), ''), u.name) AS by_name
         FROM drm.followup_service_unlocks x
         LEFT JOIN drm.users u ON u.id = x.unlocked_by
        WHERE x.customer_id = $1::uuid
        ORDER BY x.sub, x.unlocked_at DESC`,
      [customerId],
    );
    for (const r of rows) out.set(String(r.sub), { at: new Date(r.unlocked_at), byName: r.by_name ?? null, reason: r.reason ?? null });
  } catch (e) {
    console.error("[service-locks] unlock lookup failed (ignored):", (e as any)?.message ?? e);
  }
  return out;
}

/**
 * Locks as enforced: a follow-up-only lock (no quotation / invoice) is dropped when Super HOD /
 * Admin unlocked it after its latest follow-up. A new follow-up after the unlock locks it again.
 */
export async function serviceLocksForCustomer(customerId: string, subNames: string[]): Promise<Map<string, ServiceLock>> {
  const locks = await rawServiceLocksForCustomer(customerId, subNames);
  if (!locks.size) return locks;
  const unlocks = await latestUnlocks(customerId);
  for (const [sub, lock] of Array.from(locks.entries())) {
    const un = unlocks.get(sub);
    if (un && !lock.dealAt && un.at >= lock.at) locks.delete(sub);
  }
  return locks;
}

export { latestUnlocks as latestServiceUnlocks };

/** Latest activity holder per normalized sub-service name for this customer, last 60 days. */
export async function rawServiceLocksForCustomer(customerId: string, subNames: string[]): Promise<Map<string, ServiceLock>> {
  const wanted = Array.from(new Set(subNames.map(normServiceName).filter(Boolean)));
  const locks = new Map<string, ServiceLock>();
  if (!wanted.length) return locks;

  const { rows } = await pool.query(
    `
    WITH acts AS (
      SELECT l.added_by AS user_id, ${norm("l.service_type")} AS sub,
             coalesce(l.legacy_created_at, l.created_at) AS at, false AS deal
        FROM drm.follow_up_service_lines l
       WHERE l.customer_id = $1::uuid AND l.service_type IS NOT NULL AND l.added_by IS NOT NULL
         AND coalesce(l.legacy_created_at, l.created_at) >= now() - interval '${OPEN_SERVICE_DAYS} days'
      UNION ALL
      SELECT coalesce(f.created_by, f.assigned_to), ${norm("ss.name")},
             coalesce(d.activity_at, d.created_at), false
        FROM drm.follow_ups f
        JOIN drm.followup_subservice_details d ON d.followup_id = f.id
        JOIN drm.service_subservices ss ON ss.id = d.subservice_id
       WHERE f.customer_id = $1::uuid AND coalesce(f.is_deleted, false) = false
         AND coalesce(f.created_by, f.assigned_to) IS NOT NULL
         AND coalesce(d.activity_at, d.created_at) >= now() - interval '${OPEN_SERVICE_DAYS} days'
      UNION ALL
      SELECT q.created_by::uuid, ${norm("ss.name")}, q.created_at, true
        FROM drm.quotations q
        JOIN drm.quotation_items qi ON qi.quotation_id = q.id
        JOIN drm.service_subservices ss ON ss.id::text = qi.product_id OR ss.name = qi.product_id
       WHERE q.customer_id = $1::text
         AND q.created_by ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         AND q.created_at >= now() - interval '${OPEN_SERVICE_DAYS} days'
    )
    SELECT DISTINCT ON (a.sub) a.sub, a.user_id::text AS user_id, a.at,
           coalesce(nullif(trim(u.full_name), ''), u.name) AS user_name,
           max(a.at) FILTER (WHERE a.deal) OVER (PARTITION BY a.sub) AS deal_at
      FROM acts a
      LEFT JOIN drm.users u ON u.id = a.user_id
     WHERE a.sub = ANY($2::text[])
     ORDER BY a.sub, a.at DESC
    `,
    [customerId, wanted],
  );
  for (const r of rows) {
    const at = new Date(r.at);
    locks.set(String(r.sub), {
      sub: String(r.sub), userId: String(r.user_id), userName: r.user_name ?? null, at,
      until: new Date(at.getTime() + OPEN_SERVICE_DAYS * 86_400_000),
      dealAt: r.deal_at ? new Date(r.deal_at) : null,
    });
  }

  // Direct invoices (not made from a quotation — those are covered above). items is JSON text;
  // parsed here so one malformed row can never break the follow-up.
  const inv = await pool.query(
    `SELECT i.items, i.created_by_user_id::text AS user_id, i.created_at,
            coalesce(nullif(trim(u.full_name), ''), u.name) AS user_name
       FROM drm.invoices i
       LEFT JOIN drm.users u ON u.id = i.created_by_user_id
      WHERE i.customer_id = $1::uuid AND i.quotation_id IS NULL AND i.created_by_user_id IS NOT NULL
        AND i.created_at >= now() - interval '${OPEN_SERVICE_DAYS} days'`,
    [customerId],
  );
  if (inv.rows.length) {
    const subs = await pool.query(`SELECT id::text AS id, name FROM drm.service_subservices`);
    const nameById = new Map<string, string>(subs.rows.map((s: any) => [String(s.id), String(s.name)]));
    for (const r of inv.rows) {
      let items: any[] = [];
      try { const parsed = JSON.parse(String(r.items || "[]")); if (Array.isArray(parsed)) items = parsed; } catch { /* ignore */ }
      for (const it of items) {
        const pid = String(it?.productId ?? "");
        const raw = nameById.get(pid) ?? (pid || String(it?.name ?? ""));
        const sub = normServiceName(raw);
        if (!wanted.includes(sub)) continue;
        const at = new Date(r.created_at);
        const cur = locks.get(sub);
        const dealAt = cur?.dealAt && cur.dealAt > at ? cur.dealAt : at;
        if (!cur || cur.at < at) {
          locks.set(sub, { sub, userId: String(r.user_id), userName: r.user_name ?? null, at,
            until: new Date(at.getTime() + OPEN_SERVICE_DAYS * 86_400_000), dealAt });
        } else {
          cur.dealAt = dealAt;
        }
      }
    }
  }
  return locks;
}
