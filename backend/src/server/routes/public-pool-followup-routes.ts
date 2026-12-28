import { type Express } from "express";
import { pool } from "../db";
import {
  RECENT_DEAL_CUSTOMERS_SQL,
  RECENT_SERVICE_FOLLOWUPS_SQL,
  normServiceName,
} from "../services/public-pool-followup.service";
import {
  LEGACY_MAIN_SERVICE_ID_TO_NAME,
  legacySubServicesByMainId,
} from "../../shared/followup-services-catalog";

export function registerPublicPoolFollowupRoutes(app: Express) {
  const subServicesMap: Record<string, string[]> = {
    "1": legacySubServicesByMainId("1"),
    "2": legacySubServicesByMainId("2"),
    "3": legacySubServicesByMainId("3"),
    "4": legacySubServicesByMainId("4"),
    "5": legacySubServicesByMainId("5"),
  };

  const mainServiceNames: Record<string, string> = { ...LEGACY_MAIN_SERVICE_ID_TO_NAME };

  const getExcludedBaseQuery = `
    SELECT customer_id::text FROM drm.quotations WHERE created_at >= NOW() - INTERVAL '60 days'
    UNION
    SELECT customer_id::text FROM drm.invoices WHERE created_at >= NOW() - INTERVAL '60 days'
  `;

  // Shared numbers for the counters: total companies, companies with a quotation /
  // invoice in 60 days (nothing open for them), and per normalized sub-service the
  // other companies followed up on it in 60 days.
  async function countsBase() {
    const [totalRes, dealRes, subRes] = await Promise.all([
      pool.query("SELECT COUNT(*)::int AS count FROM drm.customers WHERE coalesce(is_deleted, false) = false"),
      pool.query(`SELECT COUNT(DISTINCT customer_id)::int AS count FROM (${RECENT_DEAL_CUSTOMERS_SQL}) d`),
      pool.query(
        `SELECT r.sub, array_agg(DISTINCT r.customer_id::text) AS ids
           FROM (${RECENT_SERVICE_FOLLOWUPS_SQL}) r
          WHERE NOT EXISTS (SELECT 1 FROM (${RECENT_DEAL_CUSTOMERS_SQL}) d WHERE d.customer_id = r.customer_id)
          GROUP BY r.sub`,
      ),
    ]);
    const bySub = new Map<string, string[]>();
    for (const r of subRes.rows) bySub.set(String(r.sub), r.ids || []);
    return { total: totalRes.rows[0].count as number, deal: dealRes.rows[0].count as number, bySub };
  }

  // 1. GET /api/sales/public-pool-followup/main-services
  app.get("/api/sales/public-pool-followup/main-services", async (req, res) => {
    try {
      const { total, deal, bySub } = await countsBase();
      const result: Record<string, number> = {};
      for (const id of Object.keys(mainServiceNames)) {
        const followed = new Set<string>();
        for (const sub of subServicesMap[id] || []) {
          for (const cid of bySub.get(normServiceName(sub)) || []) followed.add(cid);
        }
        result[id] = Math.max(0, total - deal - followed.size);
      }
      res.json(result);
    } catch (err: any) {
      console.error("Error fetching main-services counts:", err);
      res.status(500).json({ error: "Failed to fetch counts" });
    }
  });

  // 2. GET /api/sales/public-pool-followup/sub-services
  app.get("/api/sales/public-pool-followup/sub-services", async (req, res) => {
    try {
      const mainServiceId = req.query.mainServiceId as string;
      if (!mainServiceId || !subServicesMap[mainServiceId]) {
        return res.status(400).json({ error: "Invalid mainServiceId" });
      }
      const { total, deal, bySub } = await countsBase();
      res.json(
        subServicesMap[mainServiceId].map((sub) => ({
          name: sub,
          count: Math.max(0, total - deal - (bySub.get(normServiceName(sub))?.length || 0)),
        })),
      );
    } catch (err: any) {
      console.error("Error fetching sub-services counts:", err);
      res.status(500).json({ error: "Failed to fetch sub-services counts" });
    }
  });

  // GET /api/sales/global-company-search?q= — old func.php `searchGlobalCompany`
  // (Global Quotation / Global Follow-up pages): any customer in DRM by company
  // name or company ID, newest first, max 20.
  app.get("/api/sales/global-company-search", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "Not authenticated" });
      const q = String(req.query.q ?? "").trim();
      if (q.length < 2) return res.json({ data: [] });
      // Company ID from its start (with or without the "pk" prefix).
      const idPrefix = `${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      // Company name from the start of a word (spaces/punctuation ignored).
      const compact = q.toLowerCase().replace(/[^a-z0-9]/g, "");
      const wordRe = compact ? "\\m" + compact.split("").join("[^a-z0-9]*") : "";
      const result = await pool.query(
        `SELECT c.id, c.drm_id AS com_id, c.company_name AS cname, c.account_name,
                c.email, c.phone, coalesce(u.full_name, u.name) AS assigned_to
           FROM drm.customers c
           LEFT JOIN drm.users u ON c.owner_user_id = u.id
          WHERE coalesce(c.is_deleted, false) = false
            AND (($2 <> '' AND lower(c.company_name) ~ $2) OR c.drm_id ILIKE $1 OR c.drm_id ILIKE ('pk' || $1))
          ORDER BY c.created_at DESC
          LIMIT 20`,
        [idPrefix, wordRe],
      );
      res.json({ data: result.rows });
    } catch (err: any) {
      console.error("Error in global company search:", err);
      res.status(500).json({ error: "Failed to search customers" });
    }
  });

  // 3. GET /api/sales/public-pool-followup/customers
  app.get("/api/sales/public-pool-followup/customers", async (req, res) => {
    try {
      const subService = (req.query.subService as string) || "";
      const page = parseInt(req.query.page as string) || 1;
      const pageSize = 50;
      const offset = (page - 1) * pageSize;

      if (!subService) {
        return res.status(400).json({ error: "subService is required" });
      }

      // Companies whose THIS service is open: no follow-up on it in 60 days and no
      // quotation / invoice in 60 days. "Assigned To" stays the company's owner.
      const query = `
        SELECT
          c.id, c.drm_id as com_id, c.company_name as cname, c.account_name,
          c.email, c.phone, coalesce(u.full_name, u.name) as assigned_to
        FROM drm.customers c
        LEFT JOIN drm.users u ON c.owner_user_id = u.id
        WHERE coalesce(c.is_deleted, false) = false
          AND NOT EXISTS (
            SELECT 1 FROM (${RECENT_SERVICE_FOLLOWUPS_SQL}) r
             WHERE r.customer_id = c.id AND r.sub = $1
          )
          AND NOT EXISTS (SELECT 1 FROM (${RECENT_DEAL_CUSTOMERS_SQL}) d WHERE d.customer_id = c.id)
        ORDER BY c.created_at DESC
        LIMIT $2 OFFSET $3
      `;

      const result = await pool.query(query, [normServiceName(subService), pageSize + 1, offset]);
      
      const hasNextPage = result.rows.length > pageSize;
      const data = hasNextPage ? result.rows.slice(0, pageSize) : result.rows;

      res.json({
        data,
        hasNextPage,
      });
    } catch (err: any) {
      console.error("Error fetching customers for follow-up:", err);
      res.status(500).json({ error: "Failed to fetch customers" });
    }
  });
}
