import type { Request } from "express";
import { pool } from "../db";
import { ApiError } from "./api-error";
import {
  getRequestRole,
  getRequestUserId,
  assertCanEditCustomer,
} from "./ownership";
import { computeExpiryState } from "./service-expiry";
import { normalizeRole, ROLES } from "./role-utils";
import { getConfig } from "../services/gm-sales-config.service";

export const SERVICE_RENEWAL_WORKFLOW_ROLES = [
  ROLES.SERVICE_MANAGER,
  ROLES.SERVICE_EXECUTIVE,
] as const;

export function isServiceRenewalWorkflowRole(role: string | null | undefined): boolean {
  const n = normalizeRole(role || "");
  return (SERVICE_RENEWAL_WORKFLOW_ROLES as readonly string[]).includes(n);
}

/** RC / renewal entry types (legacy renwal=0). */
export function isRcGmEntryType(entryType: string | null | undefined): boolean {
  const t = (entryType || "").trim().toLowerCase();
  if (!t) return false;
  // Legacy drm.gm_entries.entry_type: 0/1 often map to new vs renewal RC rows.
  if (t === "0" || t === "1" || t === "renewal") return true;
  return t.startsWith("rc");
}

export async function customerHasActiveGm(customerId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `SELECT 1
       FROM drm.gm_entries
      WHERE customer_id = $1::uuid
        AND coalesce(is_deleted, false) = false
        AND lower(coalesce(status::text, '')) NOT IN ('rejected', 'cancelled', 'withdrawn')
      LIMIT 1`,
    [customerId],
  );
  return (rowCount ?? 0) > 0;
}

/** Service RC GM on a customer who already has a GM — assigned rep or Service Manager. */
async function canServiceRoleRenewExistingMembership(
  req: Request,
  customerId: string,
): Promise<boolean> {
  const role = getRequestRole(req);
  if (role === ROLES.SERVICE_MANAGER) return true;
  const userId = getRequestUserId(req);
  if (!userId) return false;
  if (await isServiceStaffAssignedToCustomer(userId, customerId)) return true;
  if (role === ROLES.SERVICE_EXECUTIVE) {
    const { rowCount } = await pool.query(
      `SELECT 1 FROM quotations q
        WHERE q.customer_id::text = $1::text
          AND q.created_by::text = $2::text
          AND q.hod_status = 'approved'
          AND q.converted_gm_id IS NULL
        LIMIT 1`,
      [customerId, userId],
    );
    return (rowCount ?? 0) > 0;
  }
  return false;
}

export async function isServiceDepartmentRenewalGmEnabled(): Promise<boolean> {
  try {
    const { config } = await getConfig();
    return config.serviceExecutiveCanCreateGM === true;
  } catch {
    return false;
  }
}

export async function getCustomerServiceExpiryDate(
  customerId: string,
): Promise<Date | null> {
  const sc = await pool.query(
    `SELECT expiry_date
       FROM drm.service_customers
      WHERE customer_id = $1::uuid
      ORDER BY expiry_date DESC NULLS LAST
      LIMIT 1`,
    [customerId],
  );
  if (sc.rows[0]?.expiry_date) {
    return new Date(sc.rows[0].expiry_date);
  }

  const gm = await pool.query(
    `SELECT expiry_date, account_bv_date
       FROM drm.gm_entries
      WHERE customer_id = $1::uuid
        AND coalesce(is_deleted, false) = false
      ORDER BY coalesce(account_bv_date::timestamp, created_at) DESC NULLS LAST
      LIMIT 1`,
    [customerId],
  );
  const row = gm.rows[0];
  if (row?.expiry_date) return new Date(row.expiry_date);
  const bv = row?.account_bv_date;
  if (bv) {
    const d = new Date(bv);
    if (!Number.isNaN(d.getTime())) {
      d.setFullYear(d.getFullYear() + 1);
      return d;
    }
  }
  return null;
}

export async function getCustomerRenewalExpiryState(
  customerId: string,
): Promise<"active" | "expiring" | "expired" | "unknown"> {
  const expiry = await getCustomerServiceExpiryDate(customerId);
  return computeExpiryState(expiry, 3);
}

export async function isCustomerInServiceRenewalWindow(
  customerId: string,
): Promise<boolean> {
  return (await getCustomerRenewalExpiryState(customerId)) === "expiring";
}

export async function isServiceStaffAssignedToCustomer(
  userId: string,
  customerId: string,
): Promise<boolean> {
  const poolRow = await pool.query(
    `SELECT 1
       FROM drm.service_pool_entries
      WHERE customer_id = $1::uuid
        AND status = 'active'::drm.service_pool_status
        AND (
          service_person_id::text = $2::text
          OR sales_person_id::text = $2::text
        )
      LIMIT 1`,
    [customerId, userId],
  );
  if (poolRow.rowCount) return true;

  const sc = await pool.query(
    `SELECT 1
       FROM drm.service_customers
      WHERE customer_id = $1::uuid
        AND assigned_to::text = $2::text
      LIMIT 1`,
    [customerId, userId],
  );
  return (sc.rowCount ?? 0) > 0;
}

/**
 * Service Manager / Executive may run the renewal workflow (follow-up →
 * quotation → RC GM) only on assigned customers in the last 3 months before expiry.
 */
export async function assertServiceRenewalWorkflowAccess(
  req: Request,
  customerId: string,
): Promise<void> {
  const role = getRequestRole(req);
  if (!isServiceRenewalWorkflowRole(role)) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Only Service Manager or Service Executive may use the membership renewal workflow.",
    );
  }
  const userId = getRequestUserId(req);
  if (!userId) {
    throw new ApiError(401, "UNAUTHORIZED", "Not authenticated.");
  }
  if (!(await isServiceStaffAssignedToCustomer(userId, customerId))) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "This customer is not assigned to you in the service pool.",
    );
  }
  if (!(await isCustomerInServiceRenewalWindow(customerId))) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "RC renewal is only allowed in the last 3 months before membership expiry.",
    );
  }
}

/**
 * KWA top-up GM by Service Manager / Executive: not a renewal, so no RC type or
 * expiry-window rule — only the service GM switch and access to the customer
 * (manager, assigned rep, or executive with an HOD-approved quotation).
 */
export async function assertCanCreateServiceKwaGm(
  req: Request,
  customerId: string,
): Promise<void> {
  if (!(await isServiceDepartmentRenewalGmEnabled())) {
    throw new ApiError(403, "FORBIDDEN", "Service department GM creation is not enabled.");
  }
  if (!(await canServiceRoleRenewExistingMembership(req, customerId))) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "This customer is not assigned to you in the service pool and has no approved quotation of yours.",
    );
  }
}

/** Same as workflow access plus server config + RC entry type (GM create). */
export async function assertCanCreateServiceRenewalGm(
  req: Request,
  customerId: string,
  entryType: string,
): Promise<void> {
  if (!(await isServiceDepartmentRenewalGmEnabled())) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Service department GM creation is not enabled.",
    );
  }
  if (!isRcGmEntryType(entryType)) {
    throw new ApiError(
      400,
      "INVALID_GM_TYPE",
      "Service renewal must use an RC / Renewal GM type (not New).",
    );
  }
  if (
    (await customerHasActiveGm(customerId)) &&
    (await canServiceRoleRenewExistingMembership(req, customerId))
  ) {
    return;
  }
  await assertServiceRenewalWorkflowAccess(req, customerId);
}

export async function canBypassActiveGmForServiceRenewal(
  req: Request,
  customerId: string | null | undefined,
  entryType: string | null | undefined,
): Promise<boolean> {
  if (!customerId) return false;
  const role = getRequestRole(req);
  if (!isServiceRenewalWorkflowRole(role)) return false;
  if (!(await isServiceDepartmentRenewalGmEnabled())) return false;
  if (!isRcGmEntryType(entryType || "")) return false;
  if (
    (await customerHasActiveGm(customerId)) &&
    (await canServiceRoleRenewExistingMembership(req, customerId))
  ) {
    return true;
  }
  try {
    await assertServiceRenewalWorkflowAccess(req, customerId);
    return true;
  } catch {
    return false;
  }
}

/** Service RC renewal may add follow-ups even when sales logged one in the last 60 days. */
export async function canBypassFollowupExclusivityLock(
  req: Request,
  customerId: string,
): Promise<boolean> {
  try {
    await assertServiceRenewalWorkflowAccess(req, customerId);
    return true;
  } catch {
    return false;
  }
}

export async function assertCanEditCustomerOrServiceRenewal(
  req: Request,
  customerId: string,
  resource = "customer",
): Promise<string | null> {
  try {
    return await assertCanEditCustomer(req, customerId, resource);
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) {
      await assertServiceRenewalWorkflowAccess(req, customerId);
      return null;
    }
    throw err;
  }
}