import { pool } from "../../db";
import { generateInvoicesAfterFinalGmApproval } from "./gm-invoice-generation.service";
import { NotificationService } from "./notification-service";

/**
 * Partial / Loan GM: the Account Manager approves the GM only when ALL installments
 * are received (enforceLoanPartialFinalApprovalGate). But the work starts earlier:
 * as soon as the first installment is received (a gm_partial_receipts row) on a
 * HOD-approved GM, the auto Listing Page / Minisite invoices are created, exactly as
 * a Full GM gets them on approval (New GMs only — see generateInvoicesAfterFinalGmApproval).
 * Those invoices then go HOD -> Accounts -> project, as usual.
 *
 * This does NOT change the GM's approval status.
 *
 * Only GMs made in the new app (old-DRM GMs already got their projects there).
 * Safe to call from anywhere (receipt added, HOD approved): invoice creation is
 * idempotent and this never throws. Returns true when new invoices were created.
 */
export async function startProjectsOnFirstInstallment(
  gmId: string,
  actorUserId: string | null | undefined,
  req?: any,
): Promise<boolean> {
  try {
    const { rows } = await pool.query(
      `SELECT g.id::text, g.drm_id, g.company_name, g.created_by, g.sales_person_id,
              (SELECT count(*)::int FROM drm.product_posting_invoices i
                WHERE i.gm_id::text = g.id::text AND i.invoice_type IN ('MINIWEBSITE', 'LISTING_PAGE')) AS auto_invoices
         FROM drm.gm_entries g
        WHERE g.id::text = $1::text
          AND (coalesce(g.is_partial_payment, 0) <> 0 OR coalesce(g.is_loan, 0) <> 0)
          AND g.approval_status IN ('pending_managers', 'approved')
          AND coalesce(g.is_refunded, false) = false
          AND coalesce(g.is_deleted, false) = false
          AND (SELECT coalesce(sum(r.amount_usd), 0) FROM drm.gm_partial_receipts r WHERE r.gm_id = g.id::text) > 0.009
          AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids m
                           WHERE m.modern_table = 'gm_entries' AND m.modern_id = g.id::text)`,
      [String(gmId)],
    );
    const entry = rows[0];
    if (!entry || Number(entry.auto_invoices) >= 2) return false;

    const result: any = await generateInvoicesAfterFinalGmApproval(String(gmId), String(actorUserId || entry.created_by || ""), req);
    if (!result?.synced) return false;
    console.log(`[first-installment] GM ${gmId} (${entry.drm_id}): Listing Page / Minisite invoices created`);

    const salesPersonId = entry.sales_person_id || entry.created_by;
    if (salesPersonId) {
      await NotificationService.notify({
        userId: String(salesPersonId),
        message: `First installment received for '${entry.company_name || "Unknown"}'. Its Listing Page / Minisite invoices are sent to HOD — the project starts once they are approved. The GM itself is approved by Accounts after all installments are received.`,
        type: "SUCCESS",
        targetUrl: "/pms/approvals",
      }).catch(() => {});
    }
    return true;
  } catch (e) {
    console.error(`[first-installment] GM ${gmId} failed:`, (e as any)?.message ?? e);
    return false;
  }
}
