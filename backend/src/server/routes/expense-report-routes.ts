/**
 * Audit Reports → Expense Report (2026-12-23, user spec). Admin only.
 *
 *   GET /api/audit-reports/expense-report?start=&end=&office=
 *   GET /api/audit-reports/expense-report/detail?key=&start=&end=&office=
 *
 * Tab "webexcels" (PKR)
 *   In : Staff loan repayments (Loan Received); VAS / department invoice payments by service type (pro-rata by invoice items; method in detail) (old webxl_payments + new ledger
 *        'Invoice Payment' credits not copied from it), AB Received (Balance Report bank
 *        balance: old webxl_bank_balance + drm.bank_balance_entries).
 *   Out: office expenses by expense head (drm.office_expenses holds old + new rows; old rows
 *        keep the head as text "Parent / Head"), donations. Expense cheques are not counted.
 *        Items bought on a company credit card are "Not counted" (the card bill is counted).
 *        Business Development (dollar cheques for Alibaba) is "Not counted": Alibaba tab has them.
 * Tab "alibaba" (PKR, USD alongside)
 *   In : full GMs paid Cash Received / Online Paid (old GMs before Feb 2024 had no payment
 *        status — counted), Partial GM installments (Cash / Online), Loan GM installments
 *        returned. Customer cheques are recorded by Accounts as Cash Received.
 *   Info (not counted): Customer Paid (customer topped up Alibaba directly), Pending,
 *        Refund, installments marked Extra Discount (already in Extra Discount).
 *   Out: Loan GMs (full amount), Extra Discount of every GM (also Customer Paid ones),
 *        Cheque System "For Dollar" cheques.
 * GMs: not deleted / rejected / cancelled / withdrawn; dated by creation (Pakistan date);
 * installments by receipt date. Office: expense office, else the seller's / invoice maker's
 * branch; AB Received and dollar cheques are company level (no office).
 */
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { normalizeRole } from "../utils/role-utils";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isAdmin(req: Request): boolean {
  const u = req.user as any;
  if (!u || u.impersonatorId) return false;
  const role = normalizeRole(u.activeRoleId || u.roleId || "");
  return role === "admin" || role === "super_admin";
}

/** Old text number -> numeric ("1,000" -> 1000, junk -> 0). */
const NUM = (c: string) =>
  `coalesce(substring(replace(${c}::text, ',', '') from '-?[0-9]+(?:[.][0-9]+)?')::numeric, 0)`;
/** Integer text -> bigint (NULL when not an integer). */
const INT = (c: string) => `(CASE WHEN ${c} ~ '^\\s*-?[0-9]+\\s*$' THEN trim(${c})::bigint END)`;
/** 'YYYY-MM-DD...' text -> date (NULL when not a date). */
const TDAY = (c: string) => `(CASE WHEN ${c}::text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' AND left(${c}::text, 4) <> '0000' THEN left(${c}::text, 10)::date END)`;
/** New-app timestamp (server-local, no tz) -> Pakistan date. */
const PK_DAY = (c: string) => `(((${c}) AT TIME ZONE current_setting('TimeZone')) AT TIME ZONE 'Asia/Karachi')::date`;
/** Office group used by the filter (raw office kept for the detail rows). */
const OFFICE = (c: string) => `(CASE
  WHEN ${c} IS NULL THEN 'Company'
  WHEN ${c} ~* 'gujranwala' THEN 'Gujranwala'
  WHEN ${c} ~* 'wazirabad' THEN 'Wazirabad'
  WHEN ${c} ~* 'karachi' THEN 'Karachi'
  WHEN ${c} ~* 'lahore|raya|gul[bp]' THEN 'Lahore'
  WHEN ${c} ~* 'sialkot' THEN 'Sialkot'
  WHEN btrim(${c}) ~* '^main$' THEN 'Main (old)'
  WHEN btrim(${c}) = '' THEN 'Not set'
  ELSE initcap(btrim(${c})) END)`;
const GM_OK = `coalesce(g.is_deleted, false) = false
  AND lower(coalesce(g.status::text, '')) NOT IN ('rejected', 'cancelled', 'withdrawn')`;
const IS_LOAN = `coalesce(g.is_loan, 0) <> 0`;
const IS_PARTIAL = `coalesce(g.is_partial_payment, 0) <> 0`;
const GM_PARTY = `coalesce(nullif(btrim(split_part(g.company_name, '•', 1)), ''), g.company_name)`;
/** Installment method -> in / info. */
const RCPT_METHOD = `coalesce(nullif(btrim(r.method), ''), 'Not set')`;

/** VAS payment method Free / Delay -> not counted (no money received). Uses lateral m.label. */
const VAS_NOT_MONEY = `m.label IN ('Free', 'Delay')`;
const VAS_DIR = `CASE WHEN ${VAS_NOT_MONEY} THEN 'info' ELSE 'in' END`;
const VAS_GRP = `CASE WHEN ${VAS_NOT_MONEY} THEN 'Not counted' ELSE 'VAS Payments' END`;

/**
 * VAS service type from an invoice item name (free text in both DRMs). Order matters.
 * Domain / Hosting / SSL cover every product of the "Domain Hosting" service (as the IT
 * Domain / Hosting / SSL Invoices report): host disks, ccTLDs, "1 Year", "On Request".
 * "VAT"/"VATS" = Alibaba VA Trade Service (postings + RFQs), not tax.
 */
const VAS_SVC = (c: string) => `(CASE
  WHEN ${c} ~* 'alibaba|minisite|listing page|\\mvats?\\M|rfq|product posting' THEN 'Alibaba Services'
  WHEN ${c} ~* 'ssl' THEN 'SSL'
  WHEN ${c} ~* 'host|disk|vps|server|e-?mail' THEN 'Hosting / VPS / Email'
  WHEN ${c} ~* 'domain|cctld|\\.(com|pk|net|org|co|uk)\\M|^\\s*1 year\\s*$|^\\s*on request' THEN 'Domain'
  WHEN ${c} ~* 'website|web application|e-?commerce|shopify|etsy|ebay|store|xlserp|management system' THEN 'Websites & Stores'
  WHEN ${c} ~* '\\mai\\M|leads agent|desingerly' THEN 'AI Products'
  WHEN ${c} ~* 'design|logo|catalog|brochure|photo|video|social|\\mseo\\M|\\msmo\\M|meta|google' THEN 'Design & Marketing'
  ELSE 'Other' END)`;
/** New-app invoice items JSON and an item's name ("Service" = generic: use productId / detail). */
const NEW_ITEMS_JSON = `(CASE WHEN inv.items ~ '^\\s*\\[' THEN inv.items::jsonb ELSE '[]'::jsonb END)`;
const NEW_ITEM_NAME = `coalesce(nullif(nullif(btrim(e->>'name'), ''), 'Service'),
                 CASE WHEN e->>'productId' !~ '^[0-9a-f-]{36}$' THEN e->>'productId' END, e->>'detail', '')`;
/** New-app customer -> its old DRM com_id (one row at most). */
const CUSTOMER_LEGACY_ID = (c: string) => `
  SELECT min(lm.legacy_id) AS legacy_id FROM migration_meta.migration_legacy_ids lm
   WHERE lm.modern_table = 'customers' AND lm.legacy_table = 'webxl_company' AND lm.modern_id = ${c}::text`;
/** Domain in an item detail (as the IT DHS report), lower-case, no www. / path. */
const DOMAIN_OF = (c: string) => `nullif(lower(regexp_replace(regexp_replace(substring(coalesce(${c}, '') from '([a-zA-Z0-9][a-zA-Z0-9-]*(\\.[a-zA-Z0-9-]+)*\\.[a-zA-Z]{2,})'), '^www\\.', '', 'i'), '/.*$', '')), '')`;
const CNAME = (c: string) => `lower(regexp_replace(coalesce(${c}, ''), '[^a-zA-Z0-9]', '', 'g'))`;
/**
 * Renewal / New tag for Domain, Hosting and SSL payment lines (other services: NULL), the same
 * rule as IT → Domain / Hosting / SSL Invoices: Renewal when the old DRM marked it renewal, the
 * new-app quotation is Renewal, a not-rejected invoice 30+ days before this invoice had the same
 * domain, or the same customer / company name and service, or the domain was in the IT Domains
 * list 30+ days before. hist keys: c:<com_id>|svc, n:<company>|svc, d:<domain>.
 */
const RENEWABLE = `'Domain', 'Hosting / VPS / Email', 'SSL'`;
const RENEWAL_BY_HISTORY = (invDay: string) => `least(h1.first_d, h2.first_d, h3.first_d, itd.since) <= (${invDay}) - 30`;
const HIST_JOINS = (ckey: string, cname: string) => `
    LEFT JOIN hist h1 ON h1.k = 'c:' || (${ckey}) || '|' || s.svc
    LEFT JOIN hist h2 ON h2.k = 'n:' || ${CNAME(cname)} || '|' || s.svc AND ${CNAME(cname)} <> ''
    LEFT JOIN hist h3 ON h3.k = 'd:' || s.dom
    LEFT JOIN itd ON itd.dom = s.dom`;
const VAS_TAG_LEGACY = `CASE WHEN NOT (${VAS_NOT_MONEY}) AND s.svc IN (${RENEWABLE})
           THEN CASE WHEN btrim(coalesce(i.domain_renewal::text, '')) = '1'
                       OR ${RENEWAL_BY_HISTORY(`coalesce(${TDAY("i.create_date")}, ${TDAY("p.create_date")})`)}
                     THEN 'Renewal' ELSE 'New' END END`;
const VAS_TAG_NEW = `CASE WHEN NOT (${VAS_NOT_MONEY}) AND s.svc IN (${RENEWABLE})
           THEN CASE WHEN initcap(btrim(coalesce(q.quotation_type, ''))) = 'Renewal'
                       OR ${RENEWAL_BY_HISTORY(PK_DAY("inv.created_at"))}
                     THEN 'Renewal' ELSE 'New' END END`;

/** Pseudo department for AI products (no old DRM department; user decision 2026-12-24). */
const AI_DEP = -1;
/**
 * Final department of an item: AI Products -> AI Department; a known department as is;
 * none / 0 -> by service type and item name (user decision 2026-12-24): Domain / Hosting / SSL
 * -> IT; Alibaba minisite / listing -> Development, other Alibaba ("VAT" = VA Trade Service,
 * posting) -> Posting; video -> Media; SMO / SEO / social / Meta / Google -> SEO/SMM; other
 * design, websites -> Development.
 */
const DEP_FINAL = (rawDep: string, item: string) => `(CASE
    WHEN ${VAS_SVC(item)} = 'AI Products' THEN ${AI_DEP}
    WHEN coalesce(${rawDep}, 0) <> 0 THEN ${rawDep}
    WHEN ${VAS_SVC(item)} IN (${RENEWABLE}) THEN 13
    WHEN ${VAS_SVC(item)} = 'Alibaba Services' THEN CASE WHEN ${item} ~* 'minisite|listing' THEN 10 ELSE 9 END
    WHEN ${item} ~* 'video|documentary' THEN 24
    WHEN ${item} ~* '\\msmo\\M|\\mseo\\M|social|meta|google' THEN 8
    WHEN ${VAS_SVC(item)} IN ('Design & Marketing', 'Websites & Stores') THEN 10
    END)`;
/**
 * VAS department of an invoice item (as the Balance Report): new-app product -> its service's
 * dep_id (or LEGACY-N), else the item name / detail -> old DRM quotation service dep_id.
 * Labels: the Balance Report's for 13 / 10 / 9 / 8, else the old DRM department name.
 */
const DEPT_LABEL = (dep: string) => `(CASE (${dep})
    WHEN ${AI_DEP} THEN 'AI Department'
    WHEN 13 THEN 'IT Department' WHEN 10 THEN 'Development Department'
    WHEN 9 THEN 'Posting Department' WHEN 8 THEN 'SEO/SMM Department'
    ELSE coalesce((SELECT dn.name FROM dep_names dn WHERE dn.id = (${dep})), 'No department') END)`;
const VAS_SUB = `CASE WHEN ${VAS_NOT_MONEY} THEN NULL ELSE ${DEPT_LABEL("s.dep")} END`;

/** Payment line -> service rows; a payment is split pro-rata by its invoice items' PKR. */
const VAS_UNSPLIT = 'Other / not itemised';
const VAS_SHARE_COLS = (itemsSql: string) => `
  SELECT svc, dep, CASE WHEN tot > 0 THEN w / tot ELSE 1.0 / cnt END AS share, coalesce(dom, inv_dom) AS dom, items
    FROM (SELECT svc, dep, sum(w) AS w, max(dom) AS dom, sum(sum(w)) OVER () AS tot, count(*) OVER () AS cnt,
                 string_agg(DISTINCT nullif(btrim(regexp_replace(nm, '<[^>]*>|\\s+', ' ', 'g')), ''), ' + ') AS items,
                 max(max(dom)) OVER () AS inv_dom
            FROM (${itemsSql}) it GROUP BY svc, dep) g`;
const VAS_KEY = `CASE WHEN ${VAS_NOT_MONEY} THEN 'vas:' || m.label
    ELSE 'vas:' || ${DEPT_LABEL("s.dep")} || ' › ' || coalesce(s.svc, '${VAS_UNSPLIT}') END`;
const VAS_LABEL2 = `CASE WHEN ${VAS_NOT_MONEY} THEN m.label || ' · VAS invoice' ELSE coalesce(s.svc, '${VAS_UNSPLIT}') END AS label`;
const VAS_DETAIL = (receipt: string) => `m.label || coalesce(' · Rcpt ' || nullif(nullif(btrim(${receipt}::text), ''), '0'), '')
         || CASE WHEN coalesce(s.share, 1) < 0.9999 THEN ' · ' || round(s.share * 100) || '% of payment' ELSE '' END`;

/**
 * Every money line of both tabs. Columns: tab, dir (in/out/info), grp, key, label,
 * office_raw, d, pkr, usd, ref, party, detail, by_user, tag (Renewal / New on Domain, Hosting, SSL),
 * sub (VAS department; services are the lines under it), items (VAS: invoice item names sold). $1 start, $2 end (dates).
 */
const LINES_SQL = `
WITH svc_dep AS (
  -- old DRM service name -> department
  SELECT lower(rtrim(qs.name::text)) AS k, min(${INT("qs.dep_id::text")}) AS dep
    FROM legacy_archive.webxl_quotation_services qs GROUP BY 1
), prod_dep AS (
  -- new-app product id -> department
  SELECT id, min(dep) AS dep FROM (
    SELECT x.id::text AS id, coalesce(x.dep_id, substring(x.project_department from '^LEGACY-([0-9]+)$')::int) AS dep
      FROM (SELECT id, dep_id, project_department FROM drm.services
            UNION ALL SELECT id, dep_id, project_department FROM drm.service_subservices
            UNION ALL SELECT id, dep_id, project_department FROM drm.service_sub_subservices) x) y
   WHERE dep IS NOT NULL GROUP BY 1
), dep_names AS (
  SELECT DISTINCT ON (${INT("d.id::text")}) ${INT("d.id::text")} AS id, btrim(d.name::text) AS name
    FROM legacy_archive.webxl_department d ORDER BY ${INT("d.id::text")}
), hist_src AS (
  -- Every not-rejected invoice line of both DRMs (customer key = old DRM com_id; new-app
  -- customers mapped back through the migration ids), for the Renewal tag.
  SELECT i.com_id::text AS ckey, ${CNAME("i.cname::text")} AS cname, ${VAS_SVC("ii.item::text")} AS svc,
         ${DOMAIN_OF("ii.detail::text")} AS dom, ${TDAY("i.create_date")} AS d
    FROM legacy_archive.webxl_invoice i
    JOIN legacy_archive.webxl_invoice_item ii ON ii.invoice_id::text = i.invoice_id::text
   WHERE NOT (btrim(coalesce(i.hod::text, '')) = 'Cancel' OR btrim(coalesce(i.account::text, '')) IN ('Not Pay', 'Rejected'))
  UNION ALL
  SELECT coalesce(cm.legacy_id, inv.customer_id::text), ${CNAME("inv.customer_name")}, ${VAS_SVC(NEW_ITEM_NAME)},
         ${DOMAIN_OF("e->>'detail'")}, ${PK_DAY("inv.created_at")}
    FROM drm.invoices inv
    LEFT JOIN LATERAL (${CUSTOMER_LEGACY_ID("inv.customer_id")}) cm ON true
    CROSS JOIN LATERAL jsonb_array_elements(${NEW_ITEMS_JSON}) e
   WHERE coalesce(inv.is_deleted, false) = false
     AND inv.status::text <> 'Cancelled' AND lower(inv.status::text) NOT LIKE '%reject%'
     AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lm
                      WHERE lm.modern_table = 'invoices' AND lm.modern_id = inv.id::text)
), hist AS (
  SELECT 'c:' || ckey || '|' || svc AS k, min(d) AS first_d FROM hist_src
   WHERE svc IN (${RENEWABLE}) AND ckey IS NOT NULL GROUP BY 1
  UNION ALL
  SELECT 'n:' || cname || '|' || svc, min(d) FROM hist_src WHERE svc IN (${RENEWABLE}) AND cname <> '' GROUP BY 1
  UNION ALL
  SELECT 'd:' || dom, min(d) FROM hist_src WHERE svc IN (${RENEWABLE}) AND dom IS NOT NULL GROUP BY 1
), itd AS (
  -- IT Domains list: first date per domain
  SELECT lower(regexp_replace(regexp_replace(regexp_replace(regexp_replace(btrim(d.domain_name), '^https?://', '', 'i'), '/.*$', ''), '^www\\.', '', 'i'), '[^a-zA-Z0-9.-]', '', 'g')) AS dom,
         min(d.created_at)::date AS since
    FROM drm.it_domains d GROUP BY 1
), lines AS (
  -- VAS: old DRM invoice payments. Free / Delay are not money received (waived / pending):
  -- shown under "Not counted", never in inbound (2 Free rows of 8 Dec carried 71,400 by mistake).
  -- Split by service type (pro-rata by invoice item PKR); detail carries the method.
  SELECT 'webexcels' AS tab, ${VAS_DIR} AS dir, ${VAS_GRP} AS grp,
         ${VAS_KEY} AS key, ${VAS_LABEL2},
         lu.branch::text AS office_raw, ${TDAY("p.create_date")} AS d,
         ${NUM("p.amount")} * coalesce(s.share, 1) AS pkr, NULL::numeric AS usd,
         'Invoice ' || p.invoice_id::text AS ref, i.cname::text AS party,
         ${VAS_DETAIL("p.receipt_number")} AS detail, lu.name::text AS by_user,
         ${VAS_TAG_LEGACY} AS tag, ${VAS_SUB} AS sub, s.items AS items
    FROM legacy_archive.webxl_payments p
    LEFT JOIN legacy_archive.webxl_invoice i ON i.invoice_id::text = p.invoice_id::text
    LEFT JOIN legacy_archive.webxl_user lu ON lu.user_id::text = i.user_id::text
    CROSS JOIN LATERAL (SELECT CASE lower(btrim(coalesce(p.method::text, '')))
        WHEN 'cash' THEN 'Cash' WHEN 'bank transfar' THEN 'Bank Transfer'
        WHEN 'free' THEN 'Free' WHEN 'delay' THEN 'Delay' WHEN '' THEN 'Not set'
        ELSE initcap(btrim(p.method::text)) END AS label) m
    LEFT JOIN LATERAL (${VAS_SHARE_COLS(`
      SELECT ${VAS_SVC("ii.item::text")} AS svc, ii.item::text AS nm, coalesce(${NUM('ii."totalPkr"')}, 0) AS w,
             ${DOMAIN_OF("ii.detail::text")} AS dom, ${DEP_FINAL("sd.dep", "ii.item::text")} AS dep
        FROM legacy_archive.webxl_invoice_item ii
        LEFT JOIN svc_dep sd ON sd.k = lower(rtrim(ii.item::text))
       WHERE ii.invoice_id::text = p.invoice_id::text AND NOT (${VAS_NOT_MONEY})`)}) s ON true${HIST_JOINS("coalesce(i.com_id, p.com_id)::text", "i.cname::text")}
   WHERE ${TDAY("p.create_date")} BETWEEN $1::date AND $2::date
  UNION ALL
  -- VAS: new-app invoice payments (ledger credits not copied from the old DRM)
  SELECT 'webexcels', ${VAS_DIR}, ${VAS_GRP}, ${VAS_KEY}, ${VAS_LABEL2},
         u.branch::text, ${PK_DAY("coalesce(le.date, le.entry_date, le.created_at)")},
         le.amount * coalesce(s.share, 1), NULL, 'Invoice ' || coalesce(inv.invoice_number::text, inv.id::text),
         coalesce(c.company_name, inv.customer_name)::text, ${VAS_DETAIL("le.receipt_number")},
         coalesce(u.full_name, u.name)::text,
         ${VAS_TAG_NEW}, ${VAS_SUB}, s.items
    FROM drm.ledger_entries le
    JOIN drm.invoices inv ON inv.id::text = le.reference_id::text
    LEFT JOIN drm.customers c ON c.id::text = inv.customer_id::text
    LEFT JOIN drm.users u ON u.id::text = inv.created_by_user_id::text
    CROSS JOIN LATERAL (SELECT CASE
        WHEN coalesce(inv.payment_method, '') ~* 'cash' THEN 'Cash'
        WHEN coalesce(inv.payment_method, '') ~* 'bank|transf|online' THEN 'Bank Transfer'
        WHEN coalesce(btrim(inv.payment_method), '') = '' THEN 'Not set'
        ELSE initcap(btrim(inv.payment_method)) END AS label) m
    -- items JSON: name, or productId / detail when name is the generic "Service"
    LEFT JOIN LATERAL (${VAS_SHARE_COLS(`
      SELECT ${VAS_SVC(NEW_ITEM_NAME)} AS svc, ${NEW_ITEM_NAME} AS nm, coalesce(${NUM("e->>'totalPkr'")}, 0) AS w,
             ${DOMAIN_OF("e->>'detail'")} AS dom,
             ${DEP_FINAL("coalesce(pd.dep, sn.dep, sp.dep, sdt.dep)", NEW_ITEM_NAME)} AS dep
        FROM jsonb_array_elements(${NEW_ITEMS_JSON}) e
        LEFT JOIN prod_dep pd ON pd.id = e->>'productId'
        LEFT JOIN svc_dep sn ON sn.k = lower(rtrim(e->>'name'))
        LEFT JOIN svc_dep sp ON sp.k = lower(rtrim(e->>'productId'))
        LEFT JOIN svc_dep sdt ON sdt.k = lower(rtrim(e->>'detail'))
       WHERE NOT (${VAS_NOT_MONEY})`)}) s ON true
    LEFT JOIN drm.quotations q ON q.id::text = inv.quotation_id::text
    LEFT JOIN LATERAL (${CUSTOMER_LEGACY_ID("inv.customer_id")}) cm ON true${HIST_JOINS("coalesce(cm.legacy_id, inv.customer_id::text)", "inv.customer_name")}
   WHERE le.reference_type = 'Invoice' AND le.category = 'Invoice Payment' AND le.entry_type = 'Credit'
     AND le.reversal_of_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lm
                      WHERE lm.modern_table = 'ledger_entries' AND lm.modern_id = le.id::text)
     AND ${PK_DAY("coalesce(le.date, le.entry_date, le.created_at)")} BETWEEN $1::date AND $2::date
  UNION ALL
  -- AB Received (Balance Report → Add Bank Balance)
  SELECT 'webexcels', 'in', 'Alibaba Remittance', 'ab_received', 'AB Received',
         NULL, ${TDAY("b.create_at")}, ${NUM("b.amount")}, NULL, coalesce(b.head::text, 'AB Received'),
         NULL, b.detail::text, lu.name::text,
         NULL::text, NULL::text, NULL::text
    FROM legacy_archive.webxl_bank_balance b
    LEFT JOIN legacy_archive.webxl_user lu ON lu.user_id::text = b.user_id::text
   WHERE ${TDAY("b.create_at")} BETWEEN $1::date AND $2::date
  UNION ALL
  SELECT 'webexcels', 'in', 'Alibaba Remittance', 'ab_received', 'AB Received',
         NULL, b.create_at::date, b.amount, NULL, coalesce(b.head, 'AB Received'),
         NULL, b.detail, coalesce(u.full_name, u.name)::text,
         NULL::text, NULL::text, NULL::text
    FROM drm.bank_balance_entries b
    LEFT JOIN drm.users u ON u.id::text = b.user_id::text
   WHERE b.create_at::date BETWEEN $1::date AND $2::date
  UNION ALL
  -- Office expenses by head (old rows: head text "Parent / Head").
  -- Bought on a company credit card (detail says "Credit Card", or the 30 Sep 2026 card-statement
  -- lines with vouchers 001-015): the CEO's card bill under "CEO's Credit Cards Payments" already
  -- pays for it, so it is shown under "Not counted" only, to match Accounts' records (2026-12-24).
  -- 30115 Business Development: the CEO's cheques "For Dollar" (dollars bought to pay Alibaba;
  -- Sep 2026: 15 entries = 15 cheques = 12,800,000). Those cheques are already the Alibaba tab's
  -- "Cheques For Dollar" outbound, so here they are "Not counted" too (2026-12-24).
  SELECT 'webexcels', CASE WHEN h.card OR h.bd THEN 'info' ELSE 'out' END,
         CASE WHEN h.card OR h.bd THEN 'Not counted' ELSE 'Expenses: ' || h.grp END,
         CASE WHEN h.bd THEN 'bddollar' WHEN h.card THEN 'cardpaid:' || h.head ELSE 'exp:' || h.grp || ' / ' || h.head END,
         CASE WHEN h.bd THEN 'Business Development · dollar cheques for Alibaba (counted in Alibaba tab)'
              WHEN h.card THEN 'Paid by credit card (in card bill) · ' || h.head ELSE h.head END,
         o.office, o.expense_date::date, o.amount, NULL,
         nullif(concat_ws(' · ', nullif(btrim(o.voucher_number), ''), CASE WHEN nullif(btrim(o.cheque_number), '') IS NOT NULL THEN 'Chq ' || btrim(o.cheque_number) END), ''),
         coalesce(o.paid_from, 'AB Cash'), o.detail, coalesce(u.full_name, u.name)::text,
         NULL::text, NULL::text, NULL::text
    FROM drm.office_expenses o
    LEFT JOIN drm.account_heads a ON a.id::text = o.expense_head
    LEFT JOIN drm.account_heads pa ON pa.id::text = a.parent_account_id
    LEFT JOIN drm.users u ON u.id::text = o.created_by_user_id::text
    CROSS JOIN LATERAL (SELECT
        coalesce(pa.name, CASE WHEN a.id IS NULL AND o.expense_head LIKE '% / %' THEN btrim(split_part(o.expense_head, ' / ', 1)) END, a.name, 'Other') AS grp,
        coalesce(a.name, CASE WHEN o.expense_head LIKE '% / %' THEN btrim(substr(o.expense_head, strpos(o.expense_head, ' / ') + 3)) END, nullif(btrim(o.expense_head), ''), 'Not set') AS head,
        (coalesce(a.name, o.expense_head, '') !~* 'credit cards? (payment|bill)'
         AND (coalesce(o.detail, '') ~* 'credit ?card'
              OR (o.expense_date::date = DATE '2026-09-30' AND btrim(coalesce(o.voucher_number, '')) ~ '^0[0-9]{2}$'))) AS card,
        (coalesce(pa.name, '') ~* '^business development$' OR coalesce(a.name, o.expense_head, '') ~* '^(business development( expenses)?|.* / business development( expenses)?)$') AS bd) h
   WHERE o.expense_date::date BETWEEN $1::date AND $2::date
  UNION ALL
  -- Donations
  SELECT 'webexcels', 'out', 'Other Expenses', 'donation', 'Donation',
         NULL, ${PK_DAY("dn.created_at")}, dn.amount, NULL, dn.reference_number,
         concat_ws(' ', dn.title, dn.person_name), concat_ws(' · ', dn.company_name, dn.comment), NULL,
         NULL::text, NULL::text, NULL::text
    FROM drm.donations dn
   WHERE lower(coalesce(dn.status::text, '')) NOT IN ('rejected', 'cancelled')
     AND ${PK_DAY("dn.created_at")} BETWEEN $1::date AND $2::date
  UNION ALL
  -- Staff (employee) loan repayments, as the Balance Report's "Staff Loan received":
  -- old DRM webxl_pay_loan by pay date + new-app loan payments not copied from it.
  -- Customer loans (Loan GM installments) stay in the Alibaba tab (user, 2026-12-24).
  SELECT 'webexcels', 'in', 'Loan Received', 'staff_loan', 'Staff Loan Received',
         lu.branch::text, ${TDAY("pl.pay_date")}, ${NUM("pl.pay")}, NULL,
         'Staff loan', lu.name::text, NULL, NULL,
         NULL::text, NULL::text, NULL::text
    FROM legacy_archive.webxl_pay_loan pl
    LEFT JOIN legacy_archive.webxl_user lu ON lu.user_id::text = pl.user_id::text
   -- loan_id is never filled in the old DRM (no link to the loan); 0 lines are payroll months
   -- without a deduction.
   WHERE ${TDAY("pl.pay_date")} BETWEEN $1::date AND $2::date AND ${NUM("pl.pay")} > 0
  UNION ALL
  SELECT 'webexcels', 'in', 'Loan Received', 'staff_loan', 'Staff Loan Received',
         u.branch::text, (lp.paid_at AT TIME ZONE 'Asia/Karachi')::date, lp.amount, NULL,
         'Staff loan', coalesce(u.full_name, u.name)::text, nullif(btrim(lr.detail), ''), NULL,
         NULL::text, NULL::text, NULL::text
    FROM drm.legacy_loan_payments lp
    LEFT JOIN drm.loan_requests lr ON lr.id::text = lp.legacy_loan_id
    LEFT JOIN drm.users u ON u.id = lp.user_id
   WHERE NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lm
                      WHERE lm.modern_table = 'legacy_loan_payments' AND lm.modern_id = lp.id::text)
     AND (lp.paid_at AT TIME ZONE 'Asia/Karachi')::date BETWEEN $1::date AND $2::date AND lp.amount > 0
  UNION ALL
  -- Alibaba: full GMs (not partial, not loan) by payment status
  SELECT 'alibaba', s.dir, 'Client Payments (GM)', 'gm:' || s.label, s.label,
         u.branch::text, ${PK_DAY("g.created_at")}, g.amount_pkr, coalesce(g.customer_dollar, g.amount_usd),
         concat_ws(' · ', nullif(g.member_id, ''), nullif(g.order_id, '')), ${GM_PARTY},
         concat_ws(' · ', g.package_type, g.status::text), coalesce(u.full_name, u.name)::text,
         NULL::text, NULL::text, NULL::text
    FROM drm.gm_entries g
    LEFT JOIN drm.users u ON u.id = g.sales_person_id
    CROSS JOIN LATERAL (SELECT
        CASE WHEN g.payment_status ~* '^\\s*cash' THEN 'Cash Received'
             WHEN g.payment_status ~* '^\\s*online' THEN 'Online Paid'
             WHEN g.payment_status ~* '^\\s*(yes|paid)\\s*$' THEN 'Paid'
             WHEN coalesce(btrim(g.payment_status), '') = '' THEN 'Old GMs (no payment status)'
             WHEN g.payment_status ~* 'customer' THEN 'Customer Paid (direct to Alibaba)'
             WHEN g.payment_status ~* 'pending' THEN 'Payment Pending'
             ELSE initcap(btrim(g.payment_status)) END AS label,
        CASE WHEN g.payment_status ~* '^\\s*(cash|online|yes|paid\\s*$)' OR coalesce(btrim(g.payment_status), '') = '' THEN 'in'
             ELSE 'info' END AS dir) s
   WHERE ${GM_OK} AND NOT ${IS_LOAN} AND NOT ${IS_PARTIAL}
     AND ${PK_DAY("g.created_at")} BETWEEN $1::date AND $2::date
  UNION ALL
  -- Alibaba: Partial / Loan GM installments
  SELECT 'alibaba', k.dir, k.grp, k.key, k.label,
         u.branch::text, r.receipt_date::date, r.amount_pkr, r.amount_usd,
         concat_ws(' · ', 'Inst. ' || r.installment_no, nullif(r.reference, '')), ${GM_PARTY},
         concat_ws(' · ', ${RCPT_METHOD}, nullif(r.notes, '')), coalesce(u.full_name, u.name)::text,
         NULL::text, NULL::text, NULL::text
    FROM drm.gm_partial_receipts r
    JOIN drm.gm_entries g ON g.id::text = r.gm_id::text
    LEFT JOIN drm.users u ON u.id = g.sales_person_id
    CROSS JOIN LATERAL (SELECT
        CASE WHEN ${RCPT_METHOD} ~* 'extra' THEN 'info' WHEN ${RCPT_METHOD} ~* 'customer' THEN 'info' ELSE 'in' END AS dir,
        CASE WHEN ${IS_LOAN} THEN 'Loan GM Installments' ELSE 'Partial GM Installments' END AS grp,
        CASE WHEN ${RCPT_METHOD} ~* 'extra' THEN 'Installments marked Extra Discount (in Extra Discount)'
             WHEN ${RCPT_METHOD} ~* 'customer' THEN 'Customer Paid (direct to Alibaba)'
             WHEN ${RCPT_METHOD} ~* 'cash' THEN 'Cash Received'
             WHEN ${RCPT_METHOD} ~* 'online' THEN 'Online Paid'
             ELSE ${RCPT_METHOD} END AS label) k0
    CROSS JOIN LATERAL (SELECT k0.dir,
        CASE WHEN k0.dir = 'info' THEN 'Not counted' ELSE k0.grp END AS grp,
        (CASE WHEN ${IS_LOAN} THEN 'loanrc:' ELSE 'partrc:' END) || k0.label AS key,
        CASE WHEN k0.dir = 'info' THEN k0.label || (CASE WHEN ${IS_LOAN} THEN ' · Loan GM' ELSE ' · Partial GM' END)
             WHEN ${IS_LOAN} THEN 'Loan returned · ' || k0.label ELSE k0.label END AS label) k
   WHERE ${GM_OK} AND (${IS_LOAN} OR ${IS_PARTIAL})
     AND r.receipt_date::date BETWEEN $1::date AND $2::date
  UNION ALL
  -- Alibaba: Loan GMs, full amount paid by the company
  SELECT 'alibaba', 'out', 'Loan GMs', 'loan_gm', 'Loan GM (full amount)',
         u.branch::text, ${PK_DAY("g.created_at")}, g.amount_pkr, coalesce(g.customer_dollar, g.amount_usd),
         concat_ws(' · ', nullif(g.member_id, ''), nullif(g.order_id, '')), ${GM_PARTY},
         concat_ws(' · ', g.package_type, g.status::text), coalesce(u.full_name, u.name)::text,
         NULL::text, NULL::text, NULL::text
    FROM drm.gm_entries g
    LEFT JOIN drm.users u ON u.id = g.sales_person_id
   WHERE ${GM_OK} AND ${IS_LOAN}
     AND ${PK_DAY("g.created_at")} BETWEEN $1::date AND $2::date
  UNION ALL
  -- Alibaba: Extra Discount of every GM (paid from our account)
  SELECT 'alibaba', 'out', 'Extra Discount', 'extra_discount', 'Extra Discount',
         u.branch::text, ${PK_DAY("g.created_at")}, g.extra_discount_pkr, g.extra_discount_usd,
         concat_ws(' · ', nullif(g.member_id, ''), nullif(g.order_id, '')), ${GM_PARTY},
         concat_ws(' · ', g.package_type, nullif(g.payment_status, '')), coalesce(u.full_name, u.name)::text,
         NULL::text, NULL::text, NULL::text
    FROM drm.gm_entries g
    LEFT JOIN drm.users u ON u.id = g.sales_person_id
   WHERE ${GM_OK} AND (coalesce(g.extra_discount_pkr, 0) <> 0 OR coalesce(g.extra_discount_usd, 0) <> 0)
     AND ${PK_DAY("g.created_at")} BETWEEN $1::date AND $2::date
  UNION ALL
  -- Alibaba: Cheque System "For Dollar" cheques
  SELECT 'alibaba', 'out', 'Dollar Cheques', 'cheque_dollar', 'Cheques For Dollar',
         NULL, ch.cheque_date::date, ch.amount, NULL,
         concat_ws(' · ', 'Chq ' || btrim(ch.cheque_number), ch.bank_name), ch.company_name,
         concat_ws(' · ', ch.status::text, nullif(ch.notes, '')), NULL,
         NULL::text, NULL::text, NULL::text
    FROM drm.cheques ch
   WHERE ch.cheque_type = 'For Dollar' AND lower(coalesce(ch.status::text, '')) NOT IN ('cancelled', 'bounced', 'rejected')
     AND ch.cheque_date::date BETWEEN $1::date AND $2::date
)
SELECT l.*, ${OFFICE("l.office_raw")} AS office FROM lines l`;

function readParams(req: Request, res: Response) {
  const start = String(req.query.start || "");
  const end = String(req.query.end || "");
  if (!DATE_RE.test(start) || !DATE_RE.test(end) || start > end) {
    res.status(400).json({ error: "start and end dates (YYYY-MM-DD) are required" });
    return null;
  }
  const office = String(req.query.office || "").trim();
  return { start, end, office };
}

async function runReadOnly<T>(fn: (c: any) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '45s'");
    // JIT compile of this large UNION costs seconds and the plan gains nothing from it.
    await client.query("SET LOCAL jit = off");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

const r2 = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;

export function registerExpenseReportRoutes(app: Express) {
  app.get("/api/audit-reports/expense-report", async (req: Request, res: Response) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    if (!isAdmin(req)) return res.status(403).json({ error: "Audit Reports are for Admin only." });
    const p = readParams(req, res);
    if (!p) return;
    try {
      const { lines, offices } = await runReadOnly<{ lines: any[]; offices: any[] }>(async (c) => {
        const lines = await c.query(
          `SELECT tab, dir, grp, key, label, sub, count(*)::int AS entries,
                  sum(coalesce(pkr, 0))::float8 AS pkr, sum(usd)::float8 AS usd
             FROM (${LINES_SQL}) x
            WHERE ($3 = '' OR office = $3)
            GROUP BY 1, 2, 3, 4, 5, 6
            ORDER BY 1, 2, 3, 8 DESC`,
          [p.start, p.end, p.office],
        );
        const offices = await c.query(
          `SELECT office, tab, dir, sum(coalesce(pkr, 0))::float8 AS pkr
             FROM (${LINES_SQL}) x WHERE dir <> 'info'
            GROUP BY 1, 2, 3 ORDER BY 1`,
          [p.start, p.end],
        );
        return { lines: lines.rows, offices: offices.rows };
      });
      const tabs: Record<string, any> = {};
      for (const t of ["webexcels", "alibaba"]) {
        const rows: any[] = lines.filter((r: any) => r.tab === t).map((r: any) => ({
          dir: r.dir, group: r.grp, sub: r.sub ?? null, key: r.key, label: r.label, entries: r.entries,
          pkr: r2(r.pkr), usd: r.usd == null ? null : r2(r.usd),
        }));
        const sum = (d: string, f: "pkr" | "usd") => r2(rows.filter((r) => r.dir === d).reduce((s, r) => s + (Number(r[f]) || 0), 0));
        tabs[t] = {
          rows,
          inboundPkr: sum("in", "pkr"), outboundPkr: sum("out", "pkr"),
          inboundUsd: sum("in", "usd"), outboundUsd: sum("out", "usd"),
          balancePkr: r2(sum("in", "pkr") - sum("out", "pkr")),
        };
      }
      const byOffice = new Map<string, any>();
      for (const r of offices as any[]) {
        const o = byOffice.get(r.office) ?? { office: r.office, webexcelsIn: 0, webexcelsOut: 0, alibabaIn: 0, alibabaOut: 0 };
        const k = `${r.tab}${r.dir === "in" ? "In" : "Out"}`;
        o[k] = r2(o[k] + Number(r.pkr || 0));
        byOffice.set(r.office, o);
      }
      res.json({ start: p.start, end: p.end, office: p.office, tabs, offices: Array.from(byOffice.values()) });
    } catch (error) {
      console.error("[expense-report] summary error", error);
      res.status(500).json({ error: "Failed to build the report" });
    }
  });

  app.get("/api/audit-reports/expense-report/detail", async (req: Request, res: Response) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    if (!isAdmin(req)) return res.status(403).json({ error: "Audit Reports are for Admin only." });
    const p = readParams(req, res);
    if (!p) return;
    const key = String(req.query.key || "");
    const group = String(req.query.group || "");
    const tab = String(req.query.tab || "");
    const sub = String(req.query.sub || ""); // VAS department: all its services' entries
    if (!key && !(group && tab)) return res.status(400).json({ error: "key or group is required" });
    try {
      const rows = await runReadOnly<any[]>(async (c) => {
        const r = await c.query(
          `SELECT to_char(d, 'YYYY-MM-DD') AS date, label, office, office_raw, pkr::float8 AS pkr, usd::float8 AS usd,
                  ref, party, detail, by_user, tag, items
             FROM (${LINES_SQL}) x
            WHERE ($3 = '' OR office = $3)
              AND (CASE WHEN $4 <> '' THEN key = $4 ELSE grp = $5 AND tab = $6 AND ($7 = '' OR sub = $7) END)
            ORDER BY d DESC NULLS LAST, pkr DESC
            LIMIT 5000`,
          [p.start, p.end, p.office, key, group, tab, sub],
        );
        return r.rows;
      });
      res.json({ rows, truncated: rows.length >= 5000 });
    } catch (error) {
      console.error("[expense-report] detail error", error);
      res.status(500).json({ error: "Failed to load the entries" });
    }
  });
}
