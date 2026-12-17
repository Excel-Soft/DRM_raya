// Admin dashboard widgets from the old DRM admin home:
//   Today GM (Today / Month), Complaints List (Today / Pending / Today Send Email),
//   Monthly VAS Analytics (Vas 50k / 100k / 150k) and Alibaba Payment Pending.
// One small endpoint so the dashboard makes a single request for all four.
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { normalizeRole } from "../utils/role-utils";
import { fetchLegacyDollarFullPayments } from "../utils/dollar-system-legacy";

const ALLOWED = new Set(["admin", "super_admin", "super_hod", "hod"]);
const LNUM = (c: string) =>
  `COALESCE(substring(regexp_replace(replace(${c}::text, ',', ''), '[.]{2,}', '.', 'g') from '-?[0-9]+(?:[.][0-9]+)?')::numeric, 0)`;

export function registerAdminDashboardWidgetRoutes(app: Express) {
  app.get("/api/dashboard/admin-widgets", async (req: Request, res: Response) => {
    try {
      const u = req.user as any;
      if (!u) return res.status(401).json({ error: "Not authenticated" });
      const role = normalizeRole(u.activeRoleId || u.roleId);
      if (!ALLOWED.has(role) && !ALLOWED.has(String(u.activeRoleId || u.roleId || "").toLowerCase())) {
        return res.status(403).json({ error: "Forbidden" });
      }
      const gmPeriod = req.query.gmPeriod === "month" ? "month" : "today";
      const abType = ["New", "Rc", "Ec", "Rc-Up"].includes(String(req.query.abType)) ? String(req.query.abType) : "all";

      const [todayGm, complaintsToday, complaintsPending, emailsToday, vas, abPending] = await Promise.all([
        pool.query(
          `SELECT g.id, g.company_name AS company, g.package_type AS package,
                  coalesce(nullif(g.sales_person_name, ''), u.full_name, u.name) AS person,
                  coalesce(nullif(g.payment_status, ''), g.status::text) AS status,
                  CASE WHEN g.entry_type::text IN ('1', 'New') THEN 'New'
                       WHEN g.entry_type::text = '0' OR g.entry_type::text ILIKE 'Renew%' THEN 'Rc'
                       WHEN g.entry_type::text = '2' THEN 'Ec'
                       WHEN g.entry_type::text = '3' THEN 'Rc-Up'
                       WHEN g.entry_type::text = '4' THEN 'Kwa'
                       ELSE coalesce(g.entry_type::text, '') END AS type,
                  coalesce(g.package_price_usd, g.amount_usd) AS price, g.created_at AS "createdAt"
             FROM drm.gm_entries g
             LEFT JOIN drm.users u ON u.id = g.sales_person_id
            WHERE coalesce(g.is_deleted, false) = false
              AND g.created_at >= ${gmPeriod === "month" ? "(date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')" : "(date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')"}
            ORDER BY g.created_at DESC
            LIMIT 300`,
        ),
        complaintsQuery("t.created_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')"),
        complaintsQuery("t.status::text = 'Open'"),
        pool.query(
          `SELECT e.id, e.receiver, e.type, e.create_at AS "createdAt",
                  coalesce(c.company_name, '') AS company, coalesce(us.name, '') AS sender
             FROM legacy_archive.webxl_email_history e
             LEFT JOIN migration_meta.migration_legacy_ids mc
               ON mc.entity_type = 'customer' AND mc.legacy_table = 'webxl_company' AND mc.legacy_id = e.com_id::text
             LEFT JOIN drm.customers c ON c.id::text = mc.modern_id
             LEFT JOIN legacy_archive.webxl_user us ON us._source_table = 'webxl_user' AND us._legacy_pk = e.user_id::text
            WHERE left(e.create_at::text, 10) = to_char(((now() AT TIME ZONE 'Asia/Karachi')::date), 'YYYY-MM-DD')
            ORDER BY e.create_at DESC LIMIT 200`,
        ),
        // Old userMonthlyAchiveTarget50Kor100Kor150K2: sum of this month's payments on
        // each sales person's companies; >= 50k / 100k / 150k buckets.
        pool.query(
          `SELECT coalesce(u.full_name, u.name) AS name, sum(${LNUM("p.amount")})::float AS total
             FROM legacy_archive.webxl_payments p
             JOIN migration_meta.migration_legacy_ids mc
               ON mc.entity_type = 'customer' AND mc.legacy_table = 'webxl_company' AND mc.legacy_id = p.com_id::text
             JOIN drm.customers c ON c.id::text = mc.modern_id
             JOIN drm.users u ON u.id = c.owner_user_id
            WHERE left(p.create_date::text, 7) = to_char(((now() AT TIME ZONE 'Asia/Karachi')::date), 'YYYY-MM')
            GROUP BY 1
           HAVING sum(${LNUM("p.amount")}) >= 50000
            ORDER BY 2 DESC`,
        ),
        fetchLegacyDollarFullPayments(pool, { page: 1, pageSize: 200, type: abType } as any),
      ]);

      const vasRows = vas.rows.map((r: any) => ({ name: r.name, total: Math.round(Number(r.total || 0)) }));
      res.json({
        todayGm: { period: gmPeriod, items: todayGm.rows },
        complaints: {
          today: complaintsToday.rows,
          pending: complaintsPending.rows,
          todayEmails: emailsToday.rows,
        },
        vas: {
          vas50k: vasRows.filter((r) => r.total < 100000),
          vas100k: vasRows.filter((r) => r.total >= 100000 && r.total < 150000),
          vas150k: vasRows.filter((r) => r.total >= 150000),
        },
        alibabaPending: {
          type: abType,
          total: (abPending as any).total ?? 0,
          items: ((abPending as any).data ?? []).map((r: any) => ({
            company: r.company, package: r.package, person: r.salePerson, type: r.type, date: r.date,
          })),
        },
      });
    } catch (err) {
      console.error("admin-widgets failed:", err);
      res.status(500).json({ error: "Failed to load admin dashboard widgets" });
    }
  });
}

function complaintsQuery(where: string) {
  return pool.query(
    `SELECT t.id, t.created_at AS "createdAt", coalesce(c.company_name, '') AS company,
            coalesce(a.full_name, a.name, cb.full_name, cb.name, '') AS tasker,
            coalesce(qs.name, t.subject, '') AS project, t.status::text AS status,
            coalesce(lc.detail, '') AS detail, t.external_reference AS "ticketNo"
       FROM drm.support_tickets t
       LEFT JOIN drm.customers c ON c.id = t.customer_id
       LEFT JOIN drm.users a ON a.id = t.assigned_to_user_id
       LEFT JOIN drm.users cb ON cb.id::text = t.created_by
       LEFT JOIN legacy_archive.webxl_quotation_services qs ON qs.id::text = t.subject
       LEFT JOIN legacy_archive.webxl_complaints lc ON lc.ticket_no = t.external_reference
      WHERE coalesce(t.is_deleted, false) = false AND ${where}
      ORDER BY t.created_at DESC
      LIMIT 200`,
  );
}
