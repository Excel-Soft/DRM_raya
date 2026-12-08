import type { Request, Response } from "express";
import { pool } from "../../db";
import { resolveLegacyEndpoint } from "./resolve";
import { getAllCompaniesWithDetailsPaginated, getAssignedCompanyCount, legacyListResponse } from "./helpers";

const CUSTOMERS_SQL = `
  SELECT c.com_id, c.id, c.cname, c.contact, c."abAccount", c.city, c.address, c.ntn,
         d.name, d.email, d.phone
    FROM legacy_archive.webxl_company c
    LEFT JOIN legacy_archive.webxl_com_detail d ON d.com_id = c.id
   LIMIT 1000`;

const CUSTOMERS_SQL_COMPANY_PHP = `
  SELECT c.com_id, c.id, c.cname, c.contact, c."abAccount", c.city, c.address, c.ntn,
         d.name, d.email, d.phone
    FROM legacy_archive.webxl_company c
    LEFT JOIN legacy_archive.webxl_com_detail d ON d.com_id = c.id
   LIMIT 10`;

async function usersByRoleIds(roleIds: string[], limit?: number, offset?: number) {
  const params: unknown[] = [roleIds];
  let limSql = "";
  if (limit != null && offset != null) {
    params.push(limit, offset);
    limSql = ` LIMIT $2 OFFSET $3`;
  }
  const { rows } = await pool.query<{ user_id: string; name: string; email: string; roleId: string }>(
    `SELECT u.user_id, u.name, u.email, u."roleId" AS "roleId"
       FROM legacy_archive.webxl_user u
      WHERE EXISTS (
        SELECT 1 FROM unnest(string_to_array(btrim(u."roleId"), ',')) AS r(rid)
         WHERE btrim(r.rid) = ANY($1::text[])
      )
      ORDER BY u.user_id::bigint NULLS LAST
      ${limSql}`,
    params,
  );
  const users = [];
  for (const row of rows) {
    const ids = String(row.roleId ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((id) => roleIds.includes(id));
    let roleNames: string[] = [];
    if (ids.length) {
      const rn = await pool.query<{ name: string }>(
        `SELECT name FROM legacy_archive.webxl_role WHERE id::text = ANY($1::text[])`,
        [ids],
      );
      roleNames = rn.rows.map((r) => r.name);
    }
    users.push({
      user_id: row.user_id,
      name: row.name,
      email: row.email,
      role_name: roleNames.join(", "),
    });
  }
  return users;
}

export async function handleServicePrivatePoolCustomer(req: Request, res: Response) {
  const user_id = req.query.user_id != null ? Number(req.query.user_id) : null;
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = 40;
  const offset = (page - 1) * limit;

  if (user_id == null || Number.isNaN(user_id)) {
    return void res.json({ status: "false", message: "user_id parameter is required", result: "error" });
  }

  const userResult = await pool.query<{ roleId: string }>(
    `SELECT btrim("roleId") AS "roleId" FROM legacy_archive.webxl_user WHERE user_id = $1::text LIMIT 1`,
    [String(user_id)],
  );
  if (!userResult.rows[0]) {
    return void res.json({ status: "false", message: "User not found", result: "not found" });
  }
  const roleIds = String(userResult.rows[0].roleId ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const allowed = ["27", "29"];
  if (!roleIds.some((r) => allowed.includes(r))) {
    return void res.json({
      status: "false",
      message: `User does not have required role (${allowed.join(",")})`,
      result: "unauthorized",
    });
  }

  const poolRows = await pool.query<{ com_id: string }>(
    `SELECT com_id FROM legacy_archive.webxl_servicepool WHERE user_id = $1::text`,
    [String(user_id)],
  );
  const companyIds = poolRows.rows.map((r) => r.com_id).filter(Boolean);
  if (!companyIds.length) {
    return void res.json({
      status: "true",
      message: "No companies found for this user",
      result: "not found",
      data: [],
      pagination: { current_page: page, total_pages: 0, total_records: 0, per_page: limit },
    });
  }

  const countRes = await pool.query<{ total: string }>(
    `SELECT COUNT(*)::int AS total FROM legacy_archive.webxl_company WHERE id = ANY($1::text[])`,
    [companyIds],
  );
  const totalRecords = Number(countRes.rows[0]?.total ?? 0);
  const totalPages = Math.ceil(totalRecords / limit) || 0;

  const { rows: records } = await pool.query(
    `SELECT c.id, c.com_id, btrim(c.cname) AS cname, btrim(c.ntn) AS ntn, c."assignId",
            c.create_date, d.email, d.phone
       FROM legacy_archive.webxl_company c
       LEFT JOIN legacy_archive.webxl_com_detail d ON d.com_id = c.id
      WHERE c.id = ANY($1::text[])
      ORDER BY c.id::bigint ASC NULLS LAST
      LIMIT $2 OFFSET $3`,
    [companyIds, limit, offset],
  );

  if (!records.length) {
    return void res.json({ status: "false", message: "No records found", result: "not found" });
  }
  return void res.json({
    status: "true",
    message: "Records fetched successfully",
    result: "success",
    data: records,
    pagination: {
      current_page: page,
      total_pages: totalPages,
      total_records: totalRecords,
      per_page: limit,
    },
  });
}

export async function dispatchLegacyExternalApi(req: Request, res: Response): Promise<void> {
  const { endpoint, endpointNew, comId } = resolveLegacyEndpoint(req);
  const ep = endpoint || endpointNew;

  try {
    switch (ep) {
      case "customers": {
        const { rows } = await pool.query(CUSTOMERS_SQL);
        return void res.json(legacyListResponse(rows));
      }
      case "cname": {
        if (!comId) {
          return void res.json({ status: "true", data: "No data found", result: "not found" });
        }
        const { rows } = await pool.query(
          `SELECT c.cname, d.name, d.email
             FROM legacy_archive.webxl_company c
             LEFT JOIN legacy_archive.webxl_com_detail d ON d.com_id = c.id
            WHERE c.id = $1::text LIMIT 1`,
          [comId],
        );
        if (rows[0]) return void res.json({ status: "true", data: rows[0], result: "found" });
        return void res.json({ status: "true", data: "No data found", result: "not found" });
      }
      case "service-team": {
        const users = await usersByRoleIds(["27", "29"]);
        return void res.json({ status: "true", data: users, result: users.length ? "found" : "not found", count: users.length });
      }
      case "sale-team": {
        const users = await usersByRoleIds(["2", "25"]);
        return void res.json({ status: "true", data: users, result: users.length ? "found" : "not found", count: users.length });
      }
      case "sale-user-private-pool-with-companies":
      case "service-user-private-pool-with-companies": {
        const limit = Math.max(1, Number(req.query.limit) || 50);
        const page = Math.max(1, Number(req.query.page) || 1);
        const offset = (page - 1) * limit;
        const saleRoles = ep.includes("sale");
        const roleFilter = saleRoles ? ["2", "25"] : ["27", "29"];
        let userFilterSql = "";
        const params: unknown[] = [roleFilter, limit, offset];
        if (!saleRoles && req.query.user_id != null) {
          userFilterSql = " AND u.user_id = $4::text ";
          params.push(String(req.query.user_id));
        }
        const { rows: userRows } = await pool.query<{ user_id: string; name: string; email: string; roleId: string }>(
          `SELECT u.user_id, u.name, u.email, u."roleId"
             FROM legacy_archive.webxl_user u
            WHERE EXISTS (
              SELECT 1 FROM unnest(string_to_array(btrim(u."roleId"), ',')) AS r(rid)
               WHERE btrim(r.rid) = ANY($1::text[])
            ) ${userFilterSql}
            LIMIT $2 OFFSET $3`,
          params,
        );
        const users: Record<
          string,
          {
            user_id: string;
            user_name: string;
            email: string;
            role_name: string;
            assigned_users: unknown[];
          }
        > = {};
        const userIds: string[] = [];
        for (const row of userRows) {
          userIds.push(row.user_id);
          const ids = String(row.roleId ?? "")
            .split(",")
            .map((s) => s.trim())
            .filter((id) => roleFilter.includes(id));
          let roleNames: string[] = [];
          if (ids.length) {
            const rn = await pool.query(`SELECT name FROM legacy_archive.webxl_role WHERE id::text = ANY($1::text[])`, [
              ids,
            ]);
            roleNames = rn.rows.map((r: { name: string }) => r.name);
          }
          users[row.user_id] = {
            user_id: row.user_id,
            user_name: row.name,
            email: row.email,
            role_name: roleNames.join(", "),
            assigned_users: [],
          };
        }
        if (userIds.length) {
          const companies = await pool.query(
            `SELECT c.id AS company_id, c.cname AS company_name, c."assignId", c.create_date,
                    cd.email AS company_email, cd.name AS person_name, cd.phone AS company_phone
               FROM legacy_archive.webxl_company c
               LEFT JOIN legacy_archive.webxl_com_detail cd ON cd.com_id = c.id
              WHERE c."assignId" = ANY($1::text[])
                AND c.create_date >= '2024-11-01 00:00:00'
              ORDER BY c.create_date DESC NULLS LAST`,
            [userIds],
          );
          for (const compRow of companies.rows) {
            const uid = String(compRow.assignId);
            if (users[uid]) {
              users[uid].assigned_users.push({
                company_id: compRow.company_id,
                company_name: compRow.company_name,
                person_name: compRow.person_name,
                email: compRow.company_email,
                company_phone: compRow.company_phone,
                create_date: compRow.create_date,
              });
            }
          }
        }
        const countParams: unknown[] = [roleFilter];
        let countFilter = "";
        if (!saleRoles && req.query.user_id != null) {
          countFilter = " AND u.user_id = $2::text ";
          countParams.push(String(req.query.user_id));
        }
        const totalRes = await pool.query<{ total: string }>(
          `SELECT COUNT(*)::int AS total FROM legacy_archive.webxl_user u
            WHERE EXISTS (
              SELECT 1 FROM unnest(string_to_array(btrim(u."roleId"), ',')) AS r(rid)
               WHERE btrim(r.rid) = ANY($1::text[])
            ) ${countFilter}`,
          countParams,
        );
        const total = Number(totalRes.rows[0]?.total ?? 0);
        const list = Object.values(users);
        return void res.json({
          status: "true",
          data: list,
          result: "found",
          count: list.length,
          total_records: total,
          current_page: page,
          total_pages: Math.ceil(total / limit) || 0,
          filter: "Companies from November 2024 onwards",
        });
      }
      case "service-private-pool-customer":
        return handleServicePrivatePoolCustomer(req, res);
      case "companies-with-details": {
        const page = Math.max(1, Number(req.query.page) || 1);
        const response = await getAllCompaniesWithDetailsPaginated(page, 100);
        if (!response.status) {
          return void res.json({
            status: "false",
            result: "error",
            message: "DB error",
            error_details: (response as { message?: string }).message,
          });
        }
        return void res.json({
          status: "true",
          result: "success",
          message: "Companies fetched successfully",
          pagination: response.pagination,
          data: response.data,
        });
      }
      case "team": {
        const { rows } = await pool.query(
          `SELECT u.user_id, u.name, u.email, u."officeNumber", u.picture, r.department AS designation
             FROM legacy_archive.webxl_user u
             LEFT JOIN legacy_archive.webxl_role r ON u."roleId" = r.id::text
            WHERE COALESCE(u."roleId", '') <> '54,'`,
        );
        return void res.json(legacyListResponse(rows));
      }
      case "service": {
        const { rows } = await pool.query(
          `SELECT id, main_id, name, price, discount, min_day, max_day, dep_id
             FROM legacy_archive.webxl_quotation_services ORDER BY id::bigint ASC`,
        );
        return void res.json(legacyListResponse(rows));
      }
      case "department": {
        const { rows } = await pool.query(
          `SELECT id, name FROM legacy_archive.webxl_department ORDER BY id::bigint ASC`,
        );
        return void res.json(legacyListResponse(rows));
      }
      case "complaints": {
        const { rows } = await pool.query(
          `SELECT id, com_id, service, user_id, dep, priority, detail, status, chat_system,
                  person_status, dep_status, create_date
             FROM legacy_archive.webxl_complaints ORDER BY id::bigint DESC NULLS LAST`,
        );
        return void res.json(legacyListResponse(rows));
      }
      case "gmupdatedata": {
        let com_id = String(req.query.com_id ?? comId ?? "").trim();
        if (!com_id || !/^\d+$/.test(com_id)) {
          return void res.json({
            status: "false",
            data: "com_id parameter is required and must be numeric",
            result: "error",
            usage: "Use: /api/gmupdatedata?com_id=16408 or /api/gmupdatedata/16408",
          });
        }
        const cn = await pool.query(`SELECT cname FROM legacy_archive.webxl_company WHERE id = $1::text`, [com_id]);
        const companyName = cn.rows[0]?.cname ?? "";
        const { rows } = await pool.query(
          `SELECT id, com_id, member_id, order_id, package, price AS "orderDollar", amount, customer_dollars,
                  dollar_rate, discount, extra_discount, extra_pkr_discount, user_id, status, create_request,
                  alibaba, renwal, droupout, extension, pay_date
             FROM legacy_archive.webxl_verify_gm WHERE com_id = $1::text ORDER BY id::bigint DESC NULLS LAST`,
          [com_id],
        );
        if (!rows.length) {
          return void res.json({
            status: "false",
            data: `No data found for com_id: ${com_id}`,
            result: "not found",
            company_name: companyName,
            com_id,
          });
        }
        return void res.json({
          status: "true",
          data: rows,
          result: "found",
          total_records: rows.length,
          company_name: companyName,
          com_id,
        });
      }
      case "latest_company": {
        const { rows } = await pool.query(
          `SELECT * FROM legacy_archive.webxl_company
            WHERE "abAccount" IN ('FM', 'other', 'GS')
            ORDER BY id::bigint DESC NULLS LAST LIMIT 1000`,
        );
        return void res.json(legacyListResponse(rows));
      }
      case "promotion": {
        const { rows } = await pool.query(`SELECT * FROM legacy_archive.webxl_promotions WHERE active = 'active'`);
        const folderPath = "http://webexcels.pk/drm/assets/images/promotions/";
        if (rows.length) {
          return void res.json({ status: "true", data: rows, result: "found", folderPath });
        }
        return void res.json({ status: "true", data: "No data found", result: "not found" });
      }
      case "project-payment": {
        if (!comId) return void res.json({ status: "true", data: "No data found", result: "not found" });
        const { rows } = await pool.query(
          `SELECT i.invoice_id, i.user_id, i.create_date, i.doller_rate, i.com_id, i.cname,
                  i.sub_total, i.discount, i.grand_total, i.pay,
                  it.item, it.detail, it.unit_price, it.qty, it."totalPkr", it.pkr, it.pay AS item_pay, it.start,
                  p.amount, p.method, p.status, p.create_date AS payment_date
             FROM legacy_archive.webxl_invoice i
             LEFT JOIN legacy_archive.webxl_invoice_item it ON i.invoice_id = it.invoice_id
             LEFT JOIN legacy_archive.webxl_payments p
               ON i.invoice_id = p.invoice_id AND i.com_id = p.com_id
            WHERE i.com_id = $1::text
            ORDER BY i.invoice_id::bigint DESC NULLS LAST`,
          [comId],
        );
        return void res.json(legacyListResponse(rows));
      }
      case "project": {
        if (!comId) return void res.json({ status: "true", data: "No data found", result: "not found" });
        const { rows } = await pool.query(
          `SELECT ps.com_id, ps.pro_id, ps.assign_user, ps.status, ps.pro_update,
                  cp.user_id, cp.project, cp.create_data
             FROM legacy_archive.webxl_project_status ps
             LEFT JOIN legacy_archive.webxl_create_project cp
               ON ps.pro_id = cp.pro_id AND ps.com_id = cp.com_id
            WHERE ps.com_id = $1::text
            ORDER BY ps.id::bigint DESC NULLS LAST`,
          [comId],
        );
        const arr = [...rows];
        if (arr.length) {
          arr.push({
            com_id: comId,
            pro_id: null,
            assign_user: null,
            status: "completed",
            pro_update: new Date().toISOString().slice(0, 19).replace("T", " "),
            user_id: null,
            project: "Product Posting up to 50 Product is free",
            create_data: new Date().toISOString().slice(0, 19).replace("T", " "),
          });
        }
        return void res.json(legacyListResponse(arr));
      }
      case "in-service-customers": {
        const { rows } = await pool.query(
          `SELECT v.id, v.com_id, v.user_id, v.create_date, d.email
             FROM legacy_archive.webxl_verify_gm v
             LEFT JOIN legacy_archive.webxl_com_detail d ON v.com_id = d.com_id
            WHERE lower(btrim(coalesce(v.acc_disc_status, ''))) = 'approved'
              AND lower(btrim(coalesce(v.ceo_disc_status, ''))) = 'approved'
            ORDER BY v.id::bigint DESC NULLS LAST LIMIT 1000`,
        );
        return void res.json(legacyListResponse(rows));
      }
      case "active-clients": {
        const { rows } = await pool.query(
          `SELECT c.id AS company_id, c.cname, c.contact, c.city, c.address, c."assignId",
                  vgm.acc_disc_status, vgm.ceo_disc_status, inv.hod, inv.grand_total, inv.invoice_id,
                  inv.create_date AS invoice_date, cd.id AS company_detail_id, cd.title,
                  cd.name AS detail_name, cd.cinc, cd.email, cd.phone, cd.designation, u.name AS assigned_user
             FROM legacy_archive.webxl_company c
             INNER JOIN legacy_archive.webxl_verify_gm vgm ON vgm.com_id = c.id
             INNER JOIN legacy_archive.webxl_invoice inv ON inv.com_id = c.id
             LEFT JOIN legacy_archive.webxl_com_detail cd ON cd.com_id = c.id
             LEFT JOIN legacy_archive.webxl_user u ON u.user_id = c."assignId"
            WHERE vgm.acc_disc_status = 'Approved' AND vgm.ceo_disc_status = 'Approved'
              AND inv.hod = 'Approved' AND inv.account = 'Paid'
              AND cd.email IS NOT NULL AND btrim(cd.email) <> ''
            GROUP BY c.id, c.cname, c.contact, c.city, c.address, c."assignId",
                     vgm.acc_disc_status, vgm.ceo_disc_status, inv.hod, inv.grand_total, inv.invoice_id,
                     inv.create_date, cd.id, cd.title, cd.name, cd.cinc, cd.email, cd.phone, cd.designation, u.name
            ORDER BY c.id::bigint DESC NULLS LAST`,
        );
        const data = rows.map((row: Record<string, unknown>) => ({
          company_id: Number(row.company_id),
          company_name: row.cname,
          contact: row.contact,
          city: row.city,
          address: row.address,
          assigned_user: row.assigned_user,
          acc_disc_status: row.acc_disc_status,
          ceo_disc_status: row.ceo_disc_status,
          hod_status: row.hod,
          invoice_id: row.invoice_id,
          invoice_date: row.invoice_date,
          grand_total: Number(row.grand_total),
          company_details: {
            company_detail_id: row.company_detail_id != null ? Number(row.company_detail_id) : null,
            title: row.title ?? null,
            name: row.detail_name ?? null,
            cinc: row.cinc ?? null,
            email: row.email ?? null,
            phone: row.phone ?? null,
            designation: row.designation ?? null,
          },
        }));
        return void res.json({
          status: true,
          result: data.length ? "found" : "not found",
          records: data.length,
          data,
        });
      }
      case "customer-support-user": {
        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = 40;
        const offset = (page - 1) * limit;

        const ignoreIds = new Set<number>();
        const dist = await pool.query<{ salary_distribution: string }>(
          `SELECT salary_distribution FROM legacy_archive.webxl_user
            WHERE salary_distribution IS NOT NULL AND btrim(salary_distribution) <> ''`,
        );
        for (const d of dist.rows) {
          for (const idStr of String(d.salary_distribution).split(",")) {
            const id = parseInt(idStr.trim(), 10);
            if (id > 0) ignoreIds.add(id);
          }
        }
        const ignoreList = [...ignoreIds];
        const notInSql =
          ignoreList.length > 0 ? ` AND u.user_id::bigint NOT IN (${ignoreList.join(",")}) ` : "";

        const usersRes = await pool.query(
          `SELECT u.user_id, u.name AS user_name, u.email, u."roleId"
             FROM legacy_archive.webxl_user u
            WHERE u."roleId" IS NOT NULL AND btrim(u."roleId") <> ''
              AND NOT ('54' = ANY(string_to_array(btrim(u."roleId"), ',')))
              ${notInSql}
            ORDER BY u.user_id::bigint DESC NULLS LAST
            LIMIT $1 OFFSET $2`,
          [limit, offset],
        );
        const rolesRes = await pool.query(`SELECT id, name, department FROM legacy_archive.webxl_role`);
        const rolesMap = new Map<number, { role_id: number; role_name: string; department: string }>();
        for (const r of rolesRes.rows) {
          rolesMap.set(Number(r.id), {
            role_id: Number(r.id),
            role_name: r.name,
            department: r.department,
          });
        }
        const users = [];
        for (const row of usersRes.rows) {
          const userId = Number(row.user_id);
          const assignedCompanyCount = await getAssignedCompanyCount(userId);
          const roleIds = String(row.roleId ?? "")
            .split(",")
            .map((s) => parseInt(s.trim(), 10))
            .filter((n) => !Number.isNaN(n));
          const roles = roleIds.map((rid) => rolesMap.get(rid)).filter(Boolean);
          users.push({
            user_id: userId,
            user_name: row.user_name,
            email: row.email,
            assigned_company_count: assignedCompanyCount,
            roles,
          });
        }
        const countRes = await pool.query<{ total: string }>(
          `SELECT COUNT(*)::int AS total FROM legacy_archive.webxl_user u
            WHERE u."roleId" IS NOT NULL AND btrim(u."roleId") <> ''
              AND NOT ('54' = ANY(string_to_array(btrim(u."roleId"), ',')))
              ${notInSql}`,
        );
        const totalRecords = Number(countRes.rows[0]?.total ?? 0);
        return void res.json({
          status: "true",
          message: "Users fetched successfully",
          result: "success",
          pagination: {
            current_page: page,
            total_pages: Math.ceil(totalRecords / limit) || 0,
            total_records: totalRecords,
            per_page: limit,
          },
          data: users,
        });
      }
      default:
        return void res.json({ status: "false", data: "No data found", result: "not found" });
    }
  } catch (err: unknown) {
    console.error("[legacy-external-api]", ep, err);
    return void res.json({
      status: "false",
      message: "An error occurred while processing the request",
      result: "error",
      error_details: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function handleCompanyPhp(_req: Request, res: Response) {
  const { rows } = await pool.query(CUSTOMERS_SQL_COMPANY_PHP);
  return void res.json(legacyListResponse(rows));
}