import type { Pool } from "pg";

/**
 * Single source of truth for "which installment row has a GM partial/loan receipt paid".
 * Used by the Installments tab (GET partial-receipts), the GM pool list "x/y" count and the
 * account dashboard count, so they can never disagree again.
 *
 * A receipt is credited to the row it was paid against (installment_no, or for migrated rows
 * the matching legacy delay-row id). Receipts with no known row — and any overpayment beyond a
 * row's amount — are waterfalled across rows that still have a balance, in order.
 */
export type InstallmentReceipt = {
  amountUsd: number | string | null;
  installmentNo?: number | string | null;
  legacyId?: string | number | null;
};

export function allocateInstallmentPaid(rawInstallments: any[], receipts: InstallmentReceipt[]): number[] {
  const rows = Array.isArray(rawInstallments) ? rawInstallments : [];
  const rowDollars = rows.map((row: any) => Number(row?.dollar || 0));
  const rowPaid = rowDollars.map(() => 0);
  let unassigned = 0;
  for (const r of receipts) {
    const amt = Number(r.amountUsd || 0);
    let idx = -1;
    const no = Number(r.installmentNo || 0);
    if (no >= 1 && no <= rowDollars.length) idx = no - 1;
    else if (r.legacyId != null) {
      idx = rows.findIndex((row: any) => row?.legacyId != null && String(row.legacyId) === String(r.legacyId));
    }
    if (idx < 0) { unassigned += amt; continue; }
    const room = Math.max(0, rowDollars[idx] - rowPaid[idx]);
    const put = Math.min(room, amt);
    rowPaid[idx] += put;
    unassigned += amt - put;
  }
  for (let i = 0; i < rowDollars.length && unassigned > 0.009; i++) {
    const room = Math.max(0, rowDollars[i] - rowPaid[i]);
    const put = Math.min(room, unassigned);
    rowPaid[i] += put;
    unassigned -= put;
  }
  return rowPaid;
}

/** How many scheduled rows are fully paid (any order — paying #2 before #1 counts). */
export function countCollectedInstallments(rawInstallments: any[], receipts: InstallmentReceipt[]): number {
  const rows = Array.isArray(rawInstallments) ? rawInstallments : [];
  const paid = allocateInstallmentPaid(rows, receipts);
  let n = 0;
  rows.forEach((row: any, i: number) => {
    const d = Number(row?.dollar || 0);
    if (d > 0 && paid[i] >= d - 0.009) n++;
  });
  return n;
}

/** Receipts (amount + row hint) for many GMs at once, keyed by gm id, oldest first. */
export async function loadInstallmentReceiptsByGm(db: Pool, gmIds: string[]): Promise<Map<string, InstallmentReceipt[]>> {
  const out = new Map<string, InstallmentReceipt[]>();
  const ids = Array.from(new Set(gmIds.filter(Boolean).map(String)));
  if (!ids.length) return out;
  const { rows } = await db.query(
    `SELECT r.gm_id AS "gmId", r.amount_usd AS "amountUsd", r.installment_no AS "installmentNo",
            lm.legacy_id AS "legacyId"
       FROM drm.gm_partial_receipts r
       LEFT JOIN migration_meta.migration_legacy_ids lm
         ON lm.modern_table = 'gm_partial_receipts' AND lm.modern_id = r.id::text
      WHERE r.gm_id = ANY($1::text[])
      ORDER BY r.receipt_date ASC, r.created_at ASC`,
    [ids],
  );
  for (const r of rows) {
    const k = String(r.gmId);
    if (!out.has(k)) out.set(k, []);
    out.get(k)!.push(r);
  }
  return out;
}
