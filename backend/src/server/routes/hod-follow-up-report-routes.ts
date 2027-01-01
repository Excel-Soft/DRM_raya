/**
 * HOD "Follow Up Report" — rebuild of a legacy PHP report (two sections, the
 * user supplied the old PHP source as a spec; it ran against a different
 * MySQL system entirely with numeric service ids 316/317/318/319/332). Real
 * implementation against the current drm.* schema:
 *
 *  - Section 1 "Sale Teams Activity/Follow Up Report" — backed by the real,
 *    already-live drm.followup_subservice_details + drm.follow_ups +
 *    drm.customers + drm.users (same join GET /api/reports/follow-up and
 *    GET /api/dashboard/activities already use). Service/sub-service names
 *    resolved from the FOLLOWUP_MAIN_SERVICES / FOLLOWUP_SUBSERVICE_NAMES
 *    catalog (no joins needed — service_code/subservice_code are already
 *    denormalized text on followup_subservice_details).
 *
 *  - Section 2 "Service Team Follow Up Report" — the legacy PHP's columns
 *    (Start Rating/Up Selling/RFQ/Products/Follow Rate/Sample/Order/Revenue/
 *    Happy Alibaba/Happy Webxl) match drm.diagnose_followups exactly (same
 *    table GET /api/reports/diagnose already uses). That table has no
 *    service/grade columns at all, so — unlike Section 1 — there is no real
 *    data to back a service/grade drill-down here; this section is a
 *    date-range + search list only. Ported honestly, not guessed.
 *
 *  - "HOD Comment" didn't exist as a column anywhere (only manager_comment/
 *    sm_comment existed, and only on follow_ups) — added hod_comment to both
 *    follow_ups and diagnose_followups below, following the same
 *    `alter table ... add column if not exists` convention already used for
 *    manager_comment/sm_comment in followups.repository.ts.
 */
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { FOLLOWUP_MAIN_SERVICES, FOLLOWUP_SUBSERVICE_NAMES } from "../../shared/followup-services-catalog";

// The real data written by the follow-up form uses a bare slug of the
// sub-service display name (e.g. "GGS Digital" -> "GGS_DIGITAL") with no
// per-main-service prefix — confirmed against real stored
// followup_subservice_details.subservice_code values, which do NOT match
// stableFollowupSubserviceCode()'s "FUP_<mainCode>_<slug>" format. A few
// older rows ("BASIC_PACKAGE", "HOSTING") don't match the current catalog's
// names 1:1 (catalog drift) — those fall back to showing the raw code.
function bareSlug(name: string): string {
  return name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

let ensured = false;
async function ensureHodCommentColumns() {
  if (ensured) return;
  try {
    await pool.query(`alter table drm.follow_ups add column if not exists hod_comment text`);
    await pool.query(`alter table drm.diagnose_followups add column if not exists hod_comment text`);
  } catch (err) {
    console.error("Failed ensuring hod_comment columns (continuing):", err);
  } finally {
    ensured = true;
  }
}

// code -> display name, e.g. "FUP_ALIBABA_MEMBER_GGS_DIGITAL" -> "GGS Digital"
const SUBSERVICE_NAME_BY_CODE = new Map<string, string>();
for (const main of FOLLOWUP_MAIN_SERVICES) {
  for (const subName of FOLLOWUP_SUBSERVICE_NAMES[main.code] ?? []) {
    SUBSERVICE_NAME_BY_CODE.set(bareSlug(subName), subName);
  }
}
const MAIN_SERVICE_NAME_BY_CODE = new Map(FOLLOWUP_MAIN_SERVICES.map((s) => [s.code, s.name]));

function parseDateRange(req: Request, res: Response): { from: string; to: string } | null {
  const startDate = String(req.query.startDate ?? "");
  const endDate = String(req.query.endDate ?? "");
  if (!startDate || !endDate) {
    res.status(400).json({ error: "BadRequest", message: "startDate and endDate are required (YYYY-MM-DD)" });
    return null;
  }
  if (Number.isNaN(Date.parse(startDate)) || Number.isNaN(Date.parse(endDate))) {
    res.status(400).json({ error: "BadRequest", message: "Invalid startDate or endDate" });
    return null;
  }
  return { from: startDate, to: endDate };
}

export function registerHodFollowUpReportRoutes(app: Express) {
  // ─── Section 1: Sale Teams Activity/Follow Up Report ──────────────────

  // Sale follow-ups = follow-ups logged in the new app (followup_subservice_details)
  // + the old DRM's follow-up service lines (legacy_archive.webxl_follow_up_services,
  // kept up to date by Old Data Import). Old rows get ids "L:<legacy id>"; their HOD
  // comments are stored in drm.legacy_followup_service_comments.
  // $1 / $2 = date range (YYYY-MM-DD).
  const SALE_FOLLOWUPS_SQL = `
    SELECT d.id::text AS id, f.id::text AS followup_id,
           coalesce(u.full_name, u.name, u.username) AS sale_person, c.company_name,
           d.service_code, d.subservice_code, NULL::text AS subservice_name,
           nullif(d.grade, '') AS grade, d.purpose, coalesce(d.method, f.method) AS method,
           f.due_at::timestamp AS next_date, d.comment,
           coalesce(d.created_at AT TIME ZONE 'Asia/Karachi', f.created_at) AS created_at,
           coalesce(f.notes, d.note) AS followup_note,
           f.manager_comment, f.sm_comment, f.hod_comment,
           NULL::text AS manager_name, NULL::text AS sm_name, NULL::text AS hod_name
      FROM drm.followup_subservice_details d
      JOIN drm.follow_ups f ON f.id = d.followup_id
      LEFT JOIN drm.customers c ON c.id = f.customer_id
      LEFT JOIN drm.users u ON u.id = f.assigned_to
     WHERE coalesce(f.is_deleted, false) = false
       AND coalesce(d.created_at, f.created_at) >= $1::date
       AND coalesce(d.created_at, f.created_at) < ($2::date + interval '1 day')
    UNION ALL
    SELECT 'L:' || s.id::text, 'L:' || s.id::text,
           su.name, wc.cname,
           CASE btrim(s.service_id::text)
             WHEN '316' THEN 'ALIBABA_MEMBERSHIP' WHEN '317' THEN 'ALIBABA_SERVICES'
             WHEN '318' THEN 'DESIGN_DEVELOPMENT' WHEN '319' THEN 'DOMAIN_HOSTING'
             WHEN '332' THEN 'AI_SERVICES' END,
           nullif(btrim(upper(regexp_replace(btrim(coalesce(s.service_type, '')), '[^A-Za-z0-9]+', '_', 'g')), '_'), ''),
           nullif(btrim(s.service_type), ''),
           nullif(btrim(s.service_grade), ''), s.purpose, s.method,
           CASE WHEN s.next_date ~ '^\\d{4}-\\d{2}-\\d{2}' AND s.next_date NOT LIKE '0000%' THEN substr(s.next_date, 1, 19)::timestamp END,
           nullif(s.service_comment, ''),
           substr(s.created_at, 1, 19)::timestamp,
           coalesce(nullif(s.note, ''), nullif(wf.note, '')),
           nullif(s.manager_comment, ''), nullif(s.sm_comment, ''),
           coalesce(nullif(o.hod_comment, ''), nullif(s.hod_comment, '')),
           mu.name, smu.name, hu.name
      FROM legacy_archive.webxl_follow_up_services s
      LEFT JOIN legacy_archive.webxl_followup wf ON wf.id::text = s.follow_up_id::text
      LEFT JOIN legacy_archive.webxl_company wc ON wc.id::text = wf.com_id::text
      LEFT JOIN legacy_archive.webxl_user su ON su.user_id::text = s.added_by::text
      LEFT JOIN legacy_archive.webxl_user mu ON mu.user_id::text = s.manager_id::text
      LEFT JOIN legacy_archive.webxl_user smu ON smu.user_id::text = s.sm_id::text
      LEFT JOIN legacy_archive.webxl_user hu ON hu.user_id::text = s.hod_id::text
      LEFT JOIN drm.legacy_followup_service_comments o ON o.legacy_id = s.id::text
     WHERE s.created_at ~ '^\\d{4}-\\d{2}-\\d{2}'
       AND substr(s.created_at, 1, 10) BETWEEN $1::date::text AND $2::date::text`;

  let legacyCommentsReady: Promise<void> | null = null;
  const ensureLegacyComments = () => {
    if (!legacyCommentsReady) {
      legacyCommentsReady = pool.query(
        `create table if not exists drm.legacy_followup_service_comments (
           legacy_id text primary key, hod_comment text, hod_by uuid, hod_at timestamptz)`,
      ).then(() => undefined).catch((err) => { legacyCommentsReady = null; throw err; });
    }
    return legacyCommentsReady;
  };
  const subName = (code: string | null, name: string | null) =>
    name || (code ? SUBSERVICE_NAME_BY_CODE.get(code) ?? code : "-");

  app.get("/api/reports/hod-follow-up/sale/service-counts", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      const range = parseDateRange(req, res);
      if (!range) return;
      await ensureLegacyComments();
      const result = await pool.query(
        `select x.service_code, count(*)::int as total from (${SALE_FOLLOWUPS_SQL}) x group by x.service_code`,
        [range.from, range.to],
      );
      const byCode = new Map(result.rows.map((r) => [r.service_code, Number(r.total)]));
      // One button per active main service in Settings -> Service for Quotation
      // (the usual five first), so added / removed services show up here too.
      const active = await pool.query<{ code: string; name: string }>(
        `select code, name from drm.services where is_active = true order by created_at asc, id asc`,
      );
      const fixed = FOLLOWUP_MAIN_SERVICES.map((s) => s.code as string);
      const mains = [
        ...FOLLOWUP_MAIN_SERVICES.filter((s) => active.rows.some((r) => r.code === s.code))
          .map((s) => ({ code: s.code as string, name: active.rows.find((r) => r.code === s.code)?.name ?? s.name })),
        ...active.rows.filter((r) => !fixed.includes(r.code)),
      ];
      const counts = mains.map((s) => ({ code: s.code, name: s.name, total: byCode.get(s.code) ?? 0 }));
      res.json({ counts });
    } catch (error) {
      console.error("Error building sale service counts", error);
      res.status(500).json({ error: "InternalError", message: "Failed to load service counts" });
    }
  });

  app.get("/api/reports/hod-follow-up/sale/service-type-summary", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      const range = parseDateRange(req, res);
      if (!range) return;
      const serviceCode = String(req.query.serviceCode ?? "");
      if (!serviceCode) return res.status(400).json({ error: "BadRequest", message: "serviceCode is required" });
      await ensureLegacyComments();
      const result = await pool.query(
        `select x.subservice_code, max(x.subservice_name) as subservice_name, count(*)::int as total
           from (${SALE_FOLLOWUPS_SQL}) x
          where x.service_code = $3
          group by x.subservice_code
          order by total desc`,
        [range.from, range.to, serviceCode],
      );
      res.json({
        items: result.rows.map((r) => ({ code: r.subservice_code, name: subName(r.subservice_code, r.subservice_name), total: Number(r.total) })),
      });
    } catch (error) {
      console.error("Error building service type summary", error);
      res.status(500).json({ error: "InternalError", message: "Failed to load service type summary" });
    }
  });

  app.get("/api/reports/hod-follow-up/sale/grade-summary", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      const range = parseDateRange(req, res);
      if (!range) return;
      const serviceCode = String(req.query.serviceCode ?? "");
      const subserviceCode = String(req.query.subserviceCode ?? "");
      if (!serviceCode || !subserviceCode) {
        return res.status(400).json({ error: "BadRequest", message: "serviceCode and subserviceCode are required" });
      }
      await ensureLegacyComments();
      const result = await pool.query(
        `select coalesce(x.grade, 'N/A') as grade, count(*)::int as total
           from (${SALE_FOLLOWUPS_SQL}) x
          where x.service_code = $3 and x.subservice_code = $4
          group by 1
          order by total desc`,
        [range.from, range.to, serviceCode, subserviceCode],
      );
      res.json({ items: result.rows.map((r) => ({ grade: r.grade, total: Number(r.total) })) });
    } catch (error) {
      console.error("Error building grade summary", error);
      res.status(500).json({ error: "InternalError", message: "Failed to load grade summary" });
    }
  });

  app.get("/api/reports/hod-follow-up/sale/data", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      await ensureHodCommentColumns();
      await ensureLegacyComments();
      const range = parseDateRange(req, res);
      if (!range) return;
      const serviceCode = req.query.serviceCode ? String(req.query.serviceCode) : "";
      const subserviceCode = req.query.subserviceCode ? String(req.query.subserviceCode) : "";
      const grade = req.query.grade ? String(req.query.grade) : "";
      const search = req.query.search ? String(req.query.search).trim() : "";
      const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);
      const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit ?? "20"), 10) || 20));

      const params: any[] = [range.from, range.to];
      const conditions: string[] = ["true"];
      if (serviceCode) { params.push(serviceCode); conditions.push(`x.service_code = $${params.length}`); }
      if (subserviceCode) { params.push(subserviceCode); conditions.push(`x.subservice_code = $${params.length}`); }
      if (grade) {
        if (grade === "N/A") conditions.push(`x.grade is null`);
        else { params.push(grade); conditions.push(`x.grade = $${params.length}`); }
      }
      if (search) { params.push(`%${search}%`); conditions.push(`(x.company_name ILIKE $${params.length} OR x.sale_person ILIKE $${params.length})`); }
      const where = conditions.join(" and ");

      const countRes = await pool.query(`select count(*)::int as total from (${SALE_FOLLOWUPS_SQL}) x where ${where}`, params);
      const total = Number(countRes.rows[0]?.total ?? 0);
      const dataRes = await pool.query(
        `select x.*, to_char(x.created_at, 'YYYY-MM-DD HH24:MI') as created_text,
                to_char(x.next_date, 'YYYY-MM-DD HH24:MI') as next_text
           from (${SALE_FOLLOWUPS_SQL}) x where ${where}
          order by x.created_at desc nulls last
          limit $${params.length + 1} offset $${params.length + 2}`,
        [...params, limit, (page - 1) * limit],
      );

      const rows = dataRes.rows.map((r, idx) => ({
        no: (page - 1) * limit + idx + 1,
        id: r.id,
        followupId: r.followup_id,
        salePerson: r.sale_person ?? "-",
        companyName: r.company_name ?? "-",
        mainService: MAIN_SERVICE_NAME_BY_CODE.get(r.service_code) ?? r.service_code ?? "-",
        subType: subName(r.subservice_code, r.subservice_name),
        grade: r.grade || "-",
        purpose: r.purpose ?? "-",
        method: r.method ?? "-",
        nextDate: r.next_text,
        comment: r.comment ?? "-",
        createdDate: r.created_text,
        followupNote: r.followup_note ?? "-",
        managerComment: r.manager_comment,
        managerName: r.manager_name,
        smComment: r.sm_comment,
        smName: r.sm_name,
        hodComment: r.hod_comment,
        hodName: r.hod_name,
      }));
      res.json({ rows, total, page, limit });
    } catch (error) {
      console.error("Error building sale follow-up data", error);
      res.status(500).json({ error: "InternalError", message: "Failed to load the follow-up report" });
    }
  });

  app.post("/api/reports/hod-follow-up/sale/:followupId/hod-comment", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      await ensureHodCommentColumns();
      await ensureLegacyComments();
      const comment = String(req.body?.comment ?? "").trim();
      if (!comment) return res.status(400).json({ error: "BadRequest", message: "comment is required" });
      const id = String(req.params.followupId ?? "");
      if (id.startsWith("L:")) {
        const legacyId = id.slice(2);
        const exists = await pool.query(`select 1 from legacy_archive.webxl_follow_up_services where id::text = $1`, [legacyId]);
        if (!exists.rowCount) return res.status(404).json({ error: "NotFound", message: "Follow-up not found" });
        await pool.query(
          `insert into drm.legacy_followup_service_comments (legacy_id, hod_comment, hod_by, hod_at) values ($1, $2, $3::uuid, now())
           on conflict (legacy_id) do update set hod_comment = excluded.hod_comment, hod_by = excluded.hod_by, hod_at = now()`,
          [legacyId, comment, String((req.user as any).userId)],
        );
        return res.json({ success: true, hodComment: comment });
      }
      const result = await pool.query(
        `update drm.follow_ups set hod_comment = $2, updated_at = now() where id = $1 returning id, hod_comment`,
        [id, comment],
      );
      if (!result.rows[0]) return res.status(404).json({ error: "NotFound", message: "Follow-up not found" });
      res.json({ success: true, hodComment: result.rows[0].hod_comment });
    } catch (error) {
      console.error("Error saving HOD comment (sale)", error);
      res.status(500).json({ error: "InternalError", message: "Failed to save comment" });
    }
  });

  // ─── Section 2: Service Team Follow Up Report ──────────────────────────
  // drm.diagnose_followups has no service/grade columns, so (unlike Section
  // 1) there is no real drill-down to offer here — date range + search only.

  app.get("/api/reports/hod-follow-up/service/data", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      await ensureHodCommentColumns();
      const range = parseDateRange(req, res);
      if (!range) return;
      const search = req.query.search ? String(req.query.search).trim() : "";
      const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);
      const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit ?? "20"), 10) || 20));

      const conditions = ["d.create_date >= $1", "d.create_date < ($2::date + interval '1 day')"];
      const params: any[] = [range.from, range.to];
      if (search) { params.push(`%${search}%`); conditions.push(`(c.company_name ILIKE $${params.length} OR coalesce(u.full_name, u.name, u.username) ILIKE $${params.length})`); }
      const where = conditions.join(" and ");

      const countRes = await pool.query(
        `select count(*)::int as total
           from drm.diagnose_followups d
           left join drm.customers c on c.id = d.company_id
           left join drm.users u on u.id = d.user_id
          where ${where}`,
        params,
      );
      const total = Number(countRes.rows[0]?.total ?? 0);

      params.push(limit, (page - 1) * limit);
      const dataRes = await pool.query(
        `select d.id, c.company_name, coalesce(u.full_name, u.name, u.username) as sale_person,
                d.start_rating, d.up_salling, d.rfq, d.products, d.follow_rate, d.sample,
                d.order_info, d.revenue, d.happy_alibaba, d.happy_webxl, d.report,
                to_char(d.create_date, 'YYYY-MM-DD HH24:MI') as create_text, d.hod_comment
           from drm.diagnose_followups d
           left join drm.customers c on c.id = d.company_id
           left join drm.users u on u.id = d.user_id
          where ${where}
          order by d.create_date desc
          limit $${params.length - 1} offset $${params.length}`,
        params,
      );

      const rows = dataRes.rows.map((r, idx) => ({
        no: (page - 1) * limit + idx + 1,
        id: r.id,
        companyName: r.company_name ?? "-",
        salePerson: r.sale_person ?? "-",
        report: r.report ?? "-",
        startRating: r.start_rating ?? "-",
        upSelling: r.up_salling ?? "-",
        rfq: r.rfq ?? "-",
        products: r.products ?? "-",
        followRate: r.follow_rate ?? "-",
        sample: r.sample ?? "-",
        order: r.order_info ?? "-",
        revenue: r.revenue ?? "-",
        happyAlibaba: r.happy_alibaba ?? "-",
        happyWebxl: r.happy_webxl ?? "-",
        createdDate: r.create_text,
        hodComment: r.hod_comment,
      }));
      res.json({ rows, total, page, limit });
    } catch (error) {
      console.error("Error building service follow-up data", error);
      res.status(500).json({ error: "InternalError", message: "Failed to load the service follow-up report" });
    }
  });

  app.post("/api/reports/hod-follow-up/service/:id/hod-comment", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Unauthorized" });
      await ensureHodCommentColumns();
      const comment = String(req.body?.comment ?? "").trim();
      if (!comment) return res.status(400).json({ error: "BadRequest", message: "comment is required" });
      const result = await pool.query(
        `update drm.diagnose_followups set hod_comment = $2 where id = $1 returning id, hod_comment`,
        [req.params.id, comment],
      );
      if (!result.rows[0]) return res.status(404).json({ error: "NotFound", message: "Record not found" });
      res.json({ success: true, hodComment: result.rows[0].hod_comment });
    } catch (error) {
      console.error("Error saving HOD comment (service)", error);
      res.status(500).json({ error: "InternalError", message: "Failed to save comment" });
    }
  });
}
