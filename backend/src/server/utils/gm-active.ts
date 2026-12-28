/**
 * Which GM entries still "hold" a company / Member ID (2026-12-21).
 * A GM blocks a new GM for the same company or Member ID only while its package is running:
 *  - not rejected / cancelled / withdrawn / deleted,
 *  - not a KWA top-up (KWA adds to a package, it is not a package of its own),
 *  - not expired: expiry_date, or 1 year after it was made when no expiry is stored.
 * After expiry: within 1 year it is a Drop-out (add as Renewal); after 1 year it can be NC (New).
 * Column names are unqualified (use inside a query on drm.gm_entries without an alias).
 */
import type { Pool } from "pg";

export const GM_NOT_REJECTED_SQL = `coalesce(is_deleted, false) = false
  AND lower(coalesce(status::text, '')) NOT IN ('rejected', 'cancelled', 'withdrawn')`;

export const GM_IS_PACKAGE_SQL = `NOT (lower(coalesce(package_type, '')) LIKE '%kwa%'
  OR btrim(coalesce(entry_type::text, '')) = '4' OR lower(btrim(coalesce(entry_type::text, ''))) = 'kwa')`;

/** A KWA top-up (type Kwa / code 4, or a Kwa package): any number may be added for the same company / Member ID. */
export function isKwaGmInput(entryType: unknown, packageName: unknown): boolean {
  const t = String(entryType ?? "").trim().toLowerCase();
  return t === "kwa" || t === "4" || /kwa/i.test(String(packageName ?? ""));
}

/**
 * Real expiry of a GM (2026-12-24). The old DRM stored the membership START in expiry_date
 * (the day the previous term ended — within a few weeks of the GM date, e.g. GM 2025-12-25,
 * expiry_date 2026-01-08 = term 2026-01-08 → 2027-01-08); 1,321 of 1,341 copied GMs look like
 * that. So an expiry_date less than 6 months after the GM date is a start date: +1 year.
 */
export const GM_EXPIRY_SQL = `(CASE WHEN expiry_date IS NULL THEN created_at + interval '1 year'
  WHEN expiry_date < created_at + interval '6 months' THEN expiry_date + interval '1 year'
  ELSE expiry_date END)::date`;

/** Renewal / EC / Rc-Up (codes 0, 2, 3, rc*): renews or upgrades a running membership, so an
 *  active GM of the same company / Member ID is expected and must not block it. */
export function isRenewalGmInput(entryType: unknown): boolean {
  const t = String(entryType ?? "").trim().toLowerCase();
  return t === "renewal" || t === "0" || t === "ec" || t === "2" || t === "3" || t.startsWith("rc");
}

export const GM_ACTIVE_SQL = `${GM_NOT_REJECTED_SQL} AND ${GM_IS_PACKAGE_SQL} AND ${GM_EXPIRY_SQL} >= current_date`;

/** Company match on the cleaned company name ("Company • Holder" stored) or customer id. */
const COMPANY_MATCH = `(lower(trim(split_part(split_part(company_name, '•', 1), '·', 1))) = lower(trim($1))
  OR ($2::text <> '' AND customer_id::text = $2::text))`;

export type LastGmInfo = {
  lastExpiry: string | null;
  /** Last package GM expired less than 1 year ago: add as Renewal (Drop-out), not New. */
  dropoutOnly: boolean;
  /** Last package GM expired over 1 year ago: may be added as New (NC). */
  ncAllowed: boolean;
};

export async function lastPackageGmInfo(pool: Pool, companyName: string, customerId: string): Promise<LastGmInfo> {
  const { rows } = await pool.query(
    `SELECT to_char(max(${GM_EXPIRY_SQL}), 'YYYY-MM-DD') AS last_expiry,
            max(${GM_EXPIRY_SQL}) < current_date AS expired,
            max(${GM_EXPIRY_SQL}) >= current_date - interval '1 year' AS within_year
       FROM drm.gm_entries
      WHERE ${GM_NOT_REJECTED_SQL} AND ${GM_IS_PACKAGE_SQL} AND ${COMPANY_MATCH}`,
    [companyName || "", customerId || ""],
  );
  const r = rows[0] || {};
  const expired = r.expired === true;
  return {
    lastExpiry: r.last_expiry ?? null,
    dropoutOnly: expired && r.within_year === true,
    ncAllowed: expired && r.within_year === false,
  };
}
