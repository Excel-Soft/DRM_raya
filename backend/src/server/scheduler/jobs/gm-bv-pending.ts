// Replaces old DRM gm/gm_bv_pending_after_ten_day.php (10:00 daily): GM sales paid to Alibaba
// (AB pay date >= 2025-01-01, package not Kwa/Ai/Cat) whose user business verification (BV) date is
// still empty more than N days after the AB pay date. One combined report to management
// (gmBvPendingJob) and one notice per assigned user (gmBvPendingUserJob).
//
// Old-DRM GMs: drm.webxl_verify_gm_effective + the (com_id, user_id) webxl_gmaccount row with empty
// user_bv_date (old rule). If the GM's copy in this app (drm.gm_entries) already has a GM BV date,
// it is no longer pending, nor when a user BV date was entered for the company here
// (drm.legacy_bv_date_overrides). GMs created in this app: drm.gm_entries.gm_bv_date empty, AB pay date =
// latest paid drm.ab_payments.paid_date (same fields as the BV Report / Paid Alibaba screens).
import type { PoolClient } from "pg";
import { pktDate } from "../cron";
import type { JobMessage } from "../job-types";
import { catalogJob } from "./old-email-catalog";
import {
  LEGACY_COMPANY, LEGACY_USER, NOT_LEGACY, daysBetween, dropoutLabel, drmUsersByLegacyId, fmtMDY, newOrRc, readOnly,
} from "./old-gm-shared";

type BvRow = {
  company: string; package: string; method: string; person: string; personEmail: string;
  payDate: string; bvDate: string; renewalType: string; daysOverdue: number; dropout: string; createDate: string;
  /** recipient for the per-user email (drm.users) */
  userId: string | null; userEmail: string | null; userName: string; userActive: boolean;
};

const daysOpt = (o: Record<string, any>) => {
  const d = Number(o.days);
  return Number.isFinite(d) && d >= 0 ? Math.floor(d) : 5;
};

async function collectBvPending(c: PoolClient, days: number, today: string): Promise<BvRow[]> {
  const legacy = (await c.query(
    `WITH ga AS (
       SELECT DISTINCT ON (btrim(com_id), btrim(user_id)) btrim(com_id) AS com_id, btrim(user_id) AS user_id, user_bv_date
         FROM legacy_archive.webxl_gmaccount
        WHERE user_bv_date IS NULL OR user_bv_date = '' OR user_bv_date = '0000-00-00'
        ORDER BY btrim(com_id), btrim(user_id), _legacy_pk::bigint
     )
     SELECT v._legacy_pk, btrim(v.user_id) AS user_id, c.cname, v.package, v.status, v.pay_date, v.create_date,
            v.renwal, v.droupout, ga.user_bv_date, u.name AS user_name, nullif(btrim(u.email), '') AS user_email
       FROM drm.webxl_verify_gm_effective v
       JOIN ga ON ga.com_id = btrim(v.com_id) AND ga.user_id = btrim(v.user_id)
       ${LEGACY_COMPANY("c", "v.com_id")}
       ${LEGACY_USER("u", "v.user_id")}
      WHERE v._source_table = 'webxl_verify_gm'
        AND v.pay_date >= '2025-01-01'
        AND lower(btrim(v.package)) NOT IN ('kwa', 'ai', 'cat')
        -- BV date already entered on this GM in the new app
        AND NOT EXISTS (
          SELECT 1 FROM migration_meta.migration_legacy_ids m
            JOIN drm.gm_entries g ON g.id = m.modern_id::uuid
           WHERE m.entity_type = 'gm_entry' AND m.legacy_table = 'webxl_verify_gm' AND m.legacy_id = v._legacy_pk
             AND g.gm_bv_date IS NOT NULL)
        -- user BV date entered for this old company in the new app (Pending RC BV edit)
        AND NOT EXISTS (
          SELECT 1 FROM drm.legacy_bv_date_overrides o
           WHERE o.com_id = btrim(v.com_id) AND o.user_bv_date IS NOT NULL)
      ORDER BY v._legacy_pk::bigint DESC`)).rows;

  const modern = (await c.query(
    `SELECT g.company_name, g.package_type, g.payment_status, g.entry_type, g.renwal, g.dropout,
            to_char(g.created_at, 'YYYY-MM-DD HH24:MI:SS') AS created, to_char(ap.paid, 'YYYY-MM-DD') AS paid,
            u.id::text AS user_id, nullif(btrim(u.email), '') AS email, coalesce(u.is_active, true) AS active,
            coalesce(nullif(btrim(u.full_name), ''), u.name, g.sales_person_name) AS person
       FROM drm.gm_entries g
       JOIN (SELECT gm_entry_id, max(paid_date) AS paid FROM drm.ab_payments
              WHERE coalesce(is_deleted, false) = false AND status = 'paid' AND paid_date IS NOT NULL
              GROUP BY gm_entry_id) ap ON ap.gm_entry_id = g.id
       LEFT JOIN drm.users u ON u.id = g.sales_person_id
      WHERE coalesce(g.is_deleted, false) = false AND g.gm_bv_date IS NULL AND ap.paid >= '2025-01-01'
        AND lower(btrim(coalesce(g.package_type, ''))) NOT IN ('kwa', 'ai', 'cat', '')
        AND ${NOT_LEGACY("gm_entries", "g.id")}
      ORDER BY g.created_at DESC`)).rows;

  const users = await drmUsersByLegacyId(c, legacy.map((r: any) => r.user_id));
  const out: BvRow[] = [];
  for (const r of modern) {
    const d = daysBetween(r.paid, today);
    if (d <= days) continue;
    out.push({
      company: r.company_name || "", package: r.package_type || "", method: r.payment_status || "",
      person: r.person || "", personEmail: r.email || "", payDate: fmtMDY(r.paid), bvDate: "",
      renewalType: newOrRc(r.renwal, r.entry_type), daysOverdue: d, dropout: dropoutLabel(r.dropout), createDate: r.created || "",
      userId: r.user_id, userEmail: r.email, userName: r.person || "", userActive: r.active,
    });
  }
  for (const r of legacy) {
    const pay = String(r.pay_date || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(pay)) continue;
    const d = daysBetween(pay, today);
    if (d <= days) continue;
    const du = users.get(r.user_id);
    out.push({
      company: r.cname || "", package: r.package || "", method: r.status || "",
      person: r.user_name || du?.name || "", personEmail: du?.email || r.user_email || "",
      payDate: fmtMDY(pay), bvDate: r.user_bv_date ?? "", renewalType: newOrRc(r.renwal),
      daysOverdue: d, dropout: dropoutLabel(r.droupout), createDate: r.create_date || "",
      userId: du?.id ?? null, userEmail: du?.email ?? null, userName: du?.name || r.user_name || "", userActive: du?.active ?? false,
    });
  }
  return out;
}

const publicRow = (r: BvRow) => ({
  company: r.company, package: r.package, method: r.method, person: r.person, personEmail: r.personEmail,
  payDate: r.payDate, bvDate: r.bvDate, renewalType: r.renewalType, daysOverdue: r.daysOverdue,
  dropout: r.dropout, createDate: r.createDate,
});

export const gmBvPendingJob = catalogJob("gm_bv_pending", async ({ options, now }) => {
  const days = daysOpt(options);
  const rows = await readOnly((c) => collectBvPending(c, days, pktDate(now)));
  return {
    messages: [{ data: { report: { days }, rows: rows.map(publicRow), totals: { count: rows.length } } }],
    summary: `${rows.length} GM(s) with user BV pending more than ${days} days after AB pay date`,
    skipReason: rows.length ? undefined : `No GM has user BV pending more than ${days} days`,
  };
});

export const gmBvPendingUserJob = catalogJob("gm_bv_pending_user", async ({ options, now }) => {
  const days = daysOpt(options);
  const rows = await readOnly((c) => collectBvPending(c, days, pktDate(now)));
  const byUser = new Map<string, { email: string; name: string; rows: BvRow[] }>();
  let noEmail = 0;
  for (const r of rows) {
    if (!r.userId || !r.userEmail || !r.userActive) { noEmail++; continue; }
    const g = byUser.get(r.userId) ?? { email: r.userEmail, name: r.userName, rows: [] };
    g.rows.push(r);
    byUser.set(r.userId, g);
  }
  const messages: JobMessage[] = Array.from(byUser.values()).map((g) => ({
    to: [g.email],
    name: g.name,
    data: {
      employee: { name: g.name },
      rows: g.rows.map((r) => ({
        company: r.company, package: r.package, payDate: r.payDate, bvDate: r.bvDate, daysOverdue: r.daysOverdue, dropout: r.dropout,
      })),
    },
  }));
  return {
    messages,
    summary: `${messages.length} user(s), ${rows.length - noEmail} pending GM(s)` + (noEmail ? `; ${noEmail} row(s) skipped (no active drm user / email)` : ""),
    skipReason: messages.length ? undefined : `No user has GMs with BV pending more than ${days} days`,
  };
});
