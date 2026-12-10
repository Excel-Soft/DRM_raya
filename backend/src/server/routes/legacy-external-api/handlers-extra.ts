// Read-only endpoints of old index.php that were still missing from the legacy external API:
// products / portfolio / training data, in-service customers by invoice age, user + company lists,
// GM lists and documents, project task links. Same JSON shapes as the PHP. Data: legacy_archive
// (old DRM tables copied by the Old Data Import). Every query runs read-only with a time limit.
import type { Request, Response } from "express";
import { pool } from "../../db";
import { legacyListResponse } from "./helpers";
import { usersByRoleIds } from "./handlers";

const NUM = (col: string) => `nullif(regexp_replace(coalesce(${col}, ''), '\\D', '', 'g'), '')::bigint`;
const PKT_NOW = `(now() AT TIME ZONE 'Asia/Karachi')`;
const POSTING_PATH = "http://webexcels.pk/drm/assets/posting_data/";

async function q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = 20000");
    const { rows } = await client.query(sql, params);
    await client.query("COMMIT");
    return rows as T[];
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

const notFound = { status: "true", data: "No data found", result: "not found" };
const intParam = (v: unknown): number | null => (v != null && /^\d+$/.test(String(v).trim()) ? Number(v) : null);

/** Handles the endpoint when it is one of these; returns false when it is not. */
export async function dispatchLegacyExtra(ep: string, req: Request, res: Response, comId?: string, pageNo?: string): Promise<boolean> {
  switch (ep) {
    // ── users ────────────────────────────────────────────────────
    case "development-department": {
      const users = (await usersByRoleIds(["39", "41"])).map((u) => ({ ...u, role_name: u.role_name.replace(/\s+/g, " ").trim() }));
      res.json(users.length ? { status: "true", data: users, result: "found", count: users.length } : { status: "true", data: [], result: "not found" });
      return true;
    }
    case "all-users": {
      // old query: one row per (user, role) because of the FIND_IN_SET join
      const rows = await q(
        `SELECT u.user_id, u.att_id, u.name, u.fname, u.email, u."officeNumber", u."guardiansNumber", u.cinc, u."joinDate",
                u.dob, u."basicSalary", u."dailyAll", u."mobileAll", u."conveyanceAll", u."adminAll", u."netSalary", u.address,
                u.gender, u.picture, u.country, u.branch, u.increment, u."timeIn", u."timeOut", u."relaxationMin", u."roleId",
                u."underWork", r.name AS role_name, r.department AS department
           FROM legacy_archive.webxl_user u
           LEFT JOIN legacy_archive.webxl_role r
                  ON btrim(r.id) = ANY(string_to_array(regexp_replace(coalesce(u."roleId", ''), '\\s', '', 'g'), ','))
          ORDER BY ${NUM("u.user_id")} ASC NULLS LAST`);
      const roles = await q<{ id: string; name: string; department: string }>(`SELECT id, name, department FROM legacy_archive.webxl_role`);
      const roleById = new Map(roles.map((r) => [String(Number(r.id)), r]));
      const data = rows.map((row) => ({
        ...row,
        roles: String(row.roleId ?? "").split(",").map((x) => roleById.get(String(Number(x.trim()))))
          .filter(Boolean).map((r) => ({ id: r!.id, name: r!.name, department: r!.department })),
      }));
      res.json(data.length
        ? { status: "success", message: "Users retrieved successfully", total_users: data.length, data }
        : { status: "success", message: "No users found", total_users: 0, data: [] });
      return true;
    }
    case "get-service-team-managed-companies": {
      // MySQL "roleId = 29" on a text column compares its leading number, e.g. "29," or "29,27"
      const userId = intParam(req.query.user_id);
      const users = await q(
        `SELECT user_id, name, email, "officeNumber", gender, "roleId", doc, branch
           FROM legacy_archive.webxl_user
          WHERE substring(btrim(coalesce("roleId", '')) from '^\\d+') = '29'
            AND ($1::text IS NULL OR btrim(user_id) = $1::text)
          ORDER BY ${NUM("user_id")} DESC NULLS LAST`, [userId == null ? null : String(userId)]);
      if (!users.length) {
        res.json({ status: "false", message: "No service team managers found with roleId 29", result: "not found" });
        return true;
      }
      const comps = await q(
        `SELECT id, com_id, cname, contact, "abAccount", country, city, address, "assignId", status, create_date, update_at
           FROM legacy_archive.webxl_company
          WHERE btrim("assignId") = ANY($1::text[])
          ORDER BY ${NUM("id")} DESC NULLS LAST`, [users.map((u) => String(u.user_id).trim())]);
      const byUser = new Map<string, any[]>();
      for (const c of comps) {
        const k = String(c.assignId).trim();
        if (!byUser.has(k)) byUser.set(k, []);
        byUser.get(k)!.push(c);
      }
      const data = users.map((u) => {
        const managed = byUser.get(String(u.user_id).trim()) ?? [];
        return { ...u, managed_companies_count: managed.length, managed_companies: managed };
      });
      res.json({ status: "true", message: "Service team manager records fetched successfully", result: "success", data });
      return true;
    }
    case "get-service-users-with-companies": {
      const page = Math.max(1, intParam(req.query.page) ?? 1);
      const limit = 40;
      // same joins as the PHP (company detail joined on company.com_id), rows paged before grouping
      const rows = await q(
        `SELECT u.user_id, u.name AS user_name, u."roleId" AS role_id, u.email,
                c.id AS company_id, c.com_id, c.cname AS company_name, c.address AS company_address,
                c.contact AS company_contact, c.website AS company_website, cd.email AS company_email
           FROM legacy_archive.webxl_user u
           LEFT JOIN legacy_archive.webxl_company c ON btrim(c."assignId") = btrim(u.user_id)
           LEFT JOIN legacy_archive.webxl_com_detail cd ON cd.com_id = c.com_id
          WHERE '29' = ANY(string_to_array(regexp_replace(coalesce(u."roleId", ''), '\\s', '', 'g'), ','))
          ORDER BY ${NUM("u.user_id")} DESC NULLS LAST
          LIMIT $1 OFFSET $2`, [limit, (page - 1) * limit]);
      const users = new Map<number, any>();
      for (const r of rows) {
        const uid = Number(r.user_id);
        if (!users.has(uid)) {
          users.set(uid, { user_id: uid, user_name: r.user_name, email: r.email, role_id: parseInt(String(r.role_id ?? "0"), 10) || 0, role_name: "Service Executive", companies: [] });
        }
        const u = users.get(uid);
        if (r.com_id && !u.companies.some((c: any) => c.com_id === r.com_id)) {
          u.companies.push({
            company_id: r.company_id, com_id: r.com_id, company_name: r.company_name, company_address: r.company_address,
            company_contact: r.company_contact, company_website: r.company_website, company_email: r.company_email,
          });
        }
      }
      const [{ total }] = await q<{ total: number }>(
        `SELECT count(DISTINCT u.user_id)::int AS total FROM legacy_archive.webxl_user u
          WHERE '29' = ANY(string_to_array(regexp_replace(coalesce(u."roleId", ''), '\\s', '', 'g'), ','))`);
      const data = Array.from(users.values());
      res.json(data.length
        ? { status: "true", message: "Records fetched successfully", result: "success",
            pagination: { current_page: page, total_pages: Math.ceil(total / limit), total_records: total, per_page: limit }, data }
        : { status: "false", message: "No records found", result: "not found" });
      return true;
    }
    case "get-sale-users-with-companies": {
      const roleId = req.query.role_id != null ? String(req.query.role_id).trim() : null;
      const userId = intParam(req.query.user_id);
      const rows = await q(
        `SELECT u.user_id, u.name AS user_name, btrim(u."roleId") AS "roleId", sp.com_id,
                c.id AS company_id, c.cname AS company_name, c.address AS company_address,
                c.contact AS company_contact, c.website AS company_website
           FROM legacy_archive.webxl_user u
           LEFT JOIN legacy_archive.webxl_servicepool sp ON btrim(sp.user_id) = btrim(u.user_id)
           LEFT JOIN legacy_archive.webxl_company c ON btrim(c.id) = btrim(sp.com_id)
          WHERE ($1::text IS NULL AND btrim(u."roleId") IN ('2', '25', '26') OR btrim(u."roleId") = $1::text)
            AND ($2::text IS NULL OR btrim(u.user_id) = $2::text)
          ORDER BY ${NUM("u.user_id")} DESC NULLS LAST`, [roleId, userId == null ? null : String(userId)]);
      const roleName: Record<string, string> = { "2": "Sales Manager", "25": "Sales Executive", "26": "Sales Assistant Manager" };
      const data = rows.map((r) => ({
        user_id: r.user_id, user_name: r.user_name, role_name: roleName[String(r.roleId).trim()] ?? "Unknown Role",
        company: { com_id: r.com_id, company_id: r.company_id, company_name: r.company_name, company_address: r.company_address,
          company_contact: r.company_contact, company_website: r.company_website },
      }));
      res.json(data.length
        ? { status: "true", message: "Records fetched successfully", result: "success", data }
        : { status: "false", message: "No records found", result: "not found" });
      return true;
    }

    // ── GM / customers ───────────────────────────────────────────
    case "gm-list": {
      const rows = await q(
        `SELECT id, com_id, member_id, order_id, package, price AS "orderDollar", amount, customer_dollars, dollar_rate, discount,
                extra_discount, extra_pkr_discount, user_id, status, create_request, alibaba, renwal, droupout, extension, pay_date
           FROM legacy_archive.webxl_verify_gm ORDER BY ${NUM("id")} DESC NULLS LAST`);
      res.json(legacyListResponse(rows));
      return true;
    }
    case "verify-gm-doctument": {
      const userId = intParam(req.query.user_id);
      const cId = intParam(req.query.com_id);
      const rows = await q(
        `SELECT id, user_id, com_id, comm, upload, uploaded_doc FROM legacy_archive.webxl_gm_doc
          WHERE ($1::text IS NULL OR btrim(user_id) = $1::text) AND ($2::text IS NULL OR btrim(com_id) = $2::text)
          ORDER BY ${NUM("id")} DESC NULLS LAST`, [userId == null ? null : String(userId), cId == null ? null : String(cId)]);
      const expected = ["NTN", "Latest 181 Form", "ID card", "Phone bill", "Deed", "Bank Statement"];
      const data = rows.map((r) => {
        let up: unknown = null;
        try { up = JSON.parse(String(r.uploaded_doc ?? "")); } catch { up = null; }
        return { ...r, uploaded_doc: Object.fromEntries(expected.map((d) => [d, Array.isArray(up) && up.includes(d) ? "yes" : "no"])) };
      });
      res.json(data.length
        ? { status: "true", message: "Records fetched successfully", result: "success", data }
        : { status: "false", message: "No records found", result: "not found" });
      return true;
    }
    case "in-service-customers": {
      // old index.php had two branches for this endpoint; only the first one ever ran:
      // /api/in-service-customers/{email} -> the latest accounts + CEO approved GM of that email.
      // The email's companies are found first (verify_gm x com_detail on com_id has no index).
      const email = decodeURIComponent(String(comId ?? "")).trim();
      const rows = email
        ? await q(
          `WITH c AS (SELECT DISTINCT btrim(com_id) AS com_id, email FROM legacy_archive.webxl_com_detail WHERE email = $1)
           SELECT v.id, v.com_id, v.user_id, v.create_date, c.email
             FROM legacy_archive.webxl_verify_gm v JOIN c ON c.com_id = btrim(v.com_id)
            WHERE lower(btrim(coalesce(v.acc_disc_status, ''))) = 'approved'
              AND lower(btrim(coalesce(v.ceo_disc_status, ''))) = 'approved'
            ORDER BY ${NUM("v.id")} DESC NULLS LAST LIMIT 1`, [email])
        : [];
      res.json(rows.length ? { status: "true", data: rows[0], result: "found" } : notFound);
      return true;
    }
    case "active-support-customer1": {
      // the old MySQL view v_active_support_customers was not copied; same columns rebuilt from
      // its tables (GM approved by accounts + CEO, with the company contact)
      const batchSize = Math.min(500, Math.max(1, intParam(req.query.batch_size) ?? 100));
      const batch = Math.max(1, intParam(req.query.batch_number) ?? 1);
      const offset = (batch - 1) * batchSize;
      const base = `FROM legacy_archive.webxl_verify_gm v
                    LEFT JOIN legacy_archive.webxl_com_detail d ON btrim(d.com_id) = btrim(v.com_id)
                    LEFT JOIN legacy_archive.webxl_company c ON btrim(c.id) = btrim(v.com_id)
                   WHERE lower(btrim(coalesce(v.acc_disc_status, ''))) = 'approved'
                     AND lower(btrim(coalesce(v.ceo_disc_status, ''))) = 'approved'`;
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total ${base}`);
      const rows = await q(
        `SELECT v.id, v.com_id, v.user_id, v.create_date, v.acc_disc_status, v.ceo_disc_status, d.name, d.email, c.cname
           ${base} ORDER BY ${NUM("v.id")} DESC NULLS LAST LIMIT $1 OFFSET $2`, [batchSize, offset]);
      const data = rows.map((r) => {
        const o: Record<string, unknown> = {
          id: Number(r.id), com_id: Number(r.com_id), user_id: Number(r.user_id), create_date: r.create_date,
          acc_disc_status: r.acc_disc_status, ceo_disc_status: r.ceo_disc_status, invoice_status: "created",
        };
        if (r.name && r.name !== "null") o.name = r.name;
        if (r.email) o.email = r.email;
        if (r.cname) o.cname = r.cname;
        return o;
      });
      const totalBatches = Math.ceil(total / batchSize);
      res.json({
        status: "true", data,
        batch_info: {
          current_batch: batch, batch_size: batchSize, total_batches: totalBatches, total_records: total,
          records_in_batch: data.length, showing_records: `${offset + 1} to ${Math.min(offset + batchSize, total)} of ${total}`,
          has_next_batch: batch < totalBatches, has_previous_batch: batch > 1,
          next_batch_url: batch < totalBatches ? `?batch_number=${batch + 1}&batch_size=${batchSize}` : null,
          previous_batch_url: batch > 1 ? `?batch_number=${batch - 1}&batch_size=${batchSize}` : null,
        },
        result: data.length ? "found" : "not found",
      });
      return true;
    }
    case "in-service-three-month":
    case "in-service-six-month":
    case "in-service-one-year": {
      // GM accounts not expired, by how recently the company was invoiced (old MySQL DATE_SUB on server time)
      const inv = (months: number) =>
        `SELECT DISTINCT btrim(com_id) FROM legacy_archive.webxl_invoice WHERE left(create_date, 10) >= to_char(${PKT_NOW} - interval '${months} months', 'YYYY-MM-DD')`;
      const six = ep === "in-service-six-month";
      const year = ep === "in-service-one-year";
      const cols = `c.cname, ${six || year ? "c.contact, " : ""}d.email, d.phone, g.id, g.com_id, g.user_id, g."startData", g."endData", g.create_data`;
      const sql = ep === "in-service-three-month"
        ? `SELECT DISTINCT ${cols}, i.create_date AS invoice_date
             FROM legacy_archive.webxl_gmaccount g
             LEFT JOIN legacy_archive.webxl_company c ON btrim(c.id) = btrim(g.com_id)
             LEFT JOIN legacy_archive.webxl_com_detail d ON btrim(d.com_id) = btrim(g.com_id)
             LEFT JOIN legacy_archive.webxl_invoice i ON btrim(i.com_id) = btrim(g.com_id)
                   AND left(i.create_date, 10) >= to_char(${PKT_NOW} - interval '3 months', 'YYYY-MM-DD')
            WHERE g."endData" > to_char(${PKT_NOW}, 'YYYY-MM-DD')`
        : `SELECT DISTINCT ${cols}, i.create_date AS invoice_date
             FROM legacy_archive.webxl_gmaccount g
             LEFT JOIN legacy_archive.webxl_company c ON btrim(c.id) = btrim(g.com_id)
             LEFT JOIN legacy_archive.webxl_com_detail d ON btrim(d.com_id) = btrim(g.com_id)
             LEFT JOIN legacy_archive.webxl_invoice i ON btrim(i.com_id) = btrim(g.com_id)
            WHERE g."endData" > to_char(${PKT_NOW}, 'YYYY-MM-DD')
              AND btrim(g.com_id) IN (${inv(six ? 6 : 12)})
              AND btrim(g.com_id) NOT IN (${inv(year ? 6 : 3)})`;
      res.json(legacyListResponse(await q(sql)));
      return true;
    }

    // ── training / portfolio / promotions-style lists ────────────
    case "customer-training": {
      const rows = await q(
        `SELECT id, video_cat, title, "desc", url, status, "rank" FROM legacy_archive.webxl_training_video
          WHERE btrim(video_cat) = '1' ORDER BY ${NUM("id")} ASC NULLS LAST`);
      res.json(legacyListResponse(rows));
      return true;
    }
    case "portfolio-categories": {
      res.json(legacyListResponse(await q(
        `SELECT id, name, ref_id FROM legacy_archive.webxl_portfolio_categories ORDER BY ${NUM("id")} ASC NULLS LAST`)));
      return true;
    }
    case "portfolio-categories-sub": {
      res.json(legacyListResponse(await q(
        `SELECT id, name, ref_id FROM legacy_archive.webxl_portfolio_categories WHERE btrim(ref_id) = $1
          ORDER BY ${NUM("id")} ASC NULLS LAST`, [String(comId ?? "").trim()])));
      return true;
    }
    case "portfolio-design": {
      const rows = await q(
        `SELECT id, user_id, category, sub_cate, keyword AS design_name, main_img, sliders, main_sliders, status, create_date
           FROM legacy_archive.webxl_portfolio ORDER BY ${NUM("id")} ASC NULLS LAST`);
      res.json(rows.length
        ? { status: "true", data: rows, result: "found", folderPath: "http://webexcels.pk/drm/assets/images/portfolio/" }
        : notFound);
      return true;
    }

    // ── product posting categories / images ──────────────────────
    case "products-categories-all": {
      const rows = await q(
        `SELECT main.id, main.root_id, main.name AS "mainCate", sub.id AS sub_id, sub.name AS "SubCate"
           FROM legacy_archive.webxl_category sub
           LEFT JOIN legacy_archive.webxl_category main ON btrim(sub.root_id) = btrim(main.id)
          ORDER BY ${NUM("main.id")} ASC NULLS FIRST`);
      const main = new Map<string, { id: string | null; mainCate: string | null; subcategories: { id: string; name: string }[] }>();
      for (const r of rows) {
        const k = r.id ?? "";
        if (!main.has(k)) main.set(k, { id: r.id, mainCate: r.mainCate, subcategories: [] });
        if (r.SubCate != null) main.get(k)!.subcategories.push({ id: r.sub_id, name: r.SubCate });
      }
      res.json({ status: "true", data: Array.from(main.values()), result: "found" });
      return true;
    }
    case "products-categories":
    case "products-categories-products": {
      const counts = ep === "products-categories-products";
      const rows = await q(
        `SELECT c.id, c.root_id, c.name${counts ? ", m.n::text AS total_products" : ""}
           FROM legacy_archive.webxl_category c
           JOIN (SELECT btrim(cat) AS cat, count(*) AS n FROM legacy_archive.webxl_posting_mimg GROUP BY 1) m ON m.cat = btrim(c.id)
          ORDER BY ${NUM("c.id")} DESC NULLS LAST`);
      res.json(rows.length ? { status: "true", data: rows, result: "found" } : notFound);
      return true;
    }
    case "products-categories-sub": {
      res.json(legacyListResponse(await q(
        `SELECT id, name, root_id FROM legacy_archive.webxl_category WHERE btrim(root_id) = $1`, [String(comId ?? "").trim()])));
      return true;
    }
    case "products-main-image": {
      const page = Math.max(1, intParam(pageNo) ?? 1);
      const limit = 25;
      const rows = await q(
        `SELECT id, img, cat FROM legacy_archive.webxl_posting_mimg WHERE btrim(cat) = $1
          ORDER BY ${NUM("id")} DESC NULLS LAST LIMIT $2 OFFSET $3`, [String(comId ?? "").trim(), limit, (page - 1) * limit]);
      res.json(rows.length ? { status: "true", data: rows, result: "found", folderPath: POSTING_PATH } : notFound);
      return true;
    }
    case "products-main-image-views": {
      const rows = await q(
        `SELECT id, categories, images, mimg_id FROM legacy_archive.webxl_posting_data WHERE btrim(mimg_id) = $1
          ORDER BY ${NUM("id")} DESC NULLS LAST`, [String(comId ?? "").trim()]);
      res.json(rows.length ? { status: "true", data: rows, result: "found", folderPath: POSTING_PATH } : notFound);
      return true;
    }
    case "product-wise-data": {
      const categoryId = intParam(comId) ?? 0;
      if (categoryId <= 0) {
        res.json({ status: "false", data: "Invalid or missing category ID", result: "error", message: "Please provide a valid category_id parameter" });
        return true;
      }
      const [cat] = await q(`SELECT id, root_id, name FROM legacy_archive.webxl_category WHERE btrim(id) = $1`, [String(categoryId)]);
      if (!cat) {
        res.json({ status: "true", data: "Category not found", result: "not found", folderPath: POSTING_PATH, category_id: categoryId });
        return true;
      }
      const imgs = await q(
        `SELECT id, img, cat FROM legacy_archive.webxl_posting_mimg WHERE btrim(cat) = $1 ORDER BY ${NUM("id")} DESC NULLS LAST`,
        [String(categoryId)]);
      const prods = imgs.length
        ? await q(`SELECT id, categories, images, mimg_id FROM legacy_archive.webxl_posting_data
                    WHERE btrim(mimg_id) = ANY($1::text[]) ORDER BY ${NUM("id")} DESC NULLS LAST`, [imgs.map((i) => String(i.id).trim())])
        : [];
      const main_images = imgs.map((i) => ({ id: i.id, img: i.img, cat: i.cat, products: prods.filter((p) => String(p.mimg_id).trim() === String(i.id).trim()) }));
      res.json({
        status: "true",
        data: { id: cat.id, root_id: cat.root_id, name: cat.name, main_images },
        result: "found", folderPath: POSTING_PATH, requested_category_id: categoryId,
        total_main_images: main_images.length, total_products: prods.length,
        message: "Category wise complete data fetched successfully",
      });
      return true;
    }
    case "products-complete-data": {
      // categories with posting images (max 350), latest 24 images each, latest 24 products per image
      const cats = await q(
        `SELECT c.id, c.root_id, c.name FROM legacy_archive.webxl_category c
          WHERE EXISTS (SELECT 1 FROM legacy_archive.webxl_posting_mimg m WHERE btrim(m.cat) = btrim(c.id))
          ORDER BY ${NUM("c.id")} DESC NULLS LAST LIMIT 350`);
      if (!cats.length) {
        res.json({ status: "true", data: "No categories found with posting data", result: "not found", folderPath: POSTING_PATH });
        return true;
      }
      const imgs = await q(
        `SELECT id, img, cat FROM (
           SELECT id, img, cat, row_number() OVER (PARTITION BY btrim(cat) ORDER BY ${NUM("id")} DESC) AS rn
             FROM legacy_archive.webxl_posting_mimg WHERE btrim(cat) = ANY($1::text[])) x
          WHERE rn <= 24 ORDER BY ${NUM("cat")} DESC, ${NUM("id")} DESC`, [cats.map((c) => String(c.id).trim())]);
      const prods = imgs.length
        ? await q(
          `SELECT id, categories, images, mimg_id FROM (
             SELECT id, categories, images, mimg_id, row_number() OVER (PARTITION BY btrim(mimg_id) ORDER BY ${NUM("id")} DESC) AS rn
               FROM legacy_archive.webxl_posting_data WHERE btrim(mimg_id) = ANY($1::text[])) x
            WHERE rn <= 24 ORDER BY ${NUM("mimg_id")} DESC, ${NUM("id")} DESC`, [imgs.map((i) => String(i.id).trim())])
        : [];
      const prodsBy = new Map<string, any[]>();
      for (const p of prods) {
        const k = String(p.mimg_id).trim();
        if (!prodsBy.has(k)) prodsBy.set(k, []);
        prodsBy.get(k)!.push({ id: p.id, categories: p.categories, images: p.images, mimg_id: p.mimg_id });
      }
      const imgsBy = new Map<string, any[]>();
      for (const i of imgs) {
        const k = String(i.cat).trim();
        if (!imgsBy.has(k)) imgsBy.set(k, []);
        imgsBy.get(k)!.push({ id: i.id, img: i.img, cat: i.cat, products: prodsBy.get(String(i.id).trim()) ?? [] });
      }
      const data = cats.map((c) => ({ id: c.id, root_id: c.root_id, name: c.name, main_images: imgsBy.get(String(c.id).trim()) ?? [] }));
      res.json({
        status: "true", data, result: "found", folderPath: POSTING_PATH, total_categories: data.length,
        limit_applied: 350, message: "Complete product data fetched successfully",
      });
      return true;
    }

    // ── projects ─────────────────────────────────────────────────
    case "complete_project_links": {
      const proId = String(comId ?? "").trim();
      if (!proId) {
        res.json({ status: "false", message: "ID parameter is required in URL path", result: "error" });
        return true;
      }
      const rows = await q(
        `SELECT id, pro_id, task_id, link, showcase, detail, user_id, create_at, verify, note, verify_date,
                send_to_qa, qa_status, qa_com, qa_reject_image, qa_date
           FROM legacy_archive.webxl_task_links WHERE btrim(pro_id) = $1 ORDER BY ${NUM("id")} DESC NULLS LAST`, [proId]);
      res.json(rows.length
        ? { status: "true", data: rows, result: "found", total_records: rows.length, project_id: proId }
        : { status: "true", data: [], result: "not found", total_records: 0, project_id: proId, message: "No task links found for this project ID" });
      return true;
    }
    default:
      return false;
  }
}
