// Shared helpers for the old-DRM GM / dollar-system email jobs (gm/*.php, cashDollarsRecovery.php,
// AlibabaTemPayment.php). Read-only: every query runs inside readOnly() (READ ONLY transaction,
// 20 s statement timeout).
//
// Data rule used by these jobs (same as the AB Report / Paid Alibaba screens): rows copied from the
// old DRM are read from legacy_archive.webxl_* with the old formulas; rows created in this app
// (drm.* rows with no migration_meta.migration_legacy_ids mapping) are added on top.
import type { Pool, PoolClient } from "pg";
import { pool } from "../../db";
import { pktDate } from "../cron";

export async function readOnly<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = 20000");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/**
 * A Pool-shaped view of a transaction client for helpers that take a Pool and fire queries in
 * parallel (e.g. computeLegacyAbStats): queries run one after another inside the same read-only
 * transaction instead of overlapping on one client.
 */
export function serialPool(c: PoolClient): Pool {
  let chain: Promise<unknown> = Promise.resolve();
  const query = (...args: any[]) => {
    const p = chain.then(() => (c.query as any)(...args));
    chain = p.catch(() => {});
    return p;
  };
  return { query } as unknown as Pool;
}

/** Old MySQL text number read loosely like MySQL ('1799$' -> 1799, '701..10' -> 701, '' -> 0). */
export const LNUM = (x: string) => `coalesce(substring(${x} from '^\\s*([-+]?[0-9]*\\.?[0-9]+)')::numeric, 0)`;

/** drm row created in this app (not copied from the old DRM). */
export const NOT_LEGACY = (table: string, idCol: string) =>
  `NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lm WHERE lm.modern_table = '${table}' AND lm.modern_id = ${idCol}::text)`;

/** Join helpers for old ids (hit the (_source_table, _legacy_pk) unique indexes). */
export const LEGACY_USER = (alias: string, idExpr: string) =>
  `LEFT JOIN legacy_archive.webxl_user ${alias} ON ${alias}._source_table = 'webxl_user' AND ${alias}._legacy_pk = btrim(${idExpr})`;
export const LEGACY_COMPANY = (alias: string, idExpr: string) =>
  `LEFT JOIN legacy_archive.webxl_company ${alias} ON ${alias}._source_table = 'webxl_company' AND ${alias}._legacy_pk = btrim(${idExpr})`;

const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
/** 2,999 / 1,329.05 (up to 2 decimals) */
export const fmtNum = (v: unknown) => n(v).toLocaleString("en-US", { maximumFractionDigits: 2 });
/** 1,250.00 (fixed decimals) */
export const fmtMoney = (v: unknown, dp = 2) => n(v).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
export const toNum = n;

const pad = (x: number) => String(x).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ymdOk = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}/.test(s) && !s.startsWith("0000");

/** 'YYYY-MM-DD...' -> '02 Dec 2026' ('' if not a date) */
export function fmtDMonY(s: unknown): string {
  if (!ymdOk(s)) return "";
  return `${s.slice(8, 10)} ${MONTHS[Number(s.slice(5, 7)) - 1] ?? ""} ${s.slice(0, 4)}`;
}
/** 'YYYY-MM-DD...' -> 'DD-MM-YYYY' */
export function fmtDMY(s: unknown): string {
  return ymdOk(s) ? `${s.slice(8, 10)}-${s.slice(5, 7)}-${s.slice(0, 4)}` : "";
}
/** 'YYYY-MM-DD...' -> 'MM-DD-YYYY' */
export function fmtMDY(s: unknown): string {
  return ymdOk(s) ? `${s.slice(5, 7)}-${s.slice(8, 10)}-${s.slice(0, 4)}` : "";
}

/** Whole days between two YYYY-MM-DD dates (absolute, like PHP DateTime::diff()->days). */
export function daysBetween(a: string, b: string): number {
  const t = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
  return Math.round(Math.abs(t(a) - t(b)) / 86400000);
}

/** Whole days between an old Pakistan wall-clock datetime text and `now` (PHP diff()->days). */
export function daysSinceWallClock(wall: string, now: Date): number {
  if (!ymdOk(wall)) return 0;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(wall)!;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  const nowWall = now.getTime() + 5 * 3600 * 1000; // PKT wall clock as UTC
  return Math.floor(Math.abs(nowWall - t) / 86400000);
}

/** Pakistan wall-clock 'YYYY-MM-DD HH:MM:SS' of an instant (old DRM text timestamps compare with this). */
export function pktWall(d: Date): string {
  return new Date(d.getTime() + 5 * 3600 * 1000).toISOString().slice(0, 19).replace("T", " ");
}

/** Calendar quarter containing a YYYY-MM-DD date (old AutoQueSystemDate). */
export function quarterOf(ymd: string): { start: string; end: string } {
  const y = Number(ymd.slice(0, 4));
  const q = Math.floor((Number(ymd.slice(5, 7)) - 1) / 3);
  const end = new Date(Date.UTC(y, q * 3 + 3, 0));
  return { start: `${y}-${pad(q * 3 + 1)}-01`, end: `${y}-${pad(q * 3 + 3)}-${pad(end.getUTCDate())}` };
}
/** Quarter before the one containing `ymd` (old getLastQuarterDates). */
export function previousQuarterOf(ymd: string): { start: string; end: string } {
  const { start } = quarterOf(ymd);
  const d = new Date(Date.UTC(Number(start.slice(0, 4)), Number(start.slice(5, 7)) - 1, 0));
  return quarterOf(d.toISOString().slice(0, 10));
}
export const currentQuarter = (now: Date) => quarterOf(pktDate(now));

/** Next day after YYYY-MM-DD (exclusive upper bound for timestamp ranges). */
export function nextDay(ymd: string): string {
  const d = new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10)) + 1));
  return d.toISOString().slice(0, 10);
}

// Old webxl_verify_gm.droupout codes (gm_bv_pending_after_ten_day.php getDropoutStatus)
const DROPOUT: Record<string, string> = {
  "1": "Basic Drop", "2": "Basic Plus Drop", "3": "Basic P/D", "4": "Basic Plus P/D",
  "5": "Pkg Update", "6": "Drop out GGS Lite", "7": "Standard Drop",
};
export function dropoutLabel(v: unknown): string {
  const s = String(v ?? "").trim();
  if (!s) return "N/A";
  if (/^\d+$/.test(s)) return DROPOUT[s] ?? "N/A";
  return s; // new-app entries store the label text
}

/** Old renwal code / new entry type -> 'New' | 'Rc' (old BV / extra-discount emails: 1 = New, else Rc). */
export function newOrRc(renwal: unknown, entryType?: unknown): string {
  const r = String(renwal ?? "").trim();
  if (r) return r === "1" ? "New" : "Rc";
  const e = String(entryType ?? "").trim().toLowerCase();
  return e === "1" || e.startsWith("new") ? "New" : "Rc";
}

/** Map old webxl_user ids -> drm.users (email, name, active) via migration_meta. */
export async function drmUsersByLegacyId(c: PoolClient, legacyIds: string[]) {
  const map = new Map<string, { id: string; email: string | null; name: string; active: boolean }>();
  const ids = Array.from(new Set(legacyIds.filter(Boolean)));
  if (!ids.length) return map;
  const { rows } = await c.query<{ legacy_id: string; id: string; email: string | null; name: string; active: boolean }>(
    `SELECT m.legacy_id, u.id::text AS id, nullif(btrim(u.email), '') AS email,
            coalesce(nullif(btrim(u.full_name), ''), u.name, u.username) AS name, coalesce(u.is_active, true) AS active
       FROM migration_meta.migration_legacy_ids m
       JOIN drm.users u ON u.id::text = m.modern_id
      WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = ANY($1::text[])`, [ids]);
  rows.forEach((r) => map.set(r.legacy_id, r));
  return map;
}
