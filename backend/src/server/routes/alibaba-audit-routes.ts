import type { Express, Request, Response } from "express";
import multer from "multer";
import * as XLSX from "xlsx";
import { pool } from "../db";
import { guard, plLocation, plKpiBuilderRef } from "./audit-report-routes";

/**
 * Audit Reports → Alibaba Audit Report.
 *
 * Alibaba sends a commission statement (xlsx) per channel and period (month, quarter or
 * year): a "Summary commission" sheet plus one sheet per commission type. Each upload is
 * stored row by row, then compared with our records:
 *   - contract rows (Contract_ID = our GM order_id, matched on the part before "_")
 *     → matched / not in DRM / receipt vs our expected (package price - Alibaba discount)
 *     / Alibaba's sales name vs our sales person;
 *   - our approved GMs of the period that no uploaded statement pays yet;
 *   - office P/L: Alibaba commission (USD x the upload's dollar rate) against the cost of
 *     the office's sales team from the Profit & Loss KPI report for the same months;
 *   - suggestions built from those figures.
 * Office: an upload is either channel-wide ("All") — each row then goes to the office of
 * the person it is credited to — or for one office, which takes every row.
 */

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

type Category =
  | "ggs_common" | "ggs_grading" | "kwa_consumption" | "kwa_topup" | "special_incentive"
  | "fy24" | "ice" | "bonus_new_renew" | "quarterly_achievement";

/** Sheet → category. Matched on the sheet name without spaces / punctuation. */
const SHEETS: { key: Category; label: string; match: RegExp; summaryCol: RegExp }[] = [
  { key: "ggs_common", label: "GGS Common", match: /^ggscommon/, summaryCol: /^ggs_?common/i },
  { key: "ggs_grading", label: "GGS Grading", match: /^ggsgrading/, summaryCol: /^ggs_?grading/i },
  { key: "kwa_consumption", label: "KWA Consumption (P4P)", match: /^kwaconsumption/, summaryCol: /^kwa_?consumption/i },
  { key: "kwa_topup", label: "KWA Top-up", match: /^kwatop/, summaryCol: /^kwa\s*top/i },
  { key: "special_incentive", label: "Special Incentive", match: /^ggsspecial/, summaryCol: /special/i },
  { key: "fy24", label: "FY24", match: /^fy24/, summaryCol: /^fy24/i },
  { key: "ice", label: "ICE Project", match: /^ggsice/, summaryCol: /ice/i },
  { key: "bonus_new_renew", label: "Bonus New Sign & Renew", match: /^ggsbonus/, summaryCol: /bonus/i },
  { key: "quarterly_achievement", label: "Quarterly Achievement", match: /^ggsqua/, summaryCol: /qua[rt]/i },
];
const CAT_LABEL = new Map(SHEETS.map((s) => [s.key, s.label]));
/** Contract-level categories (one Contract_ID per row, payable per sale). */
const CONTRACT_CATS = new Set<Category>(["ggs_common", "ggs_grading", "kwa_topup", "fy24", "ice", "bonus_new_renew", "quarterly_achievement"]);

const OFFICES = ["Sialkot", "DHA Raya", "Lahore Gulberg", "Wazirabad", "Gujranwala"];

let ready: Promise<void> | null = null;
function ensureTables() {
  if (!ready) {
    ready = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS drm.alibaba_commission_uploads (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          period_type text NOT NULL DEFAULT 'month',
          period_start date NOT NULL,
          period_end date NOT NULL,
          period_label text,
          office text NOT NULL DEFAULT 'All',
          channel_no text, channel_name text, file_name text,
          summary jsonb, dollar_rate numeric, row_count int,
          uploaded_by uuid, uploaded_at timestamptz NOT NULL DEFAULT now()
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS drm.alibaba_commission_rows (
          id bigserial PRIMARY KEY,
          upload_id uuid NOT NULL REFERENCES drm.alibaba_commission_uploads(id) ON DELETE CASCADE,
          category text NOT NULL,
          contract_id text, member_id text, company_name text,
          receipt_amount numeric, commission numeric, rate numeric,
          product_item text, renew_type text, payment_date date,
          sales_name text, sales_login text, remark text, event_item text,
          raw jsonb
        )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_ali_comm_rows_upload ON drm.alibaba_commission_rows(upload_id)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_ali_comm_rows_contract ON drm.alibaba_commission_rows(split_part(contract_id, '_', 1))`);
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

// ── helpers ─────────────────────────────────────────────────────────────
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(String(v).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string | null => {
  const s = v === null || v === undefined ? "" : String(v).trim();
  return s ? s : null;
};
const dateOf = (v: unknown): string | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? ""));
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};
const round2 = (n: number) => Math.round(n * 100) / 100;
const normSheet = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const pick = (row: Record<string, unknown>, ...re: RegExp[]) => {
  for (const r of re) for (const k of Object.keys(row)) if (r.test(k.trim())) return row[k];
  return null;
};
const monthStart = (ym: string) => `${ym}-01`;
const monthEnd = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m, 0));
  return d.toISOString().slice(0, 10);
};
const addMonths = (ym: string, n: number) => {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};

/** Chinese product words in Alibaba's item names, for display. */
export function translateItem(item: string | null): string {
  if (!item) return "";
  return item
    .replace(/续签/g, "Renew").replace(/新签/g, "New")
    .replace(/金品会员/g, "Gold Supplier (Verified) Member").replace(/金品认证/g, "Verified Certification")
    .replace(/会广通/g, "HuiGuangTong").replace(/P4P消耗/g, "P4P Consumption");
}

/** Name → comparable tokens ("Muhammad", "M." and other fillers dropped). */
function nameTokens(v: string | null | undefined): string[] {
  return String(v ?? "")
    .toLowerCase()
    .replace(/[^a-z\s.]/g, " ")
    .replace(/\./g, " ")
    .split(/\s+/)
    .filter((t) => t && !["muhammad", "muhammed", "mohammad", "mohammed", "m", "md", "mr", "ms", "syed", "hafiz", "rana", "ch", "malik"].includes(t));
}
function lev(a: string, b: string): number {
  if (a === b) return 0;
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}
/** Same person? First names equal (one typo allowed: Ruhina / Rohina), or all tokens equal. */
function sameName(a: string | null | undefined, b: string | null | undefined): boolean {
  const ta = nameTokens(a), tb = nameTokens(b);
  if (!ta.length || !tb.length) return false;
  if (ta.join(" ") === tb.join(" ") || ta.join("") === tb.join("")) return true;
  const fa = ta[0], fb = tb[0];
  if (fa === fb || (fa.length >= 4 && fb.length >= 4 && lev(fa, fb) <= 1)) return true;
  // "M.salman" style: one side has a single token equal to any token of the other.
  if ((ta.length === 1 && tb.includes(ta[0])) || (tb.length === 1 && ta.includes(tb[0]))) return true;
  return false;
}

/** Strict: the same person for sure (used to map an Alibaba sales name to a user). */
function strictName(a: string | null | undefined, b: string | null | undefined): boolean {
  const ta = nameTokens(a), tb = nameTokens(b);
  if (!ta.length || !tb.length) return false;
  if (ta.join("") === tb.join("")) return true;
  if (ta.length !== tb.length) return false;
  return ta.every((t, i) => t === tb[i] || (t.length >= 4 && tb[i].length >= 4 && lev(t, tb[i]) <= 1));
}

// ── parsing ─────────────────────────────────────────────────────────────
type ParsedRow = {
  category: Category; contract_id: string | null; member_id: string | null; company_name: string | null;
  receipt_amount: number | null; commission: number; rate: number | null; product_item: string | null;
  renew_type: string | null; payment_date: string | null; sales_name: string | null; sales_login: string | null;
  remark: string | null; event_item: string | null; raw: Record<string, unknown>;
};
function parseWorkbook(buf: Buffer) {
  const wb = XLSX.read(buf, { type: "buffer" });
  const summarySheet = wb.SheetNames.find((n) => /summary/i.test(n));
  let summary: Record<string, unknown> | null = null;
  if (summarySheet) {
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[summarySheet], { defval: null });
    summary = rows.find((r) => r && Object.values(r).some((v) => v !== null && v !== "")) || null;
  }
  const rows: ParsedRow[] = [];
  const found: string[] = [];
  for (const name of wb.SheetNames) {
    if (name === summarySheet) continue;
    const def = SHEETS.find((s) => s.match.test(normSheet(name)));
    if (!def) continue;
    found.push(def.key);
    const data = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[name], { defval: null, raw: true });
    for (const r of data) {
      // "Commissioni" (GGS common) / "Commission"; never "Commission rate …".
      const commission = num(pick(r, /^commissioni?$/i));
      if (commission === null) continue; // blank filler rows
      let contract = str(pick(r, /^contract_?id$/i));
      const remark = str(pick(r, /^remark$/i));
      if (!contract && remark && /^P\d{10,}_\d+$/.test(remark)) contract = remark; // special incentive: contract in Remark
      rows.push({
        category: def.key,
        contract_id: contract,
        member_id: str(pick(r, /^member_?id$/i)),
        company_name: str(pick(r, /^company name$/i)),
        receipt_amount: num(pick(r, /^receipt amount$/i, /^cash amount$/i)),
        commission,
        rate: num(pick(r, /^commission rate for 1st year$/i, /^commission rate$/i)),
        product_item: str(pick(r, /^product item$/i)),
        renew_type: str(pick(r, /^renew type$/i)),
        payment_date: dateOf(pick(r, /^payment date$/i, /^cash date$/i)),
        sales_name: str(pick(r, /^sales_?name$/i)),
        sales_login: str(pick(r, /^sales_?login id$/i)),
        remark,
        event_item: str(pick(r, /^event item$/i)),
        raw: r,
      });
    }
  }
  return { summary, rows, found };
}

/** Summary sheet → { total, byCategory } (USD), for the integrity check. */
function summaryTotals(summary: Record<string, unknown> | null) {
  if (!summary) return null;
  const byCategory: Record<string, number> = {};
  for (const s of SHEETS) {
    const k = Object.keys(summary).find((h) => s.summaryCol.test(h.trim()));
    if (k) byCategory[s.key] = num(summary[k]) ?? 0;
  }
  const totalKey = Object.keys(summary).find((h) => /^total commission$/i.test(h.trim()));
  return { total: totalKey ? num(summary[totalKey]) ?? 0 : null, byCategory };
}

export type UploadInput = {
  buffer: Buffer; fileName: string; userId: string;
  periodType?: string; periodStart?: string; office?: string; dollarRate?: unknown; replace?: unknown;
};
/** Store one Alibaba statement. Returns the HTTP status and body for the route. */
export async function saveUpload(input: UploadInput): Promise<{ status: number; body: any }> {
  const fail = (status: number, body: any) => ({ status, body });
    {
      await ensureTables();
      const parsed = parseWorkbook(input.buffer);
      if (!parsed.found.length) {
        return fail(400, { error: "This is not an Alibaba commission statement: none of its sheets (GGS_common commission, KWA consumption commission, …) were found." });
      }
      const periodType = ["month", "quarter", "year"].includes(String(input.periodType)) ? String(input.periodType) : "month";
      // Start month: the form's, else the statement's own "Commission period" (YYYY-MM).
      const filePeriod = String(parsed.summary?.["Commission period"] ?? "").trim();
      let startYm = /^\d{4}-\d{2}$/.test(String(input.periodStart || "")) ? String(input.periodStart) : "";
      if (!startYm && /^\d{4}-\d{2}/.test(filePeriod)) startYm = filePeriod.slice(0, 7);
      if (!startYm) return fail(400, { error: "Choose the statement's month." });
      const months = periodType === "year" ? 12 : periodType === "quarter" ? 3 : 1;
      const endYm = addMonths(startYm, months - 1);
      const office = OFFICES.includes(String(input.office)) ? String(input.office) : "All";
      const label = periodType === "month" ? startYm : `${startYm} to ${endYm}`;

      // Dollar rate: the form's, else the average GM dollar rate of those months, else 280.
      let rate = num(input.dollarRate);
      if (!rate || rate <= 0) {
        const r = await pool.query(
          `SELECT avg(nullif(dollar_rate, 0))::float8 AS r FROM drm.gm_entries
            WHERE coalesce(is_deleted, false) = false AND created_at >= $1::date AND created_at < $2::date + 1`,
          [monthStart(startYm), monthEnd(endYm)],
        );
        rate = r.rows[0]?.r ? round2(Number(r.rows[0].r)) : 280;
      }

      const dup = await pool.query(
        `SELECT id FROM drm.alibaba_commission_uploads WHERE office = $1 AND period_start = $2::date AND period_end = $3::date`,
        [office, monthStart(startYm), monthEnd(endYm)],
      );
      if (dup.rows.length && String(input.replace) !== "true") {
        return fail(409, { error: `A statement for ${office === "All" ? "all offices" : office}, ${label} is already uploaded. Replace it?`, code: "DUPLICATE" });
      }

      const channelNo = str(parsed.summary?.["Channel_no"]);
      const channelName = str(parsed.summary?.["Channel_name"]);
      const client = await pool.connect();
      let uploadId = "";
      try {
        await client.query("BEGIN");
        if (dup.rows.length) await client.query(`DELETE FROM drm.alibaba_commission_uploads WHERE id = ANY($1::uuid[])`, [dup.rows.map((r) => r.id)]);
        const ins = await client.query(
          `INSERT INTO drm.alibaba_commission_uploads
             (period_type, period_start, period_end, period_label, office, channel_no, channel_name, file_name, summary, dollar_rate, row_count, uploaded_by)
           VALUES ($1, $2::date, $3::date, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
          [periodType, monthStart(startYm), monthEnd(endYm), label, office, channelNo, channelName, input.fileName,
           parsed.summary ? JSON.stringify(parsed.summary) : null, rate, parsed.rows.length, input.userId],
        );
        uploadId = ins.rows[0].id;
        for (let i = 0; i < parsed.rows.length; i += 500) {
          const chunk = parsed.rows.slice(i, i + 500);
          await client.query(
            `INSERT INTO drm.alibaba_commission_rows
               (upload_id, category, contract_id, member_id, company_name, receipt_amount, commission, rate, product_item,
                renew_type, payment_date, sales_name, sales_login, remark, event_item, raw)
             SELECT $1, x.category, x.contract_id, x.member_id, x.company_name, x.receipt_amount, x.commission, x.rate,
                    x.product_item, x.renew_type, x.payment_date, x.sales_name, x.sales_login, x.remark, x.event_item, x.raw
               FROM jsonb_to_recordset($2::jsonb) AS x(
                 category text, contract_id text, member_id text, company_name text, receipt_amount numeric,
                 commission numeric, rate numeric, product_item text, renew_type text, payment_date date,
                 sales_name text, sales_login text, remark text, event_item text, raw jsonb)`,
            [uploadId, JSON.stringify(chunk)],
          );
        }
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
      const total = parsed.rows.reduce((t, r) => t + r.commission, 0);
      const st = summaryTotals(parsed.summary);
      return { status: 200, body: {
        success: true, id: uploadId, period: label, office, rows: parsed.rows.length, dollarRate: rate,
        commission: round2(total), summaryTotal: st?.total ?? null,
        matchesSummary: st?.total == null ? null : Math.abs(st.total - total) < 1,
      } };
    }
}

/** The whole report for months [from, to] (YYYY-MM) and one office or "All". Throws on failure. */
export async function buildAlibabaReport(from: string, to: string, officeParam: string): Promise<any> {
    const officeFilter = OFFICES.includes(officeParam) ? officeParam : "All";
    const start = monthStart(from), end = monthEnd(to);
    {
      await ensureTables();
      const client = await pool.connect();
      let ups: any, rowsRes: any, gmRes: any, userRes: any, locRes: any, allContracts: any;
      try {
        await client.query("BEGIN READ ONLY");
        await client.query("SET LOCAL statement_timeout = '30s'");
        ups = await client.query(
          `SELECT id, period_type, period_start::text, period_end::text, period_label, office, dollar_rate::float8 AS rate, summary, file_name
             FROM drm.alibaba_commission_uploads
            WHERE period_start >= $1::date AND period_end <= $2::date
            ORDER BY period_start, office`,
          [start, end],
        );
        const ids = ups.rows.map((u: any) => u.id);
        rowsRes = await client.query(
          `SELECT id, upload_id, category, contract_id, member_id, company_name, receipt_amount::float8, commission::float8,
                  rate::float8, product_item, renew_type, payment_date::text, sales_name, sales_login, remark, event_item,
                  raw->>'Renew type for 1st year' AS year_type
             FROM drm.alibaba_commission_rows WHERE upload_id = ANY($1::uuid[])`,
          [ids],
        );
        // GMs: every GM whose order the statements mention, plus the period's own GMs.
        const bases = Array.from(new Set(rowsRes.rows.map((r: any) => String(r.contract_id || "").split("_")[0]).filter(Boolean)));
        const members = Array.from(new Set(rowsRes.rows.filter((r: any) => !r.contract_id && r.member_id).map((r: any) => String(r.member_id).toLowerCase())));
        gmRes = await client.query(
          `SELECT g.id::text, g.drm_id, g.order_id, split_part(g.order_id, '_', 1) AS base, lower(g.member_id) AS member,
                  g.company_name, g.package_type, g.entry_type, g.status::text AS status,
                  coalesce(g.package_price_usd, 0)::float8 AS package_usd, coalesce(g.alibaba_discount_usd, 0)::float8 AS ab_disc,
                  coalesce(g.amount_usd, 0)::float8 AS amount_usd, coalesce(g.extra_discount_usd, 0)::float8 AS extra_usd,
                  g.created_at::date::text AS created, g.sales_person_id::text AS sp_id, g.sales_person_name AS sp_name,
                  (g.created_at >= $3::date AND g.created_at < $4::date + 1) AS in_period
             FROM drm.gm_entries g
            WHERE coalesce(g.is_deleted, false) = false
              AND (split_part(g.order_id, '_', 1) = ANY($1::text[])
                   OR lower(g.member_id) = ANY($2::text[])
                   OR (g.created_at >= $3::date AND g.created_at < $4::date + 1))`,
          [bases, members, start, end],
        );
        userRes = await client.query(
          `SELECT id::text, full_name, username, btrim(attendance_id) AS att, branch, is_active FROM drm.users`,
        );
        locRes = await client.query(`SELECT attendance_id, location FROM drm.audit_report_employee_locations`);
        // Every contract in any upload (to tell "not paid yet" GMs from paid-in-another-period ones).
        allContracts = await client.query(
          `SELECT DISTINCT split_part(contract_id, '_', 1) AS base FROM drm.alibaba_commission_rows WHERE contract_id IS NOT NULL`,
        );
        await client.query("COMMIT");
      } finally {
        client.release();
      }

      const uploads = ups.rows as any[];
      const uploadById = new Map(uploads.map((u) => [u.id, u]));
      const users = userRes.rows as any[];
      const userById = new Map(users.map((u) => [u.id, u]));
      const locByAtt = new Map<string, string>(locRes.rows.map((x: any) => [String(x.attendance_id), String(x.location)]));
      const officeOfUser = (uid: string | null | undefined): string => {
        const u = uid ? userById.get(uid) : null;
        if (!u) return "Not set";
        return plLocation(locByAtt.get(String(u.att || "")) || u.branch);
      };
      const nameOfUser = (uid: string | null | undefined, fallback?: string | null) => {
        const u = uid ? userById.get(uid) : null;
        return (u?.full_name || u?.username || fallback || "").trim() || "—";
      };
      // Alibaba sales name → our user (active first), for rows we cannot match by contract.
      // 1) learned: on matched contracts where Alibaba's name is our seller's name;
      // 2) else one user whose name is strictly the same (typos of one letter allowed).
      const userByAliName = new Map<string, string | null>();
      const learned = new Map<string, Map<string, number>>();
      const mapAliName = (name: string | null): string | null => {
        if (!name) return null;
        if (userByAliName.has(name)) return userByAliName.get(name)!;
        let hit: string | null = null;
        const votes = learned.get(name);
        if (votes?.size) hit = Array.from(votes.entries()).sort((a, b) => b[1] - a[1])[0][0];
        if (!hit) {
          const cands = users.filter((u) => strictName(name, u.full_name));
          const act = cands.filter((u) => u.is_active);
          const pickFrom = act.length ? act : cands;
          if (pickFrom.length === 1) hit = pickFrom[0].id;
        }
        userByAliName.set(name, hit);
        return hit;
      };

      const gms = gmRes.rows as any[];
      const gmByBase = new Map<string, any[]>();
      const gmByMember = new Map<string, any>();
      for (const g of gms) {
        if (g.base) { const l = gmByBase.get(g.base) || []; l.push(g); gmByBase.set(g.base, l); }
        if (g.member) { const cur = gmByMember.get(g.member); if (!cur || g.created > cur.created) gmByMember.set(g.member, g); }
      }
      const gmFor = (contract: string | null) => {
        if (!contract) return null;
        const list = gmByBase.get(contract.split("_")[0]);
        if (!list?.length) return null;
        return list.find((g) => g.order_id === contract) || list.sort((a, b) => (b.created > a.created ? 1 : -1))[0];
      };

      for (const r of rowsRes.rows as any[]) {
        const g = gmFor(r.contract_id);
        if (!g?.sp_id || !r.sales_name) continue;
        if (!sameName(r.sales_name, nameOfUser(g.sp_id, g.sp_name))) continue;
        const m = learned.get(r.sales_name) || new Map<string, number>();
        m.set(g.sp_id, (m.get(g.sp_id) || 0) + 1);
        learned.set(r.sales_name, m);
      }

      // ── Attribute every row: credited person + office ──
      type Attr = { userId: string | null; person: string; office: string; gm: any | null; how: "gm" | "member" | "name" | "none" };
      const attrOf = (r: any): Attr => {
        const up = uploadById.get(r.upload_id);
        let gm = gmFor(r.contract_id);
        let how: Attr["how"] = gm ? "gm" : "none";
        if (!gm && !r.contract_id && r.member_id) { gm = gmByMember.get(String(r.member_id).toLowerCase()) || null; if (gm) how = "member"; }
        let userId: string | null = gm?.sp_id || null;
        if (!userId) { userId = mapAliName(r.sales_name); if (userId) how = "name"; }
        const channelLevel = !userId && !r.sales_name && !r.contract_id;
        const person = userId ? nameOfUser(userId, gm?.sp_name)
          : r.sales_name ? `${r.sales_name} (Alibaba)` : channelLevel ? "Web Excels (channel-level)" : "Not credited";
        const office = up && up.office !== "All" ? up.office : channelLevel ? "Channel-level" : officeOfUser(userId);
        return { userId, person, office, gm, how };
      };

      const rows = (rowsRes.rows as any[]).map((r) => ({ ...r, attr: attrOf(r) }));
      const inOffice = (o: string) => officeFilter === "All" || o === officeFilter;
      const vis = rows.filter((r) => inOffice(r.attr.office));

      // ── Totals by category, and the statements' own Summary check ──
      const catTotals = SHEETS.map((s) => {
        const list = vis.filter((r) => r.category === s.key);
        return { key: s.key, label: s.label, rows: list.length, commission: round2(list.reduce((t, r) => t + r.commission, 0)) };
      });
      const totalUsd = round2(vis.reduce((t, r) => t + r.commission, 0));
      const rateOfUpload = (id: string) => Number(uploadById.get(id)?.rate || 280);
      const totalPkr = Math.round(vis.reduce((t, r) => t + r.commission * rateOfUpload(r.upload_id), 0));

      const statements = uploads.map((u) => {
        const own = rows.filter((r) => r.upload_id === u.id);
        const st = summaryTotals(u.summary);
        const sum = round2(own.reduce((t, r) => t + r.commission, 0));
        return {
          id: u.id, period: u.period_label, periodType: u.period_type, office: u.office, file: u.file_name, rate: u.rate,
          rows: own.length, commission: sum, summaryTotal: st?.total ?? null,
          difference: st?.total == null ? null : round2(sum - st.total),
          categories: SHEETS.map((s) => {
            const c = round2(own.filter((r) => r.category === s.key).reduce((t, r) => t + r.commission, 0));
            const sv = st?.byCategory?.[s.key];
            return { key: s.key, label: s.label, commission: c, summary: sv ?? null, ok: sv == null ? null : Math.abs(sv - c) < 1 };
          }),
        };
      });

      // ── Month trend ──
      const trend = uploads.map((u) => {
        const own = vis.filter((r) => r.upload_id === u.id);
        const by: Record<string, number> = {};
        for (const s of SHEETS) by[s.key] = round2(own.filter((r) => r.category === s.key).reduce((t, r) => t + r.commission, 0));
        const usd = round2(own.reduce((t, r) => t + r.commission, 0));
        return { period: u.period_label, office: u.office, usd, pkr: Math.round(usd * Number(u.rate || 280)), byCategory: by };
      });

      // ── Contracts: Alibaba vs DRM ──
      type C = any;
      // One entry per order (Contract_ID before "_": Gold packages come as _1 membership +
      // _2 verification). Alibaba's receipt is 95% of (package price - Alibaba discount).
      const RECEIPT_SHARE = 0.95;
      const contracts = new Map<string, C>();
      for (const r of vis) {
        if (!r.contract_id || !CONTRACT_CATS.has(r.category)) continue;
        const key = String(r.contract_id).split("_")[0];
        let c = contracts.get(key);
        if (!c) {
          const gm = r.attr.gm && r.attr.how === "gm" ? r.attr.gm : null;
          c = {
            contract: key, subContracts: new Set<string>(), member: r.member_id, company: r.company_name, item: "",
            renewType: null as string | null, yearType: null as string | null, aliSales: r.sales_name, firstPayment: r.payment_date,
            receipt: 0, refunds: 0, commission: 0, clawback: 0, byCategory: {} as Record<string, number>, periods: new Set<string>(),
            gm: gm ? {
              drmId: gm.drm_id, orderId: gm.order_id, company: gm.company_name, package: gm.package_type, status: gm.status,
              created: gm.created, packageUsd: gm.package_usd, abDisc: gm.ab_disc, amountUsd: gm.amount_usd, extraUsd: gm.extra_usd,
            } : null,
            person: r.attr.person, office: r.attr.office, ourSales: gm ? nameOfUser(gm.sp_id, gm.sp_name) : null,
          };
          contracts.set(key, c);
        }
        c.subContracts.add(r.contract_id);
        if (!c.aliSales && r.sales_name) c.aliSales = r.sales_name;
        c.commission += r.commission;
        if (r.commission < 0 && (r.category === "quarterly_achievement" || r.category === "bonus_new_renew")) c.clawback += r.commission;
        c.byCategory[r.category] = round2((c.byCategory[r.category] || 0) + r.commission);
        c.periods.add(uploadById.get(r.upload_id)?.period_label || "");
        if (r.category === "ggs_common") {
          if (!c.item || String(r.contract_id).endsWith("_1")) c.item = translateItem(r.product_item);
          if (!c.renewType) c.renewType = r.renew_type;
          if (r.year_type) c.yearType = r.year_type;
          if (r.receipt_amount != null) { if (r.receipt_amount < 0) c.refunds += r.receipt_amount; else c.receipt += r.receipt_amount; }
        } else if (!c.item) {
          c.item = translateItem(r.product_item);
          if (!c.renewType) c.renewType = r.renew_type;
        }
        if (r.payment_date && (!c.firstPayment || r.payment_date < c.firstPayment)) c.firstPayment = r.payment_date;
      }
      const contractList = Array.from(contracts.values()).map((c) => {
        const net = c.gm && c.gm.packageUsd > 0 ? round2(c.gm.packageUsd - c.gm.abDisc) : null;
        const expected = net != null ? round2(net * RECEIPT_SHARE) : null;
        const multiYear = /multi|2nd/i.test(String(c.yearType || ""));
        // Only judged when the main payment is in the uploaded statements (>= half the expected):
        // smaller receipts are top-up pieces of a payment made in an earlier statement.
        const partial = expected != null && c.receipt > 0 && c.receipt < expected * 0.5;
        const receiptGap = expected != null && c.receipt > 0 && !partial ? round2(c.receipt - expected) : null;
        const salesMismatch = !!(c.gm && c.aliSales && c.ourSales && !sameName(c.aliSales, c.ourSales));
        const flags: string[] = [];
        if (!c.gm) flags.push("not_in_drm");
        if (salesMismatch) flags.push("sales_mismatch");
        if (receiptGap != null && Math.abs(receiptGap) > Math.max(5, (expected || 0) * 0.01) && !multiYear) flags.push("receipt_gap");
        if (partial) flags.push("partial");
        if (multiYear) flags.push("multi_year");
        if (c.refunds < 0) flags.push("refund");
        if (c.clawback < 0) flags.push("clawback");
        return {
          ...c, subContracts: Array.from(c.subContracts).sort(), periods: Array.from(c.periods).filter(Boolean).sort(),
          commission: round2(c.commission), clawback: round2(c.clawback), receipt: round2(c.receipt), refunds: round2(c.refunds),
          netPrice: net, expected, receiptGap, salesMismatch, flags,
          // The Alibaba discount the receipt implies (package - receipt / 95%), when the gap is flagged.
          impliedAbDisc: flags.includes("receipt_gap") && c.gm ? round2(c.gm.packageUsd - c.receipt / RECEIPT_SHARE) : null,
        };
      }).sort((a, b) => b.commission - a.commission);

      // ── Our GMs of the period that no uploaded statement pays yet ──
      const paidBases = new Set<string>(allContracts.rows.map((x: any) => String(x.base)));
      const latestEnd = uploads.length ? uploads.map((u) => u.period_end).sort().slice(-1)[0] : end;
      const isTopUp = (g: any) => /top.?up|kwa|p4p/i.test(String(g.package_type || ""));
      const notPaid = gms
        .filter((g) => g.in_period && ["Approved", "Completed"].includes(g.status) && g.base && !paidBases.has(g.base) && !isTopUp(g))
        .map((g) => {
          const office = officeOfUser(g.sp_id);
          const age = Math.round((Date.parse(latestEnd) - Date.parse(g.created)) / 86_400_000);
          return {
            drmId: g.drm_id, orderId: g.order_id, company: g.company_name, package: g.package_type, created: g.created,
            packageUsd: g.package_usd, abDisc: g.ab_disc, expectedReceipt: g.package_usd > 0 ? round2((g.package_usd - g.ab_disc) * 0.95) : null,
            salesPerson: nameOfUser(g.sp_id, g.sp_name), office, ageDays: age,
          };
        })
        .filter((g) => inOffice(g.office))
        .sort((a, b) => b.ageDays - a.ageDays);

      // ── By sales person ──
      const people = new Map<string, any>();
      for (const r of vis) {
        const key = r.attr.userId || `ali:${r.sales_name || "-"}:${r.attr.office}`;
        let p = people.get(key);
        if (!p) {
          p = { key, person: r.attr.person, office: r.attr.office, mapped: !!r.attr.userId, commission: 0, pkr: 0,
                byCategory: {} as Record<string, number>, contracts: new Set<string>(), newCount: 0, renewCount: 0, mismatches: 0, refunds: 0 };
          people.set(key, p);
        }
        p.commission += r.commission;
        p.pkr += r.commission * rateOfUpload(r.upload_id);
        p.byCategory[r.category] = round2((p.byCategory[r.category] || 0) + r.commission);
        if (r.contract_id && r.category === "ggs_common" && (r.receipt_amount ?? 0) > 0) p.contracts.add(r.contract_id);
      }
      for (const c of contractList) {
        const p = Array.from(people.values()).find((x) => x.person === c.person);
        if (!p) continue;
        if (/new/i.test(String(c.renewType))) p.newCount += 1; else if (/renew/i.test(String(c.renewType))) p.renewCount += 1;
        if (c.salesMismatch) p.mismatches += 1;
        if (c.flags.includes("refund") || c.flags.includes("clawback")) p.refunds += 1;
      }
      const peopleList = Array.from(people.values()).map((p) => ({
        ...p, contracts: p.contracts.size, commission: round2(p.commission), pkr: Math.round(p.pkr),
      })).sort((a, b) => b.commission - a.commission);

      // ── Office P/L: Alibaba commission vs the office sales team's cost (P&L KPI) ──
      let pl: any = null;
      let plError: string | null = null;
      try {
        if (plKpiBuilderRef.fn) pl = await plKpiBuilderRef.fn({ start, end });
      } catch (e: any) {
        console.error("[alibaba-audit] P&L KPI build failed:", e);
        plError = "The staff cost could not be loaded (Profit & Loss KPI report failed).";
      }
      const officeNames = Array.from(new Set([...OFFICES, ...rows.map((r) => r.attr.office)])).filter((o) => inOffice(o));
      const offices = officeNames.map((o) => {
        const own = rows.filter((r) => r.attr.office === o);
        const usd = round2(own.reduce((t, r) => t + r.commission, 0));
        const pkr = Math.round(own.reduce((t, r) => t + r.commission * rateOfUpload(r.upload_id), 0));
        const team = pl ? (pl.people as any[]).filter((x) => x.location === o && x.kind === "sales") : [];
        const all = pl ? (pl.people as any[]).filter((x) => x.location === o) : [];
        const salesCost = Math.round(team.reduce((t, x) => t + Number(x.cost?.total || 0), 0));
        const officeCost = Math.round(all.reduce((t, x) => t + Number(x.cost?.total || 0), 0));
        const vasIncome = Math.round(team.reduce((t, x) => t + Number(x.income?.vas || 0), 0));
        const profit = pkr + vasIncome - salesCost;
        const newContracts = contractList.filter((c) => c.office === o && /new/i.test(String(c.renewType)) && c.receipt > 0);
        const avgNewPkr = newContracts.length
          ? newContracts.reduce((t, c) => t + c.commission, 0) / newContracts.length * (pkr && usd ? pkr / usd : 280)
          : 0;
        return {
          office: o, commissionUsd: usd, commissionPkr: pkr, vasIncome, salesTeam: team.length, salesCost,
          officeStaff: all.length, officeCost, profit, margin: salesCost > 0 ? round2((pkr + vasIncome) / salesCost) : null,
          verdict: salesCost === 0 && pkr === 0 ? "No data" : profit >= 0 ? "Profit" : "Loss",
          contracts: contractList.filter((c) => c.office === o).length,
          avgNewContractPkr: Math.round(avgNewPkr),
          breakEvenNewSales: profit < 0 && avgNewPkr > 0 ? Math.ceil(-profit / avgNewPkr) : 0,
        };
      }).filter((o) => o.commissionUsd !== 0 || o.salesCost !== 0 || o.contracts > 0);

      // ── Actual commission % by product (GGS common, positive receipts) ──
      const rateMap = new Map<string, { item: string; renewType: string; receipt: number; commission: number; count: number }>();
      for (const r of vis) {
        if (r.category !== "ggs_common" || !(Number(r.receipt_amount) > 0)) continue;
        const item = translateItem(r.product_item).replace(/-?(Renew|New)$/, "").trim();
        const k = `${item}|${r.renew_type || ""}`;
        const x = rateMap.get(k) || { item, renewType: r.renew_type || "", receipt: 0, commission: 0, count: 0 };
        x.receipt += Number(r.receipt_amount); x.commission += r.commission; x.count += 1;
        rateMap.set(k, x);
      }
      const rates = Array.from(rateMap.values())
        .map((x) => ({ ...x, receipt: round2(x.receipt), commission: round2(x.commission), pct: x.receipt > 0 ? round2((x.commission / x.receipt) * 100) : null }))
        .sort((a, b) => b.commission - a.commission);

      // ── Negative adjustments (claw-backs) ──
      const adjustments = vis
        .filter((r) => r.commission < 0)
        .reduce<Map<string, any>>((m, r) => {
          const k = `${r.category}|${r.event_item || ""}`;
          const x = m.get(k) || { category: r.category, label: CAT_LABEL.get(r.category) || r.category, event: r.event_item, amount: 0, rows: 0 };
          x.amount += r.commission; x.rows += 1; m.set(k, x); return m;
        }, new Map<string, any>());
      const adjustmentList = Array.from(adjustments.values()).map((x) => ({ ...x, amount: round2(x.amount) })).sort((a, b) => a.amount - b.amount);

      // ── Suggestions ──
      const avgRate = totalUsd && totalPkr ? totalPkr / totalUsd : 280;
      const fmtUsd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
      const fmtPkr = (n: number) => `Rs ${Math.round(n).toLocaleString("en-US")}`;
      const suggestions: { level: "high" | "medium" | "info"; title: string; detail: string; impactPkr?: number }[] = [];
      const notInDrm = contractList.filter((c) => c.flags.includes("not_in_drm"));
      const mism = contractList.filter((c) => c.salesMismatch);
      const gaps = contractList.filter((c) => c.flags.includes("receipt_gap"));
      const refundsList = contractList.filter((c) => c.flags.includes("refund"));
      const negQa = catTotals.find((c) => c.key === "quarterly_achievement");
      const negBonus = catTotals.find((c) => c.key === "bonus_new_renew");
      const realOffices = offices.filter((o) => OFFICES.includes(o.office));
      for (const o of realOffices.filter((x) => x.commissionUsd === 0 && x.salesCost > 0)) {
        suggestions.push({
          level: "medium",
          title: `${o.office}: no Alibaba commission in these statements`,
          detail: `${o.salesTeam} sales staff cost ${fmtPkr(o.salesCost)} but the uploaded statement(s) credit nothing to ${o.office}. If ${o.office} has its own Alibaba statement, upload it with Office = ${o.office}; otherwise these sales are not reaching Alibaba under our channel.`,
          impactPkr: o.salesCost,
        });
      }
      const noOffice = offices.find((o) => o.office === "Not set");
      if (noOffice && noOffice.commissionUsd !== 0) {
        suggestions.push({
          level: "info",
          title: `${fmtUsd(noOffice.commissionUsd)} credited to people with no office`,
          detail: "Their sales person has no location (Dept Size & Budget → employee locations) or could not be found. See the Sales Persons tab, office \"Not set\".",
        });
      }
      for (const o of realOffices.filter((x) => x.commissionUsd !== 0)) {
        if (o.verdict === "Loss") {
          suggestions.push({
            level: "high",
            title: `${o.office}: loss of ${fmtPkr(-o.profit)} on Alibaba business`,
            detail: `Alibaba paid ${fmtUsd(o.commissionUsd)} (${fmtPkr(o.commissionPkr)})${o.vasIncome ? ` + ${fmtPkr(o.vasIncome)} VAS` : ""} against ${fmtPkr(o.salesCost)} cost of ${o.salesTeam} sales staff.`
              + (o.breakEvenNewSales ? ` About ${o.breakEvenNewSales} more new sale(s) in these months (avg ${fmtPkr(o.avgNewContractPkr)} commission each) would break even — or cut the team cost.` : " Review the team size and salaries against its sales."),
            impactPkr: -o.profit,
          });
        } else if (o.verdict === "Profit" && o.salesCost > 0) {
          suggestions.push({
            level: "info",
            title: `${o.office}: profit of ${fmtPkr(o.profit)}`,
            detail: `Income ${fmtPkr(o.commissionPkr + o.vasIncome)} is ${o.margin ?? "-"}x the sales team cost. ${o.avgNewContractPkr ? `Each extra new sale adds about ${fmtPkr(o.avgNewContractPkr)}.` : ""}`,
          });
        }
      }
      if (negQa && negQa.commission < 0) {
        suggestions.push({
          level: "high",
          title: `Quarterly achievement claw-back: ${fmtUsd(negQa.commission)}`,
          detail: "Alibaba took back quarterly achievement commission because the quarter's new-sign / renewal achievement fell below its slab. Plan the quarter's NC and renewal targets per office from the first month, and chase pending renewals before the quarter closes.",
          impactPkr: -negQa.commission * avgRate,
        });
      }
      if (negBonus && negBonus.commission < 0) {
        suggestions.push({
          level: "high",
          title: `New-sign & renew bonus reversed: ${fmtUsd(negBonus.commission)}`,
          detail: "Bonus paid earlier was reversed (refund, cancellation or the quarter's condition not met). Check the reversed contracts in the Contracts tab (filter: Refund / negative).",
          impactPkr: -negBonus.commission * avgRate,
        });
      }
      for (const a of adjustmentList.filter((x) => x.category === "special_incentive")) {
        suggestions.push({
          level: "medium",
          title: `${a.event || "Special incentive"}: ${fmtUsd(a.amount)}`,
          detail: /blacklist/i.test(String(a.event)) ? "Commission was taken back for blacklisted / fraud-flagged members. Verify new members (documents, BV) before selling, to avoid retroactive deductions." : "A negative incentive adjustment — check it with Alibaba.",
          impactPkr: -a.amount * avgRate,
        });
      }
      if (notInDrm.length) {
        const amt = notInDrm.reduce((t, c) => t + c.commission, 0);
        suggestions.push({
          level: "medium",
          title: `${notInDrm.length} paid contract(s) are not in DRM (${fmtUsd(amt)} commission)`,
          detail: "Alibaba paid commission on these orders but no GM has that order id. Record the GMs (or correct the order id on the GM), so the sale, its discount and the seller's cost are counted.",
        });
      }
      if (mism.length) {
        suggestions.push({
          level: "medium",
          title: `${mism.length} contract(s) credited to a different sales person at Alibaba`,
          detail: (() => {
            const by = new Map<string, number>();
            for (const c of mism) by.set(c.aliSales, (by.get(c.aliSales) || 0) + 1);
            const top = Array.from(by.entries()).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([n, k]) => `${n} (${k})`).join(", ");
            return `Alibaba's Sales_name is not the person who made the GM in DRM — mostly under ${top}. Alibaba counts quarterly achievement and incentives per its own sales login, so ask Alibaba to move these members to the seller's own login (list in Contracts → Sales mismatch).`;
          })(),
        });
      }
      if (gaps.length) {
        suggestions.push({
          level: "info",
          title: `${gaps.length} GM(s) where Alibaba's receipt does not match the GM's price and Alibaba discount`,
          detail: "Alibaba receives 95% of (package price − Alibaba discount). On these GMs the receipt does not fit: mostly the Alibaba discount is missing or wrong on the GM (the tab shows the discount Alibaba's receipt implies). Correct the GM so the P&L uses the real price (Contracts → Receipt gap).",
        });
      }
      if (refundsList.length) {
        suggestions.push({
          level: "medium",
          title: `${refundsList.length} refunded / cancelled contract(s)`,
          detail: "Negative receipts take back commission already paid. Confirm payment and documents before BV to keep refunds down.",
        });
      }
      const oldNotPaid = notPaid.filter((g) => g.ageDays > 45);
      if (oldNotPaid.length) {
        suggestions.push({
          level: "medium",
          title: `${oldNotPaid.length} approved GM(s) older than 45 days with no Alibaba commission yet`,
          detail: "Follow these up with Alibaba (BV pending, payment not received by Alibaba, or wrong order id). List in the Not Paid Yet tab.",
        });
      }
      const newRate = rates.filter((x) => /new/i.test(x.renewType));
      const renewRate = rates.filter((x) => /renew/i.test(x.renewType));
      const pctOf = (l: typeof rates) => {
        const rc = l.reduce((t, x) => t + x.receipt, 0);
        return rc > 0 ? (l.reduce((t, x) => t + x.commission, 0) / rc) * 100 : null;
      };
      const pn = pctOf(newRate), pr = pctOf(renewRate);
      if (pn != null && pr != null) {
        suggestions.push({
          level: "info",
          title: `New signs pay ${pn.toFixed(1)}%, renewals ${pr.toFixed(1)}% commission`,
          detail: pn > pr
            ? "New sales earn the higher rate: keep the NC pipeline full, and still renew on time (renewals count in the quarterly achievement slab)."
            : "Renewals earn the higher rate here: chase every renewal due in the next quarter.",
        });
      }
      const kwaTop = catTotals.find((c) => c.key === "kwa_topup");
      const kwaCon = catTotals.find((c) => c.key === "kwa_consumption");
      if (kwaTop && kwaCon && totalUsd > 0) {
        const share = ((kwaTop.commission + kwaCon.commission) / totalUsd) * 100;
        if (share < 10) {
          suggestions.push({
            level: "info",
            title: `KWA / P4P is only ${share.toFixed(1)}% of the commission`,
            detail: "KWA top-ups pay 15% and P4P consumption keeps paying monthly. Offer top-ups to active members with good inquiries.",
          });
        }
      }
      suggestions.sort((a, b) => ({ high: 0, medium: 1, info: 2 }[a.level] - { high: 0, medium: 1, info: 2 }[b.level]) || (b.impactPkr || 0) - (a.impactPkr || 0));

      return {
        from, to, office: officeFilter, officeList: OFFICES,
        uploads: uploads.map((u) => ({ id: u.id, period: u.period_label, office: u.office, rate: u.rate })),
        totals: {
          commissionUsd: totalUsd, commissionPkr: totalPkr, avgRate: round2(avgRate),
          contracts: contractList.length, matched: contractList.filter((c) => c.gm).length, notInDrm: notInDrm.length,
          salesMismatch: mism.length, receiptGaps: gaps.length, refunds: refundsList.length, notPaid: notPaid.length,
          salesCost: offices.reduce((t, o) => t + o.salesCost, 0), vasIncome: offices.reduce((t, o) => t + o.vasIncome, 0),
          profit: offices.reduce((t, o) => t + o.profit, 0),
        },
        categories: catTotals, statements, trend, offices, people: peopleList, contracts: contractList,
        notPaid, rates, adjustments: adjustmentList, suggestions, plError,
      };
    }
}

export function registerAlibabaAuditRoutes(app: Express) {
  // ── Uploads ───────────────────────────────────────────────────────────
  app.get("/api/audit-reports/alibaba/uploads", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    try {
      await ensureTables();
      const { rows } = await pool.query(`
        SELECT u.id, u.period_type, u.period_start::text, u.period_end::text, u.period_label, u.office,
               u.channel_no, u.channel_name, u.file_name, u.dollar_rate::float8, u.row_count, u.uploaded_at,
               u.summary, coalesce(us.full_name, us.username) AS uploaded_by,
               (SELECT coalesce(sum(r.commission), 0)::float8 FROM drm.alibaba_commission_rows r WHERE r.upload_id = u.id) AS commission
          FROM drm.alibaba_commission_uploads u
          LEFT JOIN drm.users us ON us.id = u.uploaded_by
         ORDER BY u.period_start DESC, u.office`);
      res.json({ uploads: rows, offices: OFFICES });
    } catch (e) {
      console.error("[alibaba-audit] uploads list failed:", e);
      res.status(500).json({ error: "Failed to load uploads" });
    }
  });

  app.post("/api/audit-reports/alibaba/upload", upload.single("file"), async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const file = (req as any).file as { buffer: Buffer; originalname: string } | undefined;
    if (!file) return res.status(400).json({ error: "Choose the Alibaba commission file (.xlsx)." });
    try {
      const out = await saveUpload({ ...(req.body || {}), buffer: file.buffer, fileName: file.originalname, userId: req.user!.userId });
      res.status(out.status).json(out.body);
    } catch (e) {
      console.error("[alibaba-audit] upload failed:", e);
      res.status(500).json({ error: "Failed to read the Alibaba file" });
    }
  });

  app.patch("/api/audit-reports/alibaba/uploads/:id", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const rate = num(req.body?.dollarRate);
    if (!rate || rate <= 0) return res.status(400).json({ error: "Enter a valid dollar rate" });
    await ensureTables();
    const r = await pool.query(`UPDATE drm.alibaba_commission_uploads SET dollar_rate = $2 WHERE id = $1 RETURNING id`, [req.params.id, rate]);
    if (!r.rowCount) return res.status(404).json({ error: "Upload not found" });
    res.json({ success: true });
  });

  app.delete("/api/audit-reports/alibaba/uploads/:id", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    await ensureTables();
    const r = await pool.query(`DELETE FROM drm.alibaba_commission_uploads WHERE id = $1`, [req.params.id]);
    if (!r.rowCount) return res.status(404).json({ error: "Upload not found" });
    res.json({ success: true });
  });

  // ── Report ────────────────────────────────────────────────────────────
  app.get("/api/audit-reports/alibaba/report", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const from = String(req.query.from || "");
    const to = String(req.query.to || "");
    if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to) || from > to) {
      return res.status(400).json({ error: "Choose a valid From and To month" });
    }
    try {
      res.json(await buildAlibabaReport(from, to, String(req.query.office || "All")));
    } catch (e) {
      console.error("[alibaba-audit] report failed:", e);
      res.status(500).json({ error: "Failed to build the Alibaba Audit Report" });
    }
  });
}
