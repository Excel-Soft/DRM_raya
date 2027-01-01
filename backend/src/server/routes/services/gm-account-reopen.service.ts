import { pool } from "../../db";

/**
 * Sends an Account-Rejected GM back to the Account Manager's approval queue
 * (approval_status 'pending_managers', account_manager_status 'pending'), so
 * Accounts can approve it again through the normal Approve flow.
 *
 * Used by:
 *  - POST /api/gm-pool/:id/account-manager-reopen (Accounts re-opens it by hand)
 *  - Super HOD approving an edit request on a GM that Accounts had rejected.
 *
 * Only a GM the HOD approved is re-opened: an old-DRM GM rejected before HOD
 * approval has nothing for Accounts to approve. `extraWhere` / `params` let the
 * caller add its own scope clause (params[0] must be the GM id).
 */
export async function reopenAccountRejectedGm(opts: {
  id: string;
  actorUserId: string;
  note: string;
  extraWhere?: string;
  params?: any[];
}): Promise<{ id: string; drm_id: string | null; company_name: string | null } | null> {
  const params = opts.params ?? [opts.id];
  params.push(opts.note);
  const noteIdx = params.length;
  const { rows } = await pool.query(
    `UPDATE drm.gm_entries
        SET approval_status = 'pending_managers',
            account_manager_status = 'pending',
            final_status = NULL,
            accountant_status = CASE WHEN lower(coalesce(accountant_status, '')) = 'rejected' THEN NULL ELSE accountant_status END,
            status = CASE WHEN status = 'Rejected' THEN 'Pending'::drm.gm_entry_status ELSE status END,
            account_manager_approved_at = NULL,
            account_manager_approved_by = NULL,
            notes = coalesce(notes, '') || ' [' || $${noteIdx}::text || ']',
            updated_at = NOW()
      WHERE id = $1
        AND lower(coalesce(account_manager_status, '')) = 'rejected'
        AND lower(coalesce(hod_status, '')) = 'approved'
        AND coalesce(is_deleted, false) = false
        AND coalesce(is_refunded, false) = false
        ${opts.extraWhere ?? ""}
      RETURNING id, drm_id, company_name`,
    params,
  );
  return rows[0] ?? null;
}
