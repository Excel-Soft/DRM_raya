/**
 * Active Clients — port of old DRM active_clients page
 * (layouts/Helper/active-client-helper.php, active_clients_call).
 *
 * Old page: only sale roles (2, 25 → sales_manager / sales_executive) and service
 * roles (27, 29 → service_manager / service_executive) may use it; everyone else
 * gets "Access Denied". It lists the logged-in user's assigned companies created
 * from November 2024 onwards, server-side paginated.
 *
 * The helper's PHP source was not available, so "assigned" follows the same
 * rules used elsewhere in this port:
 *   - Sale:    customers.owner_user_id = user, or (owner empty AND the migrated
 *              company's old webxl_company.assignId = user)
 *   - Service: companies in the user's service pool (service_pool_entries.service_person_id,
 *              or the migrated webxl_servicepool row of the user)
 * "From November 2024" is the company's create date for sale, and the date the
 * company entered the user's service pool for service (service companies are old).
 * Person / email / phone come from customer_contacts (customers.account_name holds
 * the phone and customers.email a migration placeholder for migrated companies).
 */
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { normalizeRole } from "../utils/role-utils";

const FROM_DATE = "2024-11-01";
const FILTER_TEXT = "Companies from November 2024 onwards";

const SALE_ROLES = new Set(["sales_manager", "sales_executive", "sales_assistant_manager"]);
const SERVICE_ROLES = new Set(["service_manager", "service_executive", "service_assistant_manager"]);

const ROLE_LABEL: Record<string, string> = {
  sales_manager: "Sales Manager",
  sales_executive: "Sales Executive",
  sales_assistant_manager: "Sales Assistant Manager",
  service_manager: "Service Manager",
  service_executive: "Service Executive",
  service_assistant_manager: "Service Assistant Manager",
};

const SALE_SCOPE_SQL = `
  SELECT c.id, c.created_at AS since FROM drm.customers c WHERE c.owner_user_id = $1::uuid
  UNION
  SELECT c.id, c.created_at
    FROM migration_meta.migration_legacy_ids um
    JOIN legacy_archive.webxl_company w ON btrim(w."assignId"::text) = um.legacy_id
    JOIN migration_meta.migration_legacy_ids cm
      ON cm.entity_type = 'customer' AND cm.legacy_table = 'webxl_company' AND cm.legacy_id = w.id::text
    JOIN drm.customers c ON c.id::text = cm.modern_id AND c.owner_user_id IS NULL
   WHERE um.entity_type = 'user' AND um.legacy_table = 'webxl_user' AND um.modern_id = $1::text`;

const SERVICE_SCOPE_SQL = `
  SELECT id, max(since) AS since FROM (
    SELECT spe.customer_id AS id, spe.started_at::timestamp AS since
      FROM drm.service_pool_entries spe WHERE spe.service_person_id = $1::uuid
    UNION ALL
    SELECT sp.customer_id,
           CASE WHEN (sp.payload->>'create_date') ~ '^\\d{4}-\\d{2}-\\d{2}' AND (sp.payload->>'create_date') NOT LIKE '0000%'
                THEN substr(sp.payload->>'create_date', 1, 19)::timestamp ELSE sp.created_at::timestamp END
      FROM drm.legacy_servicepool sp WHERE sp.user_id = $1::uuid AND sp.customer_id IS NOT NULL
  ) x GROUP BY id`;

export function registerActiveClientsRoutes(app: Express) {
  app.get("/api/active-clients", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ status: false, message: "Not authenticated" });
      const userId = String((req.user as any).userId);
      const role = normalizeRole((req.user as any).activeRoleId || (req.user as any).roleId);
      const isSale = SALE_ROLES.has(role);
      const isService = SERVICE_ROLES.has(role);
      if (!isSale && !isService) {
        return res.status(403).json({ status: false, accessDenied: true, message: "You are not allowed to use this page." });
      }

      const limit = [10, 25, 50, 100].includes(Number(req.query.limit)) ? Number(req.query.limit) : 50;
      const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);
      const search = String(req.query.search ?? "").trim();

      const scope = isSale ? SALE_SCOPE_SQL : SERVICE_SCOPE_SQL;
      const params: any[] = [userId, FROM_DATE];
      let where = `s.since >= $2::date`;
      if (search) {
        params.push(`%${search}%`);
        where += ` AND (c.company_name ILIKE $${params.length} OR c.account_name ILIKE $${params.length}
                    OR c.email ILIKE $${params.length} OR c.phone ILIKE $${params.length} OR c.drm_id ILIKE $${params.length})`;
      }
      const [countRes, userRes] = await Promise.all([
        pool.query(`WITH scope AS (${scope}) SELECT count(*)::int AS n FROM drm.customers c JOIN scope s ON s.id = c.id WHERE ${where}`, params),
        pool.query(
          `SELECT id::text AS user_id, coalesce(nullif(full_name,''), name, username) AS user_name, email FROM drm.users WHERE id = $1::uuid`,
          [userId],
        ),
      ]);
      const totalRecords = Number(countRes.rows[0]?.n ?? 0);
      const totalPages = Math.max(1, Math.ceil(totalRecords / limit));
      const currentPage = Math.min(page, totalPages);

      const dataParams = [...params, limit, (currentPage - 1) * limit];
      const rows = await pool.query(
        `WITH scope AS (${scope})
         SELECT c.id::text AS id,
                coalesce(nullif(c.drm_id, ''), c.id::text) AS company_id,
                c.company_name,
                nullif(c.person_name, '') AS person_name,
                CASE WHEN c.email LIKE '%@drm.migrated.local' THEN NULL ELSE nullif(c.email, '') END AS email,
                coalesce(nullif(nullif(btrim(c.phone), ''), 'null'), nullif(nullif(btrim(c.mobile), ''), 'null')) AS company_phone,
                to_char(c.created_at, 'DD-MM-YYYY HH12:MI AM') AS create_date
           FROM drm.customers c JOIN scope s ON s.id = c.id
          WHERE ${where}
          ORDER BY s.since DESC, c.created_at DESC
          LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
        dataParams,
      );

      // Contact person / email / phone (one pass for the page's companies).
      const ids = rows.rows.map((r: any) => r.id);
      if (ids.length) {
        const contacts = await pool.query(
          `SELECT DISTINCT ON (customer_id) customer_id::text AS id,
                  coalesce(nullif(nullif(btrim(person_name), ''), 'null'), nullif(nullif(btrim(account_holder_name), ''), 'null')) AS person_name,
                  CASE WHEN email LIKE '%@drm.migrated.local' THEN NULL ELSE nullif(nullif(btrim(email), ''), 'null') END AS email,
                  nullif(nullif(btrim(phone), ''), 'null') AS phone
             FROM drm.customer_contacts
            WHERE customer_id::text = ANY($1::text[])
            ORDER BY customer_id, is_primary DESC NULLS LAST, created_at ASC`,
          [ids],
        );
        const byId = new Map(contacts.rows.map((r: any) => [r.id, r]));
        for (const r of rows.rows as any[]) {
          const c: any = byId.get(r.id);
          if (!c) continue;
          r.person_name = r.person_name || c.person_name;
          r.email = r.email || c.email;
          r.company_phone = r.company_phone || c.phone;
        }
      }

      const u = userRes.rows[0];
      res.json({
        status: true,
        department: isSale ? "Sale" : "Service",
        filter: FILTER_TEXT,
        message: `${totalRecords} assigned ${totalRecords === 1 ? "company" : "companies"} found`,
        user: u ? { ...u, role_name: ROLE_LABEL[role] ?? role } : null,
        total_records: totalRecords,
        total_pages: totalPages,
        current_page: currentPage,
        count: rows.rows.length,
        limit,
        data: rows.rows,
      });
    } catch (err) {
      console.error("Error loading active clients", err);
      res.status(500).json({ status: false, message: "Failed to load active clients" });
    }
  });
}
