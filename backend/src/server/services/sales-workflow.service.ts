import type { PoolClient } from "pg";
import {
  isGmCatalogProductName,
  normalizeProductLabel,
  type DownstreamKind,
} from "../../shared/gm-package-catalog";

export const FOLLOWUP_ELIGIBILITY_DAYS = 60;

// IT / design / AI services are always invoice services, even when their name starts like a
// GM package ("Basic SSL (Starter)", "Standard DV SSL", "Basic Dynamic Website" start with
// "Basic" / "Standard"). Without this, two IT services on one quotation failed with
// "Cannot mix GM package lines and individual service lines".
export const INVOICE_ONLY_SERVICE_CODES = ["DOMAIN_HOSTING", "DESIGN_DEVELOPMENT", "AI_SERVICES"];
const isInvoiceOnlyServiceCode = (code: unknown) =>
  INVOICE_ONLY_SERVICE_CODES.includes(String(code || "").toUpperCase());

/** Labels used to classify one quotation line; IT-service lines count as invoice only. */
export function quotationLineLabels(row: { product_name?: unknown; detail?: unknown; service_code?: unknown }): string[] {
  if (isInvoiceOnlyServiceCode(row.service_code)) return ["__invoice_service__"];
  const parts: string[] = [];
  if (row.product_name) parts.push(String(row.product_name));
  if (row.detail) parts.push(String(row.detail));
  return parts;
}

const UUID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;

export type EligibleSubservice = {
  subserviceId: string;
  subserviceName: string;
  followupId: string;
  followupDetailId: string;
  eligibleUntil: string;
};

export type QuotationItemEligibility = {
  productId: string;
  productName: string;
  followupId: string | null;
  followupDetailId: string | null;
  downstreamSlice: DownstreamKind;
};

/** Legacy PHP: Alibaba-related lines could be quoted without a per-service follow-up. */
/**
 * No product may be quoted without a follow-up (user decision 2026-12-23): the old
 * exemption for Alibaba Product Posting / Minisite / Listing Page / Verified Supplier is
 * removed. The automatic Listing Page / Minisite invoices of a New GM do not use
 * quotations (gm-invoice-generation.service.ts), so they are unaffected.
 */
export function isQuotableWithoutFollowUp(_productName: string): boolean {
  return false;
}

export async function listEligibleSubservicesForCustomer(
  client: PoolClient,
  customerId: string,
  repUserId: string,
  opts?: { forQuotationId?: string | null },
): Promise<EligibleSubservice[]> {
  if (!UUID_RE.test(customerId) || !repUserId) return [];
  const forQuotationId =
    opts?.forQuotationId && UUID_RE.test(opts.forQuotationId) ? opts.forQuotationId : null;
  const res = await client.query(
    `select distinct on (d.subservice_id)
            d.subservice_id,
            s.name as subservice_name,
            f.id as followup_id,
            d.id as followup_detail_id,
            (d.created_at + interval '${FOLLOWUP_ELIGIBILITY_DAYS} days') as eligible_until
       from drm.followup_subservice_details d
       join drm.follow_ups f on f.id = d.followup_id
       join drm.service_subservices s on s.id = d.subservice_id
      where f.customer_id = $1
        and f.created_by = $2
        and coalesce(f.is_deleted, false) = false
        and d.created_at >= now() - interval '${FOLLOWUP_ELIGIBILITY_DAYS} days'
        and (
          d.converted_quotation_id is null
          or ($3::uuid is not null and d.converted_quotation_id = $3::uuid)
        )
      order by d.subservice_id, d.created_at desc, d.id desc`,
    [customerId, repUserId, forQuotationId],
  );
  return res.rows.map((r) => ({
    subserviceId: r.subservice_id,
    subserviceName: r.subservice_name,
    followupId: r.followup_id,
    followupDetailId: r.followup_detail_id,
    eligibleUntil: r.eligible_until,
  }));
}

export async function validateQuotationItemsForCustomer(
  client: PoolClient,
  customerId: string | null | undefined,
  productIds: string[],
  repUserId: string,
  // allowWithoutFollowup: old-DRM quotations being edited (they were made before the
  // follow-up rule existed) — a line with no follow-up is accepted without a link.
  opts?: { forQuotationId?: string | null; allowWithoutFollowup?: boolean },
): Promise<
  | { ok: true; items: QuotationItemEligibility[]; downstreamKind: DownstreamKind }
  | { ok: false; code: string; message: string; details?: unknown }
> {
  if (!customerId || !UUID_RE.test(customerId)) {
    return { ok: false, code: "CUSTOMER_REQUIRED", message: "A valid customer is required for quotation" };
  }
  const ids = Array.from(new Set(productIds.filter((id) => UUID_RE.test(id))));
  if (ids.length === 0) {
    return { ok: false, code: "ITEMS_REQUIRED", message: "At least one product is required" };
  }

  const namesRes = await client.query(
    `select ss.id, ss.name, sv.code as service_code
       from drm.service_subservices ss
       left join drm.services sv on sv.id = ss.service_id
      where ss.id = any($1::uuid[])`,
    [ids],
  );
  const nameById = new Map<string, string>(namesRes.rows.map((r) => [r.id, r.name]));
  const serviceCodeById = new Map<string, string>(namesRes.rows.map((r) => [r.id, r.service_code]));
  const sliceOf = (productId: string, productName: string): DownstreamKind =>
    isInvoiceOnlyServiceCode(serviceCodeById.get(productId))
      ? "invoice"
      : isGmCatalogProductName(productName) ? "gm" : "invoice";
  // The quotation builder's product picker (frontend/src/pages/quotation.tsx)
  // flattens any top-level drm.services row with zero sub-services directly
  // into the selectable list, using the top-level service's own id (e.g. a
  // legacy "LEGACY_SVC_*"-coded catalog entry like "Alibaba Product Posting"
  // or "SEO" that was never broken out into real sub-services) — confirmed
  // 29 of the 35 LEGACY_SVC_* services have none. Without this fallback,
  // picking any of them rejected with "Unknown product" and the quotation
  // was silently discarded (an earlier bug in quotation.tsx's handleSave hid
  // this error entirely — see that file's save handler for the fix).
  const missingIds = ids.filter((id) => !nameById.has(id));
  if (missingIds.length > 0) {
    const topLevelRes = await client.query(
      `select id, name, code from drm.services where id = any($1::uuid[])`,
      [missingIds],
    );
    for (const row of topLevelRes.rows) {
      nameById.set(row.id, row.name);
      serviceCodeById.set(row.id, row.code);
    }
  }
  for (const id of ids) {
    if (!nameById.has(id)) {
      return { ok: false, code: "INVALID_PRODUCT", message: `Unknown product ${id}` };
    }
  }

  const eligible = await listEligibleSubservicesForCustomer(client, customerId, repUserId, opts);
  const eligibleBySub = new Map(eligible.map((e) => [e.subserviceId, e]));

  const items: QuotationItemEligibility[] = [];
  let gmCount = 0;
  let invoiceCount = 0;

  for (const productId of ids) {
    const productName = nameById.get(productId)!;
    if (isQuotableWithoutFollowUp(productName)) {
      const slice: DownstreamKind = sliceOf(productId, productName);
      if (slice === "gm") gmCount++;
      else invoiceCount++;
      items.push({
        productId,
        productName,
        followupId: null,
        followupDetailId: null,
        downstreamSlice: slice,
      });
      continue;
    }
    let match = eligibleBySub.get(productId);
    if (!match && opts?.forQuotationId) {
      const pn = normalizeProductLabel(productName);
      match =
        eligible.find((e) => normalizeProductLabel(e.subserviceName) === pn) ??
        eligible.find((e) => {
          const en = normalizeProductLabel(e.subserviceName);
          return pn.startsWith(en) || en.startsWith(pn);
        });
    }
    if (!match && opts?.allowWithoutFollowup) {
      const slice: DownstreamKind = sliceOf(productId, productName);
      if (slice === "gm") gmCount++;
      else invoiceCount++;
      items.push({ productId, productName, followupId: null, followupDetailId: null, downstreamSlice: slice });
      continue;
    }
    if (!match) {
      return {
        ok: false,
        code: "NO_FOLLOWUP_ELIGIBILITY",
        message: `You have no follow-up within ${FOLLOWUP_ELIGIBILITY_DAYS} days for: ${productName}. Add follow-up for this service first.`,
      };
    }
    const slice: DownstreamKind = sliceOf(productId, productName);
    if (slice === "gm") gmCount++;
    else invoiceCount++;
    items.push({
      productId,
      productName,
      followupId: match.followupId,
      followupDetailId: match.followupDetailId,
      downstreamSlice: slice,
    });
  }

  if (gmCount > 0 && invoiceCount > 0) {
    return {
      ok: false,
      code: "MIXED_DOWNSTREAM",
      message: "Cannot mix GM package lines and individual service lines on one quotation",
    };
  }

  const downstreamKind: DownstreamKind = gmCount > 0 ? "gm" : "invoice";
  return { ok: true, items, downstreamKind };
}

export async function loadQuotationRow(client: PoolClient, quotationId: string) {
  const res = await client.query(`select * from quotations where id = $1`, [quotationId]);
  return res.rows[0] ?? null;
}

export function classifyDownstreamFromLineLabels(labels: string[]): DownstreamKind | null {
  let gm = 0;
  let inv = 0;
  for (const raw of labels) {
    const label = String(raw || "").trim();
    if (!label) continue;
    if (isGmCatalogProductName(label)) gm++;
    else inv++;
  }
  if (gm > 0 && inv > 0) return null;
  if (gm > 0) return "gm";
  if (inv > 0) return "invoice";
  return null;
}

export async function resolveDownstreamKindForQuotation(
  client: PoolClient,
  quotationId: string,
): Promise<DownstreamKind | null> {
  const items = await client.query(
    `select qi.detail,
            -- old-DRM quotations keep the product name in product_id
            coalesce(s.name, case when qi.product_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-' then qi.product_id end) as product_name,
            coalesce(sv.code, tsv.code) as service_code
       from quotation_items qi
       left join drm.service_subservices s on s.id::text = qi.product_id
       left join drm.services sv on sv.id = s.service_id
       left join drm.services tsv on tsv.id::text = qi.product_id
      where qi.quotation_id = $1`,
    [quotationId],
  );
  const labels = items.rows.flatMap((row) => quotationLineLabels(row));
  return classifyDownstreamFromLineLabels(labels);
}

export async function inferDownstreamKindFromQuotation(
  client: PoolClient,
  quotationId: string,
): Promise<DownstreamKind | null> {
  const fromLines = await resolveDownstreamKindForQuotation(client, quotationId);
  if (fromLines) return fromLines;
  const q = await loadQuotationRow(client, quotationId);
  if (q?.downstream_kind === "gm" || q?.downstream_kind === "invoice") {
    return q.downstream_kind;
  }
  return null;
}

export async function assertQuotationForGmCreate(
  client: PoolClient,
  quotationId: string,
  customerId: string | null,
  packageName: string,
  actorUserId: string,
): Promise<{ ok: true; quotation: any } | { ok: false; message: string; code: string }> {
  const q = await loadQuotationRow(client, quotationId);
  if (!q) return { ok: false, code: "NOT_FOUND", message: "Quotation not found" };
  if (q.hod_status !== "approved") {
    return { ok: false, code: "NOT_APPROVED", message: "Quotation is not HOD-approved" };
  }
  if (q.converted_gm_id || q.converted_invoice_id) {
    return { ok: false, code: "ALREADY_CONSUMED", message: "Quotation has already been used" };
  }
  if (customerId && q.customer_id && q.customer_id !== customerId) {
    return { ok: false, code: "CUSTOMER_MISMATCH", message: "Quotation does not belong to this customer" };
  }
  const kind = await inferDownstreamKindFromQuotation(client, quotationId);
  if (kind !== "gm") {
    return { ok: false, code: "NOT_GM_QUOTATION", message: "Quotation is not eligible for GM creation" };
  }
  const dup = await client.query(
    `select id from drm.gm_entries where quotation_id = $1 and coalesce(is_deleted, false) = false limit 1`,
    [quotationId],
  );
  if (dup.rowCount) {
    return { ok: false, code: "DUPLICATE_GM", message: "A GM already exists for this quotation" };
  }
  const revalid = await revalidateStoredQuotationEligibility(client, quotationId);
  if (!revalid.ok) return revalid;
  void packageName;
  void actorUserId;
  return { ok: true, quotation: q };
}

// skipFollowup: HOD approval. The 60-day follow-up rule is the sales person's, checked when
// they create / edit / confirm the quotation; the HOD must not be blocked because that
// follow-up has since aged out. Products and customer are still checked.
export async function revalidateStoredQuotationEligibility(
  client: PoolClient,
  quotationId: string,
  opts?: { skipFollowup?: boolean },
): Promise<{ ok: true } | { ok: false; message: string; code: string }> {
  const q = await loadQuotationRow(client, quotationId);
  if (!q?.customer_id) return { ok: false, code: "NO_CUSTOMER", message: "Quotation has no customer" };
  const items = await client.query(
    `select product_id from quotation_items where quotation_id = $1 order by created_at`,
    [quotationId],
  );
  const productIds = items.rows.map((r) => r.product_id).filter(Boolean);
  // Quotations migrated from the old DRM store the product *name* in product_id
  // ("Basic Plus Package", "KWA-KAP package"), not a catalog id, and were made without
  // the new follow-up eligibility rule. Old DRM let them go to the HOD as they were:
  // keep that — they only need at least one line. New-app quotations are unchanged.
  const hasCatalogIds = productIds.some((id) => UUID_RE.test(String(id)));
  const legacy = await client.query(
    `select 1 from migration_meta.migration_legacy_ids
      where modern_table = 'quotations' and modern_id = $1 limit 1`,
    [quotationId],
  );
  const isLegacy = (legacy.rowCount ?? 0) > 0;
  if (!hasCatalogIds && productIds.length > 0 && isLegacy) return { ok: true };
  // Old-DRM quotations (also after an edit maps their names to catalog ids) were made
  // without the follow-up rule — same allowance as the edit (PUT) path.
  const check = await validateQuotationItemsForCustomer(client, q.customer_id, productIds, q.created_by, {
    forQuotationId: quotationId,
    allowWithoutFollowup: isLegacy || !!opts?.skipFollowup,
  });
  if (!check.ok) return { ok: false, code: check.code, message: check.message };
  return { ok: true };
}

/**
 * Duplicate-quotation guard (same customer + same service). Blocks when another quotation
 * for that service on that customer is still open (not rejected, not used, made in the last
 * 60 days), or was turned
 * into an invoice / GM within the last DUPLICATE_QUOTATION_DAYS days — whoever made it.
 * Old-DRM quotations store the product *name* in product_id, so they match by name too.
 */
export const DUPLICATE_QUOTATION_DAYS = 30;
export async function findDuplicateQuotationForService(
  client: PoolClient,
  customerId: string | null | undefined,
  productId: string,
  excludeQuotationId?: string | null,
): Promise<{ id: string; company: string | null; productName: string; converted: boolean; invoiceNumber: string | null } | null> {
  if (!customerId || !UUID_RE.test(String(customerId)) || !productId) return null;
  const res = await client.query(
    `with p as (
       select coalesce(
         (select name from drm.service_subservices where id::text = $2),
         (select name from drm.services where id::text = $2),
         $2) as name
     )
     select q.id::text, q.company, p.name as product_name,
            (q.converted_invoice_id is not null or q.converted_gm_id is not null or q.converted_at is not null) as converted,
            (select i.invoice_number from drm.invoices i where i.id::text = q.converted_invoice_id::text limit 1) as invoice_number
       from quotations q
       join quotation_items qi on qi.quotation_id = q.id
       cross join p
      where q.customer_id::text = $1::text
        and (qi.product_id = $2 or lower(btrim(qi.product_id)) = lower(btrim(p.name)))
        and lower(coalesce(q.hod_status, '')) <> 'rejected'
        and ($3::text is null or q.id::text <> $3::text)
        and (
          -- still open: only recent ones (old-DRM quotations left "Pending" for months are stale)
          ((q.converted_invoice_id is null and q.converted_gm_id is null and q.converted_at is null)
            and q.created_at >= now() - interval '60 days')
          or (coalesce(q.converted_at, q.updated_at) >= now() - ($4::int * interval '1 day')
              -- A Paid or Cancelled invoice does not block: the customer may buy the same
              -- service again as often as needed. Only a still-open (Draft / Sent) invoice does.
              and not exists (select 1 from drm.invoices i
                                where i.id::text = q.converted_invoice_id::text
                                  and i.status::text in ('Paid', 'Cancelled')))
        )
      order by q.created_at desc
      limit 1`,
    [String(customerId), String(productId), excludeQuotationId ?? null, DUPLICATE_QUOTATION_DAYS],
  );
  const r = res.rows[0];
  if (!r) return null;
  return { id: r.id, company: r.company, productName: r.product_name, converted: !!r.converted, invoiceNumber: r.invoice_number ?? null };
}

export function duplicateQuotationMessage(d: { productName: string; converted: boolean; invoiceNumber: string | null }): string {
  return d.converted
    ? `"${d.productName}" for this customer was already invoiced${d.invoiceNumber ? ` (${d.invoiceNumber})` : ""} in the last ${DUPLICATE_QUOTATION_DAYS} days. A duplicate quotation is not allowed.`
    : `An open quotation for "${d.productName}" already exists on this customer. Use that quotation instead of making a duplicate.`;
}

export async function assertQuotationForInvoiceCreate(
  client: PoolClient,
  quotationId: string,
  customerId: string | null,
  actorUserId: string,
): Promise<{ ok: true; quotation: any } | { ok: false; message: string; code: string }> {
  const q = await loadQuotationRow(client, quotationId);
  if (!q) return { ok: false, code: "NOT_FOUND", message: "Quotation not found" };
  if (q.created_by !== actorUserId) {
    return { ok: false, code: "FORBIDDEN", message: "Invoice must use your own quotation" };
  }
  if (q.hod_status !== "approved") {
    return { ok: false, code: "NOT_APPROVED", message: "Quotation is not HOD-approved" };
  }
  {
    // Same customer + same service already invoiced / quoted (e.g. an old-DRM quotation and a
    // new one for the same "product posting") -> no second invoice.
    const items = await client.query(`select product_id from quotation_items where quotation_id = $1`, [quotationId]);
    for (const it of items.rows) {
      const dup = await findDuplicateQuotationForService(client, q.customer_id, String(it.product_id || ""), quotationId);
      if (dup) return { ok: false, code: "DUPLICATE_QUOTATION_PRODUCT", message: duplicateQuotationMessage(dup) };
    }
  }
  if (q.converted_invoice_id || q.converted_gm_id) {
    return { ok: false, code: "ALREADY_CONSUMED", message: "Quotation has already been used" };
  }
  if (customerId && q.customer_id && q.customer_id !== customerId) {
    return { ok: false, code: "CUSTOMER_MISMATCH", message: "Quotation does not belong to this customer" };
  }
  const kind = await inferDownstreamKindFromQuotation(client, quotationId);
  if (kind !== "invoice") {
    return { ok: false, code: "NOT_INVOICE_QUOTATION", message: "Use the GM workflow for package quotations" };
  }
  const revalid = await revalidateStoredQuotationEligibility(client, quotationId);
  if (!revalid.ok) return revalid;
  return { ok: true, quotation: q };
}
