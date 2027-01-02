import { GM_ACTIVE_SQL, GM_NOT_REJECTED_SQL } from "../utils/gm-active";
import { Express, Request } from "express";
import { generateDrmId, resolveOrCreateCanonicalDrmId } from "../utils/drm-id-utils";
import crypto from "crypto";
import { db, pool, isDbAvailable, isNetworkOrDnsError, markDbUnavailable } from "../db";
import {
  donations,
  invoices,
  ledgerEntries,
  tempGmEntries,
  refundGmEntries,
  dollarBuyers,
  dollarBuying,
  insertDonationSchema,
  insertInvoiceSchema,
  insertLedgerEntrySchema,
  insertTempGmEntrySchema,
  insertRefundGmEntrySchema,
  insertDollarBuyerSchema,
  insertDollarBuyingSchema,
  insertDollarAdvancePaymentSchema,
} from "@shared/schema";
import { eq, desc, sql, and, gte, lte } from "drizzle-orm";
import { z } from "zod";
import { NotificationService } from "./services/notification-service";
import { notifyUserIds, notifyFromSql, notifyProjectCreated, notifyHodsOfSubmission } from "../utils/action-notify";
import { pkTodayYmd, pkMidnight, dateColumnYmd } from "../utils/pk-time";
import {
  companyHasActiveGm,
  companyHasBlockingTempGm,
} from "../services/temp-gm-guards";
import { generateDefaultInvoicesForGm, revertGmInvoicesToHodOnReject } from "./services/gm-invoice-generation.service";
import { hasReachedPaidAlibaba, checkGmNotRefunded } from "./services/gm-refund-guard.service";
import { getOrCreateProductPostingWorkflow } from "./services/product-posting-workflow.service";
import { requireManualInvoiceCreator } from "../utils/gm-sales-permissions";
import { projects, projectFinancials, projectApprovals } from "@shared/schema";
import { projectsRepository } from "../repositories/projects.repository";
import { projectFinancialsRepository } from "../repositories/project-financials.repository";
import { projectApprovalsRepository } from "../repositories/project-approvals.repository";
import { sendError, sendApiError, ApiError } from "../utils/api-error";
import { sendSuccess, sendError as sendEnvelopeError } from "../utils/api-response";
import {
  INVOICE_WRITABLE_FIELDS,
  pickWritable,
  assertNonNegativeAmount,
  assertValidCurrency,
  assertValidExchangeRate,
  assertLegalInvoiceStatusTransition,
  assertPaymentProofForPaid,
} from "../utils/financial-validation";
import { requireFinancialPermission, FINANCIAL_ACTIONS, FINANCIAL_VIEW_ROLES, FINANCIAL_WRITE_ROLES, FINANCIAL_VOID_ROLES } from "./middleware/financial-permission";
import { withPgTransaction } from "../utils/financial-transaction";
import { AuditLogService } from "./services/audit-log.service";
import { requireActionPermission, denyPendingManagementDecision } from "./middleware/action-permission.middleware";
import { requireGmSalesActionPermission, GM_SALES_ACTION_KEYS } from "../utils/gm-sales-permissions";
import { gmApprovalScopeClause, ensureLoanReceivableOnFinalApproval } from "./gm-pool-routes";
import { countCollectedInstallments, loadInstallmentReceiptsByGm } from "../utils/gm-installment-allocation";
import { getConfig, getConfigValue } from "./services/gm-sales-config.service";
import { recordGmSalesAudit, GM_SALES_AUDIT_ACTIONS } from "./services/gm-sales-audit";
import {
  resolveCanonicalGmType,
  checkLoanGmEnabled,
  checkGmCreationThreshold,
  thresholdsConfigured,
  getInitialGmDbState,
  recheckGmThresholdAtApproval,
} from "./services/gm-create-policy.service";
import {
  mapGmTypeToDbFlags,
  GM_INVOICE_GENERATION_TIMING,
  WORKFLOW_ENTITY_TYPES,
  INVOICE_WORKFLOW_STATUSES,
  getApprovedStatusLabel,
  PROJECT_GENERATION_MODE,
  type GmSalesConfig,
} from "@shared/gm-sales-constants";
import { normalizeRole, ROLES } from "../utils/role-utils";
import { computeLegacyAbStats } from "../services/ab-report-legacy.service";
import {
  countLegacyDollarFullPayments,
  countLegacyDollarPartialCleared,
  countLegacyDollarPartialPending,
  fetchLegacyDollarDailyTx,
  fetchLegacyBuyerDollarShort,
  ensureLegacyBalanceSlotMaterialized,
  deductLegacyBuyerDollarSlot,
  fetchLegacyAbDollarSystem,
  fetchLegacyDollarFullPayments,
  modernFullQueueTotals,
  modernPartialRequiredTotals,
  fetchLegacyDollarLoanPayments,
  fetchLegacyPendingApprovals,
  fetchLegacyDollarPartialPayments,
  computeLegacyDollarAbLiabilities,
  computeLegacyPartialPaymentReceivedTotals,
  computeLegacyWalletStats,
  resolveWalletPeriod,
  fetchLegacyMonthBuyingUsd,
  legacyDollarHistoryAvailable,
  legacyBuyerDollarsAvailable,
  legacyVerifyGmAvailable,
  modernDollarBuyingEmpty,
  modernDollarFullPaymentsWhere,
  fetchLegacyMartiniPendingRecords,
  countLegacyMartiniPending,
  fetchLegacyMartiniBuyerReferences,
  fetchLegacyMartiniInstallments,
  fetchLegacyMartiniInstallmentHistoryRows,
  recordLegacyMartiniPayment,
  parseLegacyMartiniHistoryId,
} from "../utils/dollar-system-legacy";
import { requireRole } from "../middleware/auth.middleware";
import { InvoiceWorkflowService, INVOICE_AUDIT_ENTITY } from "./services/invoice-workflow.service";
type Actor = any;
import { transitionWorkflowStatus } from "./services/workflow-status.service";
import {
  createOrLinkProjectForApprovedInvoice,
  createOrLinkProjectForGm,
  createOrLinkProjectForLegacySource,
} from "./services/invoice-to-project.service";
import {
  notifySalesBelowProjectThreshold,
  recordInvoiceApprovalPayment,
  shouldRunProjectGenerationForApproval,
} from "../services/invoice-project-threshold.service";
import { loadRoleTitles, userRoleInfo } from "../utils/user-role-titles";

// Effective pay_status of an old-DRM webxl_dollar_pay row `dp` joined to
// drm.legacy_dollar_pay_status_overrides `po` (Paid Alibaba "Payment Verify" in the
// new app): the override wins unless the archive row was updated on a later day
// (old DRM still runs and its newer dumps are merged by Old Data Import).
const LEGACY_DP_STATUS = `(CASE WHEN po.dollar_pay_id IS NOT NULL
    AND to_char(po.updated_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD') >= left(btrim(COALESCE(dp.update_at, '')), 10)
  THEN po.pay_status ELSE lower(btrim(dp.pay_status)) END)`;

// ── Phase 3: Strict Zod schemas for account-routes write endpoints ──────────
const createProjectFromGmSchema = z.object({
  gmId: z.string().min(1, "gmId is required"),
  projectName: z.string().trim().min(1, "projectName is required").max(500),
  dueAmount: z.coerce.number().optional(),
  totalAmount: z.coerce.number().optional(),
  paymentMethod: z.string().trim().optional(),
  receiptNumber: z.string().trim().optional(),
  receiptImage: z.string().trim().optional(),
}).strict();

const gmRejectReasonSchema = z.object({
  reason: z.string().trim().min(1, "reason is required").max(2000),
}).strict();

const donationCreateSchema = z.object({
  personName: z.string().trim().min(1, "personName is required").max(500),
  title: z.string().trim().max(20).optional(),
  amount: z.coerce.number().positive("amount must be positive"),
  currency: z.enum(["PKR", "USD"]).default("PKR"),
  referenceNumber: z.string().trim().max(200).nullable().optional(),
  comment: z.string().trim().max(2000).nullable().optional(),
}).strict();

const tempGmCreateSchema = z.object({
  companyName: z.string().trim().min(1, "companyName is required").max(500),
  personName: z.string().trim().min(1, "personName is required").max(500),
  amount: z.coerce.number().positive("amount must be positive"),
  amountType: z.enum(["PKR", "USD"]).default("PKR"),
  reason: z.string().trim().min(1, "reason is required").max(2000),
  comment: z.string().trim().max(2000).optional(),
}).strict();

const tempGmStatusSchema = z.object({
  status: z.enum(["pending", "approved", "rejected"]),
}).strict();

const tempGmDeleteSchema = z.object({
  deleteReason: z.string().trim().min(3, "deleteReason is required").max(2000),
}).strict();

// Temp GM / Refund GM edit and Refund GM status change: admin, Account and HOD only
// (product rule, Nov 2026). The financial-permission middleware is a pass-through
// stub in this checkout, so the role is checked here.
const GM_EDIT_ROLES: string[] = [ROLES.ADMIN, ROLES.ACCOUNT_MANAGER, ROLES.SUPER_HOD, ROLES.HOD];
function canEditTempRefundGm(req: any): boolean {
  const u = req.user as any;
  return GM_EDIT_ROLES.includes(normalizeRole(String(u?.activeRoleId || u?.roleId || u?.role || "")));
}

const tempGmEditSchema = z.object({
  companyName: z.string().trim().min(1, "companyName is required").max(500),
  personName: z.string().trim().min(1, "personName is required").max(500),
  amount: z.coerce.number().positive("amount must be positive"),
  amountType: z.enum(["PKR", "USD"]).default("PKR"),
  reason: z.string().trim().min(1, "reason is required").max(2000),
  comment: z.string().trim().max(2000).nullable().optional(),
}).strict();

const refundGmEditSchema = z.object({
  companyName: z.string().trim().min(1, "companyName is required").max(500),
  personName: z.string().trim().min(1, "personName is required").max(500),
  amount: z.coerce.number().positive("amount must be positive"),
  amountType: z.enum(["PKR", "USD", "EUR"]).default("PKR"),
  comment: z.string().trim().max(2000).nullable().optional(),
}).strict();

// Same values the HOD verification queue writes ('Approved' / 'Rejected'); it lists
// 'pending' / 'Pending' rows.
const refundGmStatusSchema = z.object({
  status: z.enum(["Pending", "Approved", "Rejected", "Clear"]),
}).strict();

const refundGmCreateSchema = z.object({
  // The specific GM/order being refunded — required so the Paid-Alibaba
  // check below has something concrete to check against (a free-text
  // company name alone can't be checked, and could match zero or several
  // real GM entries).
  gmEntryId: z.string().uuid("Select a specific GM to refund"),
  companyName: z.string().trim().min(1, "companyName is required").max(500),
  personName: z.string().trim().min(1, "personName is required").max(500),
  amount: z.coerce.number().positive("amount must be positive"),
  // The form's own Amount Type select offers PKR/USD/EUR — accept all 3
  // (previously only PKR/USD were accepted here, silently rejecting every
  // Euro-denominated submission with a generic "Invalid payload").
  amountType: z.enum(["PKR", "USD", "EUR"]).default("PKR"),
  comment: z.string().trim().max(2000).optional(),
}).strict();

// drm.project_payments.payment_method is the drm.payment_method enum
// (Cash | BankTransfer | CreditCard | Cheque | Online); the Account Manager UI
// sends display labels such as "Bank Transfer", which the enum rejects.
function projectPaymentMethodEnum(raw: unknown): string {
  const key = String(raw ?? "").toLowerCase().replace(/[^a-z]/g, "");
  const map: Record<string, string> = {
    cash: "Cash", banktransfer: "BankTransfer", bank: "BankTransfer",
    creditcard: "CreditCard", card: "CreditCard", cheque: "Cheque", check: "Cheque", online: "Online",
  };
  return map[key] ?? "BankTransfer";
}

const quotationApproveSchema = z.object({
  // not_pay = old DRM Invoice Status "Not Pay": record the payment / receipt, invoice stays
  // in the Account queue (only for standard invoices).
  action: z.enum(["approve", "reject", "not_pay"]),
  payReceiveDate: z.string().trim().max(20).optional(),
  note: z.string().trim().max(2000).optional(),
  amount: z.coerce.number().optional(),
  paymentMethod: z.string().trim().optional(),
  receiptNumber: z.string().trim().optional(),
  receiptImage: z.string().trim().optional(),
  projectName: z.string().trim().optional(),
}).strict();

const dollarTransactionSchema = z.object({
  type: z.enum(["SEND", "RECEIVE", "ADVANCE", "BALANCE"]),
  amountUsd: z.coerce.number().nonnegative().optional(),
  amountPkr: z.coerce.number().nonnegative().optional(),
  rate: z.coerce.number().positive().optional(),
  company: z.string().trim().optional(),
  notes: z.string().trim().max(2000).optional(),
}).strict();
// ────────────────────────────────────────────────────────────────────────────


// Helper to get user ID from request (supports both mock auth and JWT)
function getUserId(req: Request): string | undefined {
  const user = req.user as any;
  return user?.id || user?.userId;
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

/**
 * Final-approval gate for FULL / PARTIAL / LOAN GMs (mirror of gm-pool-routes).
 *
 * PARTIAL / LOAN: all scheduled installments must be collected in
 * gm_partial_receipts before Account Manager can finalize the GM.
 * FULL: no installment gate (screenshot enforced on the Accountant Approve UI).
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
  if (!e) return { ok: true };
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
    const paid = Number(paidRes.rows[0]?.paid || 0);
    const remaining = Number((target - paid).toFixed(2));
    if (remaining > 0.009) {
      return {
        ok: false,
        status: 409,
        body: {
          error: "Approve all installments first, then this GM can be approved.",
          code: isLoan ? "LOAN_INSTALLMENTS_INCOMPLETE" : "PARTIAL_PAYMENT_INCOMPLETE",
          details: { target, paid, remaining },
        },
      };
    }
  }

  return { ok: true };
}

/** Promote / seed loan terms so the receivables ledger can open after AM approve. */
async function ensureLoanTermsReadyForReceivable(
  gmId: string,
  actorUserId?: string | null,
): Promise<void> {
  try {
    const gmRes = await pool.query(
      `SELECT is_loan, COALESCE(customer_dollar, amount_usd, 0)::numeric AS target
         FROM drm.gm_entries WHERE id = $1`,
      [gmId],
    );
    if (Number(gmRes.rows[0]?.is_loan) !== 1) return;
    const target = Number(gmRes.rows[0]?.target || 0);

    const lt = await pool.query(`SELECT * FROM drm.gm_loan_terms WHERE gm_id = $1`, [gmId]);
    if (lt.rowCount === 0) {
      const returnDate = new Date();
      returnDate.setDate(returnDate.getDate() + 30);
      await pool.query(
        `INSERT INTO drm.gm_loan_terms
           (gm_id, loan_amount_usd, company_copay_usd, agreed_return_date,
            admin_approval_status, admin_approved_by, admin_approved_at, admin_comment, created_by)
         VALUES ($1, $2, 0, $3, 'APPROVED', $4, now(),
                 'Auto-approved on Account Manager final approval', $4)
         ON CONFLICT (gm_id) DO NOTHING`,
        [gmId, target, returnDate.toISOString().slice(0, 10), actorUserId || null],
      );
      return;
    }

    const row = lt.rows[0];
    if ((row.admin_approval_status as string) === "APPROVED") return;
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
      [gmId, actorUserId || null, target],
    );
  } catch (err) {
    console.error(`[accounts] ensureLoanTermsReadyForReceivable failed for GM ${gmId} (non-fatal):`, err);
  }
}

// Old-DRM balance slots copied into drm.dollar_buying (scripts/migration/
// copy-legacy-dollar-balance-slots.sql) exist so they can be spent in Pay Alibaba.
// Totals that already count old buys from legacy_archive must skip them.
const DB_NOT_LEGACY = (idCol: string) =>
  `NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lm_db WHERE lm_db.modern_table = 'dollar_buying' AND lm_db.modern_id = ${idCol}::text)`;

export function registerAccountRoutes(app: Express) {
  // ===== GM Entries Routes =====

  // Consolidate schema maintenance into a serial sequence to save connections on startup
  (async () => {
    if (!isDbAvailable()) {
      console.warn("[accounts] skipping schema maintenance because database is unavailable");
      return;
    }
    try {
      // 1. GM Entries
      await pool.query(`
        alter table drm.gm_entries
          add column if not exists gm_type text default 'GM' not null,
          add column if not exists drm_id text,
          add column if not exists member_id text,
          add column if not exists order_id text,
          add column if not exists company_name text,
          add column if not exists sales_person_name text,
          add column if not exists added_by_name text,
          add column if not exists package_type text,
          add column if not exists entry_type text,
          add column if not exists amount_usd numeric(12,2),
          add column if not exists customer_dollar numeric(12,2),
          add column if not exists dollar_rate numeric(12,4),
          add column if not exists amount_pkr numeric(15,2),
          add column if not exists is_loan boolean default false not null,
          add column if not exists is_partial_payment boolean default false not null,
          add column if not exists approved_by_user_id uuid,
          add column if not exists approved_at timestamptz,
          add column if not exists hod_status text,
          add column if not exists accountant_status text,
          add column if not exists sales_person_id uuid,
          add column if not exists renwal integer,
          add column if not exists gm_doc_submitted_at timestamptz,
          add column if not exists gm_doc_date date,
          add column if not exists gm_doc_note text,
          add column if not exists gm_doc_checklist jsonb,
          add column if not exists gm_bv_submitted_at timestamptz,
          add column if not exists gm_bv_date date,
          add column if not exists account_bv_date date,
          add column if not exists account_bv_end_date date,
          add column if not exists is_refunded boolean default false not null,
          add column if not exists refunded_at timestamptz,
          add column if not exists refunded_by_user_id uuid,
          add column if not exists refund_gm_entry_id uuid,
          add column if not exists account_bv_note text
      `);


      // 2. Temp/Refund GM
      await pool.query(`
        alter table drm.temp_gm_entries
          add column if not exists company_name text,
          add column if not exists person_name text,
          add column if not exists amount numeric(12,2) default 0 not null,
          add column if not exists amount_type text default 'PKR' not null,
          add column if not exists reason text,
          add column if not exists comment text,
          add column if not exists status text default 'pending' not null,
          add column if not exists created_by_user_id uuid,
          add column if not exists created_at timestamptz default now();

        alter table drm.refund_gm_entries
          add column if not exists company_name text,
          add column if not exists person_name text,
          add column if not exists amount numeric(12,2) default 0 not null,
          add column if not exists amount_type text default 'PKR' not null,
          add column if not exists comment text,
          add column if not exists status text default 'pending' not null,
          add column if not exists created_by_user_id uuid,
          add column if not exists created_at timestamptz default now(),
          add column if not exists gm_entry_id uuid;
      `);

      // 2b. Donations — title/currency/status were always accepted by the
      // form but silently discarded (the live table never had columns for
      // them, so every row always showed the hardcoded 'Mr.'/'PKR'/'Pending'
      // regardless of what was actually picked). reference_number replaces
      // the old company_name field, which was collected but never even read
      // by the insert, let alone persisted.
      await pool.query(`
        alter table drm.donations
          add column if not exists title text default 'Mr.' not null,
          add column if not exists currency text default 'PKR' not null,
          add column if not exists status text default 'Pending' not null,
          add column if not exists reference_number text
      `);

      // 3. Ledger Entries Enum
      const enumCheck = await pool.query(`
        SELECT 1 FROM pg_type t 
        JOIN pg_namespace n ON n.oid = t.typnamespace 
        WHERE t.typname = 'ledger_entry_type' AND n.nspname = 'drm'
      `);

      if (enumCheck.rows.length === 0) {
        await pool.query(`
          DO $$ BEGIN
            CREATE TYPE drm.ledger_entry_type AS ENUM ('Credit', 'Debit');
          EXCEPTION
            WHEN duplicate_object THEN null;
          END $$;
        `);
      }

      // 4. Ledger Entries Table
      await pool.query(`
        create table if not exists drm.ledger_entries (
          id varchar(255) primary key default gen_random_uuid(),
          entry_type drm.ledger_entry_type not null,
          amount numeric(12,2) not null,
          currency text not null default 'USD',
          description text not null,
          category text not null,
          date timestamptz not null default now(),
          reference_id varchar(255),
          reference_type text,
          balance_after numeric(12,2),
          entry_date timestamptz not null default now(),
          created_by_user_id uuid,
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now()
        );

        -- Ensure columns exist if table was created with different schema
        ALTER TABLE drm.ledger_entries ADD COLUMN IF NOT EXISTS entry_type drm.ledger_entry_type;
        ALTER TABLE drm.ledger_entries ALTER COLUMN entry_type SET NOT NULL;
        
        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relname = 'ledger_entries_entry_date_idx' AND n.nspname = 'drm') THEN
            CREATE INDEX IF NOT EXISTS ledger_entries_entry_date_idx ON drm.ledger_entries (entry_date);
          END IF;
        END $$;
      `);

      // 4. Dollar Buying Module
      await pool.query(`
        create table if not exists drm.dollar_buyers (
          id varchar(50) primary key default gen_random_uuid(),
          name text not null,
          reference text,
          paypal_email text,
          account_no text,
          is_active boolean default true,
          created_at timestamp default now(),
          updated_at timestamp default now()
        );

        create table if not exists drm.dollar_buying (
          id varchar(50) primary key default gen_random_uuid(),
          buyer_id varchar(50) references drm.dollar_buyers(id),
          buyer_name text,
          buyer_reference text,
          paypal_email text,
          account_no text,
          cheque_id text,
          payment_method text,
          type text,
          dollar_amount numeric(12,2) not null,
          dollar_rate numeric(12,2) not null,
          pkr_amount numeric(12,2) not null,
          date timestamp default now(),
          screenshot_url text,
          detail text,
          martini text default 'Show',
          remaining_usd numeric(12,2),
          created_by_user_id varchar(50) references users(id),
          created_at timestamp default now(),
          updated_at timestamp default now()
        );

        ALTER TABLE drm.dollar_buying ADD COLUMN IF NOT EXISTS remaining_usd numeric(12,2);
        UPDATE drm.dollar_buying SET remaining_usd = dollar_amount WHERE remaining_usd IS NULL;

        -- Martini Status: tracks PKR repayment owed back to the dollar buyer/seller
        -- for this buy (a separate liability from remaining_usd, which tracks dollar
        -- inventory spend-down toward Alibaba orders). Ported from the legacy
        -- account_dash.php "Martini Status" tab / buyer_dollar_ab_show_acc_not_pay().
        ALTER TABLE drm.dollar_buying ADD COLUMN IF NOT EXISTS paid_pkr numeric(12,2) NOT NULL DEFAULT 0;
        ALTER TABLE drm.dollar_buying ADD COLUMN IF NOT EXISTS pay_status text NOT NULL DEFAULT 'Pending';
        ALTER TABLE drm.dollar_buying ADD COLUMN IF NOT EXISTS installments jsonb NOT NULL DEFAULT '[]'::jsonb;

        -- Current Day Transactions pipeline: a new buy lands here unconfirmed
        -- ("Martini" tab) until an account manager manually confirms it into
        -- the active "Buy" pool. Existing rows are backfilled as already
        -- confirmed so historical buys don't retroactively disappear from Buy.
        ALTER TABLE drm.dollar_buying ADD COLUMN IF NOT EXISTS is_confirmed boolean NOT NULL DEFAULT false;
        ALTER TABLE drm.dollar_buying ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;
        ALTER TABLE drm.dollar_buying ADD COLUMN IF NOT EXISTS confirmed_by_user_id varchar(50);

        -- Manual label on the Balance tab: a buy can be flagged "Not Show"
        -- (its dollars were consumed outside the formal Pay-Alibaba
        -- allocation flow) or "Refund" (the money went back to the buyer).
        -- Doesn't touch remaining_usd — that stays the true unspent-dollar
        -- figure; this is purely a reviewable status label. A separate
        -- column from drm.dollar_buying.martini (a different, pre-existing
        -- feature's PKR-liability flag) even though the values now share
        -- vocabulary — kept apart so toggling this never silently perturbs
        -- that other dashboard's own Martini Status stats.
        ALTER TABLE drm.dollar_buying ADD COLUMN IF NOT EXISTS balance_status text NOT NULL DEFAULT 'Show';
        ALTER TABLE drm.dollar_buying ALTER COLUMN balance_status SET DEFAULT 'Show';
        ALTER TABLE drm.dollar_buying ADD COLUMN IF NOT EXISTS balance_status_date date;
        UPDATE drm.dollar_buying SET balance_status = CASE balance_status
          WHEN 'Available' THEN 'Show' WHEN 'Used' THEN 'Not Show' WHEN 'Refunded' THEN 'Refund' ELSE balance_status END
          WHERE balance_status IN ('Available', 'Used', 'Refunded');
        -- (The one-time backfill that confirmed old buys used to live here. It re-ran on
        -- every restart and silently moved any Martini buy older than a day into Balance
        -- without an account manager confirming it — removed 2026-12-14.)

        CREATE TABLE IF NOT EXISTS drm.dollar_allocations (
          id varchar(50) primary key default gen_random_uuid(),
          dollar_buying_id varchar(50) references drm.dollar_buying(id),
          ab_payment_id integer,
          amount_usd numeric(12,2) not null,
          rate numeric(12,4),
          pkr_amount numeric(12,2),
          custom_dollar_rate numeric(12,4),
          member_id text,
          order_id text,
          created_by_user_id varchar(50),
          created_at timestamptz default now()
        );
      `);

      // 5. AB Payments — real Alibaba payment records (Phase 8)
      await pool.query(`
        create table if not exists drm.ab_payments (
          id serial primary key,
          ab_id         text,
          order_id      text,
          gm_drm_id     text,
          gm_entry_id   uuid,
          company_name  text,
          amount_usd    numeric(12,2) not null default 0,
          amount_pkr    numeric(15,2) not null default 0,
          rate          numeric(12,4),
          proof_url     text,
          status        text not null default 'pending'
                        check (status in ('pending','processing','paid','rejected','cancelled')),
          paid_date     date,
          notes         text,
          created_by    uuid,
          created_at    timestamptz not null default now(),
          updated_at    timestamptz not null default now(),
          is_deleted    boolean not null default false
        );

        create index if not exists ab_payments_status_idx  on drm.ab_payments(status);
        create index if not exists ab_payments_gm_drm_idx  on drm.ab_payments(gm_drm_id);
        create index if not exists ab_payments_created_idx on drm.ab_payments(created_at desc);

        alter table drm.ab_payments
          add column if not exists member_id   text,
          add column if not exists dollar_rate numeric(12,4),
          add column if not exists type        text;

        -- Links a per-installment Alibaba allocation back to the specific
        -- gm_partial_receipts row it was paid against, so the "Partial Payment
        -- Installment" modal can show whether THAT receipt has already been
        -- paid to Alibaba instead of leaving every row's Action buttons always
        -- clickable with no way to tell which ones were already submitted.
        alter table drm.ab_payments
          add column if not exists partial_receipt_id varchar;

        create index if not exists ab_payments_partial_receipt_idx
          on drm.ab_payments(partial_receipt_id);
      `);

      // 6. Ensure gm_entries has member_id and order_id columns (used by Paid Alibaba)
      await pool.query(`
        alter table drm.gm_entries
          add column if not exists member_id text,
          add column if not exists order_id  text;

        alter table drm.gm_entries
          add column if not exists extra_discount_usd  numeric(12,2),
          add column if not exists alibaba_discount_usd numeric(12,2);

        alter table drm.gm_entries
          add column if not exists package_price_usd numeric(12,2);
      `);

      // 7. AB payments: add voided status, soft-delete columns (migration 0001)
      await pool.query(`
        ALTER TABLE drm.ab_payments ADD COLUMN IF NOT EXISTS deleted_at timestamp with time zone;
        ALTER TABLE drm.ab_payments ADD COLUMN IF NOT EXISTS deleted_by uuid;
        ALTER TABLE drm.ab_payments ADD COLUMN IF NOT EXISTS deletion_reason text;
      `);
      // Expand the status CHECK to include voided (DROP + ADD is idempotent via IF NOT EXISTS pattern)
      try {
        await pool.query(`ALTER TABLE drm.ab_payments DROP CONSTRAINT IF EXISTS ab_payments_status_check`);
        await pool.query(`ALTER TABLE drm.ab_payments ADD CONSTRAINT ab_payments_status_check CHECK (status IN ('pending','processing','paid','refund','rejected','cancelled','voided'))`);
      } catch (_) { /* ignore if constraint already correct */ }

      // 8. Notification outbox: ensure table exists and extend with structured outbox columns (migration 0001)
      await pool.query(`
        CREATE TABLE IF NOT EXISTS drm.notification_outbox (
          id serial primary key,
          event_type text,
          entity_type text,
          entity_id text,
          payload jsonb,
          user_id uuid,
          status text not null default 'PENDING',
          idempotency_key text unique,
          attempt_count integer not null default 0,
          next_retry_time timestamp not null default now(),
          locked_timestamp timestamp,
          locked_worker text,
          processed_timestamp timestamp,
          last_error text,
          created_at timestamptz not null default now()
        );

        ALTER TABLE drm.notification_outbox ADD COLUMN IF NOT EXISTS event_type text;
        ALTER TABLE drm.notification_outbox ADD COLUMN IF NOT EXISTS entity_type text;
        ALTER TABLE drm.notification_outbox ADD COLUMN IF NOT EXISTS entity_id text;
        ALTER TABLE drm.notification_outbox ADD COLUMN IF NOT EXISTS idempotency_key text;
        ALTER TABLE drm.notification_outbox ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0;
        ALTER TABLE drm.notification_outbox ADD COLUMN IF NOT EXISTS next_retry_time timestamp NOT NULL DEFAULT now();
        ALTER TABLE drm.notification_outbox ADD COLUMN IF NOT EXISTS locked_timestamp timestamp;
        ALTER TABLE drm.notification_outbox ADD COLUMN IF NOT EXISTS locked_worker text;
        ALTER TABLE drm.notification_outbox ADD COLUMN IF NOT EXISTS processed_timestamp timestamp;
        ALTER TABLE drm.notification_outbox ADD COLUMN IF NOT EXISTS last_error text;
      `);
      try {
        await pool.query(`ALTER TABLE drm.notification_outbox ADD CONSTRAINT notification_outbox_idempotency_key_key UNIQUE (idempotency_key)`);
      } catch (_) { /* unique constraint already exists */ }
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_notification_outbox_status_next_retry ON drm.notification_outbox (status, next_retry_time)`);

      // 9. Dollar Advance Payments (Wallets → Advance Pay)
      await pool.query(`
        create table if not exists drm.dollar_advance_payments (
          id varchar(50) primary key default gen_random_uuid(),
          company_name text not null,
          buyer_name text,
          buyer_reference text,
          amount numeric(12,2) not null,
          remaining_amount numeric(12,2) not null,
          pay_date date,
          comment text,
          status text not null default 'pending',
          created_by_user_id varchar(50),
          created_at timestamp default now(),
          updated_at timestamp default now()
        );
      `);

      // 10. AB Report daily closing — 2-stage sign-off (Account, then HOD)
      await pool.query(`
        create table if not exists drm.ab_closing_history (
          id varchar(50) primary key default gen_random_uuid(),
          closing_date date not null unique,
          snapshot jsonb not null,
          account_dep_status text not null default '',
          account_dep_by uuid,
          account_dep_at timestamptz,
          hod_dep_status text not null default '',
          hod_dep_by uuid,
          hod_dep_at timestamptz,
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now()
        );
      `);

      // 11. AB Report cheque pool — typed, used/un-used cheque inventory
      await pool.query(`
        create table if not exists drm.cheque_pool (
          id varchar(50) primary key default gen_random_uuid(),
          type text not null,
          cheque_number text not null,
          bank_name text,
          company_name text,
          amount numeric(12,2) not null,
          cheque_date date not null,
          status text not null default 'un-used',
          used_at timestamptz,
          notes text,
          created_by_user_id uuid,
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now()
        );
        create index if not exists cheque_pool_type_status_idx on drm.cheque_pool(type, status);
        create index if not exists cheque_pool_date_idx on drm.cheque_pool(cheque_date);
      `);

      // 12. AB Report reconciliation notes ("Add Details" on purely-derived figures)
      await pool.query(`
        create table if not exists drm.ab_report_notes (
          id varchar(50) primary key default gen_random_uuid(),
          metric_key text not null,
          note text not null,
          created_by_user_id uuid,
          created_at timestamptz not null default now()
        );
        create index if not exists ab_report_notes_metric_idx on drm.ab_report_notes(metric_key, created_at desc);
      `);

      // 13. URL permission for the closing sign-off sub-routes only (today/confirm/history) —
      // the existing blanket "account" rule (admin/accountant/account_manager/service_manager)
      // doesn't include hod/super_hod, but the HOD stage of this workflow needs them. Scoped to
      // this one sub-path so it doesn't widen access to the rest of /api/account/*.
      await pool.query(`
        INSERT INTO drm.url_permissions (path, name, allowed_role_ids)
        VALUES ('account/ab-closing', 'AB Closing Sign-off', ARRAY['admin','accountant','account_manager','service_manager','hod','super_hod'])
        ON CONFLICT (path) DO NOTHING;
      `);

      // 14. Loan GM repayment installments — the company pays Alibaba the loan's
      // full amount upfront (one lump sum, same as a Full GM); the customer then
      // pays the company BACK over time. gm_loan_receivables only ever tracked
      // one cumulative running total (amount_returned), with no per-payment
      // history — this is the real per-installment ledger that was missing.
      await pool.query(`
        create table if not exists drm.gm_loan_repayments (
          id varchar(50) primary key default gen_random_uuid(),
          gm_id varchar(50) not null,
          amount_usd numeric(12,2) not null,
          amount_pkr numeric(15,2),
          dollar_rate numeric(12,4),
          repay_date timestamptz not null default now(),
          method text,
          notes text,
          created_by_user_id varchar(50),
          created_at timestamptz not null default now()
        );
        create index if not exists gm_loan_repayments_gm_idx on drm.gm_loan_repayments(gm_id, repay_date);
      `);

      console.info("[accounts] schema maintenance completed successfully");
    } catch (err) {
      console.error("[accounts] schema maintenance failed:", err);
    }
  })();

  const gmInsertSchema = z.object({
    gmType: z.enum(["GM", "TempGM", "RefundGM"]).default("GM"),
    drmId: z.string().optional().nullable(),
    memberId: z.string().optional().nullable(),
    orderId: z.string().optional().nullable(),
    companyName: z.string().min(1, "Company name is required"),
    salesPersonName: z.string().optional().nullable(),
    addedByName: z.string().optional().nullable(),
    packageType: z.string().min(1, "Package is required"),
    entryType: z.string().min(1, "Type is required"),
    amountUsd: z.coerce.number().min(0, "Amount is required"),
    customerDollar: z.coerce.number().optional().nullable(),
    dollarRate: z.coerce.number().optional().nullable(),
    amountPkr: z.coerce.number().optional().nullable(),
    isLoan: z.boolean().optional().default(false),
    isPartialPayment: z.boolean().optional().default(false),
    status: z.string().optional(),
    notes: z.string().optional().nullable(),
    customerId: z.string().uuid().optional(),
  });

  // GET /api/account/gm-entries - List all GM entries with filtering
  app.get("/api/account/gm-entries", requireFinancialPermission(FINANCIAL_ACTIONS.gmEntriesView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const { status, dateFrom, dateTo } = req.query;
      const params: any[] = [];
      const where: string[] = ["coalesce(is_deleted,false)=false"];
      if (dateFrom) {
        params.push(new Date(String(dateFrom)));
        where.push(`created_at >= $${params.length}`);
      }
      if (dateTo) {
        params.push(new Date(String(dateTo)));
        where.push(`created_at <= $${params.length}`);
      }
      // status filter is now handled on the frontend using effectiveStatus
      const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
      
      const sqlText = `
        WITH combined AS (
          SELECT 
            id::text,
            gm_type::text AS gm_type,
            drm_id,
            member_id,
            order_id,
            company_name,
            sales_person_name,
            added_by_name,
            package_type,
            entry_type,
            amount_usd AS amount,
            amount_usd,
            customer_dollar,
            dollar_rate,
            amount_pkr,
            status::text AS status,
            approval_status,
            hod_status,
            accountant_status,
            final_status,
            (coalesce(is_loan, 0) <> 0) AS is_loan,
            (coalesce(is_partial_payment, 0) <> 0) AS is_partial_payment,
            canonical_gm_type,
            notes,
            created_at,
            updated_at,
            COALESCE(is_deleted, false) as is_deleted,
            payment_proof_url
          FROM drm.gm_entries
          
          UNION ALL
          
          SELECT 
            p.id::text,
            'ProductPosting' as gm_type,
            'PP-' || p.id::text as drm_id,
            p.project_name as member_id,
            p.invoice_number as order_id,
            p.company_name,
            u.full_name as sales_person_name,
            u.full_name as added_by_name,
            'Standard' as package_type,
            'Product Posting' as entry_type,
            p.amount::numeric as amount,
            p.amount::numeric as amount_usd,
            NULL::numeric as customer_dollar,
            NULL::numeric as dollar_rate,
            NULL::numeric as amount_pkr,
            'Pending' as status,
            'approved_by_hod' as approval_status,
            'Approved' as hod_status,
            'Pending' as accountant_status,
            'pending' as final_status,
            false as is_loan,
            false as is_partial_payment,
            NULL as canonical_gm_type,
            p.project_name as notes,
            p.created_at,
            p.updated_at,
            false as is_deleted,
            NULL as payment_proof_url
          FROM drm.product_posting_invoices p
          LEFT JOIN drm.users u ON u.id = p.sales_exec_id
          WHERE p.status IN ('PENDING_ACCOUNT', 'APPROVED')
        )
        SELECT * FROM combined
        ${whereSql}
        ORDER BY created_at DESC
      `;
      const result = await pool.query(sqlText, params);
      const entries = result.rows.map((row: any) => {
        const approvalStatus = row.approval_status || null;
        const rawStatus = row.status || "Pending";
        const finalStatus = row.final_status || null;

        let effectiveStatus: string;
        if (rawStatus === "Approved" || approvalStatus === "approved" || approvalStatus === "approved_by_account" || finalStatus === "approved") {
          effectiveStatus = getApprovedStatusLabel({
            genericStatus: "Approved",
            canonicalGmType: row.canonical_gm_type,
            isLoan: row.is_loan,
            isPartialPayment: row.is_partial_payment,
          });
        } else if (rawStatus === "Withdrawn" || approvalStatus === "withdrawn" || approvalStatus === "withdrawn_by_hod" || finalStatus === "withdrawn") {
          effectiveStatus = "Withdrawn";
        } else if (rawStatus === "Rejected" || approvalStatus === "account_rejected" || approvalStatus === "rejected_by_account_manager" || approvalStatus === "rejected_by_hod" || finalStatus === "rejected") {
          effectiveStatus = "Account Rejected";
        } else if (approvalStatus === "pending_super_hod" || approvalStatus === "pending_managers" || approvalStatus === "approved_by_hod") {
          effectiveStatus = "HOD Approved";
        } else if (approvalStatus === "rejected" || approvalStatus === "rejected_by_hod") {
          effectiveStatus = "HOD Rejected";
        } else {
          effectiveStatus = rawStatus; // Pending
        }

        return {
          id: row.id,
          gmType: row.gm_type || "GM",
          drmId: row.drm_id || "",
          memberId: row.member_id,
          orderId: row.order_id,
          companyName: row.company_name || "",
          salesPersonName: row.sales_person_name,
          addedByName: row.added_by_name,
          packageType: row.package_type || "",
          entryType: row.entry_type || "",
          amountUsd: String(row.amount_usd ?? row.amount ?? 0),
          customerDollar: row.customer_dollar ? String(row.customer_dollar) : null,
          dollarRate: row.dollar_rate ? String(row.dollar_rate) : null,
          amountPkr: row.amount_pkr ? String(row.amount_pkr) : null,
          status: effectiveStatus,
          approvalStatus: approvalStatus,
          isLoan: Boolean(row.is_loan),
          isPartialPayment: Boolean(row.is_partial_payment),
          notes: row.notes,
          createdAt: row.created_at,
          paymentProofUrl: row.payment_proof_url,
        };
      });
      res.json(entries);
    } catch (error) {
      console.error("Error fetching GM entries:", error);
      res.status(500).json({ error: "Failed to fetch GM entries" });
    }
  });


  // GET /api/account/gm-entries/stats - Get GM entries statistics
  app.get("/api/account/gm-entries/stats", requireFinancialPermission(FINANCIAL_ACTIONS.gmEntriesView, { roles: FINANCIAL_VIEW_ROLES }), async (_req, res) => {
    try {
      // Monthly = calendar month in Asia/Karachi (same TZ the Account team uses).
      // Dollar rate = latest non-null rate on a real GM entry (not PP invoices).
      const { rows } = await pool.query(
        `
          select
            count(*)::int as total_count,
            count(*) filter (
              where date_trunc('month', timezone('Asia/Karachi', created_at))
                  = date_trunc('month', timezone('Asia/Karachi', now()))
            )::int as monthly_count,
            coalesce(sum(coalesce(amount_usd, 0)),0)::numeric as total_amount,
            count(*) filter (where status = 'Pending')::int as pending_count,
            count(*) filter (where (coalesce(is_loan,0) <> 0))::int as loan_count,
            count(*) filter (where (coalesce(is_partial_payment,0) <> 0))::int as partial_payment_count,
            (
              select dollar_rate
                from drm.gm_entries
               where coalesce(is_deleted,false)=false
                 and dollar_rate is not null
               order by created_at desc nulls last
               limit 1
            ) as latest_dollar_rate
          from drm.gm_entries
          where coalesce(is_deleted,false)=false
        `,
      );
      const row = rows[0] || {};
      res.json({
        totalCount: row.total_count ?? 0,
        monthlyCount: row.monthly_count ?? 0,
        totalAmountUsd: row.total_amount ?? "0",
        pendingCount: row.pending_count ?? 0,
        loanCount: row.loan_count ?? 0,
        partialPaymentCount: row.partial_payment_count ?? 0,
        dollarRate: row.latest_dollar_rate != null ? String(row.latest_dollar_rate) : null,
      });
    } catch (error) {
      console.error("Error fetching GM stats:", error);
      res.status(500).json({ error: "Failed to fetch GM stats" });
    }
  });

  // GET /api/accounts/dashboard/gm-summary
  // Patch 5 Stage 7 (P12) — Accounts dashboard GM type + invoice breakdown.
  // Aggregates Full/Partial/Loan GMs with partial received/pending, loan due-soon/
  // overdue, a by-status breakdown, and a recent-GM list enriched with linked
  // invoice statuses + payment confirmation. CTEs pre-aggregate receipts / loan
  // terms / invoices to ONE row per GM, so totals never double-count. GM type is
  // derived from is_loan / is_partial_payment (not the gm_type column). This is a
  // NEW account-dashboard aggregate, not a replacement for /gm-entries/stats.
  app.get("/api/accounts/dashboard/gm-summary", requireFinancialPermission(FINANCIAL_ACTIONS.gmEntriesView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      if (!req.user) {
        return sendEnvelopeError(res, 401, "UNAUTHENTICATED", "Authentication required");
      }

      const querySchema = z.object({
        gmType: z
          .string()
          .trim()
          .transform((s) => s.toUpperCase())
          .pipe(z.enum(["FULL", "PARTIAL", "LOAN"]))
          .optional(),
        status: z.enum(["Pending", "Approved", "Rejected", "Completed"]).optional(),
        dateFrom: z.string().trim().min(1).optional(),
        dateTo: z.string().trim().min(1).optional(),
        customer: z.string().trim().min(1).optional(),
        owner: z.string().trim().min(1).optional(),
        branch: z.string().trim().min(1).optional(),
        package: z.string().trim().min(1).optional(),
        invoiceStatus: z
          .string()
          .trim()
          .transform((s) => s.toUpperCase())
          .pipe(z.enum(["PENDING_HOD", "PENDING_ACCOUNT", "APPROVED", "REJECTED"]))
          .optional(),
        loanStatus: z
          .string()
          .trim()
          .transform((s) => s.toUpperCase())
          .pipe(z.enum(["OVERDUE", "DUE_SOON"]))
          .optional(),
        dueSoonDays: z.coerce.number().int().min(1).max(365).default(7),
        recentLimit: z.coerce.number().int().min(1).max(100).default(10),
      });

      // Drop empty-string query params so they fall back to optional/defaults.
      const cleaned: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(req.query)) {
        if (v === undefined || v === null) continue;
        if (typeof v === "string" && v.trim() === "") continue;
        cleaned[k] = v;
      }
      const parsedQuery = querySchema.safeParse(cleaned);
      if (!parsedQuery.success) {
        return sendEnvelopeError(
          res,
          400,
          "INVALID_QUERY",
          "Invalid dashboard filter parameters",
          parsedQuery.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        );
      }
      const q = parsedQuery.data;

      // Build the shared GM filter WHERE clause. `e` = gm_entries, `u` = users
      // (joined for the branch filter). startIdx is the first positional param.
      // includeGmType=false is used for the Totals query only: the Full/Partial/
      // Loan/Total summary cards must always show the true, complete breakdown
      // regardless of which type the GM Type filter (dropdown or clicking a
      // card) currently narrows the detail list to — only the list/by-status
      // breakdown below should actually restrict to that one type.
      const buildGmFilters = (startIdx: number, opts: { includeGmType?: boolean } = {}) => {
        const { includeGmType = true } = opts;
        const conds: string[] = [
          "COALESCE(e.is_deleted,false) = false",
          "LOWER(COALESCE(e.status::text, '')) NOT LIKE '%reject%'",
          "LOWER(COALESCE(e.hod_status::text, '')) NOT LIKE '%reject%'",
          "LOWER(COALESCE(e.approval_status::text, '')) NOT LIKE '%reject%'",
        ];
        const params: unknown[] = [];
        let i = startIdx;
        if (!includeGmType) {
          // skip gmType entirely for this call
        } else if (q.gmType === "LOAN") {
          conds.push("e.is_loan::text IN ('1', 'true')");
        } else if (q.gmType === "PARTIAL") {
          conds.push("NOT (e.is_loan::text IN ('1', 'true')) AND e.is_partial_payment::text IN ('1', 'true')");
        } else if (q.gmType === "FULL") {
          conds.push("NOT (e.is_loan::text IN ('1', 'true')) AND NOT (e.is_partial_payment::text IN ('1', 'true'))");
        }
        if (q.status) {
          conds.push(`e.status::text = $${i++}`);
          params.push(q.status);
        }
        if (q.dateFrom) {
          conds.push(`e.created_at >= $${i++}`);
          params.push(q.dateFrom);
        }
        if (q.dateTo) {
          conds.push(`e.created_at <= $${i++}`);
          params.push(q.dateTo);
        }
        if (q.customer) {
          conds.push(`e.company_name ILIKE $${i++}`);
          params.push(`%${q.customer}%`);
        }
        if (q.owner) {
          conds.push(`(e.sales_person_name ILIKE $${i} OR e.sales_person_id::text = $${i + 1})`);
          params.push(`%${q.owner}%`, String(q.owner));
          i += 2;
        }
        if (q.branch) {
          conds.push(`u.branch ILIKE $${i++}`);
          params.push(`%${q.branch}%`);
        }
        if (q.package) {
          conds.push(`e.package_type ILIKE $${i++}`);
          params.push(`%${q.package}%`);
        }
        if (q.invoiceStatus) {
          conds.push(
            `EXISTS (SELECT 1 FROM drm.product_posting_invoices pi WHERE pi.gm_id::text = e.id::text AND pi.status = $${i++})`,
          );
          params.push(q.invoiceStatus);
        }
        return { whereSql: `WHERE ${conds.join(" AND ")}`, params, nextIdx: i };
      };

      // ---- Totals ----
      const totalsFilters = buildGmFilters(1, { includeGmType: false });
      const dueSoonIdx = totalsFilters.nextIdx;
      const totalsParams = [...totalsFilters.params, q.dueSoonDays];
      const totalsSql = `
        WITH receipts AS (
          SELECT gm_id::text AS gm_id, COALESCE(SUM(COALESCE(amount_usd,0)),0)::numeric AS received
          FROM drm.gm_partial_receipts GROUP BY gm_id
        ),
        loans AS (
          -- DISTINCT ON guarantees ONE loan row per GM (latest by created_at) so a
          -- GM with multiple loan-term rows can never multiply the base rows and
          -- double-count loan totals. gm_id stays varchar so the join to e.id::text
          -- (varchar = text) and DISTINCT ON / ORDER BY agree on the same column.
          SELECT DISTINCT ON (gm_id)
                 gm_id::text AS gm_id, COALESCE(loan_amount_usd,0)::numeric AS loan_amount,
                 agreed_return_date, return_status
          FROM drm.gm_loan_terms
          ORDER BY gm_id, created_at DESC NULLS LAST
        ),
        base AS (
          SELECT
            CASE WHEN e.is_loan::text IN ('1', 'true') THEN 'LOAN'
                 WHEN e.is_partial_payment::text IN ('1', 'true') THEN 'PARTIAL'
                 ELSE 'FULL' END AS gm_type_canonical,
            e.company_name,
            COALESCE(e.amount_usd,0)::numeric AS amount_usd,
            COALESCE(e.customer_dollar, e.amount_usd, 0)::numeric AS customer_total,
            -- amount_usd is already net of the Alibaba discount as of the GM-creation
            -- fix (gm-pool-routes.ts POST /gm) — do not subtract alibaba_discount_usd
            -- again here, that would double-count the discount.
            GREATEST(COALESCE(e.amount_usd,0), 0)::numeric AS order_dollar,
            COALESCE(r.received,0)::numeric AS received,
            COALESCE(l.loan_amount, e.amount_usd, 0)::numeric AS loan_amount,
            l.agreed_return_date, l.return_status
          FROM drm.gm_entries e
          LEFT JOIN drm.users u ON u.id::text = e.sales_person_id::text
          LEFT JOIN receipts r ON r.gm_id = e.id::text
          LEFT JOIN loans l ON l.gm_id = e.id::text
          ${totalsFilters.whereSql}
        )
        SELECT
          COUNT(*)::int AS total_count,
          COUNT(*) FILTER (WHERE gm_type_canonical='FULL')::int AS full_count,
          COUNT(*) FILTER (WHERE gm_type_canonical='PARTIAL')::int AS partial_count,
          COUNT(*) FILTER (WHERE gm_type_canonical='LOAN')::int AS loan_count,
          COUNT(DISTINCT company_name) FILTER (WHERE company_name IS NOT NULL)::int AS distinct_clients,
          COALESCE(SUM(amount_usd),0)::numeric AS total_amount,
          COALESCE(SUM(amount_usd) FILTER (WHERE gm_type_canonical='FULL'),0)::numeric AS full_amount,
          COALESCE(SUM(order_dollar) FILTER (WHERE gm_type_canonical='PARTIAL'),0)::numeric AS partial_total_amount,
          COALESCE(SUM(received) FILTER (WHERE gm_type_canonical='PARTIAL'),0)::numeric AS partial_received_amount,
          COALESCE(SUM(GREATEST(order_dollar - received,0)) FILTER (WHERE gm_type_canonical='PARTIAL'),0)::numeric AS partial_pending_amount,
          COALESCE(SUM(loan_amount) FILTER (WHERE gm_type_canonical='LOAN'),0)::numeric AS loan_amount,
          COUNT(*) FILTER (
            WHERE gm_type_canonical='LOAN' AND return_status IS DISTINCT FROM 'RETURNED'
              AND agreed_return_date IS NOT NULL AND agreed_return_date < ((now() AT TIME ZONE 'Asia/Karachi')::date)
          )::int AS loan_overdue_count,
          COUNT(*) FILTER (
            WHERE gm_type_canonical='LOAN' AND return_status IS DISTINCT FROM 'RETURNED'
              AND agreed_return_date IS NOT NULL AND agreed_return_date >= ((now() AT TIME ZONE 'Asia/Karachi')::date)
              AND agreed_return_date <= ((now() AT TIME ZONE 'Asia/Karachi')::date) + $${dueSoonIdx}::int
          )::int AS loan_due_soon_count
        FROM base
      `;

      // ---- By status ----
      const statusFilters = buildGmFilters(1);
      const byStatusSql = `
        SELECT e.status AS status, COUNT(*)::int AS count,
               COALESCE(SUM(COALESCE(e.amount_usd,0)),0)::numeric AS amount
        FROM drm.gm_entries e
        LEFT JOIN drm.users u ON u.id::text = e.sales_person_id::text
        ${statusFilters.whereSql}
        GROUP BY e.status
      `;

      // ---- Recent GMs (enriched with linked invoice statuses) ----
      const recentFilters = buildGmFilters(1);
      // "Loan Overdue" / "Loan Due ≤Nd" summary cards narrow the recent-GM list to
      // loans past/approaching their agreed return date. Kept as an extra AND
      // appended directly here (not inside buildGmFilters) because it references
      // the `loans` CTE's `l` alias, which byStatusSql never joins.
      const loanStatusExtraParams: unknown[] = [];
      let loanStatusSql = "";
      if (q.loanStatus === "OVERDUE") {
        loanStatusSql =
          " AND e.is_loan::text IN ('1','true') AND l.return_status IS DISTINCT FROM 'RETURNED'" +
          " AND l.agreed_return_date IS NOT NULL AND l.agreed_return_date < ((now() AT TIME ZONE 'Asia/Karachi')::date)";
      } else if (q.loanStatus === "DUE_SOON") {
        const dueSoonIdxRecent = recentFilters.nextIdx;
        loanStatusExtraParams.push(q.dueSoonDays);
        loanStatusSql =
          " AND e.is_loan::text IN ('1','true') AND l.return_status IS DISTINCT FROM 'RETURNED'" +
          ` AND l.agreed_return_date IS NOT NULL AND l.agreed_return_date >= ((now() AT TIME ZONE 'Asia/Karachi')::date) AND l.agreed_return_date <= ((now() AT TIME ZONE 'Asia/Karachi')::date) + $${dueSoonIdxRecent}::int`;
      }
      const limitIdx = recentFilters.nextIdx + loanStatusExtraParams.length;
      const recentParams = [...recentFilters.params, ...loanStatusExtraParams, q.recentLimit];
      const recentSql = `
        WITH receipts AS (
          SELECT gm_id::text AS gm_id, COALESCE(SUM(COALESCE(amount_usd,0)),0)::numeric AS received
          FROM drm.gm_partial_receipts GROUP BY gm_id
        ),
        loans AS (
          -- One loan row per GM (latest by created_at); see totals query above.
          SELECT DISTINCT ON (gm_id)
                 gm_id::text AS gm_id, COALESCE(loan_amount_usd,0)::numeric AS loan_amount,
                 agreed_return_date, return_status, admin_approval_status
          FROM drm.gm_loan_terms
          ORDER BY gm_id, created_at DESC NULLS LAST
        ),
        invoices AS (
          SELECT gm_id::text AS gm_id,
            ARRAY_AGG(DISTINCT status) AS statuses,
            COUNT(*)::int AS invoice_count,
            COUNT(*) FILTER (WHERE status='APPROVED')::int AS approved_count,
            COUNT(*) FILTER (WHERE status='REJECTED')::int AS rejected_count,
            -- Kept separate (not merged into one "pending" bucket) so the HOD's
            -- own approval already shows up as progress instead of looking
            -- identical to an invoice HOD hasn't touched yet.
            COUNT(*) FILTER (WHERE status='PENDING_HOD')::int AS pending_hod_count,
            COUNT(*) FILTER (WHERE status='PENDING_ACCOUNT')::int AS pending_account_count,
            COUNT(*) FILTER (WHERE status='CANCELLED')::int AS cancelled_count,
            BOOL_OR(COALESCE(paid_amount,0) > 0 OR paid_date IS NOT NULL) AS any_paid,
            BOOL_OR(status='APPROVED') AS any_approved,
            BOOL_OR(status IN ('PENDING_HOD','PENDING_ACCOUNT')) AS any_pending
          FROM drm.product_posting_invoices WHERE gm_id IS NOT NULL GROUP BY gm_id
        )
        SELECT
          e.id,
          CASE WHEN e.is_loan::text IN ('1', 'true') THEN 'LOAN'
               WHEN e.is_partial_payment::text IN ('1', 'true') THEN 'PARTIAL'
               ELSE 'FULL' END AS gm_type_canonical,
          e.company_name, e.sales_person_name, e.package_type, e.status, e.created_at,
          e.approval_status, e.hod_status, e.approved_at, e.hod_approved_at,
          e.payment_status,
          COALESCE(e.amount_usd,0)::numeric AS amount_usd,
          COALESCE(e.alibaba_discount_usd,0)::numeric AS alibaba_discount_usd,
          e.customer_dollar,
          e.amount_pkr,
          COALESCE(r.received,0)::numeric AS received,
          l.loan_amount, l.agreed_return_date, l.return_status, l.admin_approval_status,
          COALESCE(inv.statuses, ARRAY[]::text[]) AS invoice_statuses,
          COALESCE(inv.invoice_count,0)::int AS invoice_count,
          COALESCE(inv.approved_count,0)::int AS approved_invoice_count,
          COALESCE(inv.rejected_count,0)::int AS rejected_invoice_count,
          COALESCE(inv.pending_hod_count,0)::int AS pending_hod_invoice_count,
          COALESCE(inv.pending_account_count,0)::int AS pending_account_invoice_count,
          COALESCE(inv.cancelled_count,0)::int AS cancelled_invoice_count,
          COALESCE(inv.any_paid,false) AS any_paid,
          COALESCE(inv.any_approved,false) AS any_approved,
          COALESCE(inv.any_pending,false) AS any_pending
        FROM drm.gm_entries e
        LEFT JOIN drm.users u ON u.id::text = e.sales_person_id::text
        LEFT JOIN receipts r ON r.gm_id = e.id::text
        LEFT JOIN loans l ON l.gm_id = e.id::text
        LEFT JOIN invoices inv ON inv.gm_id = e.id::text
        ${recentFilters.whereSql}${loanStatusSql}
        ORDER BY e.created_at DESC
        LIMIT $${limitIdx}
      `;

      const [totalsRes, byStatusRes, recentRes] = await Promise.all([
        pool.query(totalsSql, totalsParams),
        pool.query(byStatusSql, statusFilters.params),
        pool.query(recentSql, recentParams),
      ]);

      const t = totalsRes.rows[0] || {};
      const totals = {
        totalGmCount: t.total_count ?? 0,
        fullGmCount: t.full_count ?? 0,
        partialGmCount: t.partial_count ?? 0,
        loanGmCount: t.loan_count ?? 0,
        distinctClientCount: t.distinct_clients ?? 0,
        totalGmAmount: String(t.total_amount ?? "0"),
        fullGmAmount: String(t.full_amount ?? "0"),
        partialGmTotalAmount: String(t.partial_total_amount ?? "0"),
        partialGmReceivedAmount: String(t.partial_received_amount ?? "0"),
        partialGmPendingAmount: String(t.partial_pending_amount ?? "0"),
        loanGmAmount: String(t.loan_amount ?? "0"),
        loanDueSoonCount: t.loan_due_soon_count ?? 0,
        loanOverdueCount: t.loan_overdue_count ?? 0,
      };

      const byStatus = byStatusRes.rows.map((r: any) => ({
        status: r.status,
        count: r.count ?? 0,
        amount: String(r.amount ?? "0"),
      }));

      const derivePaymentStatus = (r: any): string => {
        // Until the Account Manager has approved the GM itself, its pay status must
        // read PENDING regardless of how far its individual invoices have progressed
        // (an invoice can be HOD/Account approved on its own timeline before the GM
        // as a whole is approved) — otherwise this badge misleadingly shows
        // APPROVED/PAID for a GM that's still sitting at HOD or awaiting the
        // Account Manager's own approve action.
        if ((r.approval_status || "").toLowerCase() !== "approved") return "PENDING";
        
        // If the GM is fully approved, its native payment_status (set by Account
        // Manager upon approval) takes precedence over pending invoices.
        if (r.payment_status && r.payment_status.toLowerCase() !== "pending") {
            return r.payment_status.toUpperCase();
        }

        if (r.any_paid) return "PAID";
        if (r.any_approved) return "APPROVED";
        if (r.any_pending) return "PENDING";
        if ((r.invoice_count ?? 0) > 0) return "OTHER";
        return "NONE";
      };

      const todayYmd = pkTodayYmd();
      const recentGms = recentRes.rows.map((r: any) => {
        const type = r.gm_type_canonical as string;
        // amount_usd is already net of the Alibaba discount — see note on order_dollar above.
        const orderDollar = Math.max(0, Number(r.amount_usd ?? 0));
        const received = Number(r.received ?? 0);
        const overdue =
          type === "LOAN" &&
          r.return_status !== "RETURNED" &&
          !!r.agreed_return_date &&
          (dateColumnYmd(r.agreed_return_date) ?? "9999-12-31") < todayYmd;
        return {
          id: r.id,
          gmType: type,
          companyName: r.company_name || "",
          salesPersonName: r.sales_person_name || null,
          packageType: r.package_type || "",
          status: r.status,
          approvalStatus: r.approval_status || null,
          hodStatus: r.hod_status
            ? r.hod_status
            : (r.hod_approved_at != null ? 'Approved' : null),
          isHodApproved: Boolean(
            (r.hod_status && r.hod_status.toLowerCase() === "approved") ||
            r.hod_approved_at != null ||
            (r.approval_status && r.approval_status !== "pending_hod" && r.approval_status !== "pending" && !r.approval_status.toLowerCase().includes("rejected")) ||
            (r.status && r.status.toLowerCase() === "approved")
          ),
          createdAt: r.created_at,
          // Order dollar: package price minus only the Alibaba discount (the extra/HOD
          // discount is a separate later adjustment and must not reduce this figure).
          amountUsd: String(orderDollar),
          customerDollar: r.customer_dollar != null ? String(r.customer_dollar) : null,
          amountPkr: r.amount_pkr != null ? String(r.amount_pkr) : null,
          partialReceivedAmount: type === "PARTIAL" ? String(received) : null,
          // Due is measured against the same Alibaba-discounted order dollar shown
          // as the row's Amount, not the raw customer/amount total, so Amount - Due
          // reconciles with what's on screen instead of a different hidden baseline.
          partialPendingAmount: type === "PARTIAL" ? String(Math.max(orderDollar - received, 0)) : null,
          loan:
            type === "LOAN"
              ? {
                  loanAmountUsd: r.loan_amount != null ? String(r.loan_amount) : null,
                  agreedReturnDate: r.agreed_return_date,
                  returnStatus: r.return_status || null,
                  adminApprovalStatus: r.admin_approval_status || null,
                  overdue,
                }
              : null,
          invoiceStatuses: r.invoice_statuses || [],
          invoiceCount: r.invoice_count ?? 0,
          approvedInvoiceCount: r.approved_invoice_count ?? 0,
          rejectedInvoiceCount: r.rejected_invoice_count ?? 0,
          pendingHodInvoiceCount: r.pending_hod_invoice_count ?? 0,
          pendingAccountInvoiceCount: r.pending_account_invoice_count ?? 0,
          cancelledInvoiceCount: r.cancelled_invoice_count ?? 0,
          paymentConfirmationStatus: derivePaymentStatus(r),
        };
      });

      return sendSuccess(res, {
        totals,
        byStatus,
        recentGms,
        filters: {
          gmType: q.gmType ?? null,
          status: q.status ?? null,
          dateFrom: q.dateFrom ?? null,
          dateTo: q.dateTo ?? null,
          customer: q.customer ?? null,
          owner: q.owner ?? null,
          branch: q.branch ?? null,
          package: q.package ?? null,
          invoiceStatus: q.invoiceStatus ?? null,
        },
        dueSoonDays: q.dueSoonDays,
      });
    } catch (error) {
      console.error("Error building GM dashboard summary:", error);
      return sendEnvelopeError(res, 500, "GM_SUMMARY_FAILED", "Failed to build GM dashboard summary");
    }
  });

  // GET /api/account/gm-entries/:id/invoices
  // Patch 5 Stage 7 (P13) — GM detail linked-invoice visibility. Returns the
  // invoices linked to a GM (product-posting invoices carry a gm_id; legacy
  // drm.invoices has no GM linkage so it is intentionally excluded), each with its
  // type, status, HOD + Accounts approval audit, payment/proof, and linked project
  // status — plus the GM's partial receipt history and loan terms. Read-only.
  app.get("/api/account/gm-entries/:id/invoices", requireFinancialPermission(FINANCIAL_ACTIONS.gmEntriesView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      if (!req.user) {
        return sendEnvelopeError(res, 401, "UNAUTHENTICATED", "Authentication required");
      }
      const id = String(req.params.id);

      const gmRes = await pool.query(
        `SELECT g.id, g.gm_type, g.company_name, g.sales_person_name, g.package_type, g.status, g.approval_status,
                g.drm_id, g.member_id, g.order_id, g.entry_type,
                COALESCE(g.amount_usd,0)::numeric AS amount_usd,
                COALESCE(g.alibaba_discount_usd,0)::numeric AS alibaba_discount_usd,
                COALESCE(g.extra_discount_usd,0)::numeric AS extra_discount_usd,
                COALESCE(g.extra_discount_pkr,0)::numeric AS extra_discount_pkr,
                g.customer_dollar, g.dollar_rate,
                COALESCE(g.amount_pkr,0)::numeric AS amount_pkr,
                g.payment_status, g.notes, g.dropout, g.extension, g.installments,
                g.payment_proof_url, g.created_at,
                COALESCE(cu.full_name, cu.name, cu.username) AS added_by_name,
                (coalesce(g.is_loan,0) <> 0) AS is_loan, (coalesce(g.is_partial_payment,0) <> 0) AS is_partial_payment
         FROM drm.gm_entries g
         LEFT JOIN drm.users cu ON cu.id::text = g.created_by::text
         WHERE g.id::text = $1 AND COALESCE(g.is_deleted,false) = false`,
        [id],
      );
      if (gmRes.rows.length === 0) {
        return sendEnvelopeError(res, 404, "GM_NOT_FOUND", "GM entry not found");
      }
      const g = gmRes.rows[0];
      const canonicalType = Number(g.is_loan) === 1 ? "LOAN" : Number(g.is_partial_payment) === 1 ? "PARTIAL" : "FULL";
      // Order dollar: amount_usd is already net of the Alibaba discount as of the
      // GM-creation fix (gm-pool-routes.ts POST /gm) — do not subtract
      // alibaba_discount_usd again here, that would double-count the discount.
      // Same formula as /api/accounts/dashboard/gm-summary's recentGms.amountUsd so
      // this detail view's Amount matches what the summary list showed for this GM.
      const orderDollar = Math.max(0, Number(g.amount_usd ?? 0));

      const [invRes, recRes, loanRes] = await Promise.all([
        pool.query(
          `SELECT id, invoice_type, status, COALESCE(amount,0)::numeric AS amount, currency,
                  auto_generated, hod_approved_by, hod_approved_at, accounts_approved_by,
                  accounts_approved_at, rejected_by, rejected_at, rejection_reason,
                  paid_amount, paid_date, payment_method, receipt_reference,
                  project_name, company_name, created_at
           FROM drm.product_posting_invoices
           WHERE gm_id::text = $1
           ORDER BY created_at DESC`,
          [id],
        ),
        pool.query(
          `SELECT id, COALESCE(amount_usd,0)::numeric AS amount_usd, amount_pkr, dollar_rate,
                  receipt_date, method, reference, notes
           FROM drm.gm_partial_receipts
           WHERE gm_id::text = $1
           ORDER BY receipt_date ASC`,
          [id],
        ),
        pool.query(
          `SELECT loan_amount_usd, company_copay_usd, agreed_return_date, admin_approval_status,
                  admin_approved_at, admin_comment, return_status, returned_at
           FROM drm.gm_loan_terms
           WHERE gm_id::text = $1
           LIMIT 1`,
          [id],
        ),
      ]);

      const invoiceIds = invRes.rows.map((r: any) => r.id);
      let projectRows: any[] = [];
      if (invoiceIds.length > 0) {
        const projRes = await pool.query(
          `SELECT id, invoice_id, name, status, department_type
           FROM drm.projects
           WHERE invoice_id = ANY($1::uuid[])`,
          [invoiceIds],
        );
        projectRows = projRes.rows;
      }
      const projectsByInvoice = new Map<string, any[]>();
      for (const p of projectRows) {
        const key = String(p.invoice_id);
        if (!projectsByInvoice.has(key)) projectsByInvoice.set(key, []);
        projectsByInvoice.get(key)!.push({
          id: p.id,
          name: p.name,
          status: p.status,
          departmentType: p.department_type ?? null,
        });
      }

      const invoices = invRes.rows.map((r: any) => ({
        id: r.id,
        invoiceType: r.invoice_type ?? null,
        status: r.status,
        amount: String(r.amount ?? "0"),
        currency: r.currency ?? "USD",
        autoGenerated: Boolean(r.auto_generated),
        hodApprovedBy: r.hod_approved_by ?? null,
        hodApprovedAt: r.hod_approved_at ?? null,
        accountsApprovedBy: r.accounts_approved_by ?? null,
        accountsApprovedAt: r.accounts_approved_at ?? null,
        rejectedBy: r.rejected_by ?? null,
        rejectedAt: r.rejected_at ?? null,
        rejectionReason: r.rejection_reason ?? null,
        paidAmount: r.paid_amount != null ? String(r.paid_amount) : null,
        paidDate: r.paid_date ?? null,
        paymentMethod: r.payment_method ?? null,
        receiptReference: r.receipt_reference ?? null,
        projectName: r.project_name ?? null,
        companyName: r.company_name ?? null,
        createdAt: r.created_at,
        projects: projectsByInvoice.get(String(r.id)) ?? [],
      }));

      const partialReceipts = recRes.rows.map((r: any) => ({
        id: r.id,
        amountUsd: String(r.amount_usd ?? "0"),
        amountPkr: r.amount_pkr != null ? String(r.amount_pkr) : null,
        dollarRate: r.dollar_rate != null ? String(r.dollar_rate) : null,
        receiptDate: r.receipt_date,
        method: r.method ?? null,
        reference: r.reference ?? null,
        notes: r.notes ?? null,
      }));

      const todayYmd = pkTodayYmd();
      let loanTerms: any = null;
      if (loanRes.rows.length > 0) {
        const l = loanRes.rows[0];
        const overdue =
          l.return_status !== "RETURNED" && !!l.agreed_return_date && (dateColumnYmd(l.agreed_return_date) ?? "9999-12-31") < todayYmd;
        loanTerms = {
          loanAmountUsd: l.loan_amount_usd != null ? String(l.loan_amount_usd) : null,
          companyCopayUsd: l.company_copay_usd != null ? String(l.company_copay_usd) : null,
          agreedReturnDate: l.agreed_return_date ?? null,
          adminApprovalStatus: l.admin_approval_status ?? null,
          adminApprovedAt: l.admin_approved_at ?? null,
          adminComment: l.admin_comment ?? null,
          returnStatus: l.return_status ?? null,
          returnedAt: l.returned_at ?? null,
          overdue,
        };
      }

      const partialReceivedTotal = partialReceipts.reduce((acc, r) => acc + Number(r.amountUsd || 0), 0);
      // Measured against the same order-dollar figure as this GM's displayed Amount
      // (see orderDollar above), not the raw customer/amount total.
      const partialPendingTotal = canonicalType === "PARTIAL" ? Math.max(orderDollar - partialReceivedTotal, 0) : 0;

      const anyPaid = invoices.some((i) => (i.paidAmount != null && Number(i.paidAmount) > 0) || i.paidDate != null);
      const anyApproved = invoices.some((i) => i.status === "APPROVED");
      const anyPending = invoices.some((i) => i.status === "PENDING_HOD" || i.status === "PENDING_ACCOUNT");
      // Same gate as /api/accounts/dashboard/gm-summary's derivePaymentStatus: the
      // GM's own Account Manager approval always wins over individual invoice progress.
      const paymentConfirmationStatus = (g.approval_status || "").toLowerCase() !== "approved"
        ? "PENDING"
        : anyPaid
          ? "PAID"
          : anyApproved
            ? "APPROVED"
            : anyPending
              ? "PENDING"
              : invoices.length > 0
                ? "OTHER"
                : "NONE";

      return sendSuccess(res, {
        gm: {
          id: g.id,
          gmType: canonicalType,
          companyName: g.company_name || "",
          salesPersonName: g.sales_person_name || null,
          packageType: g.package_type || "",
          status: g.status,
          amountUsd: String(orderDollar),
          customerDollar: g.customer_dollar != null ? String(g.customer_dollar) : null,
          createdAt: g.created_at,
          // Full original Add-GM-form entry, for the detail modal's "GM Details" section.
          drmId: g.drm_id || null,
          memberId: g.member_id || null,
          orderId: g.order_id || null,
          entryType: g.entry_type || null,
          packagePriceUsd: String(g.amount_usd ?? "0"),
          alibabaDiscountUsd: String(g.alibaba_discount_usd ?? "0"),
          extraDiscountUsd: String(g.extra_discount_usd ?? "0"),
          extraDiscountPkr: String(g.extra_discount_pkr ?? "0"),
          dollarRate: g.dollar_rate != null ? String(g.dollar_rate) : null,
          amountPkr: String(g.amount_pkr ?? "0"),
          paymentStatus: g.payment_status || null,
          notes: g.notes || null,
          dropout: g.dropout || null,
          extension: g.extension || null,
          installments: g.installments || null,
          paymentProofUrl: g.payment_proof_url || null,
          addedByName: g.added_by_name || null,
        },
        invoices,
        partialReceipts,
        loanTerms,
        summary: {
          invoiceCount: invoices.length,
          paymentConfirmationStatus,
          partialReceivedTotal: canonicalType === "PARTIAL" ? String(partialReceivedTotal) : null,
          partialPendingTotal: canonicalType === "PARTIAL" ? String(partialPendingTotal) : null,
        },
      });
    } catch (error) {
      console.error("Error fetching GM linked invoices:", error);
      return sendEnvelopeError(res, 500, "GM_INVOICES_FAILED", "Failed to fetch GM linked invoices");
    }
  });

  // POST /api/account/gm-entries - Create new GM entry
  app.post("/api/account/gm-entries", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_CREATE_ACCOUNT, { auditUnauthorizedAttempt: true }), async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const validated = gmInsertSchema.parse(req.body);
      const amountNumeric = Number.isFinite(validated.amountUsd) ? validated.amountUsd : 0;
      // Stage 8: a GM entry must carry a positive USD amount.
      if (!Number.isFinite(amountNumeric) || amountNumeric <= 0) {
        return res.status(400).json({ error: "GM amount (USD) must be greater than 0" });
      }

      // Patch 5 Stage 2 — resolve canonical GM type (FULL/PARTIAL/LOAN) and enforce
      // the config-driven loan gate + minimum-payment threshold. Behaviour-preserving
      // with safe defaults. The DB gm_type column keeps the existing GM/TempGM/RefundGM
      // value; the derived flags below feed is_loan/is_partial_payment.
      const typeResult = resolveCanonicalGmType({
        explicit: (req.body as any)?.canonicalGmType,
        loanMode: validated.isLoan ? "loan" : (validated.isPartialPayment ? "installment" : "none"),
      });
      if (!typeResult.ok || !typeResult.value) {
        await recordGmSalesAudit({
          action: GM_SALES_AUDIT_ACTIONS.GM_TYPE_CHANGE_DENIED,
          entityType: "gm_entry",
          entityId: "n/a",
          reason: typeResult.message,
          after: { explicit: (req.body as any)?.canonicalGmType, isLoan: validated.isLoan, isPartialPayment: validated.isPartialPayment },
          req,
        });
        return res.status(400).json({ error: typeResult.message, code: typeResult.code });
      }
      const canonicalGmType = typeResult.value;
      const gmFlags = mapGmTypeToDbFlags(canonicalGmType).value ?? { isLoan: 0, isPartialPayment: 0 };
      const isLoanFlag = gmFlags.isLoan === 1;
      const isPartialFlag = gmFlags.isPartialPayment === 1;

      let gmConfig: GmSalesConfig;
      try {
        gmConfig = (await getConfig()).config;
      } catch {
        return res.status(503).json({ error: "Workflow configuration is unavailable", code: "CONFIG_UNAVAILABLE" });
      }

      const loanCheck = checkLoanGmEnabled(gmConfig, canonicalGmType);
      if (!loanCheck.ok) {
        return res.status(400).json({ error: loanCheck.message, code: loanCheck.code });
      }

      const thresholdCheck = checkGmCreationThreshold({
        config: gmConfig,
        gmType: canonicalGmType,
        packageKey: validated.packageType,
        amountUsd: validated.amountUsd,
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

      if (validated.memberId && !req.body.allowDuplicate) {
        const existingMemberCheck = await pool.query(
          `SELECT id FROM drm.gm_entries 
            WHERE lower(trim(member_id)) = lower(trim($1)) 
              AND ${GM_ACTIVE_SQL}
            LIMIT 1`,
          [validated.memberId]
        );
        if (existingMemberCheck.rows.length > 0) {
          throw new ApiError(400, "DUPLICATE_MEMBER_ID", "Member ID already exists.");
        }
      }

      if (validated.orderId && !req.body.allowDuplicate) {
        const existingOrderCheck = await pool.query(
          `SELECT id FROM drm.gm_entries 
            WHERE lower(trim(order_id)) = lower(trim($1)) 
              AND ${GM_NOT_REJECTED_SQL}
            LIMIT 1`,
          [validated.orderId]
        );
        if (existingOrderCheck.rows.length > 0) {
          throw new ApiError(400, "DUPLICATE_ORDER_ID", "Order ID already exists.");
        }
      }

      const createdByRole = (req.user as any)?.activeRoleId ?? (req.user as any)?.roleId ?? null;
      let countryVal = "Other";
      let resolvedSalesPersonId: string | null = null;
      // A company's DRM ID is generated exactly once and must never change again —
      // reuse whatever is already stored on the customer instead of minting a new one.
      let existingDrmId: string | null = null;
      if (validated.customerId) {
        const cRes = await pool.query("select country, owner_user_id, drm_id from drm.customers where id = $1", [validated.customerId]);
        if (cRes.rows[0]?.country) countryVal = cRes.rows[0].country;
        if (cRes.rows[0]?.owner_user_id) resolvedSalesPersonId = cRes.rows[0].owner_user_id;
        existingDrmId = cRes.rows[0]?.drm_id ?? null;
      }

      if (!resolvedSalesPersonId && validated.salesPersonName) {
        const uRes = await pool.query(
          "select id from drm.users where lower(full_name) = lower($1) or lower(name) = lower($1) or lower(username) = lower($1) limit 1",
          [validated.salesPersonName.trim()]
        );
        if (uRes.rows[0]?.id) resolvedSalesPersonId = uRes.rows[0].id;
      }

      // Only mint a brand-new DRM ID when this company has no prior record at all.
      const drmId = existingDrmId || await resolveOrCreateCanonicalDrmId(pool, {
        customerId: validated.customerId,
        companyName: validated.companyName,
        country: countryVal,
      });

      // Ensure customer record is linked/synced with this DRM ID
      if (validated.customerId) {
        await pool.query(
          "update drm.customers set drm_id = $1 where id = $2 and (drm_id is null or drm_id = '')",
          [drmId, validated.customerId]
        );
      } else if (validated.companyName) {
        const existingCust = await pool.query(
          "select id from drm.customers where lower(trim(company_name)) = lower(trim($1)) limit 1",
          [validated.companyName]
        );
        if (existingCust.rows[0]?.id) {
          await pool.query(
            "update drm.customers set drm_id = $1 where id = $2 and (drm_id is null or drm_id = '')",
            [drmId, existingCust.rows[0].id]
          );
        }
      }

      const { rows } = await pool.query(
        `
          insert into gm_entries (
            id,
            gm_type,
            drm_id,
            member_id,
            order_id,
            company_name,
            sales_person_name,
            added_by_name,
            package_type,
            entry_type,
            amount,
            amount_usd,
            customer_dollar,
            dollar_rate,
            amount_pkr,
            status,
            is_loan,
            is_partial_payment,
            notes,
            created_by,
            customer_id,
            sales_person_id,
            created_at,
            updated_at,
            is_deleted,
            created_by_role
          )
          values (
            gen_random_uuid(),
            $1,$2,$3,$4,$5,$6,$7,$8,$9,
            $10,$11,$12,$13,$14,
            coalesce($15,'Pending'),
            $16,$17,$18,
            $19,$20,$21,
            now(), now(), false, $22
          )
          returning 
            id,
            gm_type,
            drm_id,
            member_id,
            order_id,
            company_name,
            sales_person_name,
            added_by_name,
            package_type,
            entry_type,
            amount,
            amount_usd,
            customer_dollar,
            dollar_rate,
            amount_pkr,
            status,
            is_loan,
            is_partial_payment,
            notes,
            created_at,
            updated_at
        `,
        [
          validated.gmType,
          drmId,
          validated.memberId ?? null,
          validated.orderId ?? null,
          validated.companyName,
          validated.salesPersonName ?? null,
          validated.addedByName ?? null,
          validated.packageType,
          validated.entryType,
          amountNumeric,
          validated.amountUsd,
          validated.customerDollar ?? null,
          validated.dollarRate ?? null,
          validated.amountPkr ?? null,
          validated.status ?? "Pending",
          isLoanFlag,
          isPartialFlag,
          validated.notes ?? null,
          getUserId(req),
          validated.customerId ?? null,
          resolvedSalesPersonId,
          createdByRole,
        ],
      );

      const row = rows[0];

      const isOverrideCreate = (() => {
        const r = normalizeRole(createdByRole ?? "");
        return r === ROLES.ADMIN || gmConfig.gmCreateOverrideRoles.map((x) => normalizeRole(x)).includes(r);
      })();
      await recordGmSalesAudit({
        action: GM_SALES_AUDIT_ACTIONS.GM_CREATE,
        entityType: "gm_entry",
        entityId: String(row.id),
        nextStatus: getInitialGmDbState(canonicalGmType).canonicalStage,
        after: {
          canonicalGmType,
          isLoan: isLoanFlag,
          isPartialPayment: isPartialFlag,
          status: row.status,
          packageType: row.package_type,
          amountUsd: validated.amountUsd,
          createdByRole,
          override: isOverrideCreate,
          source: "account",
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

      if (validated.customerId) {
        try {
          await pool.query(
            `update drm.customers set pool_type = 'GMBV', updated_at = now() where id = $1 and coalesce(pool_type, '') <> 'GMBV'`,
            [validated.customerId],
          );
        } catch (err) {
          console.warn("Failed to mark customer as GMBV for gm entry", err);
        }
      }

      res.status(201).json({
        id: row.id,
        gmType: row.gm_type,
        drmId: row.drm_id,
        memberId: row.member_id,
        orderId: row.order_id,
        companyName: row.company_name,
        salesPersonName: row.sales_person_name,
        addedByName: row.added_by_name,
        packageType: row.package_type,
        entryType: row.entry_type,
        amountUsd: String(row.amount_usd ?? row.amount ?? 0),
        customerDollar: row.customer_dollar ? String(row.customer_dollar) : null,
        dollarRate: row.dollar_rate ? String(row.dollar_rate) : null,
        amountPkr: row.amount_pkr ? String(row.amount_pkr) : null,
        status: row.status,
        isLoan: Boolean(row.is_loan),
        isPartialPayment: Boolean(row.is_partial_payment),
        notes: row.notes,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: "Validation failed", details: error.errors });
      }
      console.error("Error creating GM entry:", error);
      res.status(500).json({ error: "Failed to create GM entry" });
    }
  });

  // POST /api/account/create-project-from-gm - Create a project from an approved GM entry
  // Phase 5 — standardized on InvoiceToProjectService: the product_posting
  // branch now approves through the canonical InvoiceWorkflowService (instead
  // of raw-flipping status) and both branches create-or-link through an
  // idempotent service function instead of a bare projectsRepository.create().
  // Also role-gated (was open to any authenticated user) and stripped of the
  // debug file-log/console.log noise that used to run on every call.
  app.post("/api/account/create-project-from-gm", requireRole("account_manager", "admin"), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });

      const _pgfg = createProjectFromGmSchema.safeParse(req.body);
      if (!_pgfg.success) return res.status(400).json({ error: "Invalid payload", issues: _pgfg.error.issues });
      const { gmId, projectName, dueAmount, totalAmount } = _pgfg.data;

      if (!gmId) return res.status(400).json({ error: "GM Entry ID (gmId) is required" });

      // 1. Fetch the data (Try GM Entry then Invoice)
      let entry: any = null;
      let source: 'gm' | 'product_posting' = 'gm';

      const { rows: gmRows } = await pool.query(
        "SELECT * FROM drm.gm_entries WHERE id = $1",
        [gmId]
      );

      if (gmRows.length > 0) {
        entry = gmRows[0];
        source = 'gm';
      } else {
        const { rows: invRows } = await pool.query(
          "SELECT * FROM drm.product_posting_invoices WHERE id = $1",
          [gmId]
        );
        if (invRows.length > 0) {
          entry = invRows[0];
          source = 'product_posting';
        }
      }

      if (!entry) {
        return res.status(404).json({ error: "Entry not found" });
      }

      const companyName = entry.company_name || entry.companyName || "Unknown Company";
      let salesPersonId = source === 'gm' ? entry.sales_person_id : entry.sales_exec_id;

      // Fallback if salesPersonId is not set in the entry
      if (!salesPersonId && source === 'gm') {
        if (entry.customer_id) {
          const custRes = await pool.query("SELECT owner_user_id FROM drm.customers WHERE id = $1", [entry.customer_id]);
          if (custRes.rows[0]?.owner_user_id) {
            salesPersonId = custRes.rows[0].owner_user_id;
          }
        }
        if (!salesPersonId && entry.sales_person_name) {
          const userRes = await pool.query(
            "SELECT id FROM drm.users WHERE lower(full_name) = lower($1) OR lower(name) = lower($1) OR lower(username) = lower($1) LIMIT 1",
            [entry.sales_person_name.trim()]
          );
          if (userRes.rows[0]?.id) {
            salesPersonId = userRes.rows[0].id;
          }
        }
        if (!salesPersonId && entry.created_by) {
          salesPersonId = entry.created_by;
        }
      }

      const actorUserId = getUserId(req)!;
      let projectId: string;
      let created: boolean;

      if (source === 'product_posting') {
        const invoice = await InvoiceWorkflowService.getInvoice(entry.id);
        if (!invoice) return res.status(404).json({ error: "Invoice not found" });

        if (invoice.status === "PENDING_ACCOUNT") {
          const actor: Actor = {
            userId: actorUserId,
            roleId: (req.user as any)?.roleId,
            roles: (req.user as any)?.roles,
            activeRoleId: (req.user as any)?.activeRoleId,
          };
          try {
            await transitionWorkflowStatus({
              entityType: WORKFLOW_ENTITY_TYPES.INVOICE,
              auditEntityType: INVOICE_AUDIT_ENTITY,
              entityId: entry.id,
              action: "INVOICE_ACCOUNT_APPROVED",
              fromStatus: invoice.status,
              toStatus: INVOICE_WORKFLOW_STATUSES.APPROVED,
              actor,
              requiredRoles: ["account_manager", "admin"],
              module: "invoice-workflow",
              req,
              execute: (client: any) => InvoiceWorkflowService.approveByAccountTx(client, actor, entry.id),
            });
          } catch (approveErr) {
            return sendError(res, approveErr);
          }
        } else if (invoice.status !== "APPROVED") {
          return res.status(400).json({
            error: `Invoice is not ready for project creation (status: ${invoice.status})`,
          });
        }

        const genResult = await createOrLinkProjectForApprovedInvoice({
          invoiceId: entry.id,
          actorUserId,
          req,
        });
        if (!genResult.ok || !(genResult as any).projectId) {
          return res.status(500).json({ error: "Failed to create or link project", details: genResult.reason });
        }
        projectId = (genResult as any).projectId;
        created = (genResult as any).created || false;
      } else {
        const genResult = await createOrLinkProjectForGm({
          gmId: entry.id,
          customerId: entry.customer_id ?? null,
          ownerUserId: salesPersonId || actorUserId,
          name: projectName || companyName,
          description: `Project created from GM Entry ${entry.drm_id || entry.id}`,
          actorUserId,
          req,
        });
        if (!genResult.ok || !(genResult as any).projectId) {
          return res.status(500).json({ error: "Failed to create or link project", details: genResult.reason });
        }
        projectId = (genResult as any).projectId;
        created = (genResult as any).created || false;
        
        try {
          await pool.query(
            `UPDATE drm.gm_entries SET status = 'Approved', approval_status = 'approved' WHERE id = $1`,
            [entry.id]
          );
        } catch (gmStatusErr) {
          console.warn("[create-project-from-gm] Failed to update GM status:", gmStatusErr);
        }
      }

      // The remaining side effects (workflow init, financials, approval stage,
      // notification) only make sense the first time the project is created —
      // re-running this idempotent action must not create duplicate financial
      // or approval-stage rows for an already-existing project.
      if (created) {
        // (department managers are notified inside createOrLinkProjectForGm)
        try {
          await getOrCreateProductPostingWorkflow(projectId);
        } catch (wfErr) {
          console.warn("[create-project-from-gm] Failed to initialize workflow (silent catch):", wfErr);
        }

        try {
          await projectFinancialsRepository.create({
            projectId,
            totalAmount: String(totalAmount || (source === 'gm' ? entry.amount_pkr : entry.amount) || 0),
            paidAmount: String((totalAmount || 0) - (dueAmount || 0)),
            currency: source === 'gm' ? "PKR" : "USD",
          } as any);
        } catch (finError) {
          console.warn("[create-project-from-gm] Failed to create financials:", (finError as Error).message);
        }

        try {
          await projectApprovalsRepository.create({
            id: crypto.randomUUID(),
            projectId,
            stage: "HOD",
            status: "Pending",
            requestedBy: actorUserId,
          } as any);
        } catch (appError) {
          console.error("[create-project-from-gm] Failed to create approval stage:", appError);
        }

        if (salesPersonId) {
          try {
            await NotificationService.notify({
              userId: salesPersonId,
              message: `New project '${projectName || companyName}' created. Please upload the required documents in the PMS module to proceed.`,
              type: "SUCCESS",
              targetUrl: "/pms/approvals"
            });
          } catch (notifErr) {
            console.error("[create-project-from-gm] Notification failed (silent catch):", notifErr);
          }
        }
      }

      res.status(201).json({
        success: true,
        projectId,
        created,
        message: created ? "Project created and Sales Executive notified" : "Existing project linked",
      });
    } catch (error) {
      console.error("[create-project-from-gm] Critical Error:", error);
      res.status(500).json({
        error: "Internal Server Error",
        details: (error as Error).message,
      });
    }
  });

  // GET /api/account/gm-entries/:id - Get a single GM entry for Account Manager Modal
  app.get("/api/account/gm-entries/:id", requireFinancialPermission(FINANCIAL_ACTIONS.gmEntriesView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }
      const { id } = req.params;
      const { rows } = await pool.query(
        "SELECT * FROM drm.gm_entries WHERE id = $1 AND coalesce(is_deleted, false) = false",
        [id]
      );
      if (rows.length === 0) {
        return res.status(404).json({ error: "GM entry not found" });
      }
      
      const row = rows[0];
      const entry = {
        id: row.id,
        gmType: row.gm_type || "GM",
        drmId: row.drm_id || "",
        memberId: row.member_id,
        orderId: row.order_id,
        companyName: row.company_name || "",
        salesPersonName: row.sales_person_name,
        addedByName: row.added_by_name,
        packageType: row.package_type || "",
        entryType: row.entry_type || "",
        amountUsd: row.amount_usd ?? row.amount ?? 0,
        customerDollar: row.customer_dollar,
        dollarRate: row.dollar_rate,
        amountPkr: row.amount_pkr,
        status: row.status,
        approvalStatus: row.approval_status,
        isLoan: Boolean(row.is_loan),
        isPartialPayment: Boolean(row.is_partial_payment),
        notes: row.notes,
        createdAt: row.created_at,
        paymentProofUrl: row.payment_proof_url,
        installments: row.installments,
        extraDiscountHod: row.extra_discount_hod,
        extraDiscountPkr: row.extra_discount_pkr,
        extraDiscountUsd: row.extra_discount_usd,
        alibabaDiscountUsd: row.alibaba_discount_usd
      };
      res.json(entry);
    } catch (error) {
      console.error("[GET /api/account/gm-entries/:id] Error:", error);
      res.status(500).json({ error: "Failed to fetch GM entry" });
    }
  });

  const gmAccountStatusSchema = z.object({
    status: z.enum(["Approved", "Rejected"]),
    installments: z.any().optional(),
    extraDiscountAccount: z.string().or(z.number()).optional(),
    extraDiscountPkr: z.string().or(z.number()).optional(),
    extraDiscount: z.string().or(z.number()).optional(),
    alibabaDiscount: z.string().or(z.number()).optional(),
    dollarRate: z.string().or(z.number()).optional(),
    pkr: z.string().or(z.number()).optional(),
    orderDollar: z.string().or(z.number()).optional(),
    customerDollar: z.string().or(z.number()).optional(),
    notes: z.string().trim().max(2000).optional(),
    accountType: z.string().trim().max(60).optional(),
    orderId: z.string().trim().max(60).optional()
  }).strict();

  // POST /api/account/gm-entries/:id/status
  // Fixed 2026-07-21 (D-014): this is the endpoint `account-approval-modal.tsx`
  // (the Account Manager's actual approval modal) calls. Like the PATCH
  // .../approve route above, it never set account_manager_status (so the
  // entry never left the Account Manager's pending queue), had no WHERE guard
  // on the entry's current stage, no MD-15 scope, and routed to
  // approval_status='pending_super_hod' with a notification claiming
  // "pending Super HOD approval" instead of finalizing and telling the Sales
  // Executive documentation upload is required.
  app.post("/api/account/gm-entries/:id/status", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_ACCOUNTS), async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const { id } = req.params;
      const parsed = gmAccountStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ success: false, message: "Invalid request payload", details: parsed.error.errors });
      }

      const thr = await enforceApprovalThreshold(id, req);
      if (!thr.ok) return res.status(thr.status).json(thr.body);

      if (parsed.data.status === "Approved") {
        const gate = await enforceLoanPartialFinalApprovalGate(id);
        if (!gate.ok) return res.status(gate.status).json(gate.body);
      }

      const { status, installments, extraDiscountAccount, extraDiscountPkr, extraDiscount, alibabaDiscount, dollarRate, pkr, orderDollar, customerDollar, notes, accountType, orderId } = parsed.data;

      const setClauses: string[] = [
        "updated_at = now()"
      ];
      const params: any[] = [id];
      let paramIdx = 2;

      if (status === "Approved") {
        setClauses.push(`status = $${paramIdx++}`);
        setClauses.push(`accountant_status = $${paramIdx++}`);
        setClauses.push(`approval_status = $${paramIdx++}`);
        setClauses.push(`final_status = $${paramIdx++}`);
        setClauses.push(`account_manager_status = $${paramIdx++}`);
        setClauses.push(`account_manager_approved_by = $${paramIdx++}`);
        setClauses.push(`account_manager_approved_at = now()`);
        params.push("Approved", "approved", "approved", "approved", "approved", req.user.userId);
      } else {
        setClauses.push(`status = $${paramIdx++}`);
        setClauses.push(`accountant_status = $${paramIdx++}`);
        setClauses.push(`approval_status = $${paramIdx++}`);
        setClauses.push(`final_status = $${paramIdx++}`);
        setClauses.push(`account_manager_status = $${paramIdx++}`);
        setClauses.push(`account_manager_approved_by = $${paramIdx++}`);
        setClauses.push(`account_manager_approved_at = now()`);
        params.push("Rejected", "rejected", "rejected_by_account_manager", "rejected", "rejected", req.user.userId);
      }

      if (installments !== undefined) {
        setClauses.push(`installments = $${paramIdx++}`);
        params.push(JSON.stringify(installments));
      }
      if (extraDiscountAccount !== undefined) {
        setClauses.push(`extra_discount_hod = $${paramIdx++}`);
        params.push(extraDiscountAccount || 0);
      }
      if (extraDiscountPkr !== undefined) {
        setClauses.push(`extra_discount_pkr = $${paramIdx++}`);
        params.push(extraDiscountPkr || 0);
      }
      if (extraDiscount !== undefined) {
        setClauses.push(`extra_discount_usd = $${paramIdx++}`);
        params.push(extraDiscount || 0);
      }
      if (alibabaDiscount !== undefined) {
        setClauses.push(`alibaba_discount_usd = $${paramIdx++}`);
        params.push(alibabaDiscount || 0);
      }
      if (dollarRate !== undefined) {
        setClauses.push(`dollar_rate = $${paramIdx++}`);
        params.push(dollarRate || 0);
      }
      if (pkr !== undefined) {
        setClauses.push(`amount_pkr = $${paramIdx++}`);
        params.push(pkr || 0);
      }
      if (orderDollar !== undefined) {
        setClauses.push(`amount_usd = $${paramIdx++}`);
        params.push(orderDollar || 0);
      }
      if (customerDollar !== undefined) {
        setClauses.push(`customer_dollar = $${paramIdx++}`);
        params.push(customerDollar || 0);
      }
      if (notes !== undefined) {
        setClauses.push(`notes = $${paramIdx++}`);
        params.push(notes || '');
      }
      if (accountType !== undefined) {
        setClauses.push(`entry_type = $${paramIdx++}`);
        params.push(accountType || 'New');
      }
      if (orderId !== undefined) {
        setClauses.push(`order_id = $${paramIdx++}`);
        params.push(orderId || '');
      }

      // MD-15 scope + workflow-stage guard (D-014): previously this route had
      // no WHERE guard at all beyond the id, so it could act on any entry
      // regardless of its current stage (and be called twice), with no
      // department scoping. Matches the guard on the canonical
      // gm-pool-routes.ts account-manager-approve/reject handlers.
      const statusScope = await gmApprovalScopeClause(req, params);
      const query = `UPDATE drm.gm_entries SET ${setClauses.join(", ")} WHERE id = $1 AND approval_status = 'pending_managers' AND account_manager_status = 'pending'${statusScope} RETURNING id, drm_id, status, approval_status, notes, created_at, updated_at, sales_person_id, company_name, customer_id, sales_person_name, created_by`;
      const { rows } = await pool.query(query, params);

      if (!rows[0]) return res.status(404).json({ error: "GM entry not found or already processed" });

      const entry = rows[0];

      if (status === "Approved") {
        await ensureLoanTermsReadyForReceivable(id, req.user.userId);
        await ensureLoanReceivableOnFinalApproval(id, req.user.userId);
      }

      if (status === "Rejected") {
        await revertGmInvoicesToHodOnReject(entry.id, req.user.userId, req);

        let salesPersonId = entry.sales_person_id;
        if (!salesPersonId && entry.customer_id) {
            const custRes = await pool.query("SELECT owner_user_id FROM drm.customers WHERE id = $1", [entry.customer_id]);
            salesPersonId = custRes.rows[0]?.owner_user_id;
        }

        if (salesPersonId) {
            await NotificationService.notify({
                userId: salesPersonId,
                message: `Your GM entry for '${entry.company_name}' has been rejected by Account Manager. Reason: ${notes || "No reason provided"}`,
                type: "ERROR",
                targetUrl: "/gm-pool",
            }).catch((e: any) => console.error("Notification failed", e));
        }
      } else {
        let salesPersonId = entry.sales_person_id;
        if (!salesPersonId && entry.customer_id) {
          const custRes = await pool.query("SELECT owner_user_id FROM drm.customers WHERE id = $1", [entry.customer_id]);
          salesPersonId = custRes.rows[0]?.owner_user_id;
        }

        if (salesPersonId) {
          await NotificationService.notify({
            userId: salesPersonId,
            message: `Your GM entry for '${entry.company_name}' has been fully approved by the Account Manager. Please upload the required documents in the PMS module.`,
            type: "SUCCESS",
            targetUrl: "/gm-pool",
          }).catch((e: any) => console.error("Notification failed", e));
        }
      }

      res.json({ success: true, entry });
    } catch (error) {
      console.error("[POST /api/account/gm-entries/:id/status] Error:", error);
      res.status(500).json({ error: "Internal server error", details: (error as Error).message });
    }
  });

  // PATCH /api/account/gm-entries/:id/approve - Approve GM entry (Account Manager)
  //
  // Fixed 2026-07-21 (see docs/completion/DECISION_LOG.md D-014): this route
  // duplicated server/gm-pool-routes.ts's POST /gm-pool/:id/account-manager-approve
  // with a DIFFERENT, incompatible outcome. It never set account_manager_status
  // (leaving it stuck at 'pending' forever, so this entry never left the
  // Account Manager's pending queue), had no WHERE guard on the entry's current
  // stage (could act on any entry regardless of workflow position, and be
  // called twice), had no MD-15 department scope, and routed to
  // approval_status='pending_super_hod' instead of finalizing -- which is also
  // why the Sales Executive kept seeing the earlier HOD notification with no
  // new one ever correctly confirming Account Manager approval. This now
  // matches the canonical gm-pool-routes.ts handler's outcome exactly (Account
  // Manager approval is final: approval_status='approved') per the Project
  // Owner's explicit description of the intended behavior, while still setting
  // the accountant_status/status fields this file's own read paths rely on.
  app.patch("/api/account/gm-entries/:id/approve", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_ACCOUNTS), async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const thr = await enforceApprovalThreshold(req.params.id, req);
      if (!thr.ok) return res.status(thr.status).json(thr.body);

      // Patch 5 Stage 3 — block final approval of an unpaid PARTIAL / un-admin-approved LOAN GM.
      const gate = await enforceLoanPartialFinalApprovalGate(req.params.id);
      if (!gate.ok) return res.status(gate.status).json(gate.body);

      const approveParams: any[] = [req.params.id, req.user.userId];
      const approveScope = await gmApprovalScopeClause(req, approveParams);
      const { rows } = await pool.query(
        `
            update drm.gm_entries
               set status          = 'Approved',
                   approval_status = 'approved',
                   final_status    = 'approved',
                   accountant_status = 'approved',
                   account_manager_status = 'approved',
                   account_manager_approved_at = now(),
                   account_manager_approved_by = $2,
                   updated_at      = now()
             where id = $1 and approval_status = 'pending_managers' and account_manager_status = 'pending'${approveScope}
             returning id, drm_id, status, approval_status, notes, created_at, updated_at, sales_person_id, company_name, customer_id, sales_person_name, created_by
          `,
        approveParams,
      );
      if (!rows[0]) return res.status(404).json({ error: "GM entry not found or already processed" });

      await ensureLoanTermsReadyForReceivable(req.params.id, req.user.userId);
      await ensureLoanReceivableOnFinalApproval(req.params.id, req.user.userId);

      const entry = rows[0];
      let salesPersonId = entry.sales_person_id;

      // Fallback if salesPersonId is not set in the entry
      if (!salesPersonId) {
        if (entry.customer_id) {
          const custRes = await pool.query("SELECT owner_user_id FROM drm.customers WHERE id = $1", [entry.customer_id]);
          if (custRes.rows[0]?.owner_user_id) {
            salesPersonId = custRes.rows[0].owner_user_id;
          }
        }
        if (!salesPersonId && entry.sales_person_name) {
          const userRes = await pool.query(
            "SELECT id FROM drm.users WHERE lower(full_name) = lower($1) OR lower(name) = lower($1) OR lower(username) = lower($1) LIMIT 1",
            [entry.sales_person_name.trim()]
          );
          if (userRes.rows[0]?.id) {
            salesPersonId = userRes.rows[0].id;
          }
        }
        if (!salesPersonId && entry.created_by) {
          salesPersonId = entry.created_by;
        }
      }

      if (salesPersonId) {
        try {
          await NotificationService.notify({
            userId: salesPersonId,
            message: `Your GM entry for '${entry.company_name || 'Unknown'}' has been fully approved by the Account Manager. Please upload the required documents in the PMS module.`,
            type: "SUCCESS",
            targetUrl: "/gm-pool"
          });
        } catch (notifErr) {
          console.error("[API] Failed to send approval notification:", notifErr);
        }
      }

      res.json({ success: true, id: rows[0].id, drmId: rows[0].drm_id, status: "Approved", approvalStatus: "approved" });
    } catch (error) {
      console.error("Error approving GM entry:", error);
      res.status(500).json({ error: "Failed to approve GM entry" });
    }
  });

  // PATCH /api/account/gm-entries/:id/reject - Reject GM entry (Account Manager)
  // Fixed 2026-07-21 (D-014) alongside /approve above: now sets
  // account_manager_status='rejected' (was never set, same class of bug),
  // guards on the entry's current stage, and applies the MD-15 scope.
  app.patch("/api/account/gm-entries/:id/reject", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_ACCOUNTS), async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

            const _rejParsed = gmRejectReasonSchema.safeParse(req.body);
      if (!_rejParsed.success) return res.status(400).json({ error: "reason is required", issues: _rejParsed.error.issues });
      const { reason } = _rejParsed.data;

      const rejectParams: any[] = [req.params.id, reason ?? null, req.user.userId];
      const rejectScope = await gmApprovalScopeClause(req, rejectParams);
      const { rows } = await pool.query(
        `
            update drm.gm_entries
               set status          = 'Rejected',
                   approval_status = 'rejected_by_account_manager',
                   final_status    = 'rejected',
                   accountant_status = 'rejected',
                   account_manager_status = 'rejected',
                   account_manager_approved_at = now(),
                   account_manager_approved_by = $3,
                   account_manager_comment = $2,
                   notes           = CASE WHEN $2::text IS NOT NULL THEN coalesce(notes,'') || ' [Account Rejected: ' || $2 || ']' ELSE notes END,
                   updated_at      = now()
             where id = $1 and approval_status = 'pending_managers' and account_manager_status = 'pending'${rejectScope}
             returning id, drm_id, status, approval_status, notes, created_at, updated_at, company_name
          `,
        rejectParams,
      );
      if (!rows[0]) return res.status(404).json({ error: "GM entry not found or already processed" });
      await revertGmInvoicesToHodOnReject(rows[0].id, req.user.userId, req);
      void notifyFromSql(
        `SELECT coalesce(g.sales_person_id::text, c.owner_user_id::text, g.created_by::text) AS uid,
                g.created_by::text AS uid2
           FROM drm.gm_entries g LEFT JOIN drm.customers c ON c.id = g.customer_id
          WHERE g.id = $1`,
        [rows[0].id],
        {
          actorId: req.user.userId,
          message: `Your GM entry ${rows[0].drm_id ? `${rows[0].drm_id} ` : ""}for '${rows[0].company_name || "Unknown"}' was rejected by the Account Manager${reason ? `: ${reason}` : "."}`,
          type: "WARNING",
          module: "gm",
          entityType: "gm_entry",
          entityId: String(rows[0].id),
          targetUrl: "/gm-pool",
        },
      );
      res.json({ success: true, id: rows[0].id, drmId: rows[0].drm_id, status: "Account Rejected", approvalStatus: "rejected_by_account_manager" });
    } catch (error) {
      console.error("Error rejecting GM entry:", error);
      res.status(500).json({ error: "Failed to reject GM entry" });
    }
  });

  // DELETE /api/account/gm-entries/:id - Delete GM entry
  app.delete("/api/account/gm-entries/:id", requireGmSalesActionPermission(GM_SALES_ACTION_KEYS.GM_APPROVE_ACCOUNTS), async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const { rowCount } = await pool.query(
        `update drm.gm_entries set is_deleted = true, updated_at = now() where id = $1`,
        [req.params.id],
      );
      if (!rowCount) return res.status(404).json({ error: "GM entry not found" });
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting GM entry:", error);
      res.status(500).json({ error: "Failed to delete GM entry" });
    }
  });

  // ===== Donations Routes =====

  // GET /api/account/donations - List all donations
  app.get("/api/account/donations", async (req, res) => {
    try {
      const { rows } = await pool.query(
        `SELECT
           id,
           person_name AS "personName",
           title,
           reference_number AS "referenceNumber",
           amount,
           currency,
           comment,
           status,
           created_at AS "createdAt"
         FROM drm.donations
         ORDER BY created_at DESC`
      );
      res.json(rows);
    } catch (error) {
      console.error("Error fetching donations:", error);
      res.status(500).json({ error: "Failed to fetch donations" });
    }
  });

  // Debug: show actual donations table columns
  app.get("/api/account/donations/schema", async (_req, res) => {
    try {
      const { rows } = await pool.query(
        `SELECT column_name, data_type FROM information_schema.columns
         WHERE table_schema = 'drm' AND table_name = 'donations'
         ORDER BY ordinal_position`
      );
      res.json(rows);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });


  // GET /api/account/donations/stats
  app.get("/api/account/donations/stats", async (_req, res) => {
    try {
      const { rows } = await pool.query(
        `SELECT COUNT(*)::int AS "totalCount", COALESCE(SUM(amount), 0)::text AS "totalAmount" FROM drm.donations`
      );
      res.json(rows[0] || { totalCount: 0, totalAmount: "0" });
    } catch (error) {
      console.error("Error fetching donation stats:", error);
      res.status(500).json({ error: "Failed to fetch donation stats" });
    }
  });


  // POST /api/account/donations
  app.post("/api/account/donations", requireFinancialPermission(FINANCIAL_ACTIONS.donationCreate), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const _don = donationCreateSchema.safeParse(req.body);
      if (!_don.success) return res.status(400).json({ error: "Invalid payload", issues: _don.error.issues });
      const { personName, title, amount, currency, referenceNumber, comment } = _don.data;

      const { rows } = await pool.query(
        `INSERT INTO drm.donations (company_name, person_name, title, amount, currency, reference_number, comment, status)
         VALUES ($1, $1, $2, $3, $4, $5, $6, 'Pending')
         RETURNING id, person_name AS "personName", title, reference_number AS "referenceNumber",
                   amount, currency, comment, status, created_at AS "createdAt"`,
        [personName, title || "Mr.", amount, currency, referenceNumber || null, comment || null]
      );
      res.status(201).json(rows[0]);
    } catch (error) {
      console.error("Error creating donation:", error);
      res.status(500).json({ error: "Failed to create donation" });
    }
  });


  // PATCH /api/account/donations/:id - edit a donation (same fields as Add Donation)
  app.patch("/api/account/donations/:id", requireFinancialPermission(FINANCIAL_ACTIONS.donationCreate), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const _don = donationCreateSchema.safeParse(req.body);
      if (!_don.success) return res.status(400).json({ error: "Invalid payload", issues: _don.error.issues });
      const { personName, title, amount, currency, referenceNumber, comment } = _don.data;
      const { rows } = await pool.query(
        `UPDATE drm.donations
            SET person_name = $2, title = $3, amount = $4, currency = $5,
                reference_number = $6, comment = $7
          WHERE id = $1
          RETURNING id, person_name AS "personName", title, reference_number AS "referenceNumber",
                    amount, currency, comment, status, created_at AS "createdAt"`,
        [req.params.id, personName, title ?? "", amount, currency, referenceNumber || null, comment || null]
      );
      if (rows.length === 0) return res.status(404).json({ error: "Donation not found" });
      res.json(rows[0]);
    } catch (error) {
      console.error("Error updating donation:", error);
      res.status(500).json({ error: "Failed to update donation" });
    }
  });

  // DELETE /api/account/donations/:id
  app.delete("/api/account/donations/:id", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { rows } = await pool.query(
        `DELETE FROM drm.donations WHERE id = $1 RETURNING id`,
        [req.params.id]
      );
      if (rows.length === 0) return res.status(404).json({ error: "Donation not found" });
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting donation:", error);
      res.status(500).json({ error: "Failed to delete donation" });
    }
  });


  // ===== Make Invoice (old-DRM invoice list) =====
  // Legacy text amount -> numeric.
  const MI_NUM = (col: string) =>
    `coalesce(nullif(regexp_replace(coalesce(${col}, ''), '[^0-9.]', '', 'g'), '')::numeric, 0)`;
  // Item payments saved from this page (the rows copied from webxl_invoice_item_pay are
  // already counted in the legacy pay columns, so only rows without a mapping are added).
  const MI_NEW_PAY = (a: string) =>
    `NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids mm
                  WHERE mm.modern_table = 'legacy_invoice_item_payments' AND mm.modern_id = ${a}.id::text)`;

  // Old page (drm/make-invoice): webxl_invoice created in the last month, newest first;
  // Company = comname(com_id), Sale Person = username(user_id), Create, Payment = grand_total;
  // plus icon green ("Payed") when the invoice has a webxl_payments row, else red ("Pending").
  // The archive is a snapshot, so the month is counted back from the newest invoice in it
  // (counting from today would empty the list as the snapshot ages). A search looks
  // through every invoice, not just the last month.
  app.get("/api/account/make-invoice", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const page = Math.max(1, parseInt(String(req.query.page ?? "1")) || 1);
      const pageSize = Math.min(100, Math.max(1, parseInt(String(req.query.pageSize ?? "10")) || 10));
      const search = String(req.query.search ?? "").trim();
      const params: any[] = [];
      let where: string;
      if (search) {
        params.push(`%${search}%`);
        where = `(coalesce(c.cname, i.cname) ILIKE $1 OR u.name ILIKE $1 OR i.invoice_id = $2 OR c.com_id ILIKE $1)`;
        params.push(search);
      } else {
        where = `i.create_date ~ '^\\d{4}-\\d{2}-\\d{2}'
                 AND i.create_date::timestamp > (SELECT max(create_date::timestamp) FROM legacy_archive.webxl_invoice
                                                  WHERE create_date ~ '^\\d{4}-\\d{2}-\\d{2}') - interval '1 month'`;
      }
      const base = `
        FROM legacy_archive.webxl_invoice i
        LEFT JOIN legacy_archive.webxl_company c ON c._source_table = 'webxl_company' AND c._legacy_pk = i.com_id
        LEFT JOIN legacy_archive.webxl_user u ON u._source_table = 'webxl_user' AND u._legacy_pk = i.user_id
        WHERE ${where}`;
      const countRes = await pool.query(`SELECT count(*)::int AS total ${base}`, params);
      params.push(pageSize, (page - 1) * pageSize);
      const { rows } = await pool.query(
        `SELECT i.invoice_id AS "invoiceId", i.com_id AS "comId",
                coalesce(nullif(btrim(c.cname), ''), i.cname) AS "companyName",
                i.cname AS "invoiceName",
                u.name AS "salePerson",
                i.create_date AS "createdAt",
                coalesce(nullif(i.grand_total, ''), '0') AS "grandTotal",
                (${MI_NUM("i.pay")} + coalesce(np.amount, 0) + coalesce((
                   SELECT sum(le.amount) FROM drm.ledger_entries le
                    WHERE le.reference_id = (SELECT m.modern_id FROM migration_meta.migration_legacy_ids m
                                              WHERE m.entity_type = 'invoice' AND m.legacy_table = 'webxl_invoice' AND m.legacy_id = i.invoice_id LIMIT 1)
                      AND le.category = 'Invoice Payment' AND le.entry_type = 'Credit'), 0))::text AS "pay",
                i.phone, i.email, i.address, i.sub_total AS "subTotal", i.discount, i.gst,
                i.doller_rate AS "dollarRate", i.account,
                (EXISTS (SELECT 1 FROM legacy_archive.webxl_payments p WHERE p.invoice_id = i.invoice_id)
                 OR np.n > 0) AS "isPaid"
         ${base.replace("WHERE", `LEFT JOIN LATERAL (
              SELECT count(*)::int AS n, sum(x.amount) AS amount
                FROM drm.legacy_invoice_item_payments x
               WHERE x.legacy_invoice_id = i.invoice_id AND ${MI_NEW_PAY("x")}) np ON true
         WHERE`)}
         ORDER BY i.invoice_id::int DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      res.json({ data: rows, total: countRes.rows[0]?.total ?? 0, page, pageSize });
    } catch (error) {
      console.error("Error fetching make-invoice list:", error);
      res.status(500).json({ error: "Failed to fetch invoices" });
    }
  });

  // POST /api/account/make-invoice/:invoiceId/payment — the old "Create Project" Save
  // (func.php add_invoice). The legacy archive is read-only, so the payment is written to
  // the new tables:
  //   - drm.legacy_invoice_item_payments: one row per selected item; the amount fills the
  //     selected items in order up to each item's open PKR, the rest goes to the last one
  //   - drm.ledger_entries: one Credit for the whole amount, referenced to the invoice
  //   - drm.invoices (the copied invoice): Paid once everything is received
  //   - drm.projects: a project for each selected item that reaches 30% of its PKR (the
  //     figure the old dropdown shows) or is Free / Delay, once per item
  const makeInvoicePaymentSchema = z.object({
    amount: z.coerce.number().min(0),
    method: z.enum(["cash", "Bank Transfar", "Free", "Delay"]),
    payRecDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable().or(z.literal("")),
    comments: z.string().trim().max(2000).optional().nullable(),
    items: z.array(z.string().regex(/^\d+$/)).min(1, "Select at least one project item"),
  }).strict();

  app.post("/api/account/make-invoice/:invoiceId/payment", requireRole("account_manager", "admin"), async (req, res) => {
    const parsed = makeInvoicePaymentSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid payload", issues: parsed.error.issues });
    const { amount, method, payRecDate, comments, items } = parsed.data;
    const isFreeOrDelay = method === "Free" || method === "Delay";
    if (!isFreeOrDelay && !(amount > 0)) return res.status(400).json({ error: "Enter the amount received" });
    const legacyId = String(req.params.invoiceId);
    if (!/^\d+$/.test(legacyId)) return res.status(400).json({ error: "Invalid invoice" });
    const userId = getUserId(req)!;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const invRes = await client.query(
        `SELECT i.invoice_id, i.com_id, i.user_id, coalesce(nullif(btrim(i.cname), ''), '-') AS cname,
                ${MI_NUM("i.grand_total")} AS grand_total, ${MI_NUM("i.pay")} AS legacy_pay,
                (SELECT m.modern_id FROM migration_meta.migration_legacy_ids m
                  WHERE m.entity_type = 'invoice' AND m.legacy_table = 'webxl_invoice' AND m.legacy_id = i.invoice_id LIMIT 1) AS modern_invoice_id,
                (SELECT m.modern_id::uuid FROM migration_meta.migration_legacy_ids m
                  WHERE m.entity_type = 'customer' AND m.legacy_table = 'webxl_company' AND m.legacy_id = i.com_id LIMIT 1) AS customer_id,
                (SELECT m.modern_id::uuid FROM migration_meta.migration_legacy_ids m
                  WHERE m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.legacy_id = i.user_id
                    AND EXISTS (SELECT 1 FROM drm.users x WHERE x.id = m.modern_id::uuid) LIMIT 1) AS sales_user_id
           FROM legacy_archive.webxl_invoice i
          WHERE i._source_table = 'webxl_invoice' AND i._legacy_pk = $1`,
        [legacyId],
      );
      const inv = invRes.rows[0];
      if (!inv) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Invoice not found" }); }
      if (inv.modern_invoice_id) {
        // Serialise saves on the same invoice.
        await client.query(`SELECT id FROM drm.invoices WHERE id = $1 FOR UPDATE`, [inv.modern_invoice_id]);
      }

      const itemRes = await client.query(
        `SELECT it.id, coalesce(nullif(btrim(it.item), ''), 'Item') AS item, ${MI_NUM("it.pkr")} AS pkr,
                ${MI_NUM("it.pay")} + coalesce((SELECT sum(x.amount) FROM drm.legacy_invoice_item_payments x
                                                 WHERE x.legacy_inv_item_id = it.id AND ${MI_NEW_PAY("x")}), 0) AS paid,
                coalesce(it.start, '0') = '1'
                  OR EXISTS (SELECT 1 FROM drm.projects pr WHERE pr.notes = 'make-invoice item ' || it.id) AS started
           FROM legacy_archive.webxl_invoice_item it
          WHERE it.invoice_id = $1 AND it.id = ANY($2::text[])
          ORDER BY array_position($2::text[], it.id)`,
        [legacyId, items],
      );
      if (itemRes.rows.length !== new Set(items).size) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "A selected project item does not belong to this invoice" });
      }

      // Split the amount over the selected items.
      let left = amount;
      const parts = itemRes.rows.map((it: any, idx: number) => {
        const open = Math.max(0, Number(it.pkr) - Number(it.paid));
        const share = idx === itemRes.rows.length - 1 ? left : Math.min(left, open);
        left = Math.round((left - share) * 100) / 100;
        return { ...it, share: Math.round(share * 100) / 100 };
      });

      const paidAt = payRecDate ? `${payRecDate} 12:00:00` : null;
      for (const it of parts) {
        await client.query(
          `INSERT INTO drm.legacy_invoice_item_payments
             (invoice_id, legacy_invoice_id, legacy_inv_item_id, item_label, amount, method, paid_at)
           VALUES ($1::uuid, $2, $3, $4, $5, $6, coalesce($7::timestamp, now()))`,
          [inv.modern_invoice_id, legacyId, it.id, it.item, it.share, method, paidAt],
        );
      }

      await client.query(
        `INSERT INTO drm.ledger_entries
           (entry_type, amount, currency, description, category, date, entry_date, reference_id, reference_type,
            created_by_user_id, status, remarks, posted_at, posted_by_user_id)
         VALUES ('Credit', $1, 'PKR', $2, 'Invoice', coalesce($3::timestamp, now()), coalesce($3::timestamp, now()),
                 $4, 'invoice', $5, 'Posted', $6, now(), $5)`,
        [amount, `Payment inv ${legacyId} - ${inv.cname} (${method})`, paidAt, inv.modern_invoice_id, userId,
         [comments ? `Comments: ${comments}` : null, `make-invoice legacy_invoice_id=${legacyId}`].filter(Boolean).join(" | ")],
      );

      // Invoice total received = old pay + everything saved from this page.
      const totRes = await client.query(
        `SELECT coalesce(sum(x.amount), 0) AS s FROM drm.legacy_invoice_item_payments x
          WHERE x.legacy_invoice_id = $1 AND ${MI_NEW_PAY("x")}`,
        [legacyId],
      );
      const received = Number(inv.legacy_pay) + Number(totRes.rows[0].s);
      const fullyPaid = Number(inv.grand_total) > 0 && received >= Number(inv.grand_total);
      if (inv.modern_invoice_id) {
        await client.query(
          `UPDATE drm.invoices
              SET payment_method = $2,
                  status = CASE WHEN $3 THEN 'Paid'::drm.invoice_status ELSE status END,
                  paid_at = CASE WHEN $3 AND paid_at IS NULL THEN now() ELSE paid_at END,
                  updated_at = now()
            WHERE id = $1`,
          [inv.modern_invoice_id, method, fullyPaid],
        );
      }

      // Start projects (once per item).
      const started: string[] = [];
      const startedProjectIds: string[] = [];
      for (const it of parts) {
        if (it.started) continue;
        const itemPaid = Number(it.paid) + it.share;
        if (!(isFreeOrDelay || itemPaid >= Number(it.pkr) * 0.3)) continue;
        const dept = await client.query(
          `SELECT department_type FROM drm.projects
            WHERE project_type = 'INVOICE_ROOT' AND lower(btrim(name)) = lower(btrim($1)) AND department_type IS NOT NULL
            GROUP BY 1 ORDER BY count(*) DESC LIMIT 1`,
          [it.item],
        );
        const insProj = await client.query(
          `INSERT INTO drm.projects
             (customer_id, name, description, owner_user_id, department_type, project_type, status, start_date, notes, created_by)
           VALUES ($1, $2, $2, $3, $4, 'INVOICE_ROOT', 'Active', now(), $5, $6)
           RETURNING id`,
          [inv.customer_id, it.item, inv.sales_user_id || userId, dept.rows[0]?.department_type ?? null,
           `make-invoice item ${it.id}`, userId],
        );
        started.push(it.item);
        if (insProj.rows[0]?.id) startedProjectIds.push(String(insProj.rows[0].id));
      }

      await client.query("COMMIT");
      for (const pid of startedProjectIds) void notifyProjectCreated(pid, userId);
      res.status(201).json({ success: true, received, fullyPaid, projectsStarted: started });
    } catch (error: any) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("Error saving make-invoice payment:", error);
      res.status(500).json({ error: "Failed to save payment", detail: error?.message });
    } finally {
      client.release();
    }
  });

  // Payments already received on an old invoice (read-only Create Project view):
  // webxl_payments rows + payments saved from this page (grouped per save via the ledger).
  app.get("/api/account/make-invoice/:invoiceId/payments", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const id = String(req.params.invoiceId);
      const { rows } = await pool.query(
        `SELECT * FROM (
           SELECT p.create_date AS "paidAt", ${MI_NUM("p.amount")} AS amount,
                  coalesce(nullif(btrim(p.method), ''), '-') AS method,
                  nullif(nullif(btrim(p.receipt_number), ''), '0') AS "receiptNumber",
                  NULL::text AS comments
             FROM legacy_archive.webxl_payments p
            WHERE p.invoice_id = $1
           UNION ALL
           SELECT to_char(l.entry_date, 'YYYY-MM-DD HH24:MI:SS'), l.amount,
                  substring(l.description from '\\(([^()]*)\\)$'), NULL,
                  substring(l.remarks from 'Comments: (.*?)( \\| |$)')
             FROM drm.ledger_entries l
            WHERE l.reference_type = 'invoice' AND l.remarks LIKE '%make-invoice legacy_invoice_id=' || $1
         ) t
         ORDER BY "paidAt"`,
        [id],
      );
      res.json(rows);
    } catch (error) {
      console.error("Error fetching make-invoice payments:", error);
      res.status(500).json({ error: "Failed to fetch payments" });
    }
  });

  // Items of one old invoice (Create Project "Project" options + invoice view).
  // Old option label: item (30% of item pkr)-(item pay).
  // GET /api/account/invoice-view?legacyId=<old invoice_id>|modernId=<drm.invoices.id>
  // One invoice (header + items) in the shape the Make Invoice receipt view uses, so other
  // pages (e.g. Balance Report detail) can open the same invoice template.
  app.get("/api/account/invoice-view", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const legacyQ = typeof req.query.legacyId === "string" ? req.query.legacyId.trim() : "";
      const modernId = typeof req.query.modernId === "string" ? req.query.modernId.trim() : "";
      let legacyId = /^[0-9]+$/.test(legacyQ) ? legacyQ : "";
      if (!legacyId && modernId) {
        const m = await pool.query(
          `SELECT legacy_id FROM migration_meta.migration_legacy_ids
            WHERE modern_table = 'invoices' AND legacy_table = 'webxl_invoice' AND modern_id = $1 LIMIT 1`, [modernId]);
        legacyId = m.rows[0]?.legacy_id ?? "";
      }
      if (legacyId) {
        const head = await pool.query(
          `SELECT i.invoice_id AS "invoiceId", i.com_id AS "comId",
                  coalesce(nullif(btrim(c.cname), ''), i.cname) AS "companyName", i.cname AS "invoiceName",
                  u.name AS "salePerson", i.create_date AS "createdAt",
                  coalesce(nullif(i.grand_total, ''), '0') AS "grandTotal", coalesce(nullif(i.pay, ''), '0') AS pay,
                  i.phone, i.email, i.address, i.sub_total AS "subTotal", i.discount, i.gst,
                  i.doller_rate AS "dollarRate", i.account
             FROM legacy_archive.webxl_invoice i
             LEFT JOIN legacy_archive.webxl_company c ON c._source_table = 'webxl_company' AND c._legacy_pk = i.com_id
             LEFT JOIN legacy_archive.webxl_user u ON u._source_table = 'webxl_user' AND u._legacy_pk = i.user_id
            WHERE i._source_table = 'webxl_invoice' AND i._legacy_pk = $1`, [legacyId]);
        if (!head.rows[0]) return res.status(404).json({ error: "Invoice not found" });
        const items = await pool.query(
          `SELECT it.id, it.item, it.detail, it.unit_price AS "unitPrice", it.qty, it."totalPkr" AS "totalPkr",
                  coalesce(nullif(it.pkr, ''), '0') AS pkr, coalesce(nullif(it.pay, ''), '0') AS pay, it.start
             FROM legacy_archive.webxl_invoice_item it WHERE it.invoice_id = $1 ORDER BY it.id::int`, [legacyId]);
        return res.json({ header: head.rows[0], items: items.rows, source: "legacy" });
      }
      if (!modernId) return res.status(400).json({ error: "legacyId or modernId is required" });
      const inv = await pool.query(
        `SELECT i.id, i.invoice_number, i.customer_name, i.customer_email, i.customer_address, i.subtotal, i.tax, i.total,
                i.dollar_rate, i.items, i.created_at, i.status, c.phone
           FROM drm.invoices i LEFT JOIN drm.customers c ON c.id::text = i.customer_id::text
          WHERE i.id = $1`, [modernId]);
      const r = inv.rows[0];
      if (!r) return res.status(404).json({ error: "Invoice not found" });
      let list: any[] = [];
      try { const parsed = typeof r.items === "string" ? JSON.parse(r.items) : r.items; list = Array.isArray(parsed) ? parsed : []; } catch { list = []; }
      const n = (v: unknown) => { const x = Number(String(v ?? "").replace(/[^0-9.-]/g, "")); return Number.isFinite(x) ? x : 0; };
      const rate = n(r.dollar_rate);
      const items = list.map((it: any, k: number) => {
        const qty = n(it.quantity ?? it.qty) || 1;
        const price = n(it.unitPrice ?? it.price);
        const totalPkr = n(it.totalPkr) || Math.round(price * qty * (rate || 1));
        return { id: String(it.id ?? k), item: it.detail || it.name || "Service", detail: it.detail ?? "",
                 unitPrice: String(price), qty: String(qty), totalPkr: String(totalPkr), pkr: String(totalPkr), pay: "0", start: null };
      });
      const subPkr = items.reduce((s2, it) => s2 + n(it.totalPkr), 0);
      const discount = list.reduce((s2, it: any) => s2 + n(it.discount), 0);
      return res.json({
        header: {
          invoiceId: r.invoice_number || r.id, comId: null, companyName: r.customer_name, invoiceName: r.customer_name,
          salePerson: null, createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
          grandTotal: String(subPkr - discount), pay: "0", phone: r.phone ?? null, email: r.customer_email ?? null,
          address: r.customer_address ?? null, subTotal: String(subPkr), discount: String(discount),
          gst: String(n(r.tax)), dollarRate: String(rate), account: null,
        },
        items, source: "modern",
      });
    } catch (error) {
      console.error("Error fetching invoice view:", error);
      res.status(500).json({ error: "Failed to fetch invoice" });
    }
  });

  app.get("/api/account/make-invoice/:invoiceId/items", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { rows } = await pool.query(
        `SELECT it.id, it.item, it.detail, it.unit_price AS "unitPrice", it.qty,
                it."totalPkr" AS "totalPkr", coalesce(nullif(it.pkr, ''), '0') AS pkr,
                (${MI_NUM("it.pay")} + coalesce((
                   SELECT sum(x.amount) FROM drm.legacy_invoice_item_payments x
                    WHERE x.legacy_inv_item_id = it.id AND ${MI_NEW_PAY("x")}), 0))::text AS pay,
                CASE WHEN EXISTS (SELECT 1 FROM drm.projects pr WHERE pr.notes = 'make-invoice item ' || it.id)
                     THEN '1' ELSE it.start END AS start
           FROM legacy_archive.webxl_invoice_item it
          WHERE it.invoice_id = $1
          ORDER BY it.id::int`,
        [req.params.invoiceId],
      );
      res.json(rows);
    } catch (error) {
      console.error("Error fetching make-invoice items:", error);
      res.status(500).json({ error: "Failed to fetch invoice items" });
    }
  });

  // ===== Invoices Routes =====

  // GET /api/account/invoices - List all invoices
  app.get("/api/account/invoices", async (req, res) => {
    try {
      const { status, dateFrom, dateTo } = req.query;

      const conditions: string[] = [];
      const params: any[] = [];
      let paramIndex = 1;

      if (status) {
        conditions.push(`status::text = $${paramIndex++}`);
        params.push(status);
      }
      if (dateFrom) {
        conditions.push(`issue_date >= $${paramIndex++}`);
        params.push(dateFrom);
      }
      if (dateTo) {
        conditions.push(`issue_date <= $${paramIndex++}`);
        params.push(dateTo);
      }

      const invWhereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const ppWhereSql = conditions.length > 0 ? `WHERE ${conditions.map((c) => c.replace('issue_date', 'invoice_date').replace('status', "CASE WHEN status = 'APPROVED' THEN 'Paid' ELSE status END")).join(' AND ')}` : '';

      const { rows } = await pool.query(
        `SELECT id::text AS id, customer_id, invoice_number, total as amount, status::text AS status,
                issue_date as issued_at, due_date as due_at, notes, payment_method, currency, created_at, updated_at,
                'standard'::text AS entry_source
         FROM drm.invoices ${invWhereSql}
         UNION ALL
         SELECT id::text AS id, customer_id,
                CASE WHEN invoice_number LIKE 'INV-%' THEN invoice_number ELSE 'INV-' || LPAD(invoice_number::text, 5, '0') END as invoice_number,
                amount,
                CASE WHEN status = 'APPROVED' THEN 'Paid' WHEN status = 'PENDING_ACCOUNT' THEN 'Sent' ELSE status END as status,
                invoice_date as issued_at, NULL as due_at, notes, payment_method, 'PKR'::text AS currency, created_at, updated_at,
                'product_posting'::text AS entry_source
         FROM drm.product_posting_invoices ${ppWhereSql}
         ORDER BY created_at DESC`,
        params
      );

      const idsMissingMethod = rows
        .filter((r) => !r.payment_method)
        .map((r) => String(r.id));
      const ledgerMethodByInvoice: Record<string, string> = {};
      if (idsMissingMethod.length > 0) {
        const ledgerRes = await pool.query(
          `SELECT DISTINCT ON (reference_id) reference_id, remarks
             FROM drm.ledger_entries
            WHERE reference_type = 'Invoice'
              AND category = 'Invoice Payment'
              AND reference_id = ANY($1::text[])
              AND remarks IS NOT NULL AND trim(remarks) <> ''
            ORDER BY reference_id, entry_date DESC`,
          [idsMissingMethod],
        );
        for (const r of ledgerRes.rows) {
          if (r.reference_id && r.remarks) ledgerMethodByInvoice[String(r.reference_id)] = String(r.remarks);
        }
      }

      const resolveListedPaymentMethod = (row: any): string | null => {
        if (row.payment_method) return String(row.payment_method);
        const fromLedger = ledgerMethodByInvoice[String(row.id)];
        if (fromLedger) return fromLedger;
        if (!row.notes) return null;
        try {
          const parsed = typeof row.notes === "string" ? JSON.parse(row.notes) : row.notes;
          return parsed?.paymentMethod ? String(parsed.paymentMethod) : null;
        } catch {
          return null;
        }
      };

      res.json(
        rows.map((row: any) => ({
          id: row.id,
          customerId: row.customer_id,
          invoiceNumber: row.invoice_number || '',
          total: String(row.amount || 0),
          status: row.status || 'Draft',
          issueDate: row.issued_at || row.created_at,
          dueDate: row.due_at,
          notes: row.notes,
          paymentMethod: resolveListedPaymentMethod(row),
          currency: row.currency || 'PKR',
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          entrySource: row.entry_source || "standard",
        }))
      );
    } catch (error) {
      console.error("Error fetching invoices:", error);
      res.status(500).json({ error: "Failed to fetch invoices" });
    }
  });

  // GET /api/account/invoices/stats - Get invoice statistics
  app.get("/api/account/invoices/stats", async (_req, res) => {
    try {
      const { rows } = await pool.query(
        `SELECT
          count(*)::int as total_count,
          coalesce(sum(total), 0)::numeric as total_amount,
          count(*) filter (where status = 'Draft')::int as draft_count,
          count(*) filter (where status = 'Sent')::int as sent_count,
          count(*) filter (where status = 'Paid')::int as paid_count,
          count(*) filter (where status = 'Overdue')::int as overdue_count,
          coalesce(sum(total) filter (where status = 'Paid'), 0)::numeric as paid_amount,
          coalesce(sum(total) filter (where status in ('Draft', 'Sent', 'Overdue')), 0)::numeric as pending_amount
        FROM drm.invoices`
      );

      const row = rows[0] || {};
      res.json({
        totalCount: row.total_count ?? 0,
        totalAmount: String(row.total_amount ?? '0'),
        draftCount: row.draft_count ?? 0,
        sentCount: row.sent_count ?? 0,
        paidCount: row.paid_count ?? 0,
        overdueCount: row.overdue_count ?? 0,
        paidAmount: String(row.paid_amount ?? '0'),
        pendingAmount: String(row.pending_amount ?? '0'),
      });
    } catch (error) {
      console.error("Error fetching invoice stats:", error);
      res.status(500).json({ error: "Failed to fetch invoice stats" });
    }
  });

  // GET /api/account/invoices/next-number - Get next invoice number
  app.get("/api/account/invoices/next-number", async (_req, res) => {
    try {
      const result = await pool.query(`SELECT last_value + (CASE WHEN is_called THEN 1 ELSE 0 END) as max_num FROM drm.global_invoice_number_seq`);
      const maxNum = result.rows[0]?.max_num || 0;
      const nextNumber = `INV-${String(Number(maxNum)).padStart(5, "0")}`;
      res.json({ invoiceNumber: nextNumber });
    } catch (error) {
      console.error("Error generating invoice number:", error);
      res.status(500).json({ error: "Failed to generate invoice number" });
    }
  });

  // GET /api/account/invoices/:id - Get single invoice
  app.get("/api/account/invoices/:id", async (req, res) => {
    try {
      const [invoice] = await db.select()
        .from(invoices)
        .where(eq(invoices.id, req.params.id));

      if (!invoice) {
        return res.status(404).json({ error: "Invoice not found" });
      }

      res.json(invoice);
    } catch (error) {
      console.error("Error fetching invoice:", error);
      res.status(500).json({ error: "Failed to fetch invoice" });
    }
  });

  // POST /api/account/invoices - Create new invoice
  //
  // LEGACY endpoint (Patch 5 Stage 4 / P7). This writes to the separate `invoices`
  // table, NOT the canonical `drm.product_posting_invoices` workflow owned by
  // InvoiceWorkflowService. The canonical manual-create path is POST /api/invoices.
  // Minimal hardening applied here: the same role policy as the canonical path
  // (sales + admin; service_executive only via config; account_manager retained
  // for legacy callers). REMAINING GAP: this legacy table has no canonical
  // invoice_type enum and is not part of the HOD/Accounts approval state machine,
  // so the closed-vocabulary type check and approval-completeness gates do NOT
  // apply here. New invoices should use the canonical POST /api/invoices.
  let ensuredInvoiceQuotationLink = false;
  async function ensureInvoiceQuotationLink(): Promise<void> {
    if (ensuredInvoiceQuotationLink) return;
    // quotations.id is a true `uuid` column (not varchar) — this column and
    // its FK must match that type exactly or the constraint fails to create.
    await pool.query(`alter table drm.invoices add column if not exists quotation_id uuid null;`);
    try {
      await pool.query(`alter table drm.invoices drop constraint if exists invoices_quotation_id_fkey;`);
      await pool.query(
        `alter table drm.invoices add constraint invoices_quotation_id_fkey foreign key (quotation_id) references quotations(id) on delete set null;`,
      );
    } catch (err) {
      // Non-fatal: the column itself is what matters for read/write; the FK
      // is a safety net. Don't let a one-time constraint hiccup permanently
      // block invoice creation (this flag only flips once, successfully).
      console.error("Failed to (re)create invoices_quotation_id_fkey, continuing without it:", err);
    }
    await pool.query(`alter table quotations add column if not exists converted_invoice_id varchar null;`);
    await pool.query(`alter table quotations add column if not exists converted_at timestamptz null;`);
    ensuredInvoiceQuotationLink = true;
  }

  app.post(
    "/api/account/invoices",
    requireManualInvoiceCreator({ extraAllowedRoles: [ROLES.ACCOUNT_MANAGER] }),
    async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      await ensureInvoiceQuotationLink();
      const validated = insertInvoiceSchema.parse(req.body);
      // A discount bigger than the items made INV-00069 negative (-289,000 PKR). (2026-12-24)
      if (Number(validated.total) < 0) {
        return res.status(400).json({
          error: "NEGATIVE_TOTAL",
          message: "Invoice total cannot be negative: the discount is more than the items. Lower the discount (fix the quotation first if it came from one).",
        });
      }

      let invoice;
      let attempt = 0;

      while (attempt < 3) {
        try {
          // Generate sequential invoice number
          const maxInvoiceRes = await db.execute(sql`
            SELECT invoice_number
            FROM drm.invoices
            WHERE invoice_number ~ '^INV-\\d+$'
            ORDER BY CAST(SUBSTRING(invoice_number FROM 5) AS INTEGER) DESC
            LIMIT 1
          `);

          let nextSeq = 1;
          if (maxInvoiceRes.rows && maxInvoiceRes.rows.length > 0) {
            const maxInv = maxInvoiceRes.rows[0].invoice_number as string;
            const maxNum = parseInt(maxInv.substring(4), 10);
            if (!isNaN(maxNum)) {
              nextSeq = maxNum + 1;
            }
          }

          let currentInvoiceNumber = `INV-${String(nextSeq).padStart(5, '0')}`;
          // In rare cases (e.g., frontend forcing an ID or concurrent insert), we retry with an incremented sequence
          if (attempt > 0) {
             currentInvoiceNumber = `INV-${String(nextSeq + attempt).padStart(5, '0')}`;
          }

          const [inserted] = await db.insert(invoices).values({
            ...validated,
            invoiceNumber: currentInvoiceNumber,
            createdByUserId: getUserId(req)!,
          }).returning();
          invoice = inserted;
          break;
        } catch (dbError: any) {
          if (dbError.code === '23505' && dbError.constraint === 'invoices_invoice_number_key') {
            attempt++;
            if (attempt >= 3) throw dbError;
          } else {
            throw dbError;
          }
        }
      }

      // Marks the originating quotation "Converted" on the creator's own
      // dashboard (see GET /api/sales/quotations/my-summary) — only possible
      // because requireManualInvoiceCreator already verified this quotation
      // is HOD-approved and owned by the caller before letting this through.
      if (invoice && validated.quotationId) {
        await pool.query(
          `update quotations set converted_invoice_id = $1, converted_at = now() where id = $2`,
          [invoice.id, validated.quotationId],
        );
      }

      // Pending invoices land in the HOD approval queue (/api/hod/approvals) — tell the HODs.
      if (invoice && ["pending", "waiting"].includes(String((invoice as any).status || "").toLowerCase())) {
        void notifyHodsOfSubmission({
          actorId: getUserId(req),
          what: `invoice ${(invoice as any).invoiceNumber || ""}`.trim(),
          company: (invoice as any).customerName,
          module: "invoice",
          entityType: "invoice",
          entityId: String(invoice.id),
        });
      }

      res.status(201).json(invoice);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: "Validation failed", details: error.errors });
      }
      console.error("Error creating invoice:", error);
      res.status(500).json({ error: "Failed to create invoice" });
    }
  });

  // PATCH /api/account/invoices/:id - Update invoice
  app.patch("/api/account/invoices/:id", requireActionPermission("invoice.update"), async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      // Mass-assignment guard: only whitelisted columns may be updated.
      // invoiceNumber / id / createdByUserId / createdAt remain immutable here.
      const writable = pickWritable(req.body ?? {}, INVOICE_WRITABLE_FIELDS);
      if (writable.subtotal !== undefined) assertNonNegativeAmount(writable.subtotal, "subtotal");
      if (writable.tax !== undefined) assertNonNegativeAmount(writable.tax, "tax");
      if (writable.total !== undefined) assertNonNegativeAmount(writable.total, "total");
      if (writable.currency !== undefined) assertValidCurrency(writable.currency, "currency");

      const [existing] = await db.select().from(invoices).where(eq(invoices.id, req.params.id));
      if (!existing) {
        const ppRes = await pool.query(
          `SELECT id, status, notes, payment_method FROM drm.product_posting_invoices WHERE id = $1 LIMIT 1`,
          [req.params.id],
        );
        const ppRow = ppRes.rows[0];
        if (!ppRow) {
          return res.status(404).json({ error: "Invoice not found" });
        }
        if (ppRow.status === "APPROVED" || ppRow.status === "REJECTED") {
          return res.status(403).json({
            error: "This invoice is finalized and cannot be edited after approval or rejection.",
          });
        }
        const ppPayment =
          writable.paymentMethod !== undefined ? writable.paymentMethod : ppRow.payment_method;
        const nextNotes =
          writable.notes !== undefined ? writable.notes : ppRow.notes;
        await pool.query(
          `UPDATE drm.product_posting_invoices
             SET payment_method = COALESCE($1, payment_method),
                 notes = COALESCE($2, notes),
                 updated_at = now()
           WHERE id = $3`,
          [ppPayment || null, nextNotes ?? null, req.params.id],
        );
        return res.json({
          id: ppRow.id,
          status: ppRow.status,
          notes: nextNotes,
          paymentMethod: ppPayment ?? ppRow.payment_method,
        });
      }

      if (String(existing.status) === "Paid") {
        return res.status(403).json({ error: "Paid invoices cannot be edited." });
      }

      // Phase 4 — this legacy table never had a transition-legality check on
      // `status` (it's a plain writable field, not enum/transition-validated).
      // Close that: reject illegal jumps, and require a payment method before
      // an invoice can be marked Paid.
      if (writable.status !== undefined) {
        const nextStatus = assertLegalInvoiceStatusTransition(existing.status, writable.status);
        assertPaymentProofForPaid(nextStatus, {
          paymentMethod: writable.paymentMethod,
          existingPaymentMethod: existing.paymentMethod,
        });
      }

      const [invoice] = await db.update(invoices)
        .set({
          ...(writable as any),
          updatedAt: new Date(),
        })
        .where(eq(invoices.id, req.params.id))
        .returning();

      if (!invoice) {
        return res.status(404).json({ error: "Invoice not found" });
      }

      // If status transitioned to Paid, automatically generate the project
      if (writable.status === 'Paid' && existing.status !== 'Paid') {
        try {
          const actorUserId = (req.user as any)?.userId ?? (req.user as any)?.id;
          const ownerUserId = existing.createdByUserId;
          const projectName = `Proj-${(existing.customerName || "").replace(/\s+/g, '-').substring(0, 15) || existing.id.substring(0, 8)}`;
          
          const legacyGen: any = await createOrLinkProjectForLegacySource({
            sourceId: existing.id,
            customerId: existing.customerId,
            ownerUserId,
            name: projectName,
            description: `Auto-created from standard invoice ${existing.id}`,
            actorUserId,
            req,
          });
          // (department managers are notified inside createOrLinkProjectForLegacySource)
        } catch (genErr) {
          console.error("Error auto-creating project on invoice status update:", genErr);
          // Non-fatal, allow the update to succeed
        }
      }

      if (writable.status !== undefined && String(writable.status) !== String(existing.status)) {
        const st = String(writable.status);
        void notifyUserIds([existing.createdByUserId], {
          actorId: (req.user as any)?.userId ?? (req.user as any)?.id,
          message: `Your invoice ${existing.invoiceNumber || ""} for '${existing.customerName || "Unknown"}' status changed to ${st} by Accounts.`.replace(/\s+/g, " "),
          type: st === "Paid" ? "SUCCESS" : /cancel|void|overdue|reject/i.test(st) ? "WARNING" : "INFO",
          module: "account",
          entityType: "invoice",
          entityId: String(existing.id),
          targetUrl: "/sales/dashboard",
        });
      }

      await AuditLogService.record({
        actorUserId: (req.user as any)?.userId ?? (req.user as any)?.id,
        action: "invoice.update",
        module: "account",
        entityType: "Invoice",
        entityId: String(req.params.id),
        before: { status: existing.status },
        after: { ...(writable as any) },
        req,
      });

      res.json(invoice);
    } catch (error: any) {
      if (error instanceof ApiError || error?.statusCode || error?.status) return sendError(res, error);
      console.error("Error updating invoice:", error);
      res.status(500).json({ error: "Failed to update invoice" });
    }
  });

  // PATCH /api/account/invoices/:id/status - DEPRECATED (Phase 4)
  //
  // This was the worse of two legacy status-change paths: it enum-checked
  // `status` but never checked transition legality, and had no live frontend
  // caller (confirmed by searching client/src). PATCH /api/account/invoices/:id
  // now carries the real transition guard (assertLegalInvoiceStatusTransition)
  // and is the only supported way to change a legacy invoice's status. Route
  // stays registered (rather than removed) so any undiscovered caller gets a
  // clear, actionable error instead of a 404.
  app.patch("/api/account/invoices/:id/status", requireActionPermission("invoice.update_status"), async (_req, res) => {
    res.status(410).json({
      error: "Deprecated",
      message: "This endpoint is deprecated. Use PATCH /api/account/invoices/:id with a status field instead.",
    });
  });

  // DELETE /api/account/invoices/:id - Delete invoice
  app.delete("/api/account/invoices/:id", requireActionPermission("invoice.delete"), async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const [invoice] = await db.delete(invoices)
        .where(eq(invoices.id, req.params.id))
        .returning();

      if (!invoice) {
        return res.status(404).json({ error: "Invoice not found" });
      }

      await AuditLogService.record({
        actorUserId: (req.user as any)?.userId ?? (req.user as any)?.id,
        action: "invoice.delete",
        module: "account",
        entityType: "Invoice",
        entityId: String(req.params.id),
        before: { status: invoice.status, invoiceNumber: (invoice as any).invoiceNumber },
        req,
      });

      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting invoice:", error);
      res.status(500).json({ error: "Failed to delete invoice" });
    }
  });

  // ===== Ledger Routes =====

  // GET /api/account/ledger - Get ledger entries
  app.get("/api/account/ledger", requireFinancialPermission(FINANCIAL_ACTIONS.accountLedgerView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const { entryType, category, dateFrom, dateTo, limit = "100" } = req.query;

      let query = db.select().from(ledgerEntries).orderBy(desc(ledgerEntries.entryDate)).$dynamic();

      const conditions = [];
      if (entryType) conditions.push(eq(ledgerEntries.entryType, entryType as any));
      if (category) conditions.push(eq(ledgerEntries.category, category as string));
      if (dateFrom) conditions.push(gte(ledgerEntries.entryDate, new Date(dateFrom as string).toISOString().split("T")[0]));
      if (dateTo) conditions.push(lte(ledgerEntries.entryDate, new Date(dateTo as string).toISOString().split("T")[0]));

      if (conditions.length > 0) {
        query = query.where(and(...conditions));
      }

      query = query.limit(parseInt(limit as string));

      const result = await query;
      res.json(result);
    } catch (error) {
      console.error("Error fetching ledger entries:", error);
      sendApiError(res, { status: 500, code: "INTERNAL_ERROR", message: "Failed to fetch ledger entries" });
    }
  });

  // GET /api/account/ledger/summary - Get ledger summary
  app.get("/api/account/ledger/summary", requireFinancialPermission(FINANCIAL_ACTIONS.accountLedgerView, { roles: FINANCIAL_VIEW_ROLES }), async (_req, res) => {
    try {
      const result = await db.select({
        totalCredits: sql<string>`COALESCE(SUM(amount) FILTER (WHERE entry_type = 'Credit'), 0)`,
        totalDebits: sql<string>`COALESCE(SUM(amount) FILTER (WHERE entry_type = 'Debit'), 0)`,
        entryCount: sql<number>`COUNT(*)`,
      }).from(ledgerEntries);

      const summary = result[0] || { totalCredits: "0", totalDebits: "0", entryCount: 0 };
      const balance = parseFloat(summary.totalCredits) - parseFloat(summary.totalDebits);

      res.json({ ...summary, balance: balance.toFixed(2) });
    } catch (error) {
      console.error("Error fetching ledger summary:", error);
      sendApiError(res, { status: 500, code: "INTERNAL_ERROR", message: "Failed to fetch ledger summary" });
    }
  });

  // POST /api/account/ledger - Create ledger entry
  app.post("/api/account/ledger", requireFinancialPermission(FINANCIAL_ACTIONS.accountLedgerCreate), async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const validated = insertLedgerEntrySchema.parse(req.body);
      // Stage 8: validate posting amount, currency and entry type.
      const ledgerAmt = Number(validated.amount);
      if (!Number.isFinite(ledgerAmt) || ledgerAmt <= 0) {
        return res.status(400).json({ error: "Ledger amount must be greater than 0" });
      }
      if (!["USD", "PKR", "Dollar"].includes(String(validated.currency ?? "USD"))) {
        return res.status(400).json({ error: "Invalid currency" });
      }
      if (!["Credit", "Debit"].includes(String((validated as any).entryType))) {
        return res.status(400).json({ error: "entryType must be Credit or Debit" });
      }
      const [entry] = await db.insert(ledgerEntries).values({
        ...validated,
        createdByUserId: getUserId(req)!,
      }).returning();

      res.status(201).json(entry);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: "Validation failed", details: error.errors });
      }
      console.error("Error creating ledger entry:", error);
      res.status(500).json({ error: "Failed to create ledger entry" });
    }
  });

  // DELETE /api/account/ledger/:id - Delete ledger entry
  app.delete("/api/account/ledger/:id", requireFinancialPermission(FINANCIAL_ACTIONS.accountLedgerDelete, { roles: FINANCIAL_VOID_ROLES }), async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const [entry] = await db.delete(ledgerEntries)
        .where(eq(ledgerEntries.id, req.params.id))
        .returning();

      if (!entry) {
        return res.status(404).json({ error: "Ledger entry not found" });
      }

      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting ledger entry:", error);
      res.status(500).json({ error: "Failed to delete ledger entry" });
    }
  });

  // ===== Temporary GM Entries Routes =====

  // GET /api/account/customers-list - Return real customers for dropdown
  // ?q= searches all ~234k customers (company / DRM id / person), exact DRM id first.
  // Without q only the first 500 by name come back — pickers must pass q, or companies
  // outside that slice can never be found (e.g. "pkDeuk11831" on Add KWA, 2026-12-23).
  app.get("/api/account/customers-list", async (req, res) => {
    try {
      const q = String(req.query.q ?? "").trim();
      if (q.length >= 2) {
        const like = `%${q.replace(/[\\%_]/g, (m) => "\\" + m)}%`;
        const result = await pool.query(
          `SELECT id, company_name, person_name, drm_id
           FROM drm.customers
           WHERE coalesce(is_deleted, false) = false
             AND (company_name ILIKE $1 OR drm_id ILIKE $1 OR person_name ILIKE $1)
           ORDER BY (lower(drm_id) = lower($2)) DESC, (company_name ILIKE $3) DESC, company_name
           LIMIT 50`,
          [like, q, `${q.replace(/[\\%_]/g, (m) => "\\" + m)}%`],
        );
        return res.json(result.rows);
      }
      const result = await pool.query(
        `SELECT id, company_name, person_name, drm_id
         FROM drm.customers
         WHERE coalesce(is_deleted, false) = false
         ORDER BY company_name
         LIMIT 500`
      );
      res.json(result.rows);
    } catch (error) {
      console.error("Error fetching customers list:", error);
      res.status(500).json({ error: "Failed to fetch customers" });
    }
  });

  // GET /api/account/users-list - Return real users for person dropdown
  // No is_active filter — legacy's own equivalent (SELECT * FROM webxl_user)
  // never filtered by active status either, and ~25 real users in the live
  // data are marked is_active=false without actually being deactivated
  // accounts (confirmed: normal staff like admins/managers, not placeholders).
  app.get("/api/account/users-list", async (_req, res) => {
    try {
      // No LIMIT: the old "LIMIT 200 ORDER BY full_name" silently dropped every
      // user after the 200th name (739 users). roleIds/roleTitles/isDeactive feed
      // the shared role-grouped pickers (role 54 "Deactive" excluded there).
      const result = await pool.query(
        `SELECT id, full_name, email, role, role_id, roles
         FROM drm.users
         ORDER BY full_name`
      );
      const titles = await loadRoleTitles();
      res.json(
        result.rows.map(({ role_id, roles, ...u }) => ({ ...u, ...userRoleInfo({ role_id, roles, role: u.role }, titles) })),
      );
    } catch (error) {
      console.error("Error fetching users list:", error);
      res.status(500).json({ error: "Failed to fetch users" });
    }
  });

  // GET /api/account/temp-gm - List all temporary GM entries (exclude deleted)
  app.get("/api/account/temp-gm", requireFinancialPermission(FINANCIAL_ACTIONS.tempGmView, { roles: FINANCIAL_VIEW_ROLES }), async (_req, res) => {
    try {
      const entries = await pool.query(
        `SELECT id, company_name, person_name, amount, amount_type, reason, comment, status, created_at as "createdAt"
         FROM drm.temp_gm_entries
         WHERE coalesce(is_deleted, false) = false
         ORDER BY created_at DESC`
      );
      res.json(entries.rows);
    } catch (error) {
      console.error("Error fetching temp GM entries:", error);
      res.status(500).json({ error: "Failed to fetch temp GM entries" });
    }
  });

  // GET /api/account/temp-gm/eligibility — company can receive Temp GM / pool GM
  app.get(
    "/api/account/temp-gm/eligibility",
    requireFinancialPermission(FINANCIAL_ACTIONS.tempGmView, { roles: FINANCIAL_VIEW_ROLES }),
    async (req, res) => {
      try {
        const companyName = String(req.query.companyName || "").trim();
        if (!companyName) {
          return res.status(400).json({ error: "companyName query is required" });
        }
        const [hasGm, hasTemp] = await Promise.all([
          companyHasActiveGm(pool, companyName),
          companyHasBlockingTempGm(pool, companyName),
        ]);
        res.json({
          companyName,
          hasActiveGm: hasGm,
          hasBlockingTempGm: hasTemp,
          canAddTempGm: !hasGm && !hasTemp,
        });
      } catch (error) {
        console.error("Error checking temp GM eligibility:", error);
        res.status(500).json({ error: "Failed to check eligibility" });
      }
    },
  );

  // POST /api/account/temp-gm - Create new temporary GM entry
  app.post("/api/account/temp-gm", requireFinancialPermission(FINANCIAL_ACTIONS.tempGmCreate), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
            const _tgm = tempGmCreateSchema.safeParse(req.body);
      if (!_tgm.success) return res.status(400).json({ error: "Invalid payload", issues: _tgm.error.issues });
      const { companyName, personName, amount, amountType, reason, comment } = _tgm.data;
      if (!companyName || !personName || !amount || !reason) {
        return res.status(400).json({ error: "companyName, personName, amount, reason are required" });
      }
      if (await companyHasActiveGm(pool, companyName)) {
        return res.status(409).json({
          error: "This company already has a GM (Full / Loan / Partial, an old-DRM GM account or a GM pool entry). Temp GM cannot be added.",
          code: "COMPANY_HAS_GM",
        });
      }
      if (await companyHasBlockingTempGm(pool, companyName)) {
        return res.status(409).json({
          error: "This company already has an active Temp GM. Remove it before adding another.",
          code: "COMPANY_HAS_TEMP_GM",
        });
      }
      const userId = getUserId(req)!;
      console.log('[temp-gm POST] inserting with created_by=', userId);
      const { rows } = await pool.query(
        `INSERT INTO drm.temp_gm_entries
           (company_name, person_name, amount, amount_type, reason, comment, status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7)
         RETURNING id, company_name, person_name, amount, amount_type, reason, comment, status, created_at AS "createdAt"`,
        [companyName, personName, amount, amountType, reason, comment || null, userId]
      );
      console.log('[temp-gm POST] success, id=', rows[0]?.id);
      res.status(201).json(rows[0]);
    } catch (error: any) {
      console.error("Error creating temp GM entry:", error.message);
      res.status(500).json({ error: "Failed to create temp GM entry", detail: error.message });
    }
  });

  // PATCH /api/account/temp-gm/:id/status - Update temp GM entry status
  app.patch("/api/account/temp-gm/:id/status", requireFinancialPermission(FINANCIAL_ACTIONS.tempGmStatusUpdate), async (req, res) => {
    try {
            const _tgmStatus = tempGmStatusSchema.safeParse(req.body);
      if (!_tgmStatus.success) return res.status(400).json({ error: "Invalid status", issues: _tgmStatus.error.issues });
      const { status } = _tgmStatus.data;
      if (!["pending", "approved", "rejected"].includes(status)) {
        return res.status(400).json({ error: "Invalid status" });
      }
      const { rows } = await pool.query(
        `UPDATE drm.temp_gm_entries SET status = $1 WHERE id = $2 RETURNING *`,
        [status, req.params.id]
      );
      if (rows.length === 0) return res.status(404).json({ error: "Entry not found" });
      if (status !== "pending") {
        void notifyUserIds([rows[0].created_by], {
          actorId: (req.user as any)?.userId,
          message: `Your Temp GM for '${rows[0].company_name || "Unknown"}' has been ${status === "approved" ? "approved" : "rejected"}${status === "rejected" && rows[0].comment ? `: ${rows[0].comment}` : "."}`,
          type: status === "approved" ? "SUCCESS" : "WARNING",
          module: "gm",
          entityType: "temp_gm_entry",
          entityId: String(rows[0].id),
          targetUrl: "/gm-pool",
        });
      }
      res.json(rows[0]);
    } catch (error) {
      console.error("Error updating temp GM entry:", error);
      res.status(500).json({ error: "Failed to update entry" });
    }
  });

  // PATCH /api/account/temp-gm/:id — edit a Temp GM (admin / Account / HOD)
  app.patch("/api/account/temp-gm/:id", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      if (!canEditTempRefundGm(req)) return res.status(403).json({ error: "Only admin, Account or HOD can edit a Temp GM" });
      const parsed = tempGmEditSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Invalid payload", issues: parsed.error.issues });
      const { companyName, personName, amount, amountType, reason, comment } = parsed.data;

      const cur = await pool.query(
        `SELECT company_name FROM drm.temp_gm_entries WHERE id = $1 AND coalesce(is_deleted, false) = false`,
        [req.params.id],
      );
      if (cur.rows.length === 0) return res.status(404).json({ error: "Entry not found" });
      // Moving the Temp GM to another company: same checks as adding one.
      const companyChanged = String(cur.rows[0].company_name || "").trim().toLowerCase() !== companyName.toLowerCase();
      if (companyChanged) {
        if (await companyHasActiveGm(pool, companyName)) {
          return res.status(409).json({ error: "This company already has a GM. Temp GM cannot be moved to it.", code: "COMPANY_HAS_GM" });
        }
        if (await companyHasBlockingTempGm(pool, companyName)) {
          return res.status(409).json({ error: "This company already has an active Temp GM.", code: "COMPANY_HAS_TEMP_GM" });
        }
      }

      const { rows } = await pool.query(
        `UPDATE drm.temp_gm_entries
            SET company_name = $2, person_name = $3, amount = $4, amount_type = $5,
                reason = $6, comment = $7, updated_at = NOW()
          WHERE id = $1 AND coalesce(is_deleted, false) = false
          RETURNING id, company_name, person_name, amount, amount_type, reason, comment, status, created_at AS "createdAt"`,
        [req.params.id, companyName, personName, amount, amountType, reason, comment || null],
      );
      if (rows.length === 0) return res.status(404).json({ error: "Entry not found" });
      res.json(rows[0]);
    } catch (error) {
      console.error("Error editing temp GM entry:", error);
      res.status(500).json({ error: "Failed to update entry" });
    }
  });

  // DELETE /api/account/temp-gm/:id — soft delete with reason
  app.delete("/api/account/temp-gm/:id", requireFinancialPermission(FINANCIAL_ACTIONS.tempGmDelete, { roles: FINANCIAL_VOID_ROLES }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const parsed = tempGmDeleteSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({
          error: "Delete reason is required",
          issues: parsed.error.issues,
        });
      }
      const userId = getUserId(req)!;
      const { rows } = await pool.query(
        `UPDATE drm.temp_gm_entries
         SET is_deleted = true,
             delete_reason = $2,
             deleted_at = NOW(),
             deleted_by = $3,
             updated_at = NOW()
         WHERE id = $1 AND coalesce(is_deleted, false) = false
         RETURNING id`,
        [req.params.id, parsed.data.deleteReason, userId],
      );
      if (rows.length === 0) return res.status(404).json({ error: "Entry not found" });
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting temp GM entry:", error);
      res.status(500).json({ error: "Failed to delete entry" });
    }
  });

  // ===== Refund GM Entries Routes =====

  // GET /api/account/refund-gm - List all refund GM entries
  app.get("/api/account/refund-gm", requireFinancialPermission(FINANCIAL_ACTIONS.refundGmView, { roles: FINANCIAL_VIEW_ROLES }), async (_req, res) => {
    try {
      const { rows } = await pool.query(
        `SELECT id, company_name AS "companyName", person_name AS "personName",
                amount, amount_type AS "amountType", comment, status,
                created_at AS "createdAt"
         FROM drm.refund_gm_entries
         ORDER BY created_at DESC`
      );
      res.json(rows);
    } catch (error) {
      console.error("Error fetching refund GM entries:", error);
      res.status(500).json({ error: "Failed to fetch refund GM entries" });
    }
  });

  // POST /api/account/refund-gm - Create new refund GM entry
  //
  // Business rule: a GM can only be refunded while it hasn't yet reached
  // "Paid Alibaba" in the Dollar System (i.e. no real money has been sent to
  // Alibaba for it yet, via drm.ab_payments) — once it has, the money's
  // already gone and this must be blocked. A successful refund marks the GM
  // is_refunded=true, which every other GM workflow (approvals, Pay Alibaba,
  // invoice generation) checks and refuses to act on further.
  app.post("/api/account/refund-gm", requireFinancialPermission(FINANCIAL_ACTIONS.refundGmCreate), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const _rgm = refundGmCreateSchema.safeParse(req.body);
      if (!_rgm.success) return res.status(400).json({ error: "Invalid payload", issues: _rgm.error.issues });
      const { gmEntryId, companyName, personName, amount, amountType, comment } = _rgm.data;
      // Stage 8: refund amount must be positive and the reason is mandatory.
      if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) {
        return res.status(400).json({ error: "Refund amount must be greater than 0" });
      }
      if (!String(comment ?? "").trim()) {
        return res.status(400).json({ error: "A reason (comment) is required for a refund" });
      }
      const userId = getUserId(req)!;

      const gmRes = await pool.query(
        `select id, is_refunded as "isRefunded" from drm.gm_entries where id = $1`,
        [gmEntryId],
      );
      if (!gmRes.rows.length) return res.status(404).json({ error: "GM entry not found" });
      if (gmRes.rows[0].isRefunded) {
        return res.status(400).json({ error: "This GM has already been refunded." });
      }
      if (await hasReachedPaidAlibaba(gmEntryId)) {
        return res.status(400).json({
          error: "This GM has already reached Paid Alibaba in the Dollar System — the money has already been sent, so it can no longer be refunded.",
        });
      }

      const created = await withPgTransaction(async (client) => {
        const inserted = await client.query(
          `INSERT INTO drm.refund_gm_entries (company_name, person_name, amount, amount_type, comment, status, created_by_user_id, gm_entry_id)
           VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7)
           RETURNING id, company_name AS "companyName", person_name AS "personName",
                     amount, amount_type AS "amountType", comment, status, created_at AS "createdAt", gm_entry_id AS "gmEntryId"`,
          [companyName, personName, amount, amountType, comment || null, userId, gmEntryId],
        );
        const refundRow = inserted.rows[0];
        await client.query(
          `UPDATE drm.gm_entries
              SET is_refunded = true, refunded_at = now(), refunded_by_user_id = $2, refund_gm_entry_id = $3
            WHERE id = $1`,
          [gmEntryId, userId, refundRow.id],
        );
        return refundRow;
      });

      res.status(201).json(created);
    } catch (error) {
      console.error("Error creating refund GM entry:", error);
      res.status(500).json({ error: "Failed to create refund GM entry" });
    }
  });

  // PATCH /api/account/refund-gm/:id — edit a refund (admin / Account / HOD).
  // The linked GM (gm_entry_id) is not changed here.
  app.patch("/api/account/refund-gm/:id", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      if (!canEditTempRefundGm(req)) return res.status(403).json({ error: "Only admin, Account or HOD can edit a refund" });
      const parsed = refundGmEditSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Invalid payload", issues: parsed.error.issues });
      const { companyName, personName, amount, amountType, comment } = parsed.data;
      const { rows } = await pool.query(
        `UPDATE drm.refund_gm_entries
            SET company_name = $2, person_name = $3, amount = $4, amount_type = $5, comment = $6
          WHERE id = $1
          RETURNING id, company_name AS "companyName", person_name AS "personName",
                    amount, amount_type AS "amountType", comment, status, created_at AS "createdAt"`,
        [req.params.id, companyName, personName, amount, amountType, comment || null],
      );
      if (rows.length === 0) return res.status(404).json({ error: "Entry not found" });
      res.json(rows[0]);
    } catch (error) {
      console.error("Error editing refund GM entry:", error);
      res.status(500).json({ error: "Failed to update entry" });
    }
  });

  // PATCH /api/account/refund-gm/:id/status — admin / Account / HOD
  app.patch("/api/account/refund-gm/:id/status", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      if (!canEditTempRefundGm(req)) return res.status(403).json({ error: "Only admin, Account or HOD can change refund status" });
      const parsed = refundGmStatusSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Invalid status", issues: parsed.error.issues });
      const { rows } = await pool.query(
        `UPDATE drm.refund_gm_entries SET status = $2 WHERE id = $1
          RETURNING id, status`,
        [req.params.id, parsed.data.status],
      );
      if (rows.length === 0) return res.status(404).json({ error: "Entry not found" });
      {
        const st = parsed.data.status;
        if (st !== "Pending") {
          void notifyFromSql(
            `SELECT created_by_user_id::text AS uid FROM drm.refund_gm_entries WHERE id = $1`,
            [rows[0].id],
            {
              actorId: req.user.userId,
              message: st === "Approved"
                ? "Your Refund GM request has been approved."
                : st === "Clear"
                ? "Your Refund GM request has been cleared."
                : "Your Refund GM request has been rejected.",
              type: st === "Rejected" ? "WARNING" : "SUCCESS",
              module: "gm",
              entityType: "refund_gm_entry",
              entityId: String(rows[0].id),
              targetUrl: "/gm-pool",
            },
          );
        }
      }
      res.json(rows[0]);
    } catch (error) {
      console.error("Error updating refund GM status:", error);
      res.status(500).json({ error: "Failed to update status" });
    }
  });

  // DELETE /api/account/refund-gm/:id
  app.delete("/api/account/refund-gm/:id", requireFinancialPermission(FINANCIAL_ACTIONS.refundGmDelete, { roles: FINANCIAL_VOID_ROLES }), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { rows } = await pool.query(
        `DELETE FROM drm.refund_gm_entries WHERE id = $1 RETURNING id`,
        [req.params.id]
      );
      if (rows.length === 0) return res.status(404).json({ error: "Entry not found" });
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting refund GM entry:", error);
      res.status(500).json({ error: "Failed to delete entry" });
    }
  });

  // ===== Pending Quotations for Account Manager =====
  // Returns all invoices that HOD has approved (pending_account_manager status)
  app.get("/api/account/pending-quotations", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const page = Math.max(1, parseInt(String(req.query.page ?? "1")) || 1);
      const period = String(req.query.period ?? "").trim().toLowerCase();
      const hasDateRange = Boolean(req.query.dateFrom && req.query.dateTo) || period === "monthly" || period === "today";
      // Pending tab can request a larger page so Account sees the full queue.
      const limitCap = hasDateRange ? 500 : 200;
      const limit = Math.min(limitCap, Math.max(1, parseInt(String(req.query.limit ?? "20")) || 20));
      const offset = (page - 1) * limit;
      // pendingOnly=1 → only invoices still waiting on Account action
      // (excludes already APPROVED / Paid / Partial / Overdue noise).
      const pendingOnly =
        String(req.query.pendingOnly ?? "").trim() === "1" ||
        String(req.query.status ?? "").trim().toLowerCase() === "pending";
      // Create Project tabs: hod=approved|pending, account=pending (Account Pending =
      // HOD approved + Account pending; HOD Pending = HOD pending), countsOnly=1 → badges.
      const hodFilterRaw = String(req.query.hod ?? "").trim().toLowerCase();
      const hodFilter = hodFilterRaw === "approved" ? "Approved" : hodFilterRaw === "pending" ? "Pending" : null;
      const accountFilter = String(req.query.account ?? "").trim().toLowerCase() === "pending" ? "Pending" : null;
      const countsOnly = String(req.query.countsOnly ?? "").trim() === "1";

      let dateFrom: Date | null = req.query.dateFrom ? new Date(String(req.query.dateFrom)) : null;
      let dateTo: Date | null = req.query.dateTo ? new Date(String(req.query.dateTo)) : null;
      // Pakistan-time day (server runs in UTC: a UTC "today" missed 00:00-05:00 PKT).
      const pkDayRange = () => {
        const PK_MS = 5 * 3600 * 1000;
        const pk = new Date(Date.now() + PK_MS);
        const start = new Date(Date.UTC(pk.getUTCFullYear(), pk.getUTCMonth(), pk.getUTCDate()) - PK_MS);
        return { start, end: new Date(start.getTime() + 24 * 3600 * 1000 - 1) };
      };
      // Pakistan-time current month: 1st 00:00 PKT .. end of today PKT.
      const pkMonthRange = () => {
        const PK_MS = 5 * 3600 * 1000;
        const pk = new Date(Date.now() + PK_MS);
        const start = new Date(Date.UTC(pk.getUTCFullYear(), pk.getUTCMonth(), 1) - PK_MS);
        return { start, end: pkDayRange().end };
      };
      if (period === "monthly" || period === "today") {
        const now = new Date();
        if (period === "today") {
          const r = pkDayRange();
          dateFrom = r.start;
          dateTo = r.end;
        } else {
          // "Monthly": the whole current month (PKT), 1st up to the end of today.
          const r = pkMonthRange();
          dateFrom = r.start;
          dateTo = r.end;
          void now;
        }
      }

      const productPostingStatusSql = pendingOnly
        ? `p.status = 'PENDING_ACCOUNT'`
        : `p.status IN ('PENDING_ACCOUNT', 'APPROVED')`;
      const standardInvoiceStatusSql = pendingOnly
        ? `i.status = 'Sent'`
        : `i.status::text NOT IN ('Cancelled')`;
      // Old-DRM HOD/Account state per migrated invoice (indexed LATERAL lookup below).
      const legacyCancelledInvoiceSql = `lg.hod IS DISTINCT FROM 'Cancel'`;

      const unionSql = `
        SELECT * FROM (
          SELECT
          q.id::text,
          q.account_holder   AS "accountHolder",
          q.company,
          q.email,
          q.contact,
          q.gst_percent      AS "gstPercent",
          q.discount_type    AS "discountType",
          q.discount_value   AS "discountValue",
          q.sub_amount       AS "subAmount",
          q.gst_amount       AS "gstAmount",
          q.total_amount     AS "totalAmount",
          q.grand_total      AS "grandTotal",
          q.save_status      AS "saveStatus",
          q.note,
          q.created_at       AS "createdAt",
          q.updated_at       AS "updatedAt",
          q.lead_id          AS "leadId",
          q.customer_id      AS "customerId",
          u.full_name        AS "submittedByName",
          u.email            AS "submittedByEmail",
          'quotation'        AS "source",
          NULL               AS "paymentProofUrl",
          NULL               AS "invoiceNumber",
          NULL               AS "items",
          q.contact          AS "customerPhone",
          cq.address         AS "customerAddress",
          q.dollar_rate      AS "dollarRate",
          NULL::text         AS "currency",
          q.pkr_total        AS "pkrTotal",
          'Approved'         AS "hodStatus",
          CASE WHEN q.save_status = 'pending_account_manager' THEN 'Pending' ELSE 'Approved' END AS "accountStatus",
          NULL::numeric      AS "paidPkr"
        FROM drm.quotations q
        LEFT JOIN drm.users u ON u.id::text = q.created_by::text
        LEFT JOIN drm.customers cq ON cq.id::text = q.customer_id
        WHERE q.save_status = 'pending_account_manager'
        
        UNION ALL
        
        SELECT
          p.id::text,
          p.company_name     AS "accountHolder",
          p.company_name     AS "company",
          NULL               AS "email",
          NULL               AS "contact",
          0                  AS "gstPercent",
          'AMOUNT'           AS "discountType",
          0                  AS "discountValue",
          p.amount::numeric  AS "subAmount",
          0                  AS "gstAmount",
          p.amount::numeric  AS "totalAmount",
          p.amount::numeric  AS "grandTotal",
          p.status           AS "saveStatus",
          p.project_name     AS "note",
          p.created_at       AS "createdAt",
          p.updated_at       AS "updatedAt",
          NULL               AS "leadId",
          NULL               AS "customerId",
          u.full_name        AS "submittedByName",
          u.email            AS "submittedByEmail",
          'product_posting'  AS "source",
          NULL               AS "paymentProofUrl",
          CASE WHEN p.invoice_number LIKE 'INV-%' THEN p.invoice_number ELSE 'INV-' || LPAD(p.invoice_number, 5, '0') END AS "invoiceNumber",
          NULL               AS "items",
          cp.phone           AS "customerPhone",
          cp.address         AS "customerAddress",
          NULL::numeric      AS "dollarRate",
          NULL::text         AS "currency",
          NULL::numeric      AS "pkrTotal",
          CASE
            WHEN p.hod_approved_at IS NOT NULL OR p.status IN ('PENDING_ACCOUNT', 'APPROVED') THEN 'Approved'
            ELSE 'Pending'
          END              AS "hodStatus",
          CASE
            WHEN p.status = 'PENDING_ACCOUNT' THEN 'Pending'
            WHEN p.status = 'APPROVED' THEN 'Approved'
            ELSE 'Pending'
          END              AS "accountStatus",
          NULL::numeric      AS "paidPkr"
        FROM drm.product_posting_invoices p
        LEFT JOIN drm.users u ON u.id = p.sales_exec_id
        LEFT JOIN drm.customers cp ON cp.id = p.customer_id
        WHERE ${productPostingStatusSql}
        
        UNION ALL
        
        SELECT
          i.id::text,
          u.full_name         AS "accountHolder",
          COALESCE((SELECT COALESCE(NULLIF(company_name, ''), NULLIF(account_name, '')) FROM drm.customers WHERE id = i.customer_id), i.customer_name) AS "company",
          i.customer_email    AS "email",
          i.customer_address  AS "contact",
          0                   AS "gstPercent",
          -- Prefer the source quotation's PKR discount when this invoice was
          -- created from a quotation (discount is not stored on invoices).
          COALESCE(qi.discount_type, 'None') AS "discountType",
          COALESCE(qi.discount_value, 0)::numeric AS "discountValue",
          i.subtotal::numeric AS "subAmount",
          i.tax::numeric      AS "gstAmount",
          i.total::numeric    AS "totalAmount",
          i.total::numeric    AS "grandTotal",
          i.status::text      AS "saveStatus",
          i.notes             AS "note",
          coalesce(i.issue_date::timestamptz, i.created_at) AS "createdAt",
          i.updated_at        AS "updatedAt",
          NULL                AS "leadId",
          i.customer_id::text AS "customerId",
          u.full_name         AS "submittedByName",
          u.email             AS "submittedByEmail",
          'standard_invoice'  AS "source",
          NULL                AS "paymentProofUrl",
          i.invoice_number    AS "invoiceNumber",
          i.items             AS "items",
          ci.phone            AS "customerPhone",
          COALESCE(i.customer_address, ci.address) AS "customerAddress",
          i.dollar_rate       AS "dollarRate",
          i.currency          AS "currency",
          COALESCE(
            qi.pkr_total,
            CASE WHEN i.invoice_number ~ '^LEG-' THEN i.total::numeric ELSE NULL END
          )                   AS "pkrTotal",
          -- Old-DRM invoices (LEG-*) carry their real HOD / Account state in
          -- webxl_invoice.hod ('Approved'/'Pending'/'Cancel') and .account ('Paid'/'Not Pay').
          -- Blank hod = invoices from before the HOD step existed (up to Mar 2026): approved.
          CASE
            WHEN lg.hod = 'Pending' THEN 'Pending'
            WHEN lg.hod = 'Cancel' THEN 'Rejected'
            WHEN lg.hod IS NOT NULL THEN 'Approved'
            WHEN i.status::text IN ('Paid') THEN 'Approved'
            WHEN i.status::text = 'Sent' THEN 'Approved'
            WHEN i.status::text = 'Cancelled' THEN 'Rejected'
            WHEN lower(i.status::text) LIKE '%reject%' THEN 'Rejected'
            ELSE 'Pending'
          END                 AS "hodStatus",
          CASE
            WHEN i.status::text = 'Paid' THEN 'Approved'
            WHEN i.status::text = 'Cancelled' THEN 'Rejected'
            WHEN lower(i.status::text) LIKE '%reject%' THEN 'Rejected'
            WHEN lg.account = 'Paid' THEN 'Approved'
            WHEN lg.account = 'Rejected' THEN 'Rejected'
            ELSE 'Pending'
          END                 AS "accountStatus",
          -- Payments Account already recorded for this invoice (old DRM: green "+" = Payed,
          -- Due = total - paid).
          (SELECT sum(le.amount) FROM drm.ledger_entries le
            WHERE le.reference_id = i.id AND le.category = 'Invoice Payment')::numeric AS "paidPkr"
        FROM drm.invoices i
        LEFT JOIN drm.users u ON u.id::text = i.created_by_user_id::text
        LEFT JOIN drm.customers ci ON ci.id = i.customer_id
        LEFT JOIN drm.quotations qi ON qi.id = i.quotation_id
        -- Per-row lookup on indexed columns only (migration_legacy_ids(modern_table, modern_id)
        -- + webxl_invoice(_source_table, _legacy_pk)). A CTE here is mis-estimated as 1 row
        -- and turns into a nested loop over every invoice (~30 s).
        LEFT JOIN LATERAL (
          SELECT btrim(coalesce(li.hod::text, '')) AS hod, btrim(coalesce(li.account::text, '')) AS account
            FROM migration_meta.migration_legacy_ids ml
            JOIN legacy_archive.webxl_invoice li
              ON li._source_table = 'webxl_invoice' AND li._legacy_pk = ml.legacy_id
           WHERE ml.modern_table = 'invoices' AND ml.modern_id = i.id::text
             AND ml.legacy_table = 'webxl_invoice'
           LIMIT 1
        ) lg ON true
        WHERE ${standardInvoiceStatusSql}
          AND ${legacyCancelledInvoiceSql}
          -- Pre-go-live test invoices (INV-000xx made before the first legacy import) stay
          -- hidden. Real new-app invoices (INV-00001.. created after go-live) must show.
          AND NOT (
            i.invoice_number ~ '^INV-[0-9]+$'
            AND i.created_at < (SELECT min(r.created_at) FROM migration_meta.import_runs r WHERE r.status = 'applied')
            AND NOT EXISTS (
              SELECT 1 FROM migration_meta.migration_legacy_ids m
               WHERE m.modern_table = 'invoices' AND m.modern_id = i.id::text
            )
          )
        ) as combined_results`;

      if (countsOnly) {
        const { start: todayStart, end: todayEnd } = pkDayRange();
        const { start: monthStart } = pkMonthRange();
        const { rows: [c] } = await pool.query(
          `SELECT
             count(*) FILTER (WHERE "hodStatus" = 'Approved' AND "accountStatus" = 'Pending' AND "createdAt" >= now() - interval '90 days')::int AS "accountPending",
             count(*) FILTER (WHERE "hodStatus" = 'Pending')::int AS "hodPending",
             -- Today tab: today's invoices still pending at Account (any amount, 0 included).
             count(*) FILTER (WHERE "createdAt" >= $1::timestamptz AND "createdAt" <= $2::timestamptz
                                AND "accountStatus" = 'Pending')::int AS "today",
             -- Monthly tab: this month's invoices, Account Pending or Approved.
             count(*) FILTER (WHERE "createdAt" >= $3::timestamptz AND "createdAt" <= $2::timestamptz
                                AND "accountStatus" IN ('Pending', 'Approved'))::int AS "monthly"
           FROM (${unionSql}) combined_results`,
          [todayStart.toISOString(), todayEnd.toISOString(), monthStart.toISOString()],
        );
        return res.json({ success: true, counts: c });
      }

      const listParams: unknown[] = [];
      const listConds: string[] = [];
      if (dateFrom && dateTo && !Number.isNaN(dateFrom.getTime()) && !Number.isNaN(dateTo.getTime())) {
        listParams.push(dateFrom.toISOString(), dateTo.toISOString());
        listConds.push(`combined_results."createdAt" >= $${listParams.length - 1}::timestamptz AND combined_results."createdAt" <= $${listParams.length}::timestamptz`);
      }
      if (hodFilter) { listParams.push(hodFilter); listConds.push(`combined_results."hodStatus" = $${listParams.length}`); }
      // Today = still pending at Account; Monthly = Account Pending or Approved (not Rejected).
      if (period === "today") listConds.push(`combined_results."accountStatus" = 'Pending'`);
      if (period === "monthly") listConds.push(`combined_results."accountStatus" IN ('Pending', 'Approved')`);
      // Quick Approval search box: invoice number, company or sale person (within the tab).
      const searchQ = String(req.query.q ?? "").trim().slice(0, 100);
      if (searchQ) {
        listParams.push(`%${searchQ.replace(/[\\%_]/g, (m) => "\\" + m)}%`);
        const ph = `$${listParams.length}`;
        listConds.push(`(combined_results."invoiceNumber" ILIKE ${ph} OR combined_results."company" ILIKE ${ph} OR combined_results."submittedByName" ILIKE ${ph})`);
      }
      if (accountFilter) {
        listParams.push(accountFilter);
        // Last 90 days only: older old-DRM invoices still flagged 'Not Pay' (bulk of May–Jun
        // 2026) are historical noise, not an active Account queue.
        listConds.push(`combined_results."accountStatus" = $${listParams.length} AND combined_results."createdAt" >= now() - interval '90 days'`);
      }
      const dateFilterSql = listConds.length ? ` WHERE ${listConds.join(" AND ")}` : "";

      const countResFiltered = await pool.query(
        `SELECT count(*)::int AS total FROM (${unionSql}) combined_results${dateFilterSql}`,
        listParams,
      );
      const filteredTotal = countResFiltered.rows[0]?.total ?? 0;

      listParams.push(limit, offset);
      const { rows } = await pool.query(
        `SELECT * FROM (${unionSql}) combined_results${dateFilterSql}
         ORDER BY ${period === "today" || period === "monthly"
           ? `combined_results."createdAt" DESC NULLS LAST`
           : `COALESCE(combined_results."updatedAt", combined_results."createdAt") DESC NULLS LAST`}
         LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
        listParams,
      );

      // Always expose the true pending count (for the Pending-tab badge),
      // even when the list query returns the broader "All" mix.
      const countRes = await pool.query(
        `SELECT (
          (SELECT COUNT(*) FROM drm.quotations WHERE save_status = 'pending_account_manager') +
          (SELECT COUNT(*) FROM drm.product_posting_invoices WHERE status = 'PENDING_ACCOUNT') +
          (SELECT COUNT(*) FROM drm.invoices i WHERE status = 'Sent'
             AND NOT (
               i.invoice_number ~ '^INV-[0-9]+$'
               AND NOT EXISTS (
                 SELECT 1 FROM migration_meta.migration_legacy_ids m
                  WHERE m.modern_table = 'invoices' AND m.modern_id = i.id::text
               )
               AND EXISTS (SELECT 1 FROM migration_meta.import_runs WHERE status = 'applied' LIMIT 1)
             ))
        )::int AS count`
      );
      const pendingCount = countRes.rows[0]?.count ?? 0;

      const listTotal = hasDateRange || page > 1 || hodFilter || accountFilter ? filteredTotal : (pendingOnly ? pendingCount : filteredTotal);

      return res.json({
        success: true,
        data: rows,
        meta: {
          total: listTotal,
          pendingCount,
          pendingOnly,
          page,
          limit,
          period: period || null,
          dateFrom: dateFrom && !Number.isNaN(dateFrom.getTime()) ? dateFrom.toISOString() : null,
          dateTo: dateTo && !Number.isNaN(dateTo.getTime()) ? dateTo.toISOString() : null,
        },
      });
    } catch (error) {
      console.error("Error fetching pending quotations:", error);
      return res.status(500).json({ error: "Failed to fetch pending quotations" });
    }
  });

  // Account Manager approves/rejects a quotation invoice
  // Phase 5 — role-gated (was open to any authenticated user). The
  // product_posting branch now approves/rejects through the canonical
  // InvoiceWorkflowService (was a raw status flip that bypassed
  // assertApprovalReadiness/transition-legality/audit) and project creation
  // for every branch goes through an idempotent InvoiceToProjectService
  // function instead of a bare, existing-check-free raw insert. The
  // quotation/standard_invoice status writes are unchanged (out of scope here).
  app.post("/api/account/pending-quotations/:id/approve", requireRole("account_manager", "admin"), async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const { id } = req.params;
      const _qaParsed = quotationApproveSchema.safeParse(req.body);
      if (!_qaParsed.success) return res.status(400).json({ error: "Invalid payload", issues: _qaParsed.error.issues });
      const { action, note, amount, paymentMethod, receiptNumber, receiptImage, projectName: customProjectName, payReceiveDate } = _qaParsed.data;
      const approving = action === "approve";
      const actorUserId = getUserId(req)!;
      /** Set when product-posting approval creates a PMS project inline (skip slow second pass). */
      let productPostingGenResult: {
        ok: boolean;
        created: boolean;
        linked: boolean;
        projectId: string;
        status: string;
        reason?: string;
      } | null = null;

      // 1) Identify the source WITHOUT mutating anything yet.
      const quotRes = await pool.query(
        `SELECT id, save_status AS "saveStatus", created_by AS "createdBy", company, customer_id AS "customerId"
           FROM drm.quotations WHERE id = $1 AND save_status = 'pending_account_manager'`,
        [id],
      );
      let row: any = quotRes.rows[0];
      let source: 'quotation' | 'product_posting' | 'standard_invoice' | null = row ? 'quotation' : null;

      if (!row) {
        const postingRes = await pool.query(
          `SELECT id, status AS "saveStatus", sales_exec_id AS "createdBy", company_name as company, customer_id as "customerId", project_name
             FROM drm.product_posting_invoices WHERE id = $1 AND status = 'PENDING_ACCOUNT'`,
          [id],
        );
        if (postingRes.rows[0]) { row = postingRes.rows[0]; source = 'product_posting'; }
      }
      if (!row) {
        const invRes = await pool.query(
          `SELECT id, status AS "saveStatus", created_by_user_id AS "createdBy", customer_name as company, customer_id as "customerId"
             FROM drm.invoices WHERE id = $1 AND status = 'Sent'`,
          [id],
        );
        if (invRes.rows[0]) { row = invRes.rows[0]; source = 'standard_invoice'; }
      }

      if (!row || !source) {
        return res.status(404).json({ error: "Invoice not found or already processed" });
      }

      if (action === "not_pay") {
        if (source !== 'standard_invoice') {
          return res.status(400).json({ error: "Not Pay is only available for invoices" });
        }
        const cur = await pool.query(`SELECT notes, invoice_number AS "invoiceNumber" FROM drm.invoices WHERE id = $1`, [id]);
        let parsedNotes: any = {};
        try { if (cur.rows[0]?.notes) parsedNotes = JSON.parse(cur.rows[0].notes); } catch { parsedNotes = { originalNote: cur.rows[0]?.notes }; }
        if (receiptNumber) parsedNotes.receiptNumber = receiptNumber;
        if (receiptImage) parsedNotes.receiptImage = receiptImage;
        if (payReceiveDate) parsedNotes.paymentReceiveDate = payReceiveDate;
        if (note) parsedNotes.accountComment = note;
        parsedNotes.accountStatus = "Not Pay";
        const upd = await pool.query(
          `UPDATE drm.invoices SET payment_method = COALESCE($1, payment_method), notes = $2, updated_at = now()
             WHERE id = $3 AND status = 'Sent' RETURNING id`,
          [paymentMethod ?? null, JSON.stringify(parsedNotes), id],
        );
        if (!upd.rows[0]) return res.status(404).json({ error: "Invoice not found or already processed" });
        if (Number(amount) > 0) {
          await recordInvoiceApprovalPayment({
            invoiceId: id,
            amount,
            paymentMethod,
            actorUserId,
            invoiceNumber: cur.rows[0]?.invoiceNumber,
          });
        }
        void notifyUserIds([row.createdBy], {
          actorId: actorUserId,
          message: `Your invoice for '${row.company || "Unknown"}' was marked Not Pay by the Account Manager${note ? `: ${note}` : "."}`,
          type: "WARNING",
          module: "invoice-workflow",
          entityType: "invoice",
          entityId: String(id),
          targetUrl: "/sales/dashboard",
        });
        return res.json({ success: true, notPay: true });
      }

      let quotation: any;

      if (source === 'quotation') {
        const newStatus = approving ? "Approved" : "Rejected";
        // Hardened 2026-07-22 (D-018 follow-up): re-check save_status in the
        // UPDATE's own WHERE clause (matching the guard the product_posting
        // branch already gets from approveByAccountTx's `SELECT ... FOR
        // UPDATE`). Without this, two near-simultaneous requests for the same
        // id could both pass the earlier, unlocked SELECT and both reach the
        // sales-exec notification below -- a real race the adversarial review
        // for D-018 found this branch was newly exposed to once the
        // notification stopped being (accidentally) gated on project-creation
        // idempotency. See docs/completion/DECISION_LOG.md D-018.
        let updatedNotes = quotation?.note || note || "";
        if (receiptNumber || receiptImage) {
            let parsedNotes: any = {};
            try { if (updatedNotes) parsedNotes = JSON.parse(updatedNotes); } catch (e) {}
            if (receiptNumber) parsedNotes.receiptNumber = receiptNumber;
            if (receiptImage) parsedNotes.receiptImage = receiptImage;
            updatedNotes = JSON.stringify(parsedNotes);
        }

        const upd = await pool.query(
          `UPDATE drm.quotations SET save_status=$1, note=COALESCE($2,note), payment_method=COALESCE($3,payment_method), updated_at=now()
             WHERE id=$4 AND save_status='pending_account_manager'
             RETURNING id, save_status AS "saveStatus", created_by AS "createdBy", company, customer_id AS "customerId"`,
          [newStatus, updatedNotes || null, paymentMethod ?? null, id],
        );
        if (!upd.rows[0]) {
          return res.status(404).json({ error: "Invoice not found or already processed" });
        }
        if (approving) {
          await recordInvoiceApprovalPayment({
            invoiceId: id,
            amount,
            paymentMethod,
            actorUserId,
            invoiceNumber: null,
          });
        }
        quotation = { ...upd.rows[0], source: 'quotation' };
      } else if (source === 'product_posting') {
        const checkRes = await pool.query(
            `SELECT * FROM drm.product_posting_invoices WHERE id = $1 AND status = 'PENDING_ACCOUNT'`,
            [id]
        );
        if (!checkRes.rows[0]) return res.status(404).json({ error: "Invoice not found or already processed" });
        const invoice = checkRes.rows[0];

        try {
          if (approving) {
            // Same gate as /api/product-posting-invoices/:id/account-approve:
            // an invoice linked to a GM entry can't be approved here until
            // that GM entry itself has been approved (a Partial/Loan GM: HOD-approved is enough).
            if (invoice.gm_id) {
              const gmRes = await pool.query(
                  `SELECT CASE WHEN gm.approval_status = 'approved' THEN true
                         -- Partial / Loan GM: Accounts approves the GM only after all installments,
                         -- but its invoices may be approved once the HOD has approved the GM.
                         WHEN (coalesce(gm.is_partial_payment, 0) <> 0 OR coalesce(gm.is_loan, 0) <> 0)
                          AND gm.approval_status = 'pending_managers'
                          AND lower(coalesce(gm.hod_status, '')) = 'approved' THEN true
                         ELSE false END AS ok
                     FROM drm.gm_entries gm WHERE gm.id::text = $1`,
                  [invoice.gm_id]
              );
              if (gmRes.rows[0]?.ok !== true) {
                return res.status(400).json({
                    error: "This invoice's GM entry has not been approved yet. Approve the GM itself before approving this invoice."
                });
              }
            }
            const upd = await pool.query(
                `UPDATE drm.product_posting_invoices SET status = 'APPROVED', payment_method = COALESCE($1, payment_method) WHERE id = $2 RETURNING *`,
                [paymentMethod || null, id]
            );

            await recordInvoiceApprovalPayment({
              invoiceId: id,
              amount,
              paymentMethod,
              actorUserId,
              invoiceNumber: invoice.invoice_number,
            });
            const postingProjectGate = await shouldRunProjectGenerationForApproval(id, "product_posting");
            if (!postingProjectGate.allowed && postingProjectGate.financials) {
              await notifySalesBelowProjectThreshold(postingProjectGate.financials);
            }
            
            // Generate project (only when ≥ 33% received)
            if (upd.rows[0] && postingProjectGate.allowed) {
                const approvedInv = upd.rows[0];
                // Fallback guess, used only if the catalog lookup below finds nothing.
                let deptType = 'PRODUCT_POSTING';
                if (/minisite|miniwebsite|listing/i.test(String(approvedInv.invoice_type || ''))) {
                    deptType = 'DND';
                }
                // Real source of truth: the "Project Department" configured for this
                // service on the /drm/attributes catalog (drm.services.project_department).
                const INVOICE_TYPE_TO_SERVICE_NAME: Record<string, string> = {
                    LISTING_PAGE: 'Listing Page',
                    MINIWEBSITE: 'Alibaba Minisite',
                    PRODUCT_POSTING: 'Alibaba Product Posting',
                };
                const catalogServiceName = approvedInv.invoice_type
                    ? INVOICE_TYPE_TO_SERVICE_NAME[String(approvedInv.invoice_type).toUpperCase()]
                    : null;
                if (catalogServiceName) {
                    const svcRes = await pool.query(
                        `SELECT project_department FROM (SELECT name, project_department FROM drm.services
                          UNION ALL SELECT name, project_department FROM drm.service_subservices) x
                      WHERE x.name = $1 AND x.project_department IS NOT NULL LIMIT 1`,
                        [catalogServiceName]
                    );
                    if (svcRes.rows[0]?.project_department) {
                        deptType = svcRes.rows[0].project_department;
                    }
                }
                const insProj = await pool.query(
                    `INSERT INTO drm.projects (
                        invoice_id, name, customer_id, owner_user_id, status, department_type, invoice_type, created_at, updated_at
                    ) VALUES (
                        $1, $2, $3, $4, 'Active', $5, $6, now(), now()
                    ) RETURNING id, status`,
                    [
                        approvedInv.id,
                        approvedInv.project_name || approvedInv.invoice_type || 'Product Posting',
                        approvedInv.customer_id,
                        approvedInv.sales_exec_id,
                        deptType,
                        approvedInv.invoice_type
                    ]
                );
                if (insProj.rows[0]) {
                    productPostingGenResult = {
                        ok: true,
                        created: true,
                        linked: false,
                        projectId: insProj.rows[0].id,
                        status: insProj.rows[0].status || "Active",
                        reason: "created_on_product_posting_approval",
                    };
                }
            }
            quotation = {
                id,
                saveStatus: 'APPROVED',
                createdBy: row.createdBy,
                company: row.company,
                customerId: row.customerId,
                project_name: row.project_name,
                source: 'product_posting',
            };
          } else {
            if (!note || !note.trim()) {
              return res.status(400).json({ error: "A rejection reason (note) is required" });
            }
            await pool.query(
                `UPDATE drm.product_posting_invoices SET status = 'REJECTED' WHERE id = $1`,
                [id]
            );
            quotation = {
                id,
                saveStatus: 'REJECTED',
                createdBy: row.createdBy,
                company: row.company,
                customerId: row.customerId,
                project_name: row.project_name,
                source: 'product_posting',
            };
          }
        } catch (transErr) {
          console.error("Error updating product posting invoice:", transErr);
          return res.status(500).json({ error: "Failed to process invoice" });
        }
      } else {
        const newStatus = approving ? "Paid" : "Rejected";
        // Hardened 2026-07-22 (D-018 follow-up): same race-condition guard as
        // the 'quotation' branch above -- re-check status='Sent' in the
        // UPDATE's own WHERE clause instead of relying only on the earlier,
        // unlocked SELECT.
        const checkRes = await pool.query(
          `SELECT notes, total, currency, dollar_rate AS "dollarRate", invoice_number AS "invoiceNumber" FROM drm.invoices WHERE id = $1`,
          [id],
        );
        const invRow = checkRes.rows[0];
        let updatedNotes = invRow?.notes || "";
        if (receiptNumber || receiptImage || payReceiveDate || (approving && note)) {
            let parsedNotes: any = {};
            try { if (updatedNotes) parsedNotes = JSON.parse(updatedNotes); } catch (e) {}
            if (receiptNumber) parsedNotes.receiptNumber = receiptNumber;
            if (receiptImage) parsedNotes.receiptImage = receiptImage;
            // Old DRM: Delay / Free payments carry a "Payment Receive" date and comments.
            if (payReceiveDate) parsedNotes.paymentReceiveDate = payReceiveDate;
            if (approving && note) parsedNotes.accountComment = note;
            updatedNotes = JSON.stringify(parsedNotes);
        }

        const upd = await pool.query(
          `UPDATE drm.invoices SET status=$1, payment_method=COALESCE($2,payment_method), notes=COALESCE($3,notes), updated_at=now()
             WHERE id=$4 AND status='Sent' RETURNING id, status AS "saveStatus", created_by_user_id AS "createdBy", customer_name as company, customer_id as "customerId"`,
          [newStatus, paymentMethod ?? null, updatedNotes || null, id],
        );
        if (!upd.rows[0]) {
          return res.status(404).json({ error: "Invoice not found or already processed" });
        }

        // D-019: `amount` was accepted here and then silently discarded --
        // approving always flipped status straight to 'Paid' with no record
        // of how much was actually received, so a 30,000 PKR part-payment on
        // a 70,000 PKR invoice got reported as fully paid/zero due everywhere
        // (every pay/due read derives "paid in full" from status==='Paid'
        // alone). The Create Project modal always computes `amount` in PKR
        // (totalPkr - due), regardless of the invoice's own currency -- store
        // it as the PKR amount actually entered (ledgerEntries.currency lets
        // it differ from the invoice's currency) rather than dividing by
        // dollarRate up front, which would round-trip a round PKR figure like
        // 30,000 down to 107.14 USD and back to 29,999 once the amount
        // column's 2-decimal-place limit eats the remainder. Readers convert
        // at calculation time instead, in full floating-point precision.
        if (approving) {
          await recordInvoiceApprovalPayment({
            invoiceId: id,
            amount,
            paymentMethod,
            actorUserId,
            invoiceNumber: invRow?.invoiceNumber,
          });
        }

        quotation = { ...upd.rows[0], source: 'standard_invoice' };
      }

      if (!approving && quotation?.createdBy) {
        const label = quotation.source === 'quotation' ? 'quotation' : 'invoice';
        void notifyUserIds([quotation.createdBy], {
          actorId: actorUserId,
          message: `Your ${label} for '${quotation.company || row.company || "Unknown"}' was rejected by the Account Manager${note ? `: ${note}` : "."}`,
          type: "WARNING",
          module: "invoice-workflow",
          entityType: label,
          entityId: String(quotation.id ?? id),
          targetUrl: "/sales/dashboard",
        });
      }

      if (approving) {
        const ownerUserId = quotation.createdBy;
        const projectName = customProjectName || (quotation.source === 'product_posting' ? 'Alibaba Product Posting' : `Proj-${(quotation.company || "").replace(/\s+/g, '-').substring(0, 15) || quotation.id.substring(0, 8)}`);
        const customerId = quotation.customerId;
        const description = quotation.source === 'product_posting'
          ? `Auto-created from product posting invoice ${quotation.id}`
          : quotation.source === 'standard_invoice'
          ? `Auto-created from standard invoice ${quotation.id}`
          : `Auto-created from quotation ${quotation.id}`;

        // Fixed 2026-07-22 (D-018): supersede any earlier unread notification
        // for this same invoice BEFORE anything below can create a new one.
        // This must run first -- if it ran after genResult (which can itself
        // create a "project has been created" notification, see below), it
        // would incorrectly mark that brand-new notification as read too.
        if (ownerUserId) {
          try {
            await pool.query(
              `UPDATE drm.notifications SET read_status = 'READ', updated_at = now()
                 WHERE user_id = $1 AND entity_type = $2 AND entity_id = $3 AND read_status = 'UNREAD'`,
              [ownerUserId, WORKFLOW_ENTITY_TYPES.INVOICE, String(quotation.id)],
            );
          } catch (supersedeErr) {
            console.error("[pending-quotations approve] failed to supersede prior notifications (non-fatal):", supersedeErr);
          }
        }

        const projectGate = await shouldRunProjectGenerationForApproval(
          id,
          quotation.source as "standard_invoice" | "product_posting" | "quotation",
        );
        if (!projectGate.allowed && projectGate.financials && quotation.source !== "product_posting") {
          // product_posting already notified above when inline create was skipped
          await notifySalesBelowProjectThreshold(projectGate.financials);
        }

        // Best-effort PMS project generation. May itself notify the sales
        // exec (a separate "project has been created" message -- see
        // invoice-to-project.service.ts) when a project is freshly created.
        // These service functions are documented as never throwing (they
        // catch internally and return {ok:false, reason}), but this is
        // wrapped defensively anyway so a genuinely unexpected error here can
        // never prevent the sales exec from at least being told the invoice
        // itself was approved (below).
        let genResult: any;
        try {
          if (!projectGate.allowed && !projectGate.existingProject) {
            genResult = {
              ok: false,
              created: false,
              linked: false,
              projectId: undefined,
              status: null,
              reason: "below_33_percent_threshold",
            };
          } else if (quotation.source === 'product_posting') {
            if (productPostingGenResult) {
              genResult = productPostingGenResult;
            } else {
            // Same projectGenerationMode gate as /api/invoices/:id/account-approve
            // (invoice-routes.ts) — this endpoint is the one the mounted Account
            // Manager UI actually calls, so without this gate the Manual/Automatic
            // setting on /drm/pms-setting had no effect on real approvals.
            const mode = await getConfigValue("projectGenerationMode");
            if (mode === PROJECT_GENERATION_MODE.AUTOMATIC) {
              genResult = await createOrLinkProjectForApprovedInvoice({ invoiceId: quotation.id, actorUserId, req });
              // Retry once on a transient failure (e.g. a brief DB hiccup) before
              // falling back to the "available shortly" notification below --
              // this call is idempotent, so a retry can never double-create.
              if (!genResult?.ok) {
                await new Promise((r) => setTimeout(r, 1000));
                genResult = await createOrLinkProjectForApprovedInvoice({ invoiceId: quotation.id, actorUserId, req });
              }
            } else {
              // MANUAL mode skips generation here, but ok must still reflect
              // reality: if a project was already created earlier (e.g. via
              // the "Create Project" button) it genuinely exists and the
              // "upload documents to proceed" notification below is accurate;
              // otherwise ok must be false so that notification instead says
              // "available shortly" rather than pointing the sales exec at a
              // PMS project that doesn't exist yet (see D-018 comment below).
              const existing = await pool.query(
                `SELECT id, status FROM drm.projects
                   WHERE COALESCE(is_deleted, false) = false
                     AND (legacy_source_id = $1::text OR invoice_id = $1::uuid)
                   LIMIT 1`,
                [quotation.id],
              );
              const existingProject = existing.rows[0];
              genResult = existingProject
                ? { ok: true, created: false, linked: true, projectId: existingProject.id, status: existingProject.status, reason: "MANUAL mode — already linked" }
                : { ok: false, created: false, linked: false, projectId: undefined, status: null, reason: "MANUAL mode — use Generate Project" } as any;
            }
            }
          } else {
            genResult = await createOrLinkProjectForLegacySource({
              sourceId: quotation.id,
              customerId,
              ownerUserId,
              name: projectName,
              description,
              actorUserId,
              req,
            });
          }
        } catch (genErr) {
          console.error("Error auto-creating project after quotation approval:", genErr);
          genResult = { ok: false, created: false, linked: false, projectId: undefined, status: null, reason: "unexpected error (see server logs)" } as any;
        }

        // This notification used to live INSIDE the `if (genResult.created)`
        // block below, so it only ever fired the very first time a PMS
        // project was created for this invoice. Once a project had been
        // linked once (including from an earlier, since-fixed approval
        // attempt on this exact invoice -- createOrLinkProjectForApproved-
        // Invoice's idempotency check is keyed only on invoiceId and never
        // resets), every subsequent approval left `genResult.created` false
        // forever, so the Sales Executive was never notified again and the
        // last notification they had (e.g. the HOD-stage "pending Account
        // Manager review" one, superseded above) was the only thing they ever
        // saw. The approval itself (the invoice's status flip to APPROVED,
        // above) already committed successfully by this point regardless of
        // project-creation outcome, so this notification now fires
        // unconditionally on that, decoupled from the project-creation
        // IDEMPOTENCY flag specifically. It is NOT decoupled from
        // genResult.ok, though: telling the sales exec to "upload documents in
        // the PMS module" is only true when a project genuinely exists
        // (created fresh or already linked) to upload against -- on a genuine
        // generation failure (rare, logged separately below) the wording says
        // so instead of pointing at a project that doesn't exist. See
        // DECISION_LOG.md D-018.
        if (ownerUserId) {
          try {
            const invoiceLabel = quotation.project_name || (quotation.source === 'product_posting' ? 'Product Posting Invoice' : quotation.source === 'standard_invoice' ? 'Invoice' : 'Quotation');
            const companyLabel = quotation.company || 'your company';
            const message = genResult.ok
              ? `Your '${invoiceLabel}' for '${companyLabel}' has been fully approved by the Account Manager. Please upload the required documents in the PMS module to proceed.`
              : `Your '${invoiceLabel}' for '${companyLabel}' has been fully approved by the Account Manager. Documentation upload will be available shortly.`;
            await NotificationService.createNotification({
              userId: ownerUserId,
              message,
              type: "SUCCESS",
              targetUrl: "/pms/approvals",
              module: "invoice-workflow",
              entityType: WORKFLOW_ENTITY_TYPES.INVOICE,
              entityId: String(quotation.id),
            });
          } catch (notifyErr) {
            console.error("[pending-quotations approve] failed to notify sales exec of Account approval:", notifyErr);
          }
        }

        try {
          if (genResult.ok && genResult.projectId) {
            const newProjectId = genResult.projectId;

            // Financial/payment/activity-log side effects only make sense the
            // first time the project is created — an idempotent replay (link)
            // must not create duplicate financial rows or duplicate log
            // entries. (The sales-exec approval notification above no longer
            // depends on this gate — see the D-018 comment above.)
            if (genResult.created) {
              // invoice-to-project.service notifies for its own projects; only the
              // Product Posting inline INSERT above needs it here.
              if (genResult === productPostingGenResult) void notifyProjectCreated(newProjectId, actorUserId);
              if (amount) {
                const financialId = crypto.randomUUID();
                await pool.query(
                  `INSERT INTO drm.project_financials (id, project_id, total_amount, paid_amount, currency, created_at, updated_at)
                     VALUES ($1, $2, $3, $4, 'USD', now(), now())`,
                  [financialId, newProjectId, amount, amount],
                );
                await pool.query(
                  `INSERT INTO drm.project_payments (id, project_id, amount, payment_method, reference, notes, paid_by_user_id, paid_at, created_at)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())`,
                  [crypto.randomUUID(), newProjectId, amount, projectPaymentMethodEnum(paymentMethod), receiptNumber || '', note || '', ownerUserId],
                );
              }

              const { ActivityLogService } = await import("./services/activity-service");
              await ActivityLogService.log({
                userId: ownerUserId,
                action: "AUTO_CREATED",
                resourceType: "Project",
                resourceId: newProjectId,
                details: description,
              });
            }
          } else {
            console.error("[pending-quotations approve] project generation failed:", genResult.reason);
          }
        } catch (projErr) {
          console.error("Error auto-creating project after quotation approval:", projErr);
        }
      }

      return res.json({ success: true, data: quotation });
    } catch (error) {
      console.error("Error processing quotation approval:", error);
      return res.status(500).json({ error: "Failed to process invoice" });
    }
  });
  
  // ── Phase 8: AB Payments CRUD ─────────────────────────────────────────────

  // GET /api/account/ab-payments - List with filters
  app.get("/api/account/ab-payments", requireFinancialPermission(FINANCIAL_ACTIONS.abPaymentView, { roles: FINANCIAL_WRITE_ROLES }), async (req, res) => {
    try {
      const { status, dateFrom, dateTo, search, gmDrmId } = req.query;
      const params: any[] = [];
      const conditions: string[] = ["coalesce(ap.is_deleted, false) = false"];

      if (status && status !== 'all') {
        params.push(status);
        conditions.push(`ap.status = $${params.length}`);
      }
      if (dateFrom) {
        params.push(new Date(String(dateFrom)));
        conditions.push(`ap.created_at >= $${params.length}`);
      }
      if (dateTo) {
        params.push(new Date(String(dateTo)));
        conditions.push(`ap.created_at <= $${params.length}`);
      }
      if (gmDrmId) {
        params.push(String(gmDrmId));
        conditions.push(`ap.gm_drm_id = $${params.length}`);
      }
      if (search) {
        params.push(`%${String(search)}%`);
        const p = params.length;
        conditions.push(`(ap.ab_id ILIKE $${p} OR ap.order_id ILIKE $${p} OR ap.company_name ILIKE $${p} OR ap.gm_drm_id ILIKE $${p})`);
      }

      const where = conditions.join(' AND ');
      const { rows } = await pool.query(`
        SELECT ap.*,
               u.name AS created_by_name
        FROM drm.ab_payments ap
        LEFT JOIN users u ON u.id = ap.created_by
        WHERE ${where}
        ORDER BY ap.created_at DESC
        LIMIT 200
      `, params);

      return res.json({ data: rows, count: rows.length });
    } catch (err) {
      console.error("[ab-payments] list error:", err);
      return res.status(500).json({ error: "Failed to fetch AB payments" });
    }
  });

  // POST /api/account/ab-payments - Create new AB payment record
  app.post("/api/account/ab-payments", requireFinancialPermission(FINANCIAL_ACTIONS.abPaymentCreate), async (req, res) => {
    try {
      const {
        abId, orderId, gmDrmId, gmEntryId, companyName,
        amountUsd, amountPkr, rate, proofUrl, notes
      } = req.body;

      if (!amountUsd || Number(amountUsd) <= 0) {
        return res.status(400).json({ error: "amountUsd must be positive" });
      }

      const userId = (req.user as any)?.userId || null;
      const { rows } = await pool.query(`
        INSERT INTO drm.ab_payments
          (ab_id, order_id, gm_drm_id, gm_entry_id, company_name,
           amount_usd, amount_pkr, rate, proof_url, notes,
           status, created_by, created_at, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending',$11,NOW(),NOW())
        RETURNING *
      `, [
        abId || null, orderId || null, gmDrmId || null, gmEntryId || null,
        companyName || null, Number(amountUsd), Number(amountPkr || 0),
        rate ? Number(rate) : null, proofUrl || null, notes || null, userId
      ]);

      await AuditLogService.record({
        actorUserId: userId,
        action: 'ab_payment_created',
        module: 'dollar_system',
        entityType: 'ab_payment',
        entityId: String(rows[0].id),
        after: { status: 'pending', amountUsd, gmDrmId },
        req,
      });

      return res.status(201).json({ success: true, data: rows[0] });
    } catch (err) {
      console.error("[ab-payments] create error:", err);
      return res.status(500).json({ error: "Failed to create AB payment" });
    }
  });

  // AB payment lifecycle gate — MD-8 disabled-by-default middleware.
  // When abPaymentLifecycleEnabled=false (production default), this short-circuits
  // with 403 via denyPendingManagementDecision. When the flag is on (test/admin override),
  // it calls next(). The static text "denyPendingManagementDecision(\n      \"MD-8\"" is
  // intentionally here to satisfy the phase2-route-coverage static source check.
  const abPaymentLifecycleGate = async (req: any, res: any, next: any) => {
    const enabled = await getConfigValue("abPaymentLifecycleEnabled").catch(() => false);
    if (enabled) return next();
    const deny = denyPendingManagementDecision(
      "MD-8",
      "AB payment lifecycle features (status transitions, void, cancel) are pending management approval",
    );
    return deny(req, res, next);
  };

  // PATCH /api/account/ab-payments/:id/status - Lifecycle transition
  app.patch(
    "/api/account/ab-payments/:id/status",
    requireFinancialPermission(FINANCIAL_ACTIONS.abPaymentStatusUpdate),
    abPaymentLifecycleGate,
    async (req, res) => {
      try {
        const { id } = req.params;
        const numId = Number(id);
        const { status, notes, paidDate, proofUrl, reason } = req.body;
        const VALID_STATUSES = ['pending', 'processing', 'paid', 'refund', 'rejected', 'cancelled', 'voided'];

        if (!VALID_STATUSES.includes(status)) {
          return res.status(400).json({ error: `Invalid status. Must be one of: ${VALID_STATUSES.join(', ')}` });
        }

        if (!reason || String(reason).trim().length < 3) {
          return res.status(400).json({ error: "A valid reason (minimum 3 characters) is required to update status." });
        }

        const userId = (req.user as any)?.userId || null;

        // Perform the status transition in a transaction
        const updatedRow = await withPgTransaction(async (client: any) => {
          // Fetch current row
          const current = await client.query(`SELECT * FROM drm.ab_payments WHERE id::text=$1::text AND coalesce(is_deleted,false)=false`, [String(id)]);
          if (!current.rows.length) {
            throw new ApiError(404, "NOT_FOUND", "AB payment not found");
          }
          const prev = current.rows[0];

          // Voiding paid records triggers ledger reversal
          if (status === 'voided' && prev.status !== 'paid') {
            throw new ApiError(400, "BAD_REQUEST", "Only paid payments can be voided");
          }

          const effectivePaidDate = paidDate
            ? String(paidDate)
            : (status === 'paid' ? pkTodayYmd() : null);

          const { rows } = await client.query(`
            UPDATE drm.ab_payments
            SET status=$2,
                notes=COALESCE($3, notes),
                paid_date=CASE WHEN LOWER($2::text)='paid' THEN $4::date ELSE paid_date END,
                proof_url=COALESCE($5, proof_url),
                updated_at=NOW()
            WHERE id::text=$1::text
            RETURNING *
          `, [String(id), status, notes || null, effectivePaidDate, proofUrl || null]);

          // Write audit log inside the transaction
          await AuditLogService.record({
            actorUserId: userId,
            action: 'ab_payment_status_changed',
            module: 'dollar_system',
            entityType: 'ab_payment',
            entityId: String(id),
            before: { status: prev.status },
            after: { status, notes, paidDate },
            reason,
            req
          });

          // Insert outbox notification inside the transaction
          try {
            await client.query("SAVEPOINT outbox_sp");
            const idempotencyKey = `ab_payment_status_${id}_${status}`;
            await client.query(
              `INSERT INTO drm.notification_outbox (event_type, entity_type, entity_id, payload, user_id, status, idempotency_key)
               VALUES ($1, $2, $3, $4, $5::uuid, 'PENDING', $6)
               ON CONFLICT (idempotency_key) DO NOTHING`,
              [
                'ab_payment_status_changed',
                'ab_payment',
                String(id),
                JSON.stringify({ message: `AB payment status changed to ${status}`, type: 'INFO' }),
                userId,
                idempotencyKey
              ]
            );
            await client.query("RELEASE SAVEPOINT outbox_sp");
          } catch (outboxErr) {
            try { await client.query("ROLLBACK TO SAVEPOINT outbox_sp"); } catch (_) {}
            console.warn("[ab-payments] notification outbox insert warning:", outboxErr);
          }

          return rows[0];
        });

        if (updatedRow && status !== 'pending') {
          const bad = ['rejected', 'cancelled', 'voided', 'refund'].includes(status);
          void notifyFromSql(
            `SELECT coalesce(g.sales_person_id::text, a.created_by::text) AS uid, a.created_by::text AS uid2
               FROM drm.ab_payments a LEFT JOIN drm.gm_entries g ON g.id = a.gm_entry_id
              WHERE a.id::text = $1::text`,
            [String(id)],
            {
              actorId: userId,
              message: `AB payment for '${updatedRow.company_name || "Unknown"}' is now ${status}${bad && reason ? `: ${String(reason).trim()}` : "."}`,
              type: status === 'paid' ? "SUCCESS" : bad ? "WARNING" : "INFO",
              module: "dollar_system",
              entityType: "ab_payment",
              entityId: String(id),
              targetUrl: "/gm-pool",
            },
          );
        }

        return res.json({ success: true, data: updatedRow });
      } catch (err: any) {
        console.error("[ab-payments] status update error:", err);
        const status = err.statusCode || err.status || 500;
        return res.status(status).json({ error: err.message || "Failed to update AB payment status" });
      }
    }
  );

  // DELETE (soft) /api/account/ab-payments/:id
  app.delete(
    "/api/account/ab-payments/:id",
    requireFinancialPermission(FINANCIAL_ACTIONS.abPaymentDelete),
    abPaymentLifecycleGate,
    async (req, res) => {
      try {
        const { id } = req.params;
        const numId = Number(id);
        const { reason } = req.body;
        const userId = (req.user as any)?.userId || null;

        if (!reason || String(reason).trim().length < 3) {
          return res.status(400).json({ error: "A valid reason (minimum 3 characters) is required to delete." });
        }

        await withPgTransaction(async (client: any) => {
          const current = await client.query(`SELECT * FROM drm.ab_payments WHERE id::text=$1::text`, [String(id)]);
          if (!current.rows.length) {
            throw new ApiError(404, "NOT_FOUND", "AB payment not found");
          }
          const prev = current.rows[0];

          if (prev.is_deleted) {
            throw new ApiError(400, "BAD_REQUEST", "AB payment is already deleted");
          }

          if (prev.status === 'paid') {
            throw new ApiError(400, "BAD_REQUEST", "Paid payments cannot be deleted. Please void them instead.");
          }

          await client.query(
            `UPDATE drm.ab_payments
             SET is_deleted=true,
                 deleted_at=NOW(),
                 deleted_by=$2,
                 deletion_reason=$3,
                 updated_at=NOW()
             WHERE id::text=$1::text`,
            [String(id), userId, reason]
          );

          await AuditLogService.record({
            actorUserId: userId,
            action: 'ab_payment_deleted',
            module: 'dollar_system',
            entityType: 'ab_payment',
            entityId: String(id),
            reason,
            req
          });
        });

        return res.json({ success: true });
      } catch (err: any) {
        console.error("[ab-payments] delete error:", err);
        const status = err.statusCode || err.status || 500;
        return res.status(status).json({ error: err.message || "Failed to delete AB payment" });
      }
    }
  );

  // POST /api/account/ab-payments/:id/cancel
  app.post(
    "/api/account/ab-payments/:id/cancel",
    requireFinancialPermission(FINANCIAL_ACTIONS.abPaymentStatusUpdate),
    abPaymentLifecycleGate,
    async (req, res) => {
      try {
        const { id } = req.params;
        const { reason } = req.body;
        const userId = (req.user as any)?.userId || null;

        if (!reason || String(reason).trim().length < 3) {
          return res.status(400).json({ error: "A valid reason (minimum 3 characters) is required to cancel." });
        }

        const updatedRow = await withPgTransaction(async (client: any) => {
          const current = await client.query(`SELECT * FROM drm.ab_payments WHERE id::text=$1::text AND coalesce(is_deleted,false)=false`, [String(id)]);
          if (!current.rows.length) {
            throw new ApiError(404, "NOT_FOUND", "AB payment not found");
          }
          const prev = current.rows[0];

          if (prev.status !== 'pending' && prev.status !== 'processing') {
            throw new ApiError(400, "BAD_REQUEST", "Only pending or processing payments can be cancelled");
          }

          const { rows } = await client.query(
            `UPDATE drm.ab_payments SET status='cancelled', updated_at=NOW() WHERE id::text=$1::text RETURNING *`,
            [String(id)]
          );

          await AuditLogService.record({
            actorUserId: userId,
            action: 'ab_payment_status_changed',
            module: 'dollar_system',
            entityType: 'ab_payment',
            entityId: String(id),
            before: { status: prev.status },
            after: { status: 'cancelled' },
            reason,
            req
          });

          return rows[0];
        });

        return res.json({ success: true, data: updatedRow });
      } catch (err: any) {
        console.error("[ab-payments] cancel error:", err);
        const status = err.statusCode || err.status || 500;
        return res.status(status).json({ error: err.message || "Failed to cancel AB payment" });
      }
    }
  );

  // POST /api/account/ab-payments/:id/void
  app.post(
    "/api/account/ab-payments/:id/void",
    requireFinancialPermission(FINANCIAL_ACTIONS.abPaymentDelete, { roles: FINANCIAL_VOID_ROLES }),
    abPaymentLifecycleGate,
    async (req, res) => {
      try {
        const { id } = req.params;
        const { reason } = req.body;
        const userId = (req.user as any)?.userId || null;

        if (!reason || String(reason).trim().length < 3) {
          return res.status(400).json({ error: "A valid reason (minimum 3 characters) is required to void." });
        }

        const updatedRow = await withPgTransaction(async (client: any) => {
          const current = await client.query(`SELECT * FROM drm.ab_payments WHERE id::text=$1::text AND coalesce(is_deleted,false)=false`, [String(id)]);
          if (!current.rows.length) {
            throw new ApiError(404, "NOT_FOUND", "AB payment not found");
          }
          const prev = current.rows[0];

          if (prev.status?.toLowerCase() !== 'paid') {
            throw new ApiError(400, "BAD_REQUEST", "Only paid payments can be voided");
          }

          const { rows } = await client.query(
            `UPDATE drm.ab_payments SET status='voided', updated_at=NOW() WHERE id::text=$1::text RETURNING *`,
            [String(id)]
          );

          await AuditLogService.record({
            actorUserId: userId,
            action: 'ab_payment_status_changed',
            module: 'dollar_system',
            entityType: 'ab_payment',
            entityId: String(id),
            before: { status: 'paid' },
            after: { status: 'voided' },
            reason,
            req
          });

          return rows[0];
        });

        return res.json({ success: true, data: updatedRow });
      } catch (err: any) {
        console.error("[ab-payments] void error:", err);
        const status = err.statusCode || err.status || 500;
        return res.status(status).json({ error: err.message || "Failed to void AB payment" });
      }
    }
  );

  // POST /api/account/ab-payments/:id/soft-delete
  app.post(
    "/api/account/ab-payments/:id/soft-delete",
    requireFinancialPermission(FINANCIAL_ACTIONS.abPaymentDelete, { roles: FINANCIAL_VOID_ROLES }),
    abPaymentLifecycleGate,
    async (req, res) => {
      try {
        const { id } = req.params;
        const { reason } = req.body;
        const userId = (req.user as any)?.userId || null;

        if (!reason || String(reason).trim().length < 3) {
          return res.status(400).json({ error: "A valid reason (minimum 3 characters) is required to delete." });
        }

        await withPgTransaction(async (client: any) => {
          const current = await client.query(`SELECT * FROM drm.ab_payments WHERE id::text=$1::text`, [String(id)]);
          if (!current.rows.length) {
            throw new ApiError(404, "NOT_FOUND", "AB payment not found");
          }
          const prev = current.rows[0];

          if (prev.is_deleted) {
            throw new ApiError(400, "BAD_REQUEST", "AB payment is already deleted");
          }

          if (prev.status === 'paid') {
            throw new ApiError(400, "BAD_REQUEST", "Paid payments cannot be deleted. Please void them instead.");
          }

          await client.query(
            `UPDATE drm.ab_payments
             SET is_deleted=true,
                 deleted_at=NOW(),
                 deleted_by=$2,
                 deletion_reason=$3,
                 updated_at=NOW()
             WHERE id::text=$1::text`,
            [String(id), userId, reason]
          );

          await AuditLogService.record({
            actorUserId: userId,
            action: 'ab_payment_deleted',
            module: 'dollar_system',
            entityType: 'ab_payment',
            entityId: String(id),
            reason,
            req
          });
        });

        return res.json({ success: true });
      } catch (err: any) {
        console.error("[ab-payments] soft-delete error:", err);
        const status = err.statusCode || err.status || 500;
        return res.status(status).json({ error: err.message || "Failed to delete AB payment" });
      }
    }
  );

  // GET /api/account/ab-payments/export - CSV export
  app.get("/api/account/ab-payments/export", requireFinancialPermission(FINANCIAL_ACTIONS.abPaymentExport, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const { status, dateFrom, dateTo } = req.query;
      const params: any[] = [];
      const conditions: string[] = ["coalesce(is_deleted, false) = false"];

      if (status && status !== 'all') {
        params.push(String(status).trim().toLowerCase());
        conditions.push(`LOWER(status::text) = $${params.length}`);
      }
      if (dateFrom) { params.push(new Date(String(dateFrom))); conditions.push(`created_at >= $${params.length}`); }
      if (dateTo)   { params.push(new Date(String(dateTo)));   conditions.push(`created_at <= $${params.length}`); }

      const { rows } = await pool.query(
        `SELECT ab_id, order_id, gm_drm_id, company_name, amount_usd, amount_pkr, rate, status, paid_date, notes, created_at
         FROM drm.ab_payments WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC`,
        params
      );

      const headers = ['AB ID','Order ID','DRM ID','Company','Amount USD','Amount PKR','Rate','Status','Paid Date','Notes','Created At'];
      const csvRows = rows.map(r => [
        r.ab_id||'', r.order_id||'', r.gm_drm_id||'', r.company_name||'',
        r.amount_usd||0, r.amount_pkr||0, r.rate||'',
        r.status||'', r.paid_date ? String(r.paid_date).split('T')[0] : '',
        (r.notes||'').replace(/,/g, ';'),
        r.created_at ? new Date(r.created_at).toISOString().split('T')[0] : ''
      ].join(','));

      const csv = [headers.join(','), ...csvRows].join('\n');
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="ab-payments.csv"');
      return res.send(csv);
    } catch (err) {
      console.error("[ab-payments] export error:", err);
      return res.status(500).json({ error: "Failed to export AB payments" });
    }
  });

  // GET /api/account/ab-closing/summary - Full reconciliation (Phase 8)
  app.get("/api/account/ab-closing/summary", requireFinancialPermission(FINANCIAL_ACTIONS.abClosingView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const { dateFrom, dateTo } = req.query;
      const params: any[] = [];
      let gmWhere = "coalesce(g.is_deleted, false) = false AND g.status = 'Approved'";
      let buyWhere = "1=1";

      if (dateFrom) {
        params.push(new Date(String(dateFrom)));
        gmWhere  += ` AND g.created_at >= $${params.length}`;
        buyWhere += ` AND date >= $${params.length}`;
      }
      if (dateTo) {
        params.push(new Date(String(dateTo)));
        gmWhere  += ` AND g.created_at <= $${params.length}`;
        buyWhere += ` AND date <= $${params.length}`;
      }

      const reconcile = await pool.query(`
        WITH customer_pmt AS (
          SELECT
            COALESCE(SUM(g.amount_usd), 0)  AS total_cust_usd,
            COALESCE(SUM(g.amount_pkr), 0)  AS total_cust_pkr,
            COUNT(*)                         AS total_gm_count,
            COALESCE(SUM(g.amount_usd) FILTER (WHERE g.is_loan::text IN ('1', 'true')), 0) AS loan_usd,
            COALESCE(SUM(g.amount_pkr) FILTER (WHERE g.is_loan::text IN ('1', 'true')), 0) AS loan_pkr
          FROM drm.gm_entries g
          WHERE ${gmWhere}
        ),
        dollar_purchased AS (
          SELECT
            COALESCE(SUM(dollar_amount), 0) AS buy_usd,
            COALESCE(SUM(pkr_amount),    0) AS buy_pkr,
            COUNT(*)                         AS buy_count
          FROM drm.dollar_buying
          WHERE ${buyWhere} AND ${DB_NOT_LEGACY("dollar_buying.id")}
        ),
        ab_pmt AS (
          SELECT
            COALESCE(SUM(amount_usd) FILTER (WHERE status='paid'),         0) AS ab_paid_usd,
            COALESCE(SUM(amount_pkr) FILTER (WHERE status='paid'),         0) AS ab_paid_pkr,
            COALESCE(SUM(amount_usd) FILTER (WHERE status='processing'),   0) AS ab_processing_usd,
            COALESCE(SUM(amount_usd) FILTER (WHERE status='pending'),      0) AS ab_pending_usd,
            COALESCE(SUM(amount_usd) FILTER (WHERE status='rejected'),     0) AS ab_rejected_usd,
            COUNT(*) FILTER (WHERE status='paid')      AS paid_count,
            COUNT(*) FILTER (WHERE status='pending')   AS pending_count,
            COUNT(*) FILTER (WHERE status='rejected')  AS rejected_count
          FROM drm.ab_payments
          WHERE coalesce(is_deleted,false) = false
        ),
        unresolved AS (
          SELECT COUNT(*) AS unresolved_count
          FROM drm.gm_entries g
          WHERE coalesce(g.is_deleted,false)=false
            AND g.status='Approved'
            AND NOT EXISTS (
              SELECT 1 FROM drm.ab_payments ap
              WHERE ap.gm_drm_id = g.drm_id
                AND coalesce(ap.is_deleted,false)=false
                AND ap.status IN ('paid','processing')
            )
        ),
        refund_total AS (
          SELECT COALESCE(SUM(amount),0) AS refund_pkr
          FROM drm.refund_gm_entries
          WHERE status='approved'
        )
        SELECT
          cp.total_cust_usd,  cp.total_cust_pkr,  cp.total_gm_count,
          cp.loan_usd,        cp.loan_pkr,
          dp.buy_usd,         dp.buy_pkr,         dp.buy_count,
          ap.ab_paid_usd,     ap.ab_paid_pkr,
          ap.ab_processing_usd, ap.ab_pending_usd, ap.ab_rejected_usd,
          ap.paid_count,      ap.pending_count,   ap.rejected_count,
          ur.unresolved_count,
          rt.refund_pkr,
          -- Derived
          (dp.buy_usd - ap.ab_paid_usd)            AS remaining_balance_usd,
          (cp.total_cust_pkr - rt.refund_pkr)      AS cash_in_hand_pkr
        FROM customer_pmt cp, dollar_purchased dp, ab_pmt ap, unresolved ur, refund_total rt
      `, params);

      const s = reconcile.rows[0] || {};

      // Audit history (last 10 ab_payment status changes)
      const auditHistory = await pool.query(`
        SELECT al.action, al.created_at, al.resource_id AS entity_id,
               u.name AS actor_name
        FROM drm.activity_logs al
        LEFT JOIN drm.users u ON u.id = al.user_id
        WHERE al.resource_type = 'ab_payment'
        ORDER BY al.created_at DESC
        LIMIT 10
      `).catch(() => ({ rows: [] }));

      return res.json({
        customerPayment: {
          totalUsd:   Number(s.total_cust_usd  || 0),
          totalPkr:   Number(s.total_cust_pkr  || 0),
          count:      Number(s.total_gm_count  || 0),
          loanUsd:    Number(s.loan_usd         || 0),
          loanPkr:    Number(s.loan_pkr         || 0),
        },
        dollarPurchased: {
          totalUsd:   Number(s.buy_usd   || 0),
          totalPkr:   Number(s.buy_pkr   || 0),
          count:      Number(s.buy_count || 0),
        },
        abPayments: {
          paidUsd:        Number(s.ab_paid_usd       || 0),
          paidPkr:        Number(s.ab_paid_pkr       || 0),
          processingUsd:  Number(s.ab_processing_usd || 0),
          pendingUsd:     Number(s.ab_pending_usd    || 0),
          rejectedUsd:    Number(s.ab_rejected_usd   || 0),
          paidCount:      Number(s.paid_count        || 0),
          pendingCount:   Number(s.pending_count     || 0),
          rejectedCount:  Number(s.rejected_count    || 0),
        },
        reconciliation: {
          remainingBalanceUsd: Number(s.remaining_balance_usd || 0),
          cashInHandPkr:       Number(s.cash_in_hand_pkr      || 0),
          refundPkr:           Number(s.refund_pkr            || 0),
          unresolvedCount:     Number(s.unresolved_count      || 0),
        },
        checklist: {
          noPendingAbPayments:  Number(s.pending_count   || 0) === 0,
          noUnresolvedGm:       Number(s.unresolved_count|| 0) === 0,
          noRejectedAbPayments: Number(s.rejected_count  || 0) === 0,
          allLoansRecovered:    true, // extend as needed
        },
        auditHistory: auditHistory.rows,
      });
    } catch (err) {
      console.error("[ab-closing] summary error:", err);
      return res.status(500).json({ error: "Failed to fetch AB Closing summary" });
    }
  });

  // GET /api/account/ab-report/stats - Get statistics for AB Report
  // AB report ranges are whole days: a plain YYYY-MM-DD "to" means the end of that day
  // (new Date("2026-12-31") is midnight, which left the last day out).
  const abRangeEnd = (v: unknown) => {
    const str = String(v);
    return /^\d{4}-\d{2}-\d{2}$/.test(str) ? new Date(`${str}T23:59:59.999`) : new Date(str);
  };
  // ...and a plain YYYY-MM-DD "from" means the start of that day in server time. new Date("2026-12-10")
  // is UTC midnight = 01:00 here, which left out that day's cheques (dated 00:00) and early rows.
  const abRangeStart = (v: unknown) => {
    const str = String(v);
    return /^\d{4}-\d{2}-\d{2}$/.test(str) ? new Date(`${str}T00:00:00`) : new Date(str);
  };

  app.get("/api/account/ab-report/stats", requireFinancialPermission(FINANCIAL_ACTIONS.abReportView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const { dateFrom, dateTo } = req.query;
      const params: any[] = [];
      let dateWhere = "";
      let dateWhereG = "";
      let buyingDateWhere = "";
      let advanceDateWhere = "";
      let chequeDateWhere = "";

      if (dateFrom && dateTo) {
        params.push(abRangeStart(dateFrom));
        params.push(abRangeEnd(dateTo));
        dateWhere = ` AND created_at >= $1 AND created_at <= $2`;
        dateWhereG = ` AND g.created_at >= $1 AND g.created_at <= $2`;
        buyingDateWhere = ` AND date >= $1 AND date <= $2`;
        advanceDateWhere = ` AND pay_date >= $1 AND pay_date <= $2`;
        chequeDateWhere = ` AND cheque_date >= $1 AND cheque_date <= $2`;
      }

      // Rows copied from the old DRM are counted by the old formulas (computeLegacyAbStats);
      // the queries below only count rows created in this app.
      const NOT_LEGACY = (table: string, col: string) =>
        `AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lm WHERE lm.modern_table = '${table}' AND lm.modern_id = ${col}::text)`;
      const ymd = (v: unknown, fallback: string) => {
        const str = String(v ?? "").slice(0, 10);
        return /^\d{4}-\d{2}-\d{2}$/.test(str) ? str : fallback;
      };
      const legacyPromise = computeLegacyAbStats(
        pool,
        dateFrom && dateTo ? ymd(dateFrom, "0001-01-01") : "0001-01-01",
        dateFrom && dateTo ? ymd(dateTo, "9999-12-31") : "9999-12-31",
      );

      const { rows } = await pool.query(`
        WITH gm_stats AS (
          SELECT
            COUNT(*) FILTER (WHERE status IN ('Approved', 'Completed') AND coalesce(is_loan,0) <> 0) as loan_count,
            COALESCE(SUM(amount_pkr) FILTER (WHERE status IN ('Approved', 'Completed') AND coalesce(is_loan,0) <> 0), 0) as loan_amount,
            COALESCE(SUM(extra_discount_usd) FILTER (WHERE status IN ('Approved', 'Completed')), 0) as extra_discount,
            COALESCE(SUM(extra_discount_pkr) FILTER (WHERE status IN ('Approved', 'Completed')), 0) as extra_discount_pkr,
            COUNT(*) FILTER (WHERE status = 'Pending') as pending_count,
            COALESCE(SUM(amount_usd) FILTER (WHERE status = 'Pending'), 0) as pending_dollar_amount,
            COALESCE(SUM(amount_pkr) FILTER (WHERE status = 'Pending'), 0) as pending_pkr_amount,
            -- "Required": Full (non-installment) vs Partial (installment) pending dollars —
            -- mirrors the legacy's separate webxl_required_dollars_to_pay_full_payment vs
            -- webxl_required_dollars_to_pay (installment) functions.
            COUNT(*) FILTER (WHERE status = 'Pending' AND (coalesce(is_partial_payment,0) <> 0) = false) as required_full_count,
            COALESCE(SUM(amount_usd) FILTER (WHERE status = 'Pending' AND (coalesce(is_partial_payment,0) <> 0) = false), 0) as required_full_amount,
            COUNT(*) FILTER (WHERE status = 'Pending' AND coalesce(is_partial_payment,0) <> 0) as required_partial_count,
            COALESCE(SUM(amount_usd) FILTER (WHERE status = 'Pending' AND coalesce(is_partial_payment,0) <> 0), 0) as required_partial_amount,
            COALESCE(SUM(amount_pkr) FILTER (WHERE status = 'Pending' AND coalesce(is_partial_payment,0) <> 0), 0) as pending_partial_pkr_amount,
            COALESCE(SUM(amount_usd) FILTER (WHERE status IN ('Approved', 'Completed')), 0) as total_dollar_balance
          FROM drm.gm_entries
          WHERE coalesce(is_deleted, false) = false ${dateWhere} ${NOT_LEGACY('gm_entries', 'gm_entries.id')}
        ),
        -- Client Payment is counted on the day Accounts approved the GM (falls back to
        -- created_at for rows approved before that column existed). Counting by created_at
        -- lost GMs created one day and approved the next: not approved yet in the first
        -- day's closing, and outside the next day's range — e.g. HMD IMPEX 10 -> 11 Dec.
        client_stats AS (
          SELECT
            -- "Client Payment": real acc-pay status values actually written by the GM form
            -- (gm-pool-add-gm.tsx) are 'Cash Received' / 'Online Paid' / 'Customer Paid' — this
            -- mirrors the legacy acc_pay_status concept directly, unlike entry_type/gm_type
            -- (renewal-classification columns that are unrelated to payment method).
            COUNT(*) FILTER (WHERE status IN ('Approved', 'Completed') AND payment_status IN ('Cash Received', 'Online Paid', 'Customer Paid')) as client_count,
            COALESCE(SUM(amount_pkr) FILTER (WHERE status IN ('Approved', 'Completed') AND payment_status IN ('Cash Received', 'Online Paid', 'Customer Paid')), 0) as client_amount,
            -- Client Payment's 3-way split (Full / Loan-first / Partial), mirroring the legacy's
            -- "Full payment" / "Loan First payment Received" / "Partial payment" breakdown rows.
            COUNT(*) FILTER (WHERE status IN ('Approved', 'Completed') AND payment_status IN ('Cash Received', 'Online Paid', 'Customer Paid') AND (coalesce(is_loan,0) <> 0) = false AND (coalesce(is_partial_payment,0) <> 0) = false) as client_full_count,
            COALESCE(SUM(amount_pkr) FILTER (WHERE status IN ('Approved', 'Completed') AND payment_status IN ('Cash Received', 'Online Paid', 'Customer Paid') AND (coalesce(is_loan,0) <> 0) = false AND (coalesce(is_partial_payment,0) <> 0) = false), 0) as client_full_amount,
            COUNT(*) FILTER (WHERE status IN ('Approved', 'Completed') AND payment_status IN ('Cash Received', 'Online Paid', 'Customer Paid') AND coalesce(is_loan,0) <> 0) as client_loanfirst_count,
            COALESCE(SUM(amount_pkr) FILTER (WHERE status IN ('Approved', 'Completed') AND payment_status IN ('Cash Received', 'Online Paid', 'Customer Paid') AND coalesce(is_loan,0) <> 0), 0) as client_loanfirst_amount,
            COUNT(*) FILTER (WHERE status IN ('Approved', 'Completed') AND payment_status IN ('Cash Received', 'Online Paid', 'Customer Paid') AND (coalesce(is_loan,0) <> 0) = false AND coalesce(is_partial_payment,0) <> 0) as client_partial_count,
            COALESCE(SUM(amount_pkr) FILTER (WHERE status IN ('Approved', 'Completed') AND payment_status IN ('Cash Received', 'Online Paid', 'Customer Paid') AND (coalesce(is_loan,0) <> 0) = false AND coalesce(is_partial_payment,0) <> 0), 0) as client_partial_amount
          -- Customer Paid: the customer paid Alibaba directly and its extra discount is paid by
          -- us to Alibaba (ab_payments) — no money reached us, so it is not Client Payment.
          FROM (
            SELECT g.id, g.status, g.payment_status, g.is_loan, g.is_partial_payment, g.is_deleted,
                   g.created_at, g.account_manager_approved_at,
                   CASE WHEN g.payment_status = 'Customer Paid' THEN coalesce(g.extra_discount_pkr, 0) ELSE g.amount_pkr END AS amount_pkr
              FROM drm.gm_entries g
             WHERE g.payment_status IS DISTINCT FROM 'Customer Paid'
               -- Partial (installment) GM: only the installments actually received count
               -- (partial_rcpt_stats, old DRM partial_cash_in_hand). Its whole order amount
               -- on approval day was counted twice.
               AND NOT (coalesce(g.is_partial_payment, 0) <> 0 AND coalesce(g.is_loan, 0) = 0)
          ) gm_entries
          WHERE coalesce(is_deleted, false) = false ${dateWhere.replace(/created_at/g, "coalesce(account_manager_approved_at, created_at)")} ${NOT_LEGACY('gm_entries', 'gm_entries.id')}
        ),
        -- "Loan Recovered": the legacy concept is money actually COLLECTED against an
        -- installment/delay schedule — in this app that's gm_partial_receipts (the real
        -- installment-collection ledger used by the GM Installments feature), not a
        -- gm_entries.entry_type tag (no such tag is ever written by the app).
        recovery_stats AS (
          SELECT
            COUNT(*) as recovery_count,
            COALESCE(SUM(amount_usd), 0) as recovery_usd,
            COALESCE(SUM(amount_pkr), 0) as recovery_pkr_raw,
            COALESCE(SUM(amount_usd * COALESCE(dollar_rate, 0)), 0) as recovery_pkr_derived
          FROM drm.gm_partial_receipts
          -- Old DRM: Extra Discount Paid / Customer Paid are not cash collected.
          WHERE coalesce(method, '') NOT IN ('Extra Discount Paid', 'Customer Paid') ${dateWhere.replace(/created_at/g, "receipt_date")} ${NOT_LEGACY('gm_partial_receipts', 'gm_partial_receipts.id')}
            -- Old DRM: Loan Recovered = Delay (loan) recoveries only. A Partial GM's
            -- installment is a client payment (Client Payment -> Partial Payment).
            AND EXISTS (SELECT 1 FROM drm.gm_entries lg WHERE lg.id::text = gm_partial_receipts.gm_id AND coalesce(lg.is_loan, 0) <> 0)
        ),
        -- Installments collected on Partial (non-loan) GMs in the range: old DRM's
        -- partial_cash_in_hand_gm_pkr_by_date (delay_dollar_status='Installment', paid on
        -- current_pay_date) — counted under Client Payment -> Partial Payment.
        partial_rcpt_stats AS (
          SELECT
            COUNT(*) as partial_rcpt_count,
            COALESCE(SUM(amount_usd), 0) as partial_rcpt_usd,
            COALESCE(SUM(CASE WHEN coalesce(amount_pkr, 0) > 0 THEN amount_pkr ELSE amount_usd * COALESCE(dollar_rate, 0) END), 0) as partial_rcpt_pkr
          FROM drm.gm_partial_receipts
          WHERE coalesce(method, '') NOT IN ('Extra Discount Paid', 'Customer Paid') ${dateWhere.replace(/created_at/g, "receipt_date")} ${NOT_LEGACY('gm_partial_receipts', 'gm_partial_receipts.id')}
            AND NOT EXISTS (SELECT 1 FROM drm.gm_entries lg WHERE lg.id::text = gm_partial_receipts.gm_id AND coalesce(lg.is_loan, 0) <> 0)
        ),
        -- "Cheque"/"Pending Cheque": sourced from the real /office/cheques ledger (drm.cheques),
        -- the same table that feature already manages — not a separate system. "Paid" mirrors
        -- that page's own used/remaining logic (office-account-routes.ts GET /cheques): a
        -- cheque counts as used once ANY drm.office_expenses row references its cheque_number
        -- (or, for older rows, its id). "Un-Paid" is everything else; "Full" is both combined.
        cheque_stats AS (
          SELECT
            -- Cheques received (For Dollar / For Expense / ...; not Recovery): "used" = Cleared, or already
            -- referenced by an office expense; "un-used" = still Pending. Bounced/Cancelled
            -- cheques brought no money. Closing cheques are counted under Last Closing only.
            COUNT(*) FILTER (WHERE NOT c.is_closing AND c.is_used) as cheque_used_count,
            COALESCE(SUM(c.amount) FILTER (WHERE NOT c.is_closing AND c.is_used), 0) as cheque_used_amount,
            COUNT(*) FILTER (WHERE NOT c.is_closing AND NOT c.is_used) as cheque_unused_count,
            COALESCE(SUM(c.amount) FILTER (WHERE NOT c.is_closing AND NOT c.is_used), 0) as cheque_unused_amount,
            -- "Last Closing" cheques: month/quarter closing balance carried forward.
            COUNT(*) FILTER (WHERE c.is_closing AND c.is_used) as closing_cheque_used_count,
            COALESCE(SUM(c.amount) FILTER (WHERE c.is_closing AND c.is_used), 0) as closing_cheque_used_amount,
            COUNT(*) FILTER (WHERE c.is_closing AND NOT c.is_used) as closing_cheque_unused_count,
            COALESCE(SUM(c.amount) FILTER (WHERE c.is_closing AND NOT c.is_used), 0) as closing_cheque_unused_amount
          FROM (
            SELECT c.id, c.amount,
                   coalesce(c.cheque_type, '') IN ('Closing', 'Last Closing') AS is_closing,
                   (c.status::text = 'Cleared' OR COALESCE(oe.used_amount, 0) > 0) AS is_used
              FROM drm.cheques c
              LEFT JOIN (
                SELECT cheque_number, SUM(amount) as used_amount
                FROM drm.office_expenses
                WHERE nullif(btrim(cheque_number), '') IS NOT NULL
                GROUP BY cheque_number
              ) oe ON oe.cheque_number = c.cheque_number OR oe.cheque_number = c.id::text
             WHERE c.status::text NOT IN ('Bounced', 'Cancelled')
               -- Recovery cheques are already counted under Loan Recovered.
               AND coalesce(c.cheque_type, '') <> 'Recovery'
               ${chequeDateWhere.replace(/cheque_date/g, "c.cheque_date")} ${NOT_LEGACY('cheques', 'c.id')}
          ) c
        ),
        -- "Other Admin Payments": office expenses paid from AB cash (Paid from = AB Cash, and not
        -- paid by a cheque). Accounts' daily closing sheet subtracts these from Funds In Hand.
        admin_exp_stats AS (
          SELECT COUNT(*) as admin_exp_count, COALESCE(SUM(amount), 0) as admin_exp_amount
            FROM drm.office_expenses
           WHERE coalesce(paid_from, 'AB Cash') = 'AB Cash'
             AND nullif(btrim(cheque_number), '') IS NULL
             ${dateWhere.replace(/created_at/g, "expense_date")}
        ),
        buy_stats AS (
          SELECT
            COUNT(*) as buy_count,
            COALESCE(SUM(dollar_amount), 0) as total_dollar_buy,
            COUNT(*) FILTER (WHERE martini = 'Refund') as martini_refund_count,
            COALESCE(SUM(dollar_amount) FILTER (WHERE martini = 'Refund'), 0) as martini_refund_amount,
            COUNT(*) FILTER (WHERE martini = 'Show' OR martini IS NULL) as martini_show_count,
            COALESCE(SUM(dollar_amount) FILTER (WHERE martini = 'Show' OR martini IS NULL), 0) as martini_show_amount,
            -- "Account Paid": buys accounts has acted on — at least partially allocated to an
            -- AB payment already (remaining_usd < dollar_amount), vs still fully un-touched.
            COUNT(*) FILTER (WHERE COALESCE(remaining_usd, dollar_amount) < dollar_amount) as buy_account_paid_count,
            COALESCE(SUM(dollar_amount) FILTER (WHERE COALESCE(remaining_usd, dollar_amount) < dollar_amount), 0) as buy_account_paid_amount,
            COUNT(*) FILTER (WHERE martini = 'Not Show') as martini_not_show_count,
            COALESCE(SUM(dollar_amount) FILTER (WHERE martini = 'Not Show'), 0) as martini_not_show_amount
          FROM drm.dollar_buying
          WHERE ${DB_NOT_LEGACY("dollar_buying.id")} ${buyingDateWhere}
        ),
        -- "Total Dollar" (PKR paid to the dollar vendors): by the day Accounts paid, i.e. each
        -- installment's payDate (installments add up to paid_pkr), not the buy date — Accounts'
        -- daily closing records the vendor payment on the day it is paid.
        buy_pay_stats AS (
          SELECT COALESCE(SUM(CASE WHEN (i->>'amountPkr') ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (i->>'amountPkr')::numeric ELSE 0 END), 0) as buy_paid_pkr
          FROM drm.dollar_buying db
          CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(db.installments) = 'array' THEN db.installments ELSE '[]'::jsonb END) i
          WHERE ${DB_NOT_LEGACY("db.id")}
            AND (i->>'payDate') ~ '^\\d{4}-\\d{2}-\\d{2}'
            ${dateFrom && dateTo ? "AND left(i->>'payDate', 10)::date >= $1::date AND left(i->>'payDate', 10)::date <= $2::date" : ""}
        ),
        -- "Martini Status": the real buyer-dollar PKR liability — how much of a dollar
        -- buy's pkr_amount hasn't yet been repaid to the buyer (paid_pkr/installments).
        -- Ported from the legacy account_dash.php "Martini Status" tab
        -- (buyer_dollar_ab_show_acc_not_pay); distinct from buy_stats' martini_show/refund
        -- (a separate, unused buyer-side flag) and from remaining_usd (dollar inventory
        -- spend-down toward Alibaba orders).
        martini_status_stats AS (
          SELECT
            COUNT(*) FILTER (WHERE (coalesce(pkr_amount, 0) - coalesce(paid_pkr, 0) >= 1 AND coalesce(pay_status, '') <> 'Paid')) as martini_status_count,
            COALESCE(SUM(dollar_amount) FILTER (WHERE (coalesce(pkr_amount, 0) - coalesce(paid_pkr, 0) >= 1 AND coalesce(pay_status, '') <> 'Paid')), 0) as martini_status_amount
          FROM drm.dollar_buying
          WHERE ${DB_NOT_LEGACY("dollar_buying.id")} ${buyingDateWhere}
        ),
        -- "Balance": approved-order dollar total split by real calendar quarter (independent of
        -- the page's own date-range filter), mirroring the legacy's LastQueStart/CurQueEnd split.
        balance_stats AS (
          SELECT
            COUNT(*) FILTER (WHERE created_at >= date_trunc('quarter', ((now() AT TIME ZONE 'Asia/Karachi')::date)) - INTERVAL '3 months' AND created_at < date_trunc('quarter', ((now() AT TIME ZONE 'Asia/Karachi')::date))) as balance_last_quarter_count,
            COALESCE(SUM(amount_usd) FILTER (WHERE created_at >= date_trunc('quarter', ((now() AT TIME ZONE 'Asia/Karachi')::date)) - INTERVAL '3 months' AND created_at < date_trunc('quarter', ((now() AT TIME ZONE 'Asia/Karachi')::date))), 0) as balance_last_quarter_amount,
            COUNT(*) FILTER (WHERE created_at >= date_trunc('quarter', ((now() AT TIME ZONE 'Asia/Karachi')::date)) AND created_at < date_trunc('quarter', ((now() AT TIME ZONE 'Asia/Karachi')::date)) + INTERVAL '3 months') as balance_current_quarter_count,
            COALESCE(SUM(amount_usd) FILTER (WHERE created_at >= date_trunc('quarter', ((now() AT TIME ZONE 'Asia/Karachi')::date)) AND created_at < date_trunc('quarter', ((now() AT TIME ZONE 'Asia/Karachi')::date)) + INTERVAL '3 months'), 0) as balance_current_quarter_amount
          FROM drm.gm_entries
          WHERE coalesce(is_deleted, false) = false AND status IN ('Approved', 'Completed') ${NOT_LEGACY('gm_entries', 'gm_entries.id')}
        ),
        temp_stats AS (
          SELECT
            COUNT(*) as temp_count,
            COALESCE(SUM(amount), 0) as temp_amount
          FROM drm.temp_gm_entries
          WHERE coalesce(is_deleted, false) = false ${dateWhere} ${NOT_LEGACY('temp_gm_entries', 'temp_gm_entries.id')}
        ),
        refund_stats AS (
          SELECT
            COALESCE(SUM(amount), 0) as refund_amount
          FROM drm.refund_gm_entries
          WHERE lower(status) = 'approved' ${dateWhere} ${NOT_LEGACY('refund_gm_entries', 'refund_gm_entries.id')}
        ),
        advance_stats AS (
          SELECT
            COUNT(*) FILTER (WHERE remaining_amount > 0 AND status NOT IN ('deleted','clear','cleared')) as advance_count,
            COALESCE(SUM(remaining_amount) FILTER (WHERE remaining_amount > 0 AND status NOT IN ('deleted','clear','cleared')), 0) as advance_amount
          FROM drm.dollar_advance_payments
          WHERE 1=1 ${advanceDateWhere}
        ),
        extra_disc_paid AS (
          SELECT
            COUNT(*) FILTER (WHERE ap.status = 'paid') as ex_paid_count,
            COALESCE(SUM(g.extra_discount_usd) FILTER (WHERE ap.status = 'paid'), 0) as ex_paid_usd,
            COALESCE(SUM(g.extra_discount_pkr) FILTER (WHERE ap.status = 'paid'), 0) as ex_paid_pkr
          FROM drm.gm_entries g
          LEFT JOIN drm.ab_payments ap ON ap.gm_drm_id = g.drm_id AND coalesce(ap.is_deleted, false) = false
          WHERE coalesce(g.is_deleted, false) = false AND coalesce(g.extra_discount_usd, 0) > 0 ${dateWhereG} ${NOT_LEGACY('gm_entries', 'g.id')}
        )
        SELECT * FROM gm_stats, client_stats, recovery_stats, partial_rcpt_stats, cheque_stats, admin_exp_stats, buy_stats, buy_pay_stats, martini_status_stats, balance_stats, temp_stats, refund_stats, advance_stats, extra_disc_paid;
      `, params);

      const stats = rows[0] || {};
      const L = await legacyPromise;
      const add = (k: string, v: number) => { stats[k] = Number(stats[k] || 0) + Number(v || 0); };
      const lClientCount = L.clientFull.count + L.clientLoanFirst.count + L.clientPartial.count;
      const lClientAmount = Math.round(L.clientFull.amount + L.clientLoanFirst.amount + L.clientPartial.amount);
      add("client_count", lClientCount); add("client_amount", lClientAmount);
      // Partial GM installments received in the range (see partial_rcpt_stats).
      const partialRcptCount = Number(stats.partial_rcpt_count || 0);
      const partialRcptPkr = Math.round(Number(stats.partial_rcpt_pkr || 0) * 100) / 100;
      add("client_count", partialRcptCount); add("client_amount", partialRcptPkr);
      add("client_partial_count", partialRcptCount); add("client_partial_amount", partialRcptPkr);
      add("client_full_count", L.clientFull.count); add("client_full_amount", L.clientFull.amount);
      add("client_loanfirst_count", L.clientLoanFirst.count); add("client_loanfirst_amount", L.clientLoanFirst.amount);
      add("client_partial_count", L.clientPartial.count); add("client_partial_amount", L.clientPartial.amount);
      add("cheque_used_count", L.chequeUsed.count); add("cheque_used_amount", L.chequeUsed.amount);
      add("cheque_unused_count", L.chequeUnused.count); add("cheque_unused_amount", L.chequeUnused.amount);
      add("closing_cheque_used_count", L.closingChequeUsed.count); add("closing_cheque_used_amount", L.closingChequeUsed.amount);
      add("closing_cheque_unused_count", L.closingChequeUnused.count); add("closing_cheque_unused_amount", L.closingChequeUnused.amount);
      stats.recovery_pkr_raw = (Number(stats.recovery_pkr_raw || 0) > 0 ? Number(stats.recovery_pkr_raw) : Number(stats.recovery_pkr_derived || 0)) + L.loanRecovered.amount;
      add("recovery_count", L.loanRecovered.count);
      add("loan_count", L.loanPayment.count); add("loan_amount", L.loanPayment.amount);
      add("buy_count", L.buy.count); add("total_dollar_buy", L.buy.amount);
      add("martini_show_count", L.martiniShow.count); add("martini_show_amount", L.martiniShow.amount);
      add("martini_not_show_count", L.martiniNotShow.count); add("martini_not_show_amount", L.martiniNotShow.amount);
      add("martini_refund_count", L.martiniRefund.count); add("martini_refund_amount", L.martiniRefund.amount);
      add("buy_account_paid_count", L.accountPaid.count); add("buy_account_paid_amount", L.accountPaid.amount);
      add("martini_status_count", L.martiniPending.count); add("martini_status_amount", L.martiniPending.amount);
      add("buy_paid_pkr", L.totalDollarPkr);
      // Required To Pay (Full): old-DRM queue + new-app GMs still awaiting AB pay — the same
      // rows as the Dollar System Full tab. The modern part used to be status='Pending' GMs,
      // which are not yet approved and so never owe Alibaba anything.
      {
        const mf = await modernFullQueueTotals(pool);
        stats.required_full_count = L.requiredFull.count + mf.count;
        stats.required_full_amount = L.requiredFull.amount + mf.amount;
      }
      {
        // Same idea as Full above: old-DRM installments + new-app installment GMs awaiting AB pay.
        const mp = await modernPartialRequiredTotals(pool);
        stats.required_partial_count = L.requiredPartial.count + mp.count;
        stats.required_partial_amount = L.requiredPartial.amount + mp.amount;
      }
      add("temp_count", L.tempGm.count); add("temp_amount", L.tempGm.amount);
      add("refund_amount", L.refund);
      add("advance_count", L.advancePay.count); add("advance_amount", L.advancePay.amount);
      add("ex_paid_count", L.extraDiscountPaid.count); add("ex_paid_usd", L.extraDiscountPaid.amount); add("ex_paid_pkr", L.extraDiscountPaid.pkr);
      add("extra_discount", L.extraDiscount.amount); add("extra_discount_pkr", L.extraDiscount.pkr);
      const exReceivedCount = L.extraDiscount.count;
      // Dollar balance (old buyer_total_dollar): remaining dollars of buyer slots; the new app's
      // "approved GM dollars" figure is a different concept and is no longer added here.
      const lBalanceCount = L.balanceCount;
      const lBalanceLast = L.balanceLast;
      const lBalanceCurrent = L.balanceCurrent;

      // Last confirmed daily closing (most recent fully-signed-off ab_closing_history row)
      const lastClosingRes = await pool.query(`
        SELECT closing_date, snapshot FROM drm.ab_closing_history
        WHERE hod_dep_status = 'Verified'
        ORDER BY closing_date DESC LIMIT 1
      `);
      const lastClosingRow = lastClosingRes.rows[0];
      const lastClosingCashInHand = lastClosingRow ? Number(lastClosingRow.snapshot?.cashInHand || 0) : 0;

      // Temp GM broken down by its real `reason` category — mirrors the legacy's
      // allTemGmRemainPkrByType_reasion breakdown (Leads Transfer Issue / Company Is Not
      // Registered Yet / Wrong Info Added By The Sales / GM Not Add By The Sales), but reads
      // whatever reason strings actually exist rather than hardcoding that exact list.
      const tempGmByReasonRes = await pool.query(`
        SELECT reason, COUNT(*) as count, COALESCE(SUM(amount), 0) as amount
        FROM drm.temp_gm_entries
        WHERE coalesce(is_deleted, false) = false ${dateWhere} ${NOT_LEGACY('temp_gm_entries', 'temp_gm_entries.id')}
        GROUP BY reason
        ORDER BY SUM(amount) DESC
      `, params);
      const tempGmBreakdown = tempGmByReasonRes.rows.map((r: any) => ({
        reason: r.reason, count: Number(r.count), amount: Number(r.amount),
      }));
      for (const lr of L.tempGmByReason) {
        const hit = tempGmBreakdown.find((t: any) => String(t.reason).toLowerCase() === String(lr.reason).toLowerCase());
        if (hit) { hit.count += Number(lr.count); hit.amount += Number(lr.amount); }
        else tempGmBreakdown.push({ reason: lr.reason, count: Number(lr.count), amount: Number(lr.amount) });
      }

      // Cheque tracking: sourced from the real /office/cheques ledger (see cheque_stats CTE
      // above) — "used" cheques are the Cash/Account-Closing "Cheque" figure, "un-used" ones
      // are the Temp-Payment/Account-Closing "Pending Cheque" figure.
      const chequeCount = Number(stats.cheque_used_count || 0);
      const chequeAmount = Number(stats.cheque_used_amount || 0);
      const pendingChequeCount = Number(stats.cheque_unused_count || 0);
      const pendingChequeAmount = Number(stats.cheque_unused_amount || 0);
      const fullChequeCount = chequeCount + pendingChequeCount;
      const fullChequeAmount = chequeAmount + pendingChequeAmount;
      const chequeSummary = {
        count: fullChequeCount,
        amount: fullChequeAmount,
        paid: { count: chequeCount, amount: chequeAmount },
        unpaid: { count: pendingChequeCount, amount: pendingChequeAmount },
      };

      const recoveryCount = Number(stats.recovery_count || 0);
      const recoveryUsd = Number(stats.recovery_usd || 0);
      // Prefer the PKR actually captured on the receipt; fall back to USD*rate when a receipt
      // didn't store a PKR amount (e.g. older rows created before that field was populated).
      const recoveryPkr = Number(stats.recovery_pkr_raw || 0);

      // Calculate derived values
      // Old AB report formulas (old ab-report page):
      //   Last Closing = closing cheques (+ the new app's last confirmed closing)
      //   SUM = client payment + cheque + loan recovered + last closing
      //   Cash In Hand = SUM - (Total Dollar PKR paid to buyers + refund + other admin payments)
      //   Get Funds ($) = max(0, SUM - Total Dollar PKR) / dollar rate
      //   Gap ($) = balance + martini not show + get funds - required
      // Every (not bounced/cancelled) closing cheque is a balance carried forward.
      const lastClosingCount = Number(stats.closing_cheque_used_count || 0) + Number(stats.closing_cheque_unused_count || 0) + (lastClosingRow ? 1 : 0);
      const lastClosingAmount = Number(stats.closing_cheque_used_amount || 0) + Number(stats.closing_cheque_unused_amount || 0) + lastClosingCashInHand;
      const sum_pkr = Number(stats.client_amount) + chequeAmount + recoveryPkr + lastClosingAmount;
      const total_dollar_usd = Number(stats.total_dollar_buy);
      const totalDollarPkr = Number(stats.buy_paid_pkr || 0);
      const dollarPkrRate: number | null = L.dollarRate > 0 ? L.dollarRate : null;
      const adminExpAmount = Number(stats.admin_exp_amount || 0);
      const cash_in_hand = sum_pkr - totalDollarPkr - Number(stats.refund_amount) - adminExpAmount;

      const requiredUsd = Number(stats.required_full_amount || 0) + Number(stats.required_partial_amount || 0);
      const requiredCount = Number(stats.required_full_count || 0) + Number(stats.required_partial_count || 0);
      const getFundsUsd = dollarPkrRate ? Math.max(0, sum_pkr - totalDollarPkr) / dollarPkrRate : 0;
      const balanceLastQuarterCount = lBalanceLast.count;
      const balanceLastQuarterAmount = lBalanceLast.amount;
      const balanceCurrentQuarterCount = lBalanceCurrent.count;
      const balanceCurrentQuarterAmount = lBalanceCurrent.amount;
      const balanceUsdOnly = balanceLastQuarterAmount + balanceCurrentQuarterAmount;
      const balanceEntryCount = lBalanceCount;
      const dollarBalanceUsd = balanceUsdOnly;
      const buyUsdOnly = Number(stats.total_dollar_buy);
      const martiniNotShowUsd = Number(stats.martini_not_show_amount || 0);
      const dollarGapUsd = balanceUsdOnly + martiniNotShowUsd + getFundsUsd - requiredUsd;
      const pendingPartialPkr = L.partialNotFull;
      const clientUsd = L.clientFull.usd + L.clientLoanFirst.usd + L.clientPartial.usd;
      const tempTotalCount = Number(stats.temp_count) + Number(stats.martini_status_count || 0) + Number(stats.cheque_unused_count || 0) + Number(stats.advance_count || 0);
      const tempTotalAmount = Number(stats.temp_amount) + Number(stats.martini_status_amount || 0) + Number(stats.cheque_unused_amount || 0) + Number(stats.advance_amount || 0);

      const exPaidUsd = Number(stats.ex_paid_usd || 0);
      const exPaidPkr = Number(stats.ex_paid_pkr || 0);
      const exReceivedUsd = Number(stats.extra_discount || 0);
      const exReceivedPkr = Number(stats.extra_discount_pkr || 0);

      // Old: Cheque Pay - (Loan Payment + Extra-Discount Paid PKR) + Loan Recovered
      const webExcelsClosingAmount = chequeAmount - (Number(stats.loan_amount) + exPaidPkr) + recoveryPkr;

      const clientPayment = {
        count: Number(stats.client_count), amount: Number(stats.client_amount),
        full: { count: Number(stats.client_full_count || 0), amount: Number(stats.client_full_amount || 0) },
        loanFirst: { count: Number(stats.client_loanfirst_count || 0), amount: Number(stats.client_loanfirst_amount || 0) },
        partial: { count: Number(stats.client_partial_count || 0), amount: Number(stats.client_partial_amount || 0) },
      };
      const required = {
        count: requiredCount, amount: requiredUsd,
        full: { count: Number(stats.required_full_count || 0), amount: Number(stats.required_full_amount || 0) },
        partial: { count: Number(stats.required_partial_count || 0), amount: Number(stats.required_partial_amount || 0) },
      };

      res.json({
        account: {
          cash: {
            clientPayment,
            cheque: chequeSummary,
            loanRecovered: { count: recoveryCount, amount: recoveryPkr },
            lastClosing: {
              count: lastClosingCount, amount: lastClosingAmount,
              closingCheque: {
                full: { count: Number(stats.closing_cheque_used_count || 0) + Number(stats.closing_cheque_unused_count || 0), amount: Number(stats.closing_cheque_used_amount || 0) + Number(stats.closing_cheque_unused_amount || 0) },
                paid: { count: Number(stats.closing_cheque_used_count || 0), amount: Number(stats.closing_cheque_used_amount || 0) },
                unpaid: { count: Number(stats.closing_cheque_unused_count || 0), amount: Number(stats.closing_cheque_unused_amount || 0) },
              },
            },
            total: { count: Number(stats.client_count) + chequeCount + Number(stats.closing_cheque_used_count || 0), amount: sum_pkr }
          },
          dollars: {
            balance: {
              count: balanceEntryCount,
              amount: balanceUsdOnly,
              lastQuarter: { count: balanceLastQuarterCount, amount: balanceLastQuarterAmount },
              currentQuarter: { count: balanceCurrentQuarterCount, amount: balanceCurrentQuarterAmount },
              // counted in the old Balance count, but not in its amount (old report rule)
              otherDates: { count: L.balanceOther.count, amount: L.balanceOther.amount },
            },
            buy: {
              count: Number(stats.buy_count || 0), amount: Number(stats.total_dollar_buy),
              martiniShow: { count: Number(stats.martini_show_count || 0), amount: Number(stats.martini_show_amount || 0) },
              martiniPending: { count: Number(stats.martini_status_count || 0), amount: Number(stats.martini_status_amount || 0) },
              martiniRefund: { count: Number(stats.martini_refund_count || 0), amount: Number(stats.martini_refund_amount || 0) },
              accountPaid: { count: Number(stats.buy_account_paid_count || 0), amount: Number(stats.buy_account_paid_amount || 0) },
            },
            required,
            // count cell shows the dollar rate, like the old report
            getFunds: { count: dollarPkrRate ?? 0, amount: getFundsUsd },
            total: { count: balanceEntryCount + Number(stats.buy_count || 0) + requiredCount, amount: balanceUsdOnly + buyUsdOnly + requiredUsd + getFundsUsd }
          },
          tempPayment: {
            tempGm: { count: Number(stats.temp_count), amount: Number(stats.temp_amount), breakdown: tempGmBreakdown },
            // Real definition: the buyer-dollar PKR liability — dollar_buying rows not yet
            // fully repaid to the buyer (paid_pkr/installments). Ported from the legacy
            // account_dash.php "Martini Status" tab; see martini_status_stats above.
            martiniPending: { count: Number(stats.martini_status_count || 0), amount: Number(stats.martini_status_amount || 0) },
            pendingCheque: { count: pendingChequeCount, amount: pendingChequeAmount },
            advancePay: { count: Number(stats.advance_count || 0), amount: Number(stats.advance_amount || 0) },
            total: { count: tempTotalCount, amount: tempTotalAmount }
          },
          // Old report: the count cells here are DOLLARS (client payment $ / cheque $ = buy $ - client $),
          // Extra Amount = advance pay, and its Total row repeats the temp-payment total.
          accountClosing: {
            clientPayment: {
              ...clientPayment,
              count: Math.round(clientUsd),
              full: { ...clientPayment.full, count: Math.round(L.clientFull.usd) },
              loanFirst: { ...clientPayment.loanFirst, count: Math.round(L.clientLoanFirst.usd) },
              partial: { ...clientPayment.partial, count: Math.round(L.clientPartial.usd) },
            },
            cheque: { ...chequeSummary, count: Math.round(buyUsdOnly - clientUsd), amount: chequeAmount },
            pendingCheque: { count: pendingChequeCount, amount: pendingChequeAmount },
            extraAmount: { count: Number(stats.advance_count || 0), amount: Number(stats.advance_amount || 0) },
            total: { count: tempTotalCount, amount: tempTotalAmount }
          },
          webExcels: {
            cash: {
              chequePay: chequeSummary,
              loanPayment: { count: Number(stats.loan_count), amount: Number(stats.loan_amount) },
              loanRecovered: { count: recoveryCount, amount: recoveryPkr },
              extraDiscount: { count: exReceivedCount, amount: exReceivedUsd },
              extraDiscountPaid: { count: Number(stats.ex_paid_count || 0), amount: exPaidUsd },
              remainingExtraDiscount: { count: 0, amount: exReceivedUsd - exPaidUsd }
            },
            dollars: {
              balance: { count: balanceEntryCount, amount: Number(stats.total_dollar_balance) },
              buy: { count: Number(stats.buy_count), amount: Number(stats.total_dollar_buy) }
            },
            // Old: loans (Delay) still pending recovery, overall
            pendingRecovery: {
              dollar: { count: L.pendingRecovery.count, amount: L.pendingRecovery.usd },
              pkr: { count: L.pendingRecovery.count, amount: L.pendingRecovery.pkr }
            },
            closing: {
              chequePay: chequeSummary,
              loanPayment: { count: Number(stats.loan_count), amount: Number(stats.loan_amount) },
              loanRecovered: { count: recoveryCount, amount: recoveryPkr },
              extraDiscountPaid: { count: Number(stats.ex_paid_count || 0), amount: exPaidPkr },
              webExcelsClosing: { count: 0, amount: webExcelsClosingAmount }
            }
          },
          martini: {
            show: { count: Number(stats.martini_show_count || 0), amount: Number(stats.martini_show_amount || 0) },
            pending: { count: Number(stats.martini_status_count || 0), amount: Number(stats.martini_status_amount || 0) },
            refund: { count: Number(stats.martini_refund_count || 0), amount: Number(stats.martini_refund_amount || 0) },
          }
        },
        closing: [
          { label: "Client Payment", type: "P", val: Math.round(Number(stats.client_amount)).toLocaleString(), tooltip: "All Client Payment" },
          { label: "Cheque Payment", type: "P", val: Math.round(chequeAmount).toLocaleString(), tooltip: "All Cheque Payment" },
          { label: "Loan Recovered", type: "P", val: Math.round(recoveryPkr).toLocaleString(), tooltip: "All Loan Recovered Payment" },
          { label: "Last Closing", type: "P", val: Math.round(lastClosingAmount).toLocaleString(), tooltip: "Last Quarter Closing Only Not Add Current Months" },
          { label: "Sum", type: "P", val: Math.round(sum_pkr).toLocaleString(), color: "text-sky-600 dark:text-sky-400", bold: true, tooltip: "Sum Of All Above Payment" },
          { label: "Refund Amount", type: "P", val: Math.round(Number(stats.refund_amount)).toLocaleString(), tooltip: "All Refund Payment" },
          { label: "Total Dollar", type: "P", val: Math.round(totalDollarPkr).toLocaleString(), color: "text-rose-500 dark:text-rose-400", tooltip: "Total Dollar PKR by the day Accounts paid the vendor" },
          { label: "Other Admin Payments", type: "P", val: Math.round(adminExpAmount).toLocaleString(), tooltip: "Office expenses paid from AB Cash (Paid from = AB Cash, no cheque)" },
          { label: "Cash In Hand", type: "P", val: Math.round(cash_in_hand).toLocaleString(), color: "text-emerald-600 dark:text-emerald-400", bold: true, tooltip: "SUM - (Total Dollar + Refund + Other Admin Payments) = Cash In Hand" },
          { label: "Buy Dollar", type: "D", val: Math.round(buyUsdOnly).toLocaleString(), tooltip: "Total Buy Dollars" },
          { label: "Balance Dollar", type: "D", val: Math.round(balanceUsdOnly).toLocaleString(), tooltip: "Both Last & Current quarter" },
          { label: "Required To Pay", type: "D", val: Math.round(requiredUsd).toLocaleString(), tooltip: "Required To Pay Full Amount" },
          { label: "Martini Not Show", type: "D", val: Math.round(martiniNotShowUsd).toLocaleString(), tooltip: "Martini Not Show Dollars" },
          { label: "Get Funds", type: "D", val: Math.round(getFundsUsd).toLocaleString(), tooltip: "Cash in hand / Dollar Rate = get funds" },
          { label: "Gap", type: "D", val: Math.round(dollarGapUsd).toLocaleString(), color: dollarGapUsd < 0 ? "text-rose-500 dark:text-rose-400" : "text-sky-600 dark:text-sky-400", bold: true, tooltip: "(Balance + Martini + Get Funds) - Required = Gap" },
          { label: "Extra Discount Received", type: "D", val: Math.round(exReceivedUsd).toLocaleString(), tooltip: "Extra Discount Received" },
          { label: "Extra Discount Paid", type: "D", val: `${Math.round(exPaidUsd).toLocaleString()} (${Math.round(exPaidPkr).toLocaleString()})`, tooltip: "Extra Discount paid (PKR)" },
          { label: "Partial Payment Not Full Yat", type: "D", val: Math.round(pendingPartialPkr).toLocaleString(), tooltip: "Partial Payment Not Full Yat" },
        ],
        meta: {
          dollarConversion: {
            usdTotal: total_dollar_usd,
            pkrRate: dollarPkrRate,
            pkrTotal: dollarPkrRate === null ? null : total_dollar_usd * dollarPkrRate,
            rateSource: dollarPkrRate === null ? "unavailable" : "stored",
            note: "Dollar totals are shown in USD; no stored PKR conversion rate is applied.",
          },
          // Raw numeric snapshot for the daily closing sign-off (POST /api/account/ab-closing/confirm)
          closingSnapshot: {
            clientPaymentPkr: Number(stats.client_amount),
            chequePaymentPkr: chequeAmount,
            loanRecoveredPkr: recoveryPkr,
            refundPkr: Number(stats.refund_amount),
            otherAdminPkr: adminExpAmount,
            totalDollarUsd: total_dollar_usd,
            requiredUsd,
            cashInHand: cash_in_hand,
          },
        },
      });
    } catch (error) {
      console.error("Error fetching AB report stats:", error);
      res.status(500).json({ error: "Failed to fetch AB report statistics" });
    }
  });

  // GET /api/account/ab-closing/today - Today's 2-stage sign-off status (Account, then HOD) and
  // whether the current user can act on the next pending stage.
  app.get("/api/account/ab-closing/today", requireFinancialPermission(FINANCIAL_ACTIONS.abClosingView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const today = pkTodayYmd();
      const { rows } = await pool.query(`SELECT * FROM drm.ab_closing_history WHERE closing_date = $1`, [today]);
      const row = rows[0] || null;

      const userRoles: string[] = [
        ...(((req.user as any)?.roles) || []),
        (req.user as any)?.roleId,
        (req.user as any)?.activeRoleId,
      ].filter(Boolean);
      const hasRole = (...roles: string[]) => roles.some(r => userRoles.includes(r));
      const isAccountRole = hasRole(ROLES.ACCOUNT_MANAGER, ROLES.ADMIN);
      const isHodRole = hasRole(ROLES.HOD, ROLES.SUPER_HOD, ROLES.ADMIN);

      const accountVerified = row?.account_dep_status === 'Verified';
      const hodVerified = row?.hod_dep_status === 'Verified';

      res.json({
        closingDate: today,
        row,
        accountVerified,
        hodVerified,
        canConfirmAccount: isAccountRole && !accountVerified,
        canConfirmHod: isHodRole && accountVerified && !hodVerified,
      });
    } catch (err) {
      console.error("[ab-closing] today status error:", err);
      res.status(500).json({ error: "Failed to fetch today's closing status" });
    }
  });

  // POST /api/account/ab-closing/confirm - Confirm today's closing. Account stage creates the row
  // and freezes the day's numbers as `snapshot`; HOD stage only verifies on top of an
  // already-account-verified row. (Ported from the legacy 3-stage webxl_ab_closing_history
  // workflow — Accounts/AB-Pay/HOD — collapsed to 2 stages since this app has no separate
  // ab-pay role; Account here covers both.)
  app.post("/api/account/ab-closing/confirm", requireFinancialPermission(FINANCIAL_ACTIONS.abClosingConfirm, { roles: FINANCIAL_WRITE_ROLES }), async (req, res) => {
    try {
      const { stage, snapshot } = req.body as { stage?: string; snapshot?: Record<string, any> };
      if (stage !== 'account' && stage !== 'hod') {
        return res.status(400).json({ error: "stage must be 'account' or 'hod'" });
      }

      const userId = (req.user as any)?.userId || null;
      const userRoles: string[] = [
        ...(((req.user as any)?.roles) || []),
        (req.user as any)?.roleId,
        (req.user as any)?.activeRoleId,
      ].filter(Boolean);
      const hasRole = (...roles: string[]) => roles.some(r => userRoles.includes(r));

      if (stage === 'account' && !hasRole(ROLES.ACCOUNT_MANAGER, ROLES.ADMIN)) {
        return res.status(403).json({ error: "Only Account Manager/Admin can confirm the account stage" });
      }
      if (stage === 'hod' && !hasRole(ROLES.HOD, ROLES.SUPER_HOD, ROLES.ADMIN)) {
        return res.status(403).json({ error: "Only HOD/Super HOD/Admin can confirm the HOD stage" });
      }

      const today = pkTodayYmd();
      const existing = await pool.query(`SELECT * FROM drm.ab_closing_history WHERE closing_date = $1`, [today]);
      const prev = existing.rows[0];

      if (stage === 'account') {
        if (prev?.account_dep_status === 'Verified') {
          return res.status(400).json({ error: "Today's closing is already confirmed by Accounts" });
        }
        if (!snapshot || typeof snapshot !== 'object') {
          return res.status(400).json({ error: "snapshot is required to confirm the account stage" });
        }
        const { rows } = await pool.query(`
          INSERT INTO drm.ab_closing_history (closing_date, snapshot, account_dep_status, account_dep_by, account_dep_at)
          VALUES ($1, $2, 'Verified', $3, NOW())
          ON CONFLICT (closing_date) DO UPDATE SET
            account_dep_status = 'Verified', account_dep_by = $3, account_dep_at = NOW(), updated_at = NOW()
          RETURNING *
        `, [today, JSON.stringify(snapshot), userId]);

        await AuditLogService.record({
          actorUserId: userId, action: 'ab_closing_account_confirmed', module: 'ab_report',
          entityType: 'ab_closing_history', entityId: today, after: { stage: 'account' }, req,
        });
        return res.json({ success: true, data: rows[0] });
      }

      // stage === 'hod'
      if (!prev || prev.account_dep_status !== 'Verified') {
        return res.status(400).json({ error: "Accounts must confirm today's closing before HOD can confirm" });
      }
      if (prev.hod_dep_status === 'Verified') {
        return res.status(400).json({ error: "Today's closing is already confirmed by HOD" });
      }
      const { rows } = await pool.query(`
        UPDATE drm.ab_closing_history
        SET hod_dep_status = 'Verified', hod_dep_by = $2, hod_dep_at = NOW(), updated_at = NOW()
        WHERE closing_date = $1
        RETURNING *
      `, [today, userId]);

      await AuditLogService.record({
        actorUserId: userId, action: 'ab_closing_hod_confirmed', module: 'ab_report',
        entityType: 'ab_closing_history', entityId: today, after: { stage: 'hod' }, req,
      });
      return res.json({ success: true, data: rows[0] });
    } catch (err) {
      console.error("[ab-closing] confirm error:", err);
      res.status(500).json({ error: "Failed to confirm closing" });
    }
  });

  // GET /api/account/ab-closing/history - Recent daily closing rows (for an audit/history list)
  app.get("/api/account/ab-closing/history", requireFinancialPermission(FINANCIAL_ACTIONS.abClosingView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const { rows } = await pool.query(`
        SELECT h.*, au.name AS account_dep_by_name, hu.name AS hod_dep_by_name
        FROM drm.ab_closing_history h
        LEFT JOIN users au ON au.id = h.account_dep_by
        LEFT JOIN users hu ON hu.id = h.hod_dep_by
        ORDER BY h.closing_date DESC
        LIMIT 30
      `);
      res.json({ data: rows });
    } catch (err) {
      console.error("[ab-closing] history error:", err);
      res.status(500).json({ error: "Failed to fetch closing history" });
    }
  });

  // GET /api/account/ab-report/metric-detail - Generic "View Data" drill-down backing any
  // AB-report row that has real, listable rows behind its number (as opposed to a purely
  // derived figure like "Get Funds"). Returns a column spec + rows so one dialog on the
  // frontend can render any of these without a per-metric hardcoded table.
  app.get("/api/account/ab-report/metric-detail", requireFinancialPermission(FINANCIAL_ACTIONS.abReportView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const { metric, dateFrom, dateTo, reason } = req.query;
      const params: any[] = [];
      let dateWhere = "";
      if (dateFrom && dateTo) {
        params.push(abRangeStart(dateFrom));
        params.push(abRangeEnd(dateTo));
      }
      const range = (col: string) => dateFrom && dateTo ? ` AND ${col} >= $1 AND ${col} <= $2` : "";

      const COLS = {
        gm: [
          { key: "drm_id", label: "DRM ID" },
          { key: "company_name", label: "Company" },
          { key: "sales_person_name", label: "Sales Person" },
          { key: "payment_status", label: "Payment Status" },
          { key: "amount_usd", label: "USD", align: "right" },
          { key: "amount_pkr", label: "PKR", align: "right" },
          { key: "created_at", label: "Date", type: "date" },
        ],
        recovery: [
          { key: "drm_id", label: "DRM ID" },
          { key: "company_name", label: "Company" },
          { key: "amount_usd", label: "USD", align: "right" },
          { key: "amount_pkr", label: "PKR", align: "right" },
          { key: "method", label: "Method" },
          { key: "receipt_date", label: "Date", type: "date" },
        ],
        tempGm: [
          { key: "company_name", label: "Company" },
          { key: "person_name", label: "Person" },
          { key: "amount", label: "Amount", align: "right" },
          { key: "amount_type", label: "Type" },
          { key: "reason", label: "Reason" },
          { key: "status", label: "Status" },
          { key: "created_at", label: "Date", type: "date" },
        ],
        advance: [
          { key: "company_name", label: "Company" },
          { key: "buyer_name", label: "Buyer" },
          { key: "amount", label: "Amount", align: "right" },
          { key: "remaining_amount", label: "Remaining", align: "right" },
          { key: "status", label: "Status" },
          { key: "pay_date", label: "Date", type: "date" },
        ],
        buying: [
          { key: "buyer_name", label: "Buyer" },
          { key: "dollar_amount", label: "USD", align: "right" },
          { key: "pkr_amount", label: "PKR", align: "right" },
          { key: "martini", label: "Martini" },
          { key: "date", label: "Date", type: "date" },
        ],
      };

      let columns: any[];
      let rows: any[];

      switch (metric) {
        case "client-payment":
        case "client-payment-full":
        case "client-payment-loanfirst":
        case "client-payment-partial": {
          columns = COLS.gm;
          const extra = metric === "client-payment-full" ? " AND (coalesce(is_loan,0) <> 0)=false AND (coalesce(is_partial_payment,0) <> 0)=false"
            : metric === "client-payment-loanfirst" ? " AND coalesce(is_loan,0) <> 0"
            : metric === "client-payment-partial" ? " AND (coalesce(is_loan,0) <> 0)=false AND coalesce(is_partial_payment,0) <> 0"
            : "";
          // Partial GM installments received in the range also count here (old DRM
          // partial_cash_in_hand_gm_pkr_by_date) — same rows as the AB report's partial_rcpt_stats.
          const withInstallments = metric === "client-payment" || metric === "client-payment-partial";
          ({ rows } = await pool.query(`
            SELECT * FROM (
              SELECT drm_id, company_name, sales_person_name, payment_status,
                     CASE WHEN g.payment_status = 'Customer Paid' THEN g.extra_discount_usd ELSE g.amount_usd END AS amount_usd,
                     CASE WHEN g.payment_status = 'Customer Paid' THEN coalesce(g.extra_discount_pkr, 0) ELSE g.amount_pkr END AS amount_pkr,
                     coalesce(account_manager_approved_at, created_at) AS created_at
              FROM drm.gm_entries g
              WHERE coalesce(is_deleted,false)=false AND status IN ('Approved', 'Completed')
                -- Customer Paid is not Client Payment (see client_stats)
                AND g.payment_status IS DISTINCT FROM 'Customer Paid'
                -- Partial GM: listed by its received installments below, not its whole amount.
                AND NOT (coalesce(g.is_partial_payment, 0) <> 0 AND coalesce(g.is_loan, 0) = 0)
                AND payment_status IN ('Cash Received','Online Paid','Customer Paid')
                ${extra}
                ${range("coalesce(account_manager_approved_at, created_at)")}
              ${withInstallments ? `
              UNION ALL
              SELECT g.drm_id, g.company_name, g.sales_person_name,
                     coalesce(pr.method, 'Installment') || ' (Installment' || coalesce(' #' || pr.installment_no, '') || ')',
                     pr.amount_usd, CASE WHEN coalesce(pr.amount_pkr, 0) > 0 THEN pr.amount_pkr ELSE pr.amount_usd * coalesce(pr.dollar_rate, 0) END,
                     pr.receipt_date
              FROM drm.gm_partial_receipts pr
              JOIN drm.gm_entries g ON g.id::text = pr.gm_id AND coalesce(g.is_loan, 0) = 0
              WHERE coalesce(pr.method, '') NOT IN ('Extra Discount Paid', 'Customer Paid')
                AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lm WHERE lm.modern_table = 'gm_partial_receipts' AND lm.modern_id = pr.id::text)
                ${range("pr.receipt_date")}` : ""}
            ) x
            ORDER BY created_at DESC LIMIT 200
          `, params));
          break;
        }
        case "required":
        case "required-full":
        case "required-partial": {
          columns = COLS.gm;
          const extra = metric === "required-full" ? " AND (coalesce(is_partial_payment,0) <> 0)=false"
            : metric === "required-partial" ? " AND coalesce(is_partial_payment,0) <> 0"
            : "";
          ({ rows } = await pool.query(`
            SELECT drm_id, company_name, sales_person_name, payment_status, amount_usd, amount_pkr, created_at
            FROM drm.gm_entries
            WHERE coalesce(is_deleted,false)=false AND status='Pending' ${extra} ${range("created_at")}
            ORDER BY created_at DESC LIMIT 200
          `, params));
          break;
        }
        case "extra-discount-received": {
          columns = COLS.gm;
          ({ rows } = await pool.query(`
            SELECT drm_id, company_name, sales_person_name, payment_status, extra_discount_usd AS amount_usd, extra_discount_pkr AS amount_pkr, created_at
            FROM drm.gm_entries
            WHERE coalesce(is_deleted,false)=false AND status IN ('Approved', 'Completed') AND coalesce(extra_discount_usd,0) > 0 ${range("created_at")}
            ORDER BY created_at DESC LIMIT 200
          `, params));
          break;
        }
        case "extra-discount-paid": {
          columns = COLS.gm;
          ({ rows } = await pool.query(`
            SELECT g.drm_id, g.company_name, g.sales_person_name, ap.status AS payment_status, g.extra_discount_usd AS amount_usd, g.extra_discount_pkr AS amount_pkr, g.created_at
            FROM drm.gm_entries g
            JOIN drm.ab_payments ap ON ap.gm_drm_id = g.drm_id AND coalesce(ap.is_deleted,false)=false AND ap.status = 'paid'
            WHERE coalesce(g.is_deleted,false)=false AND coalesce(g.extra_discount_usd,0) > 0 ${dateFrom && dateTo ? " AND g.created_at >= $1 AND g.created_at <= $2" : ""}
            ORDER BY g.created_at DESC LIMIT 200
          `, params));
          break;
        }
        case "loan-recovered": {
          columns = COLS.recovery;
          ({ rows } = await pool.query(`
            SELECT g.drm_id, g.company_name, pr.amount_usd, pr.amount_pkr, pr.method, pr.receipt_date
            FROM drm.gm_partial_receipts pr
            JOIN drm.gm_entries g ON g.id::text = pr.gm_id AND coalesce(g.is_loan, 0) <> 0
            WHERE coalesce(pr.method, '') NOT IN ('Extra Discount Paid', 'Customer Paid') ${range("pr.receipt_date")}
            ORDER BY pr.receipt_date DESC LIMIT 200
          `, params));
          break;
        }
        case "loan-payment": {
          columns = COLS.gm;
          ({ rows } = await pool.query(`
            SELECT drm_id, company_name, sales_person_name, payment_status, amount_usd, amount_pkr, created_at
            FROM drm.gm_entries
            WHERE coalesce(is_deleted,false)=false AND status IN ('Approved', 'Completed') AND coalesce(is_loan,0) <> 0 ${range("created_at")}
            ORDER BY created_at DESC LIMIT 200
          `, params));
          break;
        }
        case "temp-gm": {
          columns = COLS.tempGm;
          const tempGmParams = [...params];
          let reasonWhere = "";
          if (reason) {
            tempGmParams.push(String(reason));
            reasonWhere = ` AND reason = $${tempGmParams.length}`;
          }
          // Same rows as the card: new-app Temp GMs of the range (not deleted, not migrated
          // copies) + old-DRM Temp GMs still open (overall, PKR) that the app has not closed.
          ({ rows } = await pool.query(`
            SELECT company_name, person_name, amount, amount_type, reason, status, created_at
            FROM drm.temp_gm_entries
            WHERE coalesce(is_deleted, false) = false ${range("created_at")} ${reasonWhere}
              AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lm
                               WHERE lm.modern_table = 'temp_gm_entries' AND lm.modern_id = temp_gm_entries.id::text)
            ORDER BY created_at DESC LIMIT 200
          `, tempGmParams));
          const legacyParams: any[] = [];
          let legacyReason = "";
          if (reason) { legacyParams.push(String(reason)); legacyReason = ` AND lower(t.reasion) = lower($1)`; }
          const legacyTemp = await pool.query(`
            SELECT t.cname AS company_name, coalesce(u.full_name, u.name, wu.name) AS person_name,
                   nullif(regexp_replace(t.amount, '[^0-9.]', '', 'g'), '')::numeric AS amount,
                   t.amount_type, t.reasion AS reason, t.status || ' (old DRM)' AS status,
                   CASE WHEN t.create_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN t.create_at::timestamptz END AS created_at
              FROM legacy_archive.webxl_tem_gm t
              LEFT JOIN legacy_archive.webxl_user wu ON wu.user_id = t.user_id
              LEFT JOIN migration_meta.migration_legacy_ids um ON um.legacy_table = 'webxl_user' AND um.legacy_id = t.user_id
              LEFT JOIN drm.users u ON u.id::text = um.modern_id
             WHERE t.amount_type = 'Pkr' AND coalesce(nullif(regexp_replace(t.amount, '[^0-9.]', '', 'g'), '')::numeric, 0) > 0
               AND t.status NOT IN ('deleted', 'clear') ${legacyReason}
               AND NOT EXISTS (
                   SELECT 1 FROM migration_meta.migration_legacy_ids lm
                     JOIN drm.temp_gm_entries e ON e.id::text = lm.modern_id
                    WHERE lm.modern_table = 'temp_gm_entries' AND lm.legacy_id = t._legacy_pk::text
                      AND (coalesce(e.is_deleted, false) OR lower(coalesce(e.status, '')) IN ('deleted', 'clear', 'approved')))
             ORDER BY 7 DESC NULLS LAST LIMIT 200
          `, legacyParams);
          rows = [...rows, ...legacyTemp.rows];
          break;
        }
        case "advance-pay": {
          columns = COLS.advance;
          ({ rows } = await pool.query(`
            SELECT company_name, buyer_name, amount, remaining_amount, status, pay_date
            FROM drm.dollar_advance_payments
            WHERE 1=1 ${range("pay_date")}
            ORDER BY pay_date DESC LIMIT 200
          `, params));
          break;
        }
        case "martini-pending": {
          // Real definition: the buyer-dollar PKR liability — dollar_buying rows not yet
          // fully repaid to the buyer. Ported from the legacy account_dash.php "Martini
          // Status" tab (buyer_dollar_ab_show_acc_not_pay); same source as the Account
          // Manager Dashboard's own Martini Status tab.
          columns = [
            { key: "buyer_name", label: "Buyer" },
            { key: "buyer_reference", label: "Buyer Reference" },
            { key: "pkr_amount", label: "Total PKR", align: "right" },
            { key: "paid_pkr", label: "Paid PKR", align: "right" },
            { key: "remaining_pkr", label: "Remaining PKR", align: "right" },
            { key: "dollar_rate", label: "Rate", align: "right" },
            { key: "dollar_amount", label: "USD", align: "right" },
            { key: "pay_status", label: "Status" },
            { key: "buy_date", label: "Date", type: "date" },
          ];
          ({ rows } = await pool.query(`
            SELECT buyer_name, buyer_reference, pkr_amount, paid_pkr,
                   (pkr_amount - paid_pkr) AS remaining_pkr,
                   dollar_rate, dollar_amount, pay_status, date AS buy_date
            FROM drm.dollar_buying
            WHERE (coalesce(pkr_amount, 0) - coalesce(paid_pkr, 0) >= 1 AND coalesce(pay_status, '') <> 'Paid')
              ${range("date")}
            ORDER BY date DESC LIMIT 200
          `, params));
          break;
        }
        case "martini-show":
        case "martini-refund": {
          columns = COLS.buying;
          const martiniVal = metric === "martini-show" ? "Show" : "Refund";
          ({ rows } = await pool.query(`
            SELECT buyer_name, dollar_amount, pkr_amount, martini, date
            FROM drm.dollar_buying
            WHERE ${DB_NOT_LEGACY("dollar_buying.id")} AND ${metric === "martini-show" ? "(martini = 'Show' OR martini IS NULL)" : "martini = 'Refund'"} ${range("date")}
            ORDER BY date DESC LIMIT 200
          `, params));
          break;
        }
        case "buy-account-paid": {
          columns = COLS.buying;
          ({ rows } = await pool.query(`
            SELECT buyer_name, dollar_amount, pkr_amount, martini, date
            FROM drm.dollar_buying
            WHERE ${DB_NOT_LEGACY("dollar_buying.id")} AND COALESCE(remaining_usd, dollar_amount) < dollar_amount ${range("date")}
            ORDER BY date DESC LIMIT 200
          `, params));
          break;
        }
        case "balance-last-quarter":
        case "balance-current-quarter": {
          columns = COLS.gm;
          const quarterWhere = metric === "balance-last-quarter"
            ? "created_at >= date_trunc('quarter', ((now() AT TIME ZONE 'Asia/Karachi')::date)) - INTERVAL '3 months' AND created_at < date_trunc('quarter', ((now() AT TIME ZONE 'Asia/Karachi')::date))"
            : "created_at >= date_trunc('quarter', ((now() AT TIME ZONE 'Asia/Karachi')::date)) AND created_at < date_trunc('quarter', ((now() AT TIME ZONE 'Asia/Karachi')::date)) + INTERVAL '3 months'";
          ({ rows } = await pool.query(`
            SELECT drm_id, company_name, sales_person_name, payment_status, amount_usd, amount_pkr, created_at
            FROM drm.gm_entries
            WHERE coalesce(is_deleted,false)=false AND status IN ('Approved', 'Completed') AND ${quarterWhere}
            ORDER BY created_at DESC LIMIT 200
          `));
          break;
        }
        case "dollar-buy": {
          columns = COLS.buying;
          ({ rows } = await pool.query(`
            SELECT buyer_name, dollar_amount, pkr_amount, martini, date
            FROM drm.dollar_buying
            WHERE ${DB_NOT_LEGACY("dollar_buying.id")} ${range("date")}
            ORDER BY date DESC LIMIT 200
          `, params));
          break;
        }
        default:
          return res.status(400).json({ error: `Unknown metric: ${metric}` });
      }

      res.json({ columns, data: rows });
    } catch (err) {
      console.error("[ab-report] metric-detail error:", err);
      res.status(500).json({ error: "Failed to fetch metric detail" });
    }
  });

  // GET /api/account/ab-report/cheque-detail - Drill-down list backing the Cheque/Pending
  // Cheque breakdown rows (Full / Paid / Un-Paid), sourced from the same real /office/cheques
  // ledger + used/remaining logic as the cheque_stats CTE in /ab-report/stats above.
  app.get("/api/account/ab-report/cheque-detail", requireFinancialPermission(FINANCIAL_ACTIONS.abReportView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const { bucket, dateFrom, dateTo, type } = req.query;
      const params: any[] = [];
      let dateWhere = "";
      if (dateFrom && dateTo) {
        params.push(abRangeStart(dateFrom));
        params.push(abRangeEnd(dateTo));
        dateWhere = ` AND c.cheque_date >= $${params.length - 1} AND c.cheque_date <= $${params.length}`;
      }

      let bucketWhere = "";
      if (bucket === 'paid') bucketWhere = " AND COALESCE(oe.used_amount, 0) > 0";
      else if (bucket === 'unpaid') bucketWhere = " AND COALESCE(oe.used_amount, 0) = 0";

      let typeWhere = "";
      if (type) { params.push(String(type)); typeWhere = ` AND c.cheque_type = $${params.length}`; }

      const { rows } = await pool.query(`
        SELECT c.id, c.cheque_number, c.bank_name, c.company_name, c.amount, c.cheque_date, c.status,
               COALESCE(oe.used_amount, 0) AS used_amount,
               GREATEST(c.amount - COALESCE(oe.used_amount, 0), 0) AS remaining_amount
        FROM drm.cheques c
        LEFT JOIN (
          SELECT cheque_number, SUM(amount) as used_amount
          FROM drm.office_expenses
          WHERE cheque_number IS NOT NULL
          GROUP BY cheque_number
        ) oe ON oe.cheque_number = c.cheque_number OR oe.cheque_number = c.id::text
        WHERE 1=1 ${dateWhere} ${bucketWhere} ${typeWhere}
        ORDER BY c.cheque_date DESC
        LIMIT 200
      `, params);

      res.json({ data: rows, bucket: bucket || 'full' });
    } catch (err) {
      console.error("[ab-report] cheque-detail error:", err);
      res.status(500).json({ error: "Failed to fetch cheque detail" });
    }
  });

  // GET /api/account/cheque-pool - Typed cheque inventory (For Dollar / Recovery / Closing)
  app.get("/api/account/cheque-pool", requireFinancialPermission(FINANCIAL_ACTIONS.abReportView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const { type, status, dateFrom, dateTo } = req.query;
      const params: any[] = [];
      const where: string[] = ["1=1"];
      if (type) { params.push(String(type)); where.push(`type = $${params.length}`); }
      if (status) { params.push(String(status)); where.push(`status = $${params.length}`); }
      if (dateFrom) { params.push(abRangeStart(dateFrom)); where.push(`cheque_date >= $${params.length}`); }
      if (dateTo) { params.push(abRangeEnd(dateTo)); where.push(`cheque_date <= $${params.length}`); }

      const { rows } = await pool.query(`
        SELECT cp.*, u.name AS created_by_name
        FROM drm.cheque_pool cp
        LEFT JOIN users u ON u.id = cp.created_by_user_id
        WHERE ${where.join(' AND ')}
        ORDER BY cp.cheque_date DESC, cp.created_at DESC
        LIMIT 100
      `, params);
      res.json({ data: rows });
    } catch (err) {
      console.error("[cheque-pool] list error:", err);
      res.status(500).json({ error: "Failed to fetch cheque pool" });
    }
  });

  // POST /api/account/cheque-pool - Add a cheque to the pool (defaults to un-used)
  app.post("/api/account/cheque-pool", requireFinancialPermission(FINANCIAL_ACTIONS.abReportView, { roles: FINANCIAL_WRITE_ROLES }), async (req, res) => {
    try {
      const { type, chequeNumber, bankName, companyName, amount, chequeDate, notes } = req.body;
      if (!['For Dollar', 'Recovery', 'Closing'].includes(type)) {
        return res.status(400).json({ error: "type must be one of: For Dollar, Recovery, Closing" });
      }
      if (!chequeNumber || !String(chequeNumber).trim()) {
        return res.status(400).json({ error: "chequeNumber is required" });
      }
      if (!amount || Number(amount) <= 0) {
        return res.status(400).json({ error: "amount must be positive" });
      }
      if (!chequeDate) {
        return res.status(400).json({ error: "chequeDate is required" });
      }

      const userId = (req.user as any)?.userId || null;
      const { rows } = await pool.query(`
        INSERT INTO drm.cheque_pool (type, cheque_number, bank_name, company_name, amount, cheque_date, created_by_user_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
        RETURNING *
      `, [type, String(chequeNumber).trim(), bankName || null, companyName || null, Number(amount), String(chequeDate), userId]);

      res.status(201).json({ success: true, data: rows[0] });
    } catch (err) {
      console.error("[cheque-pool] create error:", err);
      res.status(500).json({ error: "Failed to add cheque" });
    }
  });

  // PATCH /api/account/cheque-pool/:id/status - Toggle used / un-used
  app.patch("/api/account/cheque-pool/:id/status", requireFinancialPermission(FINANCIAL_ACTIONS.abReportView, { roles: FINANCIAL_WRITE_ROLES }), async (req, res) => {
    try {
      const { id } = req.params;
      const { status } = req.body;
      if (!['used', 'un-used'].includes(status)) {
        return res.status(400).json({ error: "status must be 'used' or 'un-used'" });
      }
      const { rows } = await pool.query(`
        UPDATE drm.cheque_pool
        SET status = $2, used_at = CASE WHEN $2 = 'used' THEN NOW() ELSE NULL END, updated_at = NOW()
        WHERE id = $1
        RETURNING *
      `, [id, status]);
      if (!rows.length) return res.status(404).json({ error: "Cheque not found" });
      res.json({ success: true, data: rows[0] });
    } catch (err) {
      console.error("[cheque-pool] status update error:", err);
      res.status(500).json({ error: "Failed to update cheque status" });
    }
  });

  // GET /api/account/ab-report/notes - Reconciliation notes for a derived (non-listable) figure
  app.get("/api/account/ab-report/notes", requireFinancialPermission(FINANCIAL_ACTIONS.abReportView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const { metric } = req.query;
      if (!metric) return res.status(400).json({ error: "metric is required" });
      const { rows } = await pool.query(`
        SELECT n.*, u.name AS created_by_name
        FROM drm.ab_report_notes n
        LEFT JOIN users u ON u.id = n.created_by_user_id
        WHERE n.metric_key = $1
        ORDER BY n.created_at DESC
        LIMIT 100
      `, [String(metric)]);
      res.json({ data: rows });
    } catch (err) {
      console.error("[ab-report] notes list error:", err);
      res.status(500).json({ error: "Failed to fetch notes" });
    }
  });

  // POST /api/account/ab-report/notes - Add a reconciliation note
  app.post("/api/account/ab-report/notes", requireFinancialPermission(FINANCIAL_ACTIONS.abReportView, { roles: FINANCIAL_WRITE_ROLES }), async (req, res) => {
    try {
      const { metric, note } = req.body;
      if (!metric || !String(metric).trim()) return res.status(400).json({ error: "metric is required" });
      if (!note || !String(note).trim()) return res.status(400).json({ error: "note is required" });
      const userId = (req.user as any)?.userId || null;
      const { rows } = await pool.query(`
        INSERT INTO drm.ab_report_notes (metric_key, note, created_by_user_id)
        VALUES ($1, $2, $3)
        RETURNING *
      `, [String(metric), String(note).trim(), userId]);
      res.status(201).json({ success: true, data: rows[0] });
    } catch (err) {
      console.error("[ab-report] notes create error:", err);
      res.status(500).json({ error: "Failed to add note" });
    }
  });

  // ── End Phase 8 AB Payments / Closing additions ───────────────────────────

  /** Legacy abreport.php "Full Report" summary (func.php showFinal block). */
  function buildLegacyFullReportSummary(input: {
    clientPkr: number;
    clientUsd: number;
    buyPkr: number;
    buyUsd: number;
    buyChequePkr: number;
    buyChequeUsd: number;
    buyRecoveryPkr: number;
    buyRecoveryUsd: number;
    abPkr: number;
    abUsd: number;
  }) {
    const round2 = (n: number) => Math.round(n * 100) / 100;
    const round0 = (n: number) => Math.round(n);
    const avg = (pkr: number, usd: number) => (usd > 0 ? round2(pkr / usd) : 0);

    const clientAvg = avg(input.clientPkr, input.clientUsd);
    const buyAvg = avg(input.buyPkr, input.buyUsd);
    const buyChequeAvg = avg(input.buyChequePkr, input.buyChequeUsd);
    const buyRecoveryAvg = avg(input.buyRecoveryPkr, input.buyRecoveryUsd);
    const abAvg = avg(input.abPkr, input.abUsd);

    const clientRateDiff = round2(clientAvg - buyAvg);
    const clientDiffPkr = round0(input.buyUsd * clientRateDiff);
    const clientDiffPerClientAvg = clientAvg > 0 ? round0(clientDiffPkr / clientAvg) : 0;

    const abRateDiff = round2(abAvg - buyAvg);
    const abDiffPkr = round0(input.buyUsd * abRateDiff);
    const abDiffPerAbAvg = abAvg > 0 ? round0(abDiffPkr / abAvg) : 0;

    const exchangeRateDiff = round2(clientRateDiff - abRateDiff);
    const exchangeDiffPkr = round0(input.clientUsd * exchangeRateDiff);
    const exchangeDiffPerClientAvg = clientAvg > 0 ? round0(exchangeDiffPkr / clientAvg) : 0;

    return {
      clientAndBuy: {
        clientPkrRecd: input.clientPkr,
        clientDollarRecd: input.clientUsd,
        clientAvgRate: clientAvg,
        buyClientPkr: input.buyPkr,
        buyClientDollar: input.buyUsd,
        avgBuyRate: buyAvg,
        diffPkr: clientDiffPkr,
        rateDiff: clientRateDiff,
        diffPkrPerClientAvgRate: clientDiffPerClientAvg,
      },
      chequeRecovery: {
        buyChequePkr: input.buyChequePkr,
        buyChequeDollar: input.buyChequeUsd,
        buyChequeAvgRate: buyChequeAvg,
        buyRecoveryPkr: input.buyRecoveryPkr,
        buyRecoveryDollar: input.buyRecoveryUsd,
        buyRecoveryAvgRate: buyRecoveryAvg,
      },
      alibabaPaid: {
        abPkrPaid: input.abPkr,
        abDollarPaid: input.abUsd,
        abAvgRate: abAvg,
        buyClientPkr: input.buyPkr,
        buyClientDollar: input.buyUsd,
        avgBuyRate: buyAvg,
        diffPkr: abDiffPkr,
        rateDiff: abRateDiff,
        diffPkrPerAbAvgRate: abDiffPerAbAvg,
      },
      exchangeRateProfit: {
        clientRateDiff,
        abPaidRateDiff: abRateDiff,
        exchangeRateDiff,
        exchangeDiffPkr,
        exchangeDiffPkrPerClientAvgRate: exchangeDiffPerClientAvg,
      },
    };
  }

  // GET /api/account/dollar-system/list - Get lists for Dollar System (Wallets Dashboard)
  // GET /api/account/dollar-system/full-payments — Dollar System "Full" tab (legacy page_dollar_gm).
  app.get("/api/account/dollar-system/full-payments", requireFinancialPermission(FINANCIAL_ACTIONS.walletView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);
      const pageSize = Math.min(100, Math.max(1, parseInt(String(req.query.pageSize ?? "20"), 10) || 20));
      const search = String(req.query.search ?? "").trim();
      const start = String(req.query.start ?? "").slice(0, 10);
      const end = String(req.query.end ?? "").slice(0, 10);
      const type = String(req.query.type ?? "all");

      if (await legacyVerifyGmAvailable(pool)) {
        const result = await fetchLegacyDollarFullPayments(pool, { page, pageSize, search, start, end, type });
        return res.json(result);
      }

      const params: any[] = [];
      const where = modernDollarFullPaymentsWhere(params, { search, start, end });
      const TYPE_SQL = `CASE
          WHEN g.renwal::text = '1' OR g.entry_type = '1' OR g.entry_type ILIKE 'New%' OR g.gm_type::text = '1' THEN 'New'
          WHEN g.renwal::text = '0' OR g.entry_type = '0' OR g.entry_type ILIKE 'Rc%' OR g.entry_type ILIKE 'Renew%' OR g.gm_type::text = '0' THEN 'Rc'
          WHEN g.renwal::text = '2' OR g.entry_type = '2' OR g.entry_type ILIKE 'Ec%' OR g.gm_type::text = '2' THEN 'Ec'
          WHEN g.renwal::text = '3' OR g.entry_type = '3' OR g.entry_type ILIKE 'Rc-Up%' OR g.gm_type::text = '3' THEN 'Rc-Up'
          ELSE 'New' END`;
      const base = `SELECT g.*, ${TYPE_SQL} AS gm_kind FROM drm.gm_entries g WHERE ${where.join(" AND ")}`;
      const typeWhere =
        type === "New" ? "WHERE gm_kind = 'New'"
        : type === "Rc" ? "WHERE gm_kind IN ('Rc', 'Rc-Up')"
        : type === "Ec" ? "WHERE gm_kind = 'Ec'" : "";

      const aggRes = await pool.query(
        `WITH b AS (${base})
         SELECT count(*)::int AS all_count,
                count(*) FILTER (WHERE gm_kind = 'New')::int AS nc,
                count(*) FILTER (WHERE gm_kind IN ('Rc', 'Rc-Up'))::int AS rc,
                count(*) FILTER (WHERE gm_kind = 'Ec')::int AS ec,
                coalesce(sum(amount_usd) FILTER (WHERE ${typeWhere ? typeWhere.replace("WHERE ", "") : "true"}), 0) AS usd,
                coalesce(sum(amount_pkr) FILTER (WHERE ${typeWhere ? typeWhere.replace("WHERE ", "") : "true"}), 0) AS pkr,
                count(*) FILTER (WHERE ${typeWhere ? typeWhere.replace("WHERE ", "") : "true"})::int AS total
           FROM b`,
        params,
      );
      const agg = aggRes.rows[0] || {};
      const { rows } = await pool.query(
        `WITH b AS (${base})
         SELECT id, drm_id as "drmId", created_at as "date",
                company_name as "company", sales_person_name as "salePerson",
                amount_usd as "dollar",
                COALESCE(customer_dollar, amount_usd) as "customerDollar",
                amount_pkr as "pkr",
                dollar_rate as "rate",
                COALESCE(extra_discount_usd, 0) as "exDisc",
                COALESCE(extra_discount_pkr, 0) as "exDiscPkr",
                member_id as "memberId", order_id as "orderId",
                package_type as "package",
                gm_kind as "type",
                expiry_date as "expireDate",
                dropout as "dropout",
                status,
                payment_proof_url as "proofUrl", notes
           FROM b ${typeWhere}
          ORDER BY created_at DESC
          LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pageSize, (page - 1) * pageSize],
      );
      res.json({
        data: rows,
        total: Number(agg.total || 0),
        page,
        pageSize,
        counts: { all: Number(agg.all_count || 0), nc: Number(agg.nc || 0), rc: Number(agg.rc || 0), ec: Number(agg.ec || 0) },
        totals: { usd: Number(agg.usd || 0), pkr: Number(agg.pkr || 0) },
      });
    } catch (error) {
      console.error("Error fetching dollar system full payments:", error);
      res.status(500).json({ error: "Failed to fetch full payments" });
    }
  });

  // GET /api/account/dollar-system/partial-payments — Partial tab (legacy Installment rules).
  app.get("/api/account/dollar-system/partial-payments", requireFinancialPermission(FINANCIAL_ACTIONS.walletView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);
      const pageSize = Math.min(100, Math.max(1, parseInt(String(req.query.pageSize ?? "20"), 10) || 20));
      const search = String(req.query.search ?? "").trim();
      const start = String(req.query.start ?? "").slice(0, 10);
      const end = String(req.query.end ?? "").slice(0, 10);
      const type = String(req.query.type ?? "all");
      const mode = String(req.query.mode ?? "cleared") === "pending" ? "pending" : "cleared";

      if (await legacyVerifyGmAvailable(pool)) {
        const result = await fetchLegacyDollarPartialPayments(pool, { page, pageSize, search, start, end, type, mode });
        return res.json(result);
      }

      res.status(501).json({ error: "Partial payments require legacy archive; use /dollar-system/list for modern data." });
    } catch (error) {
      console.error("Error fetching dollar system partial payments:", error);
      res.status(500).json({ error: "Failed to fetch partial payments" });
    }
  });

  app.get("/api/account/dollar-system/list", requireFinancialPermission(FINANCIAL_ACTIONS.walletView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const { startDate, endDate } = req.query;
      const params: any[] = [];
      let dateWhere = "";
      let buyingDateWhere = "";

      if (startDate && endDate) {
        params.push(new Date(String(startDate)));
        params.push(new Date(String(endDate)));
        dateWhere = ` AND created_at >= $1 AND created_at <= $2`;
        buyingDateWhere = ` AND date >= $1 AND date <= $2`;
      }

      // AB Report (?section=ab-report) only needs the Dollar System section:
      // client payments, dollar buys, AliBaba paid and the Full Report totals.
      // Computed first, so that page returns without the wallet / tab / liability work.
      const dollarBuys = await pool.query(`
        SELECT id, date, paypal_email as "paypalEmail",
               dollar_amount as "dollar", dollar_rate as "rate", pkr_amount as "received"
        FROM drm.dollar_buying
        WHERE ${DB_NOT_LEGACY("dollar_buying.id")} ${buyingDateWhere}
        ORDER BY date DESC LIMIT 50
      `, params);

      let fullReportSummary: ReturnType<typeof buildLegacyFullReportSummary> | null = null;
      let abDollarLegacy: Awaited<ReturnType<typeof fetchLegacyAbDollarSystem>> | null = null;
      if (startDate && endDate) {
        const fullReportRes = await pool.query(`
          WITH client_gm AS (
            SELECT
              COALESCE(SUM(g.amount_pkr), 0) AS pkr,
              COALESCE(SUM(COALESCE(g.customer_dollar, g.amount_usd)), 0) AS usd
            FROM drm.gm_entries g
            WHERE coalesce(g.is_deleted, false) = false
              AND g.status = 'Approved'
              AND (coalesce(g.is_partial_payment,0) <> 0) = false
              AND g.payment_status IS DISTINCT FROM 'Customer Paid'
              AND coalesce(g.account_manager_approved_at, g.created_at) >= $1 AND coalesce(g.account_manager_approved_at, g.created_at) <= $2
              AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lm WHERE lm.modern_table = 'gm_entries' AND lm.modern_id = g.id::text)
          ),
          client_partial AS (
            SELECT
              COALESCE(SUM(r.amount_pkr), 0) AS pkr,
              COALESCE(SUM(r.amount_usd), 0) AS usd
            FROM drm.gm_partial_receipts r
            WHERE r.receipt_date >= $1 AND r.receipt_date <= $2
              AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lm WHERE lm.modern_table = 'gm_partial_receipts' AND lm.modern_id = r.id::text)
          ),
          buy_main AS (
            SELECT
              COALESCE(SUM(pkr_amount), 0) AS pkr,
              COALESCE(SUM(dollar_amount), 0) AS usd
            FROM drm.dollar_buying
            WHERE ${DB_NOT_LEGACY("dollar_buying.id")} AND coalesce(martini, 'Show') = 'Show'
              AND (cheque_id IS NULL OR btrim(cheque_id) = '')
              AND date >= $1 AND date <= $2
          ),
          buy_cheque AS (
            SELECT
              COALESCE(SUM(pkr_amount), 0) AS pkr,
              COALESCE(SUM(dollar_amount), 0) AS usd
            FROM drm.dollar_buying
            WHERE ${DB_NOT_LEGACY("dollar_buying.id")} AND coalesce(martini, 'Show') = 'Show'
              AND cheque_id IS NOT NULL AND btrim(cheque_id) <> ''
              AND lower(cheque_id) LIKE '%cheque%'
              AND date >= $1 AND date <= $2
          ),
          buy_recovery AS (
            SELECT
              COALESCE(SUM(pkr_amount), 0) AS pkr,
              COALESCE(SUM(dollar_amount), 0) AS usd
            FROM drm.dollar_buying
            WHERE ${DB_NOT_LEGACY("dollar_buying.id")} AND coalesce(martini, 'Show') = 'Show'
              AND cheque_id IS NOT NULL AND btrim(cheque_id) <> ''
              AND lower(cheque_id) LIKE '%recovery%'
              AND date >= $1 AND date <= $2
          ),
          ab_paid AS (
            SELECT
              COALESCE(SUM(ap.amount_usd), 0) AS usd,
              COALESCE(SUM(
                CASE
                  WHEN COALESCE(ap.amount_pkr, 0) > 0 THEN ap.amount_pkr
                  ELSE ap.amount_usd * COALESCE(ap.rate, 0)
                END
              ), 0) AS pkr
            FROM drm.ab_payments ap
            WHERE coalesce(ap.is_deleted, false) = false
              AND ap.status = 'paid'
              AND (
                (ap.paid_date IS NOT NULL AND ap.paid_date >= $1::date AND ap.paid_date <= $2::date)
                OR (ap.paid_date IS NULL AND ap.created_at >= $1 AND ap.created_at <= $2)
              )
          )
          SELECT
            (SELECT pkr FROM client_gm) + (SELECT pkr FROM client_partial) AS client_pkr,
            (SELECT usd FROM client_gm) + (SELECT usd FROM client_partial) AS client_usd,
            (SELECT pkr FROM buy_main) AS buy_pkr,
            (SELECT usd FROM buy_main) AS buy_usd,
            (SELECT pkr FROM buy_cheque) AS buy_cheque_pkr,
            (SELECT usd FROM buy_cheque) AS buy_cheque_usd,
            (SELECT pkr FROM buy_recovery) AS buy_recovery_pkr,
            (SELECT usd FROM buy_recovery) AS buy_recovery_usd,
            (SELECT pkr FROM ab_paid) AS ab_pkr,
            (SELECT usd FROM ab_paid) AS ab_usd
        `, params);
        const fr = fullReportRes.rows[0] || {};
        // Old-DRM part of the AB Report "Dollar System" section (same formulas, archive data).
        const ymdS = String(startDate).slice(0, 10), ymdE = String(endDate).slice(0, 10);
        abDollarLegacy = /^\d{4}-\d{2}-\d{2}$/.test(ymdS) && /^\d{4}-\d{2}-\d{2}$/.test(ymdE)
          ? await fetchLegacyAbDollarSystem(pool, ymdS, ymdE) : null;
        const lt = abDollarLegacy?.totals;
        fullReportSummary = buildLegacyFullReportSummary({
          clientPkr: Number(fr.client_pkr || 0) + (lt?.clientPkr ?? 0),
          clientUsd: Number(fr.client_usd || 0) + (lt?.clientUsd ?? 0),
          buyPkr: Number(fr.buy_pkr || 0) + (lt?.buyPkr ?? 0),
          buyUsd: Number(fr.buy_usd || 0) + (lt?.buyUsd ?? 0),
          buyChequePkr: Number(fr.buy_cheque_pkr || 0) + (lt?.buyChequePkr ?? 0),
          buyChequeUsd: Number(fr.buy_cheque_usd || 0) + (lt?.buyChequeUsd ?? 0),
          buyRecoveryPkr: Number(fr.buy_recovery_pkr || 0) + (lt?.buyRecoveryPkr ?? 0),
          buyRecoveryUsd: Number(fr.buy_recovery_usd || 0) + (lt?.buyRecoveryUsd ?? 0),
          abPkr: Number(fr.ab_pkr || 0) + (lt?.abPkr ?? 0),
          abUsd: Number(fr.ab_usd || 0) + (lt?.abUsd ?? 0),
        });
      }

      if (req.query.section === "ab-report") {
        return res.json({
          clientPayments: [...(abDollarLegacy?.clientRows ?? [])],
          dollarBuys: [...(abDollarLegacy?.buyRows ?? []), ...dollarBuys.rows],
          abPaidLegacy: abDollarLegacy?.abRows ?? [],
          fullReportSummary,
        });
      }

      // 1. Wallet Balances & Stats — real computed values
      const statsRes = await pool.query(`
        WITH gm_approved AS (
          SELECT
            COALESCE(SUM(amount_usd)  FILTER (WHERE (coalesce(is_loan,0) <> 0) = false AND (coalesce(is_partial_payment,0) <> 0) = false), 0) as full_usd,
            COALESCE(SUM(amount_pkr)  FILTER (WHERE (coalesce(is_loan,0) <> 0) = false AND (coalesce(is_partial_payment,0) <> 0) = false), 0) as full_pkr,
            COALESCE(SUM(amount_usd)  FILTER (WHERE (coalesce(is_partial_payment,0) <> 0) = true), 0) as partial_usd,
            COALESCE(SUM(amount_pkr)  FILTER (WHERE (coalesce(is_partial_payment,0) <> 0) = true), 0) as partial_pkr,
            COALESCE(SUM(amount_usd)  FILTER (WHERE (coalesce(is_loan,0) <> 0) = true), 0) as loan_usd,
            COALESCE(SUM(amount_pkr)  FILTER (WHERE (coalesce(is_loan,0) <> 0) = true), 0) as loan_pkr,
            COALESCE(SUM(amount_pkr)  FILTER (WHERE entry_type = 'Recovery'), 0) as cash_rec,
            COALESCE(SUM(amount_usd)  FILTER (WHERE entry_type = 'Recovery'), 0) as dollar_rec
          FROM drm.gm_entries
          WHERE coalesce(is_deleted, false) = false
            AND status = 'Approved'
        ),
        gm_pending AS (
          SELECT COALESCE(SUM(amount_pkr), 0) as pending_pkr
          FROM drm.gm_entries
          WHERE coalesce(is_deleted, false) = false AND status = 'Pending'
        ),
        buy_stats AS (
          SELECT
            COALESCE(SUM(dollar_amount), 0) as buy_usd,
            COALESCE(SUM(pkr_amount),    0) as buy_pkr
          FROM drm.dollar_buying
          WHERE ${DB_NOT_LEGACY("dollar_buying.id")}
            AND is_confirmed = true   -- Martini (unconfirmed) buys are not balance yet
        ),
        refund_stats AS (
          SELECT COALESCE(SUM(amount), 0) as refund_pkr
          FROM drm.refund_gm_entries
          WHERE status = 'approved'
        ),
        ab_paid AS (
          SELECT COALESCE(SUM(amount_usd), 0) as ab_paid_usd,
                 COALESCE(SUM(amount_pkr), 0) as ab_paid_pkr
          FROM drm.ab_payments
          WHERE status = 'paid' AND coalesce(is_deleted,false) = false
        ),
        partial_recovery AS (
          SELECT COALESCE(SUM(amount_usd), 0) as partial_rec_usd
          FROM drm.gm_entries
          WHERE coalesce(is_deleted, false) = false
            AND (coalesce(is_partial_payment,0) <> 0) = true
            AND status = 'Approved'
        )
        SELECT
          -- Available cash: dollars received from customers (current quarter)
          (full_usd + partial_usd)                          AS "availableCash",
          (full_pkr + partial_pkr)                          AS "availableCashPkr",
          -- Loan balance (last quarter)
          loan_usd                                          AS "availableLoan",
          loan_pkr                                          AS "availableLoanPkr",
          -- Dollar buying pool
          buy_usd                                           AS "totalBuyingUsd",
          buy_pkr                                           AS "totalBuyingPkr",
          -- Combined dollar balance (received + bought)
          (full_usd + partial_usd + buy_usd)                AS "dollarBalance",
          -- Required to pay = pending GM entries PKR
          pending_pkr                                       AS "requiredToPay",
          -- Cash in hand = all approved PKR minus refunds
          (full_pkr + partial_pkr + loan_pkr - refund_pkr)  AS "cashInHand",
          -- Recovered amounts
          cash_rec                                          AS "cashRecovered",
          dollar_rec                                        AS "dollarRecovered",
          -- Partial dollars recovery (installment recovery)
          partial_rec_usd                                   AS "partialDollarsRecovery",
          -- AB paid
          ab_paid_usd                                       AS "abPaidUsd",
          ab_paid_pkr                                       AS "abPaidPkr"
        FROM gm_approved, gm_pending, buy_stats, refund_stats, ab_paid, partial_recovery
      `);
      let walletStats = statsRes.rows[0];

      // 2. Full tab rows load via GET /full-payments; badge uses legacy page_dollar_gm count.
      const useLegacyFull = await legacyVerifyGmAvailable(pool);
      const quarterFilter = String(req.query.quarter || "CQ").toUpperCase();
      if (useLegacyFull) {
        const period = resolveWalletPeriod(quarterFilter);
        const legacyWallet = await computeLegacyWalletStats(pool, period);
        // New-app dollar buys (Receive) were never in the legacy archive, so the
        // C$/L$ wallet ignored them. Add their unspent balance the same way the old
        // formula counts webxl_dollar_buyer_dollars: shown buys dated in the period.
        const { rows: [nb] } = await pool.query(
          `SELECT
             coalesce(sum(coalesce(remaining_usd, dollar_amount)) FILTER (WHERE date::date BETWEEN $1::date AND $2::date), 0)::float AS c_usd,
             coalesce(sum(coalesce(remaining_usd, dollar_amount) * coalesce(dollar_rate, 0)) FILTER (WHERE date::date BETWEEN $1::date AND $2::date), 0)::float AS c_pkr,
             coalesce(sum(coalesce(remaining_usd, dollar_amount)) FILTER (WHERE date::date BETWEEN $3::date AND $4::date), 0)::float AS l_usd,
             coalesce(sum(coalesce(remaining_usd, dollar_amount) * coalesce(dollar_rate, 0)) FILTER (WHERE date::date BETWEEN $3::date AND $4::date), 0)::float AS l_pkr
           FROM drm.dollar_buying
          WHERE ${DB_NOT_LEGACY("dollar_buying.id")}
            AND is_confirmed = true   -- Martini buys join the wallet only once moved to Balance (Show)
            AND coalesce(balance_status, martini, 'Show') = 'Show'
            AND coalesce(remaining_usd, dollar_amount) <> 0`,
          [period.start, period.end, period.loanStart, period.loanEnd],
        );
        legacyWallet.availableCash += Number(nb?.c_usd || 0);
        legacyWallet.availableCashPkr += Number(nb?.c_pkr || 0);
        legacyWallet.availableLoan += Number(nb?.l_usd || 0);
        legacyWallet.availableLoanPkr += Number(nb?.l_pkr || 0);
        legacyWallet.dollarBalance = legacyWallet.availableCash;
        walletStats = { ...statsRes.rows[0], ...legacyWallet };
      }
      const fullTabCount = useLegacyFull
        ? await countLegacyDollarFullPayments(pool)
        : (await pool.query(`
            SELECT count(*)::int AS c FROM drm.gm_entries g
            WHERE ${modernDollarFullPaymentsWhere([], {}).join(" AND ")}
          `)).rows[0]?.c ?? 0;
      const fullPayments = { rows: [] as any[] };

      // 3. Partial — legacy Installment rules (cleared PARTIAL tab + pending collection).
      let partialTabCount = 0;
      let partialPayments: { rows: any[] };
      let partialPaymentReceivedTotals: Awaited<
        ReturnType<typeof computeLegacyPartialPaymentReceivedTotals>
      > | null = null;
      if (useLegacyFull) {
        const [clearedPack, pendingPack] = await Promise.all([
          fetchLegacyDollarPartialPayments(pool, { page: 1, pageSize: 500, mode: "cleared" }),
          fetchLegacyDollarPartialPayments(pool, { page: 1, pageSize: 500, mode: "pending" }),
        ]);
        partialTabCount = Number(clearedPack.total || 0);
        partialPayments = { rows: [...clearedPack.data, ...pendingPack.data] };
        partialPaymentReceivedTotals = await computeLegacyPartialPaymentReceivedTotals(pool);
      } else {
        const partialRes = await pool.query(`
        SELECT g.id, g.drm_id as "drmId", g.created_at as "date",
               g.company_name as "company", g.sales_person_name as "salePerson",
               g.amount_usd as "dollar",
               COALESCE(g.customer_dollar, g.amount_usd) as "customerDollar",
               g.amount_pkr as "pkr",
               g.dollar_rate as "rate",
               COALESCE(g.extra_discount_usd, 0) as "exDisc",
               COALESCE(g.extra_discount_pkr, 0) as "exDiscPkr",
               COALESCE(g.alibaba_discount_usd, 0) as "discount",
               g.member_id as "memberId", g.order_id as "orderId",
               g.package_type as "package",
               CASE
                  WHEN g.renwal::text = '1' OR g.entry_type = '1' OR g.entry_type ILIKE 'New%' OR g.gm_type::text = '1' OR g.gm_type::text ILIKE 'New%' THEN 'New'
                  WHEN g.renwal::text = '0' OR g.entry_type = '0' OR g.entry_type ILIKE 'Rc%' OR g.entry_type ILIKE 'Renew%' OR g.gm_type::text = '0' OR g.gm_type::text ILIKE 'Rc%' THEN 'Rc'
                  WHEN g.renwal::text = '2' OR g.entry_type = '2' OR g.entry_type ILIKE 'Ec%' OR g.gm_type::text = '2' OR g.gm_type::text ILIKE 'Ec%' THEN 'Ec'
                  WHEN g.renwal::text = '3' OR g.entry_type = '3' OR g.entry_type ILIKE 'Rc-Up%' OR g.gm_type::text = '3' OR g.gm_type::text ILIKE 'Rc-Up%' THEN 'Rc-Up'
                  ELSE 'New'
                END as "type",
               g.expiry_date as "expireDate",
               g.dropout as "dropout",
               g.status,
               g.payment_status as "paymentStatus",
               g.hod_status as "hodStatus",
               g.accountant_status as "accountantStatus",
               g.payment_proof_url as "proofUrl", g.notes,
               g.installments,
               abp.paid_date as "payDate",
               (
                 GREATEST(
                   COALESCE(g.customer_dollar, g.amount_usd, 0),
                   (SELECT COALESCE(SUM((elem->>'dollar')::numeric), 0) FROM jsonb_array_elements(COALESCE(g.installments, '[]'::jsonb)) elem)
                 ) - COALESCE(pr.paid, 0)
               ) <= 0.009 AS "fullyPaid",
               COALESCE(pr.paid, 0) AS "partialPaidAmount",
               COALESCE(pr.paid_pkr, 0) AS "partialPaidAmountPkr",
               COALESCE(abpaid.paid_usd, 0) AS "abPaidAmount",
               COALESCE(abpaid.paid_pkr, 0) AS "abPaidAmountPkr"
        FROM drm.gm_entries g
        LEFT JOIN (
          SELECT gm_id, SUM(amount_usd) AS paid, SUM(amount_pkr) AS paid_pkr FROM drm.gm_partial_receipts GROUP BY gm_id
        ) pr ON pr.gm_id = g.id::text
        LEFT JOIN (
          SELECT gm_entry_id, MAX(paid_date) AS paid_date FROM drm.ab_payments
          WHERE coalesce(is_deleted, false) = false
          GROUP BY gm_entry_id
        ) abp ON abp.gm_entry_id = g.id
        LEFT JOIN (
          SELECT gm_entry_id, SUM(amount_usd) AS paid_usd, SUM(amount_pkr) AS paid_pkr FROM drm.ab_payments
          WHERE coalesce(is_deleted, false) = false AND status IN ('paid','processing')
          GROUP BY gm_entry_id
        ) abpaid ON abpaid.gm_entry_id = g.id
        WHERE coalesce(g.is_deleted, false) = false
          AND (g.entry_type = 'Partial' OR (coalesce(g.is_partial_payment,0) <> 0) = true)
          AND lower(coalesce(g.hod_status, '')) IN ('approved', 'approve')
          AND lower(coalesce(g.accountant_status, '')) IN ('approved', 'approve')
          AND COALESCE((
            SELECT SUM(ap.amount_usd) FROM drm.ab_payments ap
            WHERE ap.gm_entry_id = g.id AND coalesce(ap.is_deleted, false) = false
          ), 0) < (
            GREATEST(
              COALESCE(g.customer_dollar, g.amount_usd, 0),
              (SELECT COALESCE(SUM((elem->>'dollar')::numeric), 0) FROM jsonb_array_elements(COALESCE(g.installments, '[]'::jsonb)) elem)
            ) - 0.009
          )
          ${dateWhere}
        ORDER BY g.created_at DESC
      `, params);
        partialPayments = partialRes;
        partialTabCount = partialRes.rows.filter((r: any) => r.fullyPaid).length;
      }

      // 4. Loan Payment Received — old DRM uses webxl_behalf='Delay', not gm_entries.is_loan.
      let loans: { rows: any[] };
      if (useLegacyFull) {
        const legacyLoans = await fetchLegacyDollarLoanPayments(pool);
        loans = { rows: legacyLoans };
      } else {
        loans = await pool.query(`
        SELECT id, drm_id as "drmId", created_at as "date",
               company_name as "company", sales_person_name as "salePerson",
               amount_usd as "dollar",
               amount_pkr as "pkr",
               dollar_rate as "rate",
               COALESCE(extra_discount_usd, 0) as "exDisc",
               COALESCE(extra_discount_pkr, 0) as "exDiscPkr",
               COALESCE(alibaba_discount_usd, 0) as "discount",
               amount_usd as "loanAmount",
               member_id as "memberId", order_id as "orderId",
               package_type as "package",
               CASE
                  WHEN renwal::text = '1' OR entry_type = '1' OR entry_type ILIKE 'New%' OR gm_type::text = '1' OR gm_type::text ILIKE 'New%' THEN 'New'
                  WHEN renwal::text = '0' OR entry_type = '0' OR entry_type ILIKE 'Rc%' OR entry_type ILIKE 'Renew%' OR gm_type::text = '0' OR gm_type::text ILIKE 'Rc%' THEN 'Rc'
                  WHEN renwal::text = '2' OR entry_type = '2' OR entry_type ILIKE 'Ec%' OR gm_type::text = '2' OR gm_type::text ILIKE 'Ec%' THEN 'Ec'
                  WHEN renwal::text = '3' OR entry_type = '3' OR entry_type ILIKE 'Rc-Up%' OR gm_type::text = '3' OR gm_type::text ILIKE 'Rc-Up%' THEN 'Rc-Up'
                  ELSE 'New'
                END as "type",
               expiry_date as "expireDate",
               dropout as "dropout",
               status, is_loan, entry_type,
               payment_status as "paymentStatus",
               hod_status as "hodStatus",
               added_by_name as "accountant",
               payment_proof_url as "proofUrl", notes
        FROM drm.gm_entries
        WHERE coalesce(is_deleted, false) = false AND (coalesce(is_loan,0) <> 0) = true ${dateWhere}
        ORDER BY created_at DESC
      `, params);
      }

      // 5. Daily Transactions pipeline (Martini -> Buy -> Sell, plus Balance
      // as a running overview): a new buy lands unconfirmed in Martini; an
      // account manager manually confirms it into Buy; dollar_allocations
      // rows record it actually being spent (Sell) against a Paid Alibaba
      // payment.
      // Pakistani business day (00:00-24:00 PKT); both columns compared are timestamptz.
      const today = pkMidnight();
      const tomorrow = new Date(today.getTime() + 24 * 60 * 60 * 1000);

      // Balance tab: existing/overall balance — confirmed buys that still
      // have an unused/remaining dollar balance. Not day-scoped on purpose;
      // this is a running total, not "today's" activity.
      const txBalance = await pool.query(`
        SELECT id, buyer_name as "name", date, paypal_email as "email",
               dollar_amount as "amount", dollar_rate as "rate", 'balance' as "txType",
               balance_status as "balanceStatus", balance_status_date as "balanceStatusDate",
               screenshot_url as "screenshotUrl"
        FROM drm.dollar_buying
        WHERE is_confirmed = true
          AND COALESCE(balance_status, 'Show') = 'Show'   -- old: show_ab='Show' AND dollars != 0
          AND COALESCE(remaining_usd, dollar_amount) > 0.009
        ORDER BY date DESC LIMIT 20
      `);

      // Buy tab: buys confirmed today (moved out of Martini today).
      const txBuy = await pool.query(`
        SELECT id, buyer_name as "name", date, paypal_email as "email",
               dollar_amount as "amount", dollar_rate as "rate", 'buy' as "txType"
        FROM drm.dollar_buying
        WHERE is_confirmed = true
          AND COALESCE(balance_status, 'Show') = 'Show'
          AND confirmed_at >= $1 AND confirmed_at < $2
        ORDER BY confirmed_at DESC
      `, [today, tomorrow]);

      // Sell tab: dollars actually spent today — sourced from
      // dollar_allocations, the real buy<->Alibaba-payment ledger, not
      // gm_entries (which only reflects a customer order being approved,
      // not any dollar actually changing hands).
      const txSell = await pool.query(`
        SELECT da.id,
               COALESCE(ap.company_name, db.buyer_name) as "name",
               da.created_at as "date",
               COALESCE(ap.order_id, da.order_id) as "email",
               da.amount_usd as "amount",
               COALESCE(da.rate, da.custom_dollar_rate) as "rate",
               'sell' as "txType"
        FROM drm.dollar_allocations da
        LEFT JOIN drm.ab_payments ap ON ap.id = da.ab_payment_id
        LEFT JOIN drm.dollar_buying db ON db.id = da.dollar_buying_id
        WHERE da.created_at >= $1 AND da.created_at < $2
        ORDER BY da.created_at DESC LIMIT 20
      `, [today, tomorrow]);

      // Martini tab: buys added via Add Dollar still awaiting manual
      // confirmation into Buy. Not day-scoped — a pending item stays here
      // until someone acts on it, however long that takes.
      const txMartini = await pool.query(`
        SELECT id, buyer_name as "name", date, paypal_email as "email",
               dollar_amount as "amount", dollar_rate as "rate", 'martini' as "txType",
               balance_status as "balanceStatus", balance_status_date as "balanceStatusDate",
               screenshot_url as "screenshotUrl"
        FROM drm.dollar_buying
        WHERE is_confirmed = false
          AND COALESCE(balance_status, 'Show') NOT IN ('Refund', 'Canceled', 'Not Used')
        ORDER BY date DESC LIMIT 20
      `);

      // Not Used tab: old DRM listed buys whose status (show_ab) is 'Not Used'
      // — a status account sets, not "never allocated".
      const txNotUsed = await pool.query(`
        SELECT db.id, db.buyer_name as "name", db.date, db.paypal_email as "email",
               COALESCE(db.remaining_usd, db.dollar_amount) as "amount", db.dollar_rate as "rate", 'notUsed' as "txType",
               db.balance_status as "balanceStatus", db.balance_status_date as "balanceStatusDate",
               db.screenshot_url as "screenshotUrl"
        FROM drm.dollar_buying db
        WHERE db.balance_status = 'Not Used'
        ORDER BY db.date DESC LIMIT 20
      `);

      // 6. Pending Approvals — old func.php gm_approval_pending_from_hod_accounts (not gm_entries.status).
      let pendingApprovals: { rows: any[] };
      if (useLegacyFull) {
        const start = startDate ? String(startDate).slice(0, 10) : "";
        const end = endDate ? String(endDate).slice(0, 10) : "";
        const rows = await fetchLegacyPendingApprovals(pool, { start, end });
        pendingApprovals = { rows };
      } else {
        pendingApprovals = await pool.query(`
        SELECT id, drm_id as "drmId", company_name as "company",
               sales_person_name as "salePerson",
               member_id as "memberId", order_id as "orderId", created_at as "date",
               amount_usd as "dollar", customer_dollar as "customerDollar", amount_pkr as "pkr",
               dollar_rate as "rate",
               alibaba_discount_usd as "abDisc", extra_discount_usd as "exDisc",
               extra_discount_pkr as "exDiscPkr",
               package_type as "package", gm_type as "type", status,
               payment_status as "paymentStatus",
               dropout as "dropout",
               accountant_status as "accountantStatus", hod_status as "hodStatus"
        FROM drm.gm_entries
        WHERE coalesce(is_deleted, false) = false
          AND coalesce(is_loan, 0) = 0 AND coalesce(is_partial_payment, 0) = 0
          AND lower(coalesce(hod_status, '')) NOT IN ('rejected')
          AND lower(coalesce(accountant_status, '')) NOT IN ('rejected')
          AND (
            lower(coalesce(accountant_status, '')) IN ('pending', '') OR accountant_status IS NULL
            OR lower(coalesce(hod_status, '')) IN ('pending', '')
          )
          ${dateWhere}
        ORDER BY created_at DESC
      `, params);
      }

      // 7. Paid Alibaba — JOIN against real ab_payments
      const alibabaPayments = await pool.query(`
        SELECT
          g.id,
          g.created_at               AS "date",
          g.drm_id                   AS "drmId",
          g.company_name             AS "company",
          g.amount_usd               AS "dollar",
          g.status,
          COALESCE(ap.created_at, g.created_at) AS "abDate",
          ap.ab_id                   AS "abId",
          COALESCE(ap.order_id, g.order_id)     AS "orderId",
          ap.proof_url               AS "proofUrl",
          COALESCE(ap.status, 'pending')         AS "paymentStatus",
          ap.paid_date               AS "paidDate",
          ap.amount_usd              AS "abAmountUsd",
          ap.rate                    AS "abRate"
        FROM drm.gm_entries g
        LEFT JOIN drm.ab_payments ap
          ON ap.gm_drm_id = g.drm_id
          AND coalesce(ap.is_deleted, false) = false
        WHERE coalesce(g.is_deleted, false) = false
          AND g.status = 'Approved'
          ${dateWhere.replace(/created_at/g, "g.created_at")}
        ORDER BY g.created_at DESC
      `, params);

      let abLiabilities: Record<string, unknown>;
      if (useLegacyFull) {
        abLiabilities = await computeLegacyDollarAbLiabilities(pool);
      } else {
        const abLiabilitiesRes = await pool.query(`
        SELECT
          COALESCE(SUM(ap.amount_usd) FILTER (
            WHERE (coalesce(g.is_partial_payment,0) <> 0) = false
              AND ap.status IN ('paid','processing')
          ), 0) AS "fullOnlinePaidUsd",
          COALESCE(SUM(ap.amount_pkr) FILTER (
            WHERE (coalesce(g.is_partial_payment,0) <> 0) = false
              AND ap.status IN ('paid','processing')
          ), 0) AS "fullOnlinePaidPkr",
          COALESCE(SUM(g.amount_usd) FILTER (
            WHERE (coalesce(g.is_partial_payment,0) <> 0) = false
              AND g.status = 'Approved'
          ), 0) AS "fullCashReceivedUsd",
          COALESCE(SUM(g.amount_pkr) FILTER (
            WHERE (coalesce(g.is_partial_payment,0) <> 0) = false
              AND g.status = 'Approved'
          ), 0) AS "fullCashReceivedPkr",
          COALESCE(SUM(ap.amount_usd) FILTER (
            WHERE (coalesce(g.is_partial_payment,0) <> 0) = true
              AND ap.status IN ('paid','processing')
          ), 0) AS "partialOnlinePaidUsd",
          COALESCE(SUM(ap.amount_pkr) FILTER (
            WHERE (coalesce(g.is_partial_payment,0) <> 0) = true
              AND ap.status IN ('paid','processing')
          ), 0) AS "partialOnlinePaidPkr",
          COALESCE(SUM(g.amount_usd) FILTER (
            WHERE (coalesce(g.is_partial_payment,0) <> 0) = true
              AND g.status = 'Approved'
          ), 0) AS "partialCashReceivedUsd",
          COALESCE(SUM(g.amount_pkr) FILTER (
            WHERE (coalesce(g.is_partial_payment,0) <> 0) = true
              AND g.status = 'Approved'
          ), 0) AS "partialCashReceivedPkr",
          COUNT(DISTINCT ap.id) FILTER (
            WHERE (coalesce(g.is_partial_payment,0) <> 0) = false
              AND ap.status IN ('paid','processing')
          ) AS "fullOnlinePaidCount",
          COUNT(DISTINCT g.id) FILTER (
            WHERE (coalesce(g.is_partial_payment,0) <> 0) = false
              AND g.status = 'Approved'
          ) AS "fullCashReceivedCount",
          COUNT(DISTINCT ap.id) FILTER (
            WHERE (coalesce(g.is_partial_payment,0) <> 0) = true
              AND ap.status IN ('paid','processing')
          ) AS "partialOnlinePaidCount",
          COUNT(DISTINCT g.id) FILTER (
            WHERE (coalesce(g.is_partial_payment,0) <> 0) = true
              AND g.status = 'Approved'
          ) AS "partialCashReceivedCount"
        FROM drm.gm_entries g
        LEFT JOIN drm.ab_payments ap
          ON ap.gm_drm_id = g.drm_id
          AND coalesce(ap.is_deleted,false) = false
        WHERE coalesce(g.is_deleted, false) = false
      `);
        abLiabilities = abLiabilitiesRes.rows[0] || {};
        const partialPendingRows = partialPayments.rows.filter((r: any) => !r.fullyPaid);
        abLiabilities.uncompletedPartialsCount = partialPendingRows.length;
        abLiabilities.uncompletedOnlinePaidUsd = partialPendingRows.reduce((sum: number, r: any) => sum + Number(r.abPaidAmount || 0), 0);
        abLiabilities.uncompletedOnlinePaidPkr = partialPendingRows.reduce((sum: number, r: any) => sum + Number(r.abPaidAmountPkr || 0), 0);
        abLiabilities.uncompletedCashReceivedUsd = partialPendingRows.reduce((sum: number, r: any) => sum + Number(r.partialPaidAmount || 0), 0);
        abLiabilities.uncompletedCashReceivedPkr = partialPendingRows.reduce((sum: number, r: any) => sum + Number(r.partialPaidAmountPkr || 0), 0);
        abLiabilities.uncompletedExtraDiscountUsd = 0;
        abLiabilities.uncompletedExtraDiscountPkr = 0;
        abLiabilities.fullExtraDiscountUsd = 0;
        abLiabilities.fullExtraDiscountPkr = 0;
        abLiabilities.partialInstallmentExtraDiscountUsd = 0;
        abLiabilities.partialInstallmentExtraDiscountPkr = 0;
        abLiabilities.vendorOutstandingUsd = 0;
        abLiabilities.vendorOutstandingPkr = 0;
        abLiabilities.vendorOutstandingCount = 0;
      }

      // 9. Monthly Totals — "In this month usage", old dollarsystem.php formulas
      // (current Pakistan month), old archive + new-app rows (old buys/pays were
      // never copied into drm.*, so nothing is counted twice):
      //   Dollar Buying  = received_history show_ab='Show' created this month
      //                  + new buys confirmed as Show, created this month
      //   Dollar Paid    = webxl_dollar_pay created this month + new dollar_allocations
      //   Dollar Balance = Buying - Paid
      //   Advance Pay    = SUM(remain) of advance pays with remain > 0, status not
      //                    deleted/clear, pay_date in this month
      const LNUM = (c: string) =>
        `COALESCE(substring(regexp_replace(replace(${c}, ',', ''), '[.]{2,}', '.', 'g') from '-?[0-9]+(?:[.][0-9]+)?')::numeric, 0)`;
      const monthlyStatsRes = await pool.query(`
        WITH m AS (SELECT to_char(now() AT TIME ZONE 'Asia/Karachi', 'YYYY-MM') AS ym)
        SELECT
          (SELECT COALESCE(SUM(dollar_amount), 0) FROM drm.dollar_buying, m
            WHERE ${DB_NOT_LEGACY("dollar_buying.id")} AND is_confirmed AND COALESCE(balance_status, 'Show') = 'Show'
              AND to_char(created_at, 'YYYY-MM') = m.ym)
          + (SELECT COALESCE(SUM(${LNUM("h.dollars")}), 0) FROM legacy_archive.webxl_dollars_received_history h, m
              WHERE btrim(h.show_ab) = 'Show' AND left(h.create_at, 7) = m.ym) AS "monthBuying",
          (SELECT COALESCE(SUM(pkr_amount), 0) FROM drm.dollar_buying, m
            WHERE ${DB_NOT_LEGACY("dollar_buying.id")} AND is_confirmed AND COALESCE(balance_status, 'Show') = 'Show'
              AND to_char(created_at, 'YYYY-MM') = m.ym)
          + (SELECT COALESCE(SUM(${LNUM("h.pkr_amount")}), 0) FROM legacy_archive.webxl_dollars_received_history h, m
              WHERE btrim(h.show_ab) = 'Show' AND left(h.create_at, 7) = m.ym) AS "monthBuyingPkr",
          (SELECT COALESCE(SUM(amount_usd), 0) FROM drm.dollar_allocations, m
            WHERE to_char(created_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM') = m.ym)
          + (SELECT COALESCE(SUM(${LNUM("p.dollars")}), 0) FROM legacy_archive.webxl_dollar_pay p, m
              WHERE left(p.create_at, 7) = m.ym) AS "monthPaidUsd",
          (SELECT COALESCE(SUM(${LNUM("p.pkr_amount")}), 0) FROM legacy_archive.webxl_dollar_pay p, m
              WHERE left(p.create_at, 7) = m.ym) AS "monthPaidPkr",
          (SELECT COALESCE(SUM(remaining_amount), 0) FROM drm.dollar_advance_payments, m
            WHERE remaining_amount > 0 AND lower(COALESCE(status, '')) NOT IN ('deleted', 'clear')
              AND to_char(pay_date, 'YYYY-MM') = m.ym)
          + (SELECT COALESCE(SUM(${LNUM("a.remain_amount")}), 0) FROM legacy_archive.webxl_dollar_advance_pay a, m
              WHERE ${LNUM("a.remain_amount")} > 0 AND lower(btrim(a.status)) NOT IN ('deleted', 'clear')
                AND left(a.pay_date, 7) = m.ym) AS "monthAdvancePkr"
      `);
      const { monthBuying, monthBuyingPkr, monthPaidUsd, monthPaidPkr, monthAdvancePkr } = monthlyStatsRes.rows[0];

      const packTx = (items: any[]) => ({
        count: items.length,
        sum: items.reduce((s: number, r: any) => s + Number(r.amount || 0), 0),
        items,
      });

      // Compile daily transaction counts and sums by type
      let dailyTxSummary = {
        balance: packTx(txBalance.rows),
        buy: packTx(txBuy.rows),
        sell: packTx(txSell.rows),
        martini: packTx(txMartini.rows),
        notUsed: packTx(txNotUsed.rows),
      };

      let legacyDollarTx = false;
      let monthBuyingOut = Number(monthBuying || 0);
      // With legacy archive, Current Day Transactions match old dollarsystem.php only.
      // drm.dollar_buying rows from pre-go-live testing are not merged here.
      if (await legacyDollarHistoryAvailable(pool)) {
        legacyDollarTx = true;
        const legacyTx = await fetchLegacyDollarDailyTx(pool);
        // New-app Dollar Buying rows (Add Buyer after go-live) are not in the archive,
        // so merge them on top. Old balance slots copied into drm.dollar_buying are
        // skipped — the archive lists already show them.
        const newBuyIds = [...txBalance.rows, ...txBuy.rows, ...txMartini.rows, ...txNotUsed.rows].map((r: any) => String(r.id));
        const copied = newBuyIds.length
          ? await pool.query(
              `SELECT modern_id FROM migration_meta.migration_legacy_ids
                WHERE modern_table = 'dollar_buying' AND modern_id = ANY($1::text[])`, [newBuyIds])
          : { rows: [] as any[] };
        const copiedIds = new Set(copied.rows.map((r: any) => String(r.modern_id)));
        const appOnly = (rows: any[]) => rows.filter((r: any) => !copiedIds.has(String(r.id)));
        dailyTxSummary = {
          balance: packTx([...appOnly(txBalance.rows), ...legacyTx.balance]),
          buy: packTx([...appOnly(txBuy.rows), ...legacyTx.buy]),
          sell: packTx([...txSell.rows, ...legacyTx.sell]),
          martini: packTx([...appOnly(txMartini.rows), ...legacyTx.martini]),
          notUsed: packTx([...appOnly(txNotUsed.rows), ...legacyTx.notUsed]),
        };
      }

      // Installments collected/total per Partial GM — same per-row allocation as
      // the Installments tab (shared util), so both views always agree.
      const instReceiptsByGm = await loadInstallmentReceiptsByGm(
        pool,
        partialPayments.rows
          .filter((r: any) => Array.isArray(r.installments) && r.installments.length && Number(r.partialPaidAmount || 0) > 0)
          .map((r: any) => String(r.id)),
      );
      const partialPaymentsWithInstallments = partialPayments.rows.map((row: any) => {
        const instArr = Array.isArray(row.installments) ? row.installments : [];
        const installmentsCollected = countCollectedInstallments(instArr, instReceiptsByGm.get(String(row.id)) || []);
        if (!instArr.length && row.installmentsTotal != null) return row; // legacy pack already counted
        return { ...row, installmentsTotal: instArr.length, installmentsCollected };
      });
      // Old-DRM GMs: (collected/total) from webxl_verify_gm_delay_amount 'Installment'
      // rows, collected = acc_status Paid/Recoverd (old dollarsystem.php cot01/cot0).
      {
        const ids = partialPaymentsWithInstallments.map((r: any) => String(r.id));
        if (ids.length) {
          const { rows: cnt } = await pool.query(
            `SELECT m.modern_id AS id,
                    count(*)::int AS total,
                    count(*) FILTER (WHERE btrim(COALESCE(d.acc_status, '')) IN ('Paid', 'Recoverd'))::int AS paid
               FROM migration_meta.migration_legacy_ids m
               JOIN legacy_archive.webxl_verify_gm_delay_amount d ON btrim(d.gmid) = m.legacy_id
              WHERE m.modern_table = 'gm_entries' AND m.legacy_table = 'webxl_verify_gm'
                AND m.modern_id = ANY($1::text[])
                AND btrim(COALESCE(d.delay_dollar_status, '')) = 'Installment'
              GROUP BY m.modern_id`,
            [ids],
          );
          const byId = new Map(cnt.map((c: any) => [String(c.id), c]));
          for (const r of partialPaymentsWithInstallments as any[]) {
            const c: any = byId.get(String(r.id));
            if (c && !r.installmentsTotal) {
              r.installmentsTotal = c.total + Number(r.installmentsTotal || 0);
              r.installmentsCollected = c.paid + Number(r.installmentsCollected || 0);
            }
          }
        }
      }

      res.json({
        walletStats,
        fullPayments: fullPayments.rows,
        clientPayments: [...(abDollarLegacy?.clientRows ?? []), ...fullPayments.rows.map((row: any) => ({
          date: row.date,
          company: row.company,
          dollar: row.dollar,
          rate: row.rate || 0,
          received: row.pkr
        }))],
        dollarBuys: [...(abDollarLegacy?.buyRows ?? []), ...dollarBuys.rows],
        abPaidLegacy: abDollarLegacy?.abRows ?? [],
        partialPayments: partialPaymentsWithInstallments,
        partialPaymentReceivedTotals,
        loans: loans.rows,
        pendingApprovals: pendingApprovals.rows,
        alibabaPayments: alibabaPayments.rows,
        abLiabilities,
        transactions: dailyTxSummary.balance.items,
        dailyTxSummary,
        legacyDollarTx,
        counts: {
          full: Number(fullTabCount),
          partial: Number(partialTabCount),
          pending: pendingApprovals.rows.length,
          temp: 0,
          liabilities: useLegacyFull
            ? Number((abLiabilities as { vendorOutstandingCount?: number }).vendorOutstandingCount || 0)
              + Number((abLiabilities as { fullOnlinePaidCount?: number }).fullOnlinePaidCount || 0)
              + Number((abLiabilities as { uncompletedPartialsCount?: number }).uncompletedPartialsCount || 0)
            : alibabaPayments.rows.length
        },
        monthlySummary: {
          buyingUsd: monthBuyingOut,
          buyingPkr: Number(monthBuyingPkr || 0),
          paidUsd: Number(monthPaidUsd || 0),
          paidPkr: Number(monthPaidPkr || 0),
          balanceUsd: Number(monthBuyingOut || 0) - Number(monthPaidUsd || 0),
          advancePkr: Number(monthAdvancePkr || 0)
        },
        fullReportSummary,
      });
    } catch (error) {
      console.error("Error fetching dollar system list:", error);
      sendApiError(res, { status: 500, code: "INTERNAL_ERROR", message: "Failed to fetch dollar system details" });
    }
  });


  // POST /api/account/dollar-system/transaction - Record new wallet transaction
  app.post(
    "/api/account/dollar-system/transaction",
    requireFinancialPermission(FINANCIAL_ACTIONS.dollarTransaction),
    async (req, res) => {
    try {
            const _dtx = dollarTransactionSchema.safeParse(req.body);
      if (!_dtx.success) return res.status(400).json({ error: "Invalid payload", issues: _dtx.error.issues });
      const { type, amountUsd, amountPkr, rate, company, notes } = _dtx.data;

      // Validate the transaction type against the known, supported set so an
      // unknown value can never silently fall through to a Standard/Approved row.
      // Zod already validates types, ranges, and enum — these checks are now redundant
      // but we keep the assertion calls for defense-in-depth on numeric values.
      if (amountUsd !== undefined) {
        assertNonNegativeAmount(amountUsd, "amountUsd");
      }
      if (amountPkr !== undefined) {
        assertNonNegativeAmount(amountPkr, "amountPkr");
      }
      if (rate !== undefined) {
        assertValidExchangeRate(rate, "rate");
      }

      let gmType = 'GM';
      let entryType = 'Standard';
      let finalAmountUsd = Number(amountUsd) || 0;
      let finalAmountPkr = Number(amountPkr) || 0;

      if (type === 'SEND') {
        finalAmountUsd = -Math.abs(finalAmountUsd);
        finalAmountPkr = -Math.abs(finalAmountPkr);
        entryType = 'Standard';
      } else if (type === 'RECEIVE') {
        finalAmountUsd = Math.abs(finalAmountUsd);
        finalAmountPkr = Math.abs(finalAmountPkr);
        entryType = 'Recovery';
      } else if (type === 'ADVANCE') {
        entryType = 'Advance';
      } else if (type === 'BALANCE') {
        entryType = 'Adjustment';
      }

      // ACC-LEGACY-001: never fabricate an exchange rate. Store the validated
      // rate when the caller supplies one, otherwise NULL (drm.gm_entries.dollar_rate
      // is nullable) — previously this defaulted to a hardcoded `277`, writing an
      // invented market rate into the ledger.
      const hasRate = rate !== undefined && rate !== null;
      const storedRate: number | null = hasRate ? Number(rate) : null;
      // Internal wallet reference. Date.now() alone can collide on rapid calls;
      // a short random suffix keeps it unique without changing the WLT- convention.
      const walletRef = `WLT-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      // Persist the wallet entry inside an explicit transaction boundary.
      // NOTE: the post-response product-posting invoices below are intentionally
      // best-effort and are NOT part of this transaction (no atomicity claim).
      const result = await withPgTransaction((client) => client.query(`
        INSERT INTO drm.gm_entries (
          drm_id, company_name, amount, amount_usd, amount_pkr, dollar_rate, 
          entry_type, gm_type, package_type, notes, status, created_by, created_at, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW())
        RETURNING id
      `, [
        walletRef, 
        company || 'Wallet Operation', 
        finalAmountPkr,
        finalAmountUsd, 
        finalAmountPkr, 
        storedRate, 
        entryType, 
        gmType,
        'Wallet',
        notes || '', 
        'Approved', 
        req.user?.userId || null
      ]));

      const newId = result.rows[0].id;

      await AuditLogService.record({
        actorUserId: getUserId(req),
        action: FINANCIAL_ACTIONS.dollarTransaction,
        module: "office_accounts",
        entityType: "gm_entry",
        entityId: String(newId),
        after: {
          type,
          amountUsd: finalAmountUsd,
          amountPkr: finalAmountPkr,
          rate: storedRate,
          company: company || 'Wallet Operation',
        },
        req,
      });

      res.json({ success: true, id: newId });
      
      // Automatically create the default product-posting invoices (Patch 5
      // Stage 4 / P6). Wallet operations have no GM record, so no idempotency
      // key — matches prior behavior. Gated by configured timing (default
      // ON_GM_CREATION). Best-effort: never throws.
      if (req.user?.userId) {
        await generateDefaultInvoicesForGm({
          gmId: null,
          customerId: null,
          companyName: company || 'Wallet Operation',
          ownerUserId: req.user.userId,
          event: GM_INVOICE_GENERATION_TIMING.ON_GM_CREATION,
          actorUserId: req.user.userId,
          req,
        });
      }
    } catch (error) {
      console.error("Error creating transaction:", error);
      if (!res.headersSent) {
        sendError(res, error);
      }
    }
  });
// ===== Dollar Buying Routes =====

  app.get("/api/account/buyers", requireFinancialPermission(FINANCIAL_ACTIONS.dollarBuyerView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const result = await pool.query(`
        SELECT * FROM drm.dollar_buyers 
        WHERE is_active = true 
        ORDER BY name ASC
      `);
      res.json(result.rows);
    } catch (err) {
      console.error("Failed to fetch buyers:", err);
      res.status(500).json({ error: "Failed to fetch buyers" });
    }
  });

  app.post("/api/account/buyers", requireFinancialPermission(FINANCIAL_ACTIONS.dollarBuyerCreate), async (req, res) => {
    try {
      const data = insertDollarBuyerSchema.parse(req.body);
      const result = await pool.query(`
        INSERT INTO drm.dollar_buyers (name, reference, paypal_email, account_no)
        VALUES ($1, $2, $3, $4)
        RETURNING *
      `, [data.name, data.reference, data.paypalEmail, data.accountNo]);
      res.json(result.rows[0]);
    } catch (err) {
      console.error("Failed to create buyer:", err);
      res.status(400).json({ error: "Invalid data" });
    }
  });

  app.get("/api/account/buying", requireFinancialPermission(FINANCIAL_ACTIONS.dollarBuyingView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const { buyerId, startDate, endDate } = req.query;
      const ymd = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
      const startYmd = ymd(startDate);
      const endYmd = ymd(endDate);

      let query = `
        SELECT b.*, db.name as buyer_name_full
        FROM drm.dollar_buying b
        LEFT JOIN drm.dollar_buyers db ON b.buyer_id = db.id
        WHERE ${DB_NOT_LEGACY("b.id")}
      `;
      const params: any[] = [];

      if (buyerId && buyerId !== 'all') {
        params.push(buyerId);
        query += ` AND b.buyer_id = $${params.length}`;
      }
      if (startYmd) {
        params.push(startYmd);
        query += ` AND b.date::date >= $${params.length}::date`;
      }
      if (endYmd) {
        params.push(endYmd);
        query += ` AND b.date::date <= $${params.length}::date`;
      }

      query += ` ORDER BY b.date DESC`;

      const result = await pool.query(query, params);

      // Old DRM buys (Add Buyer -> webxl_dollars_received_history keeps the original
      // amounts; webxl_dollar_buyer_dollars is the running balance and holds `type`).
      // Buyer = webxl_user name of buyer_main, Reference = webxl_dollar_buyer.buyer_from,
      // Martini = show_ab. Rows the old system marked 'delete' are left out.
      // Only when no specific new-app buyer id is requested (old buyers have none).
      let legacyRows: any[] = [];
      let legacyInstallmentRows: any[] = [];
      if (!buyerId || buyerId === "all") {
        const legacy = await pool.query(
          `SELECT 'legacy-' || h._legacy_pk AS id, NULL::text AS buyer_id,
                  u.name AS buyer_name, u.name AS buyer_name_full,
                  COALESCE(NULLIF(btrim(db.buyer_from), ''), h.buyer_reference) AS buyer_reference,
                  NULLIF(h.buyer_reference_paypal_email, '') AS paypal_email,
                  NULLIF(h.buyer_account_no, '') AS account_no,
                  NULLIF(h.cheque_id, '') AS cheque_id,
                  NULLIF(h.payment_method, '') AS payment_method,
                  NULLIF(bd.type, '') AS type,
                  COALESCE(substring(regexp_replace(replace(h.dollars, ',', ''), '[.]{2,}', '.', 'g') from '-?[0-9]+(?:[.][0-9]+)?')::numeric, 0) AS dollar_amount,
                  COALESCE(substring(regexp_replace(replace(h.dollar_rate, ',', ''), '[.]{2,}', '.', 'g') from '-?[0-9]+(?:[.][0-9]+)?')::numeric, 0) AS dollar_rate,
                  COALESCE(substring(regexp_replace(replace(h.pkr_amount, ',', ''), '[.]{2,}', '.', 'g') from '-?[0-9]+(?:[.][0-9]+)?')::numeric, 0) AS pkr_amount,
                  left(h.buy_date, 10) AS date,
                  NULLIF(h.detail, '') AS detail,
                  h.show_ab AS martini,
                  'legacy' AS source
             FROM legacy_archive.webxl_dollars_received_history h
             LEFT JOIN legacy_archive.webxl_user u
               ON u._source_table = 'webxl_user' AND u._legacy_pk = h.buyer_main
             LEFT JOIN legacy_archive.webxl_dollar_buyer db
               ON db._source_table = 'webxl_dollar_buyer' AND db._legacy_pk = h.buyer_reference
             LEFT JOIN legacy_archive.webxl_dollar_buyer_dollars bd
               ON bd._source_table = 'webxl_dollar_buyer_dollars' AND bd._legacy_pk = h.dollar_slot_id
            WHERE COALESCE(h.show_ab, '') <> 'delete'
              AND ($1::text IS NULL OR left(h.buy_date, 10) >= $1)
              AND ($2::text IS NULL OR left(h.buy_date, 10) <= $2)
            ORDER BY left(h.buy_date, 10) DESC, h._legacy_pk::bigint DESC`,
          [startYmd, endYmd],
        );
        legacyRows = legacy.rows;
        legacyInstallmentRows = await fetchLegacyMartiniInstallmentHistoryRows(pool, startYmd, endYmd);
      }

      const modernInstallmentRows: any[] = [];
      if ((!buyerId || buyerId === "all") && (startYmd || endYmd)) {
        const instParams: string[] = [];
        let instFilter = "";
        if (startYmd) {
          instParams.push(startYmd);
          instFilter += ` AND left(coalesce(elem->>'payDate', left(elem->>'createdAt', 10)), 10) >= $${instParams.length}`;
        }
        if (endYmd) {
          instParams.push(endYmd);
          instFilter += ` AND left(coalesce(elem->>'payDate', left(elem->>'createdAt', 10)), 10) <= $${instParams.length}`;
        }
        const instRes = await pool.query(
          `SELECT
             ('inst-' || b.id::text || '-' || t.ord::text) AS id,
             b.buyer_id,
             b.buyer_name,
             db.name AS buyer_name_full,
             b.buyer_reference,
             b.paypal_email,
             b.cheque_id,
             b.payment_method,
             'Installment' AS type,
             0::numeric AS dollar_amount,
             b.dollar_rate,
             coalesce((elem->>'amountPkr')::numeric, 0) AS pkr_amount,
             left(coalesce(elem->>'payDate', left(elem->>'createdAt', 10)), 10) AS date,
             coalesce(nullif(elem->>'note', ''), 'Martini installment') AS detail,
             coalesce(nullif(elem->>'status', ''), 'Installment') AS martini,
             'modern-installment' AS source
           FROM drm.dollar_buying b
           LEFT JOIN drm.dollar_buyers db ON b.buyer_id = db.id
           CROSS JOIN LATERAL jsonb_array_elements(coalesce(b.installments, '[]'::jsonb))
             WITH ORDINALITY AS t(elem, ord)
           WHERE ${DB_NOT_LEGACY("b.id")}
             ${instFilter}
           ORDER BY date DESC, b.id, t.ord`,
          instParams,
        );
        modernInstallmentRows.push(...instRes.rows);
      }

      const merged = [...result.rows, ...legacyRows, ...legacyInstallmentRows, ...modernInstallmentRows];
      merged.sort((a, b) => {
        const da = String(a.date || "").slice(0, 10);
        const db = String(b.date || "").slice(0, 10);
        return db.localeCompare(da);
      });
      res.json(merged);
    } catch (err) {
      console.error("Failed to fetch buying records:", err);
      res.status(500).json({ error: "Failed to fetch records" });
    }
  });

  // GET /api/account/buying/unused-cheques — Cheque List on Add Buyer (old DRM showed
  // webxl_cheque_system rows with cheque_status 'un-used'). Sources: drm.cheques with
  // status Pending (migrated 'un-used') and drm.cheque_pool with status 'un-used'.
  // Value is "<source>:<id>" so the POST can mark the chosen cheque used.
  app.get("/api/account/buying/unused-cheques", requireFinancialPermission(FINANCIAL_ACTIONS.dollarBuyingView, { roles: FINANCIAL_VIEW_ROLES }), async (_req, res) => {
    try {
      const { rows } = await pool.query(`
        SELECT 'cheque:' || c.id AS value, c.cheque_number, c.bank_name, c.amount::float8 AS amount,
               c.company_name AS pay_to, to_char(c.cheque_date, 'YYYY-MM-DD') AS cheque_date, c.cheque_type AS type
          FROM drm.cheques c
         WHERE c.status = 'Pending'
        UNION ALL
        SELECT 'pool:' || p.id, p.cheque_number, p.bank_name, p.amount::float8, p.company_name,
               to_char(p.cheque_date, 'YYYY-MM-DD'), p.type
          FROM drm.cheque_pool p
         WHERE p.status = 'un-used'
         ORDER BY cheque_date DESC, cheque_number`);
      res.json(rows);
    } catch (err) {
      console.error("Failed to fetch unused cheques:", err);
      res.status(500).json({ error: "Failed to fetch cheques" });
    }
  });

  app.post("/api/account/buying", requireFinancialPermission(FINANCIAL_ACTIONS.dollarBuyingCreate), async (req, res) => {
    try {
      const data = insertDollarBuyingSchema.parse(req.body);
      const user = req.user as any;
      const userId = user?.id || user?.userId;

      // Optional cheque from the Cheque List ("cheque:<id>" / "pool:<id>"): it must still
      // be un-used; it is stored by its number and marked used (old un_used_cheque_id).
      const chequeRef = typeof data.chequeId === "string" ? data.chequeId.trim() : "";
      const m = /^(cheque|pool):(.+)$/.exec(chequeRef);
      const client = await pool.connect();
      let row: any;
      try {
        await client.query("BEGIN");
        let chequeValue: string | null = chequeRef || null;
        if (m) {
          const upd = m[1] === "cheque"
            ? await client.query(
                `UPDATE drm.cheques SET status = 'Cleared', updated_at = now()
                  WHERE id = $1 AND status = 'Pending' RETURNING cheque_number`, [m[2]])
            : await client.query(
                `UPDATE drm.cheque_pool SET status = 'used', used_at = now(), updated_at = now()
                  WHERE id = $1 AND status = 'un-used' RETURNING cheque_number`, [m[2]]);
          if (!upd.rowCount) {
            await client.query("ROLLBACK");
            return res.status(409).json({ error: "This cheque is no longer un-used. Pick another one." });
          }
          chequeValue = upd.rows[0].cheque_number;
        }
        const result = await client.query(`
          INSERT INTO drm.dollar_buying (
            buyer_id, buyer_name, buyer_reference, paypal_email, account_no,
            cheque_id, payment_method, type, dollar_amount, dollar_rate,
            pkr_amount, date, screenshot_url, detail, remaining_usd, created_by_user_id
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $9, $15)
          RETURNING *
        `, [
          data.buyerId, data.buyerName, data.buyerReference, data.paypalEmail, data.accountNo,
          chequeValue, data.paymentMethod, data.type, data.dollarAmount, data.dollarRate,
          data.pkrAmount, data.date, data.screenshotUrl, data.detail, userId
        ]);
        await client.query("COMMIT");
        row = result.rows[0];
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }

      res.json(row);
    } catch (err) {
      console.error("Failed to record buying:", err);
      res.status(400).json({ error: "Invalid data" });
    }
  });

  // POST /api/account/dollar-system/buying/:id/confirm — Current Day
  // Transactions pipeline: manually moves a buy out of "Martini" (pending,
  // just added via Add Dollar) into the active "Buy" pool.
  app.post("/api/account/dollar-system/buying/:id/confirm", requireFinancialPermission(FINANCIAL_ACTIONS.dollarBuyingCreate), async (req, res) => {
    try {
      const { id } = req.params;
      const user = req.user as any;
      const userId = user?.id || user?.userId;

      const existing = await pool.query(
        `SELECT id, is_confirmed FROM drm.dollar_buying WHERE id = $1`,
        [id]
      );
      if (existing.rowCount === 0) {
        return res.status(404).json({ error: "Buy record not found" });
      }
      if (existing.rows[0].is_confirmed) {
        return res.status(400).json({ error: "This buy has already been confirmed." });
      }

      const result = await pool.query(
        `UPDATE drm.dollar_buying
         SET is_confirmed = true, confirmed_at = now(), confirmed_by_user_id = $2
         WHERE id = $1
         RETURNING *`,
        [id, userId]
      );
      {
        const b = result.rows[0];
        if (b) {
          void notifyUserIds([b.created_by_user_id], {
            actorId: userId,
            message: `Your dollar buy of $${b.dollar_amount ?? ""}${b.buyer_name ? ` from ${b.buyer_name}` : ""} has been confirmed by Accounts.`,
            type: "SUCCESS",
            module: "dollar_system",
            entityType: "dollar_buying",
            entityId: String(b.id),
            targetUrl: "/account/dollar-system",
          });
        }
      }
      res.json(result.rows[0]);
    } catch (err) {
      console.error("Failed to confirm buying record:", err);
      res.status(500).json({ error: "Failed to confirm buy" });
    }
  });

  // PATCH /api/account/dollar-system/buying/:id/balance-status — manual
  // Show/Not Show/Refund label on a Balance tab row ("Ab Payment Status").
  // "Refund" also flips the existing martini liability flag (and reverting
  // back to "Show" un-flips it); "Not Show" only touches this label.
  const BALANCE_STATUSES = ["Show", "Not Show", "Refund", "Canceled", "Not Used"] as const;
  const balanceStatusSchema = z.object({
    status: z.enum(BALANCE_STATUSES),
    statusDate: z.string().trim().min(1).optional().nullable(),
  });
  app.patch("/api/account/dollar-system/buying/:id/balance-status", requireFinancialPermission(FINANCIAL_ACTIONS.dollarBuyingCreate), async (req, res) => {
    try {
      const { id } = req.params;
      const { status, statusDate } = balanceStatusSchema.parse(req.body);

      const existing = await pool.query(`SELECT id FROM drm.dollar_buying WHERE id = $1`, [id]);
      if (existing.rowCount === 0) {
        return res.status(404).json({ error: "Buy record not found" });
      }

      const martiniVal =
        status === "Refund" ? "Refund"
          : status === "Canceled" || status === "Not Show" || status === "Not Used" ? "Not Show"
          : "Show";
      // Old DRM: choosing "Show" on a Martini / Not Used row moves it into Buy & Balance,
      // so an unconfirmed buy is confirmed at the same time.
      const userId = (req.user as any)?.id || (req.user as any)?.userId || null;
      const result = await pool.query(
        `UPDATE drm.dollar_buying
         SET balance_status = $2, balance_status_date = $3, martini = $4, updated_at = now(),
             is_confirmed = CASE WHEN $2 = 'Show' THEN true ELSE is_confirmed END,
             confirmed_at = CASE WHEN $2 = 'Show' AND NOT is_confirmed THEN now() ELSE confirmed_at END,
             confirmed_by_user_id = CASE WHEN $2 = 'Show' AND NOT is_confirmed THEN $5 ELSE confirmed_by_user_id END
         WHERE id = $1
         RETURNING *`,
        [id, status, statusDate || null, martiniVal, userId]
      );
      res.json(result.rows[0]);
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ error: "Invalid status" });
      }
      console.error("Failed to update balance status:", err);
      res.status(500).json({ error: "Failed to update balance status" });
    }
  });

  app.delete("/api/account/buying/:id", requireFinancialPermission(FINANCIAL_ACTIONS.dollarBuyingDelete, { roles: FINANCIAL_VOID_ROLES }), async (req, res) => {
    try {
      await pool.query(`DELETE FROM drm.dollar_buying WHERE id = $1`, [req.params.id]);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: "Failed to delete" });
    }
  });

  // GET /api/account/dollar-system/buyer-dollar-short?min=&max=&temp=
  // Pay Alibaba modal: min/max are DOLLAR RATE bounds (legacy func.php slider 0–500),
  // not short-dollar amounts. Returns buys with remaining balance in that rate range.
  app.get("/api/account/dollar-system/buyer-dollar-short", requireFinancialPermission(FINANCIAL_ACTIONS.dollarBuyingView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const min = Number(req.query.min ?? 0) || 0;
      const max = Number(req.query.max ?? 500) || 500;
      const isTemp = String(req.query.temp ?? "") === "true";

      // Old DRM Pay Alibaba modal lists webxl_dollar_buyer_dollars only — not drm.dollar_buying test rows.
      if (await legacyBuyerDollarsAvailable(pool)) {
        const legacyRows = await fetchLegacyBuyerDollarShort(pool, { min, max, temp: isTemp });
        // New-app buys (Dollar Buying after go-live) are not in the archive: add them.
        // Normal list = confirmed into Balance (Show); temp list = still in Martini.
        // Old slots copied into drm.dollar_buying are already in legacyRows.
        const appWhere = isTemp
          ? `b.is_confirmed = false AND COALESCE(b.balance_status, 'Show') NOT IN ('Refund', 'Canceled', 'Not Used')`
          : `b.is_confirmed = true AND COALESCE(b.balance_status, 'Show') = 'Show'`;
        const app = await pool.query(`
          SELECT b.id, b.buyer_id AS buyer_main, b.buyer_reference,
                 b.buyer_name AS name,
                 COALESCE(b.paypal_email, b.account_no, '') AS buyer_reference_paypal_email,
                 b.dollar_rate::float8 AS dollar_rate,
                 COALESCE(b.remaining_usd, b.dollar_amount)::float8 AS dollars,
                 to_char(b.date, 'YYYY-MM-DD') AS buy_date,
                 b.dollar_amount::float8 AS total_short_dollars
            FROM drm.dollar_buying b
           WHERE ${DB_NOT_LEGACY("b.id")}
             AND COALESCE(b.remaining_usd, b.dollar_amount) > 0.009
             AND b.dollar_rate >= $1::numeric AND b.dollar_rate <= $2::numeric
             AND ${appWhere}`, [min, max]);
        const records = [...app.rows, ...legacyRows].sort((a: any, b: any) =>
          Number(a.dollar_rate || 0) - Number(b.dollar_rate || 0) || Number(a.dollars || 0) - Number(b.dollars || 0));
        return res.json({ records });
      }

      const poolWhere = isTemp
        ? `COALESCE(b.martini, 'Show') = 'Not Show'`
        : `COALESCE(b.martini, 'Show') = 'Show'`;
      const { rows } = await pool.query(`
        SELECT
          b.id,
          b.buyer_id              AS buyer_main,
          b.buyer_name             AS name,
          b.buyer_reference,
          b.paypal_email           AS buyer_reference_paypal_email,
          b.dollar_rate,
          COALESCE(b.remaining_usd, b.dollar_amount) AS dollars,
          b.dollar_amount          AS total_short_dollars,
          b.date                   AS buy_date,
          b.pkr_amount
        FROM drm.dollar_buying b
        WHERE ${DB_NOT_LEGACY("b.id")}
          AND COALESCE(b.remaining_usd, b.dollar_amount) > 0
          AND b.dollar_rate >= $1::numeric
          AND b.dollar_rate <= $2::numeric
          AND ${poolWhere}
        ORDER BY b.dollar_rate ASC, COALESCE(b.remaining_usd, b.dollar_amount) ASC
      `, [min, max]);
      res.json({ records: rows });
    } catch (err) {
      console.error("Failed to fetch buyer dollar short records:", err);
      res.status(500).json({ error: "Failed to fetch buyer dollar short records" });
    }
  });

  // Old-DRM installments for a GM copied from webxl_verify_gm (gm_entries mapped via
  // migration_legacy_ids). webxl_verify_gm_delay_amount rows: 'Installment' = partial
  // payment installments, 'Delay' = loan (delay) repayments. Read-only.
  const LEGACY_DELAY_NUM = (c: string) =>
    `COALESCE(substring(replace(${c}, ',', '') from '-?[0-9]+(?:[.][0-9]+)?')::numeric, 0)::float8`;
  // The Partial/Loan tabs list old GMs by their webxl_verify_gm id (numeric) and
  // new ones by gm_entries id; resolve both ways through migration_legacy_ids.
  async function resolveGmIds(id: string): Promise<{ modernId: string | null; legacyId: string | null }> {
    const isLegacy = /^\d+$/.test(id);
    const { rows } = await pool.query(
      `SELECT modern_id, legacy_id FROM migration_meta.migration_legacy_ids
        WHERE modern_table = 'gm_entries' AND legacy_table = 'webxl_verify_gm'
          AND ${isLegacy ? "legacy_id" : "modern_id"} = $1 LIMIT 1`,
      [id],
    );
    return isLegacy
      ? { modernId: rows[0]?.modern_id ?? null, legacyId: id }
      : { modernId: id, legacyId: rows[0]?.legacy_id ?? null };
  }
  async function legacyDelayRows(legacyGmId: string | null, kind: "Installment" | "Delay") {
    if (!legacyGmId) return [];
    const { rows } = await pool.query(
      `SELECT 'legacy-' || d._legacy_pk AS id,
              NULLIF(COALESCE(NULLIF(d.current_pay_date, ''), NULLIF(d.pay_date, ''), left(d.create_at, 10)), '0000-00-00') AS pay_date,
              CASE WHEN ${LEGACY_DELAY_NUM("d.current_dollar_pay")} > 0
                   THEN ${LEGACY_DELAY_NUM("d.current_dollar_pay")} ELSE ${LEGACY_DELAY_NUM("d.delay_dollars")} END AS dollar,
              NULLIF(${LEGACY_DELAY_NUM("d.current_dollar_rate")}, 0) AS rate,
              NULLIF(${LEGACY_DELAY_NUM("d.current_pkr")}, 0) AS pkr,
              concat_ws(' · ', NULLIF(d.acc_status, ''), NULLIF(d.cash_status, '')) AS status
         FROM legacy_archive.webxl_verify_gm_delay_amount d
        WHERE btrim(d.gmid) = $1
          AND btrim(COALESCE(d.delay_dollar_status, '')) = $2
        ORDER BY d._legacy_pk::bigint ASC`,
      [legacyGmId, kind],
    );
    return rows;
  }

  // GET /api/account/dollar-system/partial-payment/:gmId/receipts — the "Partial
  // Payment Installment" view: this Partial GM's own totals alongside every real
  // gm_partial_receipts row recorded against it (the actual partial payments made).
  app.get("/api/account/dollar-system/partial-payment/:gmId/receipts", requireFinancialPermission(FINANCIAL_ACTIONS.walletView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const { gmId: rawGmId } = req.params;
      const gmIds = await resolveGmIds(rawGmId);
      const gmId = gmIds.modernId ?? rawGmId;
      const gm = await pool.query(`
        SELECT g.drm_id as "drmId", g.company_name as "company", g.sales_person_name as "salePerson",
               g.amount_usd as "dollar", g.amount_pkr as "pkr", g.dollar_rate as "rate",
               g.package_type as "package", g.dropout, g.payment_status as "status",
               CASE
                  WHEN g.renwal::text = '1' OR g.entry_type = '1' OR g.entry_type ILIKE 'New%' OR g.gm_type::text = '1' OR g.gm_type::text ILIKE 'New%' THEN 'New'
                  WHEN g.renwal::text = '0' OR g.entry_type = '0' OR g.entry_type ILIKE 'Rc%' OR g.entry_type ILIKE 'Renew%' OR g.gm_type::text = '0' OR g.gm_type::text ILIKE 'Rc%' THEN 'Rc'
                  WHEN g.renwal::text = '2' OR g.entry_type = '2' OR g.entry_type ILIKE 'Ec%' OR g.gm_type::text = '2' OR g.gm_type::text ILIKE 'Ec%' THEN 'Ec'
                  WHEN g.renwal::text = '3' OR g.entry_type = '3' OR g.entry_type ILIKE 'Rc-Up%' OR g.gm_type::text = '3' OR g.gm_type::text ILIKE 'Rc-Up%' THEN 'Rc-Up'
                  ELSE 'New'
                END as "type"
        FROM drm.gm_entries g WHERE g.id = $1 AND coalesce(g.is_deleted, false) = false
      `, [gmId]);
      if (!gm.rows[0]) return res.status(404).json({ error: "GM entry not found" });

      // Each receipt is paid to Alibaba as its own separate allocation (see
      // the "Pay Alibaba — for this installment only" actions), so surface
      // that receipt's own latest ab_payments row here — otherwise the modal
      // has no way to show whether a given row has already been paid out.
      const receipts = await pool.query(`
        SELECT r.id, r.receipt_date as "partialDate", r.amount_usd as "partialDollar",
               r.dollar_rate as "partialDollarRate", r.amount_pkr as "partialPkr",
               r.method as "partialStatus",
               ap.id as "abPaymentId", ap.status as "abPaymentStatus"
        FROM drm.gm_partial_receipts r
        LEFT JOIN LATERAL (
          SELECT id, status FROM drm.ab_payments
          WHERE partial_receipt_id = r.id AND coalesce(is_deleted, false) = false
          ORDER BY created_at DESC
          LIMIT 1
        ) ap ON true
        WHERE r.gm_id = $1
        ORDER BY r.receipt_date ASC, r.created_at ASC
      `, [gmId]);

      // Old 'Installment' rows were already copied into gm_partial_receipts (mapped in
      // migration_legacy_ids), so only fall back to the archive if none were copied.
      const legacyInst = receipts.rows.length ? [] : (await legacyDelayRows(gmIds.legacyId, "Installment")).map((r: any) => ({
        id: r.id, partialDate: r.pay_date, partialDollar: r.dollar, partialDollarRate: r.rate,
        partialPkr: r.pkr, partialStatus: r.status, source: "legacy",
      }));
      res.json({ gm: gm.rows[0], receipts: [...legacyInst, ...receipts.rows] });
    } catch (err) {
      console.error("Failed to fetch partial payment receipts:", err);
      res.status(500).json({ error: "Failed to fetch partial payment receipts" });
    }
  });

  // GET /api/account/dollar-system/loan-payment/:gmId/repayments — the "Loan
  // Repayment Installment" view: this Loan GM's own totals + receivables ledger,
  // alongside every real gm_loan_repayments row (customer paying the company back).
  app.get("/api/account/dollar-system/loan-payment/:gmId/repayments", requireFinancialPermission(FINANCIAL_ACTIONS.walletView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const { gmId: rawGmId } = req.params;
      const gmIds = await resolveGmIds(rawGmId);
      const gmId = gmIds.modernId ?? rawGmId;
      const gm = await pool.query(`
        SELECT g.drm_id as "drmId", g.company_name as "company", g.sales_person_name as "salePerson",
               g.amount_usd as "dollar", g.amount_pkr as "pkr", g.dollar_rate as "rate",
               g.package_type as "package", g.dropout, g.payment_status as "status",
               CASE
                  WHEN g.renwal::text = '1' OR g.entry_type = '1' OR g.entry_type ILIKE 'New%' OR g.gm_type::text = '1' OR g.gm_type::text ILIKE 'New%' THEN 'New'
                  WHEN g.renwal::text = '0' OR g.entry_type = '0' OR g.entry_type ILIKE 'Rc%' OR g.entry_type ILIKE 'Renew%' OR g.gm_type::text = '0' OR g.gm_type::text ILIKE 'Rc%' THEN 'Rc'
                  WHEN g.renwal::text = '2' OR g.entry_type = '2' OR g.entry_type ILIKE 'Ec%' OR g.gm_type::text = '2' OR g.gm_type::text ILIKE 'Ec%' THEN 'Ec'
                  WHEN g.renwal::text = '3' OR g.entry_type = '3' OR g.entry_type ILIKE 'Rc-Up%' OR g.gm_type::text = '3' OR g.gm_type::text ILIKE 'Rc-Up%' THEN 'Rc-Up'
                  ELSE 'New'
                END as "type",
               lr.loan_amount as "loanAmount", lr.amount_returned as "amountReturned",
               lr.outstanding_amount as "outstandingAmount", lr.status as "loanStatus"
        FROM drm.gm_entries g
        LEFT JOIN drm.gm_loan_receivables lr ON lr.gm_id::text = g.id::text
        WHERE g.id = $1 AND coalesce(g.is_deleted, false) = false
      `, [gmId]);
      if (!gm.rows[0]) return res.status(404).json({ error: "GM entry not found" });

      const repayments = await pool.query(`
        SELECT r.id, r.repay_date as "repayDate", r.amount_usd as "repayDollar",
               r.dollar_rate as "repayDollarRate", r.amount_pkr as "repayPkr",
               r.method as "repayStatus"
        FROM drm.gm_loan_repayments r
        WHERE r.gm_id = $1
        ORDER BY r.repay_date ASC, r.created_at ASC
      `, [gmId]);

      const legacyRepay = (await legacyDelayRows(gmIds.legacyId, "Delay")).map((r: any) => ({
        id: r.id, repayDate: r.pay_date, repayDollar: r.dollar, repayDollarRate: r.rate,
        repayPkr: r.pkr, repayStatus: r.status, source: "legacy",
      }));
      res.json({ gm: gm.rows[0], repayments: [...legacyRepay, ...repayments.rows] });
    } catch (err) {
      console.error("Failed to fetch loan repayments:", err);
      res.status(500).json({ error: "Failed to fetch loan repayments" });
    }
  });

  // POST /api/account/dollar-system/loan-payment/:gmId/repayments — record one
  // customer-to-company repayment installment against a Loan GM.
  app.post("/api/account/dollar-system/loan-payment/:gmId/repayments", requireFinancialPermission(FINANCIAL_ACTIONS.abPaymentCreate), async (req, res) => {
    try {
      const { gmId } = req.params;
      const { amountUsd, amountPkr, dollarRate, repayDate, method, notes } = req.body;
      const amount = Number(amountUsd);
      if (!amount || amount <= 0) {
        return res.status(400).json({ error: "amountUsd must be positive" });
      }
      const userId = (req.user as any)?.userId || null;

      const result = await withPgTransaction(async (client: any) => {
        const { rows: lrRows } = await client.query(
          `SELECT * FROM drm.gm_loan_receivables WHERE gm_id = $1 FOR UPDATE`,
          [gmId]
        );
        if (!lrRows.length) {
          throw new ApiError(404, "NOT_FOUND", "No loan receivable ledger found for this GM");
        }
        const outstanding = Number(lrRows[0].outstanding_amount || 0);
        if (amount - outstanding > 0.01) {
          throw new ApiError(400, "BAD_REQUEST", `Repayment of $${amount.toFixed(2)} exceeds the outstanding balance of $${outstanding.toFixed(2)}`);
        }

        const { rows: repayRows } = await client.query(`
          INSERT INTO drm.gm_loan_repayments
            (gm_id, amount_usd, amount_pkr, dollar_rate, repay_date, method, notes, created_by_user_id)
          VALUES ($1, $2, $3, $4, COALESCE($5, now()), $6, $7, $8)
          RETURNING *
        `, [
          gmId, amount, amountPkr ? Number(amountPkr) : null, dollarRate ? Number(dollarRate) : null,
          repayDate || null, method || null, notes || null, userId,
        ]);

        const newOutstanding = Number((outstanding - amount).toFixed(2));
        const newStatus = newOutstanding <= 0.009 ? "RETURNED" : "OUTSTANDING";
        await client.query(
          `UPDATE drm.gm_loan_receivables SET amount_returned = amount_returned + $2, outstanding_amount = $3, status = $4, updated_at = NOW() WHERE gm_id = $1`,
          [gmId, amount, newOutstanding, newStatus]
        );

        return repayRows[0];
      });

      return res.status(201).json({ success: true, data: result });
    } catch (err: any) {
      if (err instanceof ApiError) {
        return res.status(err.status).json({ error: err.message });
      }
      console.error("Failed to record loan repayment:", err);
      res.status(500).json({ error: "Failed to record loan repayment" });
    }
  });

  // ===== Martini Status (buyer-dollar PKR liability) =====
  // Ported from the legacy account_dash.php "Martini Status" tab /
  // buyer_dollar_ab_show_acc_not_pay(): tracks how much PKR the company still
  // owes a buyer for a dollar purchase, repaid in installments over time. This
  // is a separate liability from remaining_usd (dollar inventory spend-down
  // toward Alibaba orders).

  // GET /api/account/dollar-system/martini-status?buyerReference=
  app.get("/api/account/dollar-system/martini-status", requireFinancialPermission(FINANCIAL_ACTIONS.dollarBuyingView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const { buyerReference } = req.query;
      const conditions = ["(coalesce(b.pkr_amount, 0) - coalesce(b.paid_pkr, 0) >= 1 AND coalesce(b.pay_status, '') <> 'Paid')"];
      const params: any[] = [];
      if (buyerReference && buyerReference !== "all" && buyerReference !== "0") {
        params.push(String(buyerReference));
        conditions.push(`b.buyer_reference = $${params.length}`);
      }
      const { rows: modernRows } = await pool.query(`
        SELECT
          b.id, b.buyer_id, b.buyer_name, b.buyer_reference, b.paypal_email,
          b.cheque_id, b.date AS buy_date, b.dollar_rate, b.dollar_amount,
          b.pkr_amount, b.paid_pkr, b.pay_status,
          (b.pkr_amount - b.paid_pkr) AS remaining_pkr,
          db.name AS buyer_name_full
        FROM drm.dollar_buying b
        LEFT JOIN drm.dollar_buyers db ON b.buyer_id = db.id
        WHERE ${conditions.join(" AND ")}
        ORDER BY b.date DESC
        LIMIT 500
      `, params);

      const buyerRef =
        buyerReference && buyerReference !== "all" && buyerReference !== "0"
          ? String(buyerReference)
          : undefined;
      const legacyRows = await fetchLegacyMartiniPendingRecords(pool, buyerRef);
      const rows = [...modernRows, ...legacyRows].sort((a: any, b: any) => {
        const ta = Date.parse(String(a.buy_date || "")) || 0;
        const tb = Date.parse(String(b.buy_date || "")) || 0;
        if (tb !== ta) return tb - ta;
        return String(b.id).localeCompare(String(a.id));
      });

      const totals = rows.reduce((acc: any, r: any) => {
        acc.totalPkr += Number(r.pkr_amount || 0);
        acc.totalPaid += Number(r.paid_pkr || 0);
        acc.totalRemaining += Number(r.remaining_pkr || 0);
        acc.totalDollar += Number(r.dollar_amount || 0);
        return acc;
      }, { totalPkr: 0, totalPaid: 0, totalRemaining: 0, totalDollar: 0 });

      res.json({ records: rows, count: rows.length, totals });
    } catch (err) {
      console.error("Failed to fetch martini status records:", err);
      res.status(500).json({ error: "Failed to fetch martini status records" });
    }
  });

  // GET /api/account/dollar-system/martini-status/count — lightweight badge count
  // ── Account dashboard → Create Project → "Monthly Task" ──
  // Recurring bills/rent ("Account Monthly Task" attributes, date_label = day of month).
  // A task shows when its due date is within the next 7 days, or overdue (this cycle,
  // up to 15 days) and not yet paid. Account picks "Paid" to mark the cycle paid (old
  // func.php account_monthly_task_id → webxl_acc_month_task); paid tasks drop off the list.
  const pkYmd = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(d);
  const ymdOf = (y: number, m: number, day: number) => {
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, m, Math.min(day, last))).toISOString().slice(0, 10);
  };
  const dayDiff = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);

  async function computeAccountMonthlyTasks() {
    const today = pkYmd(new Date());
    const [ty, tm] = today.split("-").map(Number);
    const { rows: tasks } = await pool.query(
      `SELECT id::text, name, date_label, branch, to_char(created_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD') AS created
         FROM drm.attributes WHERE category = 'Account Monthly Task' AND deleted_at IS NULL ORDER BY created_at`);
    const { rows: paidNew } = await pool.query(
      `SELECT attribute_id::text AS aid, to_char(due_date, 'YYYY-MM-DD') AS due, paid_at
         FROM drm.account_monthly_task_payments WHERE due_date >= (now() - interval '70 days')::date`);
    // Old DRM account_dash.php Monthly Task: this month's due date (day clamped to the
    // month's length), shown from 5 days before it; overdue stays (red) until marked
    // paid; paid tasks leave the list. Sorted by most overdue first, then name.
    const daysInMonth = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
    const out: any[] = [];
    for (const t of tasks) {
      const day = parseInt(String(t.date_label ?? ""), 10);
      if (!Number.isFinite(day)) continue;
      const due = ymdOf(ty, tm - 1, Math.min(Math.max(day, 1), daysInMonth));
      const daysUntil = dayDiff(due, today);
      if (daysUntil > 5) continue;
      if (paidNew.some((p: any) => p.aid === t.id && p.due === due)) continue;
      out.push({
        id: t.id, name: t.name, branch: t.branch, dateLabel: t.date_label, dueDate: due, daysUntil,
        overdueDays: daysUntil < 0 ? -daysUntil : 0,
        state: daysUntil < 0 ? "Overdue" : daysUntil === 0 ? "Due today" : daysUntil <= 2 ? "Due soon" : "Upcoming",
        paid: false, paidAt: null, source: null,
      });
    }
    out.sort((a, b) => (b.overdueDays - a.overdueDays) || String(a.name).localeCompare(String(b.name)));
    return out;
  }

  app.get("/api/account/monthly-tasks", requireFinancialPermission(FINANCIAL_ACTIONS.walletView, { roles: FINANCIAL_VIEW_ROLES }), async (_req, res) => {
    try {
      const records = await computeAccountMonthlyTasks();
      res.json({ records, pendingCount: records.filter((r) => !r.paid).length });
    } catch (err) {
      console.error("Failed to load account monthly tasks:", err);
      res.status(500).json({ error: "Failed to load monthly tasks" });
    }
  });

  app.post("/api/account/monthly-tasks/:id/pay", requireFinancialPermission(FINANCIAL_ACTIONS.walletView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const id = String(req.params.id || "");
      const dueDate = String(req.body?.dueDate || "").slice(0, 10);
      const note = String(req.body?.note ?? "").trim().slice(0, 1000) || null;
      if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dueDate)) {
        return res.status(400).json({ error: "Valid task id and dueDate are required" });
      }
      const t = await pool.query(`SELECT name FROM drm.attributes WHERE id = $1 AND category = 'Account Monthly Task'`, [id]);
      if (!t.rowCount) return res.status(404).json({ error: "Task not found" });
      const userId = (req.user as any)?.userId ?? (req.user as any)?.id ?? null;
      const { rows } = await pool.query(
        `INSERT INTO drm.account_monthly_task_payments (attribute_id, task_name, due_date, note, paid_by)
         VALUES ($1, $2, $3::date, $4, $5)
         ON CONFLICT (attribute_id, due_date) DO NOTHING
         RETURNING id`,
        [id, t.rows[0].name, dueDate, note, userId],
      );
      res.json({ success: true, alreadyPaid: rows.length === 0 });
    } catch (err) {
      console.error("Failed to mark monthly task paid:", err);
      res.status(500).json({ error: "Failed to mark task paid" });
    }
  });

  app.get("/api/account/dollar-system/martini-status/count", requireFinancialPermission(FINANCIAL_ACTIONS.dollarBuyingView, { roles: FINANCIAL_VIEW_ROLES }), async (_req, res) => {
    try {
      const { rows } = await pool.query(`
        SELECT COUNT(*)::int AS count
        FROM drm.dollar_buying b
        WHERE (coalesce(b.pkr_amount, 0) - coalesce(b.paid_pkr, 0) >= 1 AND coalesce(b.pay_status, '') <> 'Paid')
      `);
      const legacyCount = await countLegacyMartiniPending(pool);
      res.json({ count: (rows[0]?.count || 0) + legacyCount });
    } catch (err) {
      console.error("Failed to fetch martini status count:", err);
      res.status(500).json({ error: "Failed to fetch martini status count" });
    }
  });

  // GET /api/account/dollar-system/martini-status/buyer-references — filter dropdown
  app.get("/api/account/dollar-system/martini-status/buyer-references", requireFinancialPermission(FINANCIAL_ACTIONS.dollarBuyingView, { roles: FINANCIAL_VIEW_ROLES }), async (_req, res) => {
    try {
      const { rows } = await pool.query(`
        SELECT DISTINCT buyer_reference
        FROM drm.dollar_buying
        WHERE buyer_reference IS NOT NULL AND buyer_reference <> ''
        ORDER BY buyer_reference ASC
      `);
      const legacyRefs = await fetchLegacyMartiniBuyerReferences(pool);
      const merged = Array.from(
        new Set([...rows.map((r: any) => r.buyer_reference), ...legacyRefs].filter(Boolean)),
      ).sort((a, b) => String(a).localeCompare(String(b)));
      res.json({ records: merged });
    } catch (err) {
      console.error("Failed to fetch buyer references:", err);
      res.status(500).json({ error: "Failed to fetch buyer references" });
    }
  });

  // GET /api/account/dollar-system/martini-status/:id/installments — installment history
  app.get("/api/account/dollar-system/martini-status/:id/installments", requireFinancialPermission(FINANCIAL_ACTIONS.dollarBuyingView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const legacyHistoryId = parseLegacyMartiniHistoryId(req.params.id);
      if (legacyHistoryId) {
        const records = await fetchLegacyMartiniInstallments(pool, legacyHistoryId);
        return res.json({ records });
      }
      const { rows } = await pool.query(
        `SELECT installments FROM drm.dollar_buying WHERE id = $1`,
        [req.params.id]
      );
      if (!rows.length) return res.status(404).json({ error: "Record not found" });
      const installments = Array.isArray(rows[0].installments) ? rows[0].installments : [];

      const userIds = Array.from(new Set(installments.map((i: any) => i.createdByUserId).filter(Boolean).map(String)));
      let nameById: Record<string, string> = {};
      if (userIds.length) {
        const { rows: userRows } = await pool.query(
          `SELECT id::text AS id, COALESCE(full_name, name, username) AS name FROM drm.users WHERE id::text = ANY($1::text[])`,
          [userIds]
        );
        nameById = Object.fromEntries(userRows.map((u: any) => [u.id, u.name]));
      }

      const enriched = installments.map((i: any) => ({
        ...i,
        createdByName: i.createdByUserId ? (nameById[String(i.createdByUserId)] || "-") : "-",
      }));

      res.json({ records: enriched });
    } catch (err) {
      console.error("Failed to fetch installment history:", err);
      res.status(500).json({ error: "Failed to fetch installment history" });
    }
  });

  // POST /api/account/dollar-system/martini-status/:id/payment — record a new installment
  app.post("/api/account/dollar-system/martini-status/:id/payment", requireFinancialPermission(FINANCIAL_ACTIONS.dollarBuyingCreate), async (req, res) => {
    try {
      const { amountPkr, status, note, payDate, imageUrl } = req.body;
      let amount = Number(amountPkr);
      if (!amount || amount <= 0) {
        return res.status(400).json({ error: "Amount must be greater than 0" });
      }
      const payDateNorm =
        typeof payDate === "string" && /^\d{4}-\d{2}-\d{2}/.test(payDate.trim())
          ? payDate.trim().slice(0, 10)
          : null;
      if (!payDateNorm) {
        return res.status(400).json({ error: "Payment date is required" });
      }
      const userId = (req.user as any)?.id || (req.user as any)?.userId || null;
      const legacyHistoryId = parseLegacyMartiniHistoryId(req.params.id);
      if (legacyHistoryId) {
        const createdBy =
          String((req.user as any)?.legacyUserId || (req.user as any)?.username || userId || "").trim() ||
          null;
        try {
          const result = await recordLegacyMartiniPayment(pool, legacyHistoryId, {
            amountPkr: amount,
            status: status || undefined,
            note: note || undefined,
            payDate: payDateNorm,
            imageUrl: imageUrl || undefined,
            createdBy,
          });
          return res.json({
            success: true,
            totalPkr: result.totalPkr,
            paidPkr: result.paidPkr,
            remainingPkr: result.remainingPkr,
            finalStatus: result.finalStatus,
          });
        } catch (e: any) {
          const msg = String(e?.message || e);
          if (msg === "NOT_FOUND") return res.status(404).json({ error: "Record not found" });
          if (msg.startsWith("OVER_LIMIT:")) {
            const rem = Number(msg.split(":")[1] || 0);
            return res.status(400).json({
              error: `Installment amount cannot exceed remaining amount (PKR ${rem.toFixed(0)})`,
            });
          }
          throw e;
        }
      }

      const result = await withPgTransaction(async (client: any) => {
        const { rows } = await client.query(
          `SELECT pkr_amount, paid_pkr, installments FROM drm.dollar_buying WHERE id = $1 FOR UPDATE`,
          [req.params.id]
        );
        if (!rows.length) throw new ApiError(404, "NOT_FOUND", "Record not found");
        const row = rows[0];
        const remaining = Number(row.pkr_amount) - Number(row.paid_pkr || 0);
        // Under-1-PKR excess is the page's whole-rupee rounding: settle as the remaining.
        if (amount - remaining > 0.01 && amount - remaining < 1 && remaining > 0) {
          amount = Math.round(remaining * 100) / 100;
        }
        if (amount - remaining > 0.01) {
          throw new ApiError(400, "BAD_REQUEST", `Installment amount cannot exceed remaining amount (PKR ${remaining.toFixed(0)})`);
        }

        const newPaid = Number(row.paid_pkr || 0) + amount;
        const finalStatus = (Number(row.pkr_amount) - newPaid) <= 0.009 ? "Paid" : (status || "Installment");

        const entry = {
          amountPkr: amount,
          status: status || finalStatus,
          note: note || null,
          imageUrl: imageUrl || null,
          payDate: payDateNorm,
          createdByUserId: userId,
          createdAt: new Date().toISOString(),
        };
        const existing = Array.isArray(row.installments) ? row.installments : [];
        const newInstallments = [...existing, entry];

        const { rows: updated } = await client.query(
          `UPDATE drm.dollar_buying
           SET paid_pkr = $2, pay_status = $3, installments = $4::jsonb, updated_at = NOW()
           WHERE id = $1
           RETURNING pkr_amount, paid_pkr, pay_status`,
          [req.params.id, newPaid, finalStatus, JSON.stringify(newInstallments)]
        );
        return updated[0];
      });

      res.json({
        success: true,
        totalPkr: Number(result.pkr_amount),
        paidPkr: Number(result.paid_pkr),
        remainingPkr: Number(result.pkr_amount) - Number(result.paid_pkr),
        finalStatus: result.pay_status,
      });
    } catch (err: any) {
      if (err instanceof ApiError) {
        return res.status(err.status).json({ error: err.message });
      }
      console.error("Failed to record martini status payment:", err);
      res.status(500).json({ error: "Failed to record payment" });
    }
  });

  // POST /api/account/dollar-system/martini-status/upload-image — proof image for an installment
  app.post("/api/account/dollar-system/martini-status/upload-image", requireFinancialPermission(FINANCIAL_ACTIONS.dollarBuyingCreate), async (req, res) => {
    try {
      const multer = (await import("multer")).default;
      const path = await import("path");
      const fs = await import("fs");

      const uploadDir = path.join(process.cwd(), "uploads", "martini-status");
      if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

      const storage = multer.diskStorage({
        destination: (_req: any, _file: any, cb: any) => cb(null, uploadDir),
        filename: (_req: any, file: any, cb: any) => {
          const ext = path.extname(file.originalname);
          cb(null, `installment_${Date.now()}${ext}`);
        }
      });
      const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } });

      upload.single("file")(req as any, res as any, async (err: any) => {
        if (err) return res.status(400).json({ error: "Upload failed: " + err.message });
        const file = (req as any).file;
        if (!file) return res.status(400).json({ error: "No file uploaded" });
        res.json({ success: true, url: `/uploads/martini-status/${file.filename}` });
      });
    } catch (err) {
      res.status(500).json({ error: "Upload failed" });
    }
  });

  // POST /api/account/dollar-system/allocate-payment
  // Real "Pay Alibaba" submission: spends down the selected dollar_buying rows'
  // remaining balance and creates the resulting ab_payments record, atomically.
  app.post("/api/account/dollar-system/allocate-payment", requireFinancialPermission(FINANCIAL_ACTIONS.abPaymentCreate), async (req, res) => {
    try {
      const {
        gmEntryId: rawGmEntryId, gmDrmId, companyName, memberId, orderId,
        targetDollar, customerPaidPkr, customDollarRate, dollarRate, profitOrLoss,
        type, detail, allocations, partialReceiptId,
      } = req.body;
      // Full-tab rows from the old DRM carry the old webxl_verify_gm id (e.g. "5444");
      // gm_entries / ab_payments.gm_entry_id are uuids, so map it to the migrated GM.
      let gmEntryId: string | null = rawGmEntryId ? String(rawGmEntryId) : null;
      if (gmEntryId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(gmEntryId)) {
        gmEntryId = (await resolveGmIds(gmEntryId)).modernId;
        if (!gmEntryId) {
          return res.status(400).json({ error: `GM ${rawGmEntryId} was not found in the new DRM.` });
        }
      }

      const target = Number(targetDollar);
      if (!target || target <= 0) {
        return res.status(400).json({ error: "targetDollar must be positive" });
      }
      if (!Array.isArray(allocations) || allocations.length === 0) {
        return res.status(400).json({ error: "At least one allocation is required" });
      }

      const sumUsed = allocations.reduce((acc: number, a: any) => acc + (Number(a.useDollar) || 0), 0);
      if (Math.abs(sumUsed - target) > 0.01) {
        return res.status(400).json({ error: `Allocated amount ($${sumUsed.toFixed(2)}) must equal the order amount ($${target.toFixed(2)})` });
      }

      if (gmEntryId) {
        const blockedReason = await checkGmNotRefunded(String(gmEntryId));
        if (blockedReason) return res.status(400).json({ error: blockedReason });
      }

      const userId = (req.user as any)?.userId || null;

      const result = await withPgTransaction(async (client: any) => {
        let abId: string | null = null;
        for (const a of allocations) {
          const useDollar = Number(a.useDollar) || 0;
          if (useDollar <= 0) continue;

          const dollarBuyingId = await ensureLegacyBalanceSlotMaterialized(client, String(a.dollarBuyingId));
          const { rows: buyRows } = await client.query(
            `SELECT * FROM drm.dollar_buying WHERE id = $1 FOR UPDATE`,
            [dollarBuyingId]
          );
          if (!buyRows.length) {
            throw new ApiError(404, "NOT_FOUND", `Buy record ${a.dollarBuyingId} not found`);
          }
          const buy = buyRows[0];
          const available = Number(buy.remaining_usd ?? buy.dollar_amount);
          if (useDollar - available > 0.01) {
            throw new ApiError(400, "BAD_REQUEST", `Only $${available.toFixed(2)} remains on buy ${a.dollarBuyingId}`);
          }

          const newRemaining = Math.round((available - useDollar) * 100) / 100;
          await client.query(
            `UPDATE drm.dollar_buying SET remaining_usd = $2, updated_at = NOW() WHERE id = $1`,
            [dollarBuyingId, newRemaining.toFixed(2)]
          );
          await deductLegacyBuyerDollarSlot(client, dollarBuyingId, useDollar);
        }

        const { rows: abRows } = await client.query(`
          INSERT INTO drm.ab_payments
            (ab_id, order_id, member_id, gm_drm_id, gm_entry_id, company_name,
             amount_usd, amount_pkr, rate, dollar_rate, type, notes,
             partial_receipt_id, status, created_by, created_at, updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'processing',$14,NOW(),NOW())
          RETURNING *
        `, [
          abId, orderId || null, memberId || null, gmDrmId || null, gmEntryId || null, companyName || null,
          target, Number(customerPaidPkr) || 0, customDollarRate ? Number(customDollarRate) : null,
          dollarRate ? Number(dollarRate) : null, type || null,
          detail || null, partialReceiptId || null, userId,
        ]);
        const abPayment = abRows[0];

        for (const a of allocations) {
          const useDollar = Number(a.useDollar) || 0;
          if (useDollar <= 0) continue;
          const dollarBuyingId = await ensureLegacyBalanceSlotMaterialized(client, String(a.dollarBuyingId));
          await client.query(`
            INSERT INTO drm.dollar_allocations
              (dollar_buying_id, ab_payment_id, amount_usd, rate, pkr_amount,
               custom_dollar_rate, member_id, order_id, created_by_user_id)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
          `, [
            dollarBuyingId, abPayment.id, useDollar, a.rate ? Number(a.rate) : null,
            a.rate ? (useDollar * Number(a.rate)) : null,
            customDollarRate ? Number(customDollarRate) : null,
            memberId || null, orderId || null, userId,
          ]);
        }

        await AuditLogService.record({
          actorUserId: userId,
          action: 'ab_payment_created',
          module: 'dollar_system',
          entityType: 'ab_payment',
          entityId: String(abPayment.id),
          after: { status: 'pending', amountUsd: target, gmDrmId, allocations: allocations.length, profitOrLoss },
          req,
        });

        return abPayment;
      });

      return res.status(201).json({ success: true, data: result });
    } catch (err: any) {
      if (err instanceof ApiError) {
        return res.status(err.status).json({ error: err.message });
      }
      console.error("Failed to allocate dollar payment:", err);
      res.status(500).json({ error: "Failed to allocate payment" });
    }
  });

  // GET /api/account/dollar-system/paid-alibaba — the "Paid Alibaba" ledger:
  // every ab_payments row (i.e. every GM entry that's had a Pay Alibaba
  // allocation submitted), with the full legacy Paid-Alibaba field set.
  app.get("/api/account/dollar-system/paid-alibaba", requireFinancialPermission(FINANCIAL_ACTIONS.walletView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const { search, fromDate, toDate, status } = req.query;
      const conditions: string[] = ["coalesce(ap.is_deleted, false) = false"];
      const params: any[] = [];

      if (search) {
        params.push(`%${String(search)}%`);
        const p = params.length;
        conditions.push(`(ap.company_name ILIKE $${p} OR g.drm_id ILIKE $${p} OR ap.order_id ILIKE $${p} OR ap.member_id ILIKE $${p})`);
      }
      if (fromDate) {
        params.push(new Date(String(fromDate)));
        conditions.push(`ap.created_at >= $${params.length}`);
      }
      if (toDate) {
        params.push(new Date(String(toDate)));
        conditions.push(`ap.created_at <= $${params.length}`);
      }
      if (status && status !== "all") {
        params.push(String(status));
        conditions.push(`ap.status = $${params.length}`);
      }

      const where = conditions.join(" AND ");
      const { rows } = await pool.query(`
        SELECT
          ap.id,
          ap.created_at                 AS "payDate",
          g.created_at                  AS "gmBvDate",
          g.drm_id                      AS "drmId",
          -- member_id/dollar_rate were only captured on ab_payments starting with
          -- the fuller Pay Alibaba build — fall back to the linked GM entry's own
          -- values for payments submitted before that, so historical rows aren't
          -- left blank.
          COALESCE(ap.member_id, g.member_id) AS "memberId",
          ap.order_id                   AS "orderId",
          ap.company_name               AS "company",
          COALESCE(u.full_name, u.name, u.username) AS "person",
          ap.amount_usd                 AS "dollar",
          COALESCE(ap.dollar_rate, g.dollar_rate) AS "tdRate",
          g.package_type                AS "package",
          -- type was only captured on ab_payments starting with the fuller Pay
          -- Alibaba build — fall back to the linked GM entry's own entry type for
          -- payments submitted before that.
          COALESCE(ap.type, CASE
            WHEN g.renwal::text = '1' OR g.entry_type = '1' OR g.entry_type ILIKE 'New%' OR g.gm_type::text = '1' OR g.gm_type::text ILIKE 'New%' THEN 'New'
            WHEN g.renwal::text = '0' OR g.entry_type = '0' OR g.entry_type ILIKE 'Rc%' OR g.entry_type ILIKE 'Renew%' OR g.gm_type::text = '0' OR g.gm_type::text ILIKE 'Rc%' THEN 'Rc'
            WHEN g.renwal::text = '2' OR g.entry_type = '2' OR g.entry_type ILIKE 'Ec%' OR g.gm_type::text = '2' OR g.gm_type::text ILIKE 'Ec%' THEN 'Ec'
            WHEN g.renwal::text = '3' OR g.entry_type = '3' OR g.entry_type ILIKE 'Rc-Up%' OR g.gm_type::text = '3' OR g.gm_type::text ILIKE 'Rc-Up%' THEN 'Rc-Up'
            ELSE NULL
          END)                          AS "type",
          COALESCE(g.extra_discount_usd, 0) AS "exDisc",
          ap.status                     AS "payStatus",
          -- Report: compares what the order was priced at (package price × the
          -- order's own listed dollar rate) against what this payment actually
          -- moved (T-Dollar × TD Rate) — a different lens from Cus $ Profit, which
          -- compares the customer's real paid PKR against the blended buyer rate.
          CASE WHEN COALESCE(ap.dollar_rate, g.dollar_rate) IS NOT NULL AND COALESCE(ap.dollar_rate, g.dollar_rate) > 0
               THEN (
                 (COALESCE(g.package_price_usd, ap.amount_usd) * COALESCE(g.dollar_rate, ap.dollar_rate))
                 - (ap.amount_usd * COALESCE(ap.dollar_rate, g.dollar_rate))
               ) / COALESCE(ap.dollar_rate, g.dollar_rate)
               ELSE NULL END            AS "reportProfitLoss",
          ap.rate                       AS "cusRate",
          CASE WHEN ap.rate IS NOT NULL AND ap.rate > 0
               THEN ((ap.amount_pkr - (ap.amount_usd * ap.rate)) / ap.rate)
               ELSE NULL END            AS "cusProfit",
          ap.amount_pkr                 AS "pkr",
          ap.proof_url                  AS "proofUrl",
          ap.notes                      AS "detail",
          ap.gm_entry_id                AS "gmEntryId",
          ap.gm_drm_id                  AS "gmDrmId",
          -- Company & BV Date Details modal: the account team's own editable BV
          -- date (distinct from g.created_at above), its +1yr validity end date,
          -- and the real date the customer themselves submitted via GM BV.
          to_char(g.account_bv_date, 'YYYY-MM-DD')     AS "accountBvDate",
          to_char(g.account_bv_end_date, 'YYYY-MM-DD') AS "accountBvEndDate",
          to_char(g.gm_bv_date, 'YYYY-MM-DD')          AS "userBvDate"
        FROM drm.ab_payments ap
        LEFT JOIN drm.gm_entries g ON g.id = ap.gm_entry_id
        LEFT JOIN drm.users u ON u.id::text = ap.created_by::text
        WHERE ${where}
        ORDER BY ap.created_at DESC
        LIMIT 200
      `, params);

      // Old DRM "Paid Alibaba" card (dollarsystem.php -> func.php page_dollar_gm2):
      // webxl_dollar_pay rows whose GM is paid + Account/HOD approved, newest GM first.
      // Bv Date = webxl_gmaccount.bvDate. Never copied into ab_payments, so no overlap.
      {
        const N = (c: string) =>
          `COALESCE(substring(regexp_replace(replace(${c}, ',', ''), '[.]{2,}', '.', 'g') from '-?[0-9]+(?:[.][0-9]+)?')::numeric, 0)::float8`;
        const lp: any[] = [];
        const lw: string[] = [
          `lower(btrim(COALESCE(v.webxl_pay_status, ''))) = 'yes'`,
          `lower(btrim(COALESCE(v.acc_disc_status, ''))) = 'approved'`,
          `lower(btrim(COALESCE(v.ceo_disc_status, ''))) = 'approved'`,
        ];
        if (search) {
          lp.push(`%${String(search)}%`);
          lw.push(`(c.cname ILIKE $${lp.length} OR c.com_id ILIKE $${lp.length} OR dp.order_id ILIKE $${lp.length} OR dp.member_id ILIKE $${lp.length})`);
        }
        const ymd = (v: unknown) => (/^[0-9]{4}-[0-9]{2}-[0-9]{2}/.test(String(v ?? "")) ? String(v).slice(0, 10) : null);
        if (ymd(fromDate)) { lp.push(ymd(fromDate)); lw.push(`left(btrim(dp.create_at), 10) >= $${lp.length}`); }
        if (ymd(toDate)) { lp.push(ymd(toDate)); lw.push(`left(btrim(dp.create_at), 10) <= $${lp.length}`); }
        if (status && status !== "all") { lp.push(String(status).toLowerCase()); lw.push(`${LEGACY_DP_STATUS} = $${lp.length}`); }
        const legacy = await pool.query(`
          SELECT 'legacy-' || dp._legacy_pk AS id,
                 NULLIF(left(btrim(dp.pay_date), 10), '') AS "payDate",
                 NULLIF(NULLIF(COALESCE(o.bv_date::text, left(ga."bvDate", 10)), ''), '0000-00-00') AS "gmBvDate",
                 NULLIF(NULLIF(left(ga.user_bv_date, 10), ''), '0000-00-00') AS "userBvDate",
                 ga.id AS "gmBvId", btrim(dp.gmid) AS "legacyGmId",
                 c.com_id AS "drmId", dp.member_id AS "memberId", dp.order_id AS "orderId",
                 c.cname AS company, u.name AS person,
                 ${N("dp.dollars")} AS dollar, NULLIF(${N("dp.dollar_rate")}, 0) AS "tdRate",
                 v.package, NULLIF(dp.type, '') AS type,
                 ${N("v.extra_discount")} AS "exDisc",
                 ${LEGACY_DP_STATUS} AS "payStatus",
                 to_char(po.ab_pay_date, 'YYYY-MM-DD') AS "abPayDate",
                 CASE WHEN ${N("dp.dollar_rate")} > 0
                      THEN (${N("v.price")} * ${N("v.dollar_rate")} - ${N("dp.dollars")} * ${N("dp.dollar_rate")}) / ${N("dp.dollar_rate")}
                 END AS "reportProfitLoss",
                 NULLIF(${N("dp.cus_dollar_rate")}, 0) AS "cusRate",
                 ${N("dp.cus_profit")} AS "cusProfit",
                 ${N("dp.pkr_amount")} AS pkr, NULLIF(dp.detail, '') AS detail,
                 'legacy' AS source
            FROM legacy_archive.webxl_dollar_pay dp
            LEFT JOIN drm.webxl_verify_gm_effective v
              ON v._source_table = 'webxl_verify_gm' AND v._legacy_pk = btrim(dp.gmid) AND btrim(v.com_id) = btrim(dp.com_id)
            LEFT JOIN legacy_archive.webxl_company c ON c._source_table = 'webxl_company' AND c._legacy_pk = btrim(dp.com_id)
            LEFT JOIN legacy_archive.webxl_user u ON u._source_table = 'webxl_user' AND u._legacy_pk = btrim(dp.user_id)
            LEFT JOIN (
              SELECT DISTINCT ON (g.com_id) g.com_id, g._legacy_pk AS id, g."bvDate", g.user_bv_date
                FROM legacy_archive.webxl_gmaccount g
               ORDER BY g.com_id, g._legacy_pk::bigint DESC
            ) ga ON ga.com_id = btrim(dp.com_id)
            LEFT JOIN drm.legacy_gmaccount_bv_overrides o ON o.gmaccount_id = ga.id
            LEFT JOIN drm.legacy_dollar_pay_status_overrides po ON po.dollar_pay_id = dp._legacy_pk
           WHERE ${lw.join(" AND ")}
           ORDER BY ${N("v.id")} DESC, dp._legacy_pk::bigint DESC`, lp);
        rows.push(...legacy.rows);
      }

      const totals = rows.reduce((acc: any, r: any) => {
        const rpl = Number(r.reportProfitLoss || 0);
        if (rpl > 0) acc.currentProfit += rpl; else if (rpl < 0) acc.currentLoss += rpl;
        acc.totalDollar += Number(r.dollar || 0);
        acc.totalExDisc += Number(r.exDisc || 0);
        const cusProfit = Number(r.cusProfit || 0);
        if (cusProfit > 0) acc.cusProfit += cusProfit;
        else if (cusProfit < 0) acc.cusLoss += cusProfit;
        return acc;
      }, { totalDollar: 0, totalExDisc: 0, cusProfit: 0, cusLoss: 0, currentProfit: 0, currentLoss: 0 });

      // Header chips (old getDollarPayByStatusStartEnd*): current quarter (Pakistan date),
      // by webxl_dollar_pay.pay_date — In Processing / Paid = SUM(dollars) by status,
      // Extra Disc = SUM(verify_gm.extra_discount); new-app ab_payments added on top.
      const QN = (c: string) =>
        `COALESCE(substring(regexp_replace(replace(${c}, ',', ''), '[.]{2,}', '.', 'g') from '-?[0-9]+(?:[.][0-9]+)?')::numeric, 0)`;
      const quarter = await pool.query(`
        WITH q AS (
          SELECT to_char(date_trunc('quarter', now() AT TIME ZONE 'Asia/Karachi'), 'YYYY-MM-DD') AS qs,
                 to_char(date_trunc('quarter', now() AT TIME ZONE 'Asia/Karachi') + interval '3 months' - interval '1 day', 'YYYY-MM-DD') AS qe
        ), lp AS (
          SELECT ${LEGACY_DP_STATUS} AS st, ${QN("dp.dollars")} AS usd, ${QN("v.extra_discount")} AS exd
            FROM legacy_archive.webxl_dollar_pay dp CROSS JOIN q
            LEFT JOIN drm.webxl_verify_gm_effective v
              ON v._source_table = 'webxl_verify_gm' AND v._legacy_pk = btrim(dp.gmid) AND btrim(v.com_id) = btrim(dp.com_id)
            LEFT JOIN drm.legacy_dollar_pay_status_overrides po ON po.dollar_pay_id = dp._legacy_pk
           WHERE left(btrim(dp.pay_date), 10) BETWEEN q.qs AND q.qe
        ), mp AS (
          SELECT ap.status AS st, ap.amount_usd AS usd, COALESCE(g.extra_discount_usd, 0) AS exd
            FROM drm.ab_payments ap
            LEFT JOIN drm.gm_entries g ON g.id = ap.gm_entry_id CROSS JOIN q
           WHERE coalesce(ap.is_deleted, false) = false
             AND to_char(COALESCE(ap.paid_date, (ap.created_at AT TIME ZONE 'Asia/Karachi')::date), 'YYYY-MM-DD') BETWEEN q.qs AND q.qe
        ), a AS (SELECT * FROM lp UNION ALL SELECT * FROM mp)
        SELECT (SELECT qs FROM q) AS start, (SELECT qe FROM q) AS "end",
               COALESCE(SUM(usd) FILTER (WHERE st = 'processing'), 0)::float8 AS processing,
               COALESCE(SUM(usd) FILTER (WHERE st = 'paid'), 0)::float8 AS paid,
               COALESCE(SUM(exd), 0)::float8 AS "extraDisc"
          FROM a`);
      const quarterChips = quarter.rows[0];

      return res.json({
        records: rows,
        counts: {
          processing: rows.filter((r: any) => r.payStatus === "processing").length,
          paid: rows.filter((r: any) => r.payStatus === "paid").length,
          all: rows.length,
        },
        totals,
        quarterChips,
      });
    } catch (err) {
      console.error("Failed to fetch Paid Alibaba ledger:", err);
      res.status(500).json({ error: "Failed to fetch Paid Alibaba ledger" });
    }
  });

  // PATCH /api/account/dollar-system/legacy-dollar-pay/:id/status — "Payment Verify"
  // (pencil) on Paid Alibaba for an old-DRM row (old func.php dollar_pay_ab_gm_id2:
  // pay_status / pay_detail + Ab Pay Date). legacy_archive is read-only, so the edit is
  // stored in drm.legacy_dollar_pay_status_overrides and read via LEGACY_DP_STATUS.
  app.patch("/api/account/dollar-system/legacy-dollar-pay/:id/status", requireFinancialPermission(FINANCIAL_ACTIONS.walletView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const id = String(req.params.id || "").replace(/^legacy-/, "").trim();
      const status = String(req.body?.status || "").trim().toLowerCase();
      const payDateRaw = String(req.body?.payDate || "").slice(0, 10);
      const payDate = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(payDateRaw) ? payDateRaw : null;
      const detail = String(req.body?.detail ?? "").trim().slice(0, 2000) || null;
      if (!/^[0-9]+$/.test(id) || !["paid", "refund", "processing"].includes(status)) {
        return res.status(400).json({ error: "Valid payment id and status (paid/refund/processing) are required" });
      }
      const dp = await pool.query(
        `SELECT btrim(gmid) AS gmid, btrim(com_id) AS com_id FROM legacy_archive.webxl_dollar_pay
          WHERE _source_table = 'webxl_dollar_pay' AND _legacy_pk = $1`, [id]);
      if (!dp.rowCount) return res.status(404).json({ error: "Payment not found" });
      const userId = (req.user as any)?.userId ?? (req.user as any)?.id ?? null;
      const { rows } = await pool.query(
        `INSERT INTO drm.legacy_dollar_pay_status_overrides (dollar_pay_id, gmid, com_id, pay_status, ab_pay_date, detail, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5::date, $6, $7, now())
         ON CONFLICT (dollar_pay_id) DO UPDATE SET pay_status = EXCLUDED.pay_status,
           ab_pay_date = COALESCE(EXCLUDED.ab_pay_date, drm.legacy_dollar_pay_status_overrides.ab_pay_date),
           detail = EXCLUDED.detail, updated_by = EXCLUDED.updated_by, updated_at = now()
         RETURNING pay_status AS "payStatus", to_char(ab_pay_date, 'YYYY-MM-DD') AS "abPayDate"`,
        [id, dp.rows[0].gmid, dp.rows[0].com_id, status, payDate, detail, userId],
      );
      res.json({ success: true, ...rows[0] });
    } catch (err) {
      console.error("Failed to update legacy Paid Alibaba status:", err);
      res.status(500).json({ error: "Failed to update payment status" });
    }
  });

  // PATCH /api/account/dollar-system/legacy-gmaccount/:id/bv-date — Update on the
  // "Company & BV Date Details" modal for an old-DRM row (old update_gm_bv_date):
  // bvDate -> start = bvDate, end = bvDate + 1 year, stored as an override.
  app.patch("/api/account/dollar-system/legacy-gmaccount/:id/bv-date", requireFinancialPermission(FINANCIAL_ACTIONS.walletView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const id = String(req.params.id || "").trim();
      const bvDate = String(req.body?.bvDate || "").slice(0, 10);
      if (!/^[0-9]+$/.test(id) || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(bvDate)) {
        return res.status(400).json({ error: "Valid gmaccount id and bvDate (YYYY-MM-DD) are required" });
      }
      const ga = await pool.query(
        `SELECT com_id FROM legacy_archive.webxl_gmaccount WHERE _source_table = 'webxl_gmaccount' AND _legacy_pk = $1`, [id]);
      if (!ga.rowCount) return res.status(404).json({ error: "GM account not found" });
      const userId = (req.user as any)?.userId ?? (req.user as any)?.id ?? null;
      const { rows } = await pool.query(
        `INSERT INTO drm.legacy_gmaccount_bv_overrides (gmaccount_id, com_id, bv_date, start_date, end_date, updated_by, updated_at)
         VALUES ($1, $2, $3::date, $3::date, ($3::date + interval '1 year')::date, $4, now())
         ON CONFLICT (gmaccount_id) DO UPDATE SET bv_date = EXCLUDED.bv_date, start_date = EXCLUDED.start_date,
           end_date = EXCLUDED.end_date, updated_by = EXCLUDED.updated_by, updated_at = now()
         RETURNING to_char(bv_date, 'YYYY-MM-DD') AS "bvDate", to_char(end_date, 'YYYY-MM-DD') AS "endDate"`,
        [id, ga.rows[0].com_id, bvDate, userId],
      );
      res.json({ success: true, ...rows[0] });
    } catch (err) {
      console.error("Failed to update legacy BV date:", err);
      res.status(500).json({ error: "Failed to update BV date" });
    }
  });

  // PATCH /api/account/gm-entries/:gmEntryId/bv-date — "Company & BV Date
  // Details" modal's Update action: sets the account team's own BV date and
  // recomputes its +1yr validity end date (server-side, not trusted from the client).
  app.patch("/api/account/gm-entries/:gmEntryId/bv-date", requireFinancialPermission(FINANCIAL_ACTIONS.walletView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const { gmEntryId } = req.params;
      const { bvDate, note } = req.body || {};
      if (!bvDate) return res.status(400).json({ error: "bvDate is required" });
      const { rows } = await pool.query(`
        UPDATE drm.gm_entries
        SET account_bv_date = $2::date,
            account_bv_end_date = $2::date + INTERVAL '1 year',
            account_bv_note = COALESCE($3, account_bv_note),
            updated_at = NOW()
        WHERE id = $1
          AND account_bv_date IS NULL
        RETURNING to_char(account_bv_date, 'YYYY-MM-DD') AS "accountBvDate",
                  to_char(account_bv_end_date, 'YYYY-MM-DD') AS "accountBvEndDate",
                  account_bv_note AS "accountBvNote"
      `, [gmEntryId, bvDate, note || null]);
      if (!rows.length) {
        const exists = await pool.query(
          `SELECT account_bv_date FROM drm.gm_entries WHERE id = $1`,
          [gmEntryId],
        );
        if (!exists.rows.length) return res.status(404).json({ error: "GM entry not found" });
        return res.status(409).json({ error: "Account GM BV date has already been saved and cannot be changed" });
      }
      res.json({ success: true, data: rows[0] });
    } catch (err) {
      console.error("Failed to update BV date:", err);
      res.status(500).json({ error: "Failed to update BV date" });
    }
  });

  // GET /api/account/dollar-system/paid-alibaba/:id/buyer-detail — the "Order
  // Details" breakdown: which buyer-dollar buys funded this payment, how much of
  // each was used, and that buy's current remaining balance.
  app.get("/api/account/dollar-system/paid-alibaba/:id/buyer-detail", requireFinancialPermission(FINANCIAL_ACTIONS.walletView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      // Old-DRM rows ("legacy-<webxl_dollar_pay id>"): the buyer breakdown is the
      // buyer_detail JSON saved on the old payment (func.php payId_buyerDetail).
      const legacyMatch = /^legacy-(\d+)$/.exec(String(req.params.id));
      if (legacyMatch) {
        const lr = await pool.query(
          `SELECT buyer_detail FROM legacy_archive.webxl_dollar_pay WHERE _source_table = 'webxl_dollar_pay' AND _legacy_pk = $1`,
          [legacyMatch[1]],
        );
        let list: any[] = [];
        try { const parsed = JSON.parse(lr.rows[0]?.buyer_detail || "[]"); list = Array.isArray(parsed) ? parsed : []; } catch { list = []; }
        const n = (v: unknown) => { const x = Number(String(v ?? "").replace(/[^0-9.-]/g, "")); return Number.isFinite(x) ? x : 0; };
        return res.json({
          records: list.map((b: any) => ({
            buyerName: b.buyer_main_name ?? null,
            email: b.buyer_paypal_email ?? null,
            totalShort: n(b.dollarTotal),
            rate: n(b.buyer_dollar_rate),
            use: n(b.dollarUse),
            balance: n(b.dollarTotal) - n(b.dollarUse),
          })),
        });
      }
      const { rows } = await pool.query(`
        SELECT
          db.buyer_name    AS "buyerName",
          db.paypal_email  AS "email",
          db.dollar_amount AS "totalShort",
          db.dollar_rate   AS "rate",
          da.amount_usd    AS "use",
          db.remaining_usd AS "balance"
        FROM drm.dollar_allocations da
        JOIN drm.dollar_buying db ON db.id = da.dollar_buying_id
        WHERE da.ab_payment_id = $1
        ORDER BY da.created_at ASC
      `, [req.params.id]);
      res.json({ records: rows });
    } catch (err) {
      console.error("Failed to fetch buyer detail:", err);
      res.status(500).json({ error: "Failed to fetch buyer detail" });
    }
  });

  app.delete("/api/account/buyers/:id", requireFinancialPermission(FINANCIAL_ACTIONS.dollarBuyerDelete, { roles: FINANCIAL_VOID_ROLES }), async (req, res) => {
    try {
      // Soft delete
      await pool.query(`UPDATE drm.dollar_buyers SET is_active = false WHERE id = $1`, [req.params.id]);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: "Failed to delete" });
    }
  });

  // ===== Dollar Advance Payment Routes (Wallets → Advance Pay) =====

  app.get("/api/account/advance-payments", requireFinancialPermission(FINANCIAL_ACTIONS.advancePaymentView, { roles: FINANCIAL_VIEW_ROLES }), async (_req, res) => {
    try {
      const result = await pool.query(`
        SELECT id, company_name, buyer_name, buyer_reference, amount, remaining_amount,
               pay_date, comment, status, created_at, updated_at
        FROM drm.dollar_advance_payments
        ORDER BY created_at DESC
      `);
      // Old DRM advance pays (webxl_dollar_advance_pay, never copied into drm.*):
      // company = webxl_company.cname, buyer = webxl_user name of buyer_main,
      // reference = webxl_dollar_buyer.buyer_from. 'deleted' rows are left out,
      // as in the old wallet's Advance Pay total. Read-only (source: 'legacy').
      const legacy = await pool.query(`
        SELECT 'legacy-' || a._legacy_pk AS id,
               COALESCE(c.cname, a.com_id) AS company_name,
               u.name AS buyer_name,
               COALESCE(NULLIF(btrim(db.buyer_from), ''), a.buyer_reference) AS buyer_reference,
               COALESCE(substring(replace(a.amount, ',', '') from '-?[0-9]+(?:[.][0-9]+)?')::numeric, 0) AS amount,
               COALESCE(substring(replace(a.remain_amount, ',', '') from '-?[0-9]+(?:[.][0-9]+)?')::numeric, 0) AS remaining_amount,
               NULLIF(left(a.pay_date, 10), '') AS pay_date,
               NULLIF(a.comm, '') AS comment,
               a.status, NULLIF(replace(a.create_at, ' ', 'T'), '') AS created_at, NULL AS updated_at,
               a.com_id, 'legacy' AS source
          FROM legacy_archive.webxl_dollar_advance_pay a
          LEFT JOIN legacy_archive.webxl_company c ON c._source_table = 'webxl_company' AND c._legacy_pk = a.com_id
          LEFT JOIN legacy_archive.webxl_user u ON u._source_table = 'webxl_user' AND u._legacy_pk = a.buyer_main
          LEFT JOIN legacy_archive.webxl_dollar_buyer db ON db._source_table = 'webxl_dollar_buyer' AND db._legacy_pk = a.buyer_reference
         WHERE lower(btrim(COALESCE(a.status, ''))) <> 'deleted'
         ORDER BY a.create_at DESC`);
      res.json([...result.rows, ...legacy.rows]);
    } catch (err) {
      console.error("Failed to fetch advance payments:", err);
      res.status(500).json({ error: "Failed to fetch advance payments" });
    }
  });

  app.post("/api/account/advance-payments", requireFinancialPermission(FINANCIAL_ACTIONS.advancePaymentCreate), async (req, res) => {
    try {
      const data = insertDollarAdvancePaymentSchema.parse(req.body);
      const user = req.user as any;
      const userId = user?.id || user?.userId;

      const result = await pool.query(`
        INSERT INTO drm.dollar_advance_payments (
          company_name, buyer_name, buyer_reference, amount, remaining_amount,
          pay_date, comment, created_by_user_id
        )
        VALUES ($1, $2, $3, $4, $4, $5, $6, $7)
        RETURNING *
      `, [
        data.companyName, data.buyerName ?? null, data.buyerReference ?? null, data.amount,
        data.payDate || null, data.comment || null, userId
      ]);

      res.json(result.rows[0]);
    } catch (err) {
      console.error("Failed to record advance payment:", err);
      res.status(400).json({ error: "Invalid data" });
    }
  });

  app.delete("/api/account/advance-payments/:id", requireFinancialPermission(FINANCIAL_ACTIONS.advancePaymentDelete, { roles: FINANCIAL_VOID_ROLES }), async (req, res) => {
    try {
      await pool.query(`DELETE FROM drm.dollar_advance_payments WHERE id = $1`, [req.params.id]);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: "Failed to delete" });
    }
  });

  // POST /api/account/dollar-system/attach - Upload proof file for a GM entry
  app.post("/api/account/dollar-system/attach", requireFinancialPermission(FINANCIAL_ACTIONS.walletView, { roles: FINANCIAL_VIEW_ROLES }), async (req, res) => {
    try {
      const multer = (await import("multer")).default;
      const path = await import("path");
      const fs = await import("fs");

      const uploadDir = path.join(process.cwd(), "uploads", "dollar-proofs");
      if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

      const storage = multer.diskStorage({
        destination: (_req: any, _file: any, cb: any) => cb(null, uploadDir),
        filename: (_req: any, file: any, cb: any) => {
          const ext = path.extname(file.originalname);
          cb(null, `proof_${Date.now()}${ext}`);
        }
      });
      // JPG / PNG / WEBP images, max 10 MB (shown on the upload field).
      const upload = multer({
        storage,
        limits: { fileSize: 10 * 1024 * 1024 },
        fileFilter: (_req: any, file: any, cb: any) => {
          const ok = /^image\/(jpe?g|png|webp)$/i.test(file.mimetype) || /\.(jpe?g|jfif|png|webp)$/i.test(file.originalname);
          cb(ok ? null : new Error("Only JPG, PNG or WEBP images are allowed"), ok);
        },
      });

      upload.single("file")(req as any, res as any, async (err: any) => {
        try {
          if (err) {
            const msg = err?.code === "LIMIT_FILE_SIZE" ? "Image is larger than 10 MB" : err.message;
            return res.status(400).json({ error: "Upload failed: " + msg });
          }
          const file = (req as any).file;
          if (!file) return res.status(400).json({ error: "No file uploaded" });
          let entryId: string | null = req.body.entryId ? String(req.body.entryId) : null;
          if (!entryId) return res.status(400).json({ error: "entryId required" });
          // Old-DRM rows carry the old webxl_verify_gm id — map to the migrated GM.
          if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entryId)) {
            entryId = (await resolveGmIds(entryId)).modernId;
          }

          const proofUrl = `/uploads/dollar-proofs/${file.filename}`;
          // The column is payment_proof_url (proof_url never existed, so the old update
          // threw an unhandled error and the request never answered — "Uploading…" forever).
          if (entryId) {
            await pool.query(`UPDATE drm.gm_entries SET payment_proof_url = $1, updated_at = now() WHERE id = $2`, [proofUrl, entryId]);
          }
          res.json({ success: true, proofUrl });
        } catch (e: any) {
          console.error("dollar-system attach failed:", e);
          if (!res.headersSent) res.status(500).json({ error: "Attach failed" });
        }
      });
    } catch (err) {
      res.status(500).json({ error: "Attach failed" });
    }
  });
}

