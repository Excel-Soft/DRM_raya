/**
 * Audit Reports (admin only) — "Dept. Wise Performance", the DRM version of the
 * management sheet "Dept. Wise Performance - Jan-Jun 2026.xlsx", for any date range.
 *
 * Per department (drm.audit_report_departments):
 *   Salaries     = gross salary x months worked in the range. A person = all active
 *                  accounts sharing one attendance ID; gross = basic + all allowances
 *                  of every account (the old salary_distribution split).
 *   Commission   = webxl_vas_comm_final.final_pay_amount for the months in the range.
 *   Own expenses = office expenses on heads assigned to the department.
 *   Office share = ADMIN-head expenses / all people x team size (not for office_share=false).
 *   Revenue      = paid invoices for the department's services (Invoice Earned), plus the
 *                  team's own paid invoices (VAS) when vas_revenue.
 *   Extra disc.  = extra_discount_pkr of the team's approved GMs (sales_metrics depts).
 *   Net          = Revenue - Salaries - Commission - Own expenses - Office share - Extra disc.
 * Department of a person: drm.audit_report_employee_departments (by attendance ID).
 * Category of an expense head: drm.audit_report_expense_heads (ADMIN / EXCLUDE / dept).
 */
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { normalizeRole } from "../utils/role-utils";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UNASSIGNED = "Unassigned";
const NUM = (col: string) =>
  `(CASE WHEN btrim(coalesce(${col}::text, '')) ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN btrim(${col}::text)::numeric ELSE 0 END)`;

function isAdmin(req: Request): boolean {
  const u = req.user as any;
  if (!u || u.impersonatorId) return false;
  const role = normalizeRole(u.activeRoleId || u.roleId || "");
  return role === "admin" || role === "super_admin";
}

function guard(req: Request, res: Response): boolean {
  if (!req.user) { res.status(401).json({ error: "Not authenticated" }); return false; }
  if (!isAdmin(req)) { res.status(403).json({ error: "Audit Reports are for Admin only." }); return false; }
  return true;
}

/** Calendar months covered by [from, to] (inclusive dates), partial months by days. */
function monthsBetween(from: Date, to: Date): number {
  if (to < from) return 0;
  let total = 0;
  let y = from.getUTCFullYear();
  let m = from.getUTCMonth();
  while (y < to.getUTCFullYear() || (y === to.getUTCFullYear() && m <= to.getUTCMonth())) {
    const monthStart = Date.UTC(y, m, 1);
    const monthEnd = Date.UTC(y, m + 1, 0);
    const days = new Date(monthEnd).getUTCDate();
    const s = Math.max(monthStart, from.getTime());
    const e = Math.min(monthEnd, to.getTime());
    if (e >= s) total += (Math.round((e - s) / 86_400_000) + 1) / days;
    m += 1;
    if (m > 11) { m = 0; y += 1; }
  }
  return Math.round(total * 100) / 100;
}

function parseJoin(v: unknown): Date | null {
  const s = String(v ?? "").trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return isNaN(d.getTime()) ? null : d;
}

const round = (n: number) => Math.round(n * 100) / 100;

export function registerAuditReportRoutes(app: Express) {
  app.get("/api/audit-reports/dept-wise", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const start = String(req.query.start || "");
    const end = String(req.query.end || "");
    if (!DATE_RE.test(start) || !DATE_RE.test(end) || start > end) {
      return res.status(400).json({ error: "start and end dates (YYYY-MM-DD) are required" });
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL statement_timeout = '30s'");
      const range = [start, end];

      const [deptRes, peopleRes, commRes, gmRes, vasRes, invRes, expRes] = await Promise.all([
        client.query(`SELECT name, sort_order, office_share, vas_revenue, sales_metrics, project_departments
                        FROM drm.audit_report_departments ORDER BY sort_order, name`),
        // One person = all active accounts sharing an attendance ID.
        client.query(`
          WITH acc AS (
            SELECT u.id, btrim(u.attendance_id) AS att, u.full_name, u.username, u.branch, u.join_date,
                   ${NUM("u.basic_salary")} + ${NUM("u.daily_allowance")} + ${NUM("u.mobile_allowance")}
                     + ${NUM("u.admin_allowance")} + ${NUM("u.conveyance_allowance")} AS gross
              FROM drm.users u
             WHERE u.is_active = true
               AND nullif(btrim(u.attendance_id), '') IS NOT NULL AND btrim(u.attendance_id) NOT IN ('0', '-')
          )
          SELECT a.att,
                 (array_agg(a.full_name ORDER BY (coalesce(a.username, '') ~ '_uid'), a.full_name))[1] AS name,
                 (array_agg(a.branch ORDER BY (coalesce(a.username, '') ~ '_uid')))[1] AS branch,
                 min(a.join_date) FILTER (WHERE a.join_date ~ '^\\d{4}-\\d{2}-\\d{2}') AS join_date,
                 sum(a.gross)::float8 AS gross,
                 count(*)::int AS accounts,
                 coalesce(d.department, '${UNASSIGNED}') AS department
            FROM acc a
            LEFT JOIN drm.audit_report_employee_departments d ON d.attendance_id = a.att
           GROUP BY a.att, d.department`),
        // Commission paid for the months in the range (legacy user id -> attendance ID).
        client.query(`
          SELECT btrim(lu.att_id) AS att, sum(coalesce(c.final_pay_amount, 0))::float8 AS amount
            FROM drm.webxl_vas_comm_final c
            JOIN legacy_archive.webxl_user lu ON lu.user_id::text = c.user_id::text
           WHERE c.comm_year ~ '^\\d{4}$' AND c.comm_month ~ '^\\d{1,2}$'
             AND make_date(c.comm_year::int, c.comm_month::int, 1) >= date_trunc('month', $1::date)
             AND make_date(c.comm_year::int, c.comm_month::int, 1) <= $2::date
           GROUP BY 1`, range),
        // GM sellers: new customers, extra discount (PKR) and average total discount.
        client.query(`
          SELECT btrim(u.attendance_id) AS att,
                 count(*) FILTER (WHERE g.entry_type = '1' OR g.entry_type ILIKE 'new%')::int AS nc,
                 count(*)::int AS gms,
                 sum(coalesce(g.extra_discount_pkr, 0))::float8 AS extra_pkr,
                 sum(coalesce(g.alibaba_discount_usd, 0) + coalesce(g.extra_discount_usd, 0))::float8 AS disc_usd,
                 sum(coalesce(g.package_price_usd, 0))::float8 AS package_usd
            FROM drm.gm_entries g
            JOIN drm.users u ON u.id = g.sales_person_id
           WHERE coalesce(g.is_deleted, false) = false AND g.status IN ('Approved', 'Completed')
             AND g.created_at >= $1::date AND g.created_at < $2::date + 1
           GROUP BY 1`, range),
        // VAS: the person's own paid invoices (PKR; USD x dollar rate).
        client.query(`
          SELECT btrim(u.attendance_id) AS att,
                 sum(CASE WHEN upper(coalesce(i.currency, 'PKR')) = 'USD' THEN i.total * coalesce(i.dollar_rate, 0) ELSE i.total END)::float8 AS amount
            FROM drm.invoices i
            JOIN drm.users u ON u.id = i.created_by_user_id
           WHERE coalesce(i.is_deleted, false) = false AND i.paid_at >= $1::date AND i.paid_at < $2::date + 1
           GROUP BY 1`, range),
        // Invoice Earned per service department (project_department of the sold sub-service).
        client.query(`
          -- New invoices: productId (sub-service id or name) + totalPkr; invoices copied from
          -- the old DRM: name + total.
          -- Item amounts of old invoices are unreliable (e.g. 167,400 on a 23,999 invoice), so
          -- the invoice total (PKR) is split over its items in proportion to them.
          SELECT ss.pd,
                 sum(CASE WHEN tot.items_sum > 0 THEN x.amount / tot.items_sum ELSE 1.0 / tot.n END
                     * CASE WHEN upper(coalesce(i.currency, 'PKR')) = 'USD' THEN i.total * coalesce(i.dollar_rate, 0) ELSE i.total END
                 )::float8 AS amount
            FROM drm.invoices i
            CROSS JOIN LATERAL (
              SELECT count(*) AS n,
                     sum(CASE WHEN coalesce(e->>'totalPkr', e->>'total') ~ '^-?[0-9]+(\\.[0-9]+)?$'
                              THEN coalesce(e->>'totalPkr', e->>'total')::numeric ELSE 0 END) AS items_sum
                FROM jsonb_array_elements(CASE WHEN i.items ~ '^\\s*\\[' THEN i.items::jsonb ELSE '[]'::jsonb END) e
            ) tot
            CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN i.items ~ '^\\s*\\[' THEN i.items::jsonb ELSE '[]'::jsonb END) it
            CROSS JOIN LATERAL (
              SELECT coalesce(nullif(it->>'productId', ''), it->>'name') AS key,
                     CASE WHEN coalesce(it->>'totalPkr', it->>'total') ~ '^-?[0-9]+(\\.[0-9]+)?$'
                          THEN coalesce(it->>'totalPkr', it->>'total')::numeric ELSE 0 END AS amount
            ) x
            CROSS JOIN LATERAL (
              SELECT s2.project_department AS pd
                FROM drm.service_subservices s2
               WHERE s2.id::text = x.key OR lower(btrim(s2.name)) = lower(btrim(x.key))
               ORDER BY (s2.project_department IS NULL), (s2.id::text = x.key) DESC
               LIMIT 1
            ) ss
           WHERE coalesce(i.is_deleted, false) = false AND i.paid_at >= $1::date AND i.paid_at < $2::date + 1
             AND ss.pd IS NOT NULL
           GROUP BY 1`, range),
        // Office expenses by head, with the admin's category for the head.
        client.query(`
          SELECT o.expense_head AS head_id, a.code, a.name, h.category,
                 sum(o.amount)::float8 AS amount, count(*)::int AS entries
            FROM drm.office_expenses o
            LEFT JOIN drm.account_heads a ON a.id::text = o.expense_head
            LEFT JOIN drm.audit_report_expense_heads h ON h.account_head_id = o.expense_head
           WHERE o.expense_date >= $1::date AND o.expense_date < $2::date + 1
           GROUP BY 1, 2, 3, 4`, range),
      ]);
      await client.query("COMMIT");

      const from = new Date(`${start}T00:00:00Z`);
      const to = new Date(`${end}T00:00:00Z`);
      const rangeMonths = monthsBetween(from, to);
      const comm = new Map(commRes.rows.map((r: any) => [String(r.att), Number(r.amount) || 0]));
      const gm = new Map(gmRes.rows.map((r: any) => [String(r.att), r]));
      const vas = new Map(vasRes.rows.map((r: any) => [String(r.att), Number(r.amount) || 0]));
      const invByPd = new Map(invRes.rows.map((r: any) => [String(r.pd ?? ""), Number(r.amount) || 0]));

      // Expenses
      let adminTotal = 0;
      let notSetTotal = 0;
      const deptExp = new Map<string, number>();
      const expenseHeads = expRes.rows.map((r: any) => {
        const amount = Number(r.amount) || 0;
        // Heads outside the 3xxxx expense range (assets, liabilities, CEO / owner accounts)
        // are not office expenses unless the admin says otherwise.
        const cat = r.category ? String(r.category) : (/^3/.test(String(r.code || "")) ? null : "EXCLUDE");
        if (cat === "ADMIN") adminTotal += amount;
        else if (!cat) notSetTotal += amount;
        else if (cat !== "EXCLUDE") deptExp.set(cat, (deptExp.get(cat) || 0) + amount);
        return { headId: r.head_id, code: r.code, name: r.name, category: cat, autoExcluded: !r.category && cat === "EXCLUDE", amount: round(amount), entries: r.entries };
      }).sort((a: any, b: any) => b.amount - a.amount);

      // People
      const people = peopleRes.rows.map((r: any) => {
        const join = parseJoin(r.join_date);
        const effFrom = join && join > from ? join : from;
        const months = monthsBetween(effFrom, to);
        const g: any = gm.get(String(r.att));
        const packageUsd = Number(g?.package_usd || 0);
        return {
          attendanceId: String(r.att),
          name: r.name,
          department: r.department,
          branch: r.branch,
          joinDate: r.join_date || null,
          accounts: r.accounts,
          grossSalary: round(Number(r.gross) || 0),
          months,
          salary: round((Number(r.gross) || 0) * months),
          commission: round(comm.get(String(r.att)) || 0),
          nc: Number(g?.nc || 0),
          gms: Number(g?.gms || 0),
          extraDiscountPkr: round(Number(g?.extra_pkr || 0)),
          avgDiscount: packageUsd > 0 ? Math.round((Number(g.disc_usd) / packageUsd) * 1000) / 1000 : null,
          vas: round(vas.get(String(r.att)) || 0),
        };
      });
      // Office share is split over people with a department (Unassigned are not counted).
      const knownDepts = new Set(deptRes.rows.map((d: any) => String(d.name)));
      const headcount = people.filter((p) => knownDepts.has(p.department)).length;
      const perHead = headcount > 0 ? adminTotal / headcount : 0;

      const deptRows: any[] = deptRes.rows.map((d: any) => ({ ...d }));
      const known = new Set(deptRows.map((d) => d.name));
      if (people.some((p) => !known.has(p.department))) {
        deptRows.push({ name: UNASSIGNED, sort_order: 999, office_share: false, vas_revenue: false, sales_metrics: false, project_departments: [] });
      }

      const departments = deptRows.map((d) => {
        const team = people.filter((p) => p.department === d.name || (d.name === UNASSIGNED && !known.has(p.department)))
          .sort((a, b) => b.grossSalary - a.grossSalary);
        const sum = (k: keyof (typeof team)[number]) => round(team.reduce((s, p) => s + (Number(p[k]) || 0), 0));
        const salaries = sum("salary");
        const commission = sum("commission");
        const ownExpenses = round(deptExp.get(d.name) || 0);
        const officeShare = d.office_share ? round(perHead * team.length) : 0;
        const invoiceEarned = round((d.project_departments || []).reduce((s: number, pd: string) => s + (invByPd.get(pd) || 0), 0));
        const vasEarned = d.vas_revenue ? sum("vas") : 0;
        const extraDiscount = d.sales_metrics ? sum("extraDiscountPkr") : 0;
        const revenue = round(invoiceEarned + vasEarned);
        const cost = round(salaries + commission + ownExpenses + officeShare + extraDiscount);
        const discUsd = team.reduce((s, p) => s + Number((gm.get(p.attendanceId) as any)?.disc_usd || 0), 0);
        const pkgUsd = team.reduce((s, p) => s + Number((gm.get(p.attendanceId) as any)?.package_usd || 0), 0);
        return {
          name: d.name,
          officeShareApplies: d.office_share,
          vasRevenue: d.vas_revenue,
          salesMetrics: d.sales_metrics,
          projectDepartments: d.project_departments || [],
          teamSize: team.length,
          grossMonthly: sum("grossSalary"),
          salaries, commission, ownExpenses, officeShare, invoiceEarned, vasEarned, extraDiscount,
          nc: team.reduce((s, p) => s + p.nc, 0),
          avgDiscount: pkgUsd > 0 ? Math.round((discUsd / pkgUsd) * 1000) / 1000 : null,
          revenue, cost, net: round(revenue - cost),
          team: d.sales_metrics ? team : team.map(({ nc, gms, extraDiscountPkr, avgDiscount, ...rest }) => rest),
        };
      }).filter((d) => d.teamSize > 0 || d.revenue > 0 || d.ownExpenses > 0);

      const totals = departments.reduce((t: any, d) => {
        for (const k of ["teamSize", "grossMonthly", "salaries", "commission", "ownExpenses", "officeShare", "invoiceEarned", "vasEarned", "extraDiscount", "revenue", "cost", "net"]) {
          t[k] = round((t[k] || 0) + (d as any)[k]);
        }
        return t;
      }, {});

      res.json({
        range: { start, end, months: rangeMonths },
        adminExpenses: round(adminTotal),
        notSetExpenses: round(notSetTotal),
        headcount,
        perHeadOfficeShare: round(perHead),
        totals,
        departments,
        expenseHeads,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("[audit-reports] dept-wise error", error);
      res.status(500).json({ error: "Failed to build the report" });
    } finally {
      client.release();
    }
  });

  // Settings: departments, people -> department, expense heads -> category.
  app.get("/api/audit-reports/settings", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    try {
      const [depts, people, heads] = await Promise.all([
        pool.query(`SELECT name FROM drm.audit_report_departments ORDER BY sort_order, name`),
        pool.query(`
          SELECT btrim(u.attendance_id) AS att,
                 (array_agg(u.full_name ORDER BY (coalesce(u.username, '') ~ '_uid'), u.full_name))[1] AS name,
                 string_agg(DISTINCT u.full_name, ', ') AS account_names,
                 d.department
            FROM drm.users u
            LEFT JOIN drm.audit_report_employee_departments d ON d.attendance_id = btrim(u.attendance_id)
           WHERE u.is_active = true AND nullif(btrim(u.attendance_id), '') IS NOT NULL AND btrim(u.attendance_id) NOT IN ('0', '-')
           GROUP BY 1, d.department
           ORDER BY (d.department IS NULL) DESC, 2`),
        pool.query(`
          SELECT a.id::text AS id, a.code, a.name, h.category,
                 (SELECT count(*)::int FROM drm.office_expenses o WHERE o.expense_head = a.id::text) AS entries
            FROM drm.account_heads a
            LEFT JOIN drm.audit_report_expense_heads h ON h.account_head_id = a.id::text
           WHERE EXISTS (SELECT 1 FROM drm.office_expenses o WHERE o.expense_head = a.id::text)
           ORDER BY (h.category IS NULL) DESC, a.code`),
      ]);
      res.json({
        departments: depts.rows.map((r: any) => r.name),
        people: people.rows.map((r: any) => ({ attendanceId: r.att, name: r.name, accountNames: r.account_names, department: r.department })),
        expenseHeads: heads.rows,
      });
    } catch (error) {
      console.error("[audit-reports] settings error", error);
      res.status(500).json({ error: "Failed to load settings" });
    }
  });

  app.put("/api/audit-reports/settings/employee", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const att = String(req.body?.attendanceId || "").trim();
    const department = String(req.body?.department || "").trim();
    if (!att || !department) return res.status(400).json({ error: "attendanceId and department are required" });
    try {
      const ok = await pool.query(`SELECT 1 FROM drm.audit_report_departments WHERE name = $1`, [department]);
      if (!ok.rowCount) return res.status(400).json({ error: "Unknown department" });
      await pool.query(
        `INSERT INTO drm.audit_report_employee_departments (attendance_id, department, updated_by, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (attendance_id) DO UPDATE SET department = EXCLUDED.department, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [att, department, (req.user as any).userId || null],
      );
      res.json({ success: true });
    } catch (error) {
      console.error("[audit-reports] save employee error", error);
      res.status(500).json({ error: "Failed to save" });
    }
  });

  app.put("/api/audit-reports/settings/expense-head", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const headId = String(req.body?.headId || "").trim();
    const category = String(req.body?.category || "").trim();
    if (!headId || !category) return res.status(400).json({ error: "headId and category are required" });
    try {
      if (!["ADMIN", "EXCLUDE"].includes(category)) {
        const ok = await pool.query(`SELECT 1 FROM drm.audit_report_departments WHERE name = $1`, [category]);
        if (!ok.rowCount) return res.status(400).json({ error: "Unknown category" });
      }
      await pool.query(
        `INSERT INTO drm.audit_report_expense_heads (account_head_id, category, updated_by, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (account_head_id) DO UPDATE SET category = EXCLUDED.category, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [headId, category, (req.user as any).userId || null],
      );
      res.json({ success: true });
    } catch (error) {
      console.error("[audit-reports] save head error", error);
      res.status(500).json({ error: "Failed to save" });
    }
  });
}
