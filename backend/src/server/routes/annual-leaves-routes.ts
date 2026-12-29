/**
 * Annual Leave Report — port of old DRM func.php `fetch_users_data`
 * (calculateCurrentAnnualCycle / calculateConsumedLeavesFromArray).
 *
 *   - Annual cycle: the joining-date anniversary on/before today → the next one.
 *   - Allowed leaves: always 24.
 *   - Consumed leaves: attendance days marked absent (old webxl_attendance.late_absent
 *     = 'True', migrated as drm.attendance.status = 'Absent') inside the cycle,
 *     counting at most 2 per calendar month.
 *   - Balanced = allowed − consumed.
 * All dates are Pakistan calendar dates. Old DRM listed every user ordered by its
 * user id; the legacy user id is shown where the user was migrated.
 */
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { normalizeRole } from "../utils/role-utils";

const ALLOWED_ROLES = new Set(["admin", "super_admin", "super_hod", "hod"]);
const ALLOWED_LEAVES = 24;

// anniversary of (m, d) in year y, clamping 29 Feb → 28 Feb in non-leap years
const anniv = (y: string, t = "j") => `(make_date(${y}, ${t}.m, 1)
  + (least(${t}.d, extract(day from (make_date(${y}, ${t}.m, 1) + interval '1 month - 1 day'))::int) - 1))::date`;

const REPORT_SQL = `
-- $2 = "as of" date (cycle containing it); $3/$4 = optional custom range
WITH today AS (SELECT $2::date AS t),
u AS (
  SELECT u.id, coalesce(nullif(u.full_name, ''), nullif(u.name, ''), u.username) AS name,
         u.is_active,
         CASE WHEN u.join_date ~ '^\\d{4}-\\d{2}-\\d{2}' THEN substr(u.join_date, 1, 10)::date END AS join_date,
         m.legacy_id
    FROM drm.users u
    LEFT JOIN migration_meta.migration_legacy_ids m
           ON m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.modern_id = u.id::text
   WHERE ($1::boolean = false OR coalesce(u.is_active, true) = true)
     AND ($5::text IS NULL OR u.id::text = $5::text)
),
j AS (
  SELECT u.*, extract(month from u.join_date)::int AS m, extract(day from u.join_date)::int AS d,
         extract(year from (SELECT t FROM today))::int AS cy
    FROM u
),
c AS (
  SELECT j.*,
         CASE WHEN j.join_date IS NULL OR j.join_date > (SELECT t FROM today) OR extract(year from j.join_date) < 1950 THEN NULL
              WHEN ${anniv("j.cy")} <= (SELECT t FROM today) THEN ${anniv("j.cy")}
              ELSE ${anniv("j.cy - 1")} END AS cycle_start
    FROM j
),
cyc AS (
  SELECT c.*,
         CASE WHEN c.cycle_start IS NULL THEN NULL
              ELSE ${anniv("(extract(year from c.cycle_start)::int + 1)", "c")} END AS cycle_end
    FROM c
),
absent_months AS (
  SELECT a.user_id, date_trunc('month', a.date)::date AS mon, count(DISTINCT a.date::date) AS n
    FROM drm.attendance a
    JOIN cyc ON cyc.id = a.user_id
   WHERE a.status::text = 'Absent'
     AND ($3::date IS NOT NULL OR cyc.cycle_start IS NOT NULL)
     -- cycle mode: cycle start → the as-of date; range mode: the given range
     AND a.date::date >= coalesce($3::date, cyc.cycle_start)
     AND a.date::date < coalesce($4::date + 1, least(cyc.cycle_end, $2::date + 1))
   GROUP BY 1, 2
),
consumed AS (
  SELECT user_id, sum(least(n, 2))::int AS consumed FROM absent_months GROUP BY 1
)
SELECT cyc.id::text AS id, cyc.legacy_id AS user_id, cyc.name, cyc.is_active,
       to_char(cyc.join_date, 'YYYY-MM-DD') AS join_date,
       CASE WHEN cyc.join_date IS NULL THEN 'No Join Date'
            WHEN cyc.cycle_start IS NULL THEN 'Invalid Date'
            ELSE to_char(cyc.cycle_start, 'YYYY-MM-DD') || ' to ' || to_char(cyc.cycle_end, 'YYYY-MM-DD') END AS current_annual_cycle,
       coalesce(consumed.consumed, 0) AS consumed_leaves
  FROM cyc
  LEFT JOIN consumed ON consumed.user_id = cyc.id
 ORDER BY nullif(regexp_replace(coalesce(cyc.legacy_id, ''), '[^0-9]', '', 'g'), '')::bigint NULLS LAST, cyc.name`;

export function registerAnnualLeavesRoutes(app: Express) {
  app.get("/api/reports/annual-leaves", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ success: false, message: "Not authenticated" });
      const role = normalizeRole((req.user as any).activeRoleId || (req.user as any).roleId);
      // ?userId= : one person's annual leaves (Attendance page "Annual Leaves" tab, 2026-12-29).
      // Anyone may see their own; the report roles may see anyone's.
      const oneUser = req.query.userId ? String(req.query.userId) : null;
      const self = oneUser !== null && oneUser === String((req.user as any).userId);
      if (!ALLOWED_ROLES.has(role) && !self) {
        return res.status(403).json({ success: false, message: "You are not allowed to view the annual leave report." });
      }
      // Old DRM listed every user; default here to active employees, ?all=1 for everyone.
      const activeOnly = String(req.query.all ?? "") !== "1" && !oneUser;
      const isDate = (v: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(v ?? ""));
      const pkToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
      // Range mode (from–to) counts leaves in that range; otherwise the annual cycle
      // containing the "as of" date (default today), counted up to that date.
      const rangeMode = isDate(req.query.from) && isDate(req.query.to) && String(req.query.from) <= String(req.query.to);
      const from = rangeMode ? String(req.query.from) : null;
      const to = rangeMode ? String(req.query.to) : null;
      const asOf = rangeMode ? to! : isDate(req.query.asOf) ? String(req.query.asOf) : pkToday;
      const { rows } = await pool.query(REPORT_SQL, [activeOnly, asOf, from, to, oneUser]);
      const dmy = (iso: string) => iso.split("-").reverse().join("-");
      res.json({
        success: true,
        mode: rangeMode ? "range" : "cycle",
        asOf,
        from,
        to,
        today: dmy(asOf),
        allowedLeaves: ALLOWED_LEAVES,
        count: rows.length,
        data: rows.map((r: any) => {
          const consumed = Number(r.consumed_leaves ?? 0);
          return {
            id: r.id,
            userId: r.user_id ?? null,
            name: r.name ?? "N/A",
            isActive: r.is_active !== false,
            joinDate: r.join_date ?? null,
            currentAnnualCycle: r.current_annual_cycle,
            allowedLeaves: ALLOWED_LEAVES,
            consumedLeaves: consumed,
            balancedLeaves: ALLOWED_LEAVES - consumed,
          };
        }),
      });
    } catch (err) {
      console.error("Error building annual leave report", err);
      res.status(500).json({ success: false, message: "Failed to load the annual leave report" });
    }
  });
}
