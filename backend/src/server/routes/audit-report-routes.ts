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
import { ROLE_REGISTRY } from "./services/rbac.service";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UNASSIGNED = "Unassigned";
/** drm.audit_kpi_rebates row holding the VAS seller share (%), not a package. */
const VAS_SELLER_KEY = "#vas_seller_share";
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

/**
 * People for the Profit & Loss KPI report: all active accounts of an attendance ID, without
 * role-54 (Deactive) accounts. Shown under the main account: the one that distributes its
 * salary (salary_distribution set), else a non-child account ("_uid" usernames and accounts
 * that receive a salary share are children). A person whose main account is deactivated
 * (role 54) is left out. Salary = every remaining account (the salary is split over them).
 */
const PL_PEOPLE_SQL = `
  WITH acc AS (
    SELECT u.id, btrim(u.attendance_id) AS att, u.full_name, u.username, u.branch, u.join_date,
           ${NUM("u.basic_salary")} + ${NUM("u.daily_allowance")} + ${NUM("u.mobile_allowance")}
             + ${NUM("u.admin_allowance")} + ${NUM("u.conveyance_allowance")} AS gross,
           '54' = ANY(string_to_array(regexp_replace(coalesce(u.role_id, ''), '\\s', '', 'g'), ',')) AS d54,
           nullif(btrim(coalesce(u.salary_distribution, '')), '') IS NOT NULL AS has_sd,
           (coalesce(u.username, '') ~ '_uid' OR EXISTS (
              SELECT 1 FROM drm.users p
               WHERE btrim(p.attendance_id) = btrim(u.attendance_id) AND p.id <> u.id
                 AND p.salary_distribution = u.id::text)) AS child,
           u.created_at
      FROM drm.users u
     WHERE u.is_active = true
       AND nullif(btrim(u.attendance_id), '') IS NOT NULL AND btrim(u.attendance_id) NOT IN ('0', '-')
  ), ranked AS (
    SELECT a.*, row_number() OVER (PARTITION BY a.att
             ORDER BY a.has_sd DESC, a.child, (coalesce(a.username, '') ~ '_uid'), a.d54, a.created_at) AS rk
      FROM acc a
  )
  SELECT a.att,
         max(a.full_name) FILTER (WHERE a.rk = 1) AS name,
         max(a.branch) FILTER (WHERE a.rk = 1) AS branch,
         min(a.join_date) FILTER (WHERE a.join_date ~ '^\\d{4}-\\d{2}-\\d{2}' AND NOT a.d54) AS join_date,
         coalesce(sum(a.gross) FILTER (WHERE NOT a.d54), 0)::float8 AS gross,
         count(*) FILTER (WHERE NOT a.d54)::int AS accounts,
         string_agg(a.full_name, ', ' ORDER BY a.rk) FILTER (WHERE NOT a.d54) AS account_names,
         coalesce(d.department, '${UNASSIGNED}') AS department
    FROM ranked a
    LEFT JOIN drm.audit_report_employee_departments d ON d.attendance_id = a.att
   GROUP BY a.att, d.department
  HAVING NOT bool_or(a.rk = 1 AND a.d54)`;

/**
 * Office location for the Dept. Size report. Lahore Gulberg is closed and its people moved to
 * DHA Raya, so every Lahore spelling (Lahore, Lahore Gulberg/Gulburg, DHA Raya) = "DHA Raya".
 */
function normLocation(v: unknown): string {
  const s = String(v ?? "").trim();
  if (!s) return "Not set";
  if (/lahore|gul[bp]|dha|raya/i.test(s)) return "DHA Raya";
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Office for the Profit & Loss KPI report only: like normLocation, but Lahore Gulberg
 * (location "Lahore Gulberg", branch "Lahore Gulburg") stays its own office instead
 * of being merged into DHA Raya. Other audit reports keep normLocation.
 */
function plLocation(v: unknown): string {
  if (/gul[bp]/i.test(String(v ?? ""))) return "Lahore Gulberg";
  return normLocation(v);
}

/** Dept. Wise Performance numbers for [start, end] (shared by the Sales Dept. report). */
async function buildDeptWise(start: string, end: string, opts: { mainAccountOnly?: boolean } = {}) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL statement_timeout = '30s'");
      const range = [start, end];

      const [deptRes, peopleRes, commRes, gmRes, vasRes, invRes, expRes] = await Promise.all([
        client.query(`SELECT name, sort_order, office_share, vas_revenue, sales_metrics, project_departments
                        FROM drm.audit_report_departments ORDER BY sort_order, name`),
        // One person = all active accounts sharing an attendance ID.
        opts.mainAccountOnly ? client.query(PL_PEOPLE_SQL) : client.query(`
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
                 NULL::text AS account_names,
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
          accountNames: r.account_names || null,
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

      return {
        range: { start, end, months: rangeMonths },
        adminExpenses: round(adminTotal),
        notSetExpenses: round(notSetTotal),
        headcount,
        perHeadOfficeShare: round(perHead),
        totals,
        departments,
        expenseHeads,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
}

export function registerAuditReportRoutes(app: Express) {
  app.get("/api/audit-reports/dept-wise", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const start = String(req.query.start || "");
    const end = String(req.query.end || "");
    if (!DATE_RE.test(start) || !DATE_RE.test(end) || start > end) {
      return res.status(400).json({ error: "start and end dates (YYYY-MM-DD) are required" });
    }
    try {
      res.json(await buildDeptWise(start, end));
    } catch (error) {
      console.error("[audit-reports] dept-wise error", error);
      res.status(500).json({ error: "Failed to build the report" });
    }
  });

  // Settings: departments, people -> department, expense heads -> category.
  /**
   * Dept. Size & Budget — the sheet's pivot of Emp. List: per Location x Department, the
   * number of people and their monthly gross salary (current active staff). A person = all
   * active accounts sharing one attendance ID (same as Dept. Wise Performance). Location:
   * drm.audit_report_employee_locations, else the DRM branch.
   */
  app.get("/api/audit-reports/dept-size", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    // Optional "as of" date: only people who had joined by then. DRM keeps no leaving date, so
    // people who left before that date (inactive now) cannot be added back.
    const asOfRaw = String(req.query.asOf || "").trim();
    if (asOfRaw && !/^\d{4}-\d{2}-\d{2}$/.test(asOfRaw)) return res.status(400).json({ error: "Invalid date" });
    const asOf = asOfRaw || null;
    const client = await pool.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL statement_timeout = '30s'");
      // One client: run the queries one after another (pg does not allow parallel queries on a client).
      const deptRes = await client.query(`SELECT name FROM drm.audit_report_departments ORDER BY sort_order, name`);
      const peopleRes = await client.query(`
          WITH acc AS (
            SELECT btrim(u.attendance_id) AS att, u.full_name, u.username, u.branch,
                   CASE WHEN u.join_date ~ '^\\d{4}-\\d{2}-\\d{2}' THEN left(u.join_date, 10) END AS jd,
                   ${NUM("u.basic_salary")} + ${NUM("u.daily_allowance")} + ${NUM("u.mobile_allowance")}
                     + ${NUM("u.admin_allowance")} + ${NUM("u.conveyance_allowance")} AS gross
              FROM drm.users u
             WHERE u.is_active = true
               AND nullif(btrim(u.attendance_id), '') IS NOT NULL AND btrim(u.attendance_id) NOT IN ('0', '-')
          )
          SELECT a.att,
                 (array_agg(a.full_name ORDER BY (coalesce(a.username, '') ~ '_uid'), a.full_name))[1] AS name,
                 (array_agg(a.branch ORDER BY (coalesce(a.username, '') ~ '_uid')))[1] AS branch,
                 sum(a.gross)::float8 AS gross,
                 min(a.jd) AS join_date,
                 coalesce(d.department, '${UNASSIGNED}') AS department,
                 l.location
            FROM acc a
            LEFT JOIN drm.audit_report_employee_departments d ON d.attendance_id = a.att
            LEFT JOIN drm.audit_report_employee_locations l ON l.attendance_id = a.att
           GROUP BY a.att, d.department, l.location`);
      const locRes = await client.query(`SELECT DISTINCT location FROM drm.audit_report_employee_locations ORDER BY 1`);
      await client.query("COMMIT");

      const allPeople = peopleRes.rows.map((r: any) => ({
        attendanceId: String(r.att),
        name: r.name,
        department: String(r.department),
        location: normLocation(r.location || r.branch),
        locationFromBranch: !r.location,
        branch: r.branch,
        grossSalary: round(Number(r.gross) || 0),
        joinDate: (r.join_date as string | null) || null,
      }));
      const people = asOf ? allPeople.filter((p) => !p.joinDate || p.joinDate <= asOf) : allPeople;

      const deptOrder = new Map(deptRes.rows.map((d: any, i: number) => [String(d.name), i]));
      const byLoc = new Map<string, Map<string, typeof people>>();
      for (const p of people) {
        if (!byLoc.has(p.location)) byLoc.set(p.location, new Map());
        const m = byLoc.get(p.location)!;
        if (!m.has(p.department)) m.set(p.department, []);
        m.get(p.department)!.push(p);
      }
      const locations = Array.from(byLoc.entries()).map(([location, depts]) => {
        const departments = Array.from(depts.entries())
          .map(([department, team]) => ({
            department,
            employees: team.length,
            grossSalary: round(team.reduce((s, x) => s + x.grossSalary, 0)),
            team: team.sort((a, b) => b.grossSalary - a.grossSalary),
          }))
          .sort((a, b) => a.department.localeCompare(b.department));
        return {
          location,
          employees: departments.reduce((s, d) => s + d.employees, 0),
          grossSalary: round(departments.reduce((s, d) => s + d.grossSalary, 0)),
          departments,
        };
      }).sort((a, b) => a.location.localeCompare(b.location));

      // Department totals across all locations (the sheet's other view).
      const deptTotals = new Map<string, { department: string; employees: number; grossSalary: number }>();
      for (const p of people) {
        const t = deptTotals.get(p.department) || { department: p.department, employees: 0, grossSalary: 0 };
        t.employees += 1; t.grossSalary = round(t.grossSalary + p.grossSalary);
        deptTotals.set(p.department, t);
      }
      const departments = Array.from(deptTotals.values()).sort(
        (a, b) => (deptOrder.get(a.department) ?? 999) - (deptOrder.get(b.department) ?? 999) || a.department.localeCompare(b.department),
      );

      const knownLocations = Array.from(new Set([
        ...locRes.rows.map((r: any) => normLocation(r.location)),
        ...people.map((p) => p.location),
      ])).filter((l) => l !== "Not set").sort();

      res.json({
        asOf,
        joinedAfter: allPeople.length - people.length,
        locations,
        departments,
        totals: {
          employees: people.length,
          grossSalary: round(people.reduce((s, p) => s + p.grossSalary, 0)),
          fromBranch: people.filter((p) => p.locationFromBranch).length,
          unassignedDept: people.filter((p) => p.department === UNASSIGNED).length,
        },
        knownLocations,
        departmentNames: deptRes.rows.map((d: any) => String(d.name)),
      });
    } catch (e: any) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("[audit-reports] dept-size failed:", e);
      res.status(500).json({ error: "Failed to build the Dept. Size & Budget report" });
    } finally {
      client.release();
    }
  });

  /**
   * Dept. Size & Budget -> Compare with Excel: the sheet's Emp. List (snapshot table
   * drm.audit_report_excel_employees, period 2026-H1) vs the system as of the period end.
   * System side = DRM people (one person per attendance ID, however many profiles) that are
   * active now and joined on/before the period end. People who left are inactive in DRM and
   * have no leaving date, so they can only be listed, not counted "as of June".
   */
  app.get("/api/audit-reports/dept-size/compare", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const period = String(req.query.period || "2026-H1");
    const m = period.match(/^(\d{4})-H([12])$/);
    if (!m) return res.status(400).json({ error: "Invalid period" });
    const cutoff = m[2] === "1" ? `${m[1]}-06-30` : `${m[1]}-12-31`;
    const client = await pool.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL statement_timeout = '30s'");
      const xl = await client.query(
        `SELECT row_no, attendance_id, name, department, location, gross_salary::float8 AS gross
           FROM drm.audit_report_excel_employees WHERE period = $1 ORDER BY row_no`, [period]);
      const sys = await client.query(`
        WITH acc AS (
          SELECT btrim(u.attendance_id) AS att, u.id, u.full_name, u.username, u.branch, u.is_active,
                 CASE WHEN u.join_date ~ '^\\d{4}-\\d{2}-\\d{2}' THEN left(u.join_date, 10) END AS jd,
                 ${NUM("u.basic_salary")} + ${NUM("u.daily_allowance")} + ${NUM("u.mobile_allowance")}
                   + ${NUM("u.admin_allowance")} + ${NUM("u.conveyance_allowance")} AS gross
            FROM drm.users u
           WHERE nullif(btrim(u.attendance_id), '') IS NOT NULL AND btrim(u.attendance_id) NOT IN ('0', '-')
        )
        SELECT a.att,
               (array_agg(a.full_name ORDER BY a.is_active DESC, (coalesce(a.username, '') ~ '_uid'), a.full_name))[1] AS name,
               (array_agg(a.branch ORDER BY a.is_active DESC, (coalesce(a.username, '') ~ '_uid')))[1] AS branch,
               bool_or(a.is_active) AS active,
               count(*) FILTER (WHERE a.is_active)::int AS profiles,
               min(a.jd) AS join_date,
               coalesce(sum(a.gross) FILTER (WHERE a.is_active), 0)::float8 AS gross,
               max(la.last_login) AS last_login,
               d.department, l.location
          FROM acc a
          LEFT JOIN LATERAL (
            SELECT max(x.created_at) AS last_login FROM drm.login_audit x
             WHERE x.user_id = a.id AND x.event ~* 'login' AND x.event !~* 'fail'
          ) la ON true
          LEFT JOIN drm.audit_report_employee_departments d ON d.attendance_id = a.att
          LEFT JOIN drm.audit_report_employee_locations l ON l.attendance_id = a.att
         GROUP BY a.att, d.department, l.location`);
      await client.query("COMMIT");

      const sysByAtt = new Map<string, any>(sys.rows.map((r: any) => [String(r.att), r]));
      const xlAtts = new Set(xl.rows.map((r: any) => String(r.attendance_id || "")).filter(Boolean));

      type Cell = { xlEmp: number; xlGross: number; sysEmp: number; sysGross: number };
      const grid = new Map<string, Map<string, Cell>>();
      const cell = (loc: string, dept: string) => {
        if (!grid.has(loc)) grid.set(loc, new Map());
        const g = grid.get(loc)!;
        if (!g.has(dept)) g.set(dept, { xlEmp: 0, xlGross: 0, sysEmp: 0, sysGross: 0 });
        return g.get(dept)!;
      };

      const leftDrm: any[] = [];   // in the sheet, all DRM profiles now inactive
      const notInDrm: any[] = [];  // sheet attendance ID not found in DRM (or blank)
      for (const r of xl.rows as any[]) {
        const c = cell(normLocation(r.location), String(r.department));
        c.xlEmp += 1; c.xlGross = round(c.xlGross + Number(r.gross || 0));
        const s = r.attendance_id ? sysByAtt.get(String(r.attendance_id)) : null;
        const item = { attendanceId: r.attendance_id || "", name: r.name, department: r.department, location: normLocation(r.location), gross: Number(r.gross || 0) };
        if (!s) notInDrm.push(item);
        else if (!s.active) leftDrm.push(item);
      }

      const systemOnly: any[] = []; // active in DRM, joined by cutoff, not in the sheet
      const joinedAfter: any[] = [];
      let multiProfile = 0;
      for (const s of sys.rows as any[]) {
        if (!s.active) continue;
        const item = {
          attendanceId: String(s.att), name: s.name, joinDate: s.join_date, profiles: s.profiles,
          department: s.department || UNASSIGNED, location: normLocation(s.location || s.branch),
          gross: round(Number(s.gross) || 0), lastLogin: s.last_login,
        };
        if (s.join_date && s.join_date > cutoff) { joinedAfter.push(item); continue; }
        if (s.profiles > 1) multiProfile += 1;
        const c = cell(item.location, item.department);
        c.sysEmp += 1; c.sysGross = round(c.sysGross + item.gross);
        if (!xlAtts.has(item.attendanceId)) systemOnly.push(item);
      }

      const locations = Array.from(grid.entries()).map(([location, depts]) => {
        const departments = Array.from(depts.entries()).map(([department, c]) => ({ department, ...c }))
          .sort((a, b) => a.department.localeCompare(b.department));
        const sum = (k: keyof Cell) => round(departments.reduce((t, d) => t + d[k], 0));
        return { location, departments, xlEmp: sum("xlEmp"), xlGross: sum("xlGross"), sysEmp: sum("sysEmp"), sysGross: sum("sysGross") };
      }).sort((a, b) => b.xlEmp - a.xlEmp || a.location.localeCompare(b.location));
      const tot = (k: "xlEmp" | "xlGross" | "sysEmp" | "sysGross") => round(locations.reduce((t, l) => t + l[k], 0));

      res.json({
        period, cutoff,
        totals: { xlEmp: tot("xlEmp"), xlGross: tot("xlGross"), sysEmp: tot("sysEmp"), sysGross: tot("sysGross"), multiProfile },
        locations,
        leftDrm, notInDrm,
        systemOnly: systemOnly.sort((a, b) => String(a.joinDate || "").localeCompare(String(b.joinDate || ""))),
        joinedAfter: joinedAfter.sort((a, b) => String(a.joinDate || "").localeCompare(String(b.joinDate || ""))),
      });
    } catch (e: any) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("[audit-reports] dept-size compare failed:", e);
      res.status(500).json({ error: "Failed to compare with the Excel sheet" });
    } finally {
      client.release();
    }
  });

  /**
   * Administrative Expenses Split — the sheet of the same name: office expenses on expense
   * heads (account code 3xxxx) for the dates, summed by Exp. Type. Exp. Type of an entry =
   * its own override (audit_report_expense_type_entries), else its head's default
   * (audit_report_expense_type_heads), else Unassigned. Monthly average = total / months.
   */
  const EXP_TYPE_SQL = `coalesce(te.exp_type, th.exp_type, '${UNASSIGNED}')`;
  const EXP_FROM_SQL = `
      FROM drm.office_expenses o
      JOIN drm.account_heads a ON a.id::text = o.expense_head
      LEFT JOIN drm.audit_report_expense_type_entries te ON te.expense_id = o.id
      LEFT JOIN drm.audit_report_expense_type_heads th ON th.account_head_id = o.expense_head
     WHERE a.code LIKE '3%'
       AND o.expense_date >= $1::date AND o.expense_date < $2::date + 1`;
  const dateRange = (req: Request) => {
    const start = String(req.query.start || "");
    const end = String(req.query.end || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end) return null;
    return { start, end };
  };

  app.get("/api/audit-reports/admin-expense-split", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const r = dateRange(req);
    if (!r) return res.status(400).json({ error: "Valid start and end dates are required" });
    const client = await pool.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL statement_timeout = '30s'");
      const rows = await client.query(
        `SELECT ${EXP_TYPE_SQL} AS exp_type, o.expense_head AS head_id, a.code, a.name AS head_name,
                th.exp_type AS head_default,
                sum(o.amount)::float8 AS amount, count(*)::int AS entries,
                count(te.expense_id)::int AS overridden
           ${EXP_FROM_SQL}
          GROUP BY 1, 2, 3, 4, 5`, [r.start, r.end]);
      const typesRes = await client.query(`SELECT name FROM drm.audit_report_expense_types ORDER BY sort_order, name`);
      await client.query("COMMIT");

      const months = monthsBetween(new Date(`${r.start}T00:00:00Z`), new Date(`${r.end}T00:00:00Z`));
      const byType = new Map<string, { expType: string; amount: number; entries: number; heads: any[] }>();
      for (const x of rows.rows as any[]) {
        const t = String(x.exp_type);
        if (!byType.has(t)) byType.set(t, { expType: t, amount: 0, entries: 0, heads: [] });
        const g = byType.get(t)!;
        g.amount = round(g.amount + Number(x.amount || 0));
        g.entries += Number(x.entries || 0);
        g.heads.push({
          headId: x.head_id, code: x.code, name: x.head_name, headDefault: x.head_default,
          amount: round(Number(x.amount || 0)), entries: Number(x.entries || 0), overridden: Number(x.overridden || 0),
        });
      }
      const types = Array.from(byType.values())
        .map((g) => ({ ...g, heads: g.heads.sort((a, b) => b.amount - a.amount) }))
        .sort((a, b) => (a.expType === UNASSIGNED ? 1 : 0) - (b.expType === UNASSIGNED ? 1 : 0) || a.expType.localeCompare(b.expType));
      const total = round(types.reduce((t, g) => t + g.amount, 0));
      res.json({
        range: { start: r.start, end: r.end, months },
        total,
        monthlyAverage: months > 0 ? round(total / months) : 0,
        entries: types.reduce((t, g) => t + g.entries, 0),
        types,
        typeNames: Array.from(new Set([...typesRes.rows.map((x: any) => String(x.name)), ...types.map((g) => g.expType)]))
          .filter((n) => n !== UNASSIGNED),
      });
    } catch (e: any) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("[audit-reports] admin-expense-split failed:", e);
      res.status(500).json({ error: "Failed to build the Administrative Expenses Split" });
    } finally {
      client.release();
    }
  });

  // Entries of one Exp. Type (and optionally one head) for the dates.
  app.get("/api/audit-reports/admin-expense-split/entries", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const r = dateRange(req);
    if (!r) return res.status(400).json({ error: "Valid start and end dates are required" });
    const expType = String(req.query.expType || "");
    const headId = String(req.query.headId || "");
    try {
      // expType empty = all entries (Administrative Expenses Details report).
      const params: any[] = [r.start, r.end];
      let filterSql = "";
      if (expType) { params.push(expType); filterSql += ` AND ${EXP_TYPE_SQL} = $${params.length}`; }
      if (headId) { params.push(headId); filterSql += ` AND o.expense_head = $${params.length}`; }
      const client = await pool.connect();
      let rows: any;
      try {
        await client.query("BEGIN READ ONLY");
        await client.query("SET LOCAL statement_timeout = '20s'");
        rows = await client.query(
          `SELECT o.id, to_char(o.expense_date, 'YYYY-MM-DD') AS date, o.office, a.code, a.name AS head_name,
                  concat_ws(' → ',
                    (SELECT gp.code || ' - ' || gp.name FROM drm.account_heads p JOIN drm.account_heads gp ON gp.id = p.parent_account_id WHERE p.id = a.parent_account_id),
                    (SELECT p.code || ' - ' || p.name FROM drm.account_heads p WHERE p.id = a.parent_account_id),
                    a.code || ' - ' || a.name) AS head_path,
                  o.detail, o.voucher_number, o.amount::float8 AS amount,
                  (SELECT u.full_name FROM drm.users u WHERE u.id = o.created_by_user_id) AS created_by,
                  ${EXP_TYPE_SQL} AS exp_type, (te.expense_id IS NOT NULL) AS overridden, th.exp_type AS head_default
             ${EXP_FROM_SQL}
              ${filterSql}
            ORDER BY o.expense_date, o.id
            LIMIT 20000`, params);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
      res.json({ entries: rows.rows });
    } catch (e: any) {
      console.error("[audit-reports] admin-expense-split entries failed:", e);
      res.status(500).json({ error: "Failed to load entries" });
    }
  });

  const saveExpType = async (req: Request, table: "heads" | "entries") => {
    const id = String((table === "heads" ? req.body?.headId : req.body?.expenseId) || "").trim();
    const expType = String(req.body?.expType || "").trim();
    if (!id) throw Object.assign(new Error("id is required"), { status: 400 });
    if (expType.length > 60) throw Object.assign(new Error("Exp. Type is too long"), { status: 400 });
    const tbl = table === "heads" ? "drm.audit_report_expense_type_heads" : "drm.audit_report_expense_type_entries";
    const col = table === "heads" ? "account_head_id" : "expense_id";
    if (!expType) {
      await pool.query(`DELETE FROM ${tbl} WHERE ${col} = $1`, [id]);
      return;
    }
    await pool.query(
      `INSERT INTO drm.audit_report_expense_types (name, sort_order)
       SELECT $1, coalesce(max(sort_order), 0) + 1 FROM drm.audit_report_expense_types
       ON CONFLICT (name) DO NOTHING`, [expType]);
    await pool.query(
      `INSERT INTO ${tbl} (${col}, exp_type, updated_by, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (${col}) DO UPDATE SET exp_type = EXCLUDED.exp_type, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [id, expType, (req.user as any)?.userId || null]);
  };
  app.put("/api/audit-reports/settings/expense-type-head", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    try { await saveExpType(req, "heads"); res.json({ success: true }); }
    catch (e: any) { res.status(e.status || 500).json({ error: e.status ? e.message : "Failed to save" }); }
  });
  app.put("/api/audit-reports/settings/expense-type-entry", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    try { await saveExpType(req, "entries"); res.json({ success: true }); }
    catch (e: any) { res.status(e.status || 500).json({ error: e.status ? e.message : "Failed to save" }); }
  });

  /**
   * Sales Dept. report — the sheet "Sales Dept.": per sales person salary for the dates,
   * commission, NC achieved, average extra discount, expenses share, extra discount used
   * (PKR), per head cost and VAS earned. Numbers come from the Dept. Wise Performance build.
   * Expenses share = "Combine Admin Exp." of the Administrative Expenses Split for the dates
   * / headcount (people with a department), the sheet's 30,941,599 / 205.
   * Per head cost = salary + commission + expenses share + extra discount used.
   */
  app.get("/api/audit-reports/sales-dept", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const r = dateRange(req);
    if (!r) return res.status(400).json({ error: "Valid start and end dates are required" });
    const department = String(req.query.department || "Sales Dept.");
    try {
      const dw: any = await buildDeptWise(r.start, r.end);
      const client = await pool.connect();
      let combineAdmin = 0;
      let locMap = new Map<string, string>();
      try {
        await client.query("BEGIN READ ONLY");
        await client.query("SET LOCAL statement_timeout = '20s'");
        const ca = await client.query(
          `SELECT coalesce(sum(o.amount), 0)::float8 AS amount ${EXP_FROM_SQL} AND ${EXP_TYPE_SQL} = 'Combine Admin Exp.'`,
          [r.start, r.end]);
        combineAdmin = Number(ca.rows[0]?.amount || 0);
        const lr = await client.query(`SELECT attendance_id, location FROM drm.audit_report_employee_locations`);
        locMap = new Map(lr.rows.map((x: any) => [String(x.attendance_id), String(x.location)]));
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }

      const salesDepartments = (dw.departments as any[]).filter((d) => d.salesMetrics).map((d) => d.name);
      const dept = (dw.departments as any[]).find((d) => d.name === department);
      const headcount = Number(dw.headcount || 0);
      // Departments without office share (e.g. CEO Home Staff) carry no expenses share.
      const shareApplies = dept ? dept.officeShareApplies !== false : true;
      const share = shareApplies && headcount > 0 ? combineAdmin / headcount : 0;
      const people = (dept?.team || []).map((p: any) => {
        const expensesShare = round(share);
        const perHeadCost = round(p.salary + p.commission + expensesShare + (p.extraDiscountPkr || 0));
        return {
          attendanceId: p.attendanceId, name: p.name, department: department,
          location: normLocation(locMap.get(p.attendanceId) || p.branch),
          joinDate: p.joinDate, grossSalary: p.grossSalary, months: p.months, salary: p.salary,
          commission: p.commission, nc: p.nc ?? 0, gms: p.gms ?? 0, avgDiscount: p.avgDiscount ?? null,
          expensesShare, extraDiscountPkr: p.extraDiscountPkr ?? 0, perHeadCost, vas: p.vas,
        };
      }).sort((a: any, b: any) => Number(a.attendanceId) - Number(b.attendanceId) || a.attendanceId.localeCompare(b.attendanceId));
      const sum = (k: string) => round(people.reduce((t: number, p: any) => t + (Number(p[k]) || 0), 0));
      const top3 = [...people].filter((p: any) => p.nc > 0)
        .sort((a: any, b: any) => b.nc - a.nc || (a.avgDiscount ?? 1) - (b.avgDiscount ?? 1)).slice(0, 3)
        .map((p: any) => ({ name: p.name, attendanceId: p.attendanceId, nc: p.nc, avgDiscount: p.avgDiscount }));
      res.json({
        range: dw.range,
        department,
        salesDepartments,
        departments: (dw.departments as any[]).map((d) => d.name),
        officeShareApplies: shareApplies,
        ownExpenses: round(Number(dept?.ownExpenses || 0)),
        invoiceEarned: round(Number(dept?.invoiceEarned || 0)),
        combineAdmin: round(combineAdmin),
        headcount,
        perHeadShare: round(share),
        people,
        totals: {
          people: people.length,
          grossSalary: sum("grossSalary"), salary: sum("salary"), commission: sum("commission"),
          nc: people.reduce((t: number, p: any) => t + p.nc, 0),
          expensesShare: sum("expensesShare"), extraDiscountPkr: sum("extraDiscountPkr"),
          perHeadCost: sum("perHeadCost"), vas: sum("vas"),
          avgDiscount: dept?.avgDiscount ?? null,
        },
        top3,
      });
    } catch (e: any) {
      console.error("[audit-reports] sales-dept failed:", e);
      res.status(500).json({ error: "Failed to build the Sales Dept. report" });
    }
  });

  /**
   * Profit & Loss KPI — one row per person (all active accounts sharing an attendance ID),
   * placed once, under the person's primary role / department.
   *   Cost   = salary for the dates (gross of every account x months) + commission
   *            + expenses share (Combine Admin Exp. / headcount, as the Sales Dept. report)
   *            + own department expenses / team size + extra discount given (PKR).
   *   Income = sales & AB service: Alibaba rebate on the person's AB sales
   *              ((package price - Alibaba discount) USD x rebate % x dollar rate; KWA top-ups
   *              not counted) + own paid invoices (VAS);
   *            VATs team: own paid invoices;
   *            production departments (P&P, D&D, Software, Marketing, IT, WELC): the department's
   *              Invoice Earned split by each person's share of the team's work hours (old DRM
   *              assigned task hours + new app logged time), equal split when no hours;
   *            support staff: none (shown as a cost centre).
   *   Targets: NC = DRM Target System (AB targets), else the quarter sheet; VM / VAS / RC from
   *            the quarter sheet (drm.audit_kpi_targets), pro rata to the dates.
   */
  app.get("/api/audit-reports/pl-kpi", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const r = dateRange(req);
    if (!r) return res.status(400).json({ error: "Valid start and end dates are required" });
    try {
      const dw: any = await buildDeptWise(r.start, r.end, { mainAccountOnly: true });
      const range = [r.start, r.end];
      const client = await pool.connect();
      let q: any = {};
      try {
        await client.query("BEGIN READ ONLY");
        await client.query("SET LOCAL statement_timeout = '30s'");
        const [ca, accRes, roleRes, gmRes, rebRes, tsRes, xlRes, legHrs, newHrs, locRes, legRole] = await Promise.all([
          client.query(`SELECT coalesce(sum(o.amount), 0)::float8 AS amount ${EXP_FROM_SQL} AND ${EXP_TYPE_SQL} = 'Combine Admin Exp.'`, range),
          client.query(`
            SELECT btrim(u.attendance_id) AS att, u.id::text AS id, u.full_name, u.username, u.role,
                   coalesce(array_length(u.roles, 1), 0) AS nroles
              FROM drm.users u
             WHERE u.is_active = true AND nullif(btrim(u.attendance_id), '') IS NOT NULL
               AND btrim(u.attendance_id) NOT IN ('0', '-')`),
          client.query(`SELECT attendance_id, primary_role FROM drm.audit_report_employee_roles`),
          client.query(`
            SELECT btrim(u.attendance_id) AS att, g.entry_type, g.package_type,
                   coalesce(g.package_price_usd, 0)::float8 AS pa, coalesce(g.alibaba_discount_usd, 0)::float8 AS disc,
                   coalesce(nullif(g.dollar_rate, 0), 0)::float8 AS rate
              FROM drm.gm_entries g
              JOIN drm.users u ON u.id = g.sales_person_id
             WHERE coalesce(g.is_deleted, false) = false AND g.status IN ('Approved', 'Completed')
               AND g.created_at >= $1::date AND g.created_at < $2::date + 1`, range),
          client.query(`SELECT package_pattern, rebate_pct::float8 AS pct FROM drm.audit_kpi_rebates`),
          // DRM Target System: AB target (the same total NC count on every AB package row).
          client.query(`
            SELECT btrim(u.attendance_id) AS att, t.start_date::date AS s, t.end_date::date AS e,
                   max(CASE WHEN btrim(t.target) ~ '^[0-9]+(\\.[0-9]+)?$' THEN btrim(t.target)::numeric ELSE 0 END)::float8 AS nc
              FROM drm.target_system_user_targets t
              JOIN drm.users u ON u.id::text = t.user_id
             WHERE t.category ILIKE 'AB New%' AND t.start_date <= $2::date AND t.end_date >= $1::date
             GROUP BY 1, 2, 3`, range),
          client.query(`
            SELECT period_start, kind, team, excel_name, attendance_id,
                   nc_target::float8 AS nc, vm_target::float8 AS vm, vas_target::float8 AS vas,
                   rc1_target::float8 AS rc1, rcn_target::float8 AS rcn
              FROM drm.audit_kpi_targets
             WHERE period_start <= $2::date AND period_start + interval '3 months' > $1::date`, range),
          // Work hours: old DRM assigned task hours (to 8 Dec 2026) ...
          client.query(`
            SELECT btrim(lu.att_id::text) AS att,
                   sum(CASE WHEN a.hours::text ~ '^[0-9]+(\\.[0-9]+)?$' THEN a.hours::text::numeric ELSE 0 END
                     + CASE WHEN a.min::text ~ '^[0-9]+(\\.[0-9]+)?$' THEN a.min::text::numeric / 60 ELSE 0 END)::float8 AS hours
              FROM legacy_archive.webxl_task_assign a
              JOIN legacy_archive.webxl_user lu ON lu.user_id::text = a.user_id::text
             WHERE a.assign_date::text ~ '^\\d{4}-\\d{2}-\\d{2}'
               AND left(a.assign_date::text, 10)::date BETWEEN $1::date AND $2::date
             GROUP BY 1`, range),
          // ... plus time logged in the new app.
          client.query(`
            SELECT btrim(u.attendance_id) AS att, sum(coalesce(l.duration_minutes, 0))::float8 / 60 AS hours
              FROM drm.task_time_logs l
              JOIN drm.tasks t ON t.id = l.task_id
              JOIN drm.users u ON u.id = coalesce(l.user_id, t.assigned_to_user_id)
             WHERE coalesce(l.start_at, l.created_at) >= $1::date AND coalesce(l.start_at, l.created_at) < $2::date + 1
             GROUP BY 1`, range),
          client.query(`SELECT attendance_id, location FROM drm.audit_report_employee_locations`),
          // Old DRM role of each account: a person's own work account is the one with the fewest
          // roles ("Full Salary" / "Deactive" are not job roles).
          client.query(`
            SELECT btrim(lu.att_id::text) AS att, lu.user_id::text AS uid, r.name AS role,
                   count(*) OVER (PARTITION BY lu.user_id) AS n, t.ord
              FROM legacy_archive.webxl_user lu
              CROSS JOIN LATERAL unnest(string_to_array(regexp_replace(coalesce(lu."roleId"::text, ''), '\s', '', 'g'), ',')) WITH ORDINALITY t(rid, ord)
              JOIN legacy_archive.webxl_role r ON r.id::text = t.rid
             WHERE nullif(btrim(lu.att_id::text), '') IS NOT NULL
               AND r.name NOT IN ('Full Salary', 'Deactive')`),
        ]);
        await client.query("COMMIT");
        q = { ca, accRes, roleRes, gmRes, rebRes, tsRes, xlRes, legHrs, newHrs, locRes, legRole };
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }

      const combineAdmin = Number(q.ca.rows[0]?.amount || 0);
      const headcount = Number(dw.headcount || 0);
      const perHead = headcount > 0 ? combineAdmin / headcount : 0;
      const from = new Date(`${r.start}T00:00:00Z`);
      const to = new Date(`${r.end}T00:00:00Z`);
      const locMap = new Map<string, string>(q.locRes.rows.map((x: any) => [String(x.attendance_id), String(x.location)]));

      // Primary role: admin choice, else the role of the account with the fewest roles
      // (a person's own work account; extra accounts often carry many roles).
      const roleLabel = new Map(ROLE_REGISTRY.map((x: any) => [String(x.key), String(x.label)]));
      const override = new Map<string, string>(q.roleRes.rows.map((x: any) => [String(x.attendance_id), String(x.primary_role)]));
      const accByAtt = new Map<string, any[]>();
      for (const a of q.accRes.rows) {
        const list = accByAtt.get(String(a.att)) || [];
        list.push(a);
        accByAtt.set(String(a.att), list);
      }
      const labelToKey = new Map(ROLE_REGISTRY.map((x: any) => [String(x.label).toLowerCase(), String(x.key)]));
      const LEGACY_ALIAS: Record<string, string> = {
        "posting executive": "product_posting_executive", "d&d executive": "dd_executive",
        "d&d assistant manager": "dd_assistant_manager", "seo/smm executive": "seo_smm_executive",
        "reception": "reception_manager", "office boy": "office_boy",
      };
      const legacyBest = new Map<string, { role: string; n: number; ord: number }>();
      for (const x of q.legRole.rows) {
        const att = String(x.att);
        const cur = legacyBest.get(att);
        const n = Number(x.n), ord = Number(x.ord);
        if (!cur || n < cur.n || (n === cur.n && ord < cur.ord)) legacyBest.set(att, { role: String(x.role).trim(), n, ord });
      }
      const legacyLabel = (att: string, role: string) => {
        const lb = legacyBest.get(att);
        if (lb && !override.has(att)) return lb.role.trim();
        return role ? role.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "Not set";
      };
      const autoRole = (att: string) => {
        const lb = legacyBest.get(att);
        if (lb) {
          const l = lb.role.toLowerCase();
          return labelToKey.get(l) || LEGACY_ALIAS[l] || lb.role;
        }
        const list = [...(accByAtt.get(att) || [])].filter((a) => a.role);
        list.sort((a, b) => (a.nroles || 99) - (b.nroles || 99)
          || Number(/_uid/.test(a.username || "")) - Number(/_uid/.test(b.username || "")));
        return list[0]?.role ? String(list[0].role) : "";
      };
      const NOT_SET = "Department not set";
      const ROLE_DEPT: Array<[RegExp, string]> = [
        [/^sales_|^vas_/, "Sales Dept."], [/^service_/, "Customer Service - AB"],
        [/^product_posting|^posting/, "Posting Dept."], [/^dd_/, "D & D Dept."],
        [/^software|^developer|^ai_/, "Software Development"], [/^seo_smm|^marketing/, "Marketing Dept."],
        [/^it_/, "IT Dept."], [/^qa_/, "QA Department"], [/^account|^accountant/, "Accounts"],
        [/^hr/, "HR"], [/^lead_|^complaint/, "Lead Department/Customer Care"], [/^ta_/, "Trade Assurance Dept."],
        [/^reception/, "Office Receptionist"], [/^welc|^internship/, "WELC"],
      ];
      const deptForRole = (role: string) => ROLE_DEPT.find(([rx]) => rx.test(role))?.[1] || UNASSIGNED;

      // Rebate % by package (exact name, case-insensitive), '*' = all other packages.
      const rebate = new Map<string, number | null>(q.rebRes.rows.map((x: any) => [String(x.package_pattern).toLowerCase(), x.pct == null ? null : Number(x.pct)]));
      const rebateFor = (pkg: string) => {
        const k = String(pkg || "").toLowerCase();
        if (k.startsWith("#")) return rebate.get("*") ?? null;
        return rebate.has(k) ? rebate.get(k)! : (rebate.get("*") ?? null);
      };
      // Share of a VAS invoice credited to the person who sold it; the rest stays with the
      // department that delivers it (its Invoice Earned), so no invoice is counted twice.
      const vasSellerPct = rebate.get(VAS_SELLER_KEY) ?? 30;
      const isTopUp = (pkg: string) => /kwa/i.test(pkg || "");
      const isVm = (pkg: string) => /^kap|verified supplier/i.test(String(pkg || "").trim());
      const isNew = (t: string) => t === "1" || /^new/i.test(t || "");
      const isRc = (t: string) => ["0", "2", "3"].includes(t) || /^(rc|renew)/i.test(t || "");
      const gm = new Map<string, any>();
      let missingRebate = 0;
      for (const g of q.gmRes.rows) {
        const att = String(g.att);
        const s = gm.get(att) || { nc: 0, vm: 0, rc: 0, topUps: 0, rebateIncome: 0, rebateMissing: 0 };
        const pkg = String(g.package_type || "");
        const type = String(g.entry_type || "");
        if (isTopUp(pkg)) { s.topUps += 1; gm.set(att, s); continue; }
        if (isNew(type)) { s.nc += 1; if (isVm(pkg)) s.vm += 1; }
        else if (isRc(type)) s.rc += 1;
        else { gm.set(att, s); continue; }
        const pct = rebateFor(pkg);
        if (pct == null) { s.rebateMissing += 1; missingRebate += 1; }
        else s.rebateIncome += Math.max(0, Number(g.pa) - Number(g.disc)) * (pct / 100) * (Number(g.rate) || 280);
        gm.set(att, s);
      }

      // Targets, pro rata to the part of each target period inside the dates.
      const overlap = (s: Date, e: Date) => {
        const a = Math.max(s.getTime(), from.getTime());
        const b = Math.min(e.getTime(), to.getTime());
        const total = Math.round((e.getTime() - s.getTime()) / 86_400_000) + 1;
        return b < a || total <= 0 ? 0 : (Math.round((b - a) / 86_400_000) + 1) / total;
      };
      const tsNc = new Map<string, number>();
      for (const t of q.tsRes.rows) {
        const ymd = (v: any) => (v instanceof Date ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}` : String(v).slice(0, 10));
        const f = overlap(new Date(`${ymd(t.s)}T00:00:00Z`), new Date(`${ymd(t.e)}T00:00:00Z`));
        tsNc.set(String(t.att), (tsNc.get(String(t.att)) || 0) + Number(t.nc || 0) * f);
      }
      const xl = new Map<string, any>();
      const unmatchedTargets: any[] = [];
      for (const t of q.xlRes.rows) {
        const psv: any = t.period_start;
        const ps = psv instanceof Date
          ? new Date(Date.UTC(psv.getFullYear(), psv.getMonth(), psv.getDate()))
          : new Date(`${String(psv).slice(0, 10)}T00:00:00Z`);
        const pe = new Date(Date.UTC(ps.getUTCFullYear(), ps.getUTCMonth() + 3, 0));
        const f = overlap(ps, pe);
        if (!t.attendance_id) { unmatchedTargets.push({ excelName: t.excel_name, kind: t.kind, team: t.team }); continue; }
        const s = xl.get(String(t.attendance_id)) || { nc: 0, vm: 0, vas: 0, rc: 0, team: null, hasSales: false, hasService: false };
        if (t.kind === "sales") { s.nc += Number(t.nc || 0) * f; s.vm += Number(t.vm || 0) * f; s.vas += Number(t.vas || 0) * f; s.hasSales = true; s.team = t.team || s.team; }
        else { s.rc += (Number(t.rc1 || 0) + Number(t.rcn || 0)) * f; if (!s.hasSales) s.vas += Number(t.vas || 0) * f; s.hasService = true; s.team = s.team || t.team; }
        xl.set(String(t.attendance_id), s);
      }
      const hours = new Map<string, number>();
      for (const h of [...q.legHrs.rows, ...q.newHrs.rows]) hours.set(String(h.att), (hours.get(String(h.att)) || 0) + Number(h.hours || 0));

      // Departments
      const deptInfo = new Map<string, any>((dw.departments as any[]).map((d) => [d.name, d]));
      const allPeople: any[] = (dw.departments as any[]).flatMap((d) => (d.team || []).map((p: any) => ({ ...p, auditDept: d.name })));
      const rows = allPeople.map((p) => {
        const att = String(p.attendanceId);
        const role = override.get(att) || autoRole(att);
        // Department: the admin's primary role when set, else the Audit Reports department
        // (from the management sheet). Default roles (many accounts carry "Sales Executive")
        // do not move a person; people with neither stay under "Department not set".
        let department = p.auditDept;
        let deptAuto = false;
        if (override.has(att) && deptForRole(role) !== UNASSIGNED) { department = deptForRole(role); deptAuto = department !== p.auditDept; }
        else if (p.auditDept === UNASSIGNED) { department = NOT_SET; deptAuto = true; }
        return { p, att, role, roleSource: override.has(att) ? "admin" : "auto", department, deptAuto };
      });
      // Team size and work hours per department (after role-based placement).
      const teamSize = new Map<string, number>();
      const teamHours = new Map<string, number>();
      for (const x of rows) {
        teamSize.set(x.department, (teamSize.get(x.department) || 0) + 1);
        teamHours.set(x.department, (teamHours.get(x.department) || 0) + (hours.get(x.att) || 0));
      }

      // Company averages for the improvement estimates.
      let coSales = 0, coRebate = 0, coExtra = 0;
      for (const x of rows) {
        const gg = gm.get(x.att);
        if (!gg) continue;
        coSales += gg.nc + gg.rc;
        coRebate += gg.rebateIncome;
        coExtra += Number(x.p.extraDiscountPkr || 0);
      }
      const avgRebatePerSale = coSales > 0 ? coRebate / coSales : 0;
      const avgExtraPerSale = coSales > 0 ? coExtra / coSales : 0;
      const deptCost = new Map<string, number>();
      for (const x of rows) deptCost.set(x.department, (deptCost.get(x.department) || 0) + Number(x.p.salary || 0));
      // Share of the dates already passed (salary is counted for the whole range; income so far).
      const todayPk = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Karachi" }));
      const today = new Date(Date.UTC(todayPk.getFullYear(), todayPk.getMonth(), todayPk.getDate()));
      const totalDays = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1;
      const passedDays = today < from ? 0 : Math.min(totalDays, Math.round((today.getTime() - from.getTime()) / 86_400_000) + 1);
      const passed = totalDays > 0 ? passedDays / totalDays : 1;

      const people = rows.map(({ p, att, role, roleSource, department, deptAuto }) => {
        const d = deptInfo.get(department) || {};
        const g = gm.get(att) || { nc: 0, vm: 0, rc: 0, topUps: 0, rebateIncome: 0, rebateMissing: 0 };
        const sells = g.nc + g.rc > 0 || !!xl.get(att)?.hasSales;
        const kind: "sales" | "vats" | "production" | "support" =
          department === NOT_SET ? (sells ? "sales" : "support")
          : d.salesMetrics ? "sales" : d.vasRevenue ? "vats" : (d.projectDepartments || []).length ? "production" : "support";
        const size = teamSize.get(department) || 1;
        const shareApplies = d.officeShareApplies !== false;
        const expensesShare = shareApplies ? perHead : 0;
        const deptExpenseShare = Number(d.ownExpenses || 0) / size;
        const extraDiscount = kind === "sales" ? Number(p.extraDiscountPkr || 0) : 0;
        const cost = p.salary + p.commission + expensesShare + deptExpenseShare + extraDiscount;
        const h = hours.get(att) || 0;
        const th = teamHours.get(department) || 0;
        const workShare = kind === "production" ? (th > 0 ? h / th : 1 / size) : 0;
        const vasSold = kind === "sales" || kind === "vats" ? Number(p.vas || 0) : 0;
        const vasIncome = vasSold * (vasSellerPct / 100);
        const rebateIncome = kind === "sales" ? g.rebateIncome : 0;
        const workIncome = kind === "production" ? Number(d.invoiceEarned || 0) * (1 - vasSellerPct / 100) * workShare : 0;
        const income = rebateIncome + vasIncome + workIncome;
        const profit = income - cost;
        const t = xl.get(att);
        const useTs = kind === "sales" && tsNc.has(att);
        const ncTarget = useTs ? tsNc.get(att)! : (t?.hasSales ? t.nc + t.vm : 0);
        const targets = {
          nc: round(ncTarget), ncSource: useTs ? "Target System" : t?.hasSales ? "Sheet" : null,
          ncSheet: t?.hasSales ? round(t.nc + t.vm) : null,
          vm: t ? round(t.vm) : 0, vas: t ? round(t.vas) : 0, rc: t ? round(t.rc) : 0, team: t?.team || null,
        };
        const ach = {
          nc: targets.nc > 0 ? g.nc / targets.nc : null,
          vm: targets.vm > 0 ? g.vm / targets.vm : null,
          vas: targets.vas > 0 ? vasSold / targets.vas : null,
          rc: targets.rc > 0 ? g.rc / targets.rc : null,
        };
        let verdict: "Profit" | "Break-even" | "Loss" | "Cost centre";
        if (kind === "support") verdict = "Cost centre";
        else if (cost <= 0) verdict = income > 0 ? "Profit" : "Break-even";
        else verdict = income >= cost * 1.1 ? "Profit" : income >= cost * 0.9 ? "Break-even" : "Loss";

        // System review: plain, data-based remarks.
        const review: string[] = [];
        const pctTxt = (v: number | null) => (v == null ? "-" : `${Math.round(v * 100)}%`);
        if (kind === "sales") {
          if (targets.nc > 0) {
            if ((ach.nc ?? 0) >= 1) review.push(`NC target met (${g.nc}/${round(targets.nc)}).`);
            else if ((ach.nc ?? 0) >= 0.6) review.push(`NC on track: ${g.nc}/${round(targets.nc)} (${pctTxt(ach.nc)}).`);
            else review.push(`NC behind: ${g.nc}/${round(targets.nc)} (${pctTxt(ach.nc)}); ${Math.ceil(targets.nc - g.nc)} more needed.`);
          } else review.push("No NC target set for these dates.");
          if (targets.vas > 0) review.push(`VAS ${pctTxt(ach.vas)} of target (Rs ${Math.round(vasSold).toLocaleString()} / ${Math.round(targets.vas).toLocaleString()}).`);
          if (p.avgDiscount != null && p.avgDiscount > 0.2) review.push(`High average discount (${Math.round(p.avgDiscount * 100)}%): cuts the company share of each sale.`);
          if (extraDiscount > 0 && income > 0 && extraDiscount / income > 0.25) review.push(`Extra discount is ${Math.round((extraDiscount / income) * 100)}% of income.`);
          if (g.rebateMissing > 0) review.push(`${g.rebateMissing} sale(s) without a rebate % (set it in Settings): income is understated.`);
          const perSale = g.nc + g.rc > 0 ? rebateIncome / (g.nc + g.rc) : 0;
          if (profit < 0 && perSale > 0) review.push(`To break even: about ${Math.ceil(-profit / perSale)} more sale(s) at the current average, or Rs ${Math.round(-profit).toLocaleString()} more VAS.`);
          else if (profit < 0) review.push(`To break even: Rs ${Math.round(-profit).toLocaleString()} more income, i.e. about Rs ${Math.round(-profit / (vasSellerPct / 100 || 1)).toLocaleString()} more VAS sold.`);
        } else if (kind === "vats") {
          if (targets.vas > 0) review.push(`VAS ${pctTxt(ach.vas)} of target.`);
          if (profit < 0) review.push(`To break even: about Rs ${Math.round(-profit / (vasSellerPct / 100 || 1)).toLocaleString()} more VAS sold.`);
        } else if (kind === "production") {
          if (h > 0) review.push(`Work: ${Math.round(h)} task hours, ${Math.round(workShare * 100)}% of the team's work.`);
          else review.push(`No task hours for the dates: income split equally (${Math.round(workShare * 100)}% of the team).`);
          if (Number(d.invoiceEarned || 0) <= 0) review.push("The department had no paid invoices in these dates.");
          if (profit < 0) review.push(`Cost is Rs ${Math.round(-profit).toLocaleString()} above the share of department income.`);
        } else if (department === NOT_SET) {
          review.push("Department not set: set it in Audit Reports settings (or set the primary role) to judge this person.");
        } else {
          review.push("Support role: no direct income. Judge by the department's cost and output.");
        }
        if (sells && kind !== "sales") review.push(`Has AB sales or sales targets (NC ${g.nc}, RC ${g.rc}) but is placed in ${department}: set the primary role to Sales Executive if this person sells.`);
        if (cost > 0 && kind !== "support") review.push(`Return: Rs ${(income / cost).toFixed(2)} income per Rs 1 cost.`);

        // Prediction (at the current pace, to the end of the dates) and improvement steps with
        // their estimated effect on profit.
        const fmtRs = (n: number) => `Rs ${Math.round(n).toLocaleString()}`;
        const pace = passed > 0 && passed < 1 ? 1 / passed : 1;
        const projIncome = income * pace;
        const projProfit = projIncome - cost;
        const projVerdict = kind === "support" ? "Cost centre"
          : cost <= 0 ? (projIncome > 0 ? "Profit" : "Break-even")
          : projIncome >= cost * 1.1 ? "Profit" : projIncome >= cost * 0.9 ? "Break-even" : "Loss";
        const improvements: { action: string; detail: string; impact: number }[] = [];
        if (kind === "sales") {
          const sales = g.nc + g.rc;
          const perSale = sales > 0 && g.rebateIncome > 0 ? g.rebateIncome / sales : avgRebatePerSale;
          const projNc = g.nc * pace;
          if (targets.nc > 0 && projNc < targets.nc) {
            const gap = Math.ceil(targets.nc - projNc);
            improvements.push({ action: `Close the NC gap: ${gap} more new client(s)`, detail: `At the current pace about ${Math.round(projNc)} of ${Math.round(targets.nc)} NC by the end of the dates.`, impact: gap * perSale });
          }
          if (targets.vm > 0 && g.vm < targets.vm) {
            improvements.push({ action: `Sell ${Math.ceil(targets.vm - g.vm)} more VM / Verified Supplier package(s)`, detail: "VM packages carry the highest package price, so the biggest rebate per sale.", impact: Math.ceil(targets.vm - g.vm) * perSale * 3 });
          }
          if (targets.rc > 0 && g.rc < targets.rc) {
            improvements.push({ action: `Renew ${Math.ceil(targets.rc - g.rc)} more client(s)`, detail: `RC ${g.rc} of ${Math.round(targets.rc)}.`, impact: Math.ceil(targets.rc - g.rc) * perSale });
          }
          const extraPerSale = sales > 0 ? extraDiscount / sales : 0;
          if (sales > 0 && avgExtraPerSale > 0 && extraPerSale > avgExtraPerSale * 1.1) {
            improvements.push({ action: "Cut extra discount to the company average", detail: `${fmtRs(extraPerSale)} per sale vs company average ${fmtRs(avgExtraPerSale)}.`, impact: (extraPerSale - avgExtraPerSale) * sales });
          }
          if (targets.vas > 0 && vasSold * pace < targets.vas) {
            const gapVas = targets.vas - vasSold * pace;
            improvements.push({ action: `Sell ${fmtRs(gapVas)} more VAS`, detail: `VAS ${fmtRs(vasSold)} so far of ${fmtRs(targets.vas)}; the seller keeps ${vasSellerPct}% of each paid invoice.`, impact: gapVas * (vasSellerPct / 100) });
          }
          if (sales === 0 && vasSold === 0) improvements.push({ action: "No sales in these dates", detail: "Review leads, follow-ups and meetings with the manager; pair with a top performer.", impact: 0 });
        } else if (kind === "vats") {
          if (targets.vas > 0 && vasSold * pace < targets.vas) {
            const gapVas = targets.vas - vasSold * pace;
            improvements.push({ action: `Sell ${fmtRs(gapVas)} more VAS`, detail: `The seller keeps ${vasSellerPct}% of each paid invoice.`, impact: gapVas * (vasSellerPct / 100) });
          }
        } else if (kind === "production") {
          const pool = Number(d.invoiceEarned || 0) * (1 - vasSellerPct / 100);
          const perHour = th > 0 ? pool / th : 0;
          const avgHours = th / size;
          if (perHour > 0 && h < avgHours * 0.9) {
            improvements.push({ action: `Raise task hours to the team average (${Math.round(avgHours)} h)`, detail: `${Math.round(h)} h so far; the department earns ${fmtRs(perHour)} per task hour.`, impact: (avgHours - h) * perHour });
          }
          if (pool <= 0) improvements.push({ action: "Department has no paid invoices in these dates", detail: "Income depends on sales of this department's services; follow up unpaid invoices.", impact: 0 });
          else if (profit < 0) improvements.push({ action: "Department needs more paid work", detail: `Each Rs 100,000 of department invoices adds about ${fmtRs(100000 * (1 - vasSellerPct / 100) * (workShare || 1 / size))} to this person's share.`, impact: 0 });
        } else if (department !== NOT_SET) {
          const avg = (deptCost.get(department) || 0) / size;
          if (p.salary > avg * 1.25 && size > 1) improvements.push({ action: "Salary above the department average", detail: `${fmtRs(p.salary)} vs average ${fmtRs(avg)} for these dates.`, impact: 0 });
          improvements.push({ action: "Support role", detail: "Track output (tickets, calls, tasks closed) to judge value; no direct income.", impact: 0 });
        }
        improvements.sort((a, b) => b.impact - a.impact);
        const prediction = {
          passed: round(passed),
          projectedIncome: round(projIncome), projectedProfit: round(projProfit), projectedVerdict: projVerdict,
          withImprovements: round(projProfit + improvements.reduce((t, x) => t + x.impact, 0)),
          note: passed < 1
            ? `${Math.round(passed * 100)}% of the dates passed; salary is counted for the whole range, income at the current pace.`
            : "The dates are complete.",
        };

        return {
          attendanceId: att, name: p.name, accounts: p.accounts, branch: p.branch,
          location: plLocation(locMap.get(att) || p.branch),
          primaryRole: role, primaryRoleLabel: roleLabel.get(role) || legacyLabel(att, role), roleSource,
          department, departmentAuto: deptAuto, kind, months: p.months, grossSalary: p.grossSalary,
          cost: {
            salary: round(p.salary), commission: round(p.commission), expensesShare: round(expensesShare),
            deptExpenses: round(deptExpenseShare), extraDiscount: round(extraDiscount), total: round(cost),
          },
          income: { rebate: round(rebateIncome), vas: round(vasIncome), vasSold: round(vasSold), work: round(workIncome), total: round(income) },
          sales: { nc: g.nc, vm: g.vm, rc: g.rc, topUps: g.topUps, avgDiscount: p.avgDiscount ?? null },
          workHours: round(h), workShare: round(workShare * 1000) / 1000,
          targets, achievement: ach,
          profit: round(profit), roi: cost > 0 ? round(income / cost) : null, verdict, review,
          accountNames: p.accountNames || null,
          prediction, improvements: improvements.map((x) => ({ ...x, impact: round(x.impact) })),
        };
      }).sort((a: any, b: any) => a.department.localeCompare(b.department) || b.profit - a.profit);

      const sumBy = (list: any[]) => ({
        people: list.length,
        cost: round(list.reduce((s, x) => s + x.cost.total, 0)),
        income: round(list.reduce((s, x) => s + x.income.total, 0)),
        profit: round(list.reduce((s, x) => s + x.profit, 0)),
        profitCount: list.filter((x) => x.verdict === "Profit").length,
        lossCount: list.filter((x) => x.verdict === "Loss").length,
      });
      const deptNames = Array.from(new Set(people.map((x: any) => x.department)));
      res.json({
        range: dw.range,
        combineAdmin: round(combineAdmin), headcount, perHeadShare: round(perHead),
        rebates: q.rebRes.rows.filter((x: any) => !String(x.package_pattern).startsWith("#")),
        vasSellerPct, salesWithoutRebate: missingRebate,
        unmatchedTargets,
        totals: sumBy(people),
        departments: deptNames.map((n) => ({ name: n, ...sumBy(people.filter((x: any) => x.department === n)) }))
          .sort((a, b) => b.profit - a.profit),
        people,
      });
    } catch (e: any) {
      console.error("[audit-reports] pl-kpi failed:", e);
      res.status(500).json({ error: "Failed to build the Profit & Loss KPI report" });
    }
  });

  app.get("/api/audit-reports/pl-kpi/settings", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    try {
      const [reb, tg] = await Promise.all([
        pool.query(`SELECT package_pattern, rebate_pct::float8 AS rebate_pct FROM drm.audit_kpi_rebates ORDER BY (package_pattern = '*') DESC, package_pattern`),
        pool.query(`SELECT period_start::text, excel_name, kind, team, attendance_id FROM drm.audit_kpi_targets ORDER BY period_start DESC, (attendance_id IS NULL) DESC, excel_name`),
      ]);
      const vs = reb.rows.find((x: any) => x.package_pattern === VAS_SELLER_KEY);
      res.json({
        rebates: reb.rows.filter((x: any) => !String(x.package_pattern).startsWith("#")),
        vasSellerPct: vs?.rebate_pct ?? 30,
        targets: tg.rows, roles: ROLE_REGISTRY,
      });
    } catch (e) {
      console.error("[audit-reports] pl-kpi settings failed:", e);
      res.status(500).json({ error: "Failed to load settings" });
    }
  });

  app.put("/api/audit-reports/pl-kpi/rebate", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const pattern = String(req.body?.pattern || "").trim();
    const raw = req.body?.pct;
    const pct = raw === null || raw === "" || raw === undefined ? null : Number(raw);
    if (!pattern || pattern.length > 80) return res.status(400).json({ error: "Package is required" });
    if (pct !== null && (!Number.isFinite(pct) || pct < 0 || pct > 100)) return res.status(400).json({ error: "Rebate must be 0-100" });
    try {
      await pool.query(
        `INSERT INTO drm.audit_kpi_rebates (package_pattern, rebate_pct, updated_by, updated_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (package_pattern) DO UPDATE SET rebate_pct = EXCLUDED.rebate_pct, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [pattern, pct, (req.user as any)?.userId || null]);
      res.json({ success: true });
    } catch (e) {
      console.error("[audit-reports] pl-kpi rebate failed:", e);
      res.status(500).json({ error: "Failed to save" });
    }
  });

  app.put("/api/audit-reports/pl-kpi/target-person", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const { periodStart, excelName, kind } = req.body || {};
    const att = String(req.body?.attendanceId || "").trim() || null;
    if (!periodStart || !excelName || !kind) return res.status(400).json({ error: "periodStart, excelName and kind are required" });
    try {
      const r2 = await pool.query(
        `UPDATE drm.audit_kpi_targets SET attendance_id = $4, updated_by = $5, updated_at = now()
          WHERE period_start = $1::date AND excel_name = $2 AND kind = $3`,
        [periodStart, excelName, kind, att, (req.user as any)?.userId || null]);
      if (!r2.rowCount) return res.status(404).json({ error: "Target row not found" });
      res.json({ success: true });
    } catch (e) {
      console.error("[audit-reports] pl-kpi target-person failed:", e);
      res.status(500).json({ error: "Failed to save" });
    }
  });

  app.put("/api/audit-reports/pl-kpi/primary-role", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const att = String(req.body?.attendanceId || "").trim();
    const role = String(req.body?.role || "").trim();
    if (!att) return res.status(400).json({ error: "attendanceId is required" });
    if (role && !ROLE_REGISTRY.some((x: any) => x.key === role)) return res.status(400).json({ error: "Unknown role" });
    try {
      if (!role) await pool.query(`DELETE FROM drm.audit_report_employee_roles WHERE attendance_id = $1`, [att]);
      else await pool.query(
        `INSERT INTO drm.audit_report_employee_roles (attendance_id, primary_role, updated_by, updated_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (attendance_id) DO UPDATE SET primary_role = EXCLUDED.primary_role, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [att, role, (req.user as any)?.userId || null]);
      res.json({ success: true });
    } catch (e) {
      console.error("[audit-reports] pl-kpi primary-role failed:", e);
      res.status(500).json({ error: "Failed to save" });
    }
  });

  app.put("/api/audit-reports/settings/employee-location", async (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    const attendanceId = String(req.body?.attendanceId || "").trim();
    const location = String(req.body?.location || "").trim();
    if (!attendanceId) return res.status(400).json({ error: "attendanceId is required" });
    if (location.length > 60) return res.status(400).json({ error: "Location is too long" });
    try {
      if (!location) {
        await pool.query(`DELETE FROM drm.audit_report_employee_locations WHERE attendance_id = $1`, [attendanceId]);
      } else {
        await pool.query(
          `INSERT INTO drm.audit_report_employee_locations (attendance_id, location, updated_by, updated_at)
           VALUES ($1, $2, $3, now())
           ON CONFLICT (attendance_id) DO UPDATE SET location = EXCLUDED.location, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [attendanceId, location, (req.user as any)?.userId || null],
        );
      }
      res.json({ success: true });
    } catch (e: any) {
      console.error("[audit-reports] employee-location failed:", e);
      res.status(500).json({ error: "Failed to save location" });
    }
  });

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
