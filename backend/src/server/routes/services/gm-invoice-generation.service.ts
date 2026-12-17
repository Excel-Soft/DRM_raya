import { pool } from "../../db";

export const generateDefaultInvoicesForGm = async (params: any) => {
  const { gmId, customerId, companyName, ownerUserId } = params;

  if (!gmId || !ownerUserId) {
    console.error("[gm-invoice-generation] missing required params", params);
    return;
  }

  // Auto-create only Listing Page + Minisite on GM approval.
  // "Alibaba Product Posting" is intentionally excluded — product-posting
  // invoices are created manually when needed, not as a default trio.
  const defaultServices = [
    { projectName: "Alibaba Minisite", invoiceType: "MINIWEBSITE" },
    { projectName: "Listing Page", invoiceType: "LISTING_PAGE" },
  ];

  for (const svc of defaultServices) {
    try {
      // Idempotency guard: this is now called from the Account Manager
      // approval step only, but is still invoked from a couple of
      // alternate finalization paths (sales-manager-approve,
      // super-hod-approve) as a safety net for entries that finalize via
      // those routes instead — skip if this GM already has one of these 2
      // auto-generated invoices so re-finalizing never creates duplicates.
      const existing = await pool.query(
        `SELECT 1 FROM drm.product_posting_invoices WHERE gm_id = $1 AND invoice_type = $2 LIMIT 1`,
        [gmId, svc.invoiceType],
      );
      if ((existing.rowCount ?? 0) > 0) continue;
      await pool.query(
        `INSERT INTO drm.product_posting_invoices (
          amount,
          sales_exec_id,
          customer_id,
          project_name,
          company_name,
          status,
          gm_id,
          invoice_type,
          auto_generated,
          generated_by,
          generated_at
        ) VALUES (
          0,
          $1,
          $2,
          $3,
          $4,
          'PENDING_HOD',
          $5,
          $6,
          true,
          $7,
          now()
        )`,
        [
          ownerUserId,
          customerId || null,
          svc.projectName,
          companyName || null,
          gmId,
          svc.invoiceType,
          ownerUserId
        ]
      );
    } catch (e) {
      console.error(`[gm-invoice-generation] failed to generate ${svc.projectName} for GM ${gmId}:`, e);
    }
  }
};

export const revertGmInvoicesToHodOnReject = async (gmId: string, actorUserId: string, req?: any) => {};

export const generateInvoicesAfterFinalGmApproval = async (gmId: string, actorUserId: string, req?: any) => {
  try {
    const { rows } = await pool.query(`
      SELECT 
        c.id as customer_id, 
        gm.company_name, 
        gm.created_by,
        -- Same New / Rc / Ec rule as the GM type shown elsewhere (dollar system receipts).
        CASE
          WHEN gm.renwal::text = '1' OR gm.entry_type = '1' OR gm.entry_type ILIKE 'New%' OR gm.gm_type::text = '1' OR gm.gm_type::text ILIKE 'New%' THEN 'New'
          WHEN gm.renwal::text = '0' OR gm.entry_type = '0' OR gm.entry_type ILIKE 'Rc%' OR gm.entry_type ILIKE 'Renew%' OR gm.gm_type::text = '0' OR gm.gm_type::text ILIKE 'Rc%' THEN 'Rc'
          WHEN gm.renwal::text = '2' OR gm.entry_type = '2' OR gm.entry_type ILIKE 'Ec%' OR gm.gm_type::text = '2' OR gm.gm_type::text ILIKE 'Ec%' THEN 'Ec'
          WHEN gm.renwal::text = '3' OR gm.entry_type = '3' OR gm.entry_type ILIKE 'Rc-Up%' OR gm.gm_type::text = '3' OR gm.gm_type::text ILIKE 'Rc-Up%' THEN 'Rc-Up'
          ELSE 'Unknown'
        END AS gm_kind
      FROM drm.gm_entries gm 
      LEFT JOIN drm.customers c ON gm.drm_id = c.drm_id 
      WHERE gm.id = $1
    `, [gmId]);
    if (rows.length === 0) return { synced: 0 };
    const gm = rows[0];

    // Only a NEW customer (NC) GM gets the auto Minisite / Listing Page invoices (and so the
    // projects made from them). Renewal (RC), expired (EC) and Rc-Up GMs do not.
    if (gm.gm_kind !== "New") {
      console.log(`[gm-invoice-generation] GM ${gmId} is ${gm.gm_kind}, not New: no auto invoices`);
      return { synced: 0, skipped: "not_new" };
    }

    await generateDefaultInvoicesForGm({
      gmId,
      customerId: gm.customer_id,
      companyName: gm.company_name,
      ownerUserId: gm.created_by // The sales executive who created the GM
    });
    return { synced: 1 };
  } catch (err) {
    console.error("[gm-invoice-generation] Failed in generateInvoicesAfterFinalGmApproval:", err);
    return { synced: 0 };
  }
};

export const syncGmInvoicesAfterHodApproval = async (gmId: string, actorUserId: string, req?: any) => {
  return { synced: 0 };
};
