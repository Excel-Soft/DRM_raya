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

/** Dept. Wise Performance numbers for [start, end] (shared by the Sales Dept. report). */
async function buildDeptWise(start: string, end: string) {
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
      const params: any[] = [r.start, r.end, expType];
      let headSql = "";
      if (headId) { params.push(headId); headSql = ` AND o.expense_head = $4`; }
      const client = await pool.connect();
      let rows: any;
      try {
        await client.query("BEGIN READ ONLY");
        await client.query("SET LOCAL statement_timeout = '20s'");
        rows = await client.query(
          `SELECT o.id, to_char(o.expense_date, 'YYYY-MM-DD') AS date, o.office, a.code, a.name AS head_name,
                  o.detail, o.voucher_number, o.amount::float8 AS amount,
                  (SELECT u.full_name FROM drm.users u WHERE u.id = o.created_by_user_id) AS created_by,
                  ${EXP_TYPE_SQL} AS exp_type, (te.expense_id IS NOT NULL) AS overridden, th.exp_type AS head_default
             ${EXP_FROM_SQL}
              AND ${EXP_TYPE_SQL} = $3${headSql}
            ORDER BY o.expense_date, o.id
            LIMIT 3000`, params);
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
      const share = headcount > 0 ? combineAdmin / headcount : 0;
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
