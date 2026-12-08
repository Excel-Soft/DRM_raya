/**
 * Admin "Sale Report / Add Webexcels Target" — port of old DRM admin-sale-report.php
 * and its func.php helpers, run on the migrated old-DRM tables in legacy_archive
 * (webxl_verify_gm, webxl_setterget, webxl_servicepool, webxl_gmaccount, webxl_kwa,
 * webxl_ab_target, webxl_user). Formulas follow the PHP exactly:
 *
 *  New target   AdminNewSaleReportTargetByDateWaise — per user, the (first) AB-new
 *               target (setterget terget_cat 1) inside the period, users whose
 *               roleId != '54'.
 *  New done     AdminNewSaleReportTargetAchived — GMs renwal 1, acc approved,
 *               created in range, package not Kwa/Ai/Cat/Psa/Sponsor Add.
 *  New paid     …_paid — same but webxl_pay_status 'Yes' and pay_date in range.
 *  Last Q       …_paid_last_q_jump — created last quarter, paid in this range.
 *  New revenue  AdminNewSaleReportTargetAchivedRevenue — Σ price of renwal-1 GMs
 *               whose user works under a user with roleId exactly 2 / 25 / 26.
 *  Renew target AdminReNewSaleReportTarget — service-pool companies whose GM ends
 *               in the period's months × the renewal % of user 47's renewal target.
 *  Renew done   AdminReNewSaleReportTargetPerAchived — renwal-0 GMs created in range.
 *  Renew paid   …_paid_rc.   Renew revenue — Σ price of renwal-0 GMs under any user.
 *  Packages     AdminPackageSale / AdminPackageSaleOnUsed.
 *  Alibaba tab  webxl_ab_target base targets (New / Renewal % / Kwa).
 *
 * Differences from the old page, on purpose:
 *  - the Start/End date filter works (the old page ignored it and always showed the
 *    current quarter); months are the three months starting at the start date.
 *  - the renew row's first month uses the same target formula as the other two
 *    (the old page called a helper with missing arguments there, giving 0).
 *  - "Add Webexcels Target" saves to drm.sale_report_ab_targets (not the read-only
 *    legacy archive); targets are read from both.
 */
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { normalizeRole } from "../utils/role-utils";

const ALLOWED_ROLES = new Set(["admin", "super_admin", "super_hod", "hod"]);
const EXCLUDED_PACKAGES = ["Kwa", "Ai", "Cat", "Psa", "Sponsor Add"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// text column → date (old dates are text, sometimes '0000-00-00' or empty)
const D = (col: string) =>
  `(CASE WHEN ${col} ~ '^\\d{4}-\\d{2}-\\d{2}' AND ${col} NOT LIKE '0000%' THEN substr(${col}, 1, 10)::date END)`;
const T = (col: string) =>
  `(CASE WHEN ${col} ~ '^\\d{4}-\\d{2}-\\d{2}' AND ${col} NOT LIKE '0000%' THEN substr(${col}, 1, 19)::timestamp END)`;
const NUM = (col: string) => `coalesce(nullif(regexp_replace(coalesce(${col}::text, ''), '[^0-9.\\-]', '', 'g'), '')::numeric, 0)`;
const PKG_OK = `btrim(coalesce(g.package, '')) <> ALL($PKG::text[])`;

// One shared promise: the report runs many queries in parallel and concurrent
// CREATE TABLE IF NOT EXISTS calls race on the catalog.
let ensuring: Promise<void> | null = null;
function ensureTargetsTable(): Promise<void> {
  if (!ensuring) ensuring = (async () => { await pool.query(`
    CREATE TABLE IF NOT EXISTS drm.sale_report_ab_targets (
      id serial PRIMARY KEY,
      target_name text NOT NULL,
      target_type text NOT NULL,
      base_target_num numeric NOT NULL DEFAULT 0,
      jump_target_num numeric NOT NULL DEFAULT 0,
      dream_target_num numeric NOT NULL DEFAULT 0,
      target_revenue text,
      package text,
      start_date date NOT NULL,
      end_date date NOT NULL,
      detail text,
      created_by uuid,
      created_at timestamptz NOT NULL DEFAULT now()
    )`); })().catch((err) => { ensuring = null; throw err; });
  return ensuring;
}

type Range = { start: string; end: string };

function pkToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
}
function iso(y: number, m: number, d: number) {
  return new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
}
function quarterOf(dateIso: string): Range {
  const [y, m] = dateIso.split("-").map(Number);
  const q = Math.floor((m - 1) / 3);
  return { start: iso(y, q * 3, 1), end: iso(y, q * 3 + 3, 0) };
}
function monthsFrom(startIso: string): (Range & { name: string })[] {
  const [y, m] = startIso.split("-").map(Number);
  return [0, 1, 2].map((i) => {
    const d = new Date(Date.UTC(y, m - 1 + i, 1));
    return {
      name: MONTH_NAMES[d.getUTCMonth()],
      start: iso(d.getUTCFullYear(), d.getUTCMonth(), 1),
      end: iso(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
    };
  });
}
const pct = (done: number, target: number) => (target > 0 ? Math.round((done / target) * 100) : null);

async function n(sql: string, params: unknown[]): Promise<number> {
  const sqlWithPkg = sql.replace(/\$PKG/g, `$${params.length + 1}`);
  const { rows } = await pool.query(sqlWithPkg, sql.includes("$PKG") ? [...params, EXCLUDED_PACKAGES] : params);
  return Number(rows[0]?.n ?? 0);
}

// ── old func.php helpers ────────────────────────────────────────────────
const newTarget = (r: Range) => n(
  `SELECT coalesce(sum(t), 0) AS n FROM (
     SELECT DISTINCT ON (s.user_id) ${NUM("s.target_num")} AS t
       FROM legacy_archive.webxl_setterget s
       JOIN legacy_archive.webxl_user u ON u.user_id::text = s.user_id::text
      WHERE btrim(s.terget_cat) = '1' AND ${D("s.start_date")} >= $1::date AND ${D("s.end_date")} <= $2::date
        AND btrim(coalesce(u."roleId"::text, '')) <> '54'
      ORDER BY s.user_id, ${NUM("s.id")}
   ) x`, [r.start, r.end]);

const newDone = (r: Range) => n(
  `SELECT count(*) AS n FROM legacy_archive.webxl_verify_gm g
    WHERE btrim(g.renwal) = '1' AND btrim(g.acc_disc_status) = 'Approved'
      AND ${D("g.create_date")} BETWEEN $1::date AND $2::date AND ${PKG_OK}`, [r.start, r.end]);

const newPaid = (r: Range) => n(
  `SELECT count(*) AS n FROM legacy_archive.webxl_verify_gm g
    WHERE btrim(g.renwal) = '1' AND btrim(g.webxl_pay_status) = 'Yes' AND btrim(g.acc_disc_status) = 'Approved'
      AND ${D("g.pay_date")} BETWEEN $1::date AND $2::date AND ${PKG_OK}`, [r.start, r.end]);

const lastQJump = (renwal: string, lastQ: Range, r: Range) => n(
  `SELECT count(*) AS n FROM legacy_archive.webxl_verify_gm g
    WHERE btrim(g.renwal) = $5 AND ${D("g.create_date")} BETWEEN $3::date AND $4::date
      AND btrim(g.webxl_pay_status) = 'Yes' AND btrim(g.acc_disc_status) = 'Approved'
      AND ${D("g.pay_date")} BETWEEN $1::date AND $2::date AND ${PKG_OK}`, [r.start, r.end, lastQ.start, lastQ.end, renwal]);

const paidRc = (r: Range) => n(
  `SELECT count(*) AS n FROM legacy_archive.webxl_verify_gm g
    WHERE btrim(g.renwal) = '0' AND btrim(g.webxl_pay_status) = 'Yes'
      AND ${D("g.pay_date")} BETWEEN $1::date AND $2::date AND ${PKG_OK}`, [r.start, r.end]);

// create_date BETWEEN 'start' AND 'end' on a datetime: the end day itself is cut at 00:00
const newRevenue = (r: Range) => n(
  `SELECT round(coalesce(sum(${NUM("g.price")}), 0)) AS n
     FROM legacy_archive.webxl_verify_gm g
     JOIN legacy_archive.webxl_user u ON u.user_id::text = g.user_id::text
     JOIN legacy_archive.webxl_user mgr ON mgr.user_id::text = btrim(u."underWork"::text)
    -- MySQL roleId=2 on a text like '2,25' compares its leading number
    WHERE (regexp_match(btrim(mgr."roleId"::text), '^\\d+'))[1] IN ('2', '25', '26') AND btrim(g.renwal) = '1'
      AND ${T("g.create_date")} BETWEEN $1::timestamp AND $2::timestamp`, [r.start, r.end]);

const renewRevenue = (r: Range) => n(
  `SELECT round(coalesce(sum(${NUM("g.price")}), 0)) AS n
     FROM legacy_archive.webxl_verify_gm g
     JOIN legacy_archive.webxl_user u ON u.user_id::text = g.user_id::text
     JOIN legacy_archive.webxl_user mgr ON mgr.user_id::text = btrim(u."underWork"::text)
    WHERE btrim(g.renwal) = '0' AND ${T("g.create_date")} BETWEEN $1::timestamp AND $2::timestamp`, [r.start, r.end]);

const renewDone = (r: Range) => n(
  `SELECT count(*) AS n FROM legacy_archive.webxl_verify_gm g
    WHERE btrim(g.renwal) = '0' AND ${T("g.create_date")} BETWEEN $1::timestamp AND $2::timestamp
      AND EXISTS (SELECT 1 FROM legacy_archive.webxl_user u WHERE u.user_id::text = g.user_id::text)`, [r.start, r.end]);

// allUserCustomerServicePoolAccordingMontQAll: pool companies whose GM ends in the months
const poolExpiring = (r: Range) => n(
  `SELECT count(DISTINCT sp.com_id) AS n
     FROM legacy_archive.webxl_servicepool sp
    WHERE EXISTS (SELECT 1 FROM legacy_archive.webxl_gmaccount ga
                   WHERE ga.com_id::text = sp.com_id::text
                     AND ${D('ga."endData"')} BETWEEN $1::date AND $2::date
                     AND ${D('ga."LastStartDate"')} IS NOT NULL)`, [r.start, r.end]);

// userTotalECMngTeamPerformaceAbTargetRenew(47): user 47's renewal % for the current quarter
async function renewalPercentOfUser47(q: Range): Promise<number | null> {
  const { rows } = await pool.query(
    `SELECT ${NUM("s.target_num")} AS t FROM legacy_archive.webxl_setterget s
      WHERE btrim(s.terget_cat) = '2' AND s.user_id::text = '47'
        AND ${D("s.start_date")} >= $1::date AND ${D("s.end_date")} <= $2::date
      ORDER BY ${NUM("s.id")} LIMIT 1`, [q.start, q.end]);
  return rows.length ? Number(rows[0].t) : null;
}

const packageSale = (pkg: string, renwal: string, r: Range) => n(
  `SELECT count(*) AS n FROM legacy_archive.webxl_verify_gm g
    WHERE btrim(g.renwal) = $3 AND btrim(g.package) = $4 AND ${D("g.create_date")} BETWEEN $1::date AND $2::date`,
  [r.start, r.end, renwal, pkg]);

const kwaUsed = (type: string, r: Range) => n(
  `SELECT count(*) AS n FROM legacy_archive.webxl_kwa k
    WHERE btrim(k.type) = $3 AND ${T("k.create_at")} BETWEEN $1::timestamp AND $2::timestamp`, [r.start, r.end, type]);

const kwaMonth = (type: string, r: Range, get: "num" | "dollar") => n(
  get === "num"
    ? `SELECT count(*) AS n FROM legacy_archive.webxl_kwa k WHERE btrim(k.type) = $3 AND ${D("k.create_at")} BETWEEN $1::date AND $2::date`
    : `SELECT round(coalesce(sum(${NUM("k.kwa")}), 0)) AS n FROM legacy_archive.webxl_kwa k WHERE btrim(k.type) = $3 AND ${D("k.create_at")} BETWEEN $1::date AND $2::date`,
  [r.start, r.end, type]);

// webxl_ab_target(type): base target of the latest target covering the period
async function abTarget(type: string, r: Range): Promise<number> {
  await ensureTargetsTable();
  const { rows } = await pool.query(
    `SELECT base FROM (
       SELECT ${NUM("base_target_num")} AS base, ${D("start_date")} AS s, ${D("end_date")} AS e, 0 AS src, ${NUM("id")} AS id
         FROM legacy_archive.webxl_ab_target WHERE btrim(target_type) = $3
       UNION ALL
       SELECT base_target_num, start_date, end_date, 1, id FROM drm.sale_report_ab_targets WHERE target_type = $3
     ) t WHERE s <= $1::date AND e >= $2::date ORDER BY src DESC, id DESC LIMIT 1`, [r.start, r.end, type]);
  return rows.length ? Number(rows[0].base) : 0;
}

// webxl_ab_target_renewal_per: Σ over users with a renewal target this quarter of their
// pool rows whose LastExpireDate is in the period, × the Alibaba renewal %.
async function abRenewal(r: Range, q: Range) {
  const total = await n(
    `SELECT count(*) AS n
       FROM (SELECT DISTINCT s.user_id::text AS uid FROM legacy_archive.webxl_setterget s
              WHERE btrim(s.terget_cat) = '2' AND ${D("s.start_date")} >= $3::date AND ${D("s.end_date")} <= $4::date) t
       JOIN legacy_archive.webxl_servicepool sp ON sp.user_id::text = t.uid
       JOIN legacy_archive.webxl_gmaccount ga ON ga.com_id::text = sp.com_id::text
      WHERE ${D('ga."LastExpireDate"')} BETWEEN $1::date AND $2::date`, [r.start, r.end, q.start, q.end]);
  const per = await abTarget("Renewal", r);
  return { count: total, per, num: Math.round((total * per) / 100) };
}

type MonthCell = { name: string; target: number; done: number; remain: number; percent: number | null; revenue: number };
type Row = {
  type: string; target: number; targetNote?: string; done: number; paid: number; lastQ: number;
  months: MonthCell[]; remain: number; percent: number | null; revenue: number;
};

async function buildReport(range: Range, months: (Range & { name: string })[], lastQ: Range) {
  const q = quarterOf(range.start);
  const [nTarget, nDone, nPaid, nLastQ, nRevenue] = await Promise.all([
    newTarget(range), newDone(range), newPaid(range), lastQJump("1", lastQ, range), newRevenue(range),
  ]);
  const monthNew = await Promise.all(months.map(async (m) => {
    const target = Math.round(nTarget / 3);
    const [done, revenue] = await Promise.all([newDone(m), newRevenue(m)]);
    return { name: m.name, target, done, remain: target - done, percent: pct(done, target), revenue };
  }));

  const per = await renewalPercentOfUser47(q);
  const renewTargetFor = async (r: Range) => {
    const count = await poolExpiring(r);
    return { count, target: per == null ? 0 : Math.round((count * per) / 100) };
  };
  const [rTarget, rDone, rPaid, rLastQ0, rLastQ2, rRevenue] = await Promise.all([
    renewTargetFor(range), renewDone(range), paidRc(range), lastQJump("0", lastQ, range), lastQJump("2", lastQ, range), renewRevenue(range),
  ]);
  const monthRenew = await Promise.all(months.map(async (m) => {
    const [t, done, revenue] = await Promise.all([renewTargetFor(m), renewDone(m), renewRevenue(m)]);
    return { name: m.name, target: t.target, done, remain: t.target - done, percent: pct(done, t.target), revenue };
  }));

  const webexcels: Row[] = [
    { type: "New", target: nTarget, done: nDone, paid: nPaid, lastQ: nLastQ, months: monthNew,
      remain: nTarget - nDone, percent: pct(nDone, nTarget), revenue: nRevenue },
    { type: "Renew", target: rTarget.target, targetNote: `(${rTarget.count}-${per ?? 0}%)=${rTarget.target}`,
      done: rDone, paid: rPaid, lastQ: rLastQ0 + rLastQ2, months: monthRenew,
      remain: rTarget.target - rDone, percent: pct(rDone, rTarget.target), revenue: rRevenue },
  ];

  // Alibaba target tab
  const [abNew, abRen, abKwa] = await Promise.all([abTarget("New", range), abRenewal(range, q), abTarget("Kwa", range)]);
  const abMonthNew = monthNew.map((m) => {
    const target = Math.round(abNew / 3);
    return { ...m, target, remain: target - m.done, percent: pct(m.done, target) };
  });
  const abMonthRenew = await Promise.all(months.map(async (m, i) => {
    const t = await abRenewal(m, q);
    const done = monthRenew[i].done;
    return { name: m.name, target: t.num, done, remain: t.num - done, percent: pct(done, t.num), revenue: monthRenew[i].revenue };
  }));
  const kwaDone = await kwaUsed("Kwa", range);
  const abMonthKwa = await Promise.all(months.map(async (m, i) => {
    const target = Math.round(abKwa / 3);
    const done = await kwaMonth("Kwa", m, "num");
    // old page: 3rd month revenue used the renewal revenue helper
    const revenue = i === 2 ? monthRenew[i].revenue : await kwaMonth("Kwa", m, "dollar");
    return { name: m.name, target, done, remain: target - done, percent: pct(done, target), revenue };
  }));
  const alibaba: Row[] = [
    { type: "New", target: abNew, done: nDone, paid: nPaid, lastQ: nLastQ, months: abMonthNew,
      remain: abNew - nDone, percent: pct(nDone, abNew), revenue: nRevenue },
    { type: "Renew", target: abRen.num, targetNote: `(${abRen.count}-${abRen.per}%)=${abRen.num}`,
      done: rDone, paid: rPaid, lastQ: rLastQ0 + rLastQ2, months: abMonthRenew,
      remain: abRen.num - rDone, percent: pct(rDone, abRen.num), revenue: rRevenue },
    { type: "Kwa", target: abKwa, done: kwaDone, paid: rPaid, lastQ: rLastQ0 + rLastQ2, months: abMonthKwa,
      remain: abKwa - kwaDone, percent: pct(kwaDone, abKwa), revenue: await kwaMonth("Kwa", range, "dollar") },
  ];

  // Package blocks under New Sale / Renew Sale
  const pk = async (renwal: string) => {
    const [vm, basic, basicPlus, cat, ai, kwa, psa, sb] = await Promise.all([
      packageSale("Verified Supplier", renwal, range), packageSale("Basic", renwal, range), packageSale("Basic Plus", renwal, range),
      packageSale("Cat", renwal, range), packageSale("Ai", renwal, range),
      kwaUsed("Kwa", range), kwaUsed("Psa", range), kwaUsed("Sponsor Add", range),
    ]);
    return { VM: vm, Basic: basic, "Basic Plus": basicPlus, CAT: cat, AI: ai, KWA: kwa, PSA: psa, "S-B": sb };
  };
  const [newPackages, renewPackages] = await Promise.all([pk("1"), pk("0")]);

  return { webexcels, alibaba, newPackages, renewPackages };
}

function allowed(req: Request) {
  const role = normalizeRole((req.user as any)?.activeRoleId || (req.user as any)?.roleId);
  return ALLOWED_ROLES.has(role);
}

export function registerAdminSaleReportRoutes(app: Express) {
  app.get("/api/reports/admin-sale-report", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ success: false, message: "Not authenticated" });
      if (!allowed(req)) return res.status(403).json({ success: false, message: "Not allowed" });
      const isDate = (v: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(v ?? ""));
      const today = pkToday();
      const quarter = quarterOf(today);
      const custom = isDate(req.query.startDate) && isDate(req.query.endDate) && String(req.query.startDate) <= String(req.query.endDate);
      const range: Range = custom ? { start: String(req.query.startDate), end: String(req.query.endDate) } : quarter;
      const months = monthsFrom(range.start.slice(0, 8) + "01");
      // getLastQuarterDates(today): the quarter before the current one
      const [qy, qm] = quarter.start.split("-").map(Number);
      const lastQ: Range = { start: iso(qy, qm - 1 - 3, 1), end: iso(qy, qm - 1, 0) };

      const report = await buildReport(range, months, lastQ);
      const mm = (d: string) => d.slice(5, 7);
      res.json({
        success: true,
        period: { start: range.start, end: range.end, label: `${mm(range.start)} To ${mm(range.end)}`, custom, lastQ, months: months.map((m) => m.name) },
        ...report,
      });
    } catch (err) {
      console.error("Error building admin sale report", err);
      res.status(500).json({ success: false, message: "Failed to load the sale report" });
    }
  });

  // "All Department Graph". The old page drew one service series under seven
  // department titles; here each department uses its own records, month by month:
  //   Service    done = renewal GMs (renwal 0) created; target = pool companies whose
  //              GM LastExpireDate is in the month (old formula)
  //   Sales      done = new GMs (renwal 1, accounts-approved, excl. Kwa/Ai/Cat/Psa/
  //              Sponsor Add); target = the quarter's AB-new target ÷ 3 (Sale Report)
  //   D&D, P&P   done = department projects whose latest task assignment ended that
  //              month; target = department projects received that month
  //   IT         done = IT (domain / hosting) orders received — no target recorded
  //   Lead       done = leads distributed (webxl_leads) — no target recorded
  //   Marketing  done = social media posts (old + new) — no target recorded
  // Default months: April this year → March next year (old page).
  app.get("/api/reports/all-graph", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ success: false, message: "Not authenticated" });
      if (!allowed(req)) return res.status(403).json({ success: false, message: "Not allowed" });
      const isDate = (v: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(v ?? ""));
      let first: Date;
      let count: number;
      if (isDate(req.query.startDate) && isDate(req.query.endDate) && String(req.query.startDate) <= String(req.query.endDate)) {
        const [sy, sm] = String(req.query.startDate).split("-").map(Number);
        const [ey, em] = String(req.query.endDate).split("-").map(Number);
        first = new Date(Date.UTC(sy, sm - 1, 1));
        count = Math.min(36, (ey - sy) * 12 + (em - sm) + 1);
      } else {
        const y = Number(pkToday().slice(0, 4));
        first = new Date(Date.UTC(y, 3, 1)); // Apr
        count = 12;
      }
      const months = Array.from({ length: count }, (_, i) => {
        const d = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + i, 1));
        return {
          key: iso(d.getUTCFullYear(), d.getUTCMonth(), 1).slice(0, 7),
          label: `${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCFullYear()}`,
          start: iso(d.getUTCFullYear(), d.getUTCMonth(), 1),
          end: iso(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
        };
      });
      const rStart = months[0].start;
      const rEnd = months[months.length - 1].end;

      // month key → count helper
      const byMonth = async (sql: string, extra: unknown[] = []) => {
        const { rows } = await pool.query(sql, [rStart, rEnd, ...extra]);
        return new Map<string, number>(rows.map((r: any) => [String(r.m), Number(r.n)]));
      };
      // The planner under-estimates the CTE joins (1 row) and picks a nested loop
      // over ~12k × 13k rows (~20 s); hash joins take well under a second.
      const byDeptMonth = async (sql: string) => {
        const client = await pool.connect();
        let rows: any[];
        try {
          await client.query("BEGIN");
          await client.query("SET LOCAL enable_nestloop = off");
          rows = (await client.query(sql, [rStart, rEnd])).rows;
          await client.query("COMMIT");
        } catch (e) {
          await client.query("ROLLBACK").catch(() => {});
          throw e;
        } finally {
          client.release();
        }
        const out = new Map<string, Map<string, number>>();
        for (const r of rows as any[]) {
          if (!out.has(r.dept)) out.set(r.dept, new Map());
          out.get(r.dept)!.set(String(r.m), Number(r.n));
        }
        return out;
      };

      const LATEST_ASSIGN = `
        WITH la AS MATERIALIZED (
          SELECT DISTINCT ON (trim(a.pro_id)) trim(a.pro_id) AS pro_id,
                 lower(trim(coalesce(a.stauts, ''))) AS st,
                 ${T("trim(a.last_update)")} AS lu
            FROM legacy_archive.webxl_task_assign a
           WHERE trim(coalesce(a.pro_id, '')) <> ''
           ORDER BY trim(a.pro_id), ${T("trim(a.last_update)")} DESC NULLS LAST
        ),
        pm AS MATERIALIZED (
          SELECT m.modern_id, trim(cp.pro_id) AS pro_id
            FROM migration_meta.migration_legacy_ids m
            -- _source_table lets the (_source_table, _legacy_pk) index be used
            JOIN legacy_archive.webxl_create_project cp ON cp._source_table = 'webxl_create_project' AND cp._legacy_pk = m.legacy_id
           WHERE m.modern_table = 'projects' AND m.legacy_table = 'webxl_create_project'
        )`;

      const [svcDone, svcTarget, salesDone, projDone, projIn, leads, socialOld, socialNew] = await Promise.all([
        byMonth(`SELECT to_char(${D("g.create_date")}, 'YYYY-MM') AS m, count(*) AS n
                   FROM legacy_archive.webxl_verify_gm g
                  WHERE btrim(g.renwal) = '0' AND ${D("g.create_date")} BETWEEN $1::date AND $2::date GROUP BY 1`),
        byMonth(`SELECT to_char(x.d, 'YYYY-MM') AS m, count(DISTINCT x.com_id) AS n FROM (
                   SELECT sp.com_id, ${D('ga."LastExpireDate"')} AS d
                     FROM legacy_archive.webxl_servicepool sp
                     JOIN legacy_archive.webxl_gmaccount ga ON ga.com_id::text = sp.com_id::text
                    WHERE ${D('ga."LastStartDate"')} IS NOT NULL AND ga."startData" IS NOT NULL
                 ) x WHERE x.d BETWEEN $1::date AND $2::date GROUP BY 1`),
        byMonth(`SELECT to_char(${D("g.create_date")}, 'YYYY-MM') AS m, count(*) AS n
                   FROM legacy_archive.webxl_verify_gm g
                  WHERE btrim(g.renwal) = '1' AND btrim(g.acc_disc_status) = 'Approved'
                    AND btrim(coalesce(g.package, '')) <> ALL($3::text[])
                    AND ${D("g.create_date")} BETWEEN $1::date AND $2::date GROUP BY 1`, [EXCLUDED_PACKAGES]),
        byDeptMonth(`${LATEST_ASSIGN}
                   SELECT p.department_type AS dept, to_char(la.lu, 'YYYY-MM') AS m, count(*) AS n
                     FROM pm
                     JOIN la ON la.pro_id = pm.pro_id
                     -- join on the primary key so the planner uses an index lookup
                     JOIN drm.projects p ON p.id = pm.modern_id::uuid
                    WHERE NOT coalesce(p.is_deleted, false)
                      AND p.department_type IN ('DND', 'PRODUCT_POSTING')
                      AND la.st IN ('end', 'completed', 'done', 'finish', 'finished', 'closed')
                      AND la.lu::date BETWEEN $1::date AND $2::date
                    GROUP BY 1, 2`),
        byDeptMonth(`SELECT p.department_type AS dept, to_char(p.created_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM') AS m, count(*) AS n
                       FROM drm.projects p
                      WHERE NOT coalesce(p.is_deleted, false)
                        AND p.department_type IN ('DND', 'PRODUCT_POSTING', 'IT')
                        AND (p.created_at AT TIME ZONE 'Asia/Karachi')::date BETWEEN $1::date AND $2::date
                      GROUP BY 1, 2`),
        byMonth(`SELECT substr(create_date, 1, 7) AS m, count(*) AS n FROM legacy_archive.webxl_leads
                  WHERE create_date ~ '^\\d{4}-\\d{2}-\\d{2}' AND substr(create_date, 1, 10) BETWEEN $1::date::text AND $2::date::text
                  GROUP BY 1`),
        byMonth(`SELECT substr(create_at, 1, 7) AS m, count(*) AS n FROM legacy_archive.webxl_social_account_post
                  WHERE create_at ~ '^\\d{4}-\\d{2}-\\d{2}' AND substr(create_at, 1, 10) BETWEEN $1::date::text AND $2::date::text
                  GROUP BY 1`),
        byMonth(`SELECT m, sum(n)::int AS n FROM (
                   SELECT to_char(created_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM') AS m, count(*) AS n
                     FROM drm.social_account_posts
                    WHERE (created_at AT TIME ZONE 'Asia/Karachi')::date BETWEEN $1::date AND $2::date GROUP BY 1
                   UNION ALL
                   SELECT to_char(coalesce(published_at, created_at) AT TIME ZONE 'Asia/Karachi', 'YYYY-MM'), count(*)
                     FROM drm.social_media_posts
                    WHERE deleted_at IS NULL AND (coalesce(published_at, created_at) AT TIME ZONE 'Asia/Karachi')::date BETWEEN $1::date AND $2::date GROUP BY 1
                 ) x GROUP BY m`),
      ]);

      // Sales target per month = that quarter's AB-new target ÷ 3
      const quarterTargets = new Map<string, number>();
      for (const m of months) {
        const q = quarterOf(m.start);
        if (!quarterTargets.has(q.start)) quarterTargets.set(q.start, await newTarget(q));
      }

      const series = (done: Map<string, number>, target?: (key: string, start: string) => number) =>
        months.map((m) => {
          const d = done.get(m.key) ?? 0;
          const t = target ? target(m.key, m.start) : null;
          return { month: m.label, done: d, target: t, percent: t && t > 0 ? Math.round((d / t) * 100) : null };
        });
      const empty = new Map<string, number>();
      const social = new Map<string, number>(socialOld);
      for (const [k, v] of socialNew) social.set(k, (social.get(k) ?? 0) + v);

      const departments = [
        { key: "service", name: "Service Department", doneLabel: "Renewals done", targetLabel: "Renewal target",
          description: "Renewals done vs. renewal target (pool accounts expiring that month)",
          data: series(svcDone, (k) => svcTarget.get(k) ?? 0) },
        { key: "sales", name: "Sales Department", doneLabel: "New sales", targetLabel: "New-sale target",
          description: "New GM sales (accounts approved) vs. the quarter's AB-new target ÷ 3",
          data: series(salesDone, (_k, start) => Math.round((quarterTargets.get(quarterOf(start).start) ?? 0) / 3)) },
        { key: "dnd", name: "D&D Department", doneLabel: "Projects completed", targetLabel: "Projects received",
          description: "D&D projects completed vs. projects received that month",
          data: series(projDone.get("DND") ?? empty, (k) => projIn.get("DND")?.get(k) ?? 0) },
        { key: "pp", name: "P&P Department", doneLabel: "Projects completed", targetLabel: "Projects received",
          description: "Product posting projects completed vs. projects received that month",
          data: series(projDone.get("PRODUCT_POSTING") ?? empty, (k) => projIn.get("PRODUCT_POSTING")?.get(k) ?? 0) },
        { key: "it", name: "IT Department", doneLabel: "Orders received", targetLabel: null,
          description: "Domain / hosting orders received — no IT target is recorded",
          data: series(projIn.get("IT") ?? empty) },
        { key: "lead", name: "Lead Department", doneLabel: "Leads distributed", targetLabel: null,
          description: "Leads distributed to the sales team — no lead target is recorded",
          data: series(leads) },
        { key: "marketing", name: "Marketing Department", doneLabel: "Social posts", targetLabel: null,
          description: "Social media posts published — no marketing target is recorded",
          data: series(social) },
      ];

      res.json({ success: true, data: departments[0].data, departments });
    } catch (err) {
      console.error("Error building all graph", err);
      res.status(500).json({ success: false, message: "Failed to load the graph" });
    }
  });

  // "Add Webexcels Target" (old taget_name_alibaba handler): one target per type per period.
  app.post("/api/reports/admin-sale-report/targets", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ success: false, message: "Not authenticated" });
      if (!allowed(req)) return res.status(403).json({ success: false, message: "Not allowed" });
      await ensureTargetsTable();
      const b = req.body ?? {};
      const type = String(b.targetType ?? "");
      if (!["New", "Renewal", "Expire", "Kwa"].includes(type)) {
        return res.status(400).json({ success: false, message: "Choose a target type" });
      }
      const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
      const quarter = quarterOf(pkToday());
      const start = /^\d{4}-\d{2}-\d{2}$/.test(String(b.startDate ?? "")) ? String(b.startDate) : quarter.start;
      const end = /^\d{4}-\d{2}-\d{2}$/.test(String(b.endDate ?? "")) ? String(b.endDate) : quarter.end;
      const revenue = String(b.targetRevenue ?? "").trim();
      if (!revenue) return res.status(400).json({ success: false, message: "Target revenue is required" });

      const exists = await pool.query(
        `SELECT 1 FROM drm.sale_report_ab_targets WHERE target_type = $1 AND start_date = $2::date AND end_date = $3::date
         UNION ALL
         SELECT 1 FROM legacy_archive.webxl_ab_target WHERE btrim(target_type) = $1 AND start_date = $2 AND end_date = $3
         LIMIT 1`, [type, start, end]);
      if (exists.rowCount) return res.status(409).json({ success: false, message: "Target already added in Drm" });

      await pool.query(
        `INSERT INTO drm.sale_report_ab_targets
           (target_name, target_type, base_target_num, jump_target_num, dream_target_num, target_revenue, package, start_date, end_date, detail, created_by)
         VALUES ($1, $1, $2, $3, $4, $5, $6, $7::date, $8::date, $9, $10::uuid)`,
        [type, num(b.baseTarget), num(b.jumpTarget), num(b.dreamTarget), revenue, b.package ? String(b.package) : null, start, end,
          b.detail ? String(b.detail) : null, (req.user as any).userId]);
      res.json({ success: true, message: "Target added successfully" });
    } catch (err) {
      console.error("Error adding sale report target", err);
      res.status(500).json({ success: false, message: "Failed to add target" });
    }
  });
}
