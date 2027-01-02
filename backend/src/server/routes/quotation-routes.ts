import type { Express } from "express";
import { z } from "zod";
import { pool } from "../db";
import { notifyUserIds, notifyHodsOfSubmission } from "../utils/action-notify";
import type { PoolClient } from "pg";
import type { DownstreamKind } from "../../shared/gm-package-catalog";
import {
  classifyDownstreamFromLineLabels,
  quotationLineLabels,
  listEligibleSubservicesForCustomer,
  revalidateStoredQuotationEligibility,
  resolveDownstreamKindForQuotation,
  validateQuotationItemsForCustomer,
  findDuplicateQuotationForService,
  inferDownstreamKindFromQuotation,
  duplicateQuotationMessage,
  type QuotationItemEligibility,
} from "../services/sales-workflow.service";

const discountEnum = z.enum(["PERCENT", "AMOUNT", "PERCENTAGE"]);

type QuotationRow = {
  id: string;
  customer_id: string | null;
  lead_id: string | null;
  account_holder: string;
  company: string;
  email: string | null;
  contact: string | null;
  delivery_time: string | null;
  gst_percent: number;
  discount_type: "PERCENT" | "AMOUNT";
  discount_value: number;
  sub_amount: number;
  gst_amount: number;
  total_amount: number;
  grand_total: number;
  payment_term_percent: number;
  save_status: string | null;
  note: string | null;
  amount: number | null;
  pkr_total: number | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  dollar_rate: number;
  confirmed_at: string | null;
  confirmed_by: string | null;
  hod_status: string | null;
  hod_reviewed_by: string | null;
  hod_reviewed_at: string | null;
  hod_comment: string | null;
  quotation_type: string | null;
};

type QuotationItemRow = {
  id: string;
  quotation_id: string;
  product_id: string;
  detail: string | null;
  min_time: number | null;
  max_time: number | null;
  unit_price: number;
  quantity: number;
  item_total: number;
  start_year: number | null;
  end_year: number | null;
  domain_url: string | null;
  ab_discount: number | null;
  line_discount?: number | null;
};

const itemSchema = z
  .object({
    productId: z.string().trim().optional().default(""),
    detail: z.string().trim().optional().default(""),
    minTime: z.coerce.number().min(0).optional(),
    maxTime: z.coerce.number().min(0).optional(),
    abDiscount: z.coerce.number().min(0).optional().default(0),
    // PKR discount on this line (quotations with more than one service)
    lineDiscount: z.coerce.number().min(0).optional().default(0),
    unitPrice: z.coerce.number().min(0, "unit_price must be >= 0"),
    quantity: z.coerce.number().int().min(0, "quantity must be >= 0"),
    startYear: z.coerce.number().int().optional(),
    endYear: z.coerce.number().int().optional(),
    domainUrl: z.string().trim().optional().default(""),
  })
  .refine(
    (val) => {
      if (val.startYear !== undefined && val.endYear !== undefined) {
        return Number(val.startYear) <= Number(val.endYear);
      }
      return true;
    },
    { message: "start_year must be less than or equal to end_year", path: ["endYear"] },
  );

const quotationBaseSchema = z
  .object({
    customerId: z.string().trim().optional().nullable(),
    leadId: z.string().trim().optional().nullable(),
    accountHolder: z.string().trim().min(1, "account_holder is required"),
    company: z.string().trim().min(1, "company is required"),
    email: z.string().trim().email().optional().nullable().or(z.literal("")),
    contact: z.string().trim().optional().nullable(),
    deliveryTime: z.string().trim().optional().nullable(),
    gstPercent: z.coerce.number().min(0).max(100).default(0),
    discountType: discountEnum.default("AMOUNT"),
    discountValue: z.coerce.number().min(0).default(0),
    paymentTermPercent: z.coerce.number().min(0).max(100).default(0),
    saveStatus: z.string().trim().optional().nullable(),
    note: z.string().trim().optional().nullable(),
    amount: z.coerce.number().min(0).optional().nullable(),
    pkrDiscountType: discountEnum.optional().nullable(),
    pkrDiscountValue: z.coerce.number().min(0).optional().nullable(),
    dollarRate: z.coerce.number().min(0).default(280),
    quotationType: z.string().trim().optional().nullable(),
    items: z.array(itemSchema).min(1, "At least one item is required"),
  });

type ParsedQuotation = z.infer<typeof quotationBaseSchema>;

let ensureQuotationTablesPromise: Promise<void> | null = null;
/** Bell notification to the quotation's creator about a HOD decision. */
function notifyQuotationCreator(
  row: any,
  actorId: string | null | undefined,
  decision: "approved" | "rejected" | "pending",
  reason?: string | null,
) {
  if (!row?.created_by) return;
  const company = row.company || "a company";
  const message =
    decision === "approved"
      ? `Your quotation for '${company}' has been approved by HOD.`
      : decision === "rejected"
        ? `Your quotation for '${company}' was rejected by HOD${reason ? `: ${reason}` : "."}`
        : `Your quotation for '${company}' was sent back to you as Pending by HOD. Please edit and resubmit it.`;
  void notifyUserIds([row.created_by], {
    actorId,
    message,
    type: decision === "approved" ? "SUCCESS" : decision === "rejected" ? "WARNING" : "INFO",
    module: "quotations",
    entityType: "quotation",
    entityId: String(row.id),
    targetUrl: "/sales/dashboard",
  });
}

async function ensureQuotationTables() {
  if (ensureQuotationTablesPromise) return ensureQuotationTablesPromise;
  ensureQuotationTablesPromise = (async () => {
    const client = await pool.connect();
    try {
      await client.query("set statement_timeout = 10000");
      await client.query(`
        create table if not exists quotations (
          id uuid primary key default gen_random_uuid(),
          customer_id text null,
          lead_id text null,
          account_holder text not null,
          company text not null,
          email text null,
          contact text null,
          delivery_time text null,
          gst_percent numeric(6,2) not null default 0,
          discount_type text not null default 'AMOUNT',
          discount_value numeric(12,2) not null default 0,
          sub_amount numeric(12,2) not null default 0,
          gst_amount numeric(12,2) not null default 0,
          total_amount numeric(12,2) not null default 0,
          grand_total numeric(12,2) not null default 0,
          pkr_total numeric(12,2) null,
          payment_term_percent numeric(6,2) not null default 0,
          save_status text null,
          note text null,
          amount numeric(12,2) null,
          dollar_rate numeric(12,2) not null default 280,
          created_by text not null,
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now()
        );
      `);

      await client.query(`
        create table if not exists quotation_items (
          id uuid primary key default gen_random_uuid(),
          quotation_id uuid not null references quotations(id) on delete cascade,
          product_id text not null,
          detail text null,
          min_time int null,
          max_time int null,
          unit_price numeric(12,2) not null,
          quantity int not null,
          item_total numeric(12,2) not null,
          start_year int null,
          end_year int null,
          domain_url text null,
          created_at timestamptz not null default now()
        );
      `);

      // Ensure key ID columns are text for maximum flexibility
      await client.query(`
        do $$ 
        begin 
          if (select data_type from information_schema.columns where table_name='quotations' and column_name='customer_id') = 'uuid' then
            alter table quotations alter column customer_id type text;
          end if;
          if (select data_type from information_schema.columns where table_name='quotations' and column_name='lead_id') = 'uuid' then
            alter table quotations alter column lead_id type text;
          end if;
          if (select data_type from information_schema.columns where table_name='quotations' and column_name='created_by') = 'uuid' then
            alter table quotations alter column created_by type text;
          end if;
          if (select data_type from information_schema.columns where table_name='quotation_items' and column_name='product_id') = 'uuid' then
            alter table quotation_items alter column product_id type text;
          end if;
        exception when others then null; end $$;
      `);

      await client.query(
        `create index if not exists idx_quotations_customer on quotations(customer_id);`,
      );
      await client.query(
        `alter table quotations add column if not exists dollar_rate numeric(12,2) not null default 280;`,
      );
      await client.query(
        `create index if not exists idx_quotations_lead on quotations(lead_id);`,
      );
      await client.query(
        `create index if not exists idx_quotations_created_by on quotations(created_by);`,
      );
      await client.query(
        `create index if not exists idx_quotations_created_at on quotations(created_at);`,
      );
      await client.query(
        `create index if not exists idx_quotations_created_by_at on quotations(created_by, created_at desc);`,
      );
      await client.query(
        `create index if not exists idx_quotation_items_quotation on quotation_items(quotation_id);`,
      );
      await client.query(
        `create index if not exists idx_quotation_items_product on quotation_items(product_id);`,
      );
      // Records whether a given locked follow-up (see checkServiceLocks below)
      // was ever actually converted into a quotation by the same rep who
      // logged it — a reporting hook requested alongside the 60-day
      // exclusivity lock, not itself an enforcement mechanism.
      await client.query(`
        alter table drm.followup_subservice_details
          add column if not exists converted_quotation_id uuid null,
          add column if not exists converted_at timestamptz null;
      `);
      await client.query(`
        alter table drm.followup_subservice_details
          drop constraint if exists followup_subservice_details_converted_quotation_id_fkey;
      `);
      await client.query(`
        alter table drm.followup_subservice_details
          add constraint followup_subservice_details_converted_quotation_id_fkey
          foreign key (converted_quotation_id) references quotations(id) on delete set null;
      `);
      // Sales-executive-side confirm step: a quotation is created "Pending"
      // (confirmed_at null) on the creator's own dashboard, editable until
      // they click Done — at which point it's confirmed (visible under
      // "Approved" on their own dashboard) and becomes visible to the HOD's
      // own pending-quotations queue. There's no reject/HOD-approve step yet
      // (no such workflow exists elsewhere in this app for quotations) —
      // this only models the creator's own confirm action.
      await client.query(`
        alter table quotations
          add column if not exists confirmed_at timestamptz null,
          add column if not exists confirmed_by text null;
      `);
      await client.query(
        `create index if not exists idx_quotations_confirmed_at on quotations(confirmed_at);`,
      );
      // The real HOD decision (separate from the creator's own confirm step
      // above) — hod_status stays null while a confirmed quotation sits in
      // the HOD's queue, and only becomes 'approved'/'rejected' once a HOD
      // actually acts on it. "Approved" on the creator's own dashboard is
      // defined as hod_status = 'approved', not merely confirmed_at set.
      await client.query(`
        alter table quotations
          add column if not exists hod_status text null,
          add column if not exists hod_reviewed_by text null,
          add column if not exists hod_reviewed_at timestamptz null,
          add column if not exists hod_comment text null;
      `);
      await client.query(
        `create index if not exists idx_quotations_hod_status on quotations(hod_status);`,
      );
      await client.query(`
        alter table quotations
          add column if not exists downstream_kind text null,
          add column if not exists primary_followup_id uuid null,
          add column if not exists converted_gm_id varchar null,
          add column if not exists created_role text null;
      `);
      await client.query(`
        alter table quotation_items
          add column if not exists followup_id uuid null,
          add column if not exists followup_detail_id uuid null;
      `);
      await client.query(`
        alter table quotation_items
          add column if not exists ab_discount numeric(12,2) not null default 0;
      `);
      await client.query(`
        alter table quotation_items
          add column if not exists line_discount numeric(14,2) not null default 0;
      `);
      await client.query(`
        alter table quotations
          add column if not exists quotation_type text null;
      `);
      // Set by POST /api/account/invoices when a sales_executive uses the
      // "Create Invoice" action on their own HOD-approved quotation (see
      // requireManualInvoiceCreator). Also ensured from that route's own
      // ensureInvoiceQuotationLink() — duplicated here (idempotent) so this
      // GET endpoint never fails if it's hit before any invoice was ever
      // created from a quotation.
      await client.query(`
        alter table quotations
          add column if not exists converted_invoice_id varchar null,
          add column if not exists converted_at timestamptz null;
      `);
    } finally {
      client.release();
    }
  })();
  return ensureQuotationTablesPromise;
}

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;

type QuotationWorkflowMeta = {
  downstreamKind: DownstreamKind;
  primaryFollowupId: string | null;
  itemEligibility: QuotationItemEligibility[];
};

// After a quotation is successfully created, mark any of the creator's OWN
// recent (<=60 day) follow-up detail rows for these sub-services as
// converted — purely a reporting record, not an enforcement step.
async function markFollowupsConverted(
  client: PoolClient,
  customerId: string | null | undefined,
  productIds: string[],
  userId: string,
  quotationId: string,
) {
  const validIds = Array.from(new Set(productIds.filter((id) => UUID_RE.test(id))));
  if (!customerId || validIds.length === 0) return;
  await client.query(
    `update drm.followup_subservice_details d
        set converted_quotation_id = $4, converted_at = now()
       from drm.follow_ups f
      where f.id = d.followup_id
        and f.customer_id = $1
        and d.subservice_id = any($2::uuid[])
        and f.created_by = $3
        and d.created_at >= now() - interval '60 days'
        and d.converted_quotation_id is null`,
    [customerId, validIds, userId, quotationId],
  );
}

/**
 * A discount larger than the quotation made the PKR total 0 on screen (it is clamped) but
 * the invoice made from it came out negative (quotation 6064: qty edited 1500 -> 200, the
 * 345,000 PKR discount kept, invoice -289,000). Refuse it at save time. (2026-12-24)
 */
function discountError(parsed: ParsedQuotation): string | null {
  const { amount, dollarRate } = computeTotals(parsed);
  const type = String(parsed.pkrDiscountType || parsed.discountType || "AMOUNT").toUpperCase();
  const value = Number(parsed.pkrDiscountValue ?? parsed.discountValue ?? 0);
  if (type === "PERCENT" || type === "PERCENTAGE") {
    return value > 100 ? "Discount cannot be more than 100%." : null;
  }
  const pkr = Math.round(amount * dollarRate * 100) / 100;
  return value > pkr + 0.01
    ? `Discount (${Math.round(value).toLocaleString("en-PK")} PKR) is more than the quotation amount (${Math.round(pkr).toLocaleString("en-PK")} PKR). Lower the discount.`
    : null;
}

// More than one service: each line carries its own PKR discount and the quotation's discount
// is their sum (PKR amount), so totals, invoices and reports keep reading discountValue.
// One service: the single quotation-level discount is used and line discounts are cleared.
function applyLineDiscounts(parsed: ParsedQuotation) {
  if (parsed.items.length > 1) {
    const sum = parsed.items.reduce((t, i) => t + Number(i.lineDiscount ?? 0), 0);
    parsed.discountType = "AMOUNT";
    parsed.discountValue = Math.round(sum * 100) / 100;
  } else {
    for (const i of parsed.items) i.lineDiscount = 0;
  }
}

function computeTotals(parsed: ParsedQuotation) {
  const itemsWithTotal = parsed.items.map((item) => {
    const unit = Number(item.unitPrice);
    const qty = Number(item.quantity);
    const ab = Number(item.abDiscount ?? 0);
    const itemTotal = Math.max(unit - ab, 0) * qty;
    return { ...item, itemTotal };
  });

  const subAmount = itemsWithTotal.reduce((sum, i) => sum + i.itemTotal, 0);
  const gstAmount = subAmount * (Number(parsed.gstPercent) / 100);
  const totalAmount = subAmount + gstAmount;

  const paymentTermPercent = Number(parsed.paymentTermPercent ?? 0);
  // If amount is provided by user it overrides the percentage calculation
  const calculatedAmount = totalAmount * (paymentTermPercent / 100);
  const amount = parsed.amount !== undefined && parsed.amount !== null ? Number(parsed.amount) : calculatedAmount;
  
  let grandTotal = amount;

  const discountType = parsed.pkrDiscountType || parsed.discountType || "AMOUNT";
  const discountValue = Number(parsed.pkrDiscountValue ?? parsed.discountValue ?? 0);
  if (discountType === "PERCENT" || discountType === "PERCENTAGE") {
    grandTotal = amount - (amount * discountValue) / 100;
  }

  const dollarRate = Number(parsed.dollarRate || 280);
  let pkrTotal = grandTotal * dollarRate;
  if (discountType !== "PERCENT" && discountType !== "PERCENTAGE") {
    pkrTotal = Math.max(pkrTotal - discountValue, 0);
  } else {
    pkrTotal = Math.max(pkrTotal, 0);
  }

  const discount =
    discountType === "PERCENT" || discountType === "PERCENTAGE"
      ? amount * (discountValue / 100)
      : discountValue;

  return {
    itemsWithTotal,
    subAmount,
    gstAmount,
    totalAmount,
    amount,
    discount,
    grandTotal,
    pkrTotal,
    dollarRate
  };
}

function mapQuotationRow(row: QuotationRow) {
  return {
    id: row.id,
    customerId: row.customer_id,
    leadId: row.lead_id,
    accountHolder: row.account_holder,
    company: row.company,
    email: row.email,
    contact: row.contact,
    deliveryTime: row.delivery_time,
    gstPercent: Number(row.gst_percent ?? 0),
    discountType: row.discount_type,
    discountValue: Number(row.discount_value ?? 0),
    subAmount: Number(row.sub_amount ?? 0),
    gstAmount: Number(row.gst_amount ?? 0),
    totalAmount: Number(row.total_amount ?? 0),
    grandTotal: Number(row.grand_total ?? 0),
    pkrTotal: row.pkr_total !== null ? Number(row.pkr_total) : null,
    paymentTermPercent: Number(row.payment_term_percent ?? 0),
    saveStatus: row.save_status,
    note: row.note,
    amount: row.amount !== null ? Number(row.amount) : null,
    dollarRate: Number(row.dollar_rate ?? 280),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    confirmedAt: row.confirmed_at,
    confirmedBy: row.confirmed_by,
    hodStatus: row.hod_status,
    hodReviewedBy: row.hod_reviewed_by,
    hodReviewedAt: row.hod_reviewed_at,
    hodComment: row.hod_comment,
    quotationType: row.quotation_type,
  };
}

/** Package-GM Add form: PKR / customer $ from quotation, linked invoice, or USD×rate. */
async function resolveGmBillingPrefill(
  client: PoolClient,
  quotationId: string,
  q: ReturnType<typeof mapQuotationRow>,
): Promise<{ pkrAmount: number | null; dollarRate: number; customerDollar: number | null }> {
  let dollarRate = Number(q.dollarRate) || 0;
  let pkrAmount: number | null =
    q.pkrTotal != null && Number(q.pkrTotal) > 0 ? Math.round(Number(q.pkrTotal)) : null;

  if (pkrAmount == null) {
    const invRes = await client.query<{
      total: string;
      dollar_rate: string;
      currency: string | null;
    }>(
      `select total, dollar_rate, currency
         from drm.invoices
        where quotation_id = $1::uuid
        order by created_at desc
        limit 1`,
      [quotationId],
    );
    const inv = invRes.rows[0];
    if (inv) {
      const invTotal = Number(inv.total);
      const invRate = Number(inv.dollar_rate);
      if (invRate > 0) dollarRate = invRate;
      const cur = String(inv.currency || "").trim().toUpperCase();
      if (invTotal > 0) {
        if (cur === "PKR") {
          pkrAmount = Math.round(invTotal);
        } else if (cur === "USD" && dollarRate > 0) {
          pkrAmount = Math.round(invTotal * dollarRate);
        } else if (dollarRate > 0 && invTotal > dollarRate * 3) {
          // Legacy invoices sometimes omit currency while total is stored in PKR.
          pkrAmount = Math.round(invTotal);
        } else if (dollarRate > 0) {
          pkrAmount = Math.round(invTotal * dollarRate);
        }
      }
    }
  }

  if (pkrAmount == null) {
    const usdPayable = Number(q.grandTotal ?? q.amount ?? 0);
    if (usdPayable > 0 && dollarRate > 0) {
      // Same rule as computeTotals: an "In Amount" PKR discount comes off the PKR total
      // (a PERCENT discount is already inside grandTotal). Many quotations (old-DRM imports)
      // have no pkr_total stored, and skipping this made the GM form show e.g. ₨512,787
      // instead of ₨439,137 (Basic Plus $1859 x 275.84 − ₨73,650).
      const dType = String(q.discountType || "AMOUNT").toUpperCase();
      const pkrCut = dType === "PERCENT" || dType === "PERCENTAGE" ? 0 : Number(q.discountValue) || 0;
      pkrAmount = Math.round(Math.max(usdPayable * dollarRate - pkrCut, 0));
    }
  }

  const customerDollar =
    pkrAmount != null && dollarRate > 0 ? Number((pkrAmount / dollarRate).toFixed(2)) : null;

  return { pkrAmount, dollarRate, customerDollar };
}

function mapItemRow(row: QuotationItemRow) {
  return {
    id: row.id,
    quotationId: row.quotation_id,
    productId: row.product_id,
    detail: row.detail,
    minTime: row.min_time,
    maxTime: row.max_time,
    abDiscount: Number(row.ab_discount ?? 0),
    lineDiscount: Number(row.line_discount ?? 0),
    unitPrice: Number(row.unit_price ?? 0),
    quantity: Number(row.quantity ?? 0),
    itemTotal: Number(row.item_total ?? 0),
    startYear: row.start_year,
    endYear: row.end_year,
    domainUrl: row.domain_url,
  };
}

async function insertQuotation(
  client: PoolClient,
  userId: string,
  payload: ParsedQuotation,
  workflow?: QuotationWorkflowMeta,
  createdRole?: string | null,
) {
  const { itemsWithTotal, subAmount, gstAmount, totalAmount, grandTotal, pkrTotal, amount } = computeTotals(payload);
  const linkByProduct = new Map(
    (workflow?.itemEligibility ?? []).map((e) => [e.productId, e]),
  );

  const quotationRes = await client.query<QuotationRow>(
    `
      insert into quotations (
        customer_id, lead_id, account_holder, company, email, contact, delivery_time,
        gst_percent, discount_type, discount_value, sub_amount, gst_amount, total_amount,
        grand_total, pkr_total, payment_term_percent, save_status, note, amount, dollar_rate, created_by, updated_at,
        downstream_kind, primary_followup_id, quotation_type, created_role
    )
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21, now(), $22, $23, $24, $25)
    returning *
  `,
    [
      payload.customerId && payload.customerId.trim() !== "" ? payload.customerId : null,
      (payload.leadId && payload.leadId.trim() !== "" ? payload.leadId : (payload.customerId && payload.customerId.trim() !== "" ? payload.customerId : null)),
      payload.accountHolder,
      payload.company,
      payload.email ?? null,
      payload.contact ?? null,
      payload.deliveryTime ?? null,
      payload.gstPercent,
      payload.pkrDiscountType || payload.discountType || "AMOUNT",
      payload.pkrDiscountValue ?? payload.discountValue ?? 0,
      subAmount,
      gstAmount,
      totalAmount,
      grandTotal,
      pkrTotal,
      payload.paymentTermPercent ?? 0,
      payload.saveStatus ?? "pending_hod",
      payload.note ?? null,
      amount,
      payload.dollarRate ?? 280,
      userId,
      workflow?.downstreamKind ?? null,
      workflow?.primaryFollowupId ?? null,
      payload.quotationType ?? null,
      createdRole ? String(createdRole).toLowerCase() : null,
    ],
  );
  const quotation = quotationRes.rows[0];

  for (const item of itemsWithTotal) {
    const link = linkByProduct.get(item.productId);
    await client.query(
      `
        insert into quotation_items (
          quotation_id, product_id, detail, min_time, max_time, unit_price,
          quantity, item_total, start_year, end_year, domain_url,
          followup_id, followup_detail_id, ab_discount, line_discount
        )
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
      `,
      [
        quotation.id,
        item.productId,
        item.detail ?? null,
        item.minTime ?? null,
        item.maxTime ?? null,
        item.unitPrice,
        item.quantity,
        item.itemTotal,
        item.startYear ?? null,
        item.endYear ?? null,
        item.domainUrl ?? null,
        link?.followupId ?? null,
        link?.followupDetailId ?? null,
        item.abDiscount ?? 0,
        item.lineDiscount ?? 0,
      ],
    );
  }

  return { quotation: mapQuotationRow(quotation), items: itemsWithTotal };
}

async function updateQuotation(
  client: PoolClient,
  id: string,
  payload: ParsedQuotation,
  workflow?: QuotationWorkflowMeta,
) {
  const { itemsWithTotal, subAmount, gstAmount, totalAmount, grandTotal, pkrTotal, amount } = computeTotals(payload);

  const updateRes = await client.query<QuotationRow>(
    `
      update quotations
         set customer_id = $1,
             lead_id = $2,
             account_holder = $3,
             company = $4,
             email = $5,
             contact = $6,
             delivery_time = $7,
             gst_percent = $8,
             discount_type = $9,
             discount_value = $10,
             sub_amount = $11,
             gst_amount = $12,
             total_amount = $13,
             grand_total = $14,
             pkr_total = $15,
             payment_term_percent = $16,
             save_status = $17,
             note = $18,
             amount = $19,
             dollar_rate = $20,
             downstream_kind = $21,
             primary_followup_id = $22,
             quotation_type = $23,
             updated_at = now()
       where id = $24
     returning *
    `,
    [
      payload.customerId ?? null,
      payload.leadId ?? payload.customerId ?? null,
      payload.accountHolder,
      payload.company,
      payload.email ?? null,
      payload.contact ?? null,
      payload.deliveryTime ?? null,
      payload.gstPercent,
      payload.pkrDiscountType || payload.discountType,
      payload.pkrDiscountValue ?? payload.discountValue ?? 0,
      subAmount,
      gstAmount,
      totalAmount,
      grandTotal,
      pkrTotal,
      payload.paymentTermPercent ?? 0,
      payload.saveStatus ?? null,
      payload.note ?? null,
      amount,
      payload.dollarRate ?? 280,
      workflow?.downstreamKind ?? null,
      workflow?.primaryFollowupId ?? null,
      payload.quotationType ?? null,
      id,
    ],
  );

  if (!updateRes.rows[0]) {
    return null;
  }

  const linkByProduct = new Map(
    (workflow?.itemEligibility ?? []).map((e) => [e.productId, e]),
  );

  await client.query(`delete from quotation_items where quotation_id = $1`, [id]);
  for (const item of itemsWithTotal) {
    const link = linkByProduct.get(item.productId);
    await client.query(
      `
        insert into quotation_items (
          quotation_id, product_id, detail, min_time, max_time, unit_price,
          quantity, item_total, start_year, end_year, domain_url,
          followup_id, followup_detail_id, ab_discount, line_discount
        )
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
      `,
      [
        id,
        item.productId,
        item.detail ?? null,
        item.minTime ?? null,
        item.maxTime ?? null,
        item.unitPrice,
        item.quantity,
        item.itemTotal,
        item.startYear ?? null,
        item.endYear ?? null,
        item.domainUrl ?? null,
        link?.followupId ?? null,
        link?.followupDetailId ?? null,
        item.abDiscount ?? 0,
        item.lineDiscount ?? 0,
      ],
    );
  }

  return { quotation: mapQuotationRow(updateRes.rows[0]), items: itemsWithTotal };
}

async function fetchQuotation(id: string) {
  const client = await pool.connect();
  try {
    const qRes = await client.query<QuotationRow>(`select * from quotations where id = $1`, [id]);
    if (!qRes.rows[0]) return null;
    // product name for the document view: catalog sub-service / service, or — for
    // quotations migrated from the old DRM — the name stored in product_id itself.
    // catalog_detail = the detail the form auto-loads for this product (same fallback as
    // the quotation form), so approvers can see which lines the salesperson changed.
    const itemsRes = await client.query<QuotationItemRow & { product_name: string | null; catalog_detail: string | null }>(
      `select qi.*,
              coalesce(ss.name, sv.name,
                       case when qi.product_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-' then qi.product_id end) as product_name,
              case when ss.id is not null then coalesce(ss.description, psv.description, ss.name)
                   else sv.description end as catalog_detail
         from quotation_items qi
         left join drm.service_subservices ss on ss.id::text = qi.product_id
         left join drm.services psv on psv.id = ss.service_id
         left join drm.services sv on sv.id::text = qi.product_id
        where qi.quotation_id = $1
        order by qi.created_at asc`,
      [id],
    );
    const extra = await client.query(
      `select c.address as customer_address, c.phone as customer_phone,
              (select m.legacy_id from migration_meta.migration_legacy_ids m
                where m.modern_table = 'quotations' and m.modern_id = $1::text limit 1) as legacy_number
         from quotations q left join drm.customers c on c.id::text = q.customer_id::text
        where q.id::text = $1`,
      [id],
    );
    const e = extra.rows[0] ?? {};
    const quotation = {
      ...mapQuotationRow(qRes.rows[0]),
      customerAddress: e.customer_address ?? null,
      customerPhone: e.customer_phone ?? null,
      legacyNumber: e.legacy_number ?? null,
      // short number for quotations made in the new app (10001+)
      quotationNo: (qRes.rows[0] as any).quotation_no != null ? String((qRes.rows[0] as any).quotation_no) : null,
    };
    const gmPrefill = await resolveGmBillingPrefill(client, id, quotation);
    return {
      quotation,
      items: itemsRes.rows.map((r) => ({ ...mapItemRow(r), productName: r.product_name ?? null, catalogDetail: r.catalog_detail ?? null })),
      gmPrefill,
    };
  } finally {
    client.release();
  }
}

export function registerQuotationRoutes(app: Express) {
  app.get("/api/quotations", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      await ensureQuotationTables();
      const customerId = typeof req.query.customerId === "string" ? req.query.customerId : undefined;
      const leadId = typeof req.query.leadId === "string" ? req.query.leadId : undefined;

      const params: any[] = [];
      const where: string[] = [];
      if (customerId) {
        params.push(customerId);
        where.push(`customer_id = $${params.length}`);
      }
      if (leadId) {
        params.push(leadId);
        where.push(`lead_id = $${params.length}`);
      }

      const listSql = `
        select id, customer_id, lead_id, account_holder, company, email, contact, delivery_time,
               gst_percent, discount_type, discount_value, sub_amount, gst_amount, total_amount,
               grand_total, pkr_total, payment_term_percent, save_status, note, amount, dollar_rate,
               created_by, created_at, updated_at, confirmed_at, confirmed_by,
               hod_status, hod_reviewed_by, hod_reviewed_at, hod_comment
          from quotations
          ${where.length ? `where ${where.join(" and ")}` : ""}
         order by created_at desc
         limit 200
      `;
      const list = await pool.query<QuotationRow>(listSql, params);
      res.json({
        success: true,
        data: list.rows.map(mapQuotationRow),
      });
    } catch (err: any) {
      console.error("Error listing quotations", err);
      res.status(500).json({ error: "InternalError", message: "Failed to list quotations" });
    }
  });

  app.get("/api/quotations/:id", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      await ensureQuotationTables();
      const result = await fetchQuotation(req.params.id);
      if (!result) return res.status(404).json({ error: "NotFound", message: "Quotation not found" });
      res.json({ success: true, data: result });
    } catch (err: any) {
      console.error("Error fetching quotation", err);
      res.status(500).json({ error: "InternalError", message: "Failed to fetch quotation" });
    }
  });

  const HOD_ROLES = new Set(["hod", "super_hod", "admin", "super_admin"]);
  function hasHodAccess(req: any): boolean {
    const roles = [req.user?.activeRoleId, req.user?.roleId, ...(req.user?.roles || [])]
      .filter(Boolean)
      .map((r: string) => r.toLowerCase());
    return roles.some((r) => HOD_ROLES.has(r));
  }

  // The creator confirms/finalizes their own quotation — this does NOT mark
  // it "Approved" on their own dashboard; it only moves it into the HOD's
  // pending-quotations queue (GET /api/sales/quotations/hod-pending) for a
  // real decision. It stays under "Pending & Rejected" on the creator's side
  // (now showing "Awaiting HOD" instead of "Pending") until the HOD actually
  // approves it via POST .../hod-approve below.
  app.post("/api/quotations/:id/confirm", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      await ensureQuotationTables();
      const existing = await pool.query<QuotationRow>(`select * from quotations where id = $1`, [req.params.id]);
      if (!existing.rows[0]) return res.status(404).json({ error: "NotFound", message: "Quotation not found" });
      if (existing.rows[0].created_by !== req.user.userId) {
        return res.status(403).json({ error: "FORBIDDEN", message: "Only the quotation's creator can confirm it" });
      }
      if (existing.rows[0].hod_status === "approved") {
        return res.status(409).json({ error: "LOCKED", message: "Approved quotations cannot be resubmitted without rejection" });
      }
      const client = await pool.connect();
      try {
        const revalid = await revalidateStoredQuotationEligibility(client, req.params.id);
        if (!revalid.ok) {
          return res.status(409).json({ error: revalid.code, message: revalid.message });
        }
      } finally {
        client.release();
      }
      const updated = await pool.query<QuotationRow>(
        // Old-DRM 'Pending' means "no HOD decision yet", which is NULL in this workflow.
        `update quotations set confirmed_at = now(), confirmed_by = $2, updated_at = now(),
                hod_status = case when lower(coalesce(hod_status, '')) = 'pending' then null else hod_status end
          where id = $1 returning *`,
        [req.params.id, req.user.userId],
      );
      if (updated.rows[0]) {
        void notifyHodsOfSubmission({
          actorId: req.user.userId,
          what: "quotation",
          company: (updated.rows[0] as any).company,
          module: "quotations",
          entityType: "quotation",
          entityId: String(req.params.id),
        });
      }
      res.json({ success: true, data: mapQuotationRow(updated.rows[0]) });
    } catch (err: any) {
      console.error("Error confirming quotation", err);
      res.status(500).json({ error: "InternalError", message: "Failed to confirm quotation" });
    }
  });

  // The actual HOD decision — this is what moves a quotation into "Approved"
  // on the creator's own dashboard. Only reachable once the creator has
  // confirmed it (it must already be in the HOD queue).
  app.post("/api/quotations/:id/hod-approve", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      if (!hasHodAccess(req)) return res.status(403).json({ error: "FORBIDDEN", message: "Only a HOD can approve quotations" });
      await ensureQuotationTables();
      const existing = await pool.query<QuotationRow>(`select * from quotations where id = $1`, [req.params.id]);
      if (!existing.rows[0]) return res.status(404).json({ error: "NotFound", message: "Quotation not found" });
      if (!existing.rows[0].confirmed_at) {
        return res.status(409).json({ error: "NOT_CONFIRMED", message: "This quotation has not been confirmed by its creator yet" });
      }
      const client = await pool.connect();
      let downstreamKind: DownstreamKind | null = null;
      try {
        const revalid = await revalidateStoredQuotationEligibility(client, req.params.id, { skipFollowup: true });
        if (!revalid.ok) {
          return res.status(409).json({ error: revalid.code, message: revalid.message });
        }
        downstreamKind = await resolveDownstreamKindForQuotation(client, req.params.id);
      } finally {
        client.release();
      }
      const updated = await pool.query<QuotationRow>(
        `update quotations set hod_status = 'approved', hod_reviewed_by = $2, hod_reviewed_at = now(), updated_at = now(),
                downstream_kind = coalesce($3, downstream_kind)
           where id = $1 and (hod_status is null or lower(hod_status) = 'pending') returning *`,
        [req.params.id, req.user.userId, downstreamKind],
      );
      if (!updated.rows[0]) {
        // Only a still-pending quotation can be decided from the HOD queue; one already
        // approved/rejected (e.g. from the Quotation Report) must not be re-processed.
        return res.status(409).json({ error: "ALREADY_PROCESSED", message: "This quotation was already approved or rejected (e.g. from Quotation Report). The list has been refreshed." });
      }
      notifyQuotationCreator(updated.rows[0], req.user.userId, "approved");
      res.json({ success: true, data: mapQuotationRow(updated.rows[0]) });
    } catch (err: any) {
      console.error("Error approving quotation", err);
      res.status(500).json({ error: "InternalError", message: "Failed to approve quotation" });
    }
  });

  app.post("/api/quotations/:id/hod-reject", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      if (!hasHodAccess(req)) return res.status(403).json({ error: "FORBIDDEN", message: "Only a HOD can reject quotations" });
      await ensureQuotationTables();
      const existing = await pool.query<QuotationRow>(`select * from quotations where id = $1`, [req.params.id]);
      if (!existing.rows[0]) return res.status(404).json({ error: "NotFound", message: "Quotation not found" });
      if (!existing.rows[0].confirmed_at) {
        return res.status(409).json({ error: "NOT_CONFIRMED", message: "This quotation has not been confirmed by its creator yet" });
      }
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : "";
      if (!reason) {
        return res.status(400).json({ error: "REASON_REQUIRED", message: "Rejection reason is required" });
      }
      const updated = await pool.query<QuotationRow>(
        `update quotations set hod_status = 'rejected', hod_reviewed_by = $2, hod_reviewed_at = now(), hod_comment = $3, updated_at = now() where id = $1 and (hod_status is null or lower(hod_status) = 'pending') returning *`,
        [req.params.id, req.user.userId, reason],
      );
      if (!updated.rows[0]) {
        return res.status(409).json({ error: "ALREADY_PROCESSED", message: "This quotation was already approved or rejected (e.g. from Quotation Report). A rejected quotation is already on the sales executive's Rejected tab. The list has been refreshed." });
      }
      notifyQuotationCreator(updated.rows[0], req.user.userId, "rejected", reason);
      res.json({ success: true, data: mapQuotationRow(updated.rows[0]) });
    } catch (err: any) {
      console.error("Error rejecting quotation", err);
      res.status(500).json({ error: "InternalError", message: "Failed to reject quotation" });
    }
  });

  // Creator sends a HOD-rejected quotation back for another look — clears
  // the prior decision and refreshes confirmed_at so it reappears at the
  // top of the HOD's queue, same as a fresh confirm. Only valid from the
  // rejected state (not approved, and not before it's ever been confirmed).
  app.post("/api/quotations/:id/resubmit", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      await ensureQuotationTables();
      const existing = await pool.query<QuotationRow>(`select * from quotations where id = $1`, [req.params.id]);
      if (!existing.rows[0]) return res.status(404).json({ error: "NotFound", message: "Quotation not found" });
      if (existing.rows[0].created_by !== req.user.userId) {
        return res.status(403).json({ error: "FORBIDDEN", message: "Only the quotation's creator can resubmit it" });
      }
      if (existing.rows[0].hod_status !== "rejected") {
        return res.status(409).json({ error: "NOT_REJECTED", message: "Only a rejected quotation can be resubmitted" });
      }
      const updated = await pool.query<QuotationRow>(
        `update quotations
            set hod_status = null, hod_reviewed_by = null, hod_reviewed_at = null, hod_comment = null,
                confirmed_at = now(), confirmed_by = $2, updated_at = now()
          where id = $1
          returning *`,
        [req.params.id, req.user.userId],
      );
      if (updated.rows[0]) {
        void notifyHodsOfSubmission({
          actorId: req.user.userId,
          what: "quotation",
          company: (updated.rows[0] as any).company,
          resubmitted: true,
          module: "quotations",
          entityType: "quotation",
          entityId: String(req.params.id),
        });
      }
      res.json({ success: true, data: mapQuotationRow(updated.rows[0]) });
    } catch (err: any) {
      console.error("Error resubmitting quotation", err);
      res.status(500).json({ error: "InternalError", message: "Failed to resubmit quotation" });
    }
  });

  // Powers the "My Quotations" widget on the sales-executive dashboard — the
  // creator's own quotations bucketed into: Approved (hod_status='approved')
  // / Pending & Rejected (everything else — not yet confirmed, confirmed but
  // still awaiting the HOD, or hod-rejected) / Converted Invoices (always
  // empty when a quotation has never been turned into an invoice — populated
  // once POST /api/account/invoices is called with that quotation's id (see
  // requireManualInvoiceCreator's sales_executive carve-out), which stamps
  // quotations.converted_invoice_id/converted_at).
  app.get("/api/sales/quotations/my-summary", async (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    const client = await pool.connect();
    try {
      await ensureQuotationTables();
      await client.query("set local statement_timeout = '25000'");
      // Fetch the 200 most recent quotations first — joining/aggregating all
      // line items for every quotation by this user before LIMIT was timing out.
      const result = await client.query(
        `select q.id, q.company, q.customer_id, q.save_status, q.confirmed_at, q.hod_status, q.hod_comment,
                q.converted_invoice_id, q.converted_gm_id, q.downstream_kind, q.converted_at, q.created_at
           from quotations q
          where q.created_by = $1
          order by q.created_at desc
          limit 200`,
        [req.user.userId],
      );
      const quotationIds = result.rows.map((r: { id: string }) => r.id);
      const labelsByQuotationId = new Map<string, string[]>();
      // classification only (IT-service lines count as invoice, see quotationLineLabels)
      const kindLabelsByQuotationId = new Map<string, string[]>();
      if (quotationIds.length > 0) {
        const linesRes = await client.query(
          `select qi.quotation_id, qi.detail, s.name as product_name, coalesce(sv.code, tsv.code) as service_code
             from quotation_items qi
             left join drm.service_subservices s on s.id::text = qi.product_id
             left join drm.services sv on sv.id = s.service_id
             left join drm.services tsv on tsv.id::text = qi.product_id
            where qi.quotation_id = any($1::uuid[])`,
          [quotationIds],
        );
        for (const line of linesRes.rows) {
          const list = labelsByQuotationId.get(line.quotation_id) ?? [];
          if (line.product_name) list.push(String(line.product_name));
          if (line.detail) list.push(String(line.detail));
          labelsByQuotationId.set(line.quotation_id, list);
          const kindList = kindLabelsByQuotationId.get(line.quotation_id) ?? [];
          kindList.push(...quotationLineLabels(line));
          kindLabelsByQuotationId.set(line.quotation_id, kindList);
        }
      }
      const resolvedKindById = new Map<string, DownstreamKind>();
      for (const r of result.rows) {
        const kind = classifyDownstreamFromLineLabels(kindLabelsByQuotationId.get(r.id) ?? []);
        if (kind) resolvedKindById.set(r.id, kind);
      }
      const stripServiceDetails = (raw: string) =>
        String(raw || "")
          .replace(/<br\s*\/?>/gi, ", ")
          .replace(/<[^>]+>/g, "")
          .replace(/\s+/g, " ")
          .trim();

      const rows = result.rows.map((r: any, idx: number) => {
        const labelList = (labelsByQuotationId.get(r.id) ?? []).map((s) => stripServiceDetails(s)).filter(Boolean);
        const serviceSummary = [...new Set(labelList)].slice(0, 4).join(", ") || "-";
        let statusComment = r.save_status || "Pending";
        if (r.hod_status === "rejected") statusComment = r.hod_comment ? `Rejected: ${r.hod_comment}` : "Rejected";
        else if (r.converted_invoice_id) statusComment = "Converted to Invoice";
        else if (r.converted_gm_id) statusComment = "Converted to GM";
        else if (r.hod_status === "approved") statusComment = "Approved";
        else if (r.confirmed_at) statusComment = "Awaiting HOD";
        const hodComment = typeof r.hod_comment === "string" && r.hod_comment.trim() ? r.hod_comment.trim() : null;
        return {
          rowNumber: idx + 1,
          id: r.id,
          company: r.company,
          customerId: r.customer_id,
          serviceDetails: serviceSummary,
          date: r.converted_invoice_id || r.converted_gm_id ? r.converted_at : r.created_at,
          statusComment,
          status: r.hod_status === "rejected" ? "Rejected" : statusComment,
          hodComment,
          isConfirmed: !!r.confirmed_at,
          isApproved: r.hod_status === "approved",
          isRejected: r.hod_status === "rejected",
          isConverted: !!r.converted_invoice_id,
          isGmConverted: !!r.converted_gm_id,
          downstreamKind: (resolvedKindById.get(r.id) ?? r.downstream_kind) as DownstreamKind | null,
          invoiceId: r.converted_invoice_id,
          gmEntryId: r.converted_gm_id,
        };
      });
      // A quotation that's approved AND converted to a GM entry used to match
      // neither `approved` (excluded by !isGmConverted) nor `convertedInvoices`
      // (only checked isConverted, i.e. converted_invoice_id) nor
      // `pendingRejected` (excluded by isApproved) — it fell through every
      // bucket and silently vanished from the widget entirely. GM conversion
      // is the normal/most common successful end-state (not just Invoice), so
      // it belongs in the "converted" bucket too.
      const convertedInvoices = rows.filter((r) => r.isConverted || r.isGmConverted);
      const approved = rows.filter((r) => r.isApproved && !r.isConverted && !r.isGmConverted);
      // Most recent first (rows already come ordered by created_at desc).
      const pendingRejected = rows.filter((r) => !r.isApproved && !r.isConverted && !r.isGmConverted);
      res.json({
        success: true,
        approved: { count: approved.length, items: approved },
        pendingRejected: { count: pendingRejected.length, items: pendingRejected },
        convertedInvoices: { count: convertedInvoices.length, items: convertedInvoices },
      });
    } catch (err: any) {
      console.error("Error fetching my-quotations summary", err);
      res.status(500).json({ error: "InternalError", message: "Failed to fetch quotations summary" });
    } finally {
      client.release();
    }
  });

  // HOD-side queue: confirmed quotations still awaiting a HOD decision.
  // Drops off this list (and its badge count) the moment a HOD approves or
  // rejects it — this is meant to reflect actionable items only.
  app.get("/api/sales/quotations/hod-pending", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      await ensureQuotationTables();
      const result = await pool.query(
        `select q.id, q.company, q.confirmed_at, q.created_at, u.name as created_by_name, q.hod_comment,
                coalesce(string_agg(distinct qi.detail, ', ') filter (where qi.detail is not null and qi.detail != ''), '') as service_details,
                -- Company type: NC = never had a GM, RC = last GM within a year (active member),
                -- EC = last GM older than a year (membership expired).
                case when lg.last_gm is null then 'NC'
                     when lg.last_gm >= now() - interval '1 year' then 'RC'
                     else 'EC' end as company_type
           from quotations q
           left join quotation_items qi on qi.quotation_id = q.id
           left join drm.users u on u.id::text = q.created_by
           left join lateral (
             select max(g.created_at) as last_gm from drm.gm_entries g
              where g.customer_id::text = q.customer_id::text and coalesce(g.is_deleted, false) = false
                and coalesce(g.approval_status, '') not ilike '%reject%'
           ) lg on true
          -- old-DRM quotations carry hod_status 'Pending' (= no HOD decision yet)
          where q.confirmed_at is not null and (q.hod_status is null or lower(q.hod_status) = 'pending')
          group by q.id, u.name, lg.last_gm
          order by q.confirmed_at desc
          limit 200`,
      );
      // GM (membership package) vs Service quotation — same classifier the GM/invoice flow uses.
      const kinds = new Map<string, string | null>();
      if (result.rows.length) {
        const kc = await pool.connect();
        try {
          for (const r of result.rows) kinds.set(String(r.id), await inferDownstreamKindFromQuotation(kc, String(r.id)));
        } finally {
          kc.release();
        }
      }
      res.json({
        success: true,
        data: result.rows.map((r: any, idx: number) => ({
          rowNumber: idx + 1,
          id: r.id,
          company: r.company,
          sourceKind: kinds.get(String(r.id)) === "gm" ? "GM" : kinds.get(String(r.id)) === "invoice" ? "Service" : null,
          companyType: r.company_type,
          serviceDetails: r.service_details || "-",
          createdBy: r.created_by_name || "-",
          confirmedAt: r.confirmed_at,
          // Set when the quotation was sent back because its GM was deleted.
          gmDeletedNote: typeof r.hod_comment === "string" && r.hod_comment.startsWith("GM deleted") ? r.hod_comment : null,
        })),
      });
    } catch (err: any) {
      console.error("Error fetching HOD pending quotations", err);
      res.status(500).json({ error: "InternalError", message: "Failed to fetch pending quotations" });
    }
  });

  // HOD "Quotation Report" — rebuild of a legacy PHP page (quotation_report.php,
  // gated role_id===48/HOD only there). Unlike hod-pending above (actionable
  // queue, drops items once decided), this is a browsable date-ranged history
  // of every quotation regardless of status, with inline Approve/Reject
  // actions. The legacy page's free-text status <select> doesn't match our
  // real workflow (hod-approve/hod-reject below have their own guards —
  // confirmed_at required, approved can't be re-rejected, etc.) so the
  // frontend drives status changes through those existing endpoints rather
  // than a raw status write here; "isLocked" mirrors the legacy is_locked
  // (already converted to an Invoice or GM, or already approved).
  app.get("/api/reports/quotation-report", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      if (!hasHodAccess(req)) return res.status(403).json({ error: "FORBIDDEN", message: "Only a HOD can view the quotation report" });
      await ensureQuotationTables();

      const startDate = String(req.query.startDate ?? "");
      const endDate = String(req.query.endDate ?? "");
      if (!startDate || !endDate || Number.isNaN(Date.parse(startDate)) || Number.isNaN(Date.parse(endDate))) {
        return res.status(400).json({ error: "BadRequest", message: "startDate and endDate are required (YYYY-MM-DD)" });
      }
      const status = String(req.query.status ?? "");
      const search = req.query.search ? String(req.query.search).trim() : "";
      const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);
      const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit ?? "20"), 10) || 20));

      // Search by Quotation ID as shown in the report: old-DRM number ("6578" / "LEG-006578"),
      // new-app number ("QUO-00012"), or the start of the raw id. An ID search ignores the
      // date range (the quotation may be from another month); otherwise it matches company.
      const legacyIdMatch = /^(?:LEG-?)?0*(\d{1,9})$/i.exec(search);
      const appNoMatch = /^QUO-?0*(\d{1,9})$/i.exec(search);
      const rawIdMatch = !legacyIdMatch && /^[0-9a-f]{8}(?:-[0-9a-f-]{0,28})?$/i.test(search);
      const idSearch = !!(legacyIdMatch || appNoMatch || rawIdMatch);
      const conditions: string[] = [];
      const params: any[] = [];
      if (!idSearch) {
        params.push(startDate, endDate);
        conditions.push("q.created_at >= $1", "q.created_at < ($2::date + interval '1 day')");
      }
      if (status === "Pending") conditions.push("(q.hod_status is null or lower(q.hod_status) = 'pending')");
      else if (status === "Approved") conditions.push("q.hod_status = 'approved'");
      else if (status === "Rejected") conditions.push("q.hod_status = 'rejected'");
      if (legacyIdMatch) {
        params.push(legacyIdMatch[1], `%${search}%`);
        conditions.push(`(q.id::text IN (select ml.modern_id from migration_meta.migration_legacy_ids ml
                                          where ml.modern_table = 'quotations' and ml.legacy_id = $${params.length - 1})
                          or q.quotation_no::text = $${params.length - 1}
                          or q.company ILIKE $${params.length})`);
      } else if (appNoMatch) {
        params.push(Number(appNoMatch[1]));
        conditions.push(`q.id = (select z.id from (
                            select q2.id, row_number() over (order by q2.created_at, q2.id) as n
                              from quotations q2
                             where not exists (select 1 from migration_meta.migration_legacy_ids m
                                                where m.modern_table = 'quotations' and m.modern_id = q2.id::text)
                          ) z where z.n = $${params.length})`);
      } else if (rawIdMatch) {
        params.push(`${search.toLowerCase()}%`);
        conditions.push(`q.id::text LIKE $${params.length}`);
      } else if (search) {
        params.push(`%${search}%`);
        conditions.push(`q.company ILIKE $${params.length}`);
      }
      if (!conditions.length) conditions.push("true");
      const where = conditions.join(" and ");

      const countRes = await pool.query(`select count(*)::int as total from quotations q where ${where}`, params);
      const total = Number(countRes.rows[0]?.total ?? 0);

      params.push(limit, (page - 1) * limit);
      const dataRes = await pool.query(
        // Display ID: old-DRM quotations keep their original number (LEG-006568, like
        // invoices); new-app quotations get QUO-00001.. in creation order.
        `with appq as (
           select q2.id, row_number() over (order by q2.created_at, q2.id) as n
             from quotations q2
            where not exists (select 1 from migration_meta.migration_legacy_ids m
                               where m.modern_table = 'quotations' and m.modern_id = q2.id::text)
         )
         select q.id, q.created_at, q.company, q.grand_total, q.hod_status, q.hod_comment,
                q.confirmed_at, q.converted_invoice_id, q.converted_gm_id, q.converted_at,
                -- Same number the quotation PDF prints (quotation_no), so report and PDF match.
                coalesce(
                  'LEG-' || lpad(min(lq.legacy_id), 6, '0'),
                  q.quotation_no::text,
                  'QUO-' || lpad(min(appq.n)::text, 5, '0')
                ) as display_id,
                coalesce(string_agg(distinct qi.detail, ', ') filter (where qi.detail is not null and qi.detail != ''), '') as service_details
           from quotations q
           left join quotation_items qi on qi.quotation_id = q.id
           left join appq on appq.id = q.id
           left join lateral (
             select ml.legacy_id from migration_meta.migration_legacy_ids ml
              where ml.modern_table = 'quotations' and ml.modern_id = q.id::text
              limit 1
           ) lq on true
          where ${where}
          group by q.id
          order by q.created_at desc
          limit $${params.length - 1} offset $${params.length}`,
        params,
      );

      const rows = dataRes.rows.map((r, idx) => ({
        no: (page - 1) * limit + idx + 1,
        id: r.id,
        displayId: r.display_id || String(r.id).slice(0, 8),
        date: r.created_at,
        companyName: r.company || "-",
        services: r.service_details || "-",
        grandTotal: Number(r.grand_total ?? 0),
        hodStatus: r.hod_status,
        hodComment: r.hod_comment,
        confirmed: !!r.confirmed_at,
        // Old DRM: status is changeable until the quotation is used for an active invoice / GM.
        isLocked: !!r.converted_invoice_id || !!r.converted_gm_id || !!r.converted_at,
      }));
      res.json({ rows, total, page, limit });
    } catch (err: any) {
      console.error("Error building quotation report", err);
      res.status(500).json({ error: "InternalError", message: "Failed to load the quotation report" });
    }
  });

  // Quotation Report status dropdown (old DRM quotation_report.php update_status): the HOD
  // can set Pending / Approved / Rejected on any quotation that hasn't been used for an
  // invoice / GM yet. Approve re-runs the same eligibility check as hod-approve; Reject
  // needs a reason; Pending puts it back into the HOD queue.
  app.post("/api/reports/quotation-report/:id/status", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      if (!hasHodAccess(req)) return res.status(403).json({ error: "FORBIDDEN", message: "Only a HOD can change quotation status" });
      await ensureQuotationTables();
      const status = String(req.body?.status ?? "").trim().toLowerCase();
      if (!["pending", "approved", "rejected"].includes(status)) {
        return res.status(400).json({ error: "BadRequest", message: "status must be Pending, Approved or Rejected" });
      }
      const existing = await pool.query<QuotationRow>(`select * from quotations where id = $1`, [req.params.id]);
      const q: any = existing.rows[0];
      if (!q) return res.status(404).json({ error: "NotFound", message: "Quotation not found" });
      if (q.converted_invoice_id || q.converted_gm_id || q.converted_at) {
        return res.status(409).json({ error: "LOCKED", message: "Cannot update status. Quotation is already converted to an active Invoice or GM." });
      }
      let updated;
      if (status === "approved") {
        const client = await pool.connect();
        let downstreamKind: DownstreamKind | null = null;
        try {
          const revalid = await revalidateStoredQuotationEligibility(client, req.params.id, { skipFollowup: true });
          if (!revalid.ok) return res.status(409).json({ error: revalid.code, message: revalid.message });
          downstreamKind = await resolveDownstreamKindForQuotation(client, req.params.id);
        } finally {
          client.release();
        }
        updated = await pool.query<QuotationRow>(
          `update quotations set hod_status = 'approved', hod_reviewed_by = $2, hod_reviewed_at = now(),
                  confirmed_at = coalesce(confirmed_at, now()), downstream_kind = coalesce($3, downstream_kind), updated_at = now()
            where id = $1 and converted_invoice_id is null and converted_gm_id is null and converted_at is null
            returning *`,
          [req.params.id, req.user.userId, downstreamKind],
        );
      } else if (status === "rejected") {
        const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : "";
        if (!reason) return res.status(400).json({ error: "REASON_REQUIRED", message: "Rejection reason is required" });
        updated = await pool.query<QuotationRow>(
          `update quotations set hod_status = 'rejected', hod_reviewed_by = $2, hod_reviewed_at = now(), hod_comment = $3,
                  confirmed_at = coalesce(confirmed_at, now()), updated_at = now()
            where id = $1 and converted_invoice_id is null and converted_gm_id is null and converted_at is null
            returning *`,
          [req.params.id, req.user.userId, reason],
        );
      } else {
        // Pending = send back to the salesperson: clear the HOD decision AND the submit
        // (confirmed_at), so it sits in the user's Pending tab to edit / resubmit and does
        // not reappear in the HOD dashboard queue (which lists confirmed + undecided).
        updated = await pool.query<QuotationRow>(
          `update quotations set hod_status = null, hod_reviewed_by = null, hod_reviewed_at = null, hod_comment = null,
                  confirmed_at = null, updated_at = now()
            where id = $1 and converted_invoice_id is null and converted_gm_id is null and converted_at is null
            returning *`,
          [req.params.id],
        );
      }
      if (!updated.rows[0]) {
        return res.status(409).json({ error: "LOCKED", message: "Cannot update status. Quotation is already converted to an active Invoice or GM." });
      }
      notifyQuotationCreator(
        updated.rows[0],
        req.user.userId,
        status as "approved" | "rejected" | "pending",
        status === "rejected" ? updated.rows[0].hod_comment : null,
      );
      res.json({ success: true, data: mapQuotationRow(updated.rows[0]) });
    } catch (err: any) {
      console.error("Error updating quotation report status", err);
      res.status(500).json({ error: "InternalError", message: "Failed to update quotation status" });
    }
  });

  // ── IT Quotation Report (IT Manager dashboard) ──
  // Quotations created by the IT team (IT executives / IT managers — domain, hosting and
  // other service renewals), with their HOD status. Visible to IT manager, HOD and admin.
  // "IT team" = users holding an it_executive / it_manager role who are not admin / HOD
  // level (those hold every role and would pull in everyone's quotations).
  const IT_QUOTATION_VIEW_ROLES = new Set(["it_manager", "hod", "super_hod", "admin", "super_admin"]);
  const IT_TEAM_USERS_SQL = `
    select u.id::text as id, coalesce(u.full_name, u.name, u.username) as name
      from drm.users u
     where (u.role in ('it_manager', 'it_executive')
            or coalesce(u.roles, '{}'::text[]) && array['it_manager', 'it_executive']::text[])
       and u.role not in ('admin', 'super_admin', 'super_hod', 'hod')
       and not (coalesce(u.roles, '{}'::text[]) && array['admin', 'super_admin', 'super_hod', 'hod']::text[])`;

  // Products handled by the IT team. Matched case-insensitively against the
  // catalog name, product_id and line detail of a quotation item.
  const IT_PRODUCT_PATTERN =
    "domain|hosting|ssl|vps|server|php|version (upgrade|update)|e-?mail|\\.(com|net|org|pk)\\M";

  // Website products are sold by the sales team, not IT.
  const SALE_WEBSITE_PRODUCT_PATTERN = "web ?site|e-?commerce store|shopify|listing page";

  function canViewItQuotationReport(req: any): boolean {
    const roles = [req.user?.activeRoleId, req.user?.roleId, ...(req.user?.roles || [])]
      .filter(Boolean)
      .map((r: string) => String(r).toLowerCase());
    return roles.some((r) => IT_QUOTATION_VIEW_ROLES.has(r));
  }

  app.get("/api/reports/it-quotation-report", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      if (!canViewItQuotationReport(req)) {
        return res.status(403).json({ error: "FORBIDDEN", message: "Only IT Manager, HOD or Admin can view this report" });
      }
      await ensureQuotationTables();
      const ymd = /^\d{4}-\d{2}-\d{2}$/;
      const startDate = String(req.query.startDate ?? "");
      const endDate = String(req.query.endDate ?? "");
      if (!ymd.test(startDate) || !ymd.test(endDate)) {
        return res.status(400).json({ error: "BadRequest", message: "startDate and endDate are required (YYYY-MM-DD)" });
      }
      const status = String(req.query.status ?? "All");
      const createdBy = String(req.query.createdBy ?? "");
      const search = String(req.query.search ?? "").trim();
      const typeFilter = String(req.query.type ?? "All");

      const params: any[] = [startDate, endDate];
      const conds = [
        `q.created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Karachi')`,
        `q.created_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Karachi')`,
        `q.created_by in (select id from it_team)`,
        // Only quotations made as IT. People like Jannat/Fatima/Kainat hold
        // both sales_executive and it_executive: what they quote from their
        // sales role stays out. New quotations record the active role in
        // created_role; older ones (no role saved) are judged by their
        // products -- GM packages and website products never count, and at
        // least one line must be an IT product (domain, hosting, SSL, VPS).
        `(q.created_role in ('it_manager', 'it_executive')
          or (q.created_role is null
              and coalesce(q.downstream_kind, '') <> 'gm'
              and exists (select 1 from quotation_items s
                            left join drm.service_subservices ss on ss.id::text = s.product_id
                           where s.quotation_id = q.id
                             and concat_ws(' ', ss.name, s.product_id, s.detail) ~* '${IT_PRODUCT_PATTERN}')
              and not exists (select 1 from quotation_items s
                                left join drm.service_subservices ss on ss.id::text = s.product_id
                               where s.quotation_id = q.id
                                 and coalesce(ss.name, s.product_id, '') ~* '${SALE_WEBSITE_PRODUCT_PATTERN}')))`,
      ];
      if (/^[0-9a-f-]{36}$/i.test(createdBy)) {
        params.push(createdBy);
        conds.push(`q.created_by = $${params.length}`);
      }
      if (search) {
        params.push(`%${search}%`);
        conds.push(`(q.company ilike $${params.length} or exists (select 1 from quotation_items s
                       where s.quotation_id = q.id and s.detail ilike $${params.length}))`);
      }
      const statusExpr = `case when q.hod_status = 'approved' then 'Approved'
                               when q.hod_status = 'rejected' then 'Rejected'
                               else 'Pending' end`;

      const { rows } = await pool.query(
        `with it_team as (${IT_TEAM_USERS_SQL}),
              base as (
                select q.id, q.created_at, q.company, q.grand_total, q.pkr_total, q.dollar_rate,
                       q.quotation_type, q.hod_comment,
                       -- New vs Renewal: the type picked on the form when there is one (GM
                       -- packages); otherwise Renewal when the same customer already had an IT
                       -- quotation at least 30 days earlier, else New.
                       coalesce(nullif(initcap(btrim(q.quotation_type)), ''),
                         case when exists (
                           select 1 from quotations p
                            where p.id <> q.id
                              and p.created_at < q.created_at - interval '30 days'
                              and (p.customer_id = q.customer_id
                                   or lower(btrim(p.company)) = lower(btrim(q.company)))
                              and exists (select 1 from quotation_items s
                                            left join drm.service_subservices ss on ss.id::text = s.product_id
                                           where s.quotation_id = p.id
                                             and concat_ws(' ', ss.name, s.product_id, s.detail) ~* '${IT_PRODUCT_PATTERN}'))
                         then 'Renewal' else 'New' end) as kind,
                       -- Final PKR after the discount (discount_value is PKR, or % of the PKR
                       -- subtotal); pkr_total is often empty on IT quotations.
                       round(coalesce(q.pkr_total,
                         coalesce(q.sub_amount, q.grand_total, 0) * coalesce(nullif(q.dollar_rate, 0), 280)
                         - case when upper(coalesce(q.discount_type, '')) in ('PERCENT', 'PERCENTAGE')
                                then coalesce(q.sub_amount, q.grand_total, 0) * coalesce(nullif(q.dollar_rate, 0), 280)
                                     * coalesce(q.discount_value, 0) / 100
                                else coalesce(q.discount_value, 0) end)) as net_pkr, q.hod_reviewed_at, q.confirmed_at,
                       q.converted_invoice_id, q.converted_gm_id,
                       ${statusExpr} as status,
                       t.name as created_by_name,
                       (select coalesce(string_agg(distinct coalesce(nullif(s.detail, ''), ss.name), ', '), '')
                          from quotation_items s
                          left join drm.service_subservices ss on ss.id::text = s.product_id
                         where s.quotation_id = q.id) as services,
                       (select name from drm.users r where r.id::text = q.hod_reviewed_by::text) as reviewed_by_name
                  from quotations q
                  join it_team t on t.id = q.created_by
                 where ${conds.join(" and ")}
              )
         select * from base
          where ($${params.length + 1}::text = 'All' or kind = $${params.length + 1}::text)
          order by created_at desc limit 1000`,
        [...params, typeFilter === "New" || typeFilter === "Renewal" ? typeFilter : "All"],
      );

      const summary = { total: rows.length, Approved: 0, Pending: 0, Rejected: 0 } as Record<string, number>;
      for (const r of rows) summary[r.status] = (summary[r.status] || 0) + 1;
      const filtered = status === "Approved" || status === "Pending" || status === "Rejected"
        ? rows.filter((r) => r.status === status)
        : rows;

      const team = await pool.query(`${IT_TEAM_USERS_SQL} order by 2`);
      res.json({
        summary,
        team: team.rows,
        rows: filtered.map((r: any) => {
          // amounts after discount: PKR is the final figure, USD = PKR / rate
          const rate = Number(r.dollar_rate) || 280;
          const pkr = r.net_pkr != null ? Math.max(0, Number(r.net_pkr)) : null;
          const usd = pkr != null ? Math.round((pkr / rate) * 100) / 100 : Number(r.grand_total) || 0;
          return {
            id: r.id,
            date: r.created_at,
            company: r.company || "-",
            services: r.services || "-",
            quotationType: r.kind || null,
            createdBy: r.created_by_name || "-",
            amountUsd: usd,
            amountPkr: pkr,
            status: r.status,
            submitted: !!r.confirmed_at,
            hodComment: r.hod_comment || null,
            reviewedBy: r.reviewed_by_name || null,
            reviewedAt: r.hod_reviewed_at || null,
            converted: r.converted_invoice_id ? "Invoice" : r.converted_gm_id ? "GM" : null,
          };
        }),
      });
    } catch (err: any) {
      console.error("Error loading IT quotation report", err);
      res.status(500).json({ error: "InternalError", message: "Failed to load IT quotation report" });
    }
  });

  // IT renewals with no quotation: domains (drm.it_domains, which also holds every old-DRM
  // domain/hosting/SSL product) whose domain, hosting or SSL expires in the chosen range, where
  // the company has no IT quotation (domain / hosting / SSL ...) made from 90 days before that
  // expiry onwards. Same viewers as the IT Quotation Report.
  app.get("/api/reports/it-renewals-without-quotation", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      if (!canViewItQuotationReport(req)) {
        return res.status(403).json({ error: "FORBIDDEN", message: "Only IT Manager, HOD or Admin can view this report" });
      }
      await ensureQuotationTables();
      const ymd = /^\d{4}-\d{2}-\d{2}$/;
      const startDate = String(req.query.startDate ?? "");
      const endDate = String(req.query.endDate ?? "");
      if (!ymd.test(startDate) || !ymd.test(endDate)) {
        return res.status(400).json({ error: "BadRequest", message: "startDate and endDate are required (YYYY-MM-DD)" });
      }
      const { rows } = await pool.query(
        `with prod as (
           select d.id as domain_id, d.customer_id, d.domain_name, x.t as pro_type, x.ed::date as end_date
             from drm.it_domains d
            cross join lateral (values ('Domain', d.expiry_date), ('Hosting', d.hosting_expiry_date), ('SSL', d.ssl_expiry_date)) x(t, ed)
            where coalesce(d.status, 'Active') = 'Active'
              and x.ed is not null
              and x.ed::date between $1::date and $2::date
         ),
         per_domain as (
           select domain_id, customer_id, max(domain_name) as domain_name, min(end_date) as first_expiry,
                  json_agg(json_build_object('type', pro_type, 'expiry', to_char(end_date, 'YYYY-MM-DD')) order by end_date) as items
             from prod group by domain_id, customer_id
         ),
         it_qtn as (
           select q.id, q.customer_id, q.company, q.created_at
             from quotations q
            where exists (select 1 from quotation_items s
                            left join drm.service_subservices ss on ss.id::text = s.product_id
                           where s.quotation_id = q.id
                             and concat_ws(' ', ss.name, s.product_id, s.detail) ~* '${IT_PRODUCT_PATTERN}')
         )
         select pd.domain_id, pd.domain_name, pd.items,
                to_char(pd.first_expiry, 'YYYY-MM-DD') as first_expiry,
                (pd.first_expiry - (now() at time zone 'Asia/Karachi')::date) as days_left,
                c.id as customer_id, coalesce(nullif(trim(c.company_name), ''), nullif(trim(c.company), ''), '-') as company,
                c.drm_id, c.phone,
                (select max(q.created_at) from it_qtn q
                  where q.customer_id = c.id::text
                     or lower(btrim(q.company)) = lower(btrim(coalesce(nullif(trim(c.company_name), ''), c.company)))) as last_quotation_at
           from per_domain pd
           left join drm.customers c on c.id = pd.customer_id
          where not exists (
                  select 1 from it_qtn q
                   where (q.customer_id = pd.customer_id::text
                          or (c.id is not null and lower(btrim(q.company)) = lower(btrim(coalesce(nullif(trim(c.company_name), ''), c.company)))))
                     and q.created_at >= pd.first_expiry - interval '90 days')
          order by pd.first_expiry asc, company asc
          limit 2000`,
        [startDate, endDate],
      );
      const out = rows.map((r: any) => {
        const daysLeft = Number(r.days_left);
        return {
          id: r.domain_id,
          customerId: r.customer_id || null,
          company: r.company,
          drmId: r.drm_id || null,
          phone: r.phone || null,
          domain: r.domain_name || "-",
          items: r.items || [],
          firstExpiry: r.first_expiry,
          daysLeft,
          lastQuotationAt: r.last_quotation_at || null,
        };
      });
      res.json({
        summary: {
          domains: out.length,
          companies: new Set(out.map((r) => r.customerId || r.company)).size,
          expired: out.filter((r) => r.daysLeft < 0).length,
          upcoming: out.filter((r) => r.daysLeft >= 0).length,
        },
        rows: out,
      });
    } catch (error: any) {
      console.error("it-renewals-without-quotation error:", error?.message || error);
      res.status(500).json({ error: "Failed to load the report" });
    }
  });

  app.get("/api/sales/quotations/approved-for-gm", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      await ensureQuotationTables();
      const customerId = typeof req.query.customerId === "string" ? req.query.customerId : null;
      const params: unknown[] = [req.user.userId];
      let customerFilter = "";
      if (customerId && UUID_RE.test(customerId)) {
        params.push(customerId);
        customerFilter = ` and q.customer_id = $${params.length}`;
      }
      const result = await pool.query(
        `select q.id, q.company, q.customer_id, q.downstream_kind, q.grand_total, q.pkr_total, q.dollar_rate,
                q.created_at,
                coalesce(string_agg(distinct s.name, ', '), '') as service_names
           from quotations q
           left join quotation_items qi on qi.quotation_id = q.id
           left join drm.service_subservices s on s.id::text = qi.product_id
          where q.created_by = $1
            and q.hod_status = 'approved'
            and q.converted_gm_id is null
            and q.converted_invoice_id is null
            and (q.downstream_kind is null or q.downstream_kind = 'gm')
            ${customerFilter}
          group by q.id
          order by q.created_at desc
          limit 100`,
        params,
      );
      res.json({ success: true, data: result.rows });
    } catch (err: any) {
      console.error("Error listing approved GM quotations", err);
      res.status(500).json({ error: "InternalError", message: "Failed to list approved GM quotations" });
    }
  });

  app.get("/api/sales/quotations/open-product-ids", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      await ensureQuotationTables();
      const customerId = typeof req.query.customerId === "string" ? req.query.customerId : "";
      const excludeQuotationId =
        typeof req.query.excludeQuotationId === "string" ? req.query.excludeQuotationId : null;
      if (!UUID_RE.test(customerId)) {
        return res.status(400).json({ error: "VALIDATION_ERROR", message: "customerId is required" });
      }
      const params: unknown[] = [String(req.user.userId), customerId];
      let excludeSql = "";
      if (excludeQuotationId && UUID_RE.test(excludeQuotationId)) {
        params.push(excludeQuotationId);
        excludeSql = ` and q.id <> $${params.length}::uuid`;
      }
      const result = await pool.query(
        `select distinct qi.product_id as product_id,
                q.id as quotation_id,
                q.hod_status,
                q.company
           from quotations q
           join quotation_items qi on qi.quotation_id = q.id
          where q.created_by = $1
            and q.customer_id = $2
            and coalesce(q.converted_gm_id, '') = ''
            and coalesce(q.converted_invoice_id, '') = ''
            ${excludeSql}`,
        params,
      );
      const byProduct: Record<string, { quotationId: string; hodStatus: string | null; company: string }> = {};
      for (const row of result.rows) {
        if (row.product_id) {
          byProduct[row.product_id] = {
            quotationId: row.quotation_id,
            hodStatus: row.hod_status,
            company: row.company,
          };
        }
      }
      res.json({ success: true, data: byProduct });
    } catch (err: any) {
      console.error("Error listing open quotation products", err);
      res.status(500).json({ error: "InternalError", message: "Failed to load quotation products" });
    }
  });

  app.get("/api/sales/quotations/check-product", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      await ensureQuotationTables();
      const customerId = typeof req.query.customerId === "string" ? req.query.customerId : "";
      const productId = typeof req.query.productId === "string" ? req.query.productId : "";
      const excludeQuotationId =
        typeof req.query.excludeQuotationId === "string" ? req.query.excludeQuotationId : null;
      if (!UUID_RE.test(customerId) || !productId.trim()) {
        return res.status(400).json({ error: "VALIDATION_ERROR", message: "customerId and productId are required" });
      }
      const params: unknown[] = [String(req.user.userId), customerId, productId];
      let excludeSql = "";
      if (excludeQuotationId && UUID_RE.test(excludeQuotationId)) {
        params.push(excludeQuotationId);
        excludeSql = ` and q.id <> $${params.length}::uuid`;
      }
      const result = await pool.query(
        `select q.id, q.company, q.hod_status, q.created_at
           from quotations q
           join quotation_items qi on qi.quotation_id = q.id
          where q.created_by = $1
            and q.customer_id = $2
            and qi.product_id = $3
            and coalesce(q.converted_gm_id, '') = ''
            and coalesce(q.converted_invoice_id, '') = ''
            ${excludeSql}
          order by q.created_at desc
          limit 1`,
        params,
      );
      const row = result.rows[0];
      if (!row) {
        return res.json({ success: true, exists: false });
      }
      res.json({
        success: true,
        exists: true,
        quotation: {
          id: row.id,
          company: row.company,
          hodStatus: row.hod_status,
          createdAt: row.created_at,
        },
      });
    } catch (err: any) {
      console.error("Error checking existing quotation for product", err);
      res.status(500).json({ error: "InternalError", message: "Failed to check quotation" });
    }
  });

  app.get("/api/sales/quotations/eligible-products", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      await ensureQuotationTables();
      const customerId = typeof req.query.customerId === "string" ? req.query.customerId : "";
      if (!UUID_RE.test(customerId)) {
        return res.status(400).json({ error: "VALIDATION_ERROR", message: "customerId is required" });
      }
      const client = await pool.connect();
      try {
        const eligible = await listEligibleSubservicesForCustomer(client, customerId, String(req.user.userId));
        res.json({ success: true, data: eligible });
      } finally {
        client.release();
      }
    } catch (err: any) {
      console.error("Error listing eligible products", err);
      res.status(500).json({ error: "InternalError", message: "Failed to list eligible products" });
    }
  });

  app.post("/api/quotations", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      await ensureQuotationTables();
      const parsed = quotationBaseSchema.safeParse(req.body);
      if (!parsed.success) {
        const errorDetails = JSON.stringify(parsed.error.flatten(), null, 2);
        console.error("[QUOTATION] Validation failed:", errorDetails);
        return res.status(400).json({
          error: "VALIDATION_ERROR",
          message: "Validation failed for one or more fields",
          fields: parsed.error.flatten().fieldErrors,
        });
      }
      applyLineDiscounts(parsed.data);
      const discErr = discountError(parsed.data);
      if (discErr) return res.status(400).json({ error: "DISCOUNT_TOO_HIGH", message: discErr });

      const client = await pool.connect();
      try {
        await client.query("begin");
        const productIds = parsed.data.items.map((i) => i.productId).filter(Boolean);
        if (parsed.data.customerId) {
          for (const pid of productIds) {
            const dup = await findDuplicateQuotationForService(client, parsed.data.customerId, pid, null);
            if (dup) {
              await client.query("rollback");
              return res.status(409).json({ error: "DUPLICATE_QUOTATION_PRODUCT", message: duplicateQuotationMessage(dup) });
            }
          }
        }
        const eligibility = await validateQuotationItemsForCustomer(
          client,
          parsed.data.customerId,
          productIds,
          String(req.user.userId),
        );
        if (!eligibility.ok) {
          await client.query("rollback");
          return res.status(409).json({
            error: eligibility.code,
            message: eligibility.message,
          });
        }
        const workflow: QuotationWorkflowMeta = {
          downstreamKind: eligibility.downstreamKind,
          primaryFollowupId: eligibility.items[0]?.followupId ?? null,
          itemEligibility: eligibility.items,
        };
        const created = await insertQuotation(
          client,
          req.user.userId,
          parsed.data,
          workflow,
          (req.user as any).activeRoleId || req.user.roleId || null,
        );
        await markFollowupsConverted(client, parsed.data.customerId, productIds, req.user.userId, created.quotation.id);
        await client.query("commit");
        res.status(201).json({ success: true, data: created });
      } catch (err: any) {
        await client.query("rollback");
        console.error("[QUOTATION] Creation error:", err);
        res.status(500).json({
          error: "InternalError",
          message: err.message || "Failed to create quotation"
        });
      } finally {
        client.release();
      }
    } catch (err: any) {
      console.error("[QUOTATION] Outer creation error:", err);
      res.status(500).json({
        error: "InternalError",
        message: err.message || "Failed to create quotation"
      });
    }
  });

  app.put("/api/quotations/:id", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      await ensureQuotationTables();
      const parsed = quotationBaseSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: "VALIDATION_ERROR",
          fields: parsed.error.flatten().fieldErrors,
        });
      }
      applyLineDiscounts(parsed.data);
      const discErr = discountError(parsed.data);
      if (discErr) return res.status(400).json({ error: "DISCOUNT_TOO_HIGH", message: discErr });

      const client = await pool.connect();
      try {
        await client.query("begin");
        const existing = await client.query(`select hod_status, converted_invoice_id, converted_gm_id, created_by from quotations where id = $1`, [
          req.params.id,
        ]);
        const row = existing.rows[0];
        // A HOD editing someone else's quotation (e.g. one sent back after its GM was
        // deleted) is checked against the quotation creator's followups, not the HOD's.
        const ownerId = row && hasHodAccess(req) && row.created_by ? String(row.created_by) : String(req.user.userId);
        if (!row) {
          await client.query("rollback");
          return res.status(404).json({ error: "NotFound", message: "Quotation not found" });
        }
        if (row.hod_status === "approved" || row.converted_invoice_id || row.converted_gm_id) {
          await client.query("rollback");
          return res.status(409).json({ error: "LOCKED", message: "Approved or consumed quotations cannot be edited" });
        }
        const productIds = parsed.data.items.map((i) => i.productId).filter(Boolean);
        if (parsed.data.customerId) {
          for (const pid of productIds) {
            const dup = await findDuplicateQuotationForService(client, parsed.data.customerId, pid, String(req.params.id));
            if (dup) {
              await client.query("rollback");
              return res.status(409).json({ error: "DUPLICATE_QUOTATION_PRODUCT", message: duplicateQuotationMessage(dup) });
            }
          }
        }
        const legacyQuote = await client.query(
          `select 1 from migration_meta.migration_legacy_ids
            where modern_table = 'quotations' and modern_id = $1 limit 1`,
          [String(req.params.id)],
        );
        const eligibility = await validateQuotationItemsForCustomer(
          client,
          parsed.data.customerId,
          productIds,
          ownerId,
          { forQuotationId: req.params.id, allowWithoutFollowup: (legacyQuote.rowCount ?? 0) > 0 },
        );
        if (!eligibility.ok) {
          await client.query("rollback");
          return res.status(409).json({ error: eligibility.code, message: eligibility.message });
        }
        if (row.hod_status === "rejected") {
          await client.query(
            `update quotations set hod_status = null, hod_comment = null, hod_reviewed_by = null, hod_reviewed_at = null where id = $1`,
            [req.params.id],
          );
        }
        const workflow: QuotationWorkflowMeta = {
          downstreamKind: eligibility.downstreamKind,
          primaryFollowupId: eligibility.items[0]?.followupId ?? null,
          itemEligibility: eligibility.items,
        };
        const updated = await updateQuotation(client, req.params.id, parsed.data, workflow);
        if (!updated) {
          await client.query("rollback");
          return res.status(404).json({ error: "NotFound", message: "Quotation not found" });
        }
        await markFollowupsConverted(client, parsed.data.customerId, productIds, ownerId, updated.quotation.id);
        await client.query("commit");
        res.json({ success: true, data: updated });
      } catch (err) {
        await client.query("rollback");
        console.error("Error updating quotation", err);
        res.status(500).json({ error: "InternalError", message: "Failed to update quotation" });
      } finally {
        client.release();
      }
    } catch (err: any) {
      console.error("Error updating quotation (outer)", err);
      res.status(500).json({ error: "InternalError", message: "Failed to update quotation" });
    }
  });

  // Creator can remove their own quotation only while it's still truly
  // pending (never confirmed) — once confirmed it's in the HOD's queue and
  // shouldn't disappear out from under them. Matches the exact state the
  // dashboard widget's Delete button is shown for.
  app.delete("/api/quotations/:id", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      await ensureQuotationTables();
      const existing = await pool.query<QuotationRow>(`select * from quotations where id = $1`, [req.params.id]);
      if (!existing.rows[0]) return res.status(404).json({ error: "NotFound", message: "Quotation not found" });
      if (existing.rows[0].created_by !== req.user.userId) {
        return res.status(403).json({ error: "FORBIDDEN", message: "Only the quotation's creator can delete it" });
      }
      const ex = existing.rows[0] as any;
      // HOD-rejected quotations may also be deleted by their creator (unless already
      // turned into a GM / invoice).
      const isRejected = String(ex.hod_status ?? "").toLowerCase() === "rejected";
      if (ex.converted_gm_id || ex.converted_invoice_id) {
        return res.status(409).json({ error: "CONVERTED", message: "This quotation is already used for a GM / invoice" });
      }
      if (ex.confirmed_at && !isRejected) {
        return res.status(409).json({ error: "ALREADY_CONFIRMED", message: "A confirmed quotation can no longer be deleted" });
      }
      const client = await pool.connect();
      try {
        await client.query("begin");
        // Free the follow-up services this quotation had claimed, so they can be quoted again.
        await client.query(
          `update drm.followup_subservice_details set converted_quotation_id = null, converted_at = null
            where converted_quotation_id::text = $1::text`,
          [req.params.id],
        );
        await client.query(`delete from quotation_items where quotation_id = $1`, [req.params.id]);
        await client.query(`delete from quotations where id = $1`, [req.params.id]);
        await client.query("commit");
      } catch (err) {
        await client.query("rollback");
        throw err;
      } finally {
        client.release();
      }
      res.json({ success: true });
    } catch (err: any) {
      console.error("Error deleting quotation", err);
      res.status(500).json({ error: "InternalError", message: "Failed to delete quotation" });
    }
  });
}
