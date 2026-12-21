import type { Pool } from "pg";

/** Legacy MySQL export often stores numbers with thousands commas (e.g. 157,330). */
const NUM = (col: string) =>
  `coalesce(nullif(replace(btrim(${col}::text), ',', ''), '')::numeric, 0)`;

/**
 * Old-DRM GM (alias v) that has NOT been paid to Alibaba in the new DRM. Pay Alibaba
 * in the new app creates drm.ab_payments for the migrated GM, but legacy_archive is
 * read-only (webxl_pay_status stays 'Pending'), so without this the GM stayed in the
 * Full / Partial "to pay" lists, Required Balance and AB Liabilities after it had
 * already moved to Paid Alibaba.
 */
// The three filters below are uncorrelated (the small set of paid ids is built once
// per query from drm.ab_payments via the indexed (modern_table, modern_id) lookup),
// so they cost a few ms instead of a mapping lookup per legacy row.
export const LEGACY_GM_NOT_PAID_IN_NEW_APP = `v.id::text NOT IN (
  SELECT m_ab.legacy_id FROM drm.ab_payments ap_ab
  JOIN migration_meta.migration_legacy_ids m_ab
    ON m_ab.modern_table = 'gm_entries' AND m_ab.modern_id = ap_ab.gm_entry_id::text
   AND m_ab.legacy_table = 'webxl_verify_gm'
 WHERE ap_ab.gm_entry_id IS NOT NULL AND coalesce(ap_ab.is_deleted, false) = false)`;

/**
 * Installment (Partial) GMs are paid to Alibaba one installment at a time, so the GM
 * only leaves the "to pay" lists once the new-app AB payments cover its full price.
 */
export const LEGACY_PARTIAL_GM_NOT_FULLY_PAID = `v.id::text NOT IN (
  SELECT m_ab.legacy_id FROM drm.ab_payments ap_ab
  JOIN migration_meta.migration_legacy_ids m_ab
    ON m_ab.modern_table = 'gm_entries' AND m_ab.modern_id = ap_ab.gm_entry_id::text
   AND m_ab.legacy_table = 'webxl_verify_gm'
  JOIN drm.webxl_verify_gm_effective v_ab ON v_ab.id::text = m_ab.legacy_id
 WHERE ap_ab.gm_entry_id IS NOT NULL AND coalesce(ap_ab.is_deleted, false) = false
 GROUP BY m_ab.legacy_id, m_ab.modern_id, v_ab.price
 -- Paid off = AB payments made in the new app + installments the customer paid to
 -- Alibaba directly ("Customer Paid": nothing for us to pay) cover the order price.
 HAVING sum(ap_ab.amount_usd)
        + (SELECT coalesce(sum(r_cp.amount_usd), 0) FROM drm.gm_partial_receipts r_cp
            WHERE r_cp.gm_id = m_ab.modern_id AND r_cp.method = 'Customer Paid'
              AND NOT EXISTS (SELECT 1 FROM drm.ab_payments ap_cp
                               WHERE ap_cp.partial_receipt_id = r_cp.id::text AND coalesce(ap_cp.is_deleted, false) = false))
        >= ${NUM("v_ab.price")} - 0.01)`;

/** Old installment row (webxl_verify_gm_delay_amount, given alias) not yet paid to Alibaba in the new DRM. */
export const legacyInstallmentNotPaidInNewApp = (alias: string) => `${alias}.id::text NOT IN (
  SELECT m_pr.legacy_id FROM drm.ab_payments ap_pr
  JOIN migration_meta.migration_legacy_ids m_pr
    ON m_pr.modern_table = 'gm_partial_receipts' AND m_pr.modern_id = ap_pr.partial_receipt_id::text
   AND m_pr.legacy_table = 'webxl_verify_gm_delay_amount'
 WHERE ap_pr.partial_receipt_id IS NOT NULL AND coalesce(ap_pr.is_deleted, false) = false)`;

export async function legacyDollarHistoryAvailable(pool: Pool): Promise<boolean> {
  const t = await pool.query(`
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'legacy_archive' AND table_name = 'webxl_dollars_received_history'
    LIMIT 1
  `);
  return t.rows.length > 0;
}

/** Pay-Alibaba short list source table (webxl_dollar_buyer_dollars). */
export async function legacyBuyerDollarsAvailable(pool: Pool): Promise<boolean> {
  const t = await pool.query(`
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'legacy_archive' AND table_name = 'webxl_dollar_buyer_dollars'
    LIMIT 1
  `);
  return t.rows.length > 0;
}

type TxRow = {
  id: string;
  name: string;
  date: string;
  email: string;
  amount: number;
  rate: number;
  txType: string;
  balanceStatus?: string | null;
  balanceStatusDate?: string | null;
  screenshotUrl?: string | null;
};

function mapHistoryRow(row: Record<string, unknown>, txType: string): TxRow {
  return {
    id: String(row.id ?? row._legacy_pk ?? ""),
    name: String(row.buyer_main ?? row.buyer_reference ?? "Buyer").trim() || "Buyer",
    date: row.buy_date ? String(row.buy_date).trim() : row.create_at ? String(row.create_at).trim() : "",
    email: String(row.buyer_reference_paypal_email ?? row.buyer_account_no ?? "").trim(),
    amount: Number(String(row.dollars ?? "").replace(/[^\d.-]/g, "")) || 0,
    rate: Number(String(row.dollar_rate ?? "").replace(/[^\d.-]/g, "")) || 0,
    txType,
    balanceStatus: row.acc_pay_status ? String(row.acc_pay_status) : null,
    balanceStatusDate: row.acc_pay_date ? String(row.acc_pay_date) : null,
    screenshotUrl: row.screen_shot ? String(row.screen_shot) : null,
  };
}

/**
 * Old DRM "Current Day Transactions" tabs (dollarsystem.php + func.php), read-only:
 *   Balance  = webxl_dollar_buyer_dollars  show_ab='Show' AND dollars != 0   (remaining balance)
 *   Buy      = webxl_dollars_received_history show_ab='Show' AND DATE(create_at)=today
 *   Sell     = webxl_dollar_pay DATE(create_at)=today
 *   Martini  = webxl_dollars_received_history show_ab='Not Show'
 *   Not Used = webxl_dollars_received_history show_ab='Not Used'
 * "today" is Pakistan date (old timestamps are Pakistan wall-clock text).
 * Rows carry source:'legacy' so the page can hide new-app actions on them.
 */
export async function fetchLegacyDollarDailyTx(pool: Pool): Promise<{
  balance: TxRow[];
  buy: TxRow[];
  martini: TxRow[];
  notUsed: TxRow[];
  sell: TxRow[];
}> {
  const num = (col: string) =>
    `COALESCE(substring(regexp_replace(replace(${col}, ',', ''), '[.]{2,}', '.', 'g') from '-?[0-9]+(?:[.][0-9]+)?')::numeric, 0)::float8`;
  const today = `to_char(now() AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD')`;
  const cols = (t: string, status: string) => `
    'legacy-' || ${t}._legacy_pk AS id, COALESCE(u.name, 'Buyer') AS name,
    left(COALESCE(NULLIF(${t}.buy_date, ''), ${t}.create_at), 10) AS date,
    COALESCE(NULLIF(${t}.buyer_reference_paypal_email, ''), ${t}.buyer_account_no, '') AS email,
    ${num(`${t}.dollars`)} AS amount, ${num(`${t}.dollar_rate`)} AS rate,
    ${status} AS "balanceStatus", 'legacy' AS source`;
  const userJoin = (t: string) =>
    `LEFT JOIN legacy_archive.webxl_user u ON u._source_table = 'webxl_user' AND u._legacy_pk = ${t}.buyer_main`;

  const [balance, buy, martini, notUsed, sell] = await Promise.all([
    pool.query(`SELECT ${cols("d", "d.show_ab")}, 'balance' AS "txType"
                  FROM legacy_archive.webxl_dollar_buyer_dollars d ${userJoin("d")}
                 WHERE btrim(d.show_ab) = 'Show' AND ${num("d.dollars")} <> 0
                 ORDER BY d.buy_date DESC`),
    pool.query(`SELECT ${cols("h", "h.show_ab")}, 'buy' AS "txType"
                  FROM legacy_archive.webxl_dollars_received_history h ${userJoin("h")}
                 WHERE btrim(h.show_ab) = 'Show' AND left(h.create_at, 10) = ${today}
                 ORDER BY h.create_at DESC`),
    pool.query(`SELECT ${cols("h", "h.show_ab")}, 'martini' AS "txType", NULLIF(h.screen_shot, '') AS "screenshotUrl"
                  FROM legacy_archive.webxl_dollars_received_history h ${userJoin("h")}
                 WHERE btrim(h.show_ab) IN ('Not Show', 'Not-Show')
                 ORDER BY h.buy_date DESC`),
    pool.query(`SELECT ${cols("h", "h.show_ab")}, 'notUsed' AS "txType"
                  FROM legacy_archive.webxl_dollars_received_history h ${userJoin("h")}
                 WHERE btrim(h.show_ab) = 'Not Used'
                 ORDER BY h.buy_date DESC`),
    pool.query(`SELECT 'legacy-' || p._legacy_pk AS id, COALESCE(c.cname, 'Payment') AS name,
                       left(p.create_at, 10) AS date, COALESCE(p.order_id, '') AS email,
                       ${num("p.dollars")} AS amount, ${num("p.dollar_rate")} AS rate,
                       'sell' AS "txType", 'legacy' AS source
                  FROM legacy_archive.webxl_dollar_pay p
                  LEFT JOIN legacy_archive.webxl_company c ON c._source_table = 'webxl_company' AND c._legacy_pk = p.com_id
                 WHERE left(p.create_at, 10) = ${today}
                 ORDER BY p.create_at DESC`),
  ]);
  return {
    balance: balance.rows,
    buy: buy.rows,
    martini: martini.rows,
    notUsed: notUsed.rows,
    sell: sell.rows,
  };
}

/** func.php buyer dollar short slider (Pay Alibaba modal). */
export async function fetchLegacyBuyerDollarShort(
  pool: Pool,
  opts: { min: number; max: number; temp: boolean },
): Promise<Record<string, unknown>[]> {
  const { min, max, temp } = opts;
  const showFilter = temp
    ? `btrim(d.show_ab) IN ('Not Show', 'Not-Show') AND btrim(coalesce(d.use_for_tem::text, '0')) = '0'`
    : `btrim(d.show_ab) = 'Show'`;

  const { rows } = await pool.query(
    `SELECT
       coalesce(m.modern_id, 'legacy-' || d._legacy_pk::text) AS id,
       d._legacy_pk::text AS legacy_pk,
       d.buyer_main,
       d.buyer_reference,
       COALESCE(u.name, 'Buyer') AS name,
       COALESCE(NULLIF(d.buyer_reference_paypal_email, ''), d.buyer_account_no, '') AS buyer_reference_paypal_email,
       ${NUM("d.dollar_rate")}::float8 AS dollar_rate,
       ${NUM("d.dollars")}::float8 AS dollars,
       left(COALESCE(NULLIF(d.buy_date, ''), d.create_at), 10) AS buy_date,
       COALESCE(NULLIF(${NUM("h.dollars")}, 0), ${NUM("d.dollars")})::float8 AS total_short_dollars,
       'legacy' AS source
     FROM legacy_archive.webxl_dollar_buyer_dollars d
     LEFT JOIN legacy_archive.webxl_user u
       ON u._source_table = 'webxl_user' AND u._legacy_pk = d.buyer_main
     LEFT JOIN legacy_archive.webxl_dollars_received_history h
       ON h.dollar_slot_id::text IN (d._legacy_pk::text, d.id::text)
     LEFT JOIN migration_meta.migration_legacy_ids m
       ON m.modern_table = 'dollar_buying' AND m.legacy_table = 'webxl_dollar_buyer_dollars'
      AND m.legacy_id = d._legacy_pk::text
     WHERE ${showFilter}
       AND ${NUM("d.dollars")} <> 0
       AND ${NUM("d.dollar_rate")} >= $1::numeric
       AND ${NUM("d.dollar_rate")} <= $2::numeric
     ORDER BY ${NUM("d.dollar_rate")} ASC, ${NUM("d.dollars")} ASC`,
    [min, max],
  );
  return rows;
}

/** Ensure a legacy balance slot has a drm.dollar_buying row for Pay Alibaba allocation. */
export async function ensureLegacyBalanceSlotMaterialized(
  client: { query: Pool["query"] },
  rawSlotId: string,
): Promise<string> {
  const id = String(rawSlotId);
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return id;
  }
  const legacyId = id.replace(/^legacy-/, "");
  const mapped = await client.query(
    `SELECT modern_id FROM migration_meta.migration_legacy_ids
      WHERE modern_table = 'dollar_buying' AND legacy_table = 'webxl_dollar_buyer_dollars'
        AND legacy_id = $1 LIMIT 1`,
    [legacyId],
  );
  if (mapped.rows[0]?.modern_id) {
    return String(mapped.rows[0].modern_id);
  }

  const { rows } = await client.query(
    `WITH src AS (
       SELECT d._legacy_pk AS legacy_id,
              COALESCE(u.name, 'Buyer') AS buyer_name,
              COALESCE(NULLIF(btrim(d.buyer_reference), ''), '') AS buyer_reference,
              NULLIF(d.buyer_reference_paypal_email, '') AS paypal_email,
              NULLIF(d.buyer_account_no, '') AS account_no,
              NULLIF(d.cheque_id, '') AS cheque_id,
              NULLIF(d.payment_method, '') AS payment_method,
              NULLIF(d.type, '') AS type,
              ${NUM("d.dollars")} AS remaining,
              ${NUM("d.dollar_rate")} AS rate,
              NULLIF(left(d.buy_date, 10), '')::date AS buy_date,
              concat_ws(' — ', NULLIF(d.detail, ''), 'Old DRM balance slot #' || d._legacy_pk) AS detail
         FROM legacy_archive.webxl_dollar_buyer_dollars d
         LEFT JOIN legacy_archive.webxl_user u
           ON u._source_table = 'webxl_user' AND u._legacy_pk = d.buyer_main
        WHERE d._legacy_pk::text = $1
     ), ins AS (
       INSERT INTO drm.dollar_buying (
         buyer_name, buyer_reference, paypal_email, account_no, cheque_id, payment_method, type,
         dollar_amount, dollar_rate, pkr_amount, date, detail, martini, balance_status,
         is_confirmed, confirmed_at, remaining_usd, paid_pkr, pay_status, created_at, updated_at)
       SELECT buyer_name, buyer_reference, paypal_email, account_no, cheque_id, payment_method, type,
              remaining, rate, round(remaining * rate, 2), buy_date, detail, 'Show', 'Show',
              true, buy_date, remaining, round(remaining * rate, 2), 'Paid', coalesce(buy_date, now()), now()
         FROM src
       RETURNING id, detail
     )
     INSERT INTO migration_meta.migration_legacy_ids (entity_type, legacy_table, legacy_id, modern_id, modern_table)
     SELECT 'dollar_buying', 'webxl_dollar_buyer_dollars', $1,
            id, 'dollar_buying'
       FROM ins
     RETURNING modern_id`,
    [legacyId],
  );
  if (!rows[0]?.modern_id) {
    throw new Error(`Legacy dollar slot ${legacyId} not found`);
  }
  return String(rows[0].modern_id);
}

/** After Pay Alibaba in the new app, mirror func.php: reduce webxl_dollar_buyer_dollars so C$/L$ wallets drop. */
export async function deductLegacyBuyerDollarSlot(
  client: { query: Pool["query"] },
  dollarBuyingId: string,
  useUsd: number,
): Promise<void> {
  const use = Number(useUsd);
  if (!use || use <= 0) return;

  const { rows: mapRows } = await client.query(
    `SELECT legacy_id FROM migration_meta.migration_legacy_ids
      WHERE modern_table = 'dollar_buying'
        AND legacy_table = 'webxl_dollar_buyer_dollars'
        AND modern_id = $1
      LIMIT 1`,
    [String(dollarBuyingId)],
  );
  const legacyPk = mapRows[0]?.legacy_id;
  if (!legacyPk) return;

  const { rows: slotRows } = await client.query(
    `SELECT ${NUM("dollars")}::float8 AS dollars,
            ${NUM("dollar_rate")}::float8 AS rate
       FROM legacy_archive.webxl_dollar_buyer_dollars
      WHERE _legacy_pk::text = $1
      FOR UPDATE`,
    [String(legacyPk)],
  );
  if (!slotRows.length) return;

  const current = Number(slotRows[0].dollars) || 0;
  const rate = Number(slotRows[0].rate) || 0;
  const newBal = Math.max(0, Math.round((current - use) * 100) / 100);
  const newPkr = rate ? Math.round(newBal * rate * 100) / 100 : 0;

  await client.query(
    `UPDATE legacy_archive.webxl_dollar_buyer_dollars
        SET dollars = $2::text,
            pkr_amount = $3::text
      WHERE _legacy_pk::text = $1`,
    [String(legacyPk), String(newBal), String(newPkr)],
  );
}

/**
 * Self-heal: Pay Alibaba rows that updated drm.dollar_buying but not the legacy slot
 * (before this fix) — align archive so wallet C$/L$ match old DRM.
 */
export async function reconcileLegacyBuyerDollarSlotsFromModern(pool: Pool): Promise<void> {
  await pool.query(
    `UPDATE legacy_archive.webxl_dollar_buyer_dollars d
        SET dollars = round(b.remaining_usd::numeric, 2)::text,
            pkr_amount = round(
              (b.remaining_usd::numeric * ${NUM("d.dollar_rate")}),
              2
            )::text
       FROM migration_meta.migration_legacy_ids m
       JOIN drm.dollar_buying b ON b.id::text = m.modern_id
      WHERE m.modern_table = 'dollar_buying'
        AND m.legacy_table = 'webxl_dollar_buyer_dollars'
        AND d._legacy_pk::text = m.legacy_id
        AND b.remaining_usd IS NOT NULL
        AND abs(${NUM("d.dollars")} - b.remaining_usd::numeric) > 0.009`,
  );
}

export async function fetchLegacyMonthBuyingUsd(pool: Pool): Promise<number> {
  const { rows } = await pool.query(
    `SELECT coalesce(sum(${NUM("dollars")}), 0)::float AS usd
     FROM legacy_archive.webxl_dollars_received_history
     WHERE date_trunc('month', NULLIF(left(coalesce(buy_date, create_at), 10), '')::date)
           = date_trunc('month', ((now() AT TIME ZONE 'Asia/Karachi')::date))`,
  );
  return Number(rows[0]?.usd || 0);
}

export async function modernDollarBuyingEmpty(pool: Pool): Promise<boolean> {
  const { rows } = await pool.query(`SELECT count(*)::int AS c FROM drm.dollar_buying`);
  return (rows[0]?.c ?? 0) === 0;
}

/** Legacy `webxl_verify_gm` archive — source of truth for Dollar System Full tab. */
export async function legacyVerifyGmAvailable(pool: Pool): Promise<boolean> {
  const t = await pool.query(`
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'legacy_archive' AND table_name = 'webxl_verify_gm'
    LIMIT 1
  `);
  return t.rows.length > 0;
}

export type DollarFullPaymentsQuery = {
  page: number;
  pageSize: number;
  search?: string;
  start?: string;
  end?: string;
  type?: string;
};

export type DollarFullPaymentsResult = {
  data: Record<string, unknown>[];
  total: number;
  page: number;
  pageSize: number;
  counts: { all: number; nc: number; rc: number; ec: number };
  totals: { usd: number; pkr: number };
};

/** Mirrors func.php `page_dollar_gm` ($32575–32628): Account+HOD approved, AB pay pending, not installment-behalf. */
function legacyFullGmKindSql() {
  return `CASE
    WHEN btrim(v.renwal::text) = '1' THEN 'New'
    WHEN btrim(v.renwal::text) = '0' THEN 'Rc'
    WHEN btrim(v.renwal::text) = '2' THEN 'Ec'
    WHEN btrim(v.renwal::text) = '3' THEN 'Rc-Up'
    ELSE 'New' END`;
}

function legacyFullUsdSql() {
  return `CASE WHEN btrim(coalesce(v.acc_pay_status, '')) = 'Customer Paid'
    THEN ${NUM("v.extra_discount")}
    ELSE ${NUM("v.price")} END`;
}

function legacyFullPkrSql() {
  return `CASE WHEN btrim(coalesce(v.acc_pay_status, '')) = 'Customer Paid'
    THEN ${NUM("v.extra_pkr_discount")}
    ELSE ${NUM("v.amount")} END`;
}

/**
 * GMs created in the new app (not migrated from webxl_verify_gm) that still need dollars
 * paid to Alibaba: Account + HOD approved, not loan/installment, not refunded, no AB
 * payment yet. Without this the Full tab only ever listed old-DRM GMs. A new-app GM whose
 * order id also exists in the old-DRM archive is skipped there so it is never listed twice.
 * Customer Paid: the customer paid Alibaba themselves; only the extra discount is owed.
 */
const MODERN_FULL_GM_WHERE = `
  coalesce(g.is_deleted, false) = false
  AND coalesce(g.is_refunded, false) = false
  AND coalesce(g.is_loan, 0) = 0
  AND coalesce(g.is_partial_payment, 0) = 0
  AND lower(coalesce(g.hod_status, '')) IN ('approved', 'approve')
  AND lower(coalesce(g.accountant_status, '')) IN ('approved', 'approve')
  AND NOT EXISTS (SELECT 1 FROM drm.ab_payments ap
                   WHERE ap.gm_entry_id = g.id AND coalesce(ap.is_deleted, false) = false)
  AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lm
                   WHERE lm.modern_table = 'gm_entries' AND lm.modern_id = g.id::text)
  AND NOT EXISTS (SELECT 1 FROM drm.webxl_verify_gm_effective lv
                   WHERE nullif(btrim(g.order_id), '') IS NOT NULL
                     AND upper(btrim(g.order_id)) NOT IN ('NA', 'N/A', '-')
                     AND btrim(lv.order_id) = btrim(g.order_id))`;

const MODERN_FULL_GM_KIND = `CASE
    WHEN g.entry_type = '1' OR g.entry_type ILIKE 'New%' THEN 'New'
    WHEN g.entry_type = '3' OR g.entry_type ILIKE 'Rc-Up%' OR g.entry_type ILIKE 'Rc Up%' THEN 'Rc-Up'
    WHEN g.entry_type = '0' OR g.entry_type ILIKE 'Rc%' OR g.entry_type ILIKE 'Renew%' THEN 'Rc'
    WHEN g.entry_type = '2' OR g.entry_type ILIKE 'Ec%' THEN 'Ec'
    ELSE 'New' END`;

/**
 * Expire date of a new-app GM. The new GM form does not ask for it, so for an RC / Rc-Up / Ec GM
 * use the customer's membership expiry from the latest earlier GM of the same DRM id (old DRM
 * sales entered it on every GM; else that GM's date + 1 year), rolled forward a year at a time while it is more than
 * 6 months before this GM (a renewed membership runs for a year). New GMs keep their own value.
 */
const MODERN_GM_EXPIRY = `CASE
    WHEN g.expiry_date IS NOT NULL THEN to_char(g.expiry_date, 'YYYY-MM-DD')
    WHEN (${MODERN_FULL_GM_KIND}) = 'New' THEN NULL
    ELSE (SELECT to_char(x.b + make_interval(years => GREATEST(0, CEIL(
                   EXTRACT(EPOCH FROM ((g.created_at - interval '6 months') - x.b)) / 31557600.0))::int), 'YYYY-MM-DD')
            FROM (SELECT coalesce(p.expiry_date, p.created_at + interval '1 year') AS b
                    FROM drm.gm_entries p
                   WHERE btrim(p.drm_id) = btrim(g.drm_id) AND p.id <> g.id
                     AND p.created_at <= g.created_at AND NOT coalesce(p.is_deleted, false)
                     AND (p.expiry_date IS NOT NULL OR p.approval_status = 'approved')
                   ORDER BY (p.expiry_date IS NULL), p.created_at DESC LIMIT 1) x)
  END`;

const MODERN_FULL_CUSTOMER_PAID = `btrim(coalesce(g.payment_status, '')) = 'Customer Paid'`;

/** Count + USD still owed to Alibaba for new-app GMs in the Full queue (see MODERN_FULL_GM_WHERE). */
export async function modernFullQueueTotals(pool: Pool): Promise<{ count: number; amount: number }> {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS c,
            coalesce(sum(CASE WHEN ${MODERN_FULL_CUSTOMER_PAID} THEN coalesce(g.extra_discount_usd, 0)
                              ELSE coalesce(g.amount_usd, 0) END), 0)::float AS a
       FROM drm.gm_entries g
      WHERE ${MODERN_FULL_GM_WHERE}`,
  );
  return { count: Number(rows[0]?.c || 0), amount: Number(rows[0]?.a || 0) };
}

export async function fetchLegacyDollarFullPayments(
  pool: Pool,
  opts: DollarFullPaymentsQuery,
): Promise<DollarFullPaymentsResult> {
  const { page, pageSize, search = "", start = "", end = "", type = "all" } = opts;
  const params: unknown[] = [];
  const where: string[] = [
    `coalesce(v.webxl_pay_status, '') = 'Pending'`,
    `coalesce(v.acc_disc_status, '') = 'Approved'`,
    `coalesce(v.ceo_disc_status, '') = 'Approved'`,
    `(v.webxl_behalf IS DISTINCT FROM 'Installment')`,
    LEGACY_GM_NOT_PAID_IN_NEW_APP,
  ];

  if (/^\d{4}-\d{2}-\d{2}$/.test(start)) {
    params.push(start);
    where.push(`left(v.create_date, 10) >= $${params.length}`);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    params.push(end);
    where.push(`left(v.create_date, 10) <= $${params.length}`);
  }
  if (search.trim()) {
    params.push(`%${search.trim()}%`);
    const p = `$${params.length}`;
    where.push(`(c.cname ILIKE ${p} OR c.com_id ILIKE ${p} OR v.member_id ILIKE ${p} OR v.order_id ILIKE ${p})`);
  }
  const modernWhere: string[] = [MODERN_FULL_GM_WHERE];
  if (/^\d{4}-\d{2}-\d{2}$/.test(start)) {
    params.push(start);
    modernWhere.push(`g.created_at >= $${params.length}::date`);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    params.push(end);
    modernWhere.push(`g.created_at < ($${params.length}::date + 1)`);
  }
  if (search.trim()) {
    params.push(`%${search.trim()}%`);
    const p = `$${params.length}`;
    modernWhere.push(`(g.company_name ILIKE ${p} OR g.drm_id ILIKE ${p} OR g.member_id ILIKE ${p} OR g.order_id ILIKE ${p})`);
  }

  const gmKind = legacyFullGmKindSql();
  const usdExpr = legacyFullUsdSql();
  const pkrExpr = legacyFullPkrSql();
  const baseFrom = `
    FROM drm.webxl_verify_gm_effective v
    LEFT JOIN legacy_archive.webxl_company c ON v.com_id::text = c.id::text
    LEFT JOIN legacy_archive.webxl_user u ON v.user_id::text = u.user_id::text
    WHERE ${where.join(" AND ")}`;

  const typeWhere =
    type === "New" ? "gm_kind = 'New'"
    : type === "Rc" ? "gm_kind IN ('Rc', 'Rc-Up')"
    : type === "Ec" ? "gm_kind = 'Ec'"
    : "true";

  const aggRes = await pool.query(
    `WITH raw AS (
       SELECT v.id::text AS id, ${gmKind} AS gm_kind, ${usdExpr} AS usd_amt, ${pkrExpr} AS pkr_amt
       ${baseFrom}
       UNION ALL
       SELECT g.id::text, ${MODERN_FULL_GM_KIND},
              (CASE WHEN ${MODERN_FULL_CUSTOMER_PAID} THEN coalesce(g.extra_discount_usd, 0) ELSE coalesce(g.amount_usd, 0) END)::float8,
              (CASE WHEN ${MODERN_FULL_CUSTOMER_PAID} THEN coalesce(g.extra_discount_pkr, 0) ELSE coalesce(g.amount_pkr, 0) END)::float8
         FROM drm.gm_entries g
        WHERE ${modernWhere.join(" AND ")}
     ),
     b AS (SELECT * FROM raw)
     SELECT count(*)::int AS all_count,
            count(*) FILTER (WHERE gm_kind = 'New')::int AS nc,
            count(*) FILTER (WHERE gm_kind IN ('Rc', 'Rc-Up'))::int AS rc,
            count(*) FILTER (WHERE gm_kind = 'Ec')::int AS ec,
            count(*) FILTER (WHERE ${typeWhere})::int AS total,
            coalesce(sum(usd_amt) FILTER (WHERE ${typeWhere}), 0)::float AS usd,
            coalesce(sum(pkr_amt) FILTER (WHERE ${typeWhere}), 0)::float AS pkr
       FROM b`,
    params,
  );
  const agg = aggRes.rows[0] || {};

  const listRes = await pool.query(
    `WITH raw AS (
       SELECT
         v.id::text AS id,
         c.com_id::text AS com_id,
         v.create_date,
         c.cname,
         u.name AS sale_person,
         ${usdExpr} AS dollar,
         ${NUM("v.customer_dollars")} AS customer_dollar_raw,
         ${pkrExpr} AS pkr,
         ${NUM("v.dollar_rate")} AS rate,
         ${NUM("v.extra_discount")} AS ex_disc,
         ${NUM("v.extra_pkr_discount")} AS ex_disc_pkr,
         v.member_id,
         v.order_id,
         v.package,
         ${gmKind} AS gm_kind,
         v.expire_date,
         v.droupout::text AS droupout,
         v.status::text AS status,
         NULLIF(left(v.create_date::text, 19), '') AS sort_key
       ${baseFrom}
       UNION ALL
       SELECT
         g.id::text,
         g.drm_id,
         to_char(g.created_at, 'YYYY-MM-DD HH24:MI:SS'),
         g.company_name,
         g.sales_person_name,
         (CASE WHEN ${MODERN_FULL_CUSTOMER_PAID} THEN coalesce(g.extra_discount_usd, 0) ELSE coalesce(g.amount_usd, 0) END)::float8,
         coalesce(g.customer_dollar, 0)::float8,
         (CASE WHEN ${MODERN_FULL_CUSTOMER_PAID} THEN coalesce(g.extra_discount_pkr, 0) ELSE coalesce(g.amount_pkr, 0) END)::float8,
         coalesce(g.dollar_rate, 0)::float8,
         coalesce(g.extra_discount_usd, 0)::float8,
         coalesce(g.extra_discount_pkr, 0)::float8,
         g.member_id,
         g.order_id,
         g.package_type,
         ${MODERN_FULL_GM_KIND},
         (${MODERN_GM_EXPIRY}),
         g.dropout::text,
         g.payment_status,
         to_char(g.created_at, 'YYYY-MM-DD HH24:MI:SS')
         FROM drm.gm_entries g
        WHERE ${modernWhere.join(" AND ")}
     )
     SELECT
       id::text,
       coalesce(com_id, member_id, id::text) AS "drmId",
       create_date AS "date",
       cname AS "company",
       sale_person AS "salePerson",
       dollar,
       CASE WHEN customer_dollar_raw > 0 THEN customer_dollar_raw ELSE dollar END AS "customerDollar",
       pkr,
       rate,
       ex_disc AS "exDisc",
       ex_disc_pkr AS "exDiscPkr",
       member_id AS "memberId",
       order_id AS "orderId",
       package,
       gm_kind AS "type",
       expire_date AS "expireDate",
       nullif(btrim(droupout::text), '') AS "dropout",
       status
     FROM raw
     WHERE ${typeWhere}
     ORDER BY sort_key DESC NULLS LAST, id DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, (page - 1) * pageSize],
  );

  return {
    data: listRes.rows,
    total: Number(agg.total || 0),
    page,
    pageSize,
    counts: {
      all: Number(agg.all_count || 0),
      nc: Number(agg.nc || 0),
      rc: Number(agg.rc || 0),
      ec: Number(agg.ec || 0),
    },
    totals: { usd: Number(agg.usd || 0), pkr: Number(agg.pkr || 0) },
  };
}

export async function countLegacyDollarFullPayments(pool: Pool): Promise<number> {
  const { rows } = await pool.query(`
    SELECT count(*)::int AS c
    FROM drm.webxl_verify_gm_effective v
    WHERE coalesce(v.webxl_pay_status, '') = 'Pending'
      AND coalesce(v.acc_disc_status, '') = 'Approved'
      AND coalesce(v.ceo_disc_status, '') = 'Approved'
      AND (v.webxl_behalf IS DISTINCT FROM 'Installment')
      AND ${LEGACY_GM_NOT_PAID_IN_NEW_APP}
  `);
  const modern = await pool.query(`SELECT count(*)::int AS c FROM drm.gm_entries g WHERE ${MODERN_FULL_GM_WHERE}`);
  return Number(rows[0]?.c ?? 0) + Number(modern.rows[0]?.c ?? 0);
}

/** Mirrors func.php `page_dollar_gm_loan`: loan queue = webxl_behalf 'Delay', AB pay pending. */
export async function fetchLegacyDollarLoanPayments(pool: Pool): Promise<Record<string, unknown>[]> {
  const gmKind = legacyFullGmKindSql();
  const usdExpr = legacyFullUsdSql();
  const pkrExpr = legacyFullPkrSql();
  const { rows } = await pool.query(
    `SELECT
       v.id::text AS id,
       coalesce(c.com_id, v.member_id, v.id::text) AS "drmId",
       v.create_date AS "date",
       c.cname AS "company",
       u.name AS "salePerson",
       ${usdExpr} AS dollar,
       ${pkrExpr} AS pkr,
       ${NUM("v.dollar_rate")} AS rate,
       ${NUM("v.extra_discount")} AS "exDisc",
       ${NUM("v.extra_pkr_discount")} AS "exDiscPkr",
       (${NUM("v.price")} - 5008)::float AS "loanAmount",
       v.member_id AS "memberId",
       v.order_id AS "orderId",
       v.package,
       ${gmKind} AS "type",
       v.expire_date AS "expireDate",
       nullif(btrim(v.droupout::text), '') AS "dropout",
       v.status,
       'legacy' AS source
     FROM drm.webxl_verify_gm_effective v
     LEFT JOIN legacy_archive.webxl_company c ON v.com_id::text = c.id::text
     LEFT JOIN legacy_archive.webxl_user u ON v.user_id::text = u.user_id::text
     WHERE coalesce(v.webxl_pay_status, '') = 'Pending'
       AND coalesce(v.acc_disc_status, '') = 'Approved'
       AND coalesce(v.ceo_disc_status, '') = 'Approved'
       AND btrim(coalesce(v.webxl_behalf, '')) = 'Delay'
       AND ${LEGACY_GM_NOT_PAID_IN_NEW_APP}
     ORDER BY v.id::bigint DESC`,
  );
  return rows;
}

function legacyDropoutLabelSql() {
  return `CASE btrim(coalesce(v.droupout::text, ''))
    WHEN '1' THEN 'Basic Drop'
    WHEN '2' THEN 'Basic Plus Drop'
    WHEN '3' THEN 'Basic P/D'
    WHEN '4' THEN 'Basic Plus P/D'
    WHEN '5' THEN 'Pkg Update'
    ELSE 'None' END`;
}

/** func.php `gm_approval_pending_from_hod_accounts` — GM discount approval queue (not Installment/Delay behalf). */
export async function fetchLegacyPendingApprovals(
  pool: Pool,
  opts: { search?: string; start?: string; end?: string } = {},
): Promise<Record<string, unknown>[]> {
  const { search = "", start = "", end = "" } = opts;
  const params: unknown[] = [];
  const where: string[] = [
    `coalesce(v.ceo_disc_status, '') <> 'Rejected'`,
    `coalesce(v.acc_disc_status, '') <> 'Rejected'`,
    `(coalesce(v.acc_disc_status, '') = 'Pending' OR coalesce(v.ceo_disc_status, '') = 'Pending')`,
    `(coalesce(v.webxl_behalf, '') = '' OR v.webxl_behalf IS NULL)`,
  ];

  if (/^\d{4}-\d{2}-\d{2}$/.test(start)) {
    params.push(start);
    where.push(`left(coalesce(v.create_date, v.create_request, ''), 10) >= $${params.length}`);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    params.push(end);
    where.push(`left(coalesce(v.create_date, v.create_request, ''), 10) <= $${params.length}`);
  }
  if (search.trim()) {
    params.push(`%${search.trim()}%`);
    const p = `$${params.length}`;
    where.push(`(c.cname ILIKE ${p} OR c.com_id ILIKE ${p} OR v.member_id ILIKE ${p} OR v.order_id ILIKE ${p})`);
  }

  const gmKind = legacyFullGmKindSql();
  const { rows } = await pool.query(
    `SELECT v.id::text AS id,
            coalesce(c.com_id, v.member_id, v.id::text) AS "drmId",
            coalesce(v.create_date, v.create_request) AS "date",
            c.cname AS "company",
            u.name AS "salePerson",
            v.member_id AS "memberId",
            v.order_id AS "orderId",
            ${NUM("v.price")}::float8 AS dollar,
            ${NUM("v.amount")}::float8 AS pkr,
            ${NUM("v.dollar_rate")}::float8 AS rate,
            ${NUM("v.discount")}::float8 AS "abDisc",
            ${NUM("v.extra_discount")}::float8 AS "exDisc",
            v.package,
            ${gmKind} AS "type",
            ${legacyDropoutLabelSql()} AS "dropout",
            v.status AS "paymentStatus",
            v.status,
            v.acc_disc_status AS "accountantStatus",
            v.ceo_disc_status AS "hodStatus",
            'legacy' AS source
       FROM drm.webxl_verify_gm_effective v
       LEFT JOIN legacy_archive.webxl_company c ON v.com_id::text = c.id::text
       LEFT JOIN legacy_archive.webxl_user u ON v.user_id::text = u.user_id::text
      WHERE ${where.join(" AND ")}
      ORDER BY v.id::bigint DESC`,
    params,
  );
  return rows;
}

export type DollarPartialPaymentsQuery = DollarFullPaymentsQuery & {
  mode: "cleared" | "pending";
};

export type DollarPartialPaymentsResult = Omit<DollarFullPaymentsResult, "counts"> & {
  counts?: { all: number; nc: number; rc: number; ec: number };
};

/** Go-live parity: incremental old-dump inserts after baseline stay out of Dollar System until synced by policy. */
export function legacyDollarParityGmSql(alias = "v"): string {
  const cutoff = (process.env.LEGACY_DOLLAR_PARITY_GM_DATE || "2026-11-20").slice(0, 10);
  return `(
    NOT EXISTS (
      SELECT 1 FROM migration_meta.import_row_history h
      WHERE h.table_name = 'webxl_verify_gm' AND h.legacy_pk = ${alias}.id::text AND h.action = 'insert'
    )
    OR left(coalesce(${alias}.create_date, ${alias}.create_request, ''), 10) <= '${cutoff}'
  )`;
}

export type LegacyPartialPaymentReceivedTotals = {
  cashReceivedUsd: number;
  cashReceivedPkr: number;
  extraDiscountUsd: number;
  extraDiscountPkr: number;
  onlinePaidUsd: number;
  onlinePaidPkr: number;
  customerPaidUsd: number;
  customerPaidPkr: number;
};

/** func.php partial_cash_in_hand_gm_* for the Partial Payment Received header badges. */
export async function computeLegacyPartialPaymentReceivedTotals(
  pool: Pool,
): Promise<LegacyPartialPaymentReceivedTotals> {
  const mode = async (accPayStatus: string) => {
    if (accPayStatus === "Customer Paid") {
      const parityB = legacyDollarParityGmSql("b");
      const { rows } = await pool.query(
        `SELECT coalesce(sum(${NUM("b.extra_discount")}), 0)::float8 AS usd,
                coalesce(sum(${NUM("b.extra_pkr_discount")}), 0)::float8 AS pkr
           FROM legacy_archive.webxl_verify_gm_delay_amount a
           INNER JOIN drm.webxl_verify_gm_effective b ON a.gmid::text = b.id::text
          WHERE coalesce(a.acc_status, '') = 'Paid'
            AND coalesce(a.alibaba, '') = 'Pending'
            AND coalesce(a.cash_status, '') = $1
            AND coalesce(a.delay_dollar_status, '') = 'Installment'
            AND ${parityB}`,
        [accPayStatus],
      );
      return rows[0] || { usd: 0, pkr: 0 };
    }
    const parityG = legacyDollarParityGmSql("g");
    const { rows } = await pool.query(
      `SELECT coalesce(sum(${NUM("a.current_dollar_pay")}), 0)::float8 AS usd,
              coalesce(sum(${NUM("a.current_pkr")}), 0)::float8 AS pkr
         FROM legacy_archive.webxl_verify_gm_delay_amount a
         INNER JOIN drm.webxl_verify_gm_effective g ON a.gmid::text = g.id::text
        WHERE coalesce(a.acc_status, '') = 'Paid'
          AND coalesce(a.alibaba, '') = 'Pending'
          AND coalesce(a.cash_status, '') = $1
          AND coalesce(a.delay_dollar_status, '') = 'Installment'
          AND ${parityG}`,
      [accPayStatus],
    );
    return rows[0] || { usd: 0, pkr: 0 };
  };

  const [cash, extra, online, customer] = await Promise.all([
    mode("Cash Received"),
    mode("Extra Discount Paid"),
    mode("Online Paid"),
    mode("Customer Paid"),
  ]);
  return {
    cashReceivedUsd: Number(cash.usd || 0),
    cashReceivedPkr: Number(cash.pkr || 0),
    extraDiscountUsd: Number(extra.usd || 0),
    extraDiscountPkr: Number(extra.pkr || 0),
    onlinePaidUsd: Number(online.usd || 0),
    onlinePaidPkr: Number(online.pkr || 0),
    customerPaidUsd: Number(customer.usd || 0),
    customerPaidPkr: Number(customer.pkr || 0),
  };
}

// Installments of an old-DRM GM. When the GM was migrated and every installment was received
// in the new app (view column app_installments_received), all of them count as paid: the old
// rows stay Pending because the old DRM is closed.
const LEGACY_PARTIAL_INST = `
  SELECT
    count(*) FILTER (WHERE coalesce(d.delay_dollar_status, '') = 'Installment')::int AS inst_total,
    CASE WHEN coalesce(v.app_installments_received, false)
         THEN count(*) FILTER (WHERE coalesce(d.delay_dollar_status, '') = 'Installment')
         ELSE count(*) FILTER (
                WHERE coalesce(d.delay_dollar_status, '') = 'Installment'
                  AND coalesce(d.acc_status, '') IN ('Paid', 'Recoverd'))
    END::int AS inst_paid
  FROM legacy_archive.webxl_verify_gm_delay_amount d
  WHERE d.gmid::text = v.id::text
`;

/** Cleared = Full jaisi (Account+HOD approved, AB pending) + Installment; pending = abhi installments collect ho rahi hain. */
function legacyPartialModeSql(mode: "cleared" | "pending"): string[] {
  if (mode === "cleared") {
    return [
      `coalesce(v.webxl_pay_status, '') = 'Pending'`,
      `coalesce(v.acc_disc_status, '') = 'Approved'`,
      `coalesce(v.ceo_disc_status, '') = 'Approved'`,
      `coalesce(v.webxl_behalf, '') = 'Installment'`,
      LEGACY_PARTIAL_GM_NOT_FULLY_PAID,
    ];
  }
  return [
    `coalesce(v.alibaba, '') = 'Pending'`,
    `coalesce(v.webxl_behalf, '') = 'Installment'`,
    `coalesce(v.ceo_disc_status, '') <> 'Rejected'`,
    `coalesce(v.acc_disc_status, '') <> 'Rejected'`,
    `coalesce(v.acc_disc_status, '') <> 'Refund'`,
  ];
}

/** New-app installment GM still owed to Alibaba (see fetchLegacyDollarPartialPayments). */
const MODERN_PARTIAL_GM_WHERE = `
  coalesce(g.is_deleted, false) = false
  AND coalesce(g.is_refunded, false) = false
  AND coalesce(g.is_loan, 0) = 0
  AND coalesce(g.is_partial_payment, 0) <> 0
  AND NOT EXISTS (SELECT 1 FROM drm.ab_payments ap
                   WHERE ap.gm_entry_id = g.id AND coalesce(ap.is_deleted, false) = false)
  AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lm
                   WHERE lm.modern_table = 'gm_entries' AND lm.modern_id = g.id::text)
  AND NOT EXISTS (SELECT 1 FROM drm.webxl_verify_gm_effective lv
                   WHERE nullif(btrim(g.order_id), '') IS NOT NULL
                     AND upper(btrim(g.order_id)) NOT IN ('NA', 'N/A', '-')
                     AND btrim(lv.order_id) = btrim(g.order_id))`;

/** Installment schedule vs receipts for one new-app GM (alias g). Target = same as gm-pool fullyPaid. */
const MODERN_PARTIAL_INST = `
  SELECT
    jsonb_array_length(coalesce(g.installments, '[]'::jsonb))::int AS inst_total,
    (SELECT count(*)::int FROM drm.gm_partial_receipts r WHERE r.gm_id = g.id::text) AS inst_paid,
    (SELECT min(elem->>'payDate') FROM jsonb_array_elements(coalesce(g.installments, '[]'::jsonb)) elem) AS next_pay_date,
    GREATEST(
      coalesce(g.customer_dollar, g.amount_usd, 0),
      (SELECT coalesce(sum(nullif(elem->>'dollar', '')::numeric), 0)
         FROM jsonb_array_elements(coalesce(g.installments, '[]'::jsonb)) elem)
    ) - (SELECT coalesce(sum(r.amount_usd), 0) FROM drm.gm_partial_receipts r WHERE r.gm_id = g.id::text)
      AS remaining_usd`;

/**
 * New-app installment GMs (Account + HOD approved, no AB payment yet): dollars already
 * collected from the customer that still have to be paid to Alibaba — the new-app side of
 * the old "required to pay (installment)" figure.
 */
export async function modernPartialRequiredTotals(pool: Pool): Promise<{ count: number; amount: number }> {
  const { rows } = await pool.query(
    `SELECT count(*) FILTER (WHERE x.collected > 0)::int AS c, coalesce(sum(x.collected), 0)::float AS a
       FROM (SELECT (SELECT coalesce(sum(r.amount_usd), 0) FROM drm.gm_partial_receipts r WHERE r.gm_id = g.id::text) AS collected
               FROM (SELECT * FROM drm.gm_entries
                      WHERE coalesce(is_partial_payment, 0) <> 0 AND coalesce(is_deleted, false) = false
                      OFFSET 0) g
              WHERE ${MODERN_PARTIAL_GM_WHERE}
                AND lower(coalesce(g.hod_status, '')) IN ('approved', 'approve')
                AND lower(coalesce(g.accountant_status, '')) IN ('approved', 'approve')) x`,
  );
  return { count: Number(rows[0]?.c || 0), amount: Number(rows[0]?.a || 0) };
}

/**
 * AB Liabilities of GMs made in the new app (the legacy block only reads webxl_verify_gm).
 * Same rows as the Full / Partial lists' new-app side:
 *  - Full: MODERN_FULL_GM_WHERE, split by payment_status like old acc_pay_status
 *    (USD = customer dollar, PKR = amount); extra discount of every paid mode.
 *  - Partial (all installments collected, Account approved): same split + installment extra discount.
 *  - Uncompleted partials (HOD approved, installments still coming in): received
 *    installments by receipt method (Customer Paid receipts owe nothing to Alibaba).
 */
async function modernAbLiabilities(pool: { query: (sql: string, params?: unknown[]) => Promise<any> }) {
  const usd = `coalesce(g.customer_dollar, g.amount_usd, 0)`;
  const pkr = `coalesce(g.amount_pkr, 0)`;
  const paid = `btrim(coalesce(g.payment_status, ''))`;
  const acc = `lower(coalesce(g.accountant_status, '')) IN ('approved', 'approve')`;
  const hod = `lower(coalesce(g.hod_status, '')) IN ('approved', 'approve')`;
  const agg = (where: string, u: string, k: string) => pool.query(
    `SELECT count(*)::int AS c, coalesce(sum(${u}), 0)::float AS usd, coalesce(sum(${k}), 0)::float AS pkr
       FROM drm.gm_entries g WHERE ${where}`,
  ).then((r: any) => r.rows[0] || { c: 0, usd: 0, pkr: 0 });
  const PARTIAL = `${MODERN_PARTIAL_GM_WHERE} AND ${hod}`;
  const uncReceipts = (methods: string[]) => pool.query(
    `SELECT count(DISTINCT g.id)::int AS c, coalesce(sum(r.amount_usd), 0)::float AS usd, coalesce(sum(r.amount_pkr), 0)::float AS pkr
       FROM drm.gm_entries g JOIN drm.gm_partial_receipts r ON r.gm_id = g.id::text
      WHERE ${PARTIAL} AND NOT (${acc}) AND r.method = ANY($1::text[])`,
    [methods],
  ).then((r: any) => r.rows[0] || { c: 0, usd: 0, pkr: 0 });
  const PAID_MODES = `${paid} IN ('Online Paid', 'Cash Received', 'Customer Paid')`;
  const [fo, fc, fx, po, pc, px, uo, uc, ux] = await Promise.all([
    agg(`${MODERN_FULL_GM_WHERE} AND ${paid} = 'Online Paid'`, usd, pkr),
    agg(`${MODERN_FULL_GM_WHERE} AND ${paid} = 'Cash Received'`, usd, pkr),
    agg(`${MODERN_FULL_GM_WHERE} AND ${PAID_MODES} AND coalesce(g.extra_discount_usd, 0) > 0`,
        `coalesce(g.extra_discount_usd, 0)`, `coalesce(g.extra_discount_pkr, 0)`),
    agg(`${PARTIAL} AND ${acc} AND ${paid} = 'Online Paid'`, usd, pkr),
    agg(`${PARTIAL} AND ${acc} AND ${paid} = 'Cash Received'`, usd, pkr),
    agg(`${PARTIAL} AND ${acc} AND ${PAID_MODES} AND coalesce(g.extra_discount_usd, 0) > 0`,
        `coalesce(g.extra_discount_usd, 0)`, `coalesce(g.extra_discount_pkr, 0)`),
    uncReceipts(["Online Paid"]),
    uncReceipts(["Cash Received"]),
    uncReceipts(["Extra Discount Paid", "Extra Discount"]),
  ]);
  return { fo, fc, fx, po, pc, px, uo, uc, ux };
}

export async function fetchLegacyDollarPartialPayments(
  pool: Pool,
  opts: DollarPartialPaymentsQuery,
): Promise<DollarPartialPaymentsResult> {
  const { page, pageSize, search = "", start = "", end = "", type = "all", mode } = opts;
  const params: unknown[] = [];
  const where = [...legacyPartialModeSql(mode)];
  if (mode === "pending") {
    where.push(legacyDollarParityGmSql("v"));
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(start)) {
    params.push(start);
    where.push(`left(coalesce(v.create_date, v.create_request, ''), 10) >= $${params.length}`);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    params.push(end);
    where.push(`left(coalesce(v.create_date, v.create_request, ''), 10) <= $${params.length}`);
  }
  if (search.trim()) {
    params.push(`%${search.trim()}%`);
    const p = `$${params.length}`;
    where.push(`(c.cname ILIKE ${p} OR c.com_id ILIKE ${p} OR v.member_id ILIKE ${p} OR v.order_id ILIKE ${p})`);
  }

  // New-app installment GMs (gm_entries.installments + gm_partial_receipts), same split as
  // old DRM: "cleared" = every installment collected, AB not paid yet (Account + HOD
  // approved); "pending" = installments still being collected.
  const modernWhere: string[] = [MODERN_PARTIAL_GM_WHERE];
  if (/^\d{4}-\d{2}-\d{2}$/.test(start)) {
    params.push(start);
    modernWhere.push(`g.created_at >= $${params.length}::date`);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    params.push(end);
    modernWhere.push(`g.created_at < ($${params.length}::date + 1)`);
  }
  if (search.trim()) {
    params.push(`%${search.trim()}%`);
    const p = `$${params.length}`;
    modernWhere.push(`(g.company_name ILIKE ${p} OR g.drm_id ILIKE ${p} OR g.member_id ILIKE ${p} OR g.order_id ILIKE ${p})`);
  }
  if (mode === "cleared") {
    modernWhere.push(`lower(coalesce(g.hod_status, '')) IN ('approved', 'approve')`);
    modernWhere.push(`lower(coalesce(g.accountant_status, '')) IN ('approved', 'approve')`);
    modernWhere.push(`mi.inst_total > 0 AND mi.remaining_usd <= 0.009`);
  } else {
    modernWhere.push(`lower(coalesce(g.hod_status, '')) NOT IN ('rejected', 'reject')`);
    modernWhere.push(`lower(coalesce(g.accountant_status, '')) NOT IN ('rejected', 'reject', 'refund')`);
    modernWhere.push(`mi.inst_total > 0 AND mi.remaining_usd > 0.009`);
  }

  const instHaving =
    mode === "cleared"
      ? `inst.inst_total > 0 AND inst.inst_paid = inst.inst_total`
      : `inst.inst_total > 0 AND inst.inst_paid < inst.inst_total`;

  const gmKind = legacyFullGmKindSql();
  const usdExpr = legacyFullUsdSql();
  const pkrExpr = legacyFullPkrSql();

  const baseCte = `
    WITH base AS (
      SELECT
        v.id::text AS id,
        c.com_id::text AS com_id,
        coalesce(v.create_date, v.create_request)::text AS create_date,
        c.cname,
        u.name AS sale_person,
        ${usdExpr} AS dollar,
        ${NUM("v.customer_dollars")} AS customer_dollar_raw,
        ${pkrExpr} AS pkr,
        ${NUM("v.dollar_rate")} AS rate,
        ${NUM("v.discount")} AS discount,
        ${NUM("v.extra_discount")} AS ex_disc,
        ${NUM("v.extra_pkr_discount")} AS ex_disc_pkr,
        v.member_id,
        v.order_id,
        v.package,
        ${gmKind} AS gm_kind,
        v.expire_date::text AS expire_date,
        v.droupout::text AS droupout,
        v.status::text AS status,
        v.acc_disc_status::text AS acc_disc_status,
        v.ceo_disc_status::text AS ceo_disc_status,
        v.pay_date::text AS pay_date,
        inst.inst_total::int AS inst_total,
        inst.inst_paid::int AS inst_paid,
        ${mode === "cleared" ? "true" : "false"} AS fully_paid
      FROM drm.webxl_verify_gm_effective v
      LEFT JOIN legacy_archive.webxl_company c ON v.com_id::text = c.id::text
      LEFT JOIN legacy_archive.webxl_user u ON v.user_id::text = u.user_id::text
      LEFT JOIN LATERAL (${LEGACY_PARTIAL_INST}) inst ON true
      WHERE ${where.join(" AND ")}
        AND ${instHaving}
      UNION ALL
      SELECT
        g.id::text,
        g.drm_id,
        to_char(g.created_at, 'YYYY-MM-DD HH24:MI:SS'),
        g.company_name,
        g.sales_person_name,
        (CASE WHEN ${MODERN_FULL_CUSTOMER_PAID} THEN coalesce(g.extra_discount_usd, 0) ELSE coalesce(g.amount_usd, 0) END)::numeric,
        coalesce(g.customer_dollar, 0)::numeric,
        (CASE WHEN ${MODERN_FULL_CUSTOMER_PAID} THEN coalesce(g.extra_discount_pkr, 0) ELSE coalesce(g.amount_pkr, 0) END)::numeric,
        coalesce(g.dollar_rate, 0)::numeric,
        coalesce(g.alibaba_discount_usd, 0)::numeric,
        coalesce(g.extra_discount_usd, 0)::numeric,
        coalesce(g.extra_discount_pkr, 0)::numeric,
        g.member_id,
        g.order_id,
        g.package_type,
        ${MODERN_FULL_GM_KIND},
        (${MODERN_GM_EXPIRY}),
        g.dropout::text,
        g.payment_status,
        CASE WHEN lower(coalesce(g.accountant_status, '')) IN ('approved', 'approve') THEN 'Approved' ELSE g.accountant_status END,
        g.hod_status,
        mi.next_pay_date,
        mi.inst_total,
        least(mi.inst_paid, mi.inst_total),
        ${mode === "cleared" ? "true" : "false"}
      FROM (SELECT * FROM drm.gm_entries
             WHERE coalesce(is_partial_payment, 0) <> 0 AND coalesce(is_deleted, false) = false
             OFFSET 0) g  -- tiny set first; keeps the legacy order-id check off the whole table
      CROSS JOIN LATERAL (${MODERN_PARTIAL_INST}) mi
      WHERE ${modernWhere.join(" AND ")}
    )`;

  const typeWhere =
    type === "New" ? "gm_kind = 'New'"
    : type === "Rc" ? "gm_kind IN ('Rc', 'Rc-Up')"
    : type === "Ec" ? "gm_kind = 'Ec'"
    : "true";

  const aggRes = await pool.query(
    `${baseCte}
     SELECT count(*) FILTER (WHERE ${typeWhere})::int AS total,
            coalesce(sum(dollar) FILTER (WHERE ${typeWhere}), 0)::float AS usd,
            coalesce(sum(pkr) FILTER (WHERE ${typeWhere}), 0)::float AS pkr
       FROM base`,
    params,
  );
  const agg = aggRes.rows[0] || {};

  const listRes = await pool.query(
    `${baseCte}
     SELECT
       id::text,
       coalesce(com_id, member_id, id::text) AS "drmId",
       create_date AS "date",
       cname AS "company",
       sale_person AS "salePerson",
       dollar,
       CASE WHEN customer_dollar_raw > 0 THEN customer_dollar_raw ELSE dollar END AS "customerDollar",
       pkr,
       rate,
       discount,
       ex_disc AS "exDisc",
       ex_disc_pkr AS "exDiscPkr",
       member_id AS "memberId",
       order_id AS "orderId",
       package,
       gm_kind AS "type",
       expire_date AS "expireDate",
       nullif(btrim(droupout::text), '') AS "dropout",
       status AS "paymentStatus",
       CASE WHEN btrim(coalesce(acc_disc_status, '')) = 'Approved' THEN 'Done' ELSE acc_disc_status END AS "accountantStatus",
       ceo_disc_status AS "hodStatus",
       pay_date AS "payDate",
       inst_total AS "installmentsTotal",
       inst_paid AS "installmentsCollected",
       fully_paid AS "fullyPaid"
     FROM base
     WHERE ${typeWhere}
     ORDER BY left(create_date, 19) DESC NULLS LAST, id DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, (page - 1) * pageSize],
  );

  // Expiry = BV end date set by the GM account on the new system, else the old-DRM expire_date.
  const rowsOut: any[] = listRes.rows;
  const legacyIds = rowsOut.map((r) => String(r.id)).filter(Boolean);
  if (legacyIds.length) {
    try {
      const bv = await pool.query(
        `SELECT m.legacy_id, to_char(g.account_bv_end_date, 'YYYY-MM-DD') AS bv_end
           FROM migration_meta.migration_legacy_ids m
           JOIN drm.gm_entries g ON g.id::text = m.modern_id
          WHERE m.entity_type = 'gm_entry' AND m.legacy_table = 'webxl_verify_gm'
            AND m.legacy_id = ANY($1::text[])
            AND g.account_bv_end_date IS NOT NULL`,
        [legacyIds],
      );
      const byId = new Map(bv.rows.map((r: any) => [String(r.legacy_id), r.bv_end]));
      for (const r of rowsOut) {
        const raw = String(r.expireDate ?? "").trim();
        const legacyExpire = /^\d{4}-\d{2}-\d{2}/.test(raw) && !raw.startsWith("0000") ? raw.slice(0, 10) : null;
        r.bvEndDate = byId.get(String(r.id)) || legacyExpire;
      }
    } catch (bvErr) {
      console.error("Dollar partial BV end date lookup failed (non-fatal):", bvErr);
    }
  }

  return {
    data: rowsOut,
    total: Number(agg.total || 0),
    page,
    pageSize,
    totals: { usd: Number(agg.usd || 0), pkr: Number(agg.pkr || 0) },
  };
}

export async function countLegacyDollarPartialCleared(pool: Pool): Promise<number> {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS c
     FROM drm.webxl_verify_gm_effective v
     LEFT JOIN LATERAL (${LEGACY_PARTIAL_INST}) inst ON true
     WHERE coalesce(v.webxl_pay_status, '') = 'Pending'
       AND coalesce(v.acc_disc_status, '') = 'Approved'
       AND coalesce(v.ceo_disc_status, '') = 'Approved'
       AND coalesce(v.webxl_behalf, '') = 'Installment'
       AND inst.inst_total > 0
       AND inst.inst_paid = inst.inst_total`,
  );
  return Number(rows[0]?.c ?? 0);
}

export async function countLegacyDollarPartialPending(pool: Pool): Promise<number> {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS c
     FROM drm.webxl_verify_gm_effective v
     LEFT JOIN LATERAL (${LEGACY_PARTIAL_INST}) inst ON true
     WHERE coalesce(v.alibaba, '') = 'Pending'
       AND coalesce(v.webxl_behalf, '') = 'Installment'
       AND coalesce(v.ceo_disc_status, '') <> 'Rejected'
       AND coalesce(v.acc_disc_status, '') NOT IN ('Rejected', 'Refund')
       AND inst.inst_total > 0
       AND inst.inst_paid < inst.inst_total
       AND ${legacyDollarParityGmSql("v")}`,
  );
  return Number(rows[0]?.c ?? 0);
}

/** Modern fallback when legacy archive is absent — pending Alibaba pay only. */
export function modernDollarFullPaymentsWhere(params: unknown[], extra: { search?: string; start?: string; end?: string } = {}) {
  const where: string[] = [
    "coalesce(g.is_deleted, false) = false",
    "coalesce(g.is_loan, 0) = 0",
    "coalesce(g.is_partial_payment, 0) = 0",
    `lower(coalesce(g.hod_status, '')) IN ('approved', 'approve')`,
    `lower(coalesce(g.accountant_status, '')) IN ('approved', 'approve')`,
    `lower(coalesce(g.alibaba_status, 'pending')) IN ('pending', 'no', '')`,
    `NOT EXISTS (SELECT 1 FROM drm.ab_payments ap
                  WHERE ap.gm_entry_id = g.id AND coalesce(ap.is_deleted, false) = false)`,
  ];
  const { search = "", start = "", end = "" } = extra;
  if (/^\d{4}-\d{2}-\d{2}$/.test(start)) {
    params.push(start);
    where.push(`g.created_at >= $${params.length}::date`);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    params.push(end);
    where.push(`g.created_at < ($${params.length}::date + 1)`);
  }
  if (search.trim()) {
    params.push(`%${search.trim()}%`);
    const p = `$${params.length}`;
    where.push(`(g.drm_id ILIKE ${p} OR g.company_name ILIKE ${p} OR g.sales_person_name ILIKE ${p}
                 OR g.member_id ILIKE ${p} OR g.order_id ILIKE ${p})`);
  }
  return where;
}

export type LegacyDollarAbLiabilities = {
  fullOnlinePaidUsd: number;
  fullOnlinePaidPkr: number;
  fullCashReceivedUsd: number;
  fullCashReceivedPkr: number;
  fullExtraDiscountUsd: number;
  fullExtraDiscountPkr: number;
  fullOnlinePaidCount: number;
  fullCashReceivedCount: number;
  partialOnlinePaidUsd: number;
  partialOnlinePaidPkr: number;
  partialCashReceivedUsd: number;
  partialCashReceivedPkr: number;
  partialInstallmentExtraDiscountUsd: number;
  partialInstallmentExtraDiscountPkr: number;
  partialOnlinePaidCount: number;
  partialCashReceivedCount: number;
  uncompletedPartialsCount: number;
  uncompletedOnlinePaidUsd: number;
  uncompletedOnlinePaidPkr: number;
  uncompletedCashReceivedUsd: number;
  uncompletedCashReceivedPkr: number;
  uncompletedExtraDiscountUsd: number;
  uncompletedExtraDiscountPkr: number;
  vendorOutstandingUsd: number;
  vendorOutstandingPkr: number;
  vendorOutstandingCount: number;
};

const FULL_LIABILITY_BASE = `
  coalesce(v.webxl_pay_status, '') = 'Pending'
  AND coalesce(v.acc_disc_status, '') = 'Approved'
  AND coalesce(v.ceo_disc_status, '') = 'Approved'
  AND (v.webxl_behalf IS DISTINCT FROM 'Installment')
  AND ${LEGACY_GM_NOT_PAID_IN_NEW_APP}`;

const PARTIAL_GM_LIABILITY_BASE = `
  coalesce(v.webxl_pay_status, '') = 'Pending'
  AND coalesce(v.acc_disc_status, '') = 'Approved'
  AND coalesce(v.ceo_disc_status, '') = 'Approved'
  AND coalesce(v.webxl_behalf, '') = 'Installment'
  AND ${LEGACY_PARTIAL_GM_NOT_FULLY_PAID}`;

/** Mirrors dollarsystem.php AB Liabilities block + func.php cash_in_hand_* helpers. */
export type WalletPeriod = {
  filter: string;
  start: string;
  end: string;
  loanStart: string;
  loanEnd: string;
  label: string;
};

function isoDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Same windows as func.php AutoQueSystemDate (Apr–Jun, Jul–Sep, Oct–Dec, Jan–Mar). */
function autoQueSystemRange(ref: Date): { start: string; end: string } {
  const y = ref.getFullYear();
  const today = isoDate(ref);
  const ranges = [
    { start: `${y}-04-01`, end: `${y}-06-30` },
    { start: `${y}-07-01`, end: `${y}-09-30` },
    { start: `${y}-10-01`, end: `${y}-12-31` },
    { start: `${y}-01-01`, end: `${y}-03-31` },
  ];
  return ranges.find((r) => today >= r.start && today <= r.end) ?? ranges[0];
}

function calendarQuarterContaining(ref: Date): { start: string; end: string } {
  const y = ref.getFullYear();
  const m = ref.getMonth() + 1;
  if (m <= 3) return { start: `${y}-01-01`, end: `${y}-03-31` };
  if (m <= 6) return { start: `${y}-04-01`, end: `${y}-06-30` };
  if (m <= 9) return { start: `${y}-07-01`, end: `${y}-09-30` };
  return { start: `${y}-10-01`, end: `${y}-12-31` };
}

function lastCalendarQuarter(ref: Date): { start: string; end: string } {
  const cq = calendarQuarterContaining(ref);
  const dayBefore = new Date(`${cq.start}T12:00:00`);
  dayBefore.setDate(dayBefore.getDate() - 1);
  return calendarQuarterContaining(dayBefore);
}

function lastSemesterRange(ref: Date): { start: string; end: string } {
  const y = ref.getFullYear();
  const m = ref.getMonth() + 1;
  if (m >= 4 && m <= 9) return { start: `${y - 1}-10-01`, end: `${y}-03-31` };
  if (m >= 10) return { start: `${y}-04-01`, end: `${y}-09-30` };
  return { start: `${y - 1}-04-01`, end: `${y - 1}-09-30` };
}

export function resolveWalletPeriod(filter: string, ref = new Date()): WalletPeriod {
  const f = (filter || "CQ").toUpperCase();
  const primary =
    f === "LQ" ? lastCalendarQuarter(ref)
    : f === "LS" ? lastSemesterRange(ref)
    : f === "LY" ? { start: `${ref.getFullYear() - 1}-01-01`, end: `${ref.getFullYear() - 1}-12-31` }
    : autoQueSystemRange(ref);
  const dayBeforePrimary = new Date(`${primary.start}T12:00:00`);
  dayBeforePrimary.setDate(dayBeforePrimary.getDate() - 1);
  const loan = f === "CQ" ? lastCalendarQuarter(ref) : lastCalendarQuarter(dayBeforePrimary);
  const label =
    f === "LQ" ? "Last Q"
    : f === "LS" ? "Last S"
    : f === "LY" ? "Last Y"
    : "Current Q";
  return {
    filter: f,
    start: primary.start,
    end: primary.end,
    loanStart: loan.start,
    loanEnd: loan.end,
    label: `${label} (${primary.start} – ${primary.end})`,
  };
}

export type LegacyWalletStats = {
  availableCash: number;
  availableCashPkr: number;
  availableLoan: number;
  availableLoanPkr: number;
  requiredToPay: number;
  cashInHand: number;
  /** webxl_recoverd_ab_payments (bottom green — legacy page is all-time). */
  cashRecovered: number;
  dollarRecovered: number;
  /** Top links: pending Delay recovery (webxl_recover_dollars*). */
  recoveryDollarsPending: number;
  recoveryCashPending: number;
  partialDollarsRecovery: number;
  periodLabel: string;
  periodStart: string;
  periodEnd: string;
  dollarBalance: number;
};

/** Wallets card — dollarsystem.php left column (buyer pool, required AB pay, cash in hand). */
export async function computeLegacyWalletStats(pool: Pool, period: WalletPeriod): Promise<LegacyWalletStats> {
  const { start, end, loanStart, loanEnd } = period;
  const between = (col: string) => `left(coalesce(${col}, ''), 10) >= $1 AND left(coalesce(${col}, ''), 10) <= $2`;

  await reconcileLegacyBuyerDollarSlotsFromModern(pool);
  const modernPartReq = await modernPartialRequiredTotals(pool);

  const [
    cBal,
    lBal,
    reqFull,
    reqPart,
    dolRec,
    cashRecLink,
    partRec,
    cashRecBottom,
    dollarRecBottom,
    chequeDollar,
    chequeRecovery,
    closingLq,
    martiniPaidPkr,
  ] = await Promise.all([
    pool.query(
      `SELECT coalesce(sum(${NUM("dollars")}), 0)::float AS usd,
              coalesce(sum(${NUM("pkr_amount")}), 0)::float AS pkr
         FROM legacy_archive.webxl_dollar_buyer_dollars
        WHERE coalesce(show_ab, '') = 'Show' AND ${between("buy_date")}`,
      [start, end],
    ),
    pool.query(
      `SELECT coalesce(sum(${NUM("dollars")}), 0)::float AS usd,
              coalesce(sum(${NUM("pkr_amount")}), 0)::float AS pkr
         FROM legacy_archive.webxl_dollar_buyer_dollars
        WHERE coalesce(show_ab, '') = 'Show' AND ${between("buy_date")}`,
      [loanStart, loanEnd],
    ),
    pool.query(
      // Old-DRM GMs awaiting AB pay + new-app GMs in the same Full queue (same rows as
      // the Full tab; a new-app Customer Paid GM only owes its extra discount).
      `SELECT (
         (SELECT coalesce(sum(${NUM("price")}), 0)
            FROM drm.webxl_verify_gm_effective v
           WHERE coalesce(webxl_pay_status, '') = 'Pending'
             AND coalesce(acc_disc_status, '') = 'Approved'
             AND coalesce(ceo_disc_status, '') = 'Approved'
             AND (webxl_behalf IS DISTINCT FROM 'Installment')
             AND ${LEGACY_GM_NOT_PAID_IN_NEW_APP})
         + (SELECT coalesce(sum(CASE WHEN ${MODERN_FULL_CUSTOMER_PAID} THEN coalesce(g.extra_discount_usd, 0)
                                     ELSE coalesce(g.amount_usd, 0) END), 0)
              FROM drm.gm_entries g
             WHERE ${MODERN_FULL_GM_WHERE})
       )::float AS usd`,
    ),
    pool.query(
      `SELECT coalesce(sum(${NUM("current_dollar_pay")}), 0)::float AS usd
         FROM legacy_archive.webxl_verify_gm_delay_amount d_req
        WHERE coalesce(cash_status, '') <> 'Customer Paid'
          AND coalesce(delay_dollar_status, '') = 'Installment'
          AND coalesce(acc_status, '') = 'Paid'
          AND coalesce(alibaba, '') = 'Pending'
          AND (ab_confirm_status IS NULL OR btrim(ab_confirm_status::text) = '')
          AND ${legacyInstallmentNotPaidInNewApp("d_req")}`,
    ),
    pool.query(
      `SELECT coalesce(sum(${NUM("d.delay_dollars")}), 0)::float AS usd
         FROM legacy_archive.webxl_verify_gm_delay_amount d
         LEFT JOIN drm.webxl_verify_gm_effective g ON d.gmid::text = g.id::text
        WHERE coalesce(d.delay_dollar_status, '') = 'Delay'
          AND coalesce(d.acc_status, '') = 'Pending'
          AND coalesce(g.acc_disc_status, '') = 'Approved'
          AND coalesce(g.ceo_disc_status, '') = 'Approved'`,
    ),
    pool.query(
      `SELECT coalesce(sum(${NUM("d.delay_pkr")}), 0)::float AS pkr
         FROM legacy_archive.webxl_verify_gm_delay_amount d
         LEFT JOIN drm.webxl_verify_gm_effective g ON d.gmid::text = g.id::text
        WHERE coalesce(d.delay_dollar_status, '') = 'Delay'
          AND coalesce(d.acc_status, '') = 'Pending'
          AND coalesce(g.acc_disc_status, '') = 'Approved'
          AND coalesce(g.ceo_disc_status, '') = 'Approved'`,
    ),
    pool.query(
      `SELECT coalesce(sum(${NUM("delay_dollars")}), 0)::float AS usd
         FROM legacy_archive.webxl_verify_gm_delay_amount
        WHERE coalesce(delay_dollar_status, '') = 'Installment'
          AND coalesce(acc_status, '') = 'Pending'`,
    ),
    pool.query(
      `SELECT coalesce(sum(${NUM("pkr_balance")}), 0)::float AS pkr
         FROM legacy_archive.webxl_recoverd_ab_payments
        WHERE coalesce(recovery_type, '') = 'Cash'`,
    ),
    pool.query(
      `SELECT coalesce(sum(${NUM("dollar_balance")}), 0)::float AS usd
         FROM legacy_archive.webxl_recoverd_ab_payments
        WHERE coalesce(recovery_type, '') = 'Dollar'`,
    ),
    pool.query(
      `SELECT coalesce(sum(${NUM("remain_amount")}), 0)::float AS pkr
         FROM legacy_archive.webxl_cheque_system
        WHERE coalesce(cheque_type, '') = 'For Dollar'
          AND coalesce(cheque_status, '') = 'used'
          AND ${between("cheque_date")}
          AND ${NUM("remain_amount")} <> 0`,
      [start, end],
    ).catch(() => ({ rows: [{ pkr: 0 }] })),
    pool.query(
      `SELECT coalesce(sum(${NUM("remain_amount")}), 0)::float AS pkr
         FROM legacy_archive.webxl_cheque_system
        WHERE coalesce(cheque_type, '') = 'Recovery'
          AND coalesce(cheque_status, '') = 'used'
          AND ${between("cheque_date")}
          AND ${NUM("remain_amount")} <> 0`,
      [start, end],
    ).catch(() => ({ rows: [{ pkr: 0 }] })),
    pool.query(
      `SELECT coalesce(sum(${NUM("remain_amount")}), 0)::float AS pkr
         FROM legacy_archive.webxl_cheque_system
        WHERE coalesce(cheque_type, '') = 'Closing'
          AND coalesce(cheque_status, '') = 'used'
          AND coalesce(closing_status, '') = 'quarter'
          AND ${between("cheque_date")}
          AND ${NUM("remain_amount")} <> 0`,
      [start, end],
    ).catch(() => ({ rows: [{ pkr: 0 }] })),
    pool.query(
      `SELECT coalesce(sum(${NUM("acc_pay_pkr")}), 0)::float AS pkr
         FROM legacy_archive.webxl_dollars_received_history
        WHERE coalesce(show_ab, '') = 'Show'
          AND ${between("acc_pay_date")}`,
      [start, end],
    ),
  ]);

  // Cash in hand (PKR): func.php dollarsystem.php formula — simplified single-query parts
  const cashParts = await pool.query(
    `SELECT
      (SELECT coalesce(sum(${NUM("amount")}), 0) FROM drm.webxl_verify_gm_effective
        WHERE coalesce(acc_pay_status, '') IN ('Cash Received', 'Online Paid')
          AND coalesce(acc_disc_status, '') = 'Approved'
          AND left(coalesce(create_date, ''), 10) >= $1 AND left(coalesce(create_date, ''), 10) <= $2
          AND (webxl_behalf IS DISTINCT FROM 'Installment' AND webxl_behalf IS DISTINCT FROM 'Delay')) AS full_pkr,
      (SELECT coalesce(sum(${NUM("current_pkr")}), 0) FROM legacy_archive.webxl_verify_gm_delay_amount
        WHERE coalesce(delay_dollar_status, '') = 'Installment' AND coalesce(acc_status, '') = 'Paid'
          AND coalesce(cash_status, '') IN ('Cash Received', 'Online Paid')
          AND left(coalesce(current_pay_date, ''), 10) >= $1 AND left(coalesce(current_pay_date, ''), 10) <= $2) AS inst_a,
      (SELECT coalesce(sum(${NUM("current_pkr")}), 0) FROM legacy_archive.webxl_verify_gm_delay_amount
        WHERE coalesce(delay_dollar_status, '') = 'Installment' AND coalesce(acc_status, '') = 'Paid'
          AND coalesce(cash_status, '') IN ('Cash Received', 'Online Paid')
          AND left(coalesce(current_pay_date, ''), 10) >= $1 AND left(coalesce(current_pay_date, ''), 10) <= $2) AS inst_b`,
    [start, end],
  );
  const cp = cashParts.rows[0] || {};
  const chequePkr =
    Number(chequeDollar.rows[0]?.pkr || 0) +
    Number(chequeRecovery.rows[0]?.pkr || 0) +
    Number(closingLq.rows[0]?.pkr || 0);
  const cashInHand = Math.round(
    Number(cp.full_pkr || 0) +
      Number(cp.inst_a || 0) +
      Number(cp.inst_b || 0) +
      chequePkr -
      Number(martiniPaidPkr.rows[0]?.pkr || 0),
  );

  const availableCash = Number(cBal.rows[0]?.usd || 0);
  return {
    availableCash,
    availableCashPkr: Number(cBal.rows[0]?.pkr || 0),
    availableLoan: Number(lBal.rows[0]?.usd || 0),
    availableLoanPkr: Number(lBal.rows[0]?.pkr || 0),
    requiredToPay: Number(reqFull.rows[0]?.usd || 0) + Number(reqPart.rows[0]?.usd || 0) + modernPartReq.amount,
    cashInHand,
    cashRecovered: Number(cashRecBottom.rows[0]?.pkr || 0),
    dollarRecovered: Number(dollarRecBottom.rows[0]?.usd || 0),
    recoveryDollarsPending: Number(dolRec.rows[0]?.usd || 0),
    recoveryCashPending: Number(cashRecLink.rows[0]?.pkr || 0),
    partialDollarsRecovery: Number(partRec.rows[0]?.usd || 0),
    periodLabel: period.label,
    periodStart: start,
    periodEnd: end,
    dollarBalance: availableCash,
  };
}

export async function computeLegacyDollarAbLiabilities(poolIn: Pool): Promise<LegacyDollarAbLiabilities> {
  // These legacy_archive filters (coalesce(col,'') = '...') get 1-row estimates, so
  // Postgres picked nested loops that rescanned the tables hundreds of times
  // (~9 s, the main reason Dollar System loaded slowly). With nested loops off on
  // this one connection the same queries return identical totals in ~0.1 s.
  const client = await poolIn.connect();
  let chain: Promise<unknown> = Promise.resolve();
  const pool = {
    query: (sql: string, params?: unknown[]) => {
      const run = chain.then(() => client.query(sql, params as any[]));
      chain = run.then(() => undefined, () => undefined);
      return run;
    },
  };
  try {
  await client.query("SET enable_nestloop = off");
  const fullMode = async (accPayStatus: string) => {
    const isCust = accPayStatus === "Customer Paid";
    const usdExpr = isCust ? NUM("v.extra_discount") : NUM("v.customer_dollars");
    const pkrExpr = isCust ? NUM("v.extra_pkr_discount") : NUM("v.amount");
    const { rows } = await pool.query(
      `SELECT count(*)::int AS c,
              coalesce(sum(${usdExpr}), 0)::float AS usd,
              coalesce(sum(${pkrExpr}), 0)::float AS pkr
         FROM drm.webxl_verify_gm_effective v
        WHERE ${FULL_LIABILITY_BASE}
          AND coalesce(v.acc_pay_status, '') = $1`,
      [accPayStatus],
    );
    return rows[0] || { c: 0, usd: 0, pkr: 0 };
  };

  const partialGmMode = async (accPayStatus: string) => {
    if (accPayStatus === "Extra Discount Paid") {
      const { rows } = await pool.query(
        `SELECT count(*)::int AS c,
                coalesce(sum(${NUM("v.extra_discount")}), 0)::float AS usd,
                coalesce(sum(${NUM("v.extra_pkr_discount")}), 0)::float AS pkr
           FROM drm.webxl_verify_gm_effective v
          WHERE ${PARTIAL_GM_LIABILITY_BASE}
            AND coalesce(v.acc_pay_status, '') IN ('Online Paid', 'Cash Received', 'Customer Paid')
            AND ${NUM("v.extra_discount")} > 0`,
      );
      return rows[0] || { c: 0, usd: 0, pkr: 0 };
    }
    const isCust = accPayStatus === "Customer Paid";
    const usdExpr = isCust ? NUM("v.extra_discount") : NUM("v.customer_dollars");
    const pkrExpr = isCust ? NUM("v.extra_pkr_discount") : NUM("v.amount");
    const { rows } = await pool.query(
      `SELECT count(*)::int AS c,
              coalesce(sum(${usdExpr}), 0)::float AS usd,
              coalesce(sum(${pkrExpr}), 0)::float AS pkr
         FROM drm.webxl_verify_gm_effective v
        WHERE ${PARTIAL_GM_LIABILITY_BASE}
          AND coalesce(v.acc_pay_status, '') = $1`,
      [accPayStatus],
    );
    return rows[0] || { c: 0, usd: 0, pkr: 0 };
  };

  let [
    fullOnline,
    fullCash,
    fullExtra,
    partialOnline,
    partialCash,
    partialExtra,
    uncOnline,
    uncCash,
    uncExtra,
    vendor,
  ] = await Promise.all([
    fullMode("Online Paid"),
    fullMode("Cash Received"),
    pool.query(
      `SELECT count(*)::int AS c,
              coalesce(sum(${NUM("extra_discount")}), 0)::float AS usd,
              coalesce(sum(${NUM("extra_pkr_discount")}), 0)::float AS pkr
         FROM drm.webxl_verify_gm_effective
        WHERE coalesce(acc_pay_status, '') IN ('Online Paid', 'Cash Received', 'Customer Paid')
          AND ${NUM("extra_discount")} > 0
          AND coalesce(acc_disc_status, '') = 'Approved'
          AND coalesce(ceo_disc_status, '') = 'Approved'
          AND coalesce(webxl_pay_status, '') = 'Pending'
          AND (webxl_behalf IS DISTINCT FROM 'Installment')`,
    ).then((r) => r.rows[0]),
    partialGmMode("Online Paid"),
    partialGmMode("Cash Received"),
    partialGmMode("Extra Discount Paid"),
    pool.query(
      `SELECT count(*)::int AS c,
              coalesce(sum(${NUM("d2.delay_dollars")}), 0)::float AS usd,
              coalesce(sum(${NUM("d2.delay_pkr")}), 0)::float AS pkr
         FROM legacy_archive.webxl_verify_gm_delay_amount d2
         INNER JOIN drm.webxl_verify_gm_effective g ON d2.gmid::text = g.id::text
        WHERE coalesce(d2.delay_dollar_status, '') = 'Installment'
          AND coalesce(d2.acc_status, '') IN ('Paid', 'Recoverd')
          AND g.id::text IN (
            SELECT d.gmid::text FROM legacy_archive.webxl_verify_gm_delay_amount d
            WHERE coalesce(d.delay_dollar_status, '') = 'Installment'
              AND coalesce(d.acc_status, '') = 'Pending'
          )
          AND coalesce(g.alibaba, '') = 'Pending'
          AND coalesce(g.webxl_behalf, '') = 'Installment'
          AND NOT coalesce(g.app_installments_received, false)
          AND coalesce(g.ceo_disc_status, '') <> 'Rejected'
          AND coalesce(g.acc_disc_status, '') NOT IN ('Rejected', 'Refund')
          AND coalesce(d2.cash_status, '') = 'Online Paid'`,
    ).then((r) => r.rows[0]),
    pool.query(
      `SELECT count(*)::int AS c,
              coalesce(sum(${NUM("d2.delay_dollars")}), 0)::float AS usd,
              coalesce(sum(${NUM("d2.delay_pkr")}), 0)::float AS pkr
         FROM legacy_archive.webxl_verify_gm_delay_amount d2
         INNER JOIN drm.webxl_verify_gm_effective g ON d2.gmid::text = g.id::text
        WHERE coalesce(d2.delay_dollar_status, '') = 'Installment'
          AND coalesce(d2.acc_status, '') IN ('Paid', 'Recoverd')
          AND g.id::text IN (
            SELECT d.gmid::text FROM legacy_archive.webxl_verify_gm_delay_amount d
            WHERE coalesce(d.delay_dollar_status, '') = 'Installment'
              AND coalesce(d.acc_status, '') = 'Pending'
          )
          AND coalesce(g.alibaba, '') = 'Pending'
          AND coalesce(g.webxl_behalf, '') = 'Installment'
          AND NOT coalesce(g.app_installments_received, false)
          AND coalesce(g.ceo_disc_status, '') <> 'Rejected'
          AND coalesce(g.acc_disc_status, '') NOT IN ('Rejected', 'Refund')
          AND coalesce(d2.cash_status, '') = 'Cash Received'`,
    ).then((r) => r.rows[0]),
    pool.query(
      `SELECT count(*)::int AS c,
              coalesce(sum(${NUM("d2.delay_dollars")}), 0)::float AS usd,
              coalesce(sum(${NUM("d2.delay_pkr")}), 0)::float AS pkr
         FROM legacy_archive.webxl_verify_gm_delay_amount d2
         INNER JOIN drm.webxl_verify_gm_effective g ON d2.gmid::text = g.id::text
        WHERE coalesce(d2.delay_dollar_status, '') = 'Installment'
          AND coalesce(d2.acc_status, '') IN ('Paid', 'Recoverd')
          AND g.id::text IN (
            SELECT d.gmid::text FROM legacy_archive.webxl_verify_gm_delay_amount d
            WHERE coalesce(d.delay_dollar_status, '') = 'Installment'
              AND coalesce(d.acc_status, '') = 'Pending'
          )
          AND coalesce(g.alibaba, '') = 'Pending'
          AND coalesce(g.webxl_behalf, '') = 'Installment'
          AND NOT coalesce(g.app_installments_received, false)
          AND coalesce(g.ceo_disc_status, '') <> 'Rejected'
          AND coalesce(g.acc_disc_status, '') NOT IN ('Rejected', 'Refund')
          AND (coalesce(d2.cash_status, '') IN ('Extra Discount Paid', 'Extra Discount'))`,
    ).then((r) => r.rows[0]),
    pool.query(
      `SELECT count(*)::int AS c,
              coalesce(sum(${NUM("dollars")}), 0)::float AS usd,
              coalesce(sum(${NUM("pkr_amount")} - ${NUM("acc_pay_pkr")}), 0)::float AS pkr
         FROM legacy_archive.webxl_dollars_received_history wdrh
        WHERE coalesce(show_ab, '') NOT IN ('Refund', 'delete')
          AND ${NUM("pkr_amount")} - ${NUM("acc_pay_pkr")} >= 1  -- under 1 PKR left = paid (paisa rounding)
          AND (
            coalesce(acc_pay_status, '') = 'Installment'
            OR acc_pay_pkr IS NULL
            OR btrim(coalesce(acc_pay_pkr::text, '')) = ''
          )`,
    ).then((r) => r.rows[0]),
  ]);

  // New-app GMs: add them to the legacy totals (the legacy queries above only see old DRM).
  const m = await modernAbLiabilities(pool);
  const add = (a: any, b: any) => ({
    c: Number(a?.c || 0) + Number(b?.c || 0),
    usd: Number(a?.usd || 0) + Number(b?.usd || 0),
    pkr: Number(a?.pkr || 0) + Number(b?.pkr || 0),
  });
  fullOnline = add(fullOnline, m.fo);
  fullCash = add(fullCash, m.fc);
  fullExtra = add(fullExtra, m.fx);
  partialOnline = add(partialOnline, m.po);
  partialCash = add(partialCash, m.pc);
  partialExtra = add(partialExtra, m.px);
  uncOnline = add(uncOnline, m.uo);
  uncCash = add(uncCash, m.uc);
  uncExtra = add(uncExtra, m.ux);

  const uncompletedCount =
    Number(uncOnline?.c || 0) + Number(uncCash?.c || 0) + Number(uncExtra?.c || 0);

  return {
    fullOnlinePaidUsd: Number(fullOnline.usd || 0),
    fullOnlinePaidPkr: Number(fullOnline.pkr || 0),
    fullCashReceivedUsd: Number(fullCash.usd || 0),
    fullCashReceivedPkr: Number(fullCash.pkr || 0),
    fullExtraDiscountUsd: Number(fullExtra?.usd || 0),
    fullExtraDiscountPkr: Number(fullExtra?.pkr || 0),
    fullOnlinePaidCount: Number(fullOnline.c || 0),
    fullCashReceivedCount: Number(fullCash.c || 0),
    partialOnlinePaidUsd: Number(partialOnline.usd || 0),
    partialOnlinePaidPkr: Number(partialOnline.pkr || 0),
    partialCashReceivedUsd: Number(partialCash.usd || 0),
    partialCashReceivedPkr: Number(partialCash.pkr || 0),
    partialInstallmentExtraDiscountUsd: Number(partialExtra.usd || 0),
    partialInstallmentExtraDiscountPkr: Number(partialExtra.pkr || 0),
    partialOnlinePaidCount: Number(partialOnline.c || 0),
    partialCashReceivedCount: Number(partialCash.c || 0),
    uncompletedPartialsCount: uncompletedCount,
    uncompletedOnlinePaidUsd: Number(uncOnline?.usd || 0),
    uncompletedOnlinePaidPkr: Number(uncOnline?.pkr || 0),
    uncompletedCashReceivedUsd: Number(uncCash?.usd || 0),
    uncompletedCashReceivedPkr: Number(uncCash?.pkr || 0),
    uncompletedExtraDiscountUsd: Number(uncExtra?.usd || 0),
    uncompletedExtraDiscountPkr: Number(uncExtra?.pkr || 0),
    vendorOutstandingUsd: Number(vendor?.usd || 0),
    vendorOutstandingPkr: Number(vendor?.pkr || 0),
    vendorOutstandingCount: Number(vendor?.c || 0),
  };
  } finally {
    await client.query("RESET enable_nestloop").catch(() => {});
    client.release();
  }
}


/**
 * AB Report -> "Dollar System" section, old func.php `Ab_report_startData` handler.
 * Rows per table section + PKR/USD totals that feed the Full Report formulas.
 *   Client Payment: verify_gm acc_disc 'Approved', DATE(create_date) in range,
 *                   acc_pay_status <> 'Customer Paid' (NULL never matched in MySQL),
 *                   webxl_behalf not Installment/Delay; $ = customer_dollars, PKR = amount.
 *     + Loan First Payment Received: delay_amount 'Delay', acc_status 'Paid',
 *       cash_status not Extra Discount Paid / Customer Paid, current_pay_date in range.
 *     + Partial Payment: same with 'Installment'.
 *   Dollar Buy (received_history show_ab 'Show', buy_date in range, PKR = acc_pay_pkr):
 *     main = cheque_id '' + acc_pay_status 'Paid'; Martini Due = cheque_id '' + acc_pay_status NULL;
 *     Cheque = cheque_id 'Cheque Dollar' + Paid; Recovery = cheque_id 'Recovery Dollar' + Paid.
 *   AliBaba Paid: verify_gm approved by Account + CEO, alibaba 'Yes', acc_pay_status <> 'Customer Paid',
 *     pay_date in range; $ = price, rate = latest webxl_dollar_pay.dollar_rate, PKR = price * rate.
 */
export async function fetchLegacyAbDollarSystem(pool: Pool, start: string, end: string) {
  const N = (c: string) =>
    `COALESCE(substring(regexp_replace(replace(${c}, ',', ''), '[.]{2,}', '.', 'g') from '-?[0-9]+(?:[.][0-9]+)?')::numeric, 0)::float8`;
  const cname = (comCol: string) =>
    `(SELECT upper(c.cname) FROM legacy_archive.webxl_company c WHERE c._source_table = 'webxl_company' AND c._legacy_pk = btrim(${comCol}))`;
  const [client, delay, buys, ab] = await Promise.all([
    pool.query(
      `SELECT 'client' AS section, left(v.create_date, 10) AS date, ${cname("v.com_id")} AS company,
              ${N("v.customer_dollars")} AS dollar, ${N("v.dollar_rate")} AS rate, ${N("v.amount")} AS received
         FROM drm.webxl_verify_gm_effective v
        WHERE btrim(v.acc_disc_status) = 'Approved'
          AND left(v.create_date, 10) BETWEEN $1 AND $2
          AND v.acc_pay_status IS NOT NULL AND btrim(v.acc_pay_status) <> 'Customer Paid'
          AND (v.webxl_behalf IS NULL OR (btrim(v.webxl_behalf) <> 'Installment' AND btrim(v.webxl_behalf) <> 'Delay'))
        ORDER BY v.create_date ASC`,
      [start, end],
    ),
    pool.query(
      `SELECT CASE WHEN btrim(d.delay_dollar_status) = 'Delay' THEN 'loan' ELSE 'partial' END AS section,
              left(d.current_pay_date, 10) AS date, ${cname("d.com_id")} AS company,
              ${N("d.current_dollar_pay")} AS dollar, ${N("d.current_dollar_rate")} AS rate, ${N("d.current_pkr")} AS received
         FROM legacy_archive.webxl_verify_gm_delay_amount d
        WHERE btrim(d.delay_dollar_status) IN ('Delay', 'Installment') AND btrim(d.acc_status) = 'Paid'
          AND d.cash_status IS NOT NULL AND btrim(d.cash_status) NOT IN ('Extra Discount Paid', 'Customer Paid')
          AND left(d.current_pay_date, 10) BETWEEN $1 AND $2
        ORDER BY d.current_pay_date ASC`,
      [start, end],
    ),
    pool.query(
      `SELECT CASE WHEN h.cheque_id = '' AND btrim(h.acc_pay_status) = 'Paid' THEN 'main'
                   WHEN h.cheque_id = '' AND h.acc_pay_status IS NULL THEN 'martiniDue'
                   WHEN btrim(h.cheque_id) = 'Cheque Dollar' THEN 'cheque'
                   ELSE 'recovery' END AS section,
              left(h.buy_date, 10) AS date, lower(h.buyer_reference_paypal_email) AS "paypalEmail",
              ${N("h.dollars")} AS dollar, ${N("h.dollar_rate")} AS rate, ${N("h.acc_pay_pkr")} AS received
         FROM legacy_archive.webxl_dollars_received_history h
        WHERE btrim(h.show_ab) = 'Show' AND left(h.buy_date, 10) BETWEEN $1 AND $2
          AND ((h.cheque_id = '' AND (btrim(h.acc_pay_status) = 'Paid' OR h.acc_pay_status IS NULL))
               OR (btrim(h.cheque_id) IN ('Cheque Dollar', 'Recovery Dollar') AND btrim(h.acc_pay_status) = 'Paid'))
        ORDER BY h.buy_date ASC`,
      [start, end],
    ),
    pool.query(
      `SELECT left(v.pay_date, 10) AS paid_date, ${cname("v.com_id")} AS company_name, v.member_id AS ab_id,
              ${N("v.price")} AS amount_usd, ${N("dp.dollar_rate")} AS rate,
              ${N("v.price")} * ${N("dp.dollar_rate")} AS amount_pkr, 'paid' AS status, 'legacy' AS source
         FROM drm.webxl_verify_gm_effective v
         LEFT JOIN LATERAL (
           SELECT p.dollar_rate FROM legacy_archive.webxl_dollar_pay p
            WHERE btrim(p.com_id) = btrim(v.com_id) AND btrim(p.gmid) = v._legacy_pk
            ORDER BY p._legacy_pk::bigint DESC LIMIT 1
         ) dp ON true
        WHERE v.acc_pay_status IS NOT NULL AND btrim(v.acc_pay_status) <> 'Customer Paid'
          AND btrim(v.acc_disc_status) = 'Approved' AND btrim(v.ceo_disc_status) = 'Approved'
          AND btrim(v.alibaba) = 'Yes' AND left(v.pay_date, 10) BETWEEN $1 AND $2
        ORDER BY v.pay_date ASC`,
      [start, end],
    ),
  ]);
  const sum = (rows: any[], f: string) => rows.reduce((s, r) => s + Number(r[f] || 0), 0);
  const clientRows = [...client.rows, ...delay.rows.filter((r: any) => r.section === "loan"), ...delay.rows.filter((r: any) => r.section === "partial")];
  const buyRows = ["main", "martiniDue", "cheque", "recovery"].flatMap((s) => buys.rows.filter((r: any) => r.section === s));
  const by = (rows: any[], s: string) => rows.filter((r: any) => r.section === s);
  return {
    clientRows,
    buyRows,
    abRows: ab.rows,
    totals: {
      clientPkr: sum(clientRows, "received"),
      clientUsd: sum(clientRows, "dollar"),
      buyPkr: sum(by(buyRows, "main"), "received"),
      buyUsd: sum(by(buyRows, "main"), "dollar"),
      buyChequePkr: sum(by(buyRows, "cheque"), "received"),
      buyChequeUsd: sum(by(buyRows, "cheque"), "dollar"),
      buyRecoveryPkr: sum(by(buyRows, "recovery"), "received"),
      buyRecoveryUsd: sum(by(buyRows, "recovery"), "dollar"),
      abPkr: sum(ab.rows, "amount_pkr"),
      abUsd: sum(ab.rows, "amount_usd"),
    },
  };
}

/** Martini Status (buyer dollar PKR liability) — matches PHP buyer_dollar_ab_show_acc_not_pay(). */
export const LEGACY_MARTINI_PENDING_WHERE = `
  coalesce(btrim(wdrh.show_ab::text), '') NOT IN ('Refund', 'delete')
  AND ${NUM("wdrh.pkr_amount")} - ${NUM("wdrh.acc_pay_pkr")} >= 1  -- under 1 PKR left = paid (paisa rounding)
  AND (
    btrim(coalesce(wdrh.acc_pay_status::text, '')) = 'Installment'
    OR wdrh.acc_pay_pkr IS NULL
  )
`;

export type LegacyMartiniRecord = {
  id: string;
  legacyHistoryId: string;
  source: "legacy";
  buyer_id: string | null;
  buyer_name: string | null;
  buyer_name_full: string | null;
  buyer_reference: string;
  paypal_email: string | null;
  cheque_id: string | null;
  buy_date: string | null;
  dollar_rate: number;
  dollar_amount: number;
  pkr_amount: number;
  paid_pkr: number;
  remaining_pkr: number;
  pay_status: string;
};

/** Legacy martini installment proof — files live on old DRM under layouts/uploads/payment_screenshots/. */
export function legacyMartiniInstallmentImageUrl(filename: string): string | null {
  const name = filename.trim();
  if (!name) return null;
  if (name.startsWith("/api/legacy-assets/")) return name;
  if (name.startsWith("http://") || name.startsWith("https://")) return name;
  if (name.startsWith("/uploads/martini-status/")) return name;
  const base = name.replace(/^.*\//, "");
  return `/api/legacy-assets/martini-installment?f=${encodeURIComponent(base)}`;
}

export function parseLegacyMartiniHistoryId(recordId: string): string | null {
  const prefix = "legacy-wdrh-";
  if (!recordId.startsWith(prefix)) return null;
  const id = recordId.slice(prefix.length).trim();
  return id || null;
}

function legacyMartiniBuyerRefFilter(buyerReference: string | undefined, params: unknown[]): string {
  if (!buyerReference || buyerReference === "all" || buyerReference === "0") return "";
  params.push(buyerReference);
  const n = params.length;
  return ` AND (
    btrim(wdb.buyer_from::text) = btrim($${n}::text)
    OR btrim(wdrh.buyer_reference::text) = btrim($${n}::text)
  )`;
}

function mapLegacyMartiniRow(row: Record<string, unknown>): LegacyMartiniRecord {
  const legacyHistoryId = String(row.legacy_history_id ?? "");
  const paidPkr = Number(row.paid_pkr ?? 0);
  const pkrAmount = Number(row.pkr_amount ?? 0);
  const rawStatus = String(row.pay_status_raw ?? "").trim();
  let payStatus = "Show";
  if (rawStatus === "Installment" || paidPkr > 0.009) payStatus = "Installment";
  else if (rawStatus) payStatus = rawStatus;

  return {
    id: `legacy-wdrh-${legacyHistoryId}`,
    legacyHistoryId,
    source: "legacy",
    buyer_id: row.buyer_main != null ? String(row.buyer_main) : null,
    buyer_name: row.buyer_name != null ? String(row.buyer_name) : null,
    buyer_name_full: row.buyer_name != null ? String(row.buyer_name) : null,
    buyer_reference: String(row.buyer_reference ?? "N/A").trim() || "N/A",
    paypal_email: row.paypal_email != null ? String(row.paypal_email) : null,
    cheque_id: row.cheque_id != null ? String(row.cheque_id) : null,
    buy_date: row.buy_date != null ? String(row.buy_date) : null,
    dollar_rate: Number(row.dollar_rate ?? 0),
    dollar_amount: Number(row.dollar_amount ?? 0),
    pkr_amount: pkrAmount,
    paid_pkr: paidPkr,
    remaining_pkr: Number(row.remaining_pkr ?? 0),
    pay_status: payStatus,
  };
}

export async function fetchLegacyMartiniPendingRecords(
  pool: Pool,
  buyerReference?: string,
): Promise<LegacyMartiniRecord[]> {
  if (!(await legacyDollarHistoryAvailable(pool))) return [];
  const params: unknown[] = [];
  const refFilter = legacyMartiniBuyerRefFilter(buyerReference, params);
  const { rows } = await pool.query(
    `SELECT
      wdrh.id::text AS legacy_history_id,
      wdrh.buyer_main,
      wu.name AS buyer_name,
      coalesce(nullif(btrim(wdb.buyer_from::text), ''), 'N/A') AS buyer_reference,
      wdrh.buyer_reference_paypal_email AS paypal_email,
      wdrh.cheque_id,
      left(coalesce(nullif(btrim(wdrh.buy_date::text), ''), wdrh.create_at::text), 10) AS buy_date,
      ${NUM("wdrh.dollar_rate")} AS dollar_rate,
      ${NUM("wdrh.dollars")} AS dollar_amount,
      ${NUM("wdrh.pkr_amount")} AS pkr_amount,
      ${NUM("wdrh.acc_pay_pkr")} AS paid_pkr,
      (${NUM("wdrh.pkr_amount")} - ${NUM("wdrh.acc_pay_pkr")}) AS remaining_pkr,
      wdrh.acc_pay_status AS pay_status_raw
    FROM legacy_archive.webxl_dollars_received_history wdrh
    LEFT JOIN legacy_archive.webxl_user wu
      ON wu.user_id::text = btrim(wdrh.buyer_main::text)
    LEFT JOIN legacy_archive.webxl_dollar_buyer wdb
      ON btrim(wdb.id::text) = btrim(wdrh.buyer_reference::text)
    WHERE ${LEGACY_MARTINI_PENDING_WHERE}
    ${refFilter}
    ORDER BY wdrh.id::bigint DESC NULLS LAST
    LIMIT 500`,
    params,
  );
  return rows.map((r) => mapLegacyMartiniRow(r));
}

export async function countLegacyMartiniPending(
  pool: Pool,
  buyerReference?: string,
): Promise<number> {
  if (!(await legacyDollarHistoryAvailable(pool))) return 0;
  const params: unknown[] = [];
  const refFilter = legacyMartiniBuyerRefFilter(buyerReference, params);
  const { rows } = await pool.query(
    `SELECT count(*)::int AS c
     FROM legacy_archive.webxl_dollars_received_history wdrh
     LEFT JOIN legacy_archive.webxl_dollar_buyer wdb
       ON btrim(wdb.id::text) = btrim(wdrh.buyer_reference::text)
     WHERE ${LEGACY_MARTINI_PENDING_WHERE}
     ${refFilter}`,
    params,
  );
  return Number(rows[0]?.c ?? 0);
}

export async function fetchLegacyMartiniBuyerReferences(pool: Pool): Promise<string[]> {
  if (!(await legacyDollarHistoryAvailable(pool))) return [];
  const { rows } = await pool.query(
    `SELECT DISTINCT coalesce(nullif(btrim(wdb.buyer_from::text), ''), 'N/A') AS buyer_reference
     FROM legacy_archive.webxl_dollars_received_history wdrh
     LEFT JOIN legacy_archive.webxl_dollar_buyer wdb
       ON btrim(wdb.id::text) = btrim(wdrh.buyer_reference::text)
     WHERE ${LEGACY_MARTINI_PENDING_WHERE}
     ORDER BY 1 ASC`,
  );
  return rows.map((r) => String(r.buyer_reference));
}

/**
 * Martini installment payments for Dollar Buying → View History (by payment date).
 * Original buy rows use buy_date; installments use installment_date (old DRM parity).
 */
export async function fetchLegacyMartiniInstallmentHistoryRows(
  pool: Pool,
  startYmd: string | null,
  endYmd: string | null,
): Promise<Record<string, unknown>[]> {
  const t = await pool.query(`
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'legacy_archive'
      AND table_name = 'webxl_dollars_received_history_installment'
    LIMIT 1
  `);
  if (!t.rows.length) return [];

  const { rows } = await pool.query(
    `SELECT
      'legacy-inst-' || i.id::text AS id,
      NULL::text AS buyer_id,
      u.name AS buyer_name,
      u.name AS buyer_name_full,
      COALESCE(NULLIF(btrim(db.buyer_from), ''), h.buyer_reference) AS buyer_reference,
      NULLIF(h.buyer_reference_paypal_email, '') AS paypal_email,
      NULL::text AS cheque_id,
      NULL::text AS payment_method,
      'Installment' AS type,
      0::numeric AS dollar_amount,
      COALESCE(
        substring(regexp_replace(replace(h.dollar_rate, ',', ''), '[.]{2,}', '.', 'g') from '-?[0-9]+(?:[.][0-9]+)?')::numeric,
        0
      ) AS dollar_rate,
      COALESCE(${NUM("i.installment_amount_pkr")}, 0) AS pkr_amount,
      left(coalesce(nullif(btrim(i.installment_date::text), ''), i.created_at::text), 10) AS date,
      coalesce(nullif(btrim(i.note), ''), 'Martini installment') AS detail,
      coalesce(nullif(btrim(i.installment_status), ''), 'Installment') AS martini,
      'legacy-installment' AS source
     FROM legacy_archive.webxl_dollars_received_history_installment i
     INNER JOIN legacy_archive.webxl_dollars_received_history h
       ON h.id::text = btrim(i.history_id::text)
     LEFT JOIN legacy_archive.webxl_user u
       ON u._source_table = 'webxl_user' AND u._legacy_pk = h.buyer_main
     LEFT JOIN legacy_archive.webxl_dollar_buyer db
       ON db._source_table = 'webxl_dollar_buyer' AND db._legacy_pk = h.buyer_reference
    WHERE ($1::text IS NULL OR left(coalesce(nullif(btrim(i.installment_date::text), ''), i.created_at::text), 10) >= $1)
      AND ($2::text IS NULL OR left(coalesce(nullif(btrim(i.installment_date::text), ''), i.created_at::text), 10) <= $2)
    ORDER BY left(coalesce(nullif(btrim(i.installment_date::text), ''), i.created_at::text), 10) DESC,
             i.id::bigint DESC NULLS LAST`,
    [startYmd, endYmd],
  );
  return rows as Record<string, unknown>[];
}

export async function fetchLegacyMartiniInstallments(pool: Pool, historyId: string) {
  const t = await pool.query(`
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'legacy_archive'
      AND table_name = 'webxl_dollars_received_history_installment'
    LIMIT 1
  `);
  if (!t.rows.length) return [];

  const { rows } = await pool.query(
    `SELECT
      id::text,
      ${NUM("installment_amount_pkr")} AS amount_pkr,
      installment_status,
      left(coalesce(nullif(btrim(installment_date::text), ''), created_at::text), 10) AS pay_date,
      note,
      image,
      created_by
    FROM legacy_archive.webxl_dollars_received_history_installment
    WHERE history_id::text = btrim($1::text)
    ORDER BY id::bigint ASC NULLS LAST`,
    [historyId],
  );

  const creators = Array.from(
    new Set(rows.map((r) => (r.created_by != null ? String(r.created_by).trim() : "")).filter(Boolean)),
  );
  let nameByLegacyUser: Record<string, string> = {};
  if (creators.length) {
    const { rows: users } = await pool.query(
      `SELECT user_id::text AS id, name
         FROM legacy_archive.webxl_user
        WHERE user_id::text = ANY($1::text[])`,
      [creators],
    );
    nameByLegacyUser = Object.fromEntries(users.map((u) => [String(u.id), String(u.name)]));
  }

  return rows.map((r) => {
    const imageRaw = r.image != null ? String(r.image).trim() : "";
    const imageUrl = imageRaw ? legacyMartiniInstallmentImageUrl(imageRaw) : null;
    const createdBy = r.created_by != null ? String(r.created_by).trim() : "";
    return {
      amountPkr: Number(r.amount_pkr ?? 0),
      status: r.installment_status != null ? String(r.installment_status) : "Installment",
      note: r.note != null ? String(r.note) : null,
      payDate: r.pay_date != null ? String(r.pay_date) : null,
      imageUrl,
      createdByUserId: createdBy || null,
      createdByName: createdBy ? nameByLegacyUser[createdBy] || createdBy : "-",
    };
  });
}

async function nextLegacyMartiniInstallmentId(
  client: import("pg").PoolClient,
): Promise<string> {
  const { rows } = await client.query(
    `SELECT coalesce(
       max(nullif(regexp_replace(coalesce(id, _legacy_pk), '[^0-9]', '', 'g'), '')::bigint),
       0
     ) + 1 AS n
     FROM legacy_archive.webxl_dollars_received_history_installment`,
  );
  return String(rows[0]?.n ?? Date.now());
}

export async function recordLegacyMartiniPayment(
  pool: Pool,
  historyId: string,
  opts: {
    amountPkr: number;
    status?: string | null;
    note?: string | null;
    payDate?: string | null;
    imageUrl?: string | null;
    createdBy: string | null;
  },
) {
  const imageName =
    opts.imageUrl != null && opts.imageUrl.trim()
      ? opts.imageUrl.replace(/^.*\//, "")
      : "";

  return withPgTransactionFromPool(pool, async (client) => {
    const { rows: mainRows } = await client.query(
      `SELECT
        buyer_reference_paypal_email,
        ${NUM("pkr_amount")} AS pkr_amount,
        ${NUM("acc_pay_pkr")} AS paid_pkr
       FROM legacy_archive.webxl_dollars_received_history
       WHERE id::text = btrim($1::text)
       FOR UPDATE`,
      [historyId],
    );
    if (!mainRows.length) throw new Error("NOT_FOUND");
    const main = mainRows[0];
    const totalPkr = Number(main.pkr_amount ?? 0);
    const currentPaid = Number(main.paid_pkr ?? 0);
    const remaining = totalPkr - currentPaid;
    // The page shows whole rupees (515,470.96 → 515471): a payment that is over the
    // remaining by less than 1 PKR is just that rounding, so settle it as the remaining.
    if (opts.amountPkr - remaining > 0.01 && opts.amountPkr - remaining < 1 && remaining > 0) {
      opts = { ...opts, amountPkr: Math.round(remaining * 100) / 100 };
    }
    if (opts.amountPkr - remaining > 0.01) {
      throw new Error(`OVER_LIMIT:${remaining}`);
    }

    const status = opts.status?.trim() || "Installment";
    const payDate = opts.payDate?.trim() || new Date().toISOString().slice(0, 10);
    const paypal = String(main.buyer_reference_paypal_email ?? "");
    const createdBy = opts.createdBy?.trim() || "system";
    const installmentId = await nextLegacyMartiniInstallmentId(client);
    const createdAt = new Date().toISOString().slice(0, 19).replace("T", " ");

    await client.query(
      `INSERT INTO legacy_archive.webxl_dollars_received_history_installment
        (_legacy_pk, _legacy_pk_column, _ingested_at, id, history_id, buyer_reference_paypal_email,
         installment_amount_pkr, installment_status, installment_date, created_at, note, image, created_by)
       VALUES ($1, 'id', now(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        installmentId,
        historyId,
        paypal,
        String(opts.amountPkr),
        status,
        payDate,
        createdAt,
        opts.note || "",
        imageName,
        createdBy,
      ],
    );

    const { rows: sumRows } = await client.query(
      `SELECT coalesce(sum(${NUM("installment_amount_pkr")}), 0)::float AS paid
       FROM legacy_archive.webxl_dollars_received_history_installment
       WHERE history_id::text = btrim($1::text)`,
      [historyId],
    );
    const newPaid = Number(sumRows[0]?.paid ?? 0);
    const newRemaining = totalPkr - newPaid;
    let finalStatus = status;
    if (newRemaining <= 0.00001) finalStatus = "Paid";
    else if (status === "Paid") finalStatus = "Installment";

    await client.query(
      `UPDATE legacy_archive.webxl_dollars_received_history
       SET acc_pay_pkr = $2,
           acc_pay_status = $3,
           acc_pay_date = $4,
           acc_user_pay_by = $5
       WHERE id::text = btrim($1::text)`,
      [historyId, String(newPaid), finalStatus, payDate, createdBy],
    );

    return {
      totalPkr,
      paidPkr: newPaid,
      remainingPkr: newRemaining,
      finalStatus,
    };
  });
}

/** Local transaction helper (avoids importing account-routes). */
async function withPgTransactionFromPool<T>(
  pool: Pool,
  fn: (client: import("pg").PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}
