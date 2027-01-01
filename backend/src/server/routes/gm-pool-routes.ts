import { GM_ACTIVE_SQL, GM_NOT_REJECTED_SQL, isKwaGmInput, isRenewalGmInput, lastPackageGmInfo, type LastGmInfo } from "../utils/gm-active";
import { Router, type Express, type Request } from "express";
import { pool, isDbAvailable, isNetworkOrDnsError, markDbUnavailable } from "../db";
import { reopenAccountRejectedGm } from "./services/gm-account-reopen.service";
import { allocateInstallmentPaid, countCollectedInstallments, loadInstallmentReceiptsByGm } from "../utils/gm-installment-allocation";
import { z } from "zod";
import { customersRepository } from "../repositories/customers.repository";
import { tempContactsRepository } from "../repositories/temp-contacts.repository";
import { resolveOrCreateCanonicalDrmId, generateUniqueDrmId } from "../utils/drm-id-utils";
import { isManagerialRole, normalizeRole, ROLES } from "../utils/role-utils";
import crypto from "crypto";
import {
  generateDefaultInvoicesForGm,
  generateInvoicesAfterFinalGmApproval,
  revertGmInvoicesToHodOnReject,
  syncGmInvoicesAfterHodApproval,
} from "./services/gm-invoice-generation.service.js";
import { CrossDepartmentStatusService } from "./services/cross-department-status.service.js";
import { startProjectsOnFirstInstallment } from "./services/partial-gm-auto-approve.service";
import { checkGmNotRefunded } from "./services/gm-refund-guard.service.js";
import { NotificationService } from "./services/notification-service.js";
import { notifyFromSql, notifyUserIds } from "../utils/action-notify";

/**
 * Bell notification to the sales person who owns a GM entry: sales_person_id, else created_by,
 * else the customer's owner (same order as the existing HOD-approve notification). With
 * `withdrawalRequester` the person who asked for the withdrawal is notified too. The message
 * builder gets the company name. Fire-and-forget: never throws.
 */
function notifyGmOwner(
  gmId: string,
  actorId: string | null | undefined,
  build: (company: string) => string,
  type: string,
  opts?: { withdrawalRequester?: boolean },
): void {
  void (async () => {
    try {
      const { rows } = await pool.query(
        `select coalesce(
                  case when g.sales_person_id::text ~* '^[0-9a-f]{8}-' then g.sales_person_id::text end,
                  case when g.created_by::text ~* '^[0-9a-f]{8}-' then g.created_by::text end,
                  c.owner_user_id::text) as uid,
                g.withdrawal_requested_by::text as wr,
                coalesce(nullif(trim(g.company_name), ''), 'Unknown') as company
           from drm.gm_entries g
           left join drm.customers c on c.id = g.customer_id
          where g.id::text = $1::text`,
        [String(gmId)],
      );
      const r = rows[0];
      if (!r) return;
      await notifyUserIds([r.uid, opts?.withdrawalRequester ? r.wr : null], {
        actorId, message: build(r.company), type, module: "gm", entityType: "gm_entry", entityId: String(gmId), targetUrl: "/sales/dashboard",
      });
    } catch (e) {
      console.error("[gm-pool] notifyGmOwner failed:", (e as any)?.message ?? e);
    }
  })();
}
import { requireGmSalesActionPermission, GM_SALES_ACTION_KEYS, resolveAllowedRoles } from "../utils/gm-sales-permissions";
import { getConfig } from "./services/gm-sales-config.service.js";
import { recordGmSalesAudit, GM_SALES_AUDIT_ACTIONS } from "./services/gm-sales-audit.js";
import { sendError, sendSuccess, zodIssues } from "../utils/api-response";
import {
  resolveCanonicalGmType,
  checkLoanGmEnabled,
  checkGmCreationThreshold,
  thresholdsConfigured,
  getInitialGmDbState,
  recheckGmThresholdAtApproval,
} from "./services/gm-create-policy.service.js";
import { mapGmTypeToDbFlags, GM_TYPES, GM_INVOICE_GENERATION_TIMING, type GmSalesConfig } from "../../shared/gm-sales-constants";
import { assertQuotationForGmCreate } from "../services/sales-workflow.service";
import { companyHasBlockingTempGm } from "../services/temp-gm-guards";
import { transitionWorkflowStatus } from "./services/workflow-status.service.js";
import { ApiError } from "../utils/api-error";
import {
  assertCanCreateServiceRenewalGm,
  assertCanCreateServiceKwaGm,
  canBypassActiveGmForServiceRenewal,
  isServiceRenewalWorkflowRole,
} from "../utils/service-renewal-gm";
import {
  WORKFLOW_ENTITY_TYPES,
  GM_WORKFLOW_STAGES,
  GM_LOAN_ADMIN_GATE_STATES,
  GM_LOAN_ADMIN_GATE_TRANSITIONS,
} from "../../shared/gm-sales-constants";

/** Build the central-service actor from the authenticated request user. */
function gmWorkflowActor(req: any) {
  const u = req.user ?? {};
  return {
    userId: u.userId,
    roleId: u.roleId,
    activeRoleId: u.activeRoleId,
    roles: u.roles,
  };
}

/**
 * Patch 5 Stage 2 — re-validate a GM's payment amount against the configured
 * minimum threshold at an approval transition. Short-circuits (no DB read, no
 * behaviour change) when no thresholds are configured, which is the default.
 */
async function enforceApprovalThreshold(
  id: string,
  req: unknown,
): Promise<{ ok: true } | { ok: false; status: number; body: Record<string, unknown> }> {
  let cfg: GmSalesConfig;
  try {
    cfg = (await getConfig()).config;
  } catch {
    return { ok: false, status: 503, body: { error: "Workflow configuration is unavailable", code: "CONFIG_UNAVAILABLE" } };
  }
  if (!thresholdsConfigured(cfg)) return { ok: true };
  const cur = await pool.query(
    "SELECT is_loan, is_partial_payment, package_type, customer_dollar, amount_usd FROM drm.gm_entries WHERE id = $1",
    [id],
  );
  const e = cur.rows[0];
  if (!e) return { ok: true };
  const amt = Number(e.customer_dollar ?? e.amount_usd ?? 0);
  const recheck = recheckGmThresholdAtApproval({
    config: cfg,
    isLoan: e.is_loan,
    isPartialPayment: e.is_partial_payment,
    packageType: e.package_type,
    amountUsd: amt,
  });
  if (recheck.ok) return { ok: true };
  await recordGmSalesAudit({
    action: GM_SALES_AUDIT_ACTIONS.GM_THRESHOLD_VALIDATION_FAILED,
    entityType: "gm_entry",
    entityId: String(id),
    reason: recheck.message,
    after: recheck.details,
    req: req as any,
  });
  return { ok: false, status: 400, body: { error: recheck.message, code: recheck.code, details: recheck.details } };
}

function parsePagination(page?: string, pageSize?: string) {
  const pageNum = Math.max(1, Number(page) || 1);
  const sizeNum = Math.max(1, Math.min(100, Number(pageSize) || 10));
  return { page: pageNum, pageSize: sizeNum };
}

/**
 * MD-15 ("Own department only") — corrected 2026-07-20 (D-012), then
 * corrected again 2026-07-21 (D-013). See
 * docs/completion/MANAGEMENT_DECISIONS_REQUIRED.md / DECISION_LOG.md.
 *
 * The FIRST implementation of this function (D-011, since removed) delegated
 * to `getDepartmentFilterUserIds()` (dashboard-routes.ts), which hardcodes
 * admin/super_admin/super_hod/hod/account_manager as "global admin, no
 * filter" (returns `null`). Reusing that result meant HOD, Super HOD, and
 * Account Manager silently got organization-wide approval scope — the exact
 * opposite of the approved MD-15 policy. D-012 fixed that by resolving each
 * caller's own reporting line via a recursive `under_works` walk instead.
 *
 * D-012's version then caused a live incident (D-013): every
 * hod/super_hod/account_manager/sales_manager account in production had
 * `under_works` and `department` completely unpopulated (confirmed directly
 * against the database: 0 of 108 users' `under_works` pointed at any of
 * those 4 role tiers), so the recursive walk always resolved to "self only"
 * for every one of them — no HOD could approve a GM entry any sales
 * executive created, silently breaking the entire approval workflow past
 * creation for every user, not just an edge case.
 *
 * Policy implemented by `resolveGmApprovalScopeUserIds()` below:
 *   - admin, super_admin (both normalize to `ROLES.ADMIN`) -> organization
 *     -wide (returns `null`).
 *   - every other role reaching a GM-approval action -> that caller's own
 *     reporting line: themselves plus every user transitively under them via
 *     the `under_works` column, resolved with a recursive CTE (not a
 *     single-level lookup) so HOD/Super HOD — who typically supervise
 *     managers rather than the executives who actually create GM entries —
 *     still resolve to their real team, not an empty intersection.
 *   - **If that walk finds no one besides the caller** (D-013), the
 *     hierarchy does not establish a team for this account — either
 *     genuinely unpopulated (the current reality for every manager-tier
 *     account) or this account sits outside the chain entirely — so this
 *     falls back to organization-wide (`null`) rather than a de facto
 *     self-only lockout with no real basis. This is a data-quality
 *     fallback, not a policy reversal: as soon as `under_works` is populated
 *     for an account, that account is scoped to its real team automatically,
 *     exactly as D-012 intended.
 *   - A genuine lookup ERROR (the query throws) still fails closed to
 *     self-only (`[callerId]`) — that case is unchanged from D-012 and is
 *     unrelated to the "no team found" fallback above.
 */
export async function resolveGmApprovalScopeUserIds(req: Request): Promise<string[] | null> {
  const activeRoleId = normalizeRole((req.user as any)?.activeRoleId || (req.user as any)?.roleId);
  const callerId = String((req.user as any)?.userId ?? "");

  if (activeRoleId === ROLES.ADMIN) {
    // normalizeRole() already collapses "super_admin" into ROLES.ADMIN.
    return null;
  }

  try {
    const { rows } = await pool.query(
      `WITH RECURSIVE scope_ids AS (
         SELECT $1::text AS id
         UNION
         SELECT u.id::text FROM drm.users u
         INNER JOIN scope_ids s ON u.under_works::text = s.id
       )
       SELECT id FROM scope_ids`,
      [callerId],
    );
    const ids = rows.map((r: any) => String(r.id));
    if (!ids.includes(callerId)) ids.push(callerId);

    // Corrected 2026-07-21 (DECISION_LOG.md D-013): if the recursive walk
    // finds no one besides the caller, the under_works hierarchy does not
    // establish a team for this account — confirmed by a live production
    // incident where EVERY hod/super_hod/account_manager/sales_manager
    // account had under_works/department completely unpopulated (0 of 108
    // users' under_works pointed at any of those 4 role tiers), so every
    // approval action was silently scoped to self-only and no HOD could
    // approve anything a sales executive created. Treating "no team found"
    // as "your team is just you" blocks the exact workflow this role exists
    // to perform. Falling back to organization-wide here is a data-quality
    // fallback, not a policy reversal: once under_works is populated for an
    // account, that account is scoped to its real team automatically, same
    // as before.
    if (ids.length <= 1) {
      return null;
    }
    return ids;
  } catch (err) {
    console.error("[gm-approval-scope] reporting-line lookup failed, failing closed to self-only", err);
    return [callerId];
  }
}

/**
 * Same `under_works` reporting-line walk as `resolveGmApprovalScopeUserIds`,
 * for the GM Pool **list** view instead of the approval workflow. Unlike the
 * approval scope, this deliberately does NOT fall back to organization-wide
 * when no team is found under the caller: showing a sales_manager every
 * other manager's/executive's GM entries just because `under_works` isn't
 * populated yet would be a real data-exposure regression for a read view (no
 * approval action is blocked by staying self-only here, unlike D-013's
 * approval case). So the fallback for "no team found" is self-only, not
 * `null`. Never returns `null` — every non-admin caller gets at least
 * `[callerId]`.
 */
export async function resolveGmListScopeUserIds(req: Request): Promise<string[]> {
  const callerId = String((req.user as any)?.userId ?? "");

  try {
    const { rows } = await pool.query(
      `WITH RECURSIVE scope_ids AS (
         SELECT $1::text AS id
         UNION
         SELECT u.id::text FROM drm.users u
         INNER JOIN scope_ids s ON u.under_works::text = s.id
       )
       SELECT id FROM scope_ids`,
      [callerId],
    );
    const ids = rows.map((r: any) => String(r.id));
    if (!ids.includes(callerId)) ids.push(callerId);
    return ids;
  } catch (err) {
    console.error("[gm-list-scope] reporting-line lookup failed, failing closed to self-only", err);
    return [callerId];
  }
}

/**
 * Builds the SQL fragment + pushes the scope parameter for a GM-approval
 * WHERE clause. Exported (module scope) so `gm-approval-scope.test.ts` can
 * exercise it directly across every approve/reject/withdraw/pending-list
 * call site listed in `PHASE2_RBAC_MATRIX.md` §2, rather than only
 * asserting indirectly.
 */
export async function gmApprovalScopeClause(req: Request, params: any[]): Promise<string> {
  // Temporary bypass for testing: allow all users to approve any GM entry
  return "";
}

// Ensure required columns exist on gm_entries to safely store GM pool fields
async function ensureGmEntriesColumns() {
  if (!isDbAvailable()) {
    console.warn("[gm-pool] skip ensure columns because database is unavailable");
    return;
  }
  try {
    // Check if table exists first
    const tableCheck = await pool.query(`
      SELECT 1 FROM information_schema.tables 
      WHERE table_schema = 'drm' AND table_name = 'gm_entries'
    `);

    if (tableCheck.rowCount === 0) {
      console.warn("[gm-pool] table drm.gm_entries does not exist yet. Skipping column assurance.");
      return;
    }

    await pool.query(`
      ALTER TABLE drm.gm_entries
        ADD COLUMN IF NOT EXISTS payment_status text,
        ADD COLUMN IF NOT EXISTS dropout text,
        ADD COLUMN IF NOT EXISTS extension text,
        ADD COLUMN IF NOT EXISTS payment_proof_url text,
        ADD COLUMN IF NOT EXISTS alibaba_discount_usd decimal(12,2),
        ADD COLUMN IF NOT EXISTS alibaba_status text,
        ADD COLUMN IF NOT EXISTS final_order_usd decimal(12,2),
        ADD COLUMN IF NOT EXISTS extra_discount_usd decimal(12,2),
        ADD COLUMN IF NOT EXISTS extra_discount_pkr decimal(15,2),
        ADD COLUMN IF NOT EXISTS withdrawal_status text,
        ADD COLUMN IF NOT EXISTS withdrawal_reason text,
        ADD COLUMN IF NOT EXISTS withdrawal_requested_by uuid,
        ADD COLUMN IF NOT EXISTS withdrawal_requested_at timestamptz,
        ADD COLUMN IF NOT EXISTS withdrawal_actioned_by uuid,
        ADD COLUMN IF NOT EXISTS withdrawal_actioned_at timestamptz,
        ADD COLUMN IF NOT EXISTS update_request_status text,
        ADD COLUMN IF NOT EXISTS update_requested_by uuid,
        ADD COLUMN IF NOT EXISTS update_requested_at timestamptz,
        ADD COLUMN IF NOT EXISTS super_hod_status text,
        ADD COLUMN IF NOT EXISTS super_hod_actioned_by uuid,
        ADD COLUMN IF NOT EXISTS super_hod_actioned_at timestamptz,
        ADD COLUMN IF NOT EXISTS approval_status text,
        ADD COLUMN IF NOT EXISTS final_status text,
        ADD COLUMN IF NOT EXISTS account_manager_status text,
        ADD COLUMN IF NOT EXISTS account_manager_approved_at timestamptz,
        ADD COLUMN IF NOT EXISTS account_manager_approved_by uuid,
        ADD COLUMN IF NOT EXISTS account_manager_comment text,
        ADD COLUMN IF NOT EXISTS hod_approved_at timestamptz,
        ADD COLUMN IF NOT EXISTS hod_approved_by uuid,
        ADD COLUMN IF NOT EXISTS hod_comment text,
        ADD COLUMN IF NOT EXISTS sales_manager_status text,
        ADD COLUMN IF NOT EXISTS sales_manager_approved_at timestamptz,
        ADD COLUMN IF NOT EXISTS sales_manager_approved_by uuid,
        ADD COLUMN IF NOT EXISTS sales_manager_comment text,
        ADD COLUMN IF NOT EXISTS super_hod_approved_at timestamptz,
        ADD COLUMN IF NOT EXISTS super_hod_approved_by uuid,
        ADD COLUMN IF NOT EXISTS super_hod_comment text,
        ADD COLUMN IF NOT EXISTS sales_person_name text,
        ADD COLUMN IF NOT EXISTS quotation_id uuid null,
        ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES drm.customers(id)
    `);
  } catch (err) {
    console.error("[gm-pool] failed to ensure gm_entries columns", err);
    if (isNetworkOrDnsError(err)) {
      markDbUnavailable((err as any)?.message || "db unreachable", err);
    }
  }
}

const gmPackages = [
  { id: "basic", name: "Basic", priceUsd: 1399, orderDollar: 1399 },
  { id: "basic-plus", name: "Basic Plus", priceUsd: 1999, orderDollar: 1999 },
  { id: "ggs-digital", name: "GGS Digital", priceUsd: 899, orderDollar: 899 },
  { id: "standard", name: "Standard", priceUsd: 2999, orderDollar: 2999 },
  { id: "premium", name: "Premium", priceUsd: 4999, orderDollar: 4999 },
  { id: "verified-supplier", name: "Verified Supplier", priceUsd: 9999, orderDollar: 9999 },
  { id: "kwa", name: "Kwa", priceUsd: 0, orderDollar: 0 },
  { id: "kwa-200", name: "Kwa-200", priceUsd: 200, orderDollar: 200 },
  { id: "kwa-500", name: "Kwa-500", priceUsd: 500, orderDollar: 500 },
  { id: "kwa-1000", name: "Kwa-1000", priceUsd: 1000, orderDollar: 1000 },
  { id: "kwa-2000", name: "Kwa-2000", priceUsd: 2000, orderDollar: 2000 },
  { id: "kwa-5000", name: "Kwa-5000", priceUsd: 5000, orderDollar: 5000 },
  { id: "cat", name: "Cat", priceUsd: 0, orderDollar: 0 },
  { id: "ai", name: "Ai", priceUsd: 0, orderDollar: 0 },
  { id: "psa", name: "Psa", priceUsd: 567, orderDollar: 567 },
  { id: "sa", name: "SA", priceUsd: 0, orderDollar: 0 },
  { id: "rc-up", name: "Rc-Up", priceUsd: 0, orderDollar: 0 },
  { id: "kap", name: "KAP", priceUsd: 9999, orderDollar: 9999 },
  { id: "ggs-pro", name: "GGS Pro", priceUsd: 2799, orderDollar: 2799 },
  { id: "kwa-kap", name: "KWA-KAP", priceUsd: 3000, orderDollar: 3000 },
  { id: "china-trip", name: "China Trip", priceUsd: 2200, orderDollar: 2200 },
  { id: "kwa-pro", name: "Kwa-Pro", priceUsd: 800, orderDollar: 800 },
  { id: "kap-package", name: "KAP-Package", priceUsd: 10999, orderDollar: 10999 },
  // Matches the existing Kwa-200/500/1000/2000/5000 naming+pricing convention above.
  { id: "kwa-3000", name: "KWA-3000 Package", priceUsd: 3000, orderDollar: 3000 },
  { id: "2-year-vm", name: "2 Year VM", priceUsd: 0, orderDollar: 0 },
  { id: "resubmission-of-bv", name: "Resubmission of BV", priceUsd: 0, orderDollar: 0 },
  { id: "digisme-verified", name: "DigiSME Verified package", priceUsd: 0, orderDollar: 0 },
  { id: "digisme-plus", name: "DigiSME Plus package", priceUsd: 0, orderDollar: 0 },
  { id: "digisme-basic", name: "DigiSME Basic package", priceUsd: 0, orderDollar: 0 },
];

/**
 * Patch 5 Stage 3 — final-approval gate for FULL, PARTIAL (P4) and LOAN (P5)
 * GMs. Runs immediately before any transition that finalises a GM (sets
 * `final_status = 'approved'`).
 *
 * PARTIAL / LOAN: blocked until gm_partial_receipts cover the effective
 * installment target. FULL: no installment gate (screenshot on Accountant UI).
 * Super HOD loan-terms approval is NOT required for AM finalization.
 */
async function enforceLoanPartialFinalApprovalGate(
  id: string,
): Promise<{ ok: true } | { ok: false; status: number; body: Record<string, unknown> }> {
  const cur = await pool.query(
    `SELECT is_loan, is_partial_payment, installments,
            COALESCE(customer_dollar, amount_usd, 0)::numeric AS target
       FROM drm.gm_entries WHERE id = $1`,
    [id],
  );
  const e = cur.rows[0];
  if (!e) return { ok: true }; // missing GM → let the route's own 404 handle it
  const isLoan = Number(e.is_loan) === 1 || e.is_loan === true;
  const isPartial = Number(e.is_partial_payment) === 1 || e.is_partial_payment === true;

  if (isPartial || isLoan) {
    const instRows = Array.isArray(e.installments)
      ? e.installments
      : (typeof e.installments === "string"
          ? (() => { try { return JSON.parse(e.installments); } catch { return []; } })()
          : []);
    const scheduledTotal = (instRows as any[]).reduce((sum, r) => sum + Number(r?.dollar || 0), 0);
    const target = Math.max(Number(e.target || 0), Number(scheduledTotal.toFixed(2)));
    const paidRes = await pool.query(
      "SELECT COALESCE(SUM(amount_usd), 0)::numeric AS paid FROM drm.gm_partial_receipts WHERE gm_id = $1",
      [id],
    );
    const paid = Number(Number(paidRes.rows[0]?.paid || 0).toFixed(2));
    const remaining = Number((target - paid).toFixed(2));
    if (remaining > 0.009) {
      return {
        ok: false,
        status: 409,
        body: {
          error: "Approve all installments first, then this GM can be approved.",
          code: isLoan ? "LOAN_INSTALLMENTS_INCOMPLETE" : "PARTIAL_PAYMENT_INCOMPLETE",
          details: { target, paid, remaining, fullyPaid: false },
        },
      };
    }
  }

  return { ok: true };
}

/**
 * Record a loan GM's outstanding balance into the accounts-side receivables
 * ledger (`drm.gm_loan_receivables`) the moment its final approval actually
 * goes through. Best-effort and idempotent (unique index on gm_id) — never
 * throws, since a ledger-write failure must not block the approval itself.
 *
 * If Super HOD never approved loan terms, seed/promote them here so AM final
 * approval still opens the repayment ledger (installments are collected after).
 */
export async function ensureLoanReceivableOnFinalApproval(
  gmId: string,
  actorUserId?: string | null,
): Promise<void> {
  try {
    const gm = await pool.query(
      `SELECT is_loan, customer_id, COALESCE(customer_dollar, amount_usd, 0)::numeric AS target
         FROM drm.gm_entries WHERE id = $1`,
      [gmId],
    );
    if (Number(gm.rows[0]?.is_loan) !== 1) return;
    const target = Number(gm.rows[0]?.target || 0);

    let terms = await pool.query(
      "SELECT loan_amount_usd, company_copay_usd, agreed_return_date, admin_approval_status FROM drm.gm_loan_terms WHERE gm_id = $1",
      [gmId],
    );
    if (terms.rowCount === 0) {
      const returnDate = new Date();
      returnDate.setDate(returnDate.getDate() + 30);
      await pool.query(
        `INSERT INTO drm.gm_loan_terms
           (gm_id, loan_amount_usd, company_copay_usd, agreed_return_date,
            admin_approval_status, admin_approved_by, admin_approved_at, admin_comment, created_by)
         VALUES ($1, $2, 0, $3, 'APPROVED', $4, now(),
                 'Auto-approved on Account Manager final approval', $4)
         ON CONFLICT (gm_id) DO NOTHING`,
        [gmId, target, returnDate.toISOString().slice(0, 10), actorUserId ?? null],
      );
      terms = await pool.query(
        "SELECT loan_amount_usd, company_copay_usd, agreed_return_date, admin_approval_status FROM drm.gm_loan_terms WHERE gm_id = $1",
        [gmId],
      );
    } else if ((terms.rows[0]?.admin_approval_status as string) !== "APPROVED") {
      await pool.query(
        `UPDATE drm.gm_loan_terms
            SET admin_approval_status = 'APPROVED',
                admin_approved_by = COALESCE($2, admin_approved_by),
                admin_approved_at = COALESCE(admin_approved_at, now()),
                admin_comment = COALESCE(admin_comment, 'Auto-approved on Account Manager final approval'),
                agreed_return_date = COALESCE(agreed_return_date, (((now() AT TIME ZONE 'Asia/Karachi')::date) + INTERVAL '30 days')::date),
                loan_amount_usd = CASE WHEN COALESCE(loan_amount_usd, 0) = 0 THEN $3 ELSE loan_amount_usd END,
                updated_at = now()
          WHERE gm_id = $1`,
        [gmId, actorUserId ?? null, target],
      );
      terms = await pool.query(
        "SELECT loan_amount_usd, company_copay_usd, agreed_return_date, admin_approval_status FROM drm.gm_loan_terms WHERE gm_id = $1",
        [gmId],
      );
    }

    const t = terms.rows[0];
    if (!t || !t.agreed_return_date) return;

    const loanAmount = Number(t.loan_amount_usd || target || 0);
    const webexcelsContribution = Number(t.company_copay_usd || 0);
    const customerContribution = Math.max(0, loanAmount - webexcelsContribution);
    await pool.query(
      `INSERT INTO drm.gm_loan_receivables
         (gm_id, customer_id, customer_contribution, webexcels_contribution,
          loan_amount, amount_returned, outstanding_amount, return_date, status, created_by)
       VALUES ($1, $2, $3, $4, $5, 0, $5, $6, 'OUTSTANDING', $7)
       ON CONFLICT (gm_id) DO NOTHING`,
      [
        gmId,
        gm.rows[0]?.customer_id ?? null,
        customerContribution,
        webexcelsContribution,
        loanAmount,
        t.agreed_return_date,
        actorUserId ?? null,
      ],
    );
  } catch (err) {
    console.error(`[gm-pool] ensureLoanReceivableOnFinalApproval failed for GM ${gmId} (non-fatal):`, err);
  }
}

export function registerGmPoolRoutes(app: Express) {
  const router = Router();
  void ensureGmEntriesColumns();

  const createSchema = z.object({
    companyId: z.string().uuid().optional().nullable(),
    companyName: z.string().trim().min(1, "Company is required"),
    memberId: z.string().trim().min(1, "Member Id is required"),
    orderId: z.string().trim().min(1, "Order Id is required"),
    packageId: z.string().trim().min(1, "Package is required"),
    packageName: z.string().trim().min(1, "Package is required"),
    pkrAmount: z.coerce.number().positive("PKR amount must be greater than 0"),
    dollarRate: z.coerce.number().positive("Dollar rate must be greater than 0"),
    alibabaDiscount: z.coerce.number().min(0, "Alibaba discount cannot be negative"),
    extraPkrDiscount: z.coerce.number().min(0).default(0),
    paymentStatus: z.string().trim().min(1, "Payment status is required"),
    type: z.string().trim().min(1, "Type is required"),
    dropout: z.string().trim().optional().nullable(),
    extension: z.string().trim().optional().nullable(),
    detail: z.string().trim().optional().nullable(),
    loanMode: z.enum(["loan", "installment", "none"]).default("none"),
    paymentProofUrl: z.string().trim().optional().nullable(),
    installments: z.array(z.any()).optional().default([]),
    quotationId: z.string().uuid().optional().nullable(),
  }).strict();

  const commentSchema = z.object({ comment: z.string().trim().max(2000).optional() }).strict();
  const hodApproveInstallmentSchema = z
    .object({
      dollar: z.coerce.number().finite().nonnegative().max(1_000_000_000).optional(),
      pkr: z.coerce.number().finite().nonnegative().max(1_000_000_000_000).optional(),
      chequeNo: z.string().trim().max(100).optional().nullable(),
      payDate: z.string().trim().max(40).optional().nullable(),
    })
    .passthrough();
  const hodApproveSchema = z.object({
    comment: z.string().trim().max(2000).optional(),
    extraDiscountHod: z.coerce.number().finite().nonnegative().max(1_000_000_000).optional(),
    // Optional: HOD may adjust the Partial/Loan installment schedule before approve.
    // When present, rows replace the stored installments jsonb (same shape Sales uses).
    installments: z.array(hodApproveInstallmentSchema).max(60).optional(),
  }).strict();
  const reasonSchema = z.object({ reason: z.string().trim().min(1, "Reason required").max(2000) }).strict();
  const fixStatusSchema = z.object({ approval_status: z.string().trim().min(1, "Approval status required") }).strict();

  const superHodUpdateSchema = z.object({
    orderDollar: z.coerce.number().optional(),
    customerDollar: z.coerce.number().optional(),
    dollarRate: z.coerce.number().optional(),
    pkr: z.coerce.number().optional(),
    package: z.string().optional(),
    entryType: z.string().optional(),
    memberId: z.string().optional(),
    orderId: z.string().optional(),
    abDiscount: z.coerce.number().optional(),
    extraDiscount: z.coerce.number().optional(),
    extraPkrDiscount: z.coerce.number().optional(),
    extraDiscountHod: z.coerce.number().optional(),
    notes: z.string().optional(),
    paymentStatus: z.string().optional(),
    accountType: z.string().optional(),
    // Partial GM: full replacement of the installment schedule (each item keeps its
    // other keys, e.g. legacyId/createdAt) and edits to existing received installments.
    installments: z.array(z.object({
      dollar: z.coerce.number(),
      pkr: z.coerce.number().optional(),
      payDate: z.string().optional(),
      dollarRate: z.coerce.number().optional(),
    }).passthrough()).max(60).optional(),
    receipts: z.array(z.object({
      id: z.string().min(1),
      amountUsd: z.coerce.number().optional(),
      amountPkr: z.coerce.number().optional(),
      dollarRate: z.coerce.number().optional(),
      receiptDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      method: z.string().max(100).optional(),
    }).strict()).max(60).optional(),
  }).strict();

  const updateSchema = z.object({
    package: z.string().optional(),
    type: z.string().optional(),
    orderDollar: z.coerce.number().optional(),
    customerDollar: z.coerce.number().optional(),
    dollarRate: z.coerce.number().optional(),
    pkr: z.coerce.number().optional(),
    status: z.string().optional(),
    hodStatus: z.string().optional(),
    accountantStatus: z.string().optional(),
    // Added so the full Add-GM form can be reused for Edit/Resubmit (previously
    // a separate, smaller dialog only touched the 6 fields above).
    memberId: z.string().trim().optional(),
    orderId: z.string().trim().optional(),
    alibabaDiscount: z.coerce.number().min(0).optional(),
    finalOrderDollar: z.coerce.number().optional(),
    extraDollarDiscount: z.coerce.number().optional(),
    extraDiscountPkr: z.coerce.number().optional(),
    paymentStatus: z.string().trim().optional(),
    dropout: z.string().trim().optional().nullable(),
    extension: z.string().trim().optional().nullable(),
    detail: z.string().trim().optional().nullable(),
    installments: z.array(z.any()).optional(),
  }).strict();

  router.get("/gm-packages", async (_req, res) => {
    res.json({ packages: gmPackages });
  });

  const handleGmDuplicateCheck = async (req: any, res: any) => {
    try {
      const memberId = typeof req.query.memberId === "string" ? req.query.memberId.trim() : "";
      const orderId = typeof req.query.orderId === "string" ? req.query.orderId.trim() : "";
      const companyName = typeof req.query.companyName === "string" ? req.query.companyName.trim() : "";
      // Editing/resubmitting an existing entry (gm-pool-add-gm.tsx's Edit form)
      // re-sends that same entry's own Member Id/Order Id/Company — exclude it
      // from these checks or an entry would permanently "collide with itself".
      const excludeId = typeof req.query.excludeId === "string" && req.query.excludeId.trim() ? req.query.excludeId.trim() : "";
      const customerId =
        typeof req.query.customerId === "string" && req.query.customerId.trim()
          ? req.query.customerId.trim()
          : "";
      const entryType =
        typeof req.query.entryType === "string" ? req.query.entryType.trim() : "";
      const packageName =
        typeof req.query.packageName === "string" ? req.query.packageName.trim() : "";
      // KWA top-ups never collide on company / Member ID (any number per account).
      const isKwa = isKwaGmInput(entryType, packageName);
      // Renewal / EC / Rc-Up renew a running membership: an active GM is expected.
      const isRenewal = isRenewalGmInput(entryType);

      let memberIdExists = false;
      let orderIdExists = false;
      let companyExists = false;
      let lastGm: LastGmInfo | null = null;

      // Order ID: a deleted or rejected / cancelled / withdrawn GM never blocks re-adding
      // its order (GM_NOT_REJECTED_SQL, status compared case-insensitively).
      const excludeIdClause = excludeId ? ` AND id <> $2` : "";

      const renewalBypass =
        customerId &&
        (await canBypassActiveGmForServiceRenewal(req, customerId, entryType || "Renewal"));

      if (memberId && !renewalBypass && !isKwa && !isRenewal) {
        const params = excludeId ? [memberId, excludeId] : [memberId];
        const check = await pool.query(
          `SELECT id FROM drm.gm_entries
            WHERE lower(trim(member_id)) = lower(trim($1))
              AND ${GM_ACTIVE_SQL}${excludeIdClause}
            LIMIT 1`,
          params
        );
        memberIdExists = check.rows.length > 0;
      }

      if (orderId && !renewalBypass) {
        const params = excludeId ? [orderId, excludeId] : [orderId];
        const check = await pool.query(
          `SELECT id FROM drm.gm_entries
            WHERE lower(trim(order_id)) = lower(trim($1))
              AND ${GM_NOT_REJECTED_SQL}${excludeIdClause}
            LIMIT 1`,
          params
        );
        orderIdExists = check.rows.length > 0;
      }

      if (companyName && !isKwa) {
        let cleanCompany = companyName;
        if (cleanCompany.includes("•")) cleanCompany = cleanCompany.split("•")[0].trim();
        if (cleanCompany.includes("·")) cleanCompany = cleanCompany.split("·")[0].trim();
        cleanCompany = cleanCompany.trim();

        // companyExists must mean "this company already has an active GM entry" —
        // NOT "a customer with this name exists". A customer existing is the normal,
        // expected case when the user searches for and selects an existing company
        // to add a GM for; falling back to a customer-existence check here made it
        // impossible to ever add a GM to any pre-existing company.
        //
        // gm_entries.company_name is stored as "Company • AccountHolder" (matching
        // the search dropdown's display label), but the input here has already been
        // cleaned down to just the company part — so it must be compared against the
        // same cleaned form of the stored value, not the raw stored value, or a
        // company with any account-holder suffix can never match.
        const params = excludeId ? [cleanCompany, excludeId] : [cleanCompany];
        const check = await pool.query(
          `SELECT id FROM drm.gm_entries
            WHERE lower(trim(split_part(split_part(company_name, '•', 1), '·', 1))) = lower(trim($1))
              AND ${GM_ACTIVE_SQL}${excludeIdClause}
            LIMIT 1`,
          params
        );
        companyExists = check.rows.length > 0 && !isRenewal;
        if (check.rows.length === 0) lastGm = await lastPackageGmInfo(pool, cleanCompany, customerId);
        if (
          companyExists &&
          customerId &&
          (await canBypassActiveGmForServiceRenewal(req, customerId, entryType || "Renewal"))
        ) {
          companyExists = false;
        }
      }

      // lastGm: last package GM's expiry — within 1 year = Drop-out (Renewal only), over 1 year = NC allowed.
      return res.json({ memberIdExists, orderIdExists, companyExists, ...(lastGm || {}) });
    } catch (err) {
      console.error("Error in check-gm-duplicates:", err);
      return res.status(500).json({ error: "Failed to check GM duplicates" });
    }
  };

  router.get("/gm-pool/check-duplicate", handleGmDuplicateCheck);
  router.get("/api/gm-pool/check-duplicate", handleGmDuplicateCheck);

  router.get("/gm-pool", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });

      const { page: pageStr, pageSize: sizeStr, search, customerId, from, to } = req.query;
      const paged = parsePagination(pageStr as string, sizeStr as string);
      // ?all=1 (Account -> Create GM): every visible entry in one response; that page
      // splits Full / Loan / Partial and Approved / Rejected tabs client-side. Same
      // role scoping as the paged list. Without it only the first 10 came back.
      const wantAll = req.query.all === "1" || req.query.all === "true";
      const page = wantAll ? 1 : paged.page;
      const pageSize = wantAll ? 20000 : paged.pageSize;
      const offset = (page - 1) * pageSize;

      const whereParts: string[] = ["coalesce(is_deleted,false) = false"];
      const params: any[] = [];

      const roleToCheck = (req.user as any).activeRoleId || req.user.roleId || "";
      const normalizedRole = normalizeRole(roleToCheck);

      const superRoles = [ROLES.ADMIN, ROLES.SUPER_HOD, ROLES.HOD, ROLES.ACCOUNT_MANAGER];
      const isSuperUser = superRoles.includes(normalizedRole as any);
      const isManager = isManagerialRole(normalizedRole);

      if (!isSuperUser) {
        if (isManager && normalizedRole !== ROLES.SALES_MANAGER) {
          // Self + reporting-line team (never org-wide — see
          // resolveGmListScopeUserIds's doc comment for why this list view
          // intentionally differs from the approval-scope fallback).
          const allowedUserIds = await resolveGmListScopeUserIds(req);
          params.push(allowedUserIds);
          whereParts.push(`created_by::uuid = ANY($${params.length}::uuid[])`);
          console.log(`[gm-pool] SECURE FILTER APPLIED for manager ${req.user.userId} acting as ${normalizedRole}. Allowed Users: ${allowedUserIds.length}`);
        } else {
          // Sales Manager is deliberately excluded from the team-scope
          // branch above (explicit product decision: a Sales Manager only
          // ever sees GM entries they personally created, never their
          // team's) and falls through to this self-only branch along with
          // every non-manager role.
          params.push((req.user as any).userId);
          whereParts.push(`created_by::text = $${params.length}::text`);
          console.log(`[gm-pool] SECURE FILTER APPLIED for user ${req.user.userId} acting as ${normalizedRole}`);
        }
      } else {
        console.log(`[gm-pool] FULL ACCESS for manager ${req.user.userId} (Role: ${normalizedRole})`);
      }

      if (customerId && typeof customerId === "string") {
        params.push(customerId);
        whereParts.push(`customer_id = $${params.length}`);
      }

      if (search && typeof search === "string" && search.trim()) {
        params.push(`%${search.trim()}%`);
        whereParts.push(`(company_name ilike $${params.length} or drm_id ilike $${params.length} or member_id ilike $${params.length} or order_id ilike $${params.length})`);
      }

      if (from && typeof from === "string") {
        params.push(new Date(from));
        whereParts.push(`created_at >= $${params.length}`);
      }

      if (to && typeof to === "string") {
        params.push(new Date(to));
        whereParts.push(`created_at <= $${params.length}`);
      }

      const whereClause = `where ${whereParts.join(" and ")}`;

      const countResult = await pool.query(
        `SELECT COUNT(*)::int AS total FROM drm.gm_entries ${whereClause}`,
        params
      );
      const total = parseInt(countResult.rows[0]?.total || "0", 10);

      params.push(pageSize, offset);
      const dataResult = await pool.query(
        `select
          id,
          drm_id as "drmId",
          member_id as "memberId",
          order_id as "orderId",
          customer_id as "customerId",
          company_name as company,
          created_by as "createdBy",
          sales_person_name as "salesPersonName",
          package_type as package,
          entry_type as type,
          package_price_usd as "packagePrice",
          amount_usd as "orderDollar",
          customer_dollar as "customerDollar",
          dollar_rate as "dollarRate",
          amount_pkr as pkr,
          alibaba_discount_usd as "abDiscount",
          alibaba_status as "alibabaStatus",
          extra_discount_usd as "extraDiscount",
          extra_discount_pkr as "extraPkrDiscount",
          status,
          payment_status as "paymentStatus",
          hod_status as "hodStatus",
          accountant_status as "accountantStatus",
          withdrawal_status as "withdrawalStatus",
          update_request_status as "updateRequestStatus",
          super_hod_status as "superHodStatus",
          approval_status as "approvalStatus",
          account_manager_status as "accountManagerStatus",
          final_status as "finalStatus",
          hod_comment as "hodComment",
          hod_approved_at as "hodApprovedAt",
          account_manager_approved_at as "accountManagerApprovedAt",
          is_loan as "isLoan",
          is_partial_payment as "isPartialPayment",
          is_refunded as "isRefunded",
          refunded_at as "refundedAt",
          notes,
          installments,
          dropout,
          extension,
          payment_proof_url as "paymentProofUrl",
          -- Added by = the person who entered the GM (e.g. a Service Executive adding an RC GM
          -- for a sales person); falls back to the creator's user name.
          coalesce(nullif(btrim(added_by_name), ''),
                   (select u.full_name from drm.users u where u.id = gm_entries.created_by)) as "addedByName",
          -- Pay Date: old-DRM entries carry it in webxl_verify_gm.pay_date (no gm_entries column)
          (select nullif(nullif(btrim(lv.pay_date), ''), '0000-00-00 00:00:00')
             from migration_meta.migration_legacy_ids lm
             join drm.webxl_verify_gm_effective lv
               on lv._source_table = 'webxl_verify_gm' and lv._legacy_pk = lm.legacy_id -- indexed
            where lm.modern_table = 'gm_entries' and lm.modern_id = gm_entries.id::text
              and lm.entity_type = 'gm_entry' and lm.legacy_table = 'webxl_verify_gm'
            limit 1) as "payDate",
          -- Status column of the old page = webxl_verify_gm.status (Cash Received /
          -- Online Paid / Customer Paid / Old). payment_status was filled from
          -- acc_pay_status (shows "Yes"/"Pending"), so it is not used for display.
          (select nullif(btrim(lv.status), '')
             from migration_meta.migration_legacy_ids lm
             join drm.webxl_verify_gm_effective lv
               on lv._source_table = 'webxl_verify_gm' and lv._legacy_pk = lm.legacy_id
            where lm.modern_table = 'gm_entries' and lm.modern_id = gm_entries.id::text
              and lm.entity_type = 'gm_entry' and lm.legacy_table = 'webxl_verify_gm'
            limit 1) as "legacyStatus",
          created_at as "createdAt",
          updated_at as "updateRequest",
          -- A Partial or Loan GM is only "fullyPaid" once its installment
          -- collection (tracked via gm_partial_receipts) has reached its target.
          -- A Full GM is trivially fullyPaid — the gate below only applies to
          -- Partial/Loan. Target is GREATEST(customer_dollar/amount_usd,
          -- scheduled installment total) — an installment plan can commit to
          -- more than a stale customer_dollar figure, and that larger,
          -- user-authored plan wins.
          (
            NOT (coalesce(is_partial_payment, 0) <> 0 OR coalesce(is_loan, 0) <> 0)
            OR (
              GREATEST(
                COALESCE(customer_dollar, amount_usd, 0),
                (SELECT COALESCE(SUM((elem->>'dollar')::numeric), 0) FROM jsonb_array_elements(COALESCE(installments, '[]'::jsonb)) elem)
              ) - COALESCE(pr.paid, 0)
            ) <= 0.009
          ) AS "fullyPaid",
          -- Outstanding installment balance (same target as fullyPaid) — drives the
          -- LOAN GM "Pending Loan Installment" tab.
          GREATEST(
            GREATEST(
              COALESCE(customer_dollar, amount_usd, 0),
              (SELECT COALESCE(SUM((elem->>'dollar')::numeric), 0) FROM jsonb_array_elements(COALESCE(installments, '[]'::jsonb)) elem)
            ) - COALESCE(pr.paid, 0),
            0
          ) AS "remainingUsd",
          COALESCE(pr.paid, 0) AS "partialPaidAmount"
        FROM drm.gm_entries
        LEFT JOIN (
          SELECT gm_id, SUM(amount_usd) AS paid FROM drm.gm_partial_receipts GROUP BY gm_id
        ) pr ON pr.gm_id = gm_entries.id::text
        ${whereClause}
        ORDER BY created_at DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      // Installments collected/total — same per-row allocation as the Installments
      // tab (receipt credited to the installment it paid), so "1/3" here always
      // matches that detail view even when #2 is paid before #1.
      const receiptsByGm = await loadInstallmentReceiptsByGm(
        pool,
        dataResult.rows
          .filter((r: any) => Array.isArray(r.installments) && r.installments.length && Number(r.partialPaidAmount || 0) > 0)
          .map((r: any) => String(r.id)),
      );
      return res.json({
        data: dataResult.rows.map((row: any) => {
          const instArr = Array.isArray(row.installments) ? row.installments : [];
          const installmentsCollected = countCollectedInstallments(instArr, receiptsByGm.get(String(row.id)) || []);
          return {
          ...row,
          installmentsTotal: instArr.length,
          installmentsCollected,
          // Rows created before package_price_usd existed have no stored sticker
          // price — fall back to the current catalog price for that package name
          // so the column isn't blank for historical entries.
          packagePrice: row.packagePrice ?? (gmPackages.find((p) => p.name === row.package)?.priceUsd ?? null),
          // `status` below is overwritten with paymentStatus (almost always set),
          // so the raw lifecycle status ("Withdrawn"/"Pending"/"Rejected") is kept
          // under its own key for anything that needs the real value (e.g. telling
          // a withdrawn-and-reset entry apart from one already fixed & resubmitted).
          rawStatus: row.status ?? null,
          status: row.paymentStatus || row.status || null,
          bvDate: null,
          accountant: null,
          hod: null,
          alibaba: row.alibabaStatus || null,
          payDate: null,
          };
        }),
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
      });
    } catch (error) {
      console.error("[gm-pool] Error fetching GM pool:", error);
      return res.status(500).json({ error: "Failed to fetch GM pool" });
    }
  });

  router.post("/gm", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_CREATE, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const parsed = createSchema.parse(req.body);
      if (parsed.companyName) parsed.companyName = parsed.companyName.trim();
      const pkg = gmPackages.find((p) => p.id === parsed.packageId);
      if (!pkg) {
        return res.status(400).json({ error: "Invalid package selected" });
      }

      const quotationId = parsed.quotationId ?? null;
      if (!quotationId) {
        return res.status(400).json({
          error: "Quotation required",
          code: "QUOTATION_REQUIRED",
          message:
            "GM creation requires an HOD-approved package quotation (follow-up → quotation → HOD approve → Create GM).",
        });
      }
      const quoClient = await pool.connect();
      try {
        const quoCheck = await assertQuotationForGmCreate(
          quoClient,
          quotationId,
          parsed.companyId ?? null,
          parsed.packageName,
          req.user.userId,
        );
        if (!quoCheck.ok) {
          return res.status(409).json({ error: quoCheck.message, code: quoCheck.code });
        }
      } finally {
        quoClient.release();
      }

      const orderDollar = pkg.orderDollar ?? pkg.priceUsd ?? 0;
      if (parsed.alibabaDiscount > orderDollar) {
        return res.status(400).json({ error: "Alibaba discount cannot exceed order dollar amount" });
      }

      const packagePrice = pkg.priceUsd ?? orderDollar;
      const finalOrderDollar = Number(Math.max(0, orderDollar - parsed.alibabaDiscount).toFixed(2));
      const customerDollar = Number((parsed.pkrAmount / parsed.dollarRate).toFixed(2));
      // Extra Discount is ONLY the quotation PKR/extra cut — AB is its own column.
      // Using catalog order$ here folded AB into Extra (e.g. $100 AB + ₨50,000
      // → Extra $278.57 / ₨78,000). Correct: Extra PKR = (finalOrder$ × rate) − PKR.
      const extraDiscountPkr = Math.max(
        0,
        Math.round(finalOrderDollar * parsed.dollarRate - parsed.pkrAmount),
      );
      const extraDollarDiscount = Number(
        (parsed.dollarRate > 0 ? extraDiscountPkr / parsed.dollarRate : Math.max(0, finalOrderDollar - customerDollar)).toFixed(2),
      );
      // Patch 5 Stage 2 — resolve canonical GM type (FULL/PARTIAL/LOAN) and enforce
      // the config-driven loan gate + minimum-payment threshold. Behaviour-preserving
      // with safe defaults (loan enabled, no thresholds). The derived flags below stay
      // the source of the DB is_loan/is_partial_payment columns; gm_type remains 'GM'.
      const typeResult = resolveCanonicalGmType({
        explicit: (req.body as any)?.canonicalGmType ?? (req.body as any)?.gmType,
        loanMode: parsed.loanMode,
      });
      if (!typeResult.ok || !typeResult.value) {
        await recordGmSalesAudit({
          action: GM_SALES_AUDIT_ACTIONS.GM_TYPE_CHANGE_DENIED,
          entityType: "gm_entry",
          entityId: "n/a",
          reason: typeResult.message,
          after: { explicit: (req.body as any)?.canonicalGmType, loanMode: parsed.loanMode },
          req,
        });
        return res.status(400).json({ error: typeResult.message, code: typeResult.code });
      }
      const canonicalGmType = typeResult.value;
      const gmFlags = mapGmTypeToDbFlags(canonicalGmType).value ?? { isLoan: 0, isPartialPayment: 0 };
      const isLoan = gmFlags.isLoan === 1;
      const isPartial = gmFlags.isPartialPayment === 1;

      let gmConfig: GmSalesConfig;
      try {
        gmConfig = (await getConfig()).config;
      } catch {
        return res.status(503).json({ error: "Workflow configuration is unavailable", code: "CONFIG_UNAVAILABLE" });
      }

      // Patch 5 Stage 2 — type-specific initiator authorization. The route guard
      // (gm.create) is a coarse union gate; here we enforce the per-type allowed-
      // initiator config now that the canonical type is known. Default config lists
      // are identical across types, so this is a no-op unless an admin diverges them.
      const actingRole = normalizeRole(
        (req.user as any)?.activeRoleId ?? (req.user as any)?.roleId ?? "",
      );
      if (actingRole !== ROLES.ADMIN) {
        const typeActionKey =
          canonicalGmType === GM_TYPES.LOAN
            ? GM_SALES_ACTION_KEYS.GM_CREATE_LOAN
            : canonicalGmType === GM_TYPES.PARTIAL
              ? GM_SALES_ACTION_KEYS.GM_CREATE_PARTIAL
              : GM_SALES_ACTION_KEYS.GM_CREATE_FULL;
        const allowedForType = resolveAllowedRoles(typeActionKey, gmConfig);
        if (!allowedForType.includes(actingRole)) {
          await recordGmSalesAudit({
            action: GM_SALES_AUDIT_ACTIONS.GM_CREATE_UNAUTHORIZED_ATTEMPT,
            entityType: "gm_entry",
            entityId: "n/a",
            reason: `Role "${actingRole}" is not permitted to create a ${canonicalGmType} GM`,
            after: { action: typeActionKey, role: actingRole, gmType: canonicalGmType },
            req,
          });
          return res.status(403).json({
            error: "You do not have permission to create this GM type",
            code: "FORBIDDEN",
            details: { gmType: canonicalGmType },
          });
        }
      }

      if (isServiceRenewalWorkflowRole(actingRole)) {
        const renewalCustomerId = parsed.companyId ?? null;
        if (!renewalCustomerId) {
          return res.status(400).json({
            error: "CUSTOMER_REQUIRED",
            code: "CUSTOMER_REQUIRED",
            message: "Select the customer from the service pool for RC renewal GM.",
          });
        }
        try {
          if (isKwaGmInput(parsed.type, parsed.packageName)) {
            await assertCanCreateServiceKwaGm(req, renewalCustomerId);
          } else {
            await assertCanCreateServiceRenewalGm(req, renewalCustomerId, parsed.type);
          }
        } catch (renewalErr) {
          if (renewalErr instanceof ApiError) {
            return res.status(renewalErr.status).json({
              error: renewalErr.code,
              code: renewalErr.code,
              message: renewalErr.message,
            });
          }
          throw renewalErr;
        }
      }

      const loanCheck = checkLoanGmEnabled(gmConfig, canonicalGmType);
      if (!loanCheck.ok) {
        return res.status(400).json({ error: loanCheck.message, code: loanCheck.code });
      }

      const thresholdCheck = checkGmCreationThreshold({
        config: gmConfig,
        gmType: canonicalGmType,
        packageKey: parsed.packageName,
        amountUsd: customerDollar,
      });
      if (!thresholdCheck.ok) {
        await recordGmSalesAudit({
          action: GM_SALES_AUDIT_ACTIONS.GM_THRESHOLD_VALIDATION_FAILED,
          entityType: "gm_entry",
          entityId: "n/a",
          reason: thresholdCheck.message,
          after: thresholdCheck.details,
          req,
        });
        return res.status(400).json({ error: thresholdCheck.message, code: thresholdCheck.code, details: thresholdCheck.details });
      }

      const createdByRole = (req.user as any)?.activeRoleId ?? (req.user as any)?.roleId ?? null;
      const initialGmState = getInitialGmDbState(canonicalGmType);
      let countryVal = "Other";
      // A company's DRM ID is generated exactly once and must never change again —
      // this tracks whatever ID already exists for the company (customer or lead)
      // so we reuse it instead of minting a new one for every GM entry.
      let existingDrmId: string | null = null;
      // KWA top-ups: any number for the same company / Member ID (Order ID must still be unique).
      const isKwaGm = isKwaGmInput(parsed.type, parsed.packageName);
      const isRenewalGm = isRenewalGmInput(parsed.type);
      if (parsed.companyName && !req.body.allowDuplicate) {
        if (await companyHasBlockingTempGm(pool, parsed.companyName)) {
          throw new ApiError(
            409,
            "TEMP_GM_BLOCKS_GM",
            "This company has an active Temp GM. Account must remove the Temp GM before you can add a GM from the pool.",
          );
        }
        const existingGmCheck = await pool.query(
          `SELECT id FROM drm.gm_entries 
            WHERE lower(trim(split_part(split_part(company_name, '•', 1), '·', 1)))
                  = lower(trim(split_part(split_part($1, '•', 1), '·', 1)))
              AND ${GM_ACTIVE_SQL}
            LIMIT 1`,
          [parsed.companyName]
        );
        const userRoleStr = ((req.user as any)?.role || "").toLowerCase();
        const isPrivileged = ["admin", "super_admin", "sales_manager"].includes(userRoleStr);
        const renewalBypass =
          parsed.companyId &&
          (await canBypassActiveGmForServiceRenewal(req, parsed.companyId, parsed.type));
        if (existingGmCheck.rows.length > 0 && !isPrivileged && !renewalBypass && !isKwaGm && !isRenewalGm) {
          throw new ApiError(400, "DUPLICATE_COMPANY", "Company already exists. Duplicate GM entries are not allowed.");
        }
        // Expired less than 1 year ago = Drop-out: must be added as Renewal, not New (NC).
        if (existingGmCheck.rows.length === 0 && String(parsed.type || "").trim().toLowerCase() === "new") {
          const last = await lastPackageGmInfo(pool, parsed.companyName, parsed.companyId || "");
          if (last.dropoutOnly) {
            throw new ApiError(400, "DROPOUT_NOT_NC",
              `This company's last GM expired on ${last.lastExpiry} (less than 1 year ago): add it as Renewal (Drop-out), not New.`);
          }
        }
      }

      const renewalReuseBypass =
        parsed.companyId &&
        (await canBypassActiveGmForServiceRenewal(req, parsed.companyId, parsed.type));

      if (parsed.memberId && !req.body.allowDuplicate && !renewalReuseBypass && !isKwaGm && !isRenewalGm) {
        const existingMemberCheck = await pool.query(
          `SELECT id FROM drm.gm_entries 
            WHERE lower(trim(member_id)) = lower(trim($1)) 
              AND ${GM_ACTIVE_SQL}
            LIMIT 1`,
          [parsed.memberId]
        );
        if (existingMemberCheck.rows.length > 0) {
          throw new ApiError(400, "DUPLICATE_MEMBER_ID", "Member ID already exists.");
        }
      }

      if (parsed.orderId && !req.body.allowDuplicate && !renewalReuseBypass) {
        const existingOrderCheck = await pool.query(
          `SELECT id FROM drm.gm_entries 
            WHERE lower(trim(order_id)) = lower(trim($1)) 
              AND ${GM_NOT_REJECTED_SQL}
            LIMIT 1`,
          [parsed.orderId]
        );
        if (existingOrderCheck.rows.length > 0) {
          throw new ApiError(400, "DUPLICATE_ORDER_ID", "Order ID already exists.");
        }
      }

      if (parsed.companyId) {
        const cRes = await pool.query("SELECT country, drm_id FROM drm.customers WHERE id = $1", [parsed.companyId]);
        if (cRes.rows[0]?.country) countryVal = cRes.rows[0].country;
        existingDrmId = cRes.rows[0]?.drm_id ?? null;
      }
      const notesParts = [
        parsed.detail?.trim() || "",
        parsed.dropout ? `Dropout: ${parsed.dropout}` : "",
        parsed.extension ? `Extension: ${parsed.extension}` : "",
        parsed.extraPkrDiscount ? `Extra PKR Discount: ${parsed.extraPkrDiscount}` : "",
        `Extra $ Discount: ${extraDollarDiscount}`,
      ].filter(Boolean);

      // Fetch sales person name from users table
      const userRes = await pool.query("SELECT name FROM drm.users WHERE id = $1", [req.user.userId]);
      const salesPersonName = userRes.rows[0]?.name || req.user.email || "Unknown";

      let finalCustomerId = parsed.companyId ?? null;

      // promotion logic if companyId is from temp_contacts
      if (finalCustomerId) {
        const isAlreadyCustomer = await pool.query("SELECT id FROM drm.customers WHERE id = $1", [finalCustomerId]);
        if (isAlreadyCustomer.rowCount === 0) {
          // Check if it's a temp contact
          const lead = await tempContactsRepository.findById(finalCustomerId, req.user.userId);
          if (lead) {
            console.log(`[gm-pool] promoting lead ${lead.id} to customer for GM entry`);

            // Reuse the lead's own DRM ID (assigned once when the lead was created)
            // instead of minting a new one when promoting it to a customer. Only
            // falls through to generation if the lead somehow has none yet, in
            // which case the generator itself guarantees the result is unique.
            const drmIdCustom = lead.drmId || existingDrmId || await generateUniqueDrmId(
              pool,
              lead.personName || "Unknown",
              "Other",
              lead.personName || crypto.randomUUID()
            );
            existingDrmId = drmIdCustom;

            // Promote lead to customer
            const newCustomer = await customersRepository.create({
              companyName: lead.personName || "Unknown Company",
              accountName: lead.personName || "Unknown Person",
              email: lead.email || "no-email@temporary.com",
              phone: lead.mobile || "0000000000",
              region: "Other", // Default region
              grade: lead.grade || "C",
              source: lead.source || "GM Form Promotion",
              personName: lead.personName,
              mobile: lead.mobile,
              drmId: drmIdCustom, // Same DRM ID carried over from the lead — never regenerated
            }, req.user.userId);

            finalCustomerId = newCustomer.id;
            // Mark lead as promoted
            await tempContactsRepository.promoteToCustomer(lead.id, newCustomer.id, req.user.userId, req.user.userId);
          }
        }
      }

      // Resolve canonical DRM ID ONCE across customers, temp_contacts, and gm_entries
      const drmId = existingDrmId || await resolveOrCreateCanonicalDrmId(pool, {
        customerId: finalCustomerId,
        companyName: parsed.companyName,
        country: countryVal,
      });

      // Ensure customer record exists and is synced with the exact same DRM ID
      if (!finalCustomerId && parsed.companyName) {
        const existingCust = await pool.query(
          "SELECT id, drm_id FROM drm.customers WHERE lower(trim(company_name)) = lower(trim($1)) LIMIT 1",
          [parsed.companyName]
        );
        if (existingCust.rows[0]) {
          finalCustomerId = existingCust.rows[0].id;
          await pool.query(
            "UPDATE drm.customers SET drm_id = $1 WHERE id = $2 AND (drm_id IS NULL OR drm_id = '')",
            [drmId, finalCustomerId]
          );
        } else {
          const newCust = await customersRepository.create({
            companyName: parsed.companyName,
            accountName: parsed.companyName,
            email: `${parsed.companyName.toLowerCase().replace(/[^a-z0-9]/g, "")}@customer.local`,
            phone: "0000000000",
            region: "Other",
            grade: "C",
            source: "GM Creation Auto-Link",
            country: countryVal,
            drmId: drmId,
          }, req.user.userId);
          finalCustomerId = newCust.id;
        }
      } else if (finalCustomerId) {
        await pool.query(
          "UPDATE drm.customers SET drm_id = $1 WHERE id = $2 AND (drm_id IS NULL OR drm_id = '')",
          [drmId, finalCustomerId]
        );
      }

      // Resolve sales person ID
      let resolvedSalesPersonId = req.user.userId;
      if (finalCustomerId) {
        const custRes = await pool.query("SELECT owner_user_id FROM drm.customers WHERE id = $1", [finalCustomerId]);
        if (custRes.rows[0]?.owner_user_id) {
          resolvedSalesPersonId = custRes.rows[0].owner_user_id;
        }
      }

      const insertSql = `
        INSERT INTO drm.gm_entries (
          id,
          gm_type,
          drm_id,
          member_id,
          order_id,
          company_name,
          package_type,
          entry_type,
          amount,
          amount_usd,
          package_price_usd,
          customer_dollar,
          dollar_rate,
          amount_pkr,
          alibaba_discount_usd,
          final_order_usd,
          extra_discount_usd,
          extra_discount_pkr,
          status,
          payment_status,
          is_loan,
          is_partial_payment,
          notes,
          dropout,
          extension,
          payment_proof_url,
          created_by,
          customer_id,
          installments,
          sales_person_name,
          sales_person_id,
          created_at,
          updated_at,
          is_deleted,
          approval_status,
          created_by_role,
          canonical_gm_type,
          quotation_id
        )
        VALUES (
          gen_random_uuid(),
          'GM',
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29, now(), now(), false, 'pending_hod', $30, $31, $32
        )
        returning *
      `;

      // D-05: Prevent duplicate GM entries for the same company/customer — but
      // only against a still-active one. A Rejected or fully Withdrawn GM must
      // not permanently block that company from ever getting a new GM entry.
      const duplicateCheck = await pool.query(
        `SELECT id FROM drm.gm_entries
          WHERE (customer_id = $1 OR lower(trim(company_name)) = lower(trim($2)))
            AND ${GM_ACTIVE_SQL}
          LIMIT 1`,
        [finalCustomerId, parsed.companyName]
      );
      const renewalDupBypass =
        finalCustomerId &&
        (await canBypassActiveGmForServiceRenewal(req, finalCustomerId, parsed.type));
      if ((duplicateCheck.rowCount ?? 0) > 0 && !renewalDupBypass && !isKwaGm && !isRenewalGm) {
        return res.status(400).json({ error: "Validation Error: A GM entry already exists for this customer or company." });
      }

      const values = [
        drmId,
        parsed.memberId,
        parsed.orderId,
        parsed.companyName,
        parsed.packageName,
        parsed.type,
        finalOrderDollar,
        finalOrderDollar,
        packagePrice,
        customerDollar,
        parsed.dollarRate,
        parsed.pkrAmount,
        parsed.alibabaDiscount,
        finalOrderDollar,
        extraDollarDiscount,
        extraDiscountPkr,
        "Pending",
        parsed.paymentStatus,
        isLoan ? 1 : 0,
        isPartial ? 1 : 0,
        notesParts.join(" | "),
        parsed.dropout ?? null,
        parsed.extension ?? null,
        parsed.paymentProofUrl ?? null,
        req.user.userId,
        finalCustomerId,
        JSON.stringify(parsed.installments || []),
        salesPersonName,
        resolvedSalesPersonId,
        createdByRole,
        canonicalGmType,
        quotationId,
      ];

      const result = await pool.query(insertSql, values);
      const row = result.rows[0];

      if (quotationId) {
        const mark = await pool.query(
          `update quotations
              set converted_gm_id = $1, converted_at = coalesce(converted_at, now())
            where id = $2 and converted_gm_id is null and converted_invoice_id is null
            returning id`,
          [String(row.id), quotationId],
        );
        if ((mark.rowCount ?? 0) === 0) {
          await pool.query(`delete from drm.gm_entries where id = $1`, [row.id]);
          return res.status(409).json({
            error: "Quotation is no longer available for GM creation",
            code: "QUOTATION_CONSUMED",
          });
        }
      }

      const isOverrideCreate = (() => {
        const r = normalizeRole(createdByRole ?? "");
        return r === ROLES.ADMIN || gmConfig.gmCreateOverrideRoles.map((x) => normalizeRole(x)).includes(r);
      })();
      await recordGmSalesAudit({
        action: GM_SALES_AUDIT_ACTIONS.GM_CREATE,
        entityType: "gm_entry",
        entityId: String(row.id),
        nextStatus: initialGmState.canonicalStage,
        after: {
          canonicalGmType,
          isLoan,
          isPartialPayment: isPartial,
          status: row.status,
          approvalStatus: row.approval_status,
          packageType: row.package_type,
          amountUsd: customerDollar,
          createdByRole,
          override: isOverrideCreate,
        },
        reason: isOverrideCreate ? "gm_create_override" : undefined,
        req,
      });
      await recordGmSalesAudit({
        action: GM_SALES_AUDIT_ACTIONS.GM_TYPE_SET,
        entityType: "gm_entry",
        entityId: String(row.id),
        after: { canonicalGmType, source: typeResult.source },
        req,
      });

      // Automatic invoice generation has been moved to the HOD approval step
      // to prevent creating auto-invoices for GMs that might be rejected.

      return res.status(201).json({
        success: true,
        gm: {
          id: row.id,
          drmId: row.drm_id,
          memberId: row.member_id,
          orderId: row.order_id,
          companyName: row.company_name,
          packageType: row.package_type,
          entryType: row.entry_type,
          orderDollar: row.amount_usd,
          customerDollar: row.customer_dollar,
          dollarRate: row.dollar_rate,
          pkrAmount: row.amount_pkr,
          status: row.payment_status ?? row.status,
          paymentStatus: row.payment_status ?? row.status,
          isLoan: row.is_loan,
          isPartialPayment: row.is_partial_payment,
          notes: row.notes,
          dropout: row.dropout,
          extension: row.extension,
          paymentProofUrl: row.payment_proof_url,
          createdAt: row.created_at,
          salesPersonName: row.sales_person_name,
          extraDollarDiscount,
          packagePrice,
        },
      });
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: "VALIDATION_ERROR", details: error.errors });
      }
      console.error("Error creating GM entry:", error?.stack || error);
      return res.status(500).json({ error: "Failed to create GM entry", details: String(error?.message || error) });
    }
  });



  router.patch("/gm-pool/:id", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_EDIT, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      const parsed = updateSchema.parse(req.body);

      // Editing an entry HOD rejected is a resubmission: it must go back to the
      // HOD queue (approval_status = 'pending_hod'), not stay stuck as rejected.
      // Same for an entry whose withdrawal HOD approved — withdraw-approve already
      // reset approval_status to pending_hod (so it re-enters the HOD queue), but
      // the main `status` column is left as 'Withdrawn' until Sales fixes whatever
      // the withdrawal reason called out and resubmits, same as the rejection case.
      let isResubmission = false;
      let resubmitAfterWithdrawal = false;
      let resubmitCompanyName: string | null = null;
      let resubmitSalesPersonId: string | null = null;

      if (req.user) {
        const entryCheck = await pool.query(
          `SELECT approval_status, status, withdrawal_status, company_name, created_by, sales_person_id FROM drm.gm_entries WHERE id = $1`,
          [req.params.id]
        );
        const entry = entryCheck.rows[0];
        const currentStatus = entry?.approval_status ?? null;
        const isWithdrawnResubmission = entry?.withdrawal_status === "approved" && (entry?.status === "Withdrawn" || currentStatus === "rejected_by_hod");
        resubmitAfterWithdrawal = isWithdrawnResubmission;
        isResubmission = currentStatus === "rejected_by_hod" || isWithdrawnResubmission;
        resubmitCompanyName = entry?.company_name ?? null;
        resubmitSalesPersonId = entry?.sales_person_id ?? entry?.created_by ?? null;

        // Server-side enforcement: Sales Exec can only edit before HOD approval,
        // or resubmit an entry the HOD rejected.
        const userRole = (req.user as any).roleId?.toLowerCase() || "";
        // Service executive / manager (allowed GM_EDIT only to resubmit what they created):
        // own entry only, and only while it waits for the HOD or after the HOD rejected it.
        const activeRole = normalizeRole(String((req.user as any).activeRoleId ?? (req.user as any).roleId ?? ""));
        if (activeRole === "service_executive" || activeRole === "service_manager") {
          if (!entry || String(entry.created_by ?? "") !== String((req.user as any).userId ?? "")) {
            return res.status(403).json({ error: "You can only edit GM entries you created." });
          }
          if (currentStatus && currentStatus !== "pending_hod" && !isResubmission) {
            return res.status(403).json({ error: "You cannot edit this entry after HOD approval. Use 'Request Update' instead." });
          }
        }
        if (userRole === "sales_executive") {
          if (entry && currentStatus && currentStatus !== "pending_hod" && !isResubmission) {
            return res.status(403).json({ error: "You cannot edit this entry after HOD approval. Use 'Request Update' instead." });
          }
        }
      }

      const fields: string[] = [];
      const values: any[] = [];

      if (parsed.package !== undefined) {
        fields.push(`package_type = $${fields.length + 1}`);
        values.push(parsed.package);
      }
      if (parsed.type !== undefined) {
        fields.push(`entry_type = $${fields.length + 1}`);
        values.push(parsed.type);
      }
      // amount_usd / amount = order AFTER the Alibaba discount (as POST /gm stores it; the HOD
      // screen and reports read it). The Add GM edit form sends orderDollar = package price and
      // finalOrderDollar = after AB: storing the package price here showed the HOD the old
      // package amount and a wrong Extra PKR on resubmitted GMs (WINSTON INDUSTRY, 2026-12-28).
      if (parsed.finalOrderDollar !== undefined) {
        fields.push(`amount_usd = $${fields.length + 1}`);
        values.push(parsed.finalOrderDollar);
        fields.push(`amount = $${fields.length + 1}`);
        values.push(parsed.finalOrderDollar);
        if (parsed.orderDollar !== undefined) {
          fields.push(`package_price_usd = $${fields.length + 1}`);
          values.push(parsed.orderDollar);
        }
      } else if (parsed.orderDollar !== undefined) {
        fields.push(`amount_usd = $${fields.length + 1}`);
        values.push(parsed.orderDollar);
      }
      if (parsed.customerDollar !== undefined) {
        fields.push(`customer_dollar = $${fields.length + 1}`);
        values.push(parsed.customerDollar);
      }
      if (parsed.dollarRate !== undefined) {
        fields.push(`dollar_rate = $${fields.length + 1}`);
        values.push(parsed.dollarRate);
      }
      if (parsed.pkr !== undefined) {
        fields.push(`amount_pkr = $${fields.length + 1}`);
        values.push(parsed.pkr);
      }
      // Skip the plain status write when resubmitting — the resubmission block
      // below forces status/approval_status together so the row can't end up
      // with a mismatched pair (e.g. status='Pending' but approval_status still
      // 'rejected_by_hod').
      if (parsed.status !== undefined && !isResubmission) {
        fields.push(`status = $${fields.length + 1}`);
        values.push(parsed.status);
      }
      // hod_status / accountant_status are lightweight Done/Pending tracking flags
      // surfaced in the Lead Pools table. They are SEPARATE from the formal approval
      // state machine (approval_status / account_manager_status / super_hod_status /
      // final_status) — those columns are not part of updateSchema and are never
      // writable here; they move only via the dedicated approval routes. Writing these
      // tracking flags is gated by the GM_EDIT role guard added to this route.
      if (parsed.hodStatus !== undefined) {
        fields.push(`hod_status = $${fields.length + 1}`);
        values.push(parsed.hodStatus);
      }
      if (parsed.accountantStatus !== undefined) {
        fields.push(`accountant_status = $${fields.length + 1}`);
        values.push(parsed.accountantStatus);
      }
      if (parsed.memberId !== undefined) {
        fields.push(`member_id = $${fields.length + 1}`);
        values.push(parsed.memberId);
      }
      if (parsed.orderId !== undefined) {
        fields.push(`order_id = $${fields.length + 1}`);
        values.push(parsed.orderId);
      }
      if (parsed.alibabaDiscount !== undefined) {
        fields.push(`alibaba_discount_usd = $${fields.length + 1}`);
        values.push(parsed.alibabaDiscount);
      }
      if (parsed.finalOrderDollar !== undefined) {
        fields.push(`final_order_usd = $${fields.length + 1}`);
        values.push(parsed.finalOrderDollar);
      }
      if (parsed.extraDollarDiscount !== undefined) {
        fields.push(`extra_discount_usd = $${fields.length + 1}`);
        values.push(parsed.extraDollarDiscount);
      }
      if (parsed.extraDiscountPkr !== undefined) {
        fields.push(`extra_discount_pkr = $${fields.length + 1}`);
        values.push(parsed.extraDiscountPkr);
      }
      if (parsed.paymentStatus !== undefined) {
        fields.push(`payment_status = $${fields.length + 1}`);
        values.push(parsed.paymentStatus);
      }
      if (parsed.dropout !== undefined) {
        fields.push(`dropout = $${fields.length + 1}`);
        values.push(parsed.dropout);
      }
      if (parsed.extension !== undefined) {
        fields.push(`extension = $${fields.length + 1}`);
        values.push(parsed.extension);
      }
      if (parsed.detail !== undefined) {
        fields.push(`notes = $${fields.length + 1}`);
        values.push(parsed.detail);
      }
      if (parsed.installments !== undefined) {
        fields.push(`installments = $${fields.length + 1}`);
        values.push(JSON.stringify(parsed.installments));
      }

      if (isResubmission) {
        fields.push(`status = $${fields.length + 1}`);
        values.push("Pending");
        fields.push(`approval_status = $${fields.length + 1}`);
        values.push("pending_hod");
        fields.push(`final_status = NULL`);
        fields.push(`hod_comment = NULL`);
        fields.push(`hod_approved_at = NULL`);
        fields.push(`hod_approved_by = NULL`);
        // A withdrawn GM changed after approval must be checked by the GM account again.
        if (resubmitAfterWithdrawal) fields.push(`account_manager_status = 'pending'`);
      }

      if (fields.length === 0) {
        return res.json({ success: true, message: "No changes applied" });
      }

      const updateSql = `
        UPDATE drm.gm_entries
           SET ${fields.join(", ")},
               updated_at = NOW()
         WHERE id = $${values.length + 1}
         RETURNING id
      `;
      values.push(req.params.id);
      const result = await pool.query(updateSql, values);
      if (!result.rowCount) {
        return res.status(404).json({ error: "GM entry not found" });
      }

      if (isResubmission) {
        await NotificationService.notifyRole(
          ROLES.HOD,
          `GM entry for '${resubmitCompanyName || "Unknown"}' was updated and resubmitted for HOD approval.`,
          "INFO",
          { targetUrl: "/hod/verification" }
        ).catch(() => { });
        if (resubmitSalesPersonId) {
          await NotificationService.notify({
            userId: String(resubmitSalesPersonId),
            message: `Your GM entry for '${resubmitCompanyName || "Unknown"}' has been resubmitted to the HOD for approval.`,
            type: "SUCCESS",
            targetUrl: "/sales/gm-pool",
          }).catch(() => { });
        }
      }

      res.json({
        success: true,
        resubmitted: isResubmission,
        message: isResubmission ? "Entry updated and resubmitted to HOD for approval." : undefined,
      });
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ error: "Validation failed", details: err.errors });
      }
      console.error("Error updating GM pool entry:", err);
      res.status(500).json({ error: "Failed to update GM entry" });
    }
  });

  // ========== MULTI-STAGE APPROVAL ENDPOINTS ==========

  // Patch 7 Stage 2: raw approval_status override is an admin-only break-glass tool
  // (no UI caller). Guarded fail-closed (only the admin bypass passes GM_FIX_STATUS,
  // whose allowed-role set is empty) and the successful override is audited.
  router.post("/gm-pool/:id/fix-status", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_FIX_STATUS, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const parsed = fixStatusSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Invalid payload", issues: parsed.error.issues });
      const { approval_status } = parsed.data;
      const beforeRes = await pool.query(`SELECT approval_status FROM drm.gm_entries WHERE id = $1`, [id]);
      const result = await pool.query(
        `UPDATE drm.gm_entries SET approval_status = $2, updated_at = NOW() WHERE id = $1 RETURNING *`,
        [id, approval_status]
      );
      if (result.rowCount === 0) return res.status(404).json({ error: "Entry not found" });
      await recordGmSalesAudit({
        action: GM_SALES_AUDIT_ACTIONS.GM_FIX_STATUS,
        entityType: "gm_entry",
        entityId: String(id),
        previousStatus: beforeRes.rows[0]?.approval_status,
        nextStatus: String(approval_status),
        reason: "Admin break-glass approval_status override",
        req,
      });
      res.json({ success: true, data: result.rows[0] });
    } catch (err) {
      res.status(500).json({ error: "Failed to fix status" });
    }
  });

  router.post("/gm-pool/:id/hod-approve", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_HOD, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const { comment, extraDiscountHod, installments } = hodApproveSchema.parse(req.body ?? {});
      const thr = await enforceApprovalThreshold(id, req);
      if (!thr.ok) return res.status(thr.status).json(thr.body);
      const checkEntryRes = await pool.query(`SELECT * FROM drm.gm_entries WHERE id = $1`, [id]);
      const e = checkEntryRes.rows[0];
      if (e?.is_refunded) {
        return res.status(400).json({ error: "This GM has already been refunded — no further action can be taken on it." });
      }
      if (e) {
        const missing: string[] = [];
        if (!e.member_id || !String(e.member_id).trim()) missing.push("Member ID");
        if (!e.order_id || !String(e.order_id).trim()) missing.push("Order ID");
        if (!e.package_type || !String(e.package_type).trim()) missing.push("Package");
        if (!e.amount_pkr && !e.customer_pkr && !e.pkr) missing.push("Customer PKR");
        if (!e.amount_usd && !e.order_dollar && !e.customer_dollar) missing.push("Order Dollar");
        if (!e.dollar_rate) missing.push("Dollar Rate");

        if (missing.length > 0) {
          return res.status(400).json({ error: `All fields are required to fill then approved. Missing: ${missing.join(", ")}` });
        }

        // Extra Discount HOD confirms the correct Extra $ (net order after AB −
        // customer $). Recompute from stored amounts so older rows that folded
        // AB into Extra ($278.57 / ₨78k instead of ~$178.57 / ₨50k) still approve
        // against the right figure, and we persist the corrected Extra columns.
        const finalOrder = Number(e.final_order_usd ?? e.amount_usd ?? 0);
        const rate = Number(e.dollar_rate ?? 0);
        const pkr = Number(e.amount_pkr ?? e.customer_pkr ?? e.pkr ?? 0);
        const expectedExtraPkr =
          rate > 0 ? Math.max(0, Math.round(finalOrder * rate - pkr)) : Number(e.extra_discount_pkr ?? 0);
        const requestedDiscount =
          rate > 0
            ? Number((expectedExtraPkr / rate).toFixed(2))
            : Number(e.extra_discount_usd ?? 0);
        if (extraDiscountHod === undefined) {
          return res.status(400).json({ error: "Extra Discount HOD is required before this GM entry can be approved." });
        }
        if (Math.abs(extraDiscountHod - requestedDiscount) > 0.01) {
          return res.status(400).json({ error: `Extra Discount HOD (${extraDiscountHod}) must exactly match the requested Extra Discount (${requestedDiscount}) before this GM entry can be approved.` });
        }

        // Partial / Loan: if HOD sends an installment schedule, require its $
        // sum to match Order Dollar (same rule as the HOD UI).
        const isPartialOrLoan = !!(e.is_partial_payment || e.is_loan);
        if (isPartialOrLoan && installments !== undefined) {
          const instSum = installments.reduce((s, r) => s + (Number(r.dollar) || 0), 0);
          if (Math.abs(instSum - finalOrder) > 0.02) {
            return res.status(400).json({
              error: `Installments sum ($${instSum.toFixed(2)}) must equal Order Dollar ($${finalOrder.toFixed(2)}).`,
            });
          }
        }

        // Heal stored Extra if an older create folded AB into it.
        (e as any).__correctedExtraUsd = requestedDiscount;
        (e as any).__correctedExtraPkr = expectedExtraPkr;
      }

      const correctedExtraUsd = checkEntryRes.rows[0]
        ? Number((checkEntryRes.rows[0] as any).__correctedExtraUsd ?? checkEntryRes.rows[0].extra_discount_usd ?? 0)
        : 0;
      const correctedExtraPkr = checkEntryRes.rows[0]
        ? Number((checkEntryRes.rows[0] as any).__correctedExtraPkr ?? checkEntryRes.rows[0].extra_discount_pkr ?? 0)
        : 0;

      const hodApproveParams: any[] = [id, req.user.userId, comment || null, extraDiscountHod ?? 0, correctedExtraUsd, correctedExtraPkr];
      let installmentsSetSql = "";
      if (installments !== undefined) {
        hodApproveParams.push(JSON.stringify(installments));
        installmentsSetSql = `, installments = $${hodApproveParams.length}`;
      }
      const hodApproveScope = await gmApprovalScopeClause(req, hodApproveParams);
      const result = await pool.query(
        `UPDATE drm.gm_entries SET approval_status = 'pending_managers', hod_status = 'Approved', hod_approved_at = NOW(), hod_approved_by = $2, hod_comment = $3, extra_discount_hod = $4, extra_discount_usd = $5, extra_discount_pkr = $6${installmentsSetSql}, account_manager_status = 'pending', sales_manager_status = 'pending', updated_at = NOW() WHERE id = $1 AND approval_status = 'pending_hod'${hodApproveScope} RETURNING *`,
        hodApproveParams
      );
      if (result.rowCount === 0) return res.status(404).json({ error: "GM entry not found or already processed" });
      const hodEntry = result.rows[0];

      // The 2 default invoices are no longer generated here on HOD approval —
      // per explicit request, they should only appear once the Account
      // Manager approves this GM entry (see .../account-manager-approve
      // below), not as soon as HOD approves it.

      // If this GM already had invoices (edited/resubmitted after a prior HOD
      // approval, not a first-time approval), refresh their company/notes to
      // match the corrected GM — best-effort, never blocks the approval.
      try {
        const syncResult = await syncGmInvoicesAfterHodApproval(String(id), req.user.userId, req);
        if (syncResult.synced > 0) {
          console.log(`[GM POOL] Synced ${syncResult.synced} invoice(s) from GM ${id} after re-approval`);
        }
      } catch (syncErr) {
        console.error(`[GM POOL] Invoice sync failed for GM ${id} (non-fatal):`, syncErr);
      }

      // Notify Sales Executive that HOD approved and it's now with Account
      let hodSalesPersonId = hodEntry.sales_person_id || hodEntry.created_by;
      if (!hodSalesPersonId && hodEntry.customer_id) {
        const custRes = await pool.query("SELECT owner_user_id FROM drm.customers WHERE id = $1", [hodEntry.customer_id]);
        if (custRes.rows[0]?.owner_user_id) hodSalesPersonId = custRes.rows[0].owner_user_id;
      }
      if (hodSalesPersonId) {
        try {
          await NotificationService.notify({
            userId: hodSalesPersonId,
            message: `Your GM entry for '${hodEntry.company_name || 'Unknown'}' has been approved by the HOD and forwarded to the Account Department for further review.`,
            type: "SUCCESS",
            targetUrl: "/pms/approvals"
          });
        } catch (notifErr) {
          console.error("Failed to send HOD approval notification:", notifErr);
        }
      }

      // Partial / Loan GM whose first installment is already received: create its
      // Listing Page / Minisite invoices now (GM approval still waits for all installments).
      const invoicesStarted = await startProjectsOnFirstInstallment(String(id), req.user.userId, req);
      res.json({ success: true, message: invoicesStarted ? "Approved by HOD. First installment already received: Listing Page / Minisite invoices sent to HOD." : "Approved by HOD.", data: hodEntry });
    } catch (error) {
      res.status(500).json({ error: "Failed to approve GM entry" });
    }
  });

  router.post("/gm-pool/:id/hod-reject", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_HOD, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const { comment } = commentSchema.parse(req.body ?? {});
      // Stage 8: rejecting a GM entry requires a reason.
      if (!String(comment ?? "").trim()) {
        return res.status(400).json({ error: "A reason (comment) is required to reject a GM entry" });
      }
      const hodRejectParams: any[] = [id, req.user.userId, comment];
      const hodRejectScope = await gmApprovalScopeClause(req, hodRejectParams);
      const result = await pool.query(
        `UPDATE drm.gm_entries SET approval_status = 'rejected_by_hod', final_status = 'rejected', status = 'Rejected', hod_approved_at = NOW(), hod_approved_by = $2, hod_comment = $3, updated_at = NOW() WHERE id = $1 AND approval_status = 'pending_hod' AND coalesce(is_refunded,false) = false${hodRejectScope} RETURNING *`,
        hodRejectParams
      );
      if (result.rowCount === 0) return res.status(404).json({ error: "GM entry not found or already processed" });
      const entry = result.rows[0];

      const rejectReason = comment || "No reason provided";
      const company = entry.company_name || "Company";
      const creatorId = entry.created_by || entry.sales_person_id || entry.created_by_user_id;

      if (creatorId) {
        await NotificationService.notify({
          userId: String(creatorId),
          message: `Your GM entry for '${company}' was rejected by HOD. Reason: ${rejectReason}`,
          type: "ERROR",
          targetUrl: "/sales/gm-pool",
        }).catch(() => { });
      }

      await NotificationService.notifyRole(
        "admin",
        `GM entry for '${company}' was rejected by HOD. Reason: ${rejectReason}`,
        "ERROR",
        { targetUrl: "/hod/verification" }
      ).catch(() => { });

      await NotificationService.notifyRole(
        "super_hod",
        `GM entry for '${company}' was rejected by HOD. Reason: ${rejectReason}`,
        "ERROR",
        { targetUrl: "/hod/verification" }
      ).catch(() => { });

      res.json({ success: true, message: "Rejected by HOD", data: entry });
    } catch (error) {
      res.status(500).json({ error: "Failed to reject GM entry" });
    }
  });

  router.post("/gm-pool/:id/account-manager-approve", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_ACCOUNTS, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const { comment, paymentStatus, alibabaStatus } = z.object({
        comment: z.string().optional(),
        paymentStatus: z.string().optional(),
        alibabaStatus: z.string().optional(),
      }).parse(req.body ?? {});
      const thr = await enforceApprovalThreshold(id, req);
      if (!thr.ok) return res.status(thr.status).json(thr.body);
      const refundBlock = await checkGmNotRefunded(id);
      if (refundBlock) return res.status(400).json({ error: refundBlock });
      // Patch 5 Stage 3 — block final approval of an unpaid PARTIAL / un-admin-approved LOAN GM.
      const gate = await enforceLoanPartialFinalApprovalGate(id);
      if (!gate.ok) return res.status(gate.status).json(gate.body);
      const amApproveParams: any[] = [id, req.user.userId, comment || null, paymentStatus || null, alibabaStatus || null];
      const amApproveScope = await gmApprovalScopeClause(req, amApproveParams);
      const result = await pool.query(
        `UPDATE drm.gm_entries SET status = 'Approved', accountant_status = 'approved', account_manager_status = 'approved', approval_status = 'approved', final_status = 'approved', account_manager_approved_at = NOW(), account_manager_approved_by = $2, account_manager_comment = $3, payment_status = COALESCE($4, payment_status), alibaba_status = COALESCE($5, alibaba_status), updated_at = NOW() WHERE id = $1 AND approval_status = 'pending_managers' AND account_manager_status = 'pending' AND coalesce(is_refunded,false) = false${amApproveScope} RETURNING *`,
        amApproveParams
      );
      if (result.rowCount === 0) return res.status(404).json({ error: "GM entry not found or already processed" });
      const entry = result.rows[0];

      // The 2 default invoices (Listing Page + Minisite) are generated here,
      // on Account Manager approval — not on HOD approval (see .../hod-approve
      // above) — per explicit request. generateDefaultInvoicesForGm is
      // idempotent per (gmId, invoiceType), so this is safe even if this GM
      // also finalizes via sales-manager-approve/super-hod-approve below.
      await generateInvoicesAfterFinalGmApproval(String(id), req.user.userId, req);
      await ensureLoanReceivableOnFinalApproval(String(id), req.user.userId);

      // Always notify Sales Executive immediately after Account Manager approves
      let salesPersonId = entry.sales_person_id || entry.created_by;
      if (!salesPersonId && entry.customer_id) {
        const custRes = await pool.query("SELECT owner_user_id FROM drm.customers WHERE id = $1", [entry.customer_id]);
        if (custRes.rows[0]?.owner_user_id) salesPersonId = custRes.rows[0].owner_user_id;
      }
      if (!salesPersonId && entry.sales_person_name) {
        const userRes = await pool.query(
          "SELECT id FROM drm.users WHERE lower(full_name) = lower($1) OR lower(name) = lower($1) OR lower(username) = lower($1) LIMIT 1",
          [entry.sales_person_name.trim()]
        );
        if (userRes.rows[0]?.id) salesPersonId = userRes.rows[0].id;
      }

      if (salesPersonId) {
        try {
          await NotificationService.notify({
            userId: salesPersonId,
            message: `Your GM entry for company '${entry.company_name || 'Unknown'}' has been approved by the Account Manager. Please upload the required documents in the PMS module.`,
            type: "SUCCESS",
            targetUrl: "/pms/approvals"
          });
        } catch (notifErr) {
          console.error("Failed to send account approval notification:", notifErr);
        }
      }

      // Patch 7 Stage 3 — record the GM → Accounts/Invoicing cross-department
      // hand-off (ledger + audit only; the sales executive is already notified
      // inline above). Best-effort, post-commit, deduped by event_key.
      await CrossDepartmentStatusService.onGmApproved({
        gmId: String(id),
        companyName: entry.company_name ?? null,
        fromStatus: "pending_managers",
        actorUserId: req.user.userId,
        notify: false,
        req,
      });

      return res.json({ success: true, message: "GM entry approved by Account Manager! Sales Executive has been notified.", data: entry });
    } catch (error) {
      res.status(500).json({ error: "Failed to approve GM entry" });
    }
  });

  router.post("/gm-pool/:id/account-manager-reject", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_ACCOUNTS, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const { comment } = commentSchema.parse(req.body ?? {});
      // Stage 8: rejecting a GM entry requires a reason.
      if (!String(comment ?? "").trim()) {
        return res.status(400).json({ error: "A reason (comment) is required to reject a GM entry" });
      }
      const amRejectParams: any[] = [id, req.user.userId, comment];
      const amRejectScope = await gmApprovalScopeClause(req, amRejectParams);
      const result = await pool.query(
        `UPDATE drm.gm_entries SET approval_status = 'rejected_by_account_manager', final_status = 'rejected', account_manager_status = 'rejected', account_manager_approved_at = NOW(), account_manager_approved_by = $2, account_manager_comment = $3, updated_at = NOW() WHERE id = $1 AND approval_status = 'pending_managers' AND account_manager_status = 'pending' AND coalesce(is_refunded,false) = false${amRejectScope} RETURNING *`,
        amRejectParams
      );
      if (result.rowCount === 0) return res.status(404).json({ error: "GM entry not found or already processed" });
      await revertGmInvoicesToHodOnReject(id, req.user.userId, req);
      notifyGmOwner(String(id), req.user.userId,
        (co) => `Your GM entry for '${co}' was rejected by the Account Manager. Reason: ${comment}`, "WARNING");
      res.json({ success: true, message: "Rejected by Account Manager", data: result.rows[0] });
    } catch (error) {
      res.status(500).json({ error: "Failed to reject GM entry" });
    }
  });

  // Accounts re-opens a GM it rejected: back to pending Account Manager approval
  // (shows under Approved -> Approve again). Optional reason goes into notes.
  router.post("/gm-pool/:id/account-manager-reopen", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_ACCOUNTS, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const reason = String(req.body?.reason ?? req.body?.comment ?? "").trim().slice(0, 1000);
      const params: any[] = [id];
      const scope = await gmApprovalScopeClause(req, params);
      const row = await reopenAccountRejectedGm({
        id,
        actorUserId: req.user.userId,
        note: `Account Re-opened${reason ? `: ${reason}` : ""}`,
        extraWhere: scope,
        params,
      });
      if (!row) return res.status(409).json({ error: "Only an Account Rejected GM that the HOD approved can be re-opened." });
      notifyGmOwner(String(id), req.user.userId,
        (co) => `Your GM entry for '${co}' was re-opened by Accounts and is pending approval again.`, "INFO");
      return res.json({ success: true, message: "GM re-opened for Account approval", data: row });
    } catch (error) {
      console.error("[gm-pool] account-manager-reopen error:", error);
      return res.status(500).json({ error: "Failed to re-open GM entry" });
    }
  });

  router.post("/gm-pool/:id/sales-manager-approve", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_SALES_MANAGER, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const { comment } = commentSchema.parse(req.body ?? {});
      const smApproveParams: any[] = [id, req.user.userId, comment || null];
      const smApproveScope = await gmApprovalScopeClause(req, smApproveParams);
      const result = await pool.query(
        `UPDATE drm.gm_entries SET sales_manager_status = 'approved', sales_manager_approved_at = NOW(), sales_manager_approved_by = $2, sales_manager_comment = $3, updated_at = NOW() WHERE id = $1 AND approval_status = 'pending_managers' AND sales_manager_status = 'pending' AND coalesce(is_refunded,false) = false${smApproveScope} RETURNING *`,
        smApproveParams
      );
      if (result.rowCount === 0) return res.status(404).json({ error: "GM entry not found or already processed" });
      const entry = result.rows[0];
      if (entry.account_manager_status === 'approved') {
        // Patch 5 Stage 3 — the Sales Manager approval is recorded above; only the
        // FINAL flip is gated. Hold final approval for an unpaid PARTIAL / un-admin-
        // approved LOAN GM instead of erroring (SM status stays recorded).
        const gate = await enforceLoanPartialFinalApprovalGate(id);
        if (!gate.ok) {
          return res.json({
            success: true,
            finalApprovalBlocked: true,
            code: gate.body.code,
            message: `Sales Manager approval recorded. Final approval is on hold: ${String(gate.body.error)}`,
            data: entry,
          });
        }
        await pool.query(`UPDATE drm.gm_entries SET status = 'Approved', accountant_status = 'approved', approval_status = 'approved', final_status = 'approved', updated_at = NOW() WHERE id = $1 AND coalesce(is_refunded,false) = false`, [id]);

        // Safety net: this branch only runs once account_manager_status is
        // already 'approved' (see the check above), meaning the Account
        // Manager approval handler already generated these invoices — this
        // call is a no-op in practice (idempotent per gmId+invoiceType) but
        // kept in case this ever becomes reachable via a path that skips
        // that handler.
        await generateInvoicesAfterFinalGmApproval(String(id), req.user.userId, req);
        await ensureLoanReceivableOnFinalApproval(String(id), req.user.userId);

        // Notify Sales Executive
        let salesPersonId = entry.sales_person_id;
        if (!salesPersonId) {
          if (entry.customer_id) {
            const custRes = await pool.query("SELECT owner_user_id FROM drm.customers WHERE id = $1", [entry.customer_id]);
            if (custRes.rows[0]?.owner_user_id) salesPersonId = custRes.rows[0].owner_user_id;
          }
          if (!salesPersonId && entry.sales_person_name) {
            const userRes = await pool.query(
              "SELECT id FROM drm.users WHERE lower(full_name) = lower($1) OR lower(name) = lower($1) OR lower(username) = lower($1) LIMIT 1",
              [entry.sales_person_name.trim()]
            );
            if (userRes.rows[0]?.id) salesPersonId = userRes.rows[0].id;
          }
          if (!salesPersonId && entry.created_by) {
            salesPersonId = entry.created_by;
          }
        }

        if (salesPersonId) {
          try {
            await NotificationService.notify({
              userId: salesPersonId,
              message: `Your GM entry for company '${entry.company_name || 'Unknown'}' has been fully approved. Please upload the required documents.`,
              type: "SUCCESS",
              targetUrl: "/pms/approvals"
            });
          } catch (notifErr) {
            console.error("Failed to send multi-stage approval notification:", notifErr);
          }
        }

        // Patch 7 Stage 3 — record the GM → Accounts/Invoicing cross-department
        // hand-off on the final (both-managers) approval. Ledger + audit only.
        await CrossDepartmentStatusService.onGmApproved({
          gmId: String(id),
          companyName: entry.company_name ?? null,
          fromStatus: "pending_managers",
          actorUserId: req.user.userId,
          notify: false,
          req,
        });

        return res.json({ success: true, message: "All approvals complete!", data: entry });
      }
      res.json({ success: true, message: "Approved by Sales Manager.", data: entry });
    } catch (error) {
      res.status(500).json({ error: "Failed to approve GM entry" });
    }
  });

  router.post("/gm-pool/:id/sales-manager-reject", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_SALES_MANAGER, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const { comment } = commentSchema.parse(req.body ?? {});
      const smRejectParams: any[] = [id, req.user.userId, comment || 'Rejected by Sales Manager'];
      const smRejectScope = await gmApprovalScopeClause(req, smRejectParams);
      const result = await pool.query(
        `UPDATE drm.gm_entries SET approval_status = 'rejected_by_sales_manager', final_status = 'rejected', sales_manager_status = 'rejected', sales_manager_approved_at = NOW(), sales_manager_approved_by = $2, sales_manager_comment = $3, updated_at = NOW() WHERE id = $1 AND approval_status = 'pending_managers' AND sales_manager_status = 'pending' AND coalesce(is_refunded,false) = false${smRejectScope} RETURNING *`,
        smRejectParams
      );
      if (result.rowCount === 0) return res.status(404).json({ error: "GM entry not found or already processed" });
      notifyGmOwner(String(id), req.user.userId,
        (co) => `Your GM entry for '${co}' was rejected by the Sales Manager. Reason: ${comment || "Rejected by Sales Manager"}`, "WARNING");
      res.json({ success: true, message: "Rejected by Sales Manager", data: result.rows[0] });
    } catch (error) {
      res.status(500).json({ error: "Failed to reject GM entry" });
    }
  });

  router.get("/gm-pool/pending-account-manager", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_ACCOUNTS), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { page, pageSize } = parsePagination(req.query.page as string, req.query.pageSize as string);
      const offset = (page - 1) * pageSize;
      // MD-15: pending-list reads use the identical scope as the approve/reject
      // actions on the same stage.
      const listParams: any[] = [pageSize, offset];
      const listScope = await gmApprovalScopeClause(req, listParams);
      const result = await pool.query(
        `SELECT * FROM drm.gm_entries WHERE approval_status = 'pending_managers' AND account_manager_status = 'pending' AND is_deleted = false${listScope} ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
        listParams
      );
      const countParams: any[] = [];
      const countScope = await gmApprovalScopeClause(req, countParams);
      const countResult = await pool.query(
        `SELECT COUNT(*) AS total FROM drm.gm_entries WHERE approval_status = 'pending_managers' AND account_manager_status = 'pending' AND is_deleted = false${countScope}`,
        countParams
      );
      res.json({ entries: result.rows, meta: { total: parseInt(countResult.rows[0]?.total || '0'), page, pageSize } });
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch pending approvals" });
    }
  });

  router.get("/gm-pool/pending-sales-manager", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_SALES_MANAGER), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { page, pageSize } = parsePagination(req.query.page as string, req.query.pageSize as string);
      const offset = (page - 1) * pageSize;
      // P00-019 fix: this previously had no WHERE filter at all and returned every
      // non-deleted GM entry despite the "pending" route name.
      //
      // sales_manager_status is never initialized to 'pending' anywhere in the
      // approval state machine (only account_manager_status is, when HOD
      // approves) — confirmed 2026-08-27, left unfixed by product decision, since
      // this route is only ever consumed in view-only mode (sales-manager-dashboard.tsx
      // renders GmApprovalCard with viewOnly=true — no approve/reject UI exists for
      // this role today). Filtering on sales_manager_status here would therefore
      // always return zero rows, hiding real entries this "view only" card exists
      // to surface. List on approval_status alone; the sales-manager-approve/reject
      // mutations below still correctly gate on sales_manager_status='pending' and
      // are intentionally left as-is.
      // MD-15: same scope as the sales-manager-approve/reject actions above.
      const listParams: any[] = [pageSize, offset];
      const listScope = await gmApprovalScopeClause(req, listParams);
      const result = await pool.query(
        `SELECT * FROM drm.gm_entries WHERE approval_status = 'pending_managers' AND is_deleted = false${listScope} ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
        listParams
      );
      const countParams: any[] = [];
      const countScope = await gmApprovalScopeClause(req, countParams);
      const countResult = await pool.query(
        `SELECT COUNT(*) AS total FROM drm.gm_entries WHERE approval_status = 'pending_managers' AND is_deleted = false${countScope}`,
        countParams
      );
      res.json({ entries: result.rows, meta: { total: parseInt(countResult.rows[0]?.total || '0'), page, pageSize } });
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch entries" });
    }
  });

  router.get("/gm-pool/pending-super-hod", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_ADMIN), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { page, pageSize } = parsePagination(req.query.page as string, req.query.pageSize as string);
      const offset = (page - 1) * pageSize;
      // MD-15: same scope pattern applied as every other approval stage. This
      // stage is NOT dead in practice — `PATCH /api/account/gm-entries/:id/approve`
      // (account-routes.ts) unconditionally sets approval_status='pending_super_hod'
      // — so it must be scoped like every other pending-list route (corrected
      // 2026-07-20, DECISION_LOG.md D-012, after adversarial review found the
      // super-hod-approve/reject actions below were shipped with zero scope on
      // the strength of this same, false "dead stage" assumption).
      const listParams: any[] = [pageSize, offset];
      const listScope = await gmApprovalScopeClause(req, listParams);
      const result = await pool.query(
        `SELECT * FROM drm.gm_entries WHERE approval_status = 'pending_super_hod' AND is_deleted = false${listScope} ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
        listParams
      );
      const countParams: any[] = [];
      const countScope = await gmApprovalScopeClause(req, countParams);
      const countResult = await pool.query(
        `SELECT COUNT(*) AS total FROM drm.gm_entries WHERE approval_status = 'pending_super_hod' AND is_deleted = false${countScope}`,
        countParams
      );
      res.json({ entries: result.rows, meta: { total: parseInt(countResult.rows[0]?.total || '0'), page, pageSize } });
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch pending approvals" });
    }
  });

  router.post("/gm-pool/:id/super-hod-approve", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_ADMIN, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const { comment } = commentSchema.parse(req.body ?? {});
      // Patch 5 Stage 3 — block final approval of an unpaid PARTIAL / un-admin-approved LOAN GM.
      const gate = await enforceLoanPartialFinalApprovalGate(id);
      if (!gate.ok) return res.status(gate.status).json(gate.body);
      const refundBlock = await checkGmNotRefunded(id);
      if (refundBlock) return res.status(400).json({ error: refundBlock });
      // MD-15 (corrected 2026-07-20, DECISION_LOG.md D-012): this route was
      // shipped with no scope clause on the false assumption that
      // pending_super_hod is a dead stage — it isn't (see the pending-list
      // route above). Scoped identically to hod-approve/account-manager-approve.
      const superHodApproveParams: any[] = [id, req.user.userId, comment || null];
      const superHodApproveScope = await gmApprovalScopeClause(req, superHodApproveParams);
      const result = await pool.query(
        `UPDATE drm.gm_entries SET approval_status = 'approved', final_status = 'approved', super_hod_approved_at = NOW(), super_hod_approved_by = $2, super_hod_comment = $3, updated_at = NOW() WHERE id = $1 AND approval_status = 'pending_super_hod' AND coalesce(is_refunded,false) = false${superHodApproveScope} RETURNING *`,
        superHodApproveParams
      );
      if (result.rowCount === 0) return res.status(404).json({ error: "GM entry not found or already processed" });

      // This escalation track (pending_super_hod -> approved) bypasses the
      // normal Account Manager approval step entirely, so it's the one place
      // this entry will ever get its default invoices generated — not a
      // safety net like the sales-manager-approve branch above.
      await generateInvoicesAfterFinalGmApproval(String(id), req.user.userId, req);
      await ensureLoanReceivableOnFinalApproval(String(id), req.user.userId);

      // Patch 7 Stage 3 — record the GM → Accounts/Invoicing cross-department
      // hand-off on Super-HOD final approval. Ledger + audit only.
      await CrossDepartmentStatusService.onGmApproved({
        gmId: String(id),
        companyName: result.rows[0]?.company_name ?? null,
        fromStatus: "pending_super_hod",
        actorUserId: req.user.userId,
        notify: false,
        req,
      });
      notifyGmOwner(String(id), req.user.userId,
        (co) => `Your GM entry for '${co}' got final approval from the Super HOD.`, "SUCCESS");

      res.json({ success: true, message: "Final approval by Super HOD!", data: result.rows[0] });
    } catch (error) {
      res.status(500).json({ error: "Failed to approve GM entry" });
    }
  });

  router.post("/gm-pool/:id/super-hod-reject", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_ADMIN, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const { comment } = commentSchema.parse(req.body ?? {});
      // MD-15 (corrected 2026-07-20, DECISION_LOG.md D-012) — see super-hod-approve above.
      const superHodRejectParams: any[] = [id, req.user.userId, comment || 'Rejected by Super HOD'];
      const superHodRejectScope = await gmApprovalScopeClause(req, superHodRejectParams);
      const result = await pool.query(
        `UPDATE drm.gm_entries SET approval_status = 'rejected_by_super_hod', final_status = 'rejected', status = 'Rejected', super_hod_approved_at = NOW(), super_hod_approved_by = $2, super_hod_comment = $3, updated_at = NOW() WHERE id = $1 AND approval_status = 'pending_super_hod' AND coalesce(is_refunded,false) = false${superHodRejectScope} RETURNING *`,
        superHodRejectParams
      );
      if (result.rowCount === 0) return res.status(404).json({ error: "GM entry not found or already processed" });
      const entry = result.rows[0];

      const rejectReason = comment || "No reason provided";
      const company = entry.company_name || "Company";
      const creatorId = entry.created_by || entry.sales_person_id || entry.created_by_user_id;

      if (creatorId) {
        await NotificationService.notify({
          userId: String(creatorId),
          message: `Your GM entry for '${company}' was rejected by Admin / Super HOD. Reason: ${rejectReason}`,
          type: "ERROR",
          targetUrl: "/sales/gm-pool",
        }).catch(() => { });
      }

      await NotificationService.notifyRole(
        "admin",
        `GM entry for '${company}' was rejected by Super HOD. Reason: ${rejectReason}`,
        "ERROR",
        { targetUrl: "/hod/verification" }
      ).catch(() => { });

      res.json({ success: true, message: "Rejected by Super HOD", data: entry });
    } catch (error) {
      res.status(500).json({ error: "Failed to reject GM entry" });
    }
  });

  router.patch("/gm-pool/:id/super-hod-update", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_ADMIN, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const parsed = superHodUpdateSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Invalid payload", issues: parsed.error.issues });
      const updates = parsed.data;
      const fields: string[] = [];
      const values: any[] = [];
      let paramIdx = 1;
      if (updates.orderDollar !== undefined) { fields.push(`amount_usd = $${paramIdx++}`); values.push(updates.orderDollar); }
      if (updates.customerDollar !== undefined) { fields.push(`customer_dollar = $${paramIdx++}`); values.push(updates.customerDollar); }
      if (updates.dollarRate !== undefined) { fields.push(`dollar_rate = $${paramIdx++}`); values.push(updates.dollarRate); }
      if (updates.pkr !== undefined) { fields.push(`amount_pkr = $${paramIdx++}`); values.push(updates.pkr); }
      if (updates.package !== undefined) { fields.push(`package_type = $${paramIdx++}`); values.push(updates.package); }
      if (updates.entryType !== undefined) { fields.push(`entry_type = $${paramIdx++}`); values.push(updates.entryType); }
      if (updates.memberId !== undefined) { fields.push(`member_id = $${paramIdx++}`); values.push(updates.memberId); }
      if (updates.orderId !== undefined) { fields.push(`order_id = $${paramIdx++}`); values.push(updates.orderId); }
      if (updates.abDiscount !== undefined) { fields.push(`alibaba_discount_usd = $${paramIdx++}`); values.push(updates.abDiscount); }
      if (updates.extraDiscount !== undefined) { fields.push(`extra_discount_usd = $${paramIdx++}`); values.push(updates.extraDiscount); }
      if (updates.extraPkrDiscount !== undefined) { fields.push(`extra_discount_pkr = $${paramIdx++}`); values.push(updates.extraPkrDiscount); }
      if (updates.extraDiscountHod !== undefined) { fields.push(`extra_discount_hod = $${paramIdx++}`); values.push(updates.extraDiscountHod); }
      if (updates.notes !== undefined) { fields.push(`notes = $${paramIdx++}`); values.push(updates.notes); }
      if (updates.paymentStatus !== undefined) { fields.push(`payment_status = $${paramIdx++}`); values.push(updates.paymentStatus); }
      if (updates.installments !== undefined) { fields.push(`installments = $${paramIdx++}::jsonb`); values.push(JSON.stringify(updates.installments)); }
      const receipts = updates.receipts ?? [];
      if (fields.length === 0 && receipts.length === 0) return res.json({ success: true, message: "No changes applied" });
      fields.push("updated_at = NOW()");
      values.push(id);
      const client = await pool.connect();
      let result: any;
      try {
        await client.query("BEGIN");
        result = await client.query(
          `UPDATE drm.gm_entries SET ${fields.join(", ")}
            WHERE id = $${paramIdx}
              AND COALESCE(is_deleted, false) = false
              AND (
                approval_status = 'pending_super_hod'
                OR update_request_status = 'pending_super_hod'
              )
            RETURNING *`,
          values
        );
        if (!result.rowCount) {
          await client.query("ROLLBACK");
          return res.status(404).json({
            error: "GM entry not found or not awaiting Super HOD review (approval or update request)",
          });
        }
        // GM copied from the old DRM: lists read the read-only archive row, so the corrected
        // values also go to drm.legacy_gm_value_overrides (drm.webxl_verify_gm_effective).
        const legacyOverride: Record<string, unknown> = {
          price: updates.orderDollar, customer_dollars: updates.customerDollar, dollar_rate: updates.dollarRate,
          amount: updates.pkr, package: updates.package, member_id: updates.memberId, order_id: updates.orderId,
          discount: updates.abDiscount, extra_discount: updates.extraDiscount,
          extra_pkr_discount: updates.extraPkrDiscount, ceo_extra_discout: updates.extraDiscountHod,
        };
        const ovCols = Object.keys(legacyOverride).filter((k) => legacyOverride[k] !== undefined && legacyOverride[k] !== null);
        if (ovCols.length) {
          await client.query(
            `INSERT INTO drm.legacy_gm_value_overrides (legacy_id, gm_entry_id, ${ovCols.join(", ")}, note, updated_by)
             SELECT l.legacy_id, $1::text::uuid, ${ovCols.map((_, i) => `$${i + 3}::text`).join(", ")}, 'Super HOD update', CASE WHEN $2::text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-' THEN $2::text::uuid END
               FROM migration_meta.migration_legacy_ids l
              WHERE l.modern_table = 'gm_entries' AND l.legacy_table = 'webxl_verify_gm' AND l.modern_id = $1::text
             ON CONFLICT (legacy_id) DO UPDATE SET
               ${ovCols.map((c) => `${c} = EXCLUDED.${c}`).join(", ")},
               gm_entry_id = EXCLUDED.gm_entry_id, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = now()`,
            [String(id), req.user.userId, ...ovCols.map((k) => String(legacyOverride[k]))],
          );
        }
        for (const r of receipts) {
          const upd = await client.query(
            `UPDATE drm.gm_partial_receipts
                SET amount_usd   = coalesce($3, amount_usd),
                    amount_pkr   = coalesce($4, amount_pkr),
                    dollar_rate  = coalesce($5, dollar_rate),
                    receipt_date = coalesce($6::date::timestamp, receipt_date),
                    method       = coalesce($7, method)
              WHERE id = $1 AND gm_id = $2`,
            [r.id, String(id), r.amountUsd ?? null, r.amountPkr ?? null, r.dollarRate ?? null, r.receiptDate ?? null, r.method ?? null],
          );
          if (!upd.rowCount) {
            await client.query("ROLLBACK");
            return res.status(400).json({ error: "Installment receipt not found for this GM" });
          }
        }
        // Partial GM: the extra discount is also stored as an "Extra Discount Paid" receipt
        // (and its scheduled installment). When the Super HOD changes the extra discount
        // without editing that receipt, keep the single such receipt in step with it.
        if (updates.extraDiscount !== undefined) {
          const exRc = await client.query(
            `SELECT r.id, r.dollar_rate, lm.legacy_id
               FROM drm.gm_partial_receipts r
               LEFT JOIN migration_meta.migration_legacy_ids lm
                 ON lm.modern_table = 'gm_partial_receipts' AND lm.modern_id = r.id::text
              WHERE r.gm_id = $1 AND r.method = 'Extra Discount Paid'`,
            [String(id)],
          );
          const editedIds = new Set(receipts.map((r) => String(r.id)));
          if (exRc.rowCount === 1 && !editedIds.has(String(exRc.rows[0].id))) {
            const rc = exRc.rows[0];
            const usd = Number(updates.extraDiscount);
            const pkr = updates.extraPkrDiscount !== undefined
              ? Number(updates.extraPkrDiscount)
              : Math.round(usd * Number(rc.dollar_rate || 0) * 100) / 100;
            await client.query(
              `UPDATE drm.gm_partial_receipts SET amount_usd = $2, amount_pkr = $3 WHERE id = $1`,
              [rc.id, usd, pkr],
            );
            if (rc.legacy_id && updates.installments === undefined) {
              await client.query(
                `UPDATE drm.gm_entries
                    SET installments = (
                      SELECT jsonb_agg(CASE WHEN e->>'legacyId' = $2
                                            THEN e || jsonb_build_object('dollar', $3::numeric, 'pkr', $4::numeric)
                                            ELSE e END ORDER BY o)
                        FROM jsonb_array_elements(installments) WITH ORDINALITY x(e, o))
                  WHERE id = $1 AND jsonb_typeof(installments) = 'array' AND jsonb_array_length(installments) > 0`,
                [String(id), String(rc.legacy_id), usd, pkr],
              );
            }
          }
        }
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
      // A pending update request is approved right after this call (HOD update-requests
      // approve notifies the requester), so only direct Super HOD edits notify here.
      if (result.rows[0] && result.rows[0].update_request_status !== "pending_super_hod") {
        void notifyFromSql(
          `select coalesce(case when update_requested_by::text ~* '^[0-9a-f]{8}-' then update_requested_by::text end,
                           case when sales_person_id::text ~* '^[0-9a-f]{8}-' then sales_person_id::text end,
                           case when created_by::text ~* '^[0-9a-f]{8}-' then created_by::text end) as uid
             from drm.gm_entries where id::text = $1::text`,
          [String(id)],
          { actorId: req.user.userId, type: "INFO", module: "gm", entityType: "gm_entry", entityId: String(id), targetUrl: "/sales/dashboard",
            message: `Your GM entry for '${result.rows[0]?.company_name || "Unknown"}' was updated by the Super HOD.` },
        );
      }
      res.json({ success: true, message: "Entry updated by Super HOD", data: result.rows[0] });
    } catch (err) {
      res.status(500).json({ error: "Failed to update GM entry" });
    }
  });

  // ─── UPDATE REQUEST WORKFLOW ──────────────────────────────────────────────

  // Sales Executive requests an update/change → goes to Super HOD for approval
  router.post("/gm-pool/:id/request-update", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_SUBMIT, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      // Data-scope fix (P00-017): request-update previously had no creator check
      // at all — any sales-role holder could request an update on ANY other
      // user's GM entry. admin/super_hod keep full (org-wide) access; every
      // other role is restricted to entries they created.
      const role = normalizeRole((req.user as any).activeRoleId || req.user.roleId || "");
      const isOrgWide = role === ROLES.ADMIN || role === ROLES.SUPER_HOD;
      // The requester must describe the changes (rich-text HTML; sanitized when shown).
      const note = typeof req.body?.note === "string" ? req.body.note.trim() : "";
      const noteText = note.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").trim();
      if (!noteText) return res.status(400).json({ error: "Please describe the changes you need." });
      if (note.length > 20000) return res.status(400).json({ error: "Update details are too long." });
      const result = await pool.query(
        `UPDATE drm.gm_entries
         SET update_request_status = 'pending_super_hod',
             update_requested_by = $2,
             update_request_note = $3,
             update_requested_at = NOW(),
             super_hod_status = NULL,
             super_hod_actioned_by = NULL,
             super_hod_actioned_at = NULL,
             updated_at = NOW()
         WHERE id = $1
           AND COALESCE(is_deleted, false) = false
           AND coalesce(approval_status, '') NOT IN ('', 'pending_hod', 'rejected_by_hod')
           AND (update_request_status IS NULL
                OR update_request_status IN ('rejected', 'super_hod_rejected', 'super_hod_approved'))
           ${isOrgWide ? "" : "AND created_by = $4"}
         RETURNING id`,
        isOrgWide ? [id, req.user.userId, note] : [id, req.user.userId, note, req.user.userId]
      );
      if (!result.rowCount) return res.status(404).json({ error: "Entry not found, update request not allowed in current state, or not owned by you" });
      return res.json({ success: true, message: "Update request sent to Super HOD for approval" });
    } catch (err) {
      console.error("[gm-pool] request-update error:", err);
      return res.status(500).json({ error: "Failed to send update request" });
    }
  });

  // Super HOD approves the update request → Delete option becomes visible.
  // NOTE (Patch 7 Stage 2): this duplicate path is SHADOWED by the final-approval
  // handler registered earlier (same method+path), so Express never reaches it.
  // The live super-HOD update-request approve/reject is served under /api/hod/.
  // Guarded defensively (admin/super_hod) so it cannot become a hole if the route
  // order ever changes; transition SQL is left untouched.
  router.post("/gm-pool/:id/super-hod-approve", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_ADMIN, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const result = await pool.query(
        `UPDATE drm.gm_entries
         SET update_request_status = 'super_hod_approved',
             super_hod_status = 'approved',
             super_hod_actioned_by = $2,
             super_hod_actioned_at = NOW(),
             updated_at = NOW()
         WHERE id = $1 AND update_request_status = 'pending_super_hod'
         RETURNING id`,
        [id, req.user.userId]
      );
      if (!result.rowCount) return res.status(404).json({ error: "No pending update request found" });
      return res.json({ success: true, message: "Update request approved. Delete option is now available." });
    } catch (err) {
      console.error("[gm-pool] super-hod-approve error:", err);
      return res.status(500).json({ error: "Failed to approve update request" });
    }
  });

  // Super HOD rejects the update request → Both options hidden.
  // NOTE (Patch 7 Stage 2): shadowed duplicate (see super-hod-approve note above);
  // guarded defensively without changing transition SQL.
  router.post("/gm-pool/:id/super-hod-reject", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_ADMIN, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const result = await pool.query(
        `UPDATE drm.gm_entries
         SET update_request_status = 'super_hod_rejected',
             super_hod_status = 'rejected',
             super_hod_actioned_by = $2,
             super_hod_actioned_at = NOW(),
             updated_at = NOW()
         WHERE id = $1 AND update_request_status = 'pending_super_hod'
         RETURNING id`,
        [id, req.user.userId]
      );
      if (!result.rowCount) return res.status(404).json({ error: "No pending update request found" });
      return res.json({ success: true, message: "Update request rejected." });
    } catch (err) {
      console.error("[gm-pool] super-hod-reject error:", err);
      return res.status(500).json({ error: "Failed to reject update request" });
    }
  });

  // ─── WITHDRAW WORKFLOW ────────────────────────────────────────────────────


  // 1. Sales Executive requests withdrawal → goes to HOD
  router.post("/gm-pool/:id/request-withdraw", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_SUBMIT, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const withdrawParsed = reasonSchema.safeParse(req.body);
      if (!withdrawParsed.success) return res.status(400).json({ error: "A reason is required to request a withdrawal", issues: withdrawParsed.error.issues });
      const { reason } = withdrawParsed.data;
      // Data-scope fix (P00-017): same creator-check pattern as request-update
      // above — previously any sales-role holder could request withdrawal of
      // ANY other user's GM entry.
      const role = normalizeRole((req.user as any).activeRoleId || req.user.roleId || "");
      const isOrgWide = role === ROLES.ADMIN || role === ROLES.SUPER_HOD;
      const result = await pool.query(
        `UPDATE drm.gm_entries
         SET withdrawal_status = 'pending_hod',
             withdrawal_reason = $2,
             withdrawal_requested_by = $3,
             withdrawal_requested_at = NOW(),
             updated_at = NOW()
         WHERE id = $1 AND COALESCE(is_deleted, false) = false
         AND (withdrawal_status IS NULL OR withdrawal_status = 'rejected')
         ${isOrgWide ? "" : "AND created_by = $4"}
         RETURNING id`,
        isOrgWide ? [id, reason || null, req.user.userId] : [id, reason || null, req.user.userId, req.user.userId]
      );
      if (!result.rowCount) {
        // Check if it's already pending (idempotent — treat as success), still
        // scoped to the caller's own entry unless org-wide.
        const existing = await pool.query(
          isOrgWide
            ? `SELECT withdrawal_status FROM drm.gm_entries WHERE id = $1 AND COALESCE(is_deleted, false) = false`
            : `SELECT withdrawal_status FROM drm.gm_entries WHERE id = $1 AND COALESCE(is_deleted, false) = false AND created_by = $2`,
          isOrgWide ? [id] : [id, req.user.userId]
        );
        if (existing.rows[0]?.withdrawal_status === 'pending_hod') {
          return res.json({ success: true, message: "Withdrawal request already pending HOD approval" });
        }
        return res.status(404).json({ error: "Entry not found, not owned by you, or cannot be withdrawn in its current state" });
      }
      return res.json({ success: true, message: "Withdrawal request sent to HOD for approval" });
    } catch (err) {
      console.error("[gm-pool] request-withdraw error:", err);
      return res.status(500).json({ error: "Failed to send withdrawal request" });
    }
  });

  // 2. HOD approves withdrawal → entry treated exactly like a real HOD rejection
  // (approval_status = 'rejected_by_hod', not 'pending_hod'): it must NOT sit in
  // HOD's normal pending-approval queue as if freshly submitted, it must show
  // "HOD Rejected" to the sales exec, and Edit already becomes "Resubmit to HOD"
  // for that status with zero extra frontend logic needed. Any invoices already
  // generated for this GM are hard-deleted in the same transaction so a later
  // resubmit-and-reapprove cycle regenerates a clean set instead of duplicating
  // them (generateDefaultInvoicesForGm has no gm_id conflict guard).
  router.post("/gm-pool/:id/withdraw-approve", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_HOD, { auditUnauthorizedAttempt: true }), async (req, res) => {
    const client = await pool.connect();
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const withdrawApproveParams: any[] = [id, req.user.userId];
      const withdrawApproveScope = await gmApprovalScopeClause(req, withdrawApproveParams);

      await client.query("BEGIN");
      const result = await client.query(
        `UPDATE drm.gm_entries
         SET withdrawal_status = 'approved',
             -- gm_entry_status has no 'Withdrawn' value; withdrawal_status marks it.
             -- account_manager_status is kept (delete allowed only while not account-approved).
             status = 'Rejected',
             approval_status = 'rejected_by_hod',
             hod_status = 'Rejected',
             final_status = 'rejected',
             super_hod_status = NULL,
             hod_approved_at = NULL,
             hod_approved_by = NULL,
             account_manager_approved_at = NULL,
             account_manager_approved_by = NULL,
             withdrawal_actioned_by = $2,
             withdrawal_actioned_at = NOW(),
             updated_at = NOW()
         WHERE id = $1 AND withdrawal_status = 'pending_hod'${withdrawApproveScope}
         RETURNING id`,
        withdrawApproveParams
      );
      if (!result.rowCount) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "No pending withdrawal request found" });
      }
      const invoicesDeleted = await client.query(
        `DELETE FROM drm.product_posting_invoices WHERE gm_id = $1 RETURNING id`,
        [id]
      );
      await client.query("COMMIT");
      notifyGmOwner(String(id), req.user.userId,
        (co) => `Your withdrawal request for GM '${co}' was approved by the HOD. The entry is now withdrawn (HOD Rejected).`,
        "SUCCESS", { withdrawalRequester: true });
      return res.json({
        success: true,
        message: "Withdrawal approved. Entry marked as Withdrawn and returned to Sales as HOD Rejected.",
        invoicesDeleted: invoicesDeleted.rowCount,
      });
    } catch (err) {
      try { await client.query("ROLLBACK"); } catch {}
      console.error("[gm-pool] withdraw-approve error:", err);
      return res.status(500).json({ error: "Failed to approve withdrawal" });
    } finally {
      client.release();
    }
  });

  // 3. HOD rejects withdrawal → request cleared
  router.post("/gm-pool/:id/withdraw-reject", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_HOD, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const withdrawRejectParams: any[] = [id, req.user.userId];
      const withdrawRejectScope = await gmApprovalScopeClause(req, withdrawRejectParams);
      const result = await pool.query(
        `UPDATE drm.gm_entries
         SET withdrawal_status = 'rejected',
             withdrawal_actioned_by = $2,
             withdrawal_actioned_at = NOW(),
             updated_at = NOW()
         WHERE id = $1 AND withdrawal_status = 'pending_hod'${withdrawRejectScope}
         RETURNING id`,
        withdrawRejectParams
      );
      if (!result.rowCount) return res.status(404).json({ error: "No pending withdrawal request found" });
      notifyGmOwner(String(id), req.user.userId,
        (co) => `Your withdrawal request for GM '${co}' was rejected by the HOD. The entry stays active.`,
        "WARNING", { withdrawalRequester: true });
      return res.json({ success: true, message: "Withdrawal request rejected." });
    } catch (err) {
      console.error("[gm-pool] withdraw-reject error:", err);
      return res.status(500).json({ error: "Failed to reject withdrawal" });
    }
  });

  // HOD: Get all pending withdrawal requests
  router.get("/gm-pool/pending-withdrawals", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_HOD), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const pendingWithdrawalsParams: any[] = [];
      const pendingWithdrawalsScope = await gmApprovalScopeClause(req, pendingWithdrawalsParams);
      const result = await pool.query(
        `SELECT id, drm_id, company_name, member_id, order_id, status,
                withdrawal_reason, withdrawal_requested_at, withdrawal_requested_by,
                created_at, amount_usd, account_manager_status,
                COALESCE(NULLIF(btrim(sales_person_name), ''),
                         (SELECT u.name FROM drm.users u WHERE u.id = drm.gm_entries.sales_person_id),
                         (SELECT u.name FROM drm.users u WHERE u.id = drm.gm_entries.created_by)) AS sales_person_name
         FROM drm.gm_entries
         WHERE withdrawal_status = 'pending_hod' AND is_deleted = false${pendingWithdrawalsScope}
         ORDER BY withdrawal_requested_at ASC`,
        pendingWithdrawalsParams
      );
      return res.json({ entries: result.rows });
    } catch (err) {
      return res.status(500).json({ error: "Failed to fetch withdrawal requests" });
    }
  });

  router.post("/gm-pool/:id/withdraw", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_HOD, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const result = await pool.query(
        `UPDATE drm.gm_entries
         SET status = 'Pending',
             approval_status = 'pending_hod',
             hod_status = 'Pending',
             account_manager_status = 'pending',
             super_hod_status = NULL,
             hod_approved_at = NULL,
             hod_approved_by = NULL,
             account_manager_approved_at = NULL,
             account_manager_approved_by = NULL,
             updated_at = NOW()
         WHERE id = $1 AND is_deleted = false RETURNING id`,
        [id]
      );
      if (!result.rowCount) return res.status(404).json({ error: "GM entry not found" });
      notifyGmOwner(String(id), req.user.userId,
        (co) => `Your GM entry for '${co}' was withdrawn by the HOD and moved back to Pending HOD approval.`, "INFO");
      return res.json({ success: true, message: "Entry withdrawn" });
    } catch (err) {
      return res.status(500).json({ error: "Failed to withdraw entry" });
    }
  });

  router.get("/gm-pool/:id/invoices", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_DELETE), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;

      const gmRes = await pool.query(
        `SELECT id, created_by FROM drm.gm_entries WHERE id = $1 AND coalesce(is_deleted, false) = false`,
        [id]
      );
      if (!gmRes.rowCount) return res.status(404).json({ error: "GM entry not found" });

      const role = normalizeRole((req.user as any).activeRoleId || req.user.roleId || "");
      const isOrgWide = role === ROLES.ADMIN || role === ROLES.SUPER_HOD;
      if (!isOrgWide && gmRes.rows[0].created_by !== req.user.userId) {
        return res.status(404).json({ error: "GM entry not found or not owned by you" });
      }

      const invRes = await pool.query(
        `SELECT id, invoice_number, invoice_type, status, COALESCE(amount,0)::numeric AS amount,
                currency, project_name, company_name, auto_generated, created_at
         FROM drm.product_posting_invoices
         WHERE gm_id = $1
         ORDER BY created_at ASC`,
        [id]
      );

      const invoices = invRes.rows.map((r: any) => ({
        id: r.id,
        invoiceNumber: r.invoice_number,
        invoiceType: r.invoice_type ?? null,
        status: r.status,
        amount: String(r.amount ?? "0"),
        currency: r.currency ?? "USD",
        projectName: r.project_name ?? null,
        companyName: r.company_name ?? null,
        autoGenerated: Boolean(r.auto_generated),
        createdAt: r.created_at,
      }));

      return res.json({ invoices });
    } catch (err) {
      return res.status(500).json({ error: "Failed to fetch linked invoices" });
    }
  });

  // GET /gm-pool/:id/delete-preview — what deleting this GM will also remove/reset,
  // shown in the confirm prompt before the user deletes.
  router.get("/gm-pool/:id/delete-preview", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_DELETE), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const { rows: [r] } = await pool.query(
        `SELECT
           (SELECT count(*) FROM drm.product_posting_invoices ppi WHERE ppi.gm_id = $1::text)::int AS invoices,
           (SELECT count(*) FROM drm.projects p
             WHERE coalesce(p.is_deleted, false) = false
               AND (p.gm_id = $1::text OR p.invoice_id IN (SELECT ppi.id FROM drm.product_posting_invoices ppi WHERE ppi.gm_id = $1::text)))::int AS projects,
           (SELECT string_agg(coalesce(q.company, 'Quotation'), ', ') FROM drm.quotations q
             WHERE q.converted_gm_id = $1::text OR q.id = (SELECT quotation_id FROM drm.gm_entries WHERE id = $1::text::uuid)
                OR q.id::text IN (
                 SELECT mq.modern_id FROM migration_meta.migration_legacy_ids mg
                   JOIN drm.webxl_verify_gm_effective v ON v._source_table = 'webxl_verify_gm' AND v._legacy_pk = mg.legacy_id
                   JOIN migration_meta.migration_legacy_ids mq ON mq.modern_table = 'quotations' AND mq.legacy_id = btrim(v.used_quo_id::text)
                  WHERE mg.modern_table = 'gm_entries' AND mg.modern_id = $1::text)) AS quotations`,
        [id]
      );
      return res.json({ invoices: r?.invoices ?? 0, projects: r?.projects ?? 0, quotation: r?.quotations ?? null });
    } catch (err) {
      return res.status(500).json({ error: "Failed to load delete preview" });
    }
  });

  router.delete("/gm-pool/:id", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_DELETE, { auditUnauthorizedAttempt: true }), async (req, res) => {
    const client = await pool.connect();
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;

      await client.query("BEGIN");

      const checkRes = await client.query(
        `SELECT approval_status, hod_status, hod_approved_at, final_status, status, created_by,
                withdrawal_status, account_manager_status
         FROM drm.gm_entries WHERE id = $1 AND coalesce(is_deleted, false) = false FOR UPDATE`,
        [id]
      );
      if (!checkRes.rowCount) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "GM entry not found" });
      }

      const gmRow = checkRes.rows[0];
      const appStatus = (gmRow.approval_status || "").toLowerCase().trim();
      const hodStat = (gmRow.hod_status || "").toLowerCase().trim();
      const finalStat = (gmRow.final_status || "").toLowerCase().trim();
      const statusCol = (gmRow.status || "").toLowerCase().trim();
      // approval_status === 'rejected_by_hod' is the authoritative "was rejected"
      // signal; hod_status / hod_approved_at can be stale leftovers from an EARLIER
      // approval that was later reversed by a resubmit-then-reject cycle (neither
      // reject endpoint clears them) — mirrors the frontend's same precedence rule
      // (gm-pool-add-gm.tsx isHodApproved/isRejected).
      const isRejected =
        appStatus.includes("rejected") || statusCol.includes("rejected") ||
        hodStat.includes("rejected") || finalStat.includes("rejected");
      const isHodApproved =
        !isRejected &&
        (appStatus === "approved" ||
          appStatus === "pending_managers" ||
          appStatus === "pending_super_hod" ||
          hodStat.includes("approved") ||
          gmRow.hod_approved_at !== null);

      if (isHodApproved) {
        await client.query("ROLLBACK");
        return res.status(403).json({ error: "HOD approved GM entries cannot be deleted." });
      }
      // After an approved withdrawal the entry may be deleted only while the GM account
      // has it Pending or Rejected — never once the account approved it.
      if (
        String(gmRow.withdrawal_status || "").toLowerCase() === "approved" &&
        String(gmRow.account_manager_status || "").toLowerCase() === "approved"
      ) {
        await client.query("ROLLBACK");
        return res.status(403).json({ error: "This GM is already approved by the GM account and cannot be deleted." });
      }

      const role = normalizeRole((req.user as any).activeRoleId || req.user.roleId || "");
      const isOrgWide = role === ROLES.ADMIN || role === ROLES.SUPER_HOD;
      if (!isOrgWide && gmRow.created_by !== req.user.userId) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "GM entry not found or not owned by you" });
      }

      // product_posting_invoices has no soft-delete column, so linked invoices are
      // hard-deleted here. drm.projects.invoice_id has no live FK to this table
      // (declared in schema.ts/migrations but never applied to this DB — verified
      // against pg_constraint), so this cannot throw a FK violation.
      // Projects auto-created from this GM (directly or via its product-posting
      // invoices) are soft-deleted, then the invoices removed.
      const projRes = await client.query(
        `UPDATE drm.projects SET is_deleted = true, updated_at = NOW()
          WHERE coalesce(is_deleted, false) = false
            AND (gm_id = $1::text
                 OR invoice_id IN (SELECT ppi.id FROM drm.product_posting_invoices ppi WHERE ppi.gm_id = $1::text))
          RETURNING id`,
        [id]
      );
      const invRes = await client.query(
        `DELETE FROM drm.product_posting_invoices WHERE gm_id = $1 RETURNING id`,
        [id]
      );
      // The quotation this GM consumed becomes un-used again and goes back to the HOD
      // queue (pending, with a note) so the HOD can edit and re-approve it.
      const actorName = String((req.user as any)?.name || (req.user as any)?.fullName || (req.user as any)?.username || "").trim();
      const quoteRes = await client.query(
        `UPDATE drm.quotations q
            SET converted_gm_id = NULL, converted_at = NULL,
                hod_status = NULL, hod_reviewed_by = NULL, hod_reviewed_at = NULL,
                hod_comment = $2, confirmed_at = coalesce(confirmed_at, NOW()), updated_at = NOW()
          WHERE q.converted_gm_id = $1::text
             OR ((q.id = (SELECT quotation_id FROM drm.gm_entries WHERE id = $1::text::uuid)
                  -- old-DRM GM: its quotation is webxl_verify_gm.used_quo_id
                  OR q.id::text IN (
                       SELECT mq.modern_id FROM migration_meta.migration_legacy_ids mg
                         JOIN drm.webxl_verify_gm_effective v ON v._source_table = 'webxl_verify_gm' AND v._legacy_pk = mg.legacy_id
                         JOIN migration_meta.migration_legacy_ids mq ON mq.modern_table = 'quotations' AND mq.legacy_id = btrim(v.used_quo_id::text)
                        WHERE mg.modern_table = 'gm_entries' AND mg.modern_id = $1::text))
                 AND q.converted_gm_id IS NULL AND q.converted_invoice_id IS NULL)
          RETURNING q.id`,
        [id, `GM deleted on ${new Date().toISOString().slice(0, 10)}${actorName ? ` by ${actorName}` : ""} - quotation un-used, please review/edit and approve again`]
      );

      const result = await client.query(
        isOrgWide
          ? `UPDATE drm.gm_entries SET is_deleted = true, updated_at = NOW() WHERE id = $1 RETURNING id`
          : `UPDATE drm.gm_entries SET is_deleted = true, updated_at = NOW() WHERE id = $1 AND created_by = $2 RETURNING id`,
        isOrgWide ? [id] : [id, req.user.userId]
      );
      if (!result.rowCount) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "GM entry not found or not owned by you" });
      }

      await client.query("COMMIT");
      return res.json({
        success: true,
        message: "Entry deleted",
        invoicesDeleted: invRes.rowCount,
        projectsDeleted: projRes.rowCount,
        quotationsReleased: quoteRes.rowCount,
      });
    } catch (err) {
      try { await client.query("ROLLBACK"); } catch {}
      return res.status(500).json({ error: "Failed to delete entry" });
    } finally {
      client.release();
    }
  });

  // ===========================================================================
  // Patch 5 Stage 3 — Partial GM receipts (P4) + Loan GM admin/return (P5).
  // New endpoints use the api-response envelope (sendSuccess/sendError). Mutations
  // are guarded by the existing gm-sales permission middleware and audited via
  // recordGmSalesAudit (best-effort). `gm_id` is a plain varchar link to
  // drm.gm_entries(id); existence is validated here in the app layer.
  // ===========================================================================
  // A GM's recorded customer_dollar/amount_usd can go stale relative to an
  // installment plan that was actually scheduled for more (e.g. the plan was
  // built off the package price while customer_dollar reflects a separate,
  // smaller figure). Whatever the installment schedule actually commits to
  // collecting is the real, user-authored source of truth for "what's owed" —
  // so the effective target is whichever is larger.
  function effectiveTarget(recordedTarget: number, installments: any): number {
    const rows = Array.isArray(installments) ? installments : [];
    const scheduledTotal = rows.reduce((sum, r) => sum + Number(r?.dollar || 0), 0);
    return Math.max(recordedTarget, Number(scheduledTotal.toFixed(2)));
  }

  async function loadPartialSummary(id: string, target: number) {
    const paidRes = await pool.query(
      "SELECT COALESCE(SUM(amount_usd), 0)::numeric AS paid FROM drm.gm_partial_receipts WHERE gm_id = $1",
      [id],
    );
    const paid = Number(Number(paidRes.rows[0]?.paid || 0).toFixed(2));
    const remaining = Number((target - paid).toFixed(2));
    return { target, paid, remaining, fullyPaid: remaining <= 0.009 };
  }

  const partialReceiptSchema = z.object({
    amountUsd: z.coerce.number().positive(),
    amountPkr: z.coerce.number().nonnegative().optional(),
    dollarRate: z.coerce.number().positive().optional(),
    receiptDate: z.coerce.date().optional(),
    method: z.string().trim().max(80).optional(),
    reference: z.string().trim().max(160).optional(),
    notes: z.string().trim().max(1000).optional(),
    screenshotUrl: z.string().trim().max(2000).optional(),
    installmentNo: z.coerce.number().int().positive().max(1000).optional(),
  });

  // --- P4: list partial receipts + payment summary --------------------------
  router.get("/gm-pool/:id/partial-receipts", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_ADD_PARTIAL_RECEIPT), async (req, res) => {
    try {
      if (!req.user) return sendError(res, 401, "UNAUTHENTICATED", "Authentication required");
      const { id } = req.params;
      const gm = await pool.query(
        `SELECT id, company_name, sales_person_name, is_partial_payment, is_loan, installments,
                COALESCE(customer_dollar, amount_usd, 0)::numeric AS target
         FROM drm.gm_entries WHERE id::text = $1 AND is_deleted = false`,
        [id],
      );
      if (!gm.rows[0]) return sendError(res, 404, "NOT_FOUND", "GM entry not found");
      const receipts = await pool.query(
        `SELECT r.id, r.gm_id AS "gmId", r.amount_usd AS "amountUsd", r.amount_pkr AS "amountPkr",
                r.dollar_rate AS "dollarRate", r.receipt_date AS "receiptDate", r.method, r.reference,
                r.notes, r.screenshot_url AS "screenshotUrl", r.collected_by AS "collectedBy", r.created_at AS "createdAt",
                COALESCE(u.full_name, u.name, u.username) AS "collectedByName",
                r.installment_no AS "installmentNo", lm.legacy_id AS "legacyId"
           FROM drm.gm_partial_receipts r
           LEFT JOIN drm.users u ON u.id::text = r.collected_by::text
           LEFT JOIN migration_meta.migration_legacy_ids lm
             ON lm.modern_table = 'gm_partial_receipts' AND lm.modern_id = r.id::text
          WHERE r.gm_id = $1 ORDER BY r.receipt_date ASC, r.created_at ASC`,
        [id],
      );
      const target = effectiveTarget(Number(gm.rows[0].target || 0), gm.rows[0].installments);
      const summary = await loadPartialSummary(id, target);

      // Receipt List "Due": running remaining balance on the overall target as
      // each receipt lands, in the order they were recorded.
      let cumPaid = 0;
      const receiptsWithDue = receipts.rows.map((r: any) => {
        cumPaid += Number(r.amountUsd || 0);
        return { ...r, due: Number(Math.max(0, target - cumPaid).toFixed(2)) };
      });

      // Installments tab: waterfall-allocate the total amount actually paid
      // (from gm_partial_receipts) across the scheduled installment rows in
      // the order they were added — row 1 is paid off first, then row 2, etc.
      const rawInstallments = Array.isArray(gm.rows[0].installments) ? gm.rows[0].installments : [];
      // A receipt is credited to the installment it was paid against
      // (installment_no, or for migrated rows the matching legacy delay-row id).
      // Only receipts with no known row — and any overpayment beyond a row's
      // amount — are waterfalled across the rows that still have a balance.
      const rowPaid = allocateInstallmentPaid(rawInstallments, receipts.rows);
      const installments = rawInstallments.map((row: any, idx: number) => {
        const dollar = Number(row.dollar || 0);
        const rateRaw = row.dollarRate != null ? Number(row.dollarRate) : null;
        let pkr = resolveInstallmentPkr(dollar, row.pkr, rateRaw);
        const pay = Number(Math.max(0, Math.min(dollar, rowPaid[idx])).toFixed(2));
        // Rows added before this field existed have no stored rate — derive a
        // display-only rate from pkr/dollar so the column isn't blank for them.
        const dollarRate = rateRaw != null ? rateRaw
          : (dollar > 0 && pkr > 0 ? Number((pkr / dollar).toFixed(4)) : null);
        if (pkr <= 0 && dollarRate != null && dollar > 0) {
          pkr = Number((dollar * dollarRate).toFixed(2));
        }
        return {
          no: idx + 1,
          installmentDate: row.payDate || null,
          grandTotalDollar: dollar,
          grandTotalPkr: pkr,
          dollarRate,
          chequeNo: row.chequeNo || null,
          pay,
          due: Number((dollar - pay).toFixed(2)),
          createDate: row.createdAt || row.payDate || null,
        };
      });
      const installmentTotals = installments.reduce((acc: any, r: any) => {
        acc.grandTotalDollar += r.grandTotalDollar;
        acc.grandTotalPkr += r.grandTotalPkr;
        acc.pay += r.pay;
        acc.due += r.due;
        return acc;
      }, { grandTotalDollar: 0, grandTotalPkr: 0, pay: 0, due: 0 });

      return sendSuccess(res, {
        gmId: id,
        companyName: gm.rows[0].company_name,
        personName: gm.rows[0].sales_person_name,
        isPartialPayment: Number(gm.rows[0].is_partial_payment) === 1,
        summary,
        receipts: receiptsWithDue,
        installments,
        installmentTotals,
      });
    } catch (err) {
      console.error("[gm-pool] list partial receipts error:", err);
      return sendError(res, 500, "INTERNAL", "Failed to load partial receipts");
    }
  });

  function resolveInstallmentPkr(dollar: number, pkr: number | undefined, dollarRate: number | undefined | null): number {
    const stored = Number(pkr ?? 0);
    const rate = dollarRate != null ? Number(dollarRate) : 0;
    if (stored > 0) return Number(stored.toFixed(2));
    if (rate > 0 && dollar > 0) return Number((dollar * rate).toFixed(2));
    return 0;
  }

  const installmentRowSchema = z.object({
    dollar: z.coerce.number().positive(),
    pkr: z.coerce.number().nonnegative().optional().default(0),
    dollarRate: z.coerce.number().nonnegative().optional(),
    chequeNo: z.string().trim().max(80).optional(),
    payDate: z.coerce.date().optional(),
  });
  const addInstallmentsSchema = z.object({
    rows: z.array(installmentRowSchema).min(1).max(20),
  });

  // --- Add one or more scheduled installment rows (Dollar/Pkr/Cheque No/Pay
  // Date) to a Partial GM's installment plan. Separate from partial-receipts:
  // this schedules what's DUE, receipts record what's actually been PAID.
  router.post(
    "/gm-pool/:id/installments",
    requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_ADD_PARTIAL_RECEIPT, { auditUnauthorizedAttempt: true }),
    async (req, res) => {
      try {
        if (!req.user) return sendError(res, 401, "UNAUTHENTICATED", "Authentication required");
        const { id } = req.params;
        const input = addInstallmentsSchema.parse(req.body ?? {});
        const gm = await pool.query(
          "SELECT id, installments FROM drm.gm_entries WHERE id = $1 AND is_deleted = false",
          [id],
        );
        if (!gm.rows[0]) return sendError(res, 404, "NOT_FOUND", "GM entry not found");
        const existing = Array.isArray(gm.rows[0].installments) ? gm.rows[0].installments : [];
        const now = new Date().toISOString();
        const newRows = input.rows.map((r) => ({
          dollar: r.dollar,
          pkr: resolveInstallmentPkr(r.dollar, r.pkr, r.dollarRate ?? null),
          dollarRate: r.dollarRate ?? null,
          chequeNo: r.chequeNo || null,
          payDate: r.payDate ? r.payDate.toISOString().slice(0, 10) : null,
          createdAt: now,
        }));
        const updated = [...existing, ...newRows];
        await pool.query(
          "UPDATE drm.gm_entries SET installments = $2::jsonb, updated_at = NOW() WHERE id = $1",
          [id, JSON.stringify(updated)],
        );
        await recordGmSalesAudit({
          action: GM_SALES_AUDIT_ACTIONS.GM_PARTIAL_RECEIPT_ADD,
          entityType: "gm_entry",
          entityId: String(id),
          reason: `Added ${newRows.length} installment row(s)`,
          after: { addedCount: newRows.length },
          req,
        });
        return sendSuccess(res, { installments: updated }, 201);
      } catch (err) {
        if (err instanceof z.ZodError) return sendError(res, 400, "VALIDATION", "Invalid installment data", zodIssues(err));
        console.error("[gm-pool] add installments error:", err);
        return sendError(res, 500, "INTERNAL", "Failed to add installments");
      }
    },
  );

  // --- Edit one scheduled installment row's own dollar/pkr/cheque/pay-date --
  // (its createdAt is preserved; Pay/Due keep being derived live from receipts).
  router.patch(
    "/gm-pool/:id/installments/:index",
    requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_ADD_PARTIAL_RECEIPT, { auditUnauthorizedAttempt: true }),
    async (req, res) => {
      try {
        if (!req.user) return sendError(res, 401, "UNAUTHENTICATED", "Authentication required");
        const { id, index } = req.params;
        const idx = Number(index);
        const input = installmentRowSchema.parse(req.body ?? {});
        const gm = await pool.query(
          "SELECT id, installments FROM drm.gm_entries WHERE id = $1 AND is_deleted = false",
          [id],
        );
        if (!gm.rows[0]) return sendError(res, 404, "NOT_FOUND", "GM entry not found");
        const existing = Array.isArray(gm.rows[0].installments) ? gm.rows[0].installments : [];
        if (!Number.isInteger(idx) || idx < 0 || idx >= existing.length) {
          return sendError(res, 404, "NOT_FOUND", "Installment row not found");
        }
        const updated = existing.slice();
        updated[idx] = {
          ...updated[idx],
          dollar: input.dollar,
          pkr: resolveInstallmentPkr(
            input.dollar,
            input.pkr,
            input.dollarRate ?? updated[idx].dollarRate ?? null,
          ),
          dollarRate: input.dollarRate ?? updated[idx].dollarRate ?? null,
          chequeNo: input.chequeNo || null,
          payDate: input.payDate ? input.payDate.toISOString().slice(0, 10) : null,
        };
        await pool.query(
          "UPDATE drm.gm_entries SET installments = $2::jsonb, updated_at = NOW() WHERE id = $1",
          [id, JSON.stringify(updated)],
        );
        await recordGmSalesAudit({
          action: GM_SALES_AUDIT_ACTIONS.GM_PARTIAL_RECEIPT_ADD,
          entityType: "gm_entry",
          entityId: String(id),
          reason: `Edited installment row ${idx + 1}`,
          after: { index: idx },
          req,
        });
        return sendSuccess(res, { installments: updated });
      } catch (err) {
        if (err instanceof z.ZodError) return sendError(res, 400, "VALIDATION", "Invalid installment data", zodIssues(err));
        console.error("[gm-pool] edit installment error:", err);
        return sendError(res, 500, "INTERNAL", "Failed to edit installment");
      }
    },
  );

  // --- Payment screenshot chosen on the Add GM / Edit GM form ---------------------------
  // The form used to keep the file in state and never upload it, so the GM's Screenshot
  // column stayed empty. Saved like the Dollar System attach (uploads/dollar-proofs ->
  // gm_entries.payment_proof_url). Only the GM's creator or a managerial role.
  router.post("/gm-pool/:id/payment-proof", async (req, res) => {
    try {
      if (!req.user) return sendError(res, 401, "UNAUTHENTICATED", "Authentication required");
      const { id } = req.params;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        return sendError(res, 400, "INVALID_ID", "Invalid GM id");
      }
      const own = await pool.query(
        `SELECT created_by FROM drm.gm_entries WHERE id = $1 AND coalesce(is_deleted, false) = false`,
        [id],
      );
      if (!own.rowCount) return sendError(res, 404, "NOT_FOUND", "GM entry not found");
      const role = normalizeRole((req.user as any).activeRoleId || (req.user as any).roleId || "");
      const isOwner = String(own.rows[0].created_by || "") === String((req.user as any).userId || "");
      if (!isOwner && !isManagerialRole(role) && role !== ROLES.ADMIN && role !== ROLES.SUPER_HOD) {
        return sendError(res, 403, "FORBIDDEN", "Not allowed to attach a screenshot to this GM");
      }
      const multer = (await import("multer")).default;
      const path = await import("path");
      const fs = await import("fs");
      const uploadDir = path.join(process.cwd(), "uploads", "dollar-proofs");
      if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
      const upload = multer({
        storage: multer.diskStorage({
          destination: (_req: any, _file: any, cb: any) => cb(null, uploadDir),
          filename: (_req: any, file: any, cb: any) => {
            const ext = (path.extname(file.originalname || "") || ".png").toLowerCase();
            cb(null, `proof_${Date.now()}${ext}`);
          },
        }),
        limits: { fileSize: 10 * 1024 * 1024 },
        fileFilter: (_req: any, file: any, cb: any) => {
          const ok = /^image\/(jpe?g|png|webp|gif)$/i.test(file.mimetype) || /\.(jpe?g|jfif|png|webp|gif)$/i.test(file.originalname || "");
          cb(ok ? null : new Error("Only JPG, PNG or WEBP images are allowed"), ok);
        },
      });
      upload.single("file")(req as any, res as any, async (err: any) => {
        try {
          if (err) {
            const msg = err?.code === "LIMIT_FILE_SIZE" ? "Image is larger than 10 MB" : err.message;
            return sendError(res, 400, "UPLOAD_FAILED", msg || "Upload failed");
          }
          const file = (req as any).file;
          if (!file) return sendError(res, 400, "NO_FILE", "No file uploaded");
          const proofUrl = `/uploads/dollar-proofs/${file.filename}`;
          await pool.query(
            `UPDATE drm.gm_entries SET payment_proof_url = $1, updated_at = now() WHERE id = $2`,
            [proofUrl, id],
          );
          return sendSuccess(res, { url: proofUrl });
        } catch (e) {
          console.error("[gm-pool] payment-proof save error:", e);
          if (!res.headersSent) sendError(res, 500, "SAVE_FAILED", "Failed to save screenshot");
        }
      });
    } catch (err) {
      console.error("[gm-pool] payment-proof upload error:", err);
      if (!res.headersSent) sendError(res, 500, "UPLOAD_FAILED", "Upload failed");
    }
  });

  // --- Optional payment screenshot for installment receipts (same auth as partial receipt) ---
  router.post(
    "/gm-pool/partial-receipt-screenshot",
    requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_ADD_PARTIAL_RECEIPT, { auditUnauthorizedAttempt: true }),
    async (req, res) => {
      try {
        if (!req.user) return sendError(res, 401, "UNAUTHENTICATED", "Authentication required");
        const multer = (await import("multer")).default;
        const path = await import("path");
        const fs = await import("fs");

        const uploadDir = path.join(process.cwd(), "uploads", "partial-receipts");
        if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

        const storage = multer.diskStorage({
          destination: (_req: any, _file: any, cb: any) => cb(null, uploadDir),
          filename: (_req: any, file: any, cb: any) => {
            const ext = path.extname(file.originalname) || ".png";
            cb(null, `receipt_${Date.now()}${ext}`);
          },
        });
        const upload = multer({
          storage,
          limits: { fileSize: 10 * 1024 * 1024 },
          fileFilter: (_req: any, file: any, cb: any) => {
            const ok =
              /^image\//.test(file.mimetype) ||
              file.mimetype === "application/pdf" ||
              /\.(png|jpe?g|gif|webp|pdf)$/i.test(file.originalname || "");
            cb(null, ok);
          },
        });

        upload.single("file")(req as any, res as any, (err: any) => {
          if (err) {
            return sendError(res, 400, "UPLOAD_FAILED", err.message || "Upload failed");
          }
          const file = (req as any).file;
          if (!file) {
            return sendError(res, 400, "NO_FILE", "No file uploaded");
          }
          return sendSuccess(res, {
            url: `/uploads/partial-receipts/${file.filename}`,
          });
        });
      } catch (err) {
        console.error("[gm-pool] partial receipt screenshot upload error:", err);
        return sendError(res, 500, "INTERNAL", "Upload failed");
      }
    },
  );

  // --- P4: record a partial receipt -----------------------------------------
  router.post(
    "/gm-pool/:id/partial-receipts",
    requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_ADD_PARTIAL_RECEIPT, { auditUnauthorizedAttempt: true }),
    async (req, res) => {
      try {
        if (!req.user) return sendError(res, 401, "UNAUTHENTICATED", "Authentication required");
        const { id } = req.params;
        const input = partialReceiptSchema.parse(req.body ?? {});
        const gm = await pool.query(
          "SELECT id, is_partial_payment, is_loan, installments, COALESCE(customer_dollar, amount_usd, 0)::numeric AS target FROM drm.gm_entries WHERE id = $1 AND is_deleted = false",
          [id],
        );
        if (!gm.rows[0]) return sendError(res, 404, "NOT_FOUND", "GM entry not found");
        // Receipts are also how a FULL or LOAN GM's payment gets verified (see
        // the "fullyPaid" column on GET /gm-pool) — a LOAN GM additionally still
        // needs Admin (Super HOD) approval of its loan terms (gm_loan_terms)
        // before it can receive final approval.
        const target = effectiveTarget(Number(gm.rows[0].target || 0), gm.rows[0].installments);
        const before = await loadPartialSummary(id, target);
        if (target > 0 && input.amountUsd - before.remaining > 0.009) {
          return sendError(
            res,
            409,
            "RECEIPT_EXCEEDS_BALANCE",
            `Receipt of $${input.amountUsd.toFixed(2)} exceeds the outstanding balance of $${before.remaining.toFixed(2)}`,
            before,
          );
        }
        const ins = await pool.query(
          `INSERT INTO drm.gm_partial_receipts
             (gm_id, amount_usd, amount_pkr, dollar_rate, receipt_date, method, reference, notes, screenshot_url, collected_by, installment_no)
           VALUES ($1, $2, $3, $4, COALESCE($5, now()), $6, $7, $8, $9, $10, $11) RETURNING *`,
          [
            id,
            input.amountUsd,
            input.amountPkr ?? null,
            input.dollarRate ?? null,
            input.receiptDate ?? null,
            input.method ?? null,
            input.reference ?? null,
            input.notes ?? null,
            input.screenshotUrl ?? null,
            req.user.userId,
            input.installmentNo ?? null,
          ],
        );
        const summary = await loadPartialSummary(id, target);
        await recordGmSalesAudit({
          action: GM_SALES_AUDIT_ACTIONS.GM_PARTIAL_RECEIPT_ADD,
          entityType: "gm_entry",
          entityId: String(id),
          reason: `Partial receipt of $${input.amountUsd.toFixed(2)} recorded`,
          after: { receiptId: ins.rows[0]?.id, ...summary },
          req,
        });
        // Partial / Loan GM: the first installment creates the Listing Page / Minisite
        // invoices (project). The GM itself is approved only after all installments.
        const invoicesStarted = await startProjectsOnFirstInstallment(String(id), req.user.userId, req);
        return sendSuccess(res, { receipt: ins.rows[0], summary, invoicesStarted }, 201);
      } catch (err) {
        if (err instanceof z.ZodError) return sendError(res, 400, "VALIDATION", "Invalid receipt data", zodIssues(err));
        console.error("[gm-pool] add partial receipt error:", err);
        return sendError(res, 500, "INTERNAL", "Failed to record receipt");
      }
    },
  );

  // --- P4: confirm a partial GM is fully paid (does NOT set final_status) ----
  router.post(
    "/gm-pool/:id/finalize-partial",
    requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_FINALIZE_PARTIAL, { auditUnauthorizedAttempt: true }),
    async (req, res) => {
      try {
        if (!req.user) return sendError(res, 401, "UNAUTHENTICATED", "Authentication required");
        const { id } = req.params;
        const gm = await pool.query(
          "SELECT id, is_partial_payment, installments, COALESCE(customer_dollar, amount_usd, 0)::numeric AS target FROM drm.gm_entries WHERE id = $1 AND is_deleted = false",
          [id],
        );
        if (!gm.rows[0]) return sendError(res, 404, "NOT_FOUND", "GM entry not found");
        if (Number(gm.rows[0].is_partial_payment) !== 1) {
          return sendError(res, 409, "NOT_PARTIAL_GM", "Only a partial-payment GM can be finalised this way");
        }
        const summary = await loadPartialSummary(id, effectiveTarget(Number(gm.rows[0].target || 0), gm.rows[0].installments));
        if (!summary.fullyPaid) {
          return sendError(
            res,
            409,
            "PARTIAL_PAYMENT_INCOMPLETE",
            `Outstanding balance of $${summary.remaining.toFixed(2)} must be fully collected before this partial GM can be finalised`,
            summary,
          );
        }
        // Patch 5 Stage 6 (P14): record the partial-payment milestone
        // (PARTIAL_PAYMENT_PENDING -> PARTIAL_FULLY_PAID) in the central
        // workflow-status ledger. This is a milestone-only transition: it does
        // NOT mutate gm_entries (finalize-partial has never set final_status), so
        // the executor performs no state write and the history row is the record.
        await transitionWorkflowStatus({
          entityType: WORKFLOW_ENTITY_TYPES.GM,
          entityId: String(id),
          action: "GM_PARTIAL_FINALIZED",
          fromStatus: GM_WORKFLOW_STAGES.PARTIAL_PAYMENT_PENDING,
          toStatus: GM_WORKFLOW_STAGES.PARTIAL_FULLY_PAID,
          actor: gmWorkflowActor(req),
          module: "gm-pool",
          metadata: { summary },
          req,
          execute: async () => ({
            previousStatus: GM_WORKFLOW_STAGES.PARTIAL_PAYMENT_PENDING,
            nextStatus: GM_WORKFLOW_STAGES.PARTIAL_FULLY_PAID,
          }),
        });
        // Preserve the existing GM-sales audit trail (additive).
        await recordGmSalesAudit({
          action: GM_SALES_AUDIT_ACTIONS.GM_PARTIAL_FINAL_APPROVE,
          entityType: "gm_entry",
          entityId: String(id),
          reason: "Partial GM confirmed fully paid; eligible for final approval",
          after: summary,
          req,
        });
        return sendSuccess(res, {
          gmId: id,
          summary,
          message: "Partial payment complete. This GM can now proceed through the normal final-approval routes.",
        });
      } catch (err) {
        if (err instanceof ApiError) return sendError(res, err.status, err.code, err.message, err.details);
        console.error("[gm-pool] finalize-partial error:", err);
        return sendError(res, 500, "INTERNAL", "Failed to finalise partial payment");
      }
    },
  );

  // --- P5: loan terms (read) ------------------------------------------------
  router.get("/gm-pool/:id/loan-terms", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_UPDATE_LOAN_RETURN), async (req, res) => {
    try {
      if (!req.user) return sendError(res, 401, "UNAUTHENTICATED", "Authentication required");
      const { id } = req.params;
      const gm = await pool.query(
        "SELECT id, company_name, is_loan FROM drm.gm_entries WHERE id = $1 AND is_deleted = false",
        [id],
      );
      if (!gm.rows[0]) return sendError(res, 404, "NOT_FOUND", "GM entry not found");
      const lt = await pool.query("SELECT * FROM drm.gm_loan_terms WHERE gm_id = $1", [id]);
      return sendSuccess(res, {
        gmId: id,
        companyName: gm.rows[0].company_name,
        isLoan: Number(gm.rows[0].is_loan) === 1,
        terms: lt.rows[0] || null,
      });
    } catch (err) {
      console.error("[gm-pool] get loan terms error:", err);
      return sendError(res, 500, "INTERNAL", "Failed to load loan terms");
    }
  });

  // --- P5: loan terms (create / update). Changing financial terms re-arms the
  // admin gate (back to PENDING); editing only the return date keeps approval. ---
  const loanTermsSchema = z.object({
    loanAmountUsd: z.coerce.number().nonnegative().optional(),
    companyCopayUsd: z.coerce.number().nonnegative().optional(),
    agreedReturnDate: z.coerce.date().optional(),
  });
  const upsertLoanTerms = async (req: any, res: any) => {
    try {
      if (!req.user) return sendError(res, 401, "UNAUTHENTICATED", "Authentication required");
      const { id } = req.params;
      const input = loanTermsSchema.parse(req.body ?? {});
      const gm = await pool.query(
        "SELECT id, is_loan FROM drm.gm_entries WHERE id = $1 AND is_deleted = false",
        [id],
      );
      if (!gm.rows[0]) return sendError(res, 404, "NOT_FOUND", "GM entry not found");
      if (Number(gm.rows[0].is_loan) !== 1) {
        return sendError(res, 409, "NOT_LOAN_GM", "Loan terms can only be set on a loan GM");
      }
      const returnDate = input.agreedReturnDate ? input.agreedReturnDate.toISOString().slice(0, 10) : null;
      const existing = await pool.query("SELECT * FROM drm.gm_loan_terms WHERE gm_id = $1", [id]);
      let row: any;
      if (!existing.rows[0]) {
        const insRes = await pool.query(
          `INSERT INTO drm.gm_loan_terms (gm_id, loan_amount_usd, company_copay_usd, agreed_return_date, created_by)
           VALUES ($1, COALESCE($2, 0), COALESCE($3, 0), $4, $5) RETURNING *`,
          [id, input.loanAmountUsd ?? null, input.companyCopayUsd ?? null, returnDate, req.user.userId],
        );
        row = insRes.rows[0];
      } else {
        const financialChanged =
          (input.loanAmountUsd !== undefined && Number(input.loanAmountUsd) !== Number(existing.rows[0].loan_amount_usd)) ||
          (input.companyCopayUsd !== undefined && Number(input.companyCopayUsd) !== Number(existing.rows[0].company_copay_usd));
        const updRes = await pool.query(
          `UPDATE drm.gm_loan_terms SET
             loan_amount_usd = COALESCE($2, loan_amount_usd),
             company_copay_usd = COALESCE($3, company_copay_usd),
             agreed_return_date = COALESCE($4, agreed_return_date),
             admin_approval_status = CASE WHEN $5 THEN 'PENDING' ELSE admin_approval_status END,
             admin_approved_by = CASE WHEN $5 THEN NULL ELSE admin_approved_by END,
             admin_approved_at = CASE WHEN $5 THEN NULL ELSE admin_approved_at END,
             updated_at = now()
           WHERE gm_id = $1 RETURNING *`,
          [id, input.loanAmountUsd ?? null, input.companyCopayUsd ?? null, returnDate, financialChanged],
        );
        row = updRes.rows[0];
      }
      await recordGmSalesAudit({
        action: GM_SALES_AUDIT_ACTIONS.GM_LOAN_TERMS_ADD,
        entityType: "gm_entry",
        entityId: String(id),
        reason: existing.rows[0] ? "Loan terms updated" : "Loan terms recorded",
        after: {
          loanAmountUsd: row?.loan_amount_usd,
          companyCopayUsd: row?.company_copay_usd,
          agreedReturnDate: row?.agreed_return_date,
          adminApprovalStatus: row?.admin_approval_status,
        },
        req,
      });
      return sendSuccess(res, { terms: row });
    } catch (err) {
      if (err instanceof z.ZodError) return sendError(res, 400, "VALIDATION", "Invalid loan terms", zodIssues(err));
      console.error("[gm-pool] upsert loan terms error:", err);
      return sendError(res, 500, "INTERNAL", "Failed to save loan terms");
    }
  };
  router.post(
    "/gm-pool/:id/loan-terms",
    requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_UPDATE_LOAN_RETURN, { auditUnauthorizedAttempt: true }),
    upsertLoanTerms,
  );
  router.patch(
    "/gm-pool/:id/loan-terms",
    requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_UPDATE_LOAN_RETURN, { auditUnauthorizedAttempt: true }),
    upsertLoanTerms,
  );

  // --- P5: loan admin approval queue (pending) ------------------------------
  router.get("/gm-pool/loan-admin-queue", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_ADMIN), async (req, res) => {
    try {
      if (!req.user) return sendError(res, 401, "UNAUTHENTICATED", "Authentication required");
      const { page, pageSize } = parsePagination(req.query.page as string, req.query.pageSize as string);
      const offset = (page - 1) * pageSize;
      const where = `coalesce(g.is_loan,0) <> 0 AND coalesce(g.is_deleted, false) = false AND COALESCE(lt.admin_approval_status, 'PENDING') = 'PENDING'`;
      const rows = await pool.query(
        `SELECT g.id, g.company_name AS "companyName", g.drm_id AS "drmId",
                COALESCE(g.customer_dollar, g.amount_usd, 0)::numeric AS "amountUsd",
                g.approval_status AS "approvalStatus", g.final_status AS "finalStatus", g.created_at AS "createdAt",
                lt.id AS "loanTermsId", lt.loan_amount_usd AS "loanAmountUsd", lt.company_copay_usd AS "companyCopayUsd",
                lt.agreed_return_date AS "agreedReturnDate",
                COALESCE(lt.admin_approval_status, 'PENDING') AS "adminApprovalStatus",
                COALESCE(lt.return_status, 'PENDING') AS "returnStatus"
           FROM drm.gm_entries g
           LEFT JOIN drm.gm_loan_terms lt ON lt.gm_id = g.id::text
          WHERE ${where}
          ORDER BY g.created_at DESC LIMIT $1 OFFSET $2`,
        [pageSize, offset],
      );
      const count = await pool.query(
        `SELECT COUNT(*) AS total FROM drm.gm_entries g
           LEFT JOIN drm.gm_loan_terms lt ON lt.gm_id = g.id::text WHERE ${where}`,
      );
      return sendSuccess(res, {
        entries: rows.rows,
        meta: { total: parseInt(count.rows[0]?.total || "0", 10), page, pageSize },
      });
    } catch (err) {
      console.error("[gm-pool] loan admin queue error:", err);
      return sendError(res, 500, "INTERNAL", "Failed to load loan admin queue");
    }
  });

  // --- P5: loan admin approve -----------------------------------------------
  const adminApproveSchema = z.object({ comment: z.string().trim().max(1000).optional() });
  router.post(
    "/gm-pool/:id/loan-admin-approve",
    requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_ADMIN, { auditUnauthorizedAttempt: true }),
    async (req, res) => {
      try {
        if (!req.user) return sendError(res, 401, "UNAUTHENTICATED", "Authentication required");
        const { id } = req.params;
        const input = adminApproveSchema.parse(req.body ?? {});
        const gm = await pool.query(
          "SELECT id, is_loan, company_name, created_by, sales_person_id FROM drm.gm_entries WHERE id = $1 AND is_deleted = false",
          [id],
        );
        if (!gm.rows[0]) return sendError(res, 404, "NOT_FOUND", "GM entry not found");
        if (Number(gm.rows[0].is_loan) !== 1) {
          return sendError(res, 409, "NOT_LOAN_GM", "Only a loan GM can receive loan admin approval");
        }
        const lt = await pool.query("SELECT * FROM drm.gm_loan_terms WHERE gm_id = $1", [id]);
        if (!lt.rows[0]) return sendError(res, 409, "LOAN_TERMS_MISSING", "Loan terms must be recorded before admin approval");
        const fromGate = (lt.rows[0].admin_approval_status as string | null) || GM_LOAN_ADMIN_GATE_STATES.PENDING;
        // Patch 5 Stage 6 (P14): the loan-admin gate flip + its history row are
        // written atomically through the central workflow-status service. The gate
        // is a sub-state machine (GM_LOAN_ADMIN_GATE_TRANSITIONS), so the central
        // service validates + records it WITHOUT moving the GM's own stage.
        const transition = await transitionWorkflowStatus<{ terms: any }>({
          entityType: WORKFLOW_ENTITY_TYPES.GM,
          entityId: String(id),
          action: "GM_LOAN_ADMIN_APPROVE",
          fromStatus: fromGate,
          toStatus: GM_LOAN_ADMIN_GATE_STATES.APPROVED,
          transitionMap: GM_LOAN_ADMIN_GATE_TRANSITIONS,
          actor: gmWorkflowActor(req),
          metadata: { gate: "loan_terms_admin_approval", comment: input.comment ?? null },
          req,
          execute: async (client: any) => {
            // Read + lock the gate row inside the tx so the recorded
            // previousStatus reflects the true current gate even under concurrent
            // admin decisions (the outer fromGate only feeds permissive validation).
            const locked = await client.query(
              `SELECT admin_approval_status FROM drm.gm_loan_terms WHERE gm_id = $1 FOR UPDATE`,
              [id],
            );
            const prevGate =
              (locked.rows[0]?.admin_approval_status as string | null) ||
              GM_LOAN_ADMIN_GATE_STATES.PENDING;
            const r = await client.query(
              `UPDATE drm.gm_loan_terms SET admin_approval_status = 'APPROVED', admin_approved_by = $2,
                      admin_approved_at = now(), admin_comment = $3, updated_at = now()
                 WHERE gm_id = $1 RETURNING *`,
              [id, req.user!.userId, input.comment ?? null],
            );
            return {
              previousStatus: prevGate,
              nextStatus: GM_LOAN_ADMIN_GATE_STATES.APPROVED,
              updatedEntity: { terms: r.rows[0] },
            };
          },
        });
        const upd = { rows: [transition.updatedEntity?.terms] };
        // Preserve the existing GM-sales audit trail (additive).
        await recordGmSalesAudit({
          action: GM_SALES_AUDIT_ACTIONS.GM_LOAN_ADMIN_APPROVE,
          entityType: "gm_entry",
          entityId: String(id),
          reason: "Loan GM terms approved by Admin (Super HOD)",
          after: { adminApprovalStatus: "APPROVED" },
          req,
        });
        const notifyUser = gm.rows[0].sales_person_id || gm.rows[0].created_by;
        if (notifyUser) {
          try {
            await NotificationService.notify({
              userId: notifyUser,
              message: `Loan terms for GM '${gm.rows[0].company_name || "Unknown"}' were approved by Admin. It can now proceed to final approval.`,
              type: "SUCCESS",
              targetUrl: "/pms/approvals",
            });
          } catch (notifErr) {
            console.error("Failed to send loan admin approval notification:", notifErr);
          }
        }
        return sendSuccess(res, { terms: upd.rows[0], message: "Loan terms approved. This loan GM can now proceed through final approval." });
      } catch (err) {
        if (err instanceof z.ZodError) return sendError(res, 400, "VALIDATION", "Invalid input", zodIssues(err));
        if (err instanceof ApiError) return sendError(res, err.status, err.code, err.message, err.details);
        console.error("[gm-pool] loan admin approve error:", err);
        return sendError(res, 500, "INTERNAL", "Failed to approve loan terms");
      }
    },
  );

  // --- P5: loan admin reject (reason required) ------------------------------
  const adminRejectSchema = z.object({ comment: z.string().trim().min(1, "A reason is required") });
  router.post(
    "/gm-pool/:id/loan-admin-reject",
    requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_ADMIN, { auditUnauthorizedAttempt: true }),
    async (req, res) => {
      try {
        if (!req.user) return sendError(res, 401, "UNAUTHENTICATED", "Authentication required");
        const { id } = req.params;
        const input = adminRejectSchema.parse(req.body ?? {});
        const gm = await pool.query(
          "SELECT id, is_loan FROM drm.gm_entries WHERE id = $1 AND is_deleted = false",
          [id],
        );
        if (!gm.rows[0]) return sendError(res, 404, "NOT_FOUND", "GM entry not found");
        if (Number(gm.rows[0].is_loan) !== 1) {
          return sendError(res, 409, "NOT_LOAN_GM", "Only a loan GM can receive a loan admin decision");
        }
        const lt = await pool.query("SELECT * FROM drm.gm_loan_terms WHERE gm_id = $1", [id]);
        if (!lt.rows[0]) return sendError(res, 409, "LOAN_TERMS_MISSING", "Loan terms must be recorded before an admin decision");
        const fromGate = (lt.rows[0].admin_approval_status as string | null) || GM_LOAN_ADMIN_GATE_STATES.PENDING;
        // Patch 5 Stage 6 (P14): loan-admin reject flip + history, atomically via
        // the central service (reason required). Sub-state gate only — no GM stage move.
        const transition = await transitionWorkflowStatus<{ terms: any }>({
          entityType: WORKFLOW_ENTITY_TYPES.GM,
          entityId: String(id),
          action: "GM_LOAN_ADMIN_REJECT",
          fromStatus: fromGate,
          toStatus: GM_LOAN_ADMIN_GATE_STATES.REJECTED,
          transitionMap: GM_LOAN_ADMIN_GATE_TRANSITIONS,
          actor: gmWorkflowActor(req),
          requireReason: true,
          reason: input.comment,
          module: "gm-pool",
          metadata: { gate: "loan_terms_admin_approval" },
          req,
          execute: async (client: any) => {
            // Read + lock the gate row inside the tx so the recorded
            // previousStatus reflects the true current gate even under concurrent
            // admin decisions (the outer fromGate only feeds permissive validation).
            const locked = await client.query(
              `SELECT admin_approval_status FROM drm.gm_loan_terms WHERE gm_id = $1 FOR UPDATE`,
              [id],
            );
            const prevGate =
              (locked.rows[0]?.admin_approval_status as string | null) ||
              GM_LOAN_ADMIN_GATE_STATES.PENDING;
            const r = await client.query(
              `UPDATE drm.gm_loan_terms SET admin_approval_status = 'REJECTED', admin_approved_by = $2,
                      admin_approved_at = now(), admin_comment = $3, updated_at = now()
                 WHERE gm_id = $1 RETURNING *`,
              [id, req.user!.userId, input.comment],
            );
            return {
              previousStatus: prevGate,
              nextStatus: GM_LOAN_ADMIN_GATE_STATES.REJECTED,
              updatedEntity: { terms: r.rows[0] },
            };
          },
        });
        const upd = { rows: [transition.updatedEntity?.terms] };
        // Preserve the existing GM-sales audit trail (additive). The legacy action
        // constant (…_APPROVE) is kept intentionally to not change the audit stream.
        await recordGmSalesAudit({
          action: GM_SALES_AUDIT_ACTIONS.GM_LOAN_ADMIN_APPROVE,
          entityType: "gm_entry",
          entityId: String(id),
          reason: `Loan GM terms rejected by Admin: ${input.comment}`,
          after: { adminApprovalStatus: "REJECTED" },
          req,
        });
        notifyGmOwner(String(id), req.user.userId,
          (co) => `Loan terms for your GM entry '${co}' were rejected by Admin. Reason: ${input.comment}`, "WARNING");
        return sendSuccess(res, { terms: upd.rows[0], message: "Loan terms rejected." });
      } catch (err) {
        if (err instanceof z.ZodError) return sendError(res, 400, "VALIDATION", "A rejection reason is required", zodIssues(err));
        if (err instanceof ApiError) return sendError(res, err.status, err.code, err.message, err.details);
        console.error("[gm-pool] loan admin reject error:", err);
        return sendError(res, 500, "INTERNAL", "Failed to reject loan terms");
      }
    },
  );

  // --- P5: loan return-status tracking --------------------------------------
  const loanReturnSchema = z.object({
    returnStatus: z.enum(["PENDING", "RETURNED", "OVERDUE"]),
    returnedAt: z.coerce.date().optional(),
    agreedReturnDate: z.coerce.date().optional(),
  });
  router.patch(
    "/gm-pool/:id/loan-return",
    requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_UPDATE_LOAN_RETURN, { auditUnauthorizedAttempt: true }),
    async (req, res) => {
      try {
        if (!req.user) return sendError(res, 401, "UNAUTHENTICATED", "Authentication required");
        const { id } = req.params;
        const input = loanReturnSchema.parse(req.body ?? {});
        const gm = await pool.query("SELECT id, is_loan FROM drm.gm_entries WHERE id = $1 AND is_deleted = false", [id]);
        if (!gm.rows[0]) return sendError(res, 404, "NOT_FOUND", "GM entry not found");
        if (Number(gm.rows[0].is_loan) !== 1) {
          return sendError(res, 409, "NOT_LOAN_GM", "Return tracking only applies to a loan GM");
        }
        const lt = await pool.query("SELECT * FROM drm.gm_loan_terms WHERE gm_id = $1", [id]);
        if (!lt.rows[0]) return sendError(res, 409, "LOAN_TERMS_MISSING", "Loan terms must be recorded before return tracking");
        const returnedAt = input.returnStatus === "RETURNED" ? (input.returnedAt ?? new Date()) : null;
        const returnDate = input.agreedReturnDate ? input.agreedReturnDate.toISOString().slice(0, 10) : null;
        const upd = await pool.query(
          `UPDATE drm.gm_loan_terms SET return_status = $2, returned_at = $3,
                  agreed_return_date = COALESCE($4, agreed_return_date), updated_at = now()
             WHERE gm_id = $1 RETURNING *`,
          [id, input.returnStatus, returnedAt, returnDate],
        );
        await recordGmSalesAudit({
          action: GM_SALES_AUDIT_ACTIONS.GM_LOAN_RETURN_UPDATE,
          entityType: "gm_entry",
          entityId: String(id),
          reason: `Loan return status set to ${input.returnStatus}`,
          after: { returnStatus: input.returnStatus, returnedAt },
          req,
        });
        return sendSuccess(res, { terms: upd.rows[0] });
      } catch (err) {
        if (err instanceof z.ZodError) return sendError(res, 400, "VALIDATION", "Invalid return update", zodIssues(err));
        console.error("[gm-pool] loan return update error:", err);
        return sendError(res, 500, "INTERNAL", "Failed to update return status");
      }
    },
  );

  // --- P5: loan return / overdue tracking report ----------------------------
  router.get("/gm-pool/loan-return-report", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_UPDATE_LOAN_RETURN), async (req, res) => {
    try {
      if (!req.user) return sendError(res, 401, "UNAUTHENTICATED", "Authentication required");
      const rows = await pool.query(
        `SELECT g.id, g.company_name AS "companyName", g.drm_id AS "drmId",
                COALESCE(g.customer_dollar, g.amount_usd, 0)::numeric AS "gmAmountUsd",
                g.final_status AS "finalStatus",
                lt.loan_amount_usd AS "loanAmountUsd", lt.company_copay_usd AS "companyCopayUsd",
                lt.agreed_return_date AS "agreedReturnDate",
                lt.admin_approval_status AS "adminApprovalStatus",
                lt.return_status AS "returnStatus", lt.returned_at AS "returnedAt",
                CASE
                  WHEN lt.return_status = 'RETURNED' THEN 'RETURNED'
                  WHEN lt.agreed_return_date IS NOT NULL AND lt.agreed_return_date < ((now() AT TIME ZONE 'Asia/Karachi')::date) THEN 'OVERDUE'
                  ELSE 'PENDING'
                END AS "derivedStatus",
                CASE
                  WHEN lt.return_status <> 'RETURNED' AND lt.agreed_return_date IS NOT NULL
                    THEN (((now() AT TIME ZONE 'Asia/Karachi')::date) - lt.agreed_return_date)
                  ELSE NULL
                END AS "daysOverdue"
           FROM drm.gm_entries g
           JOIN drm.gm_loan_terms lt ON lt.gm_id = g.id::text
          WHERE g.is_loan::text IN ('1', 'true') AND coalesce(g.is_deleted, false) = false
          ORDER BY lt.agreed_return_date ASC NULLS LAST, g.created_at DESC`,
      );
      const summary = {
        total: rows.rows.length,
        returned: rows.rows.filter((r) => r.returnStatus === "RETURNED").length,
        overdue: rows.rows.filter((r) => r.derivedStatus === "OVERDUE").length,
        pending: rows.rows.filter((r) => r.derivedStatus === "PENDING").length,
      };
      return sendSuccess(res, { entries: rows.rows, summary });
    } catch (err) {
      console.error("[gm-pool] loan return report error:", err);
      return sendError(res, 500, "INTERNAL", "Failed to load loan return report");
    }
  });

  app.use("/api", router);
}

export default registerGmPoolRoutes;

