// Accounts follow-up emails from the old DRM dollar system. Read-only (no penalties, no updates).
//   martiniPendingJob          gm/martini_dollar_pending_not_show.php
//   paymentPendingAccountsJob  gm/payment_not_receive_acc.php (the old Rs 200 penalty insert is NOT done)
//   paymentsRecoveryJob        cashDollarsRecovery.php
//   alibabaTempPaymentJob      AlibabaTemPayment.php
// Old-DRM rows come from legacy_archive.webxl_* (old Pakistan wall-clock text timestamps); rows
// created in this app (drm.*, not mapped from the old DRM) are added on top.
import { pktDate } from "../cron";
import { catalogJob } from "./old-email-catalog";
import {
  LEGACY_COMPANY, LEGACY_USER, LNUM, NOT_LEGACY, fmtDMY, fmtDMonY, fmtMoney, fmtNum, pktWall, readOnly, toNum,
} from "./old-gm-shared";

const hoursOpt = (o: Record<string, any>) => {
  const h = Number(o.hours);
  return Number.isFinite(h) && h >= 0 ? h : 48;
};

// ---------------------------------------------------------------------------------------------
// Martini pending: bought dollars still marked "Not Show" for more than N hours.
// Old: webxl_dollars_received_history show_ab = 'Not Show' AND buy_date < NOW() - 48h decided
// whether to send, but the table listed every Not Show row; here the hours rule applies to the
// rows too. New app: drm.dollar_buying.martini = 'Not Show' (AB Report "Martini Not Show").
export const martiniPendingJob = catalogJob("martini_pending", async ({ options, now }) => {
  const hours = hoursOpt(options);
  const cutoff = new Date(now.getTime() - hours * 3600 * 1000);
  const rows = await readOnly(async (c) => {
    const legacy = (await c.query(
      `SELECT h.buy_date, u.name AS buyer, h.buyer_reference_paypal_email AS email,
              ${LNUM("h.dollar_rate")}::float8 AS rate, ${LNUM("h.dollars")}::float8 AS dollars
         FROM legacy_archive.webxl_dollars_received_history h
         ${LEGACY_USER("u", "h.buyer_main")}
        WHERE btrim(h.show_ab) IN ('Not Show', 'Not-Show') AND h.buy_date ~ '^[0-9]{4}-' AND h.buy_date < $1
        ORDER BY h.buy_date, h._legacy_pk::bigint`, [pktWall(cutoff)])).rows;
    const modern = (await c.query(
      `SELECT to_char(b.date, 'YYYY-MM-DD') AS buy_date, coalesce(db.name, b.buyer_name) AS buyer, b.paypal_email AS email,
              b.dollar_rate::float8 AS rate, b.dollar_amount::float8 AS dollars
         FROM drm.dollar_buying b
         LEFT JOIN drm.dollar_buyers db ON db.id = b.buyer_id
        WHERE b.martini = 'Not Show' AND b.date < $1::timestamptz::timestamp AND ${NOT_LEGACY("dollar_buying", "b.id")}
        ORDER BY b.date`, [cutoff.toISOString()])).rows;
    return [...legacy, ...modern];
  });
  const total = rows.reduce((s: number, r: any) => s + toNum(r.dollars), 0);
  return {
    messages: [{
      data: {
        report: { hours },
        rows: rows.map((r: any) => ({
          date: fmtDMonY(r.buy_date), buyer: r.buyer || "", buyerEmail: r.email || "",
          rate: fmtMoney(r.rate), dollars: fmtMoney(r.dollars),
        })),
        totals: { dollars: fmtMoney(total) },
      },
    }],
    summary: `${rows.length} Not Show dollar purchase(s) older than ${hours} h, $${fmtMoney(total)}`,
    skipReason: rows.length ? undefined : `No Martini (Not Show) dollars pending more than ${hours} hours`,
  };
});

// ---------------------------------------------------------------------------------------------
// GM pending from accounts: accounts approval still pending N hours after the request.
// Old: webxl_verify_gm acc_disc_status = 'Pending' AND create_request < NOW() - 48h AND webxl_behalf
// IS NULL (full payments; installment / delay GMs are excluded). In the archive '' and NULL are
// both "no behalf", so both count. New app: gm_entries still Pending with the account manager.
// The old script also inserted a Rs 200 penalty each run; that is intentionally not done here.
export const paymentPendingAccountsJob = catalogJob("payment_pending_accounts", async ({ options, now }) => {
  const hours = hoursOpt(options);
  const cutoff = new Date(now.getTime() - hours * 3600 * 1000);
  const rows = await readOnly(async (c) => {
    const legacy = (await c.query(
      `SELECT v.create_request AS req, c.cname AS company, v.package, u.name AS person,
              ${LNUM("v.price")}::float8 AS dollars, ${LNUM("v.amount")}::float8 AS pkr
         FROM drm.webxl_verify_gm_effective v
         ${LEGACY_COMPANY("c", "v.com_id")}
         ${LEGACY_USER("u", "v.user_id")}
        WHERE v.acc_disc_status = 'Pending' AND coalesce(btrim(v.webxl_behalf), '') = ''
          AND v.create_request ~ '^[0-9]{4}-' AND v.create_request < $1
          -- the old DRM was shut down after 8 Dec 2026 and accounts can't approve old GMs here; old GMs
          -- whose copy in this app is no longer Pending (Completed / Rejected) are left out (user, 2026-12-15)
          AND EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids m JOIN drm.gm_entries g ON g.id = m.modern_id::uuid
                       WHERE m.entity_type = 'gm_entry' AND m.legacy_table = 'webxl_verify_gm' AND m.legacy_id = v._legacy_pk
                         AND g.status::text = 'Pending' AND coalesce(g.is_deleted, false) = false)
        ORDER BY v._legacy_pk::bigint`, [pktWall(cutoff)])).rows;
    const modern = (await c.query(
      `SELECT to_char(g.created_at, 'YYYY-MM-DD') AS req, g.company_name AS company, g.package_type AS package,
              coalesce(nullif(btrim(u.full_name), ''), u.name, g.sales_person_name) AS person,
              coalesce(g.amount_usd, 0)::float8 AS dollars, coalesce(g.amount_pkr, 0)::float8 AS pkr
         FROM drm.gm_entries g
         LEFT JOIN drm.users u ON u.id = g.sales_person_id
        WHERE coalesce(g.is_deleted, false) = false AND g.status::text = 'Pending'
          AND lower(coalesce(g.account_manager_status, 'pending')) = 'pending'
          AND coalesce(g.is_loan, 0) = 0 AND coalesce(g.is_partial_payment, 0) = 0
          AND g.created_at < $1::timestamptz::timestamp AND ${NOT_LEGACY("gm_entries", "g.id")}
        ORDER BY g.created_at`, [cutoff.toISOString()])).rows;
    return [...legacy, ...modern];
  });
  const usd = rows.reduce((s: number, r: any) => s + toNum(r.dollars), 0);
  const pkr = rows.reduce((s: number, r: any) => s + toNum(r.pkr), 0);
  return {
    messages: [{
      data: {
        report: { hours },
        rows: rows.map((r: any) => ({
          date: fmtDMonY(r.req), company: r.company || "", package: r.package || "", person: r.person || "",
          dollars: fmtNum(r.dollars), pkr: fmtNum(r.pkr),
        })),
        totals: { dollars: fmtNum(usd), pkr: fmtNum(pkr) },
      },
    }],
    summary: `${rows.length} GM(s) pending with accounts for more than ${hours} h ($${fmtNum(usd)}, PKR ${fmtNum(pkr)}); no penalty added`,
    skipReason: rows.length ? undefined : `No GM pending with accounts for more than ${hours} hours`,
  };
});

// ---------------------------------------------------------------------------------------------
// Payments recovery: delayed (loan) GM payments still pending with accounts.
// Old: webxl_verify_gm_delay_amount delay_dollar_status = 'Delay' AND acc_status = 'Pending', company
// red when today >= installment pay_date (blank date counts as due, like the old string compare).
// New app: gm_loan_receivables with an outstanding amount (GMs created in this app).
export const paymentsRecoveryJob = catalogJob("payments_recovery", async ({ now }) => {
  const today = pktDate(now);
  const rows = await readOnly(async (c) => {
    const legacy = (await c.query(
      `SELECT d.pay_date, c.cname AS company, u.name AS person, ${LNUM("d.delay_dollars")}::float8 AS total_usd,
              ${LNUM("d.delay_pkr")}::float8 AS total_pkr, coalesce(d.cheque_no, '') AS cheque_no,
              ${LNUM("d.current_dollar_pay")}::float8 AS paid, d.create_at
         FROM legacy_archive.webxl_verify_gm_delay_amount d
         ${LEGACY_COMPANY("c", "d.com_id")}
         ${LEGACY_USER("u", "d.user_id")}
        WHERE d.delay_dollar_status = 'Delay' AND d.acc_status = 'Pending'
        ORDER BY d._legacy_pk::bigint`)).rows;
    const modern = (await c.query(
      `SELECT to_char(lr.return_date, 'YYYY-MM-DD') AS pay_date, g.company_name AS company,
              coalesce(nullif(btrim(u.full_name), ''), u.name, g.sales_person_name) AS person,
              coalesce(lr.loan_amount, 0)::float8 AS total_usd,
              (coalesce(lr.loan_amount, 0) * coalesce(g.dollar_rate, 0))::float8 AS total_pkr, '' AS cheque_no,
              coalesce(lr.amount_returned, 0)::float8 AS paid, to_char(lr.created_at, 'YYYY-MM-DD') AS create_at
         FROM drm.gm_loan_receivables lr
         JOIN drm.gm_entries g ON g.id::text = lr.gm_id
         LEFT JOIN drm.users u ON u.id = g.sales_person_id
        WHERE coalesce(lr.outstanding_amount, 0) > 0.009 AND coalesce(g.is_deleted, false) = false
          AND ${NOT_LEGACY("gm_entries", "g.id")}
        ORDER BY lr.created_at`)).rows;
    return [...legacy, ...modern];
  });
  const sum = (k: string) => rows.reduce((s: number, r: any) => s + toNum(r[k]), 0);
  const totals = { usd: sum("total_usd"), pkr: sum("total_pkr"), paid: sum("paid") };
  return {
    messages: [{
      data: {
        rows: rows.map((r: any) => ({
          installmentDate: r.pay_date ?? "", company: r.company || "",
          isOverdue: today >= String(r.pay_date ?? "").slice(0, 10),
          person: r.person || "", totalDollars: fmtNum(r.total_usd), totalPkr: fmtNum(r.total_pkr),
          chequeNo: String(r.cheque_no ?? ""), paid: fmtNum(r.paid), due: fmtNum(toNum(r.total_usd) - toNum(r.paid)),
          createDate: fmtDMY(r.create_at),
        })),
        totals: {
          dollars: fmtNum(totals.usd), pkr: fmtNum(totals.pkr), paid: fmtNum(totals.paid), due: fmtNum(totals.usd - totals.paid),
        },
      },
    }],
    summary: `${rows.length} delayed payment(s), due $${fmtNum(totals.usd - totals.paid)} of $${fmtNum(totals.usd)}`,
    skipReason: rows.length ? undefined : "No delayed payments pending with accounts",
  };
});

// ---------------------------------------------------------------------------------------------
// Alibaba payment confirmation: Alibaba payments still "processing".
// Old: webxl_dollar_pay_temp pay_status = 'processing' (+ buyer_detail JSON). The old DRM now keeps
// processing payments in webxl_dollar_pay (what the Paid Alibaba screen lists as "In Processing"),
// so both old tables are read, plus drm.ab_payments 'processing' (buyers = dollar_allocations).
// Screenshots: the new system does not serve the old dollar_screenshot folder and new-app buys keep
// the image inline (data URI), so only real http(s) URLs are passed; otherwise empty.
const ORDER_TYPE: Record<string, string> = { "1": "Nc", "0": "Rc", "2": "Ec" };
const orderType = (renwal: unknown, type: unknown) => {
  const r = String(renwal ?? "").trim();
  if (r) return ORDER_TYPE[r] ?? "None";
  const t = String(type ?? "").trim().toLowerCase();
  if (t.startsWith("new") || t === "nc") return "Nc";
  if (t.startsWith("rc") || t.startsWith("renew")) return "Rc";
  if (t.startsWith("ec")) return "Ec";
  return "None";
};
const httpUrl = (v: unknown) => (typeof v === "string" && /^https?:\/\//i.test(v.trim()) ? v.trim() : "");
const priceText = (v: unknown) => {
  const s = String(v ?? "").trim();
  return /^[0-9][0-9,]*(\.[0-9]+)?$/.test(s) ? fmtNum(Number(s.replace(/,/g, ""))) : s;
};

export const alibabaTempPaymentJob = catalogJob("alibaba_temp_payment", async () => {
  const rows = await readOnly(async (c) => {
    // webxl_dollar_pay rows marked in this app (Paid Alibaba "Payment Verify") keep the new status in
    // drm.legacy_dollar_pay_status_overrides; it wins unless the old row was updated on a later day
    // (same rule as account-routes LEGACY_DP_STATUS). The temp table has no overrides.
    const legacySql = (table: string) => {
      const withOverride = table === "webxl_dollar_pay";
      const status = withOverride
        ? `(CASE WHEN po.dollar_pay_id IS NOT NULL
               AND to_char(po.updated_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD') >= left(btrim(coalesce(p.update_at, '')), 10)
             THEN po.pay_status ELSE lower(btrim(p.pay_status)) END)`
        : "lower(btrim(p.pay_status))";
      return `
      SELECT p.create_at, v.member_id, c.cname AS company, v.package, v.renwal, p.type, v.order_id, v.price, p.buyer_detail
        FROM legacy_archive.${table} p
        ${withOverride ? "LEFT JOIN drm.legacy_dollar_pay_status_overrides po ON po.dollar_pay_id = p._legacy_pk" : ""}
        LEFT JOIN drm.webxl_verify_gm_effective v
          ON v._source_table = 'webxl_verify_gm' AND v._legacy_pk = btrim(p.gmid) AND btrim(v.com_id) = btrim(p.com_id)
        ${LEGACY_COMPANY("c", "p.com_id")}
       WHERE ${status} = 'processing'`;
    };
    const legacy = (await c.query(
      `SELECT * FROM (${legacySql("webxl_dollar_pay_temp")} UNION ALL ${legacySql("webxl_dollar_pay")}) x ORDER BY create_at DESC`)).rows;
    const modern = (await c.query(
      `SELECT to_char(ap.created_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI:SS') AS create_at,
              coalesce(ap.member_id, g.member_id) AS member_id, coalesce(ap.company_name, g.company_name) AS company,
              g.package_type AS package, g.renwal::text AS renwal, coalesce(ap.type, g.entry_type) AS type,
              coalesce(ap.order_id, g.order_id) AS order_id, coalesce(g.amount_usd, ap.amount_usd)::text AS price,
              (SELECT coalesce(json_agg(json_build_object(
                        'buyer_paypal_email', b.paypal_email, 'dollarUse', da.amount_usd,
                        'screenshot', CASE WHEN b.screenshot_url ~* '^https?://' THEN b.screenshot_url END)
                      ORDER BY da.created_at), '[]'::json)
                 FROM drm.dollar_allocations da JOIN drm.dollar_buying b ON b.id = da.dollar_buying_id
                WHERE da.ab_payment_id = ap.id)::text AS buyer_detail
         FROM drm.ab_payments ap
         LEFT JOIN drm.gm_entries g ON g.id = ap.gm_entry_id
        WHERE coalesce(ap.is_deleted, false) = false AND ap.status = 'processing'
        ORDER BY ap.created_at DESC`)).rows;
    return [...modern, ...legacy];
  });
  const out = rows.map((r: any) => {
    let buyers: any[] = [];
    try { const p = JSON.parse(r.buyer_detail || "[]"); buyers = Array.isArray(p) ? p : []; } catch { buyers = []; }
    return {
      date: fmtDMY(r.create_at), channelPartner: "Web Excels", memberId: String(r.member_id ?? "").trim(), company: String(r.company ?? "").trim(),
      product: r.package || "", orderType: orderType(r.renwal, r.type), contractNo: String(r.order_id ?? "").trim(),
      contractAmount: priceText(r.price),
      buyers: buyers.map((b) => ({
        paypalEmail: String(b.buyer_paypal_email ?? ""), dollars: priceText(b.dollarUse), screenshotUrl: httpUrl(b.screenshot),
      })),
    };
  });
  return {
    messages: [{ data: { rows: out } }],
    summary: `${out.length} Alibaba payment(s) in processing`,
    skipReason: out.length ? undefined : "No Alibaba payments in processing",
  };
});
