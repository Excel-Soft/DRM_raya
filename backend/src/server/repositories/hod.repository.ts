import { pool } from "../db";
import { fetchHodLegacyProjectDeadlines } from "../services/hod-dashboard-legacy.service";
import { NotificationService } from "../services/notification-service";
import { notifyUserIds } from "../utils/action-notify";
import { pkMidnight } from "../utils/pk-time";
import { WORKFLOW_ENTITY_TYPES } from "../../shared/gm-sales-constants";
import { generateInvoicesAfterFinalGmApproval } from "../services/gm-invoice-generation.service";

// Bell notification to whoever submitted an item that the HOD approved/rejected from the
// generic HOD inbox. Fire-and-forget; never throws. `uid`/`uid2` columns are the recipients,
// `label` describes the item in the message.
const HOD_INBOX_SUBMITTER: Record<string, { sql: string; noun: string; module: string; entityType: string; targetUrl: string }> = {
  project_approvals: {
    sql: `select pa.requested_by::text as uid, coalesce(nullif(trim(p.name), ''), 'project') as label
            from drm.project_approvals pa left join drm.projects p on p.id = pa.project_id
           where pa.id::text = $1::text`,
    noun: "project approval request", module: "projects", entityType: "project_approval", targetUrl: "/sales/dashboard",
  },
  "drm.leave_requests": {
    sql: `select user_id::text as uid, coalesce(leave_type::text, 'leave') as label from drm.leave_requests where id::text = $1::text`,
    noun: "leave request", module: "leave", entityType: "leave_request", targetUrl: "/hr/leave-request",
  },
  "drm.loan_requests": {
    sql: `select user_id::text as uid, 'PKR ' || coalesce(amount, 0)::text as label from drm.loan_requests where id::text = $1::text`,
    noun: "loan request", module: "loan", entityType: "loan_request", targetUrl: "/sales/dashboard",
  },
  "drm.overtime_records": {
    sql: `select user_id::text as uid, '' as label from drm.overtime_records where id::text = $1::text`,
    noun: "overtime request", module: "overtime", entityType: "overtime_record", targetUrl: "/sales/dashboard",
  },
  gm_entries: {
    sql: `select coalesce(
             case when g.sales_person_id::text ~* '^[0-9a-f]{8}-' then g.sales_person_id::text end,
             case when g.created_by::text ~* '^[0-9a-f]{8}-' then g.created_by::text end,
             c.owner_user_id::text) as uid,
           coalesce(nullif(trim(g.company_name), ''), 'Unknown') as label
           from drm.gm_entries g left join drm.customers c on c.id = g.customer_id
          where g.id::text = $1::text`,
    noun: "GM entry", module: "gm", entityType: "gm_entry", targetUrl: "/sales/dashboard",
  },
  invoices: {
    sql: `select created_by_user_id::text as uid, coalesce(invoice_number, '') as label from drm.invoices where id::text = $1::text`,
    noun: "invoice", module: "invoice", entityType: "invoice", targetUrl: "/sales/dashboard",
  },
  product_posting_invoices: {
    sql: `select sales_exec_id::text as uid,
                 coalesce(nullif(trim(project_name), ''), 'Product Posting Invoice') || ' - ' || coalesce(company_name, '') as label
            from drm.product_posting_invoices where id::text = $1::text`,
    noun: "invoice", module: "invoice-workflow", entityType: WORKFLOW_ENTITY_TYPES.INVOICE, targetUrl: "/pms/approvals",
  },
  quotations: {
    sql: `select created_by::text as uid, coalesce('#' || quotation_no::text, '') as label from drm.quotations where id::text = $1::text`,
    noun: "quotation", module: "quotation", entityType: "quotation", targetUrl: "/sales/dashboard",
  },
};

function notifyHodInboxSubmitter(
  source: string,
  id: string,
  actorId: string,
  approved: boolean,
  reason?: string,
  nextStep?: string,
): void {
  const cfg = HOD_INBOX_SUBMITTER[source];
  if (!cfg) return;
  void (async () => {
    try {
      const { rows } = await pool.query(cfg.sql, [String(id)]);
      const label = String(rows[0]?.label || "").trim();
      const what = `Your ${cfg.noun}${label ? ` (${label})` : ""}`;
      const message = approved
        ? `${what} was approved by HOD.${nextStep ? ` ${nextStep}` : ""}`
        : `${what} was rejected by HOD.${reason ? ` Reason: ${reason}` : ""}`;
      await notifyUserIds(rows.map((r: any) => r.uid), {
        actorId,
        message,
        type: approved ? "SUCCESS" : "WARNING",
        module: cfg.module,
        entityType: cfg.entityType,
        entityId: String(id),
        targetUrl: cfg.targetUrl,
      });
    } catch (e) {
      console.error("[HOD REPOSITORY] notifyHodInboxSubmitter failed:", (e as Error)?.message || e);
    }
  })();
}


export type HodSummary = {
  totalProjects: number;
  pendingApprovals: number;
  teamMembers: number;
  totalRevenue: number;
};

export type ApprovalRecord = {
  id: string;
  type: string;
  amount?: string;
  referenceId: string | null;
  submittedBy: string | null;
  submittedById?: string | null;
  submittedByName: string | null;
  createdAt: Date;
  companyName?: string | null;
  status: string;
  source: string;
  paymentProofUrl?: string | null;
  items?: string | null;
  customerEmail?: string | null;
  customerPhone?: string | null;
  customerAddress?: string | null;
  invoiceType?: string | null;
  /** True when product_posting_invoices.auto_generated (GM default Listing/Minisite). */
  autoGenerated?: boolean | null;
  dollarRate?: number | string | null;
  discountType?: string | null;
  discountValue?: number | string | null;
  pkrTotal?: number | string | null;
};



const pendingApprovalsUnion = `
  with pending as (
    select 'Leave'::text as type,
           id::text as id,
           id::text as "referenceId",
           user_id::text as "submittedById",
           created_at as "createdAt",
           status::text as status,
           'drm.leave_requests'::text as source,
           NULL::text as "companyName",
           NULL::text as "drmId",
           NULL::numeric as "orderDollar",
           NULL::text as "memberId",
           NULL::text as "packageName",
           NULL::text as "paymentProofUrl",
           NULL::text as "items",
           NULL::text as "customerEmail",
           NULL::text as "customerPhone",
           NULL::text as "customerAddress",
           NULL::text as "invoiceType",
           false::boolean as "autoGenerated",
           NULL::numeric as "dollarRate",
           NULL::text as "discountType",
           NULL::numeric as "discountValue",
           NULL::numeric as "pkrTotal"
    from drm.leave_requests
    where LOWER(status::text) = 'pending'
    union all
    select 'Loan'::text as type,
           id::text as id,
           id::text as "referenceId",
           user_id::text as "submittedById",
           created_at as "createdAt",
           status::text as status,
           'drm.loan_requests'::text as source,
           NULL::text as "companyName",
           NULL::text as "drmId",
           NULL::numeric as "orderDollar",
           NULL::text as "memberId",
           NULL::text as "packageName",
           NULL::text as "paymentProofUrl",
           NULL::text as "items",
           NULL::text as "customerEmail",
           NULL::text as "customerPhone",
           NULL::text as "customerAddress",
           NULL::text as "invoiceType",
           false::boolean as "autoGenerated",
           NULL::numeric as "dollarRate",
           NULL::text as "discountType",
           NULL::numeric as "discountValue",
           NULL::numeric as "pkrTotal"
    from drm.loan_requests
    where LOWER(status::text) = 'pending'
    union all
    select 'Overtime'::text as type,
           id::text as id,
           id::text as "referenceId",
           user_id::text as "submittedById",
           created_at as "createdAt",
           status::text as status,
           'drm.overtime_records'::text as source,
           NULL::text as "companyName",
           NULL::text as "drmId",
           NULL::numeric as "orderDollar",
           NULL::text as "memberId",
           NULL::text as "packageName",
           NULL::text as "paymentProofUrl",
           NULL::text as "items",
           NULL::text as "customerEmail",
           NULL::text as "customerPhone",
           NULL::text as "customerAddress",
           NULL::text as "invoiceType",
           false::boolean as "autoGenerated",
           NULL::numeric as "dollarRate",
           NULL::text as "discountType",
           NULL::numeric as "discountValue",
           NULL::numeric as "pkrTotal"
    from drm.overtime_records
    where LOWER(status::text) = 'pending'
    union all
    select 'GM Entry'::text as type,
           g.id::text as id,
           g.id::text as "referenceId",
           g.created_by::text as "submittedById",
           g.created_at as "createdAt",
           COALESCE(g.approval_status, 'Pending')::text as status,
           'gm_entries'::text as source,
           COALESCE(c.company_name, g.company_name)::text as "companyName",
           COALESCE(g.drm_id, c.drm_id)::text as "drmId",
           g.amount_usd::numeric as "orderDollar",
           g.member_id::text as "memberId",
           g.package_type::text as "packageName",
           g.payment_proof_url::text as "paymentProofUrl",
           NULL::text as "items",
           c.email::text as "customerEmail",
           c.phone::text as "customerPhone",
           c.address::text as "customerAddress",
           NULL::text as "invoiceType",
           false::boolean as "autoGenerated",
           g.dollar_rate::numeric as "dollarRate",
           NULL::text as "discountType",
           NULL::numeric as "discountValue",
           NULL::numeric as "pkrTotal"
    from drm.gm_entries g
    left join drm.customers c on c.id = g.customer_id
    where g.approval_status IS NULL OR LOWER(g.approval_status) IN ('pending', 'pending_hod')
    union all
    select 'Invoice'::text as type,
           i.id::text as id,
           i.id::text as "referenceId",
           i.created_by_user_id::text as "submittedById",
           i.created_at as "createdAt",
           i.status::text as status,
           'invoices'::text as source,
           COALESCE((SELECT COALESCE(NULLIF(company_name, ''), NULLIF(account_name, '')) FROM drm.customers WHERE id = i.customer_id), i.customer_name)::text as "companyName",
           NULL::text as "drmId",
           COALESCE(i.subtotal, i.total)::numeric as "orderDollar",
           i.invoice_number::text as "memberId",
           NULL::text as "packageName",
           NULL::text as "paymentProofUrl",
           i.items::text as "items",
           COALESCE(i.customer_email, c.email)::text as "customerEmail",
           c.phone::text as "customerPhone",
           COALESCE(i.customer_address, c.address)::text as "customerAddress",
           NULL::text as "invoiceType",
           false::boolean as "autoGenerated",
           COALESCE(i.dollar_rate, q.dollar_rate)::numeric as "dollarRate",
           COALESCE(q.discount_type, 'None')::text as "discountType",
           COALESCE(q.discount_value, 0)::numeric as "discountValue",
           q.pkr_total::numeric as "pkrTotal"
    from drm.invoices i
    left join drm.customers c on c.id = i.customer_id
    left join drm.quotations q on q.id = i.quotation_id
    where LOWER(i.status::text) IN ('pending', 'waiting')
    union all
    select 'Invoice'::text as type,
           pp.id::text as id,
           pp.id::text as "referenceId",
           pp.sales_exec_id::text as "submittedById",
           pp.created_at as "createdAt",
           pp.status::text as status,
           'product_posting_invoices'::text as source,
           COALESCE((COALESCE(pp.company_name, 'N/A') || ' (' || COALESCE(pp.project_name, 'N/A') || ')'), 'N/A')::text as "companyName",
           NULL::text as "drmId",
           pp.amount::numeric as "orderDollar",
           pp.project_name::text as "memberId",
           NULL::text as "packageName",
           NULL::text as "paymentProofUrl",
           NULL::text as "items",
           c.email::text as "customerEmail",
           c.phone::text as "customerPhone",
           c.address::text as "customerAddress",
           pp.invoice_type::text as "invoiceType",
           COALESCE(pp.auto_generated, false) as "autoGenerated",
           NULL::numeric as "dollarRate",
           NULL::text as "discountType",
           NULL::numeric as "discountValue",
           NULL::numeric as "pkrTotal"
    from drm.product_posting_invoices pp
    left join drm.customers c on c.id = pp.customer_id
    where LOWER(pp.status::text) IN ('pending_hod', 'pending')
    union all
    select 'Quotation'::text as type,
           id::text as id,
           id::text as "referenceId",
           created_by::text as "submittedById",
           created_at as "createdAt",
           save_status::text as status,
           'quotations'::text as source,
           company::text as "companyName",
           NULL::text as "drmId",
           grand_total::numeric as "orderDollar",
           NULL::text as "memberId",
           NULL::text as "packageName",
           NULL::text as "paymentProofUrl",
           NULL::text as "items",
           email::text as "customerEmail",
           contact::text as "customerPhone",
           NULL::text as "customerAddress",
           NULL::text as "invoiceType",
           false::boolean as "autoGenerated",
           dollar_rate::numeric as "dollarRate",
           discount_type::text as "discountType",
           discount_value::numeric as "discountValue",
           pkr_total::numeric as "pkrTotal"
    from drm.quotations
    where LOWER(save_status::text) = 'pending_hod'
  )
  select p.*,
         u.full_name as "submittedByName"
  from pending p
  left join drm.users u on u.id::text = p."submittedById"
`;

// Matches the TD/WC/MC/QC/YC (Today/Week/Month/Quarter/Year Cumulative) convention
// used elsewhere in the app (see sales-routes.ts getDateRangeForPeriod). The HOD
// dashboard's "Top Selling" dropdown labels its today option "LD" instead of "TD".
export function getDateFromForPeriod(period?: string): Date | null {
  const now = new Date();
  switch ((period ?? "").toUpperCase()) {
    case "LD":
    case "TD": {
      // Start of today in Pakistan (server runs on Europe/Berlin).
      return pkMidnight();
    }
    case "WK":
    case "WC":
      return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    case "MH":
    case "MC":
    case "MONTH":
      return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    case "QC":
      return new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    case "YC":
      return new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
    default:
      return null;
  }
};

export class HodRepository {
  async getSummary(period?: string): Promise<HodSummary> {
    try {
      const dateFrom = getDateFromForPeriod(period);

      const [totalProjectsRes, pendingApprovalsRes, teamMembersRes, revenueRes] = await Promise.all([
        dateFrom
          ? pool.query(
              `select count(*)::int as count
               from drm.gm_entries
               where created_at >= $1`,
              [dateFrom],
            )
          : pool.query(
              `select count(*)::int as count
               from drm.gm_entries`,
            ),
        dateFrom
          ? pool.query(
              `select count(*)::int as count from (
                 ${pendingApprovalsUnion}
               ) as p
               where p."createdAt" >= $1`,
              [dateFrom],
            )
          : pool.query(
              `select count(*)::int as count from (
                 ${pendingApprovalsUnion}
               ) as p`,
            ),
        pool.query(`select count(*)::int as count from drm.users`),
        dateFrom
          ? pool.query(
              `select coalesce(sum(CAST(amount_pkr as numeric)), 0)::float as amount
               from drm.gm_entries
               where created_at >= $1`,
              [dateFrom],
            )
          : pool.query(
              `select coalesce(sum(CAST(amount_pkr as numeric)), 0)::float as amount
               from drm.gm_entries`,
            ),
      ]);

      const result = {
        totalProjects: totalProjectsRes.rows[0]?.count ?? 0,
        pendingApprovals: pendingApprovalsRes.rows[0]?.count ?? 0,
        teamMembers: teamMembersRes.rows[0]?.count ?? 0,
        totalRevenue: revenueRes.rows[0]?.amount ?? 0,
      };
      console.log("[HOD REPOSITORY] getSummary result:", { period, ...result });
      return result;
    } catch (error) {
      console.error("[HOD] getSummary failed", { error, period });
      throw error;
    }
  }

  async getPendingApprovals(page: number, limit: number, type?: string, search?: string): Promise<{ items: ApprovalRecord[]; total: number }> {
    const offset = (page - 1) * limit;

    try {
      const listParams: any[] = [limit, offset];
      const countParams: any[] = [];
      let listTypeFilter = '';
      let countTypeFilter = '';
      
      if (type) {
        listTypeFilter = `WHERE p.type = $3`;
        listParams.push(type);
        
        countTypeFilter = `WHERE p.type = $1`;
        countParams.push(type);
      }

      if (search) {
        const searchFilter = `(p."companyName" ILIKE $${listParams.length + 1} OR p."memberId" ILIKE $${listParams.length + 1})`;
        listTypeFilter = listTypeFilter ? `${listTypeFilter} AND ${searchFilter}` : `WHERE ${searchFilter}`;
        listParams.push(`%${search}%`);

        const countSearchFilter = `(p."companyName" ILIKE $${countParams.length + 1} OR p."memberId" ILIKE $${countParams.length + 1})`;
        countTypeFilter = countTypeFilter ? `${countTypeFilter} AND ${countSearchFilter}` : `WHERE ${countSearchFilter}`;
        countParams.push(`%${search}%`);
      }

      const listPromise = pool.query<ApprovalRecord>(
        `SELECT * FROM (${pendingApprovalsUnion}) as p
         ${listTypeFilter}
         order by "createdAt" desc
         limit $1 offset $2`,
        listParams,
      );

      const totalPromise = pool.query<{ count: number }>(
        `select count(*)::int as count from (${pendingApprovalsUnion}) as p ${countTypeFilter}`,
        countParams
      );

      const [list, total] = await Promise.all([listPromise, totalPromise]);

      console.log("[HOD REPOSITORY] getPendingApprovals result:", { itemsCount: list.rows.length, total: total.rows[0]?.count });
      return {
        items: await this.withSourceAndCompanyType(list.rows),
        total: total.rows[0]?.count ?? 0,
      };
    } catch (error) {
      console.error("[HOD] getPendingApprovals failed", { error, page, limit });
      throw error;
    }
  }

  /**
   * Invoice rows: whether the invoice came from a GM (auto Minisite / Listing Page) or is a
   * service invoice, and the company type — NC (new), RC (renewal) or EC (expired). A GM
   * invoice takes its GM's own type; otherwise NC = no GM yet, RC = last GM within a year,
   * EC = last GM older than a year.
   */
  private async withSourceAndCompanyType(rows: ApprovalRecord[]): Promise<ApprovalRecord[]> {
    const ids = rows
      .filter((r: any) => r.source === "invoices" || r.source === "product_posting_invoices")
      .map((r: any) => String(r.id));
    if (!ids.length) return rows;
    try {
      const custRule = (col: string) => `(select case when max(g2.created_at) is null then 'NC'
                       when max(g2.created_at) >= now() - interval '1 year' then 'RC' else 'EC' end
                  from drm.gm_entries g2
                 where g2.customer_id::text = ${col}::text and coalesce(g2.is_deleted, false) = false
                   and coalesce(g2.approval_status, '') not ilike '%reject%')`;
      const res = await pool.query(
        `select pp.id::text as id,
                case when pp.gm_id is not null then 'GM' else 'Service' end as source_kind,
                coalesce(
                  case when g.id is null then null
                       when g.entry_type in ('1') or g.entry_type ilike 'new%' or g.renwal::text = '1' then 'NC'
                       when g.entry_type in ('0', '3') or g.entry_type ilike 'rc%' or g.entry_type ilike 'renew%' or g.renwal::text in ('0', '3') then 'RC'
                       when g.entry_type in ('2') or g.entry_type ilike 'ec%' or g.entry_type ilike 'expir%' or g.renwal::text = '2' then 'EC'
                  end,
                  ${custRule("pp.customer_id")}) as company_type
           from drm.product_posting_invoices pp
           left join drm.gm_entries g on g.id::text = pp.gm_id::text
          where pp.id::text = any($1::text[])
         union all
         select i.id::text, 'Service', ${custRule("i.customer_id")}
           from drm.invoices i
          where i.id::text = any($1::text[])`,
        [ids],
      );
      const byId = new Map(res.rows.map((x: any) => [String(x.id), x]));
      return rows.map((r: any) => {
        const x: any = byId.get(String(r.id));
        return x ? { ...r, sourceKind: x.source_kind, companyType: x.company_type } : r;
      });
    } catch (e) {
      console.error("[HOD] source/company type lookup failed (non-fatal)", e);
      return rows;
    }
  }

  async approveApproval(id: string, approverId: string): Promise<ApprovalRecord | null> {
    console.log(`[HOD REPOSITORY] approveApproval start for ID: ${id} by Approver: ${approverId}`);
    const target = await this.findPendingById(id);
    console.log(`[HOD REPOSITORY] approveApproval findPendingById result:`, target);

    if (!target) return null;

    console.log("[HOD REPOSITORY] approving source:", target.source);
    let finalStatus = "Approved";

    switch (target.source) {
      case "project_approvals":
        await pool.query(
          `update drm.project_approvals
           set status = 'Approved', approver_user_id = $2, approved_at = now(), updated_at = now()
           where id = $1 and status = 'Pending'`,
          [id, approverId],
        );
        break;
      case "drm.leave_requests":
        await pool.query(
          `update drm.leave_requests
           set status = 'Approved', approved_by = $2, updated_at = now()
           where id = $1 and status = 'Pending'`,
          [id, approverId],
        );
        break;
      case "drm.loan_requests":
        // 'Approved' is not a valid drm.loan_status enum value (the real
        // states are Pending/ManagerApproved/HODApproved/Rejected/Completed)
        // — approving from this generic inbox goes straight to HODApproved,
        // filling in the manager-approval fields with the same approver so
        // the audit trail stays sensible for a combined single-step approval.
        await pool.query(
          `update drm.loan_requests
           set status = 'HODApproved',
               manager_approved_by_user_id = coalesce(manager_approved_by_user_id, $2),
               manager_approved_at = coalesce(manager_approved_at, now()),
               hod_approved_by_user_id = $2, hod_approved_at = now(), updated_at = now()
           where id = $1 and status = 'Pending'`,
          [id, approverId],
        );
        break;
      case "drm.overtime_records":
        await pool.query(
          `update drm.overtime_records
           set status = 'Approved', approved_by = $2, updated_at = now()
           where id = $1 and status = 'Pending'`,
          [id, approverId],
        );
        break;
      case "gm_entries":
        await pool.query(
          `update drm.gm_entries
           set approval_status = 'pending_managers', hod_status = 'Approved', hod_approved_by = $2, hod_approved_at = now(), account_manager_status = 'pending', sales_manager_status = 'pending', updated_at = now()
           where id = $1 and (approval_status IS NULL OR approval_status = 'Pending' OR approval_status = 'pending_hod')`,
          [id, approverId],
        );
        finalStatus = "pending_managers";
        // Always generate 3 invoices on HOD approval of a GM entry (best-effort)
        try {
          const invResult = await generateInvoicesAfterFinalGmApproval(id, approverId);
          console.log(`[HOD REPOSITORY] Invoice generation for GM ${id}:`, invResult);
        } catch (invErr) {
          console.error(`[HOD REPOSITORY] Invoice generation failed for GM ${id} (non-fatal):`, invErr);
        }
        break;
      case "invoices":
        await pool.query(
          `update drm.invoices
           set status = 'Sent', updated_at = now()
           where id = $1 and status = 'Pending'`,
          [id],
        );
        finalStatus = "Sent";
        break;
      case "product_posting_invoices": {
        const invRes = await pool.query(
          `update drm.product_posting_invoices
             set status = 'PENDING_ACCOUNT', updated_at = now()
             where id = $1 and status::text IN ('PENDING_HOD', 'Pending', 'pending_hod')
             RETURNING sales_exec_id, company_name, project_name`,
          [id],
        );
        finalStatus = "PENDING_ACCOUNT";

        // Notify Sales Executive that HOD has approved their invoice.
        // Fixed 2026-07-22 (D-018): tagged with entityType/entityId so the
        // Account-Manager approval stage can find and supersede this exact
        // notification instead of leaving it to sit stale once the invoice
        // moves past this stage -- see docs/completion/DECISION_LOG.md D-018.
        const inv = invRes.rows[0];
        if (inv?.sales_exec_id) {
          try {
            await NotificationService.createNotification({
              userId: String(inv.sales_exec_id),
              message: `Your '${inv.project_name || 'Product Posting Invoice'}' for '${inv.company_name || 'your company'}' has been approved by the HOD and is now pending Account Manager review.`,
              type: "SUCCESS",
              targetUrl: "/pms/approvals",
              module: "invoice-workflow",
              entityType: WORKFLOW_ENTITY_TYPES.INVOICE,
              entityId: String(id),
            });
            console.log(`[HOD] Notified sales exec ${inv.sales_exec_id} - product posting invoice approved`);
          } catch (notifErr) {
            console.error("[HOD] Failed to notify sales exec for product posting invoice:", notifErr);
          }
        }
        break;
      }

      case "quotations":
        await pool.query(
          `update drm.quotations
           set save_status = 'pending_account_manager',
               hod_status = 'approved', hod_reviewed_by = $2, hod_reviewed_at = now(), updated_at = now()
           where id = $1 and save_status = 'pending_hod'
             and (hod_status is null or lower(hod_status) = 'pending')`,
          [id, approverId],
        );
        finalStatus = "pending_account_manager";
        break;
      default:
        console.log("[HOD REPOSITORY] unknown source:", target.source);
        return null;
    }

    // product_posting_invoices already notifies the sales exec above.
    if (target.source !== "product_posting_invoices") {
      const nextStep =
        target.source === "gm_entries" ? "It is now pending Account Manager / Sales Manager review."
        : target.source === "quotations" ? "It is now pending Account Manager review."
        : undefined;
      notifyHodInboxSubmitter(target.source, id, approverId, true, undefined, nextStep);
    }

    return { ...target, status: finalStatus };

  }

  async rejectApproval(id: string, approverId: string, reason?: string): Promise<ApprovalRecord | null> {
    const target = await this.findPendingById(id);
    if (!target) return null;

    switch (target.source) {
      case "project_approvals":
        await pool.query(
          `update drm.project_approvals
           set status = 'Rejected', approver_user_id = $2, rejection_reason = coalesce($3, rejection_reason), updated_at = now()
           where id = $1 and status = 'Pending'`,
          [id, approverId, reason ?? null],
        );
        break;
      case "drm.leave_requests":
        await pool.query(
          `update drm.leave_requests
           set status = 'Rejected', approved_by = $2, reason = coalesce($3, reason), updated_at = now()
           where id = $1 and status = 'Pending'`,
          [id, approverId, reason ?? null],
        );
        break;
      case "drm.loan_requests":
        await pool.query(
          `update drm.loan_requests
           set status = 'Rejected', hod_approved_by_user_id = $2, rejection_reason = coalesce($3, rejection_reason), updated_at = now()
           where id = $1 and status = 'Pending'`,
          [id, approverId, reason ?? null],
        );
        break;
      case "drm.overtime_records":
        await pool.query(
          `update drm.overtime_records
           set status = 'Rejected', approved_by = $2, reason = coalesce($3, reason), updated_at = now()
           where id = $1 and status = 'Pending'`,
          [id, approverId, reason ?? null],
        );
        break;
      case "gm_entries":
        await pool.query(
          `update drm.gm_entries
           set approval_status = 'rejected_by_hod', hod_approved_by = $2, hod_approved_at = now(), rejection_reason = coalesce($3, rejection_reason), updated_at = now()
           where id = $1 and (approval_status IS NULL OR approval_status = 'Pending' OR approval_status = 'pending_hod')`,
          [id, approverId, reason ?? null],
        );
        break;
      case "invoices":
        await pool.query(
          `update drm.invoices
           set status = 'Cancelled', notes = coalesce(notes, '') || ' | Rejected by HOD: ' || $2::text, updated_at = now()
           where id = $1 and status = 'Pending'`,
          [id, reason ?? ""],
        );
        break;
      case "product_posting_invoices":
        await pool.query(
          `update drm.product_posting_invoices
           set status = 'REJECTED', updated_at = now()
           where id = $1`,
          [id],
        );
        break;
      case "quotations":
        // Same end state as POST /api/quotations/:id/hod-reject: the quotation lands on the
        // creator's Rejected tab (hod_status) and leaves the HOD inbox (save_status).
        await pool.query(
          `update drm.quotations
           set save_status = 'Saved', hod_status = 'rejected', hod_reviewed_by = $2, hod_reviewed_at = now(),
               hod_comment = coalesce(nullif($3, ''), hod_comment), updated_at = now()
           where id = $1 and save_status = 'pending_hod'
             and (hod_status is null or lower(hod_status) = 'pending')`,
          [id, approverId, reason ?? null],
        );
        break;
      default:
        return null;
    }

    notifyHodInboxSubmitter(target.source, id, approverId, false, reason);

    return { ...target, status: "Rejected" };
  }

  private async findPendingById(id: string): Promise<ApprovalRecord | null> {
    const res = await pool.query<ApprovalRecord>(
      `${pendingApprovalsUnion}
       where p.id = $1::text
       limit 1`,
      [id],
    );
    return res.rows[0] ?? null;
  }

  async getProjectDeadlines(filter: string = "WK", userId?: string) {
    try {
      const f = (filter || "WK").toUpperCase();
      const isAll = f === "ALL";
      const isMonth = f === "MN" || f === "MO" || f === "LD";
      const isToday = f === "TD";
      let windowSql = "";
      if (!isAll) {
        if (isToday) {
          windowSql = `AND p.end_date >= NOW() - INTERVAL '7 days' AND p.end_date <= NOW() + INTERVAL '3 days'`;
        } else if (isMonth) {
          windowSql = `AND p.end_date >= NOW() - INTERVAL '30 days' AND p.end_date <= NOW() + INTERVAL '30 days'`;
        } else {
          windowSql = `AND p.end_date >= NOW() - INTERVAL '14 days' AND p.end_date <= NOW() + INTERVAL '7 days'`;
        }
      }
      const params: string[] = [];
      const ownerSql = userId
        ? (params.push(userId), `AND p.owner_user_id = $${params.length}::uuid`)
        : "";
      const query = `
        SELECT
          p.id::text,
          COALESCE(
            NULLIF(trim(u.full_name), ''),
            NULLIF(trim(u.name), ''),
            u.username,
            'Unknown'
          ) AS "userName",
          COALESCE(c.company_name, i.company_name, 'Unknown') AS "companyName",
          COALESCE(NULLIF(trim(p.name), ''), i.project_name, '-') AS project,
          COALESCE(
            NULLIF(trim(p.department_type), ''),
            NULLIF(trim(p.workspace), ''),
            '—'
          ) AS dep,
          p.end_date AS deadlines
        FROM drm.projects p
        LEFT JOIN drm.users u ON u.id = p.owner_user_id
        LEFT JOIN drm.customers c ON c.id = p.customer_id
        LEFT JOIN drm.product_posting_invoices i ON i.id = p.invoice_id
        WHERE coalesce(p.is_deleted, false) = false
          AND p.end_date IS NOT NULL
          ${windowSql}
          ${ownerSql}
        ORDER BY p.end_date ASC
        LIMIT 30
      `;
      const result = await pool.query(query, params);
      const legacy = userId ? [] : await fetchHodLegacyProjectDeadlines(filter);
      const merged = [...result.rows, ...legacy]
        .sort(
          (a, b) =>
            new Date(a.deadlines || 0).getTime() - new Date(b.deadlines || 0).getTime(),
        )
        .slice(0, 40);
      return merged;
    } catch (error) {
      console.error("[HOD] getProjectDeadlines failed", { error });
      return [];
    }
  }
}

export const hodRepository = new HodRepository();


