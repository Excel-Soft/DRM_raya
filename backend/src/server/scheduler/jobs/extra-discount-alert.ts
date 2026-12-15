// Replaces old DRM gm/extra_discount_alert.php (10:15 daily). Current quarter (Pakistan date):
//   Available balance  = buyer dollar balance, current + last quarter (old buyer_total_dollar; same
//                        figure as the AB Report "Balance Dollar", computeLegacyAbStats)
//   Extra disc received = approved extra discount by GM create date (AB Report "Extra Discount Received")
//   Extra disc unpaid   = extra discount of GMs not yet paid to Alibaba (old ..._extra_disc_not_pay)
// Sent only when unpaid > available balance or unpaid >= threshold (old rule, threshold 10,000).
// Old-DRM GMs that were already paid to Alibaba in this app (drm.ab_payments 'paid') are not unpaid.
import { computeLegacyAbStats } from "../../services/ab-report-legacy.service";
import { catalogJob } from "./old-email-catalog";
import {
  LEGACY_COMPANY, LEGACY_USER, LNUM, NOT_LEGACY, currentQuarter, daysSinceWallClock, fmtMoney, fmtNum, newOrRc, nextDay, readOnly, serialPool, toNum,
} from "./old-gm-shared";

const PAID_IN_APP = (gmIdExpr: string) => `EXISTS (SELECT 1 FROM drm.ab_payments ap
  WHERE ap.gm_entry_id = ${gmIdExpr} AND coalesce(ap.is_deleted, false) = false AND ap.status = 'paid')`;
const LEGACY_PAID_IN_APP = (legacyPk: string) => `EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids m
  WHERE m.entity_type = 'gm_entry' AND m.legacy_table = 'webxl_verify_gm' AND m.legacy_id = ${legacyPk}
    AND ${PAID_IN_APP("m.modern_id::uuid")})`;

// gm_entries.created_at is NOW() in server time without a zone: read it as Pakistan wall clock.
const GM_PKT = `((g.created_at)::timestamptz AT TIME ZONE 'Asia/Karachi')`;

// Old prints the raw price text; format plain numbers like the sample (2,999), keep odd text as is.
const priceText = (v: unknown) => {
  const s = String(v ?? "").trim();
  return /^[0-9][0-9,]*(\.[0-9]+)?$/.test(s) ? fmtNum(Number(s.replace(/,/g, ""))) : s;
};

export const extraDiscountAlertJob = catalogJob("extra_discount_alert", async ({ options, now }) => {
  const threshold = Number.isFinite(Number(options.threshold)) && Number(options.threshold) > 0 ? Number(options.threshold) : 10000;
  const { start, end } = currentQuarter(now);
  const endEx = nextDay(end);

  const r = await readOnly(async (c) => {
    const L = await computeLegacyAbStats(serialPool(c), start, end);
    const legacyUnpaid = (await c.query(
      `SELECT coalesce(sum(${LNUM("v.extra_discount")}), 0)::float8 AS a
         FROM drm.webxl_verify_gm_effective v
        WHERE left(v.create_date, 10) BETWEEN $1 AND $2 AND v.webxl_pay_status = 'Pending'
          AND NOT ${LEGACY_PAID_IN_APP("v._legacy_pk")}`, [start, end])).rows[0];
    const modernTotals = (await c.query(
      `SELECT coalesce(sum(g.extra_discount_usd) FILTER (WHERE g.status::text IN ('Approved', 'Completed')), 0)::float8 AS received,
              coalesce(sum(g.extra_discount_usd) FILTER (WHERE NOT ${PAID_IN_APP("g.id")}), 0)::float8 AS unpaid
         FROM drm.gm_entries g
        WHERE coalesce(g.is_deleted, false) = false AND ${GM_PKT} >= $1::date AND ${GM_PKT} < $2::date
          AND ${NOT_LEGACY("gm_entries", "g.id")}`, [start, endEx])).rows[0];
    const legacyRows = (await c.query(
      `SELECT c.cname, au.name AS person, v.package, v.price, ${LNUM("v.extra_discount")}::float8 AS extra,
              v.status, v.renwal, v.create_date
         FROM drm.webxl_verify_gm_effective v
         ${LEGACY_COMPANY("c", "v.com_id")}
         ${LEGACY_USER("au", 'c."assignId"')}
        WHERE left(v.create_date, 10) BETWEEN $1 AND $2 AND v.webxl_pay_status = 'Pending'
          AND lower(btrim(v.package)) NOT IN ('kwa', 'ai', 'cat')
          AND NOT ${LEGACY_PAID_IN_APP("v._legacy_pk")}
        ORDER BY v._legacy_pk::bigint DESC`, [start, end])).rows;
    const modernRows = (await c.query(
      `SELECT g.company_name AS cname, coalesce(nullif(btrim(u.full_name), ''), u.name, g.sales_person_name) AS person,
              g.package_type AS package, coalesce(g.package_price_usd, g.amount_usd)::float8 AS price,
              coalesce(g.extra_discount_usd, 0)::float8 AS extra, g.payment_status AS status, g.renwal, g.entry_type,
              to_char(${GM_PKT}, 'YYYY-MM-DD HH24:MI:SS') AS create_date
         FROM drm.gm_entries g
         LEFT JOIN drm.users u ON u.id = g.sales_person_id
        WHERE coalesce(g.is_deleted, false) = false AND ${GM_PKT} >= $1::date AND ${GM_PKT} < $2::date
          AND lower(btrim(coalesce(g.package_type, ''))) NOT IN ('kwa', 'ai', 'cat')
          AND NOT ${PAID_IN_APP("g.id")} AND ${NOT_LEGACY("gm_entries", "g.id")}
        ORDER BY g.created_at DESC`, [start, endEx])).rows;
    return { L, legacyUnpaid, modernTotals, rows: [...modernRows, ...legacyRows] };
  });

  // old: round(x, 2) of each quarter, then added
  const available = Math.round(r.L.balanceCurrent.amount * 100) / 100 + Math.round(r.L.balanceLast.amount * 100) / 100;
  const received = r.L.extraDiscount.amount + toNum(r.modernTotals.received);
  const unpaid = toNum(r.legacyUnpaid.a) + toNum(r.modernTotals.unpaid);
  const rows = r.rows.map((x: any) => ({
    company: x.cname || "", package: x.package || "", price: priceText(x.price), extraDiscount: fmtNum(x.extra),
    method: x.status || "", person: x.person || "", renewalType: newOrRc(x.renwal, x.entry_type),
    days: daysSinceWallClock(x.create_date || "", now), date: x.create_date || "",
  }));
  const extraSum = r.rows.reduce((s: number, x: any) => s + toNum(x.extra), 0);
  const trigger = unpaid > available || unpaid >= threshold;
  return {
    messages: [{
      data: {
        totals: {
          extraDiscountReceived: fmtMoney(received), availableBalance: fmtMoney(available),
          extraDiscountUnpaid: fmtMoney(unpaid), extraDiscountSum: fmtMoney(extraSum),
        },
        report: { thresholdText: fmtNum(threshold) },
        rows,
      },
    }],
    summary: `${start}..${end}: unpaid extra discount $${fmtMoney(unpaid)} vs available $${fmtMoney(available)} (threshold $${fmtNum(threshold)}); ${rows.length} pending GM row(s)`,
    skipReason: trigger ? undefined : `Unpaid extra discount $${fmtMoney(unpaid)} is not above the available balance $${fmtMoney(available)} and below $${fmtNum(threshold)}`,
  };
});
