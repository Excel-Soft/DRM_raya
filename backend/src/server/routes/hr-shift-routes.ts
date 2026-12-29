/**
 * HR setup (2026-12-18), phase 1 of the attendance upgrade: shifts, who works which
 * shift, teams (manager → members) and Pakistan public holidays.
 * Tables: drm.hr_shifts, drm.hr_shift_assignments, drm.hr_public_holidays,
 * drm.user_team_members (scripts/migration/hr-shifts-20261218.sql).
 * Access: Admin and Account Manager.
 */
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { normalizeRole } from "../utils/role-utils";

const ALLOWED = new Set(["admin", "super_admin", "account_manager"]);

function guard(req: Request, res: Response): boolean {
  const u = req.user as any;
  if (!u) { res.status(401).json({ error: "Not authenticated" }); return false; }
  const roles = [u.activeRoleId || u.roleId || "", ...(Array.isArray(u.roles) ? u.roles : [])]
    .map((r: string) => normalizeRole(String(r || "")));
  // "Acting as" (impersonation) is admin-only, so an admin acting as Account Manager may use it too.
  if (!roles.some((r: string) => ALLOWED.has(r))) {
    res.status(403).json({ error: "Shift management is for Admin and Account Manager only." });
    return false;
  }
  return true;
}

const userId = (req: Request) => ((req.user as any)?.userId as string) || null;
const TIME_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** One row per person (attendance ID): their main account, as in the audit reports. */
const PEOPLE_SQL = `
  WITH acc AS (
    SELECT u.id, btrim(u.attendance_id) AS att, coalesce(nullif(btrim(u.full_name), ''), u.name, u.username) AS name,
           u.branch, u.department, u.is_active, u.created_at,
           nullif(btrim(coalesce(u.salary_distribution::text, '')), '') IS NOT NULL AS has_sd,
           coalesce(u.username, '') ~ '_uid' AS child
      FROM drm.users u
     WHERE nullif(btrim(u.attendance_id), '') IS NOT NULL AND btrim(u.attendance_id) NOT IN ('0', '-')
       AND u.is_active
  )
  SELECT DISTINCT ON (att) att AS "attendanceId", id AS "userId", name, branch, department
    FROM acc
   ORDER BY att, has_sd DESC, child, created_at`;

export function registerHrShiftRoutes(app: Express) {
  // ── Shifts ────────────────────────────────────────────────────────────────
  app.get("/api/hr/shifts", async (req, res) => {
    if (!guard(req, res)) return;
    try {
      const { rows } = await pool.query(`
        WITH cur AS (
          SELECT DISTINCT ON (attendance_id) attendance_id, shift_id
            FROM drm.hr_shift_assignments WHERE effective_from <= current_date
           ORDER BY attendance_id, effective_from DESC)
        SELECT s.id, s.name, to_char(s.time_in, 'HH24:MI') AS "timeIn", to_char(s.time_out, 'HH24:MI') AS "timeOut",
               s.grace_minutes AS "graceMinutes", s.count_late AS "countLate", s.count_early_leave AS "countEarlyLeave",
               s.off_days AS "offDays", s.is_active AS "isActive", s.notes,
               to_char(s.break_start, 'HH24:MI') AS "breakStart", to_char(s.break_end, 'HH24:MI') AS "breakEnd",
               s.is_24h AS "is24h",
               NOT s.is_24h AND s.time_out < s.time_in AS "overnight",
               (SELECT count(*)::int FROM cur WHERE cur.shift_id = s.id) AS people
          FROM drm.hr_shifts s
         ORDER BY s.is_active DESC, s.time_in, s.time_out`);
      res.json(rows);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  const readShift = (b: any) => {
    const name = String(b?.name ?? "").trim();
    // 24-hour shift (e.g. Office Boy): stored as 00:00 to 00:00 with is_24h.
    const is24h = b?.is24h === true;
    const timeIn = is24h ? "00:00" : String(b?.timeIn ?? "").trim();
    const timeOut = is24h ? "00:00" : String(b?.timeOut ?? "").trim();
    // Break (optional): both start and end, or neither.
    const breakStart = String(b?.breakStart ?? "").trim();
    const breakEnd = String(b?.breakEnd ?? "").trim();
    const grace = Number(b?.graceMinutes ?? 0);
    const offDays = Array.isArray(b?.offDays) ? b.offDays.map(Number).filter((d: number) => d >= 0 && d <= 6) : [0];
    if (!name) return { error: "Shift name is required." };
    if (!TIME_RE.test(timeIn) || !TIME_RE.test(timeOut)) return { error: "Time in and time out must be HH:MM (Pakistan time)." };
    if (!Number.isFinite(grace) || grace < 0 || grace > 240) return { error: "Grace minutes must be 0 to 240." };
    if (!is24h && timeIn === timeOut) return { error: "Time in and time out are the same: turn on 24 hours for a full-day shift." };
    if (!!breakStart !== !!breakEnd) return { error: "Give both break start and break end, or leave both empty." };
    if (breakStart && (!TIME_RE.test(breakStart) || !TIME_RE.test(breakEnd))) return { error: "Break times must be HH:MM (Pakistan time)." };
    if (breakStart && breakStart === breakEnd) return { error: "Break start and break end are the same." };
    return {
      v: [name, timeIn, timeOut, Math.round(grace), b?.countLate !== false, b?.countEarlyLeave !== false,
        Array.from(new Set(offDays)), b?.isActive !== false, String(b?.notes ?? "").trim() || null,
        breakStart || null, breakEnd || null, is24h],
    };
  };

  app.post("/api/hr/shifts", async (req, res) => {
    if (!guard(req, res)) return;
    const r = readShift(req.body);
    if ("error" in r) return res.status(400).json({ error: r.error });
    try {
      const { rows } = await pool.query(
        `INSERT INTO drm.hr_shifts (name, time_in, time_out, grace_minutes, count_late, count_early_leave, off_days, is_active, notes,
                                    break_start, break_end, is_24h, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`, [...r.v, userId(req)]);
      res.json({ id: rows[0].id });
    } catch (e: any) {
      if (e.code === "23505") return res.status(400).json({ error: "A shift with this name already exists." });
      res.status(500).json({ error: e.message });
    }
  });

  app.put("/api/hr/shifts/:id", async (req, res) => {
    if (!guard(req, res)) return;
    const r = readShift(req.body);
    if ("error" in r) return res.status(400).json({ error: r.error });
    try {
      const { rowCount } = await pool.query(
        `UPDATE drm.hr_shifts SET name=$1, time_in=$2, time_out=$3, grace_minutes=$4, count_late=$5,
                count_early_leave=$6, off_days=$7, is_active=$8, notes=$9,
                break_start=$10, break_end=$11, is_24h=$12, updated_at=now()
          WHERE id=$13`, [...r.v, Number(req.params.id)]);
      if (!rowCount) return res.status(404).json({ error: "Shift not found." });
      res.json({ ok: true });
    } catch (e: any) {
      if (e.code === "23505") return res.status(400).json({ error: "A shift with this name already exists." });
      res.status(500).json({ error: e.message });
    }
  });

  // ── People on shifts ──────────────────────────────────────────────────────
  app.get("/api/hr/shift-people", async (req, res) => {
    if (!guard(req, res)) return;
    try {
      const { rows } = await pool.query(`
        WITH p AS (${PEOPLE_SQL}),
        cur AS (
          SELECT DISTINCT ON (attendance_id) attendance_id, shift_id, effective_from, count_late_override
            FROM drm.hr_shift_assignments WHERE effective_from <= current_date
           ORDER BY attendance_id, effective_from DESC),
        nxt AS (
          SELECT DISTINCT ON (attendance_id) attendance_id, shift_id, effective_from
            FROM drm.hr_shift_assignments WHERE effective_from > current_date
           ORDER BY attendance_id, effective_from)
        SELECT p.*, cur.shift_id AS "shiftId", s.name AS "shiftName",
               to_char(cur.effective_from, 'YYYY-MM-DD') AS "effectiveFrom",
               cur.count_late_override AS "countLateOverride",
               nxt.shift_id AS "nextShiftId", ns.name AS "nextShiftName",
               to_char(nxt.effective_from, 'YYYY-MM-DD') AS "nextFrom",
               mgr.manager_id AS "managerId", coalesce(nullif(btrim(mu.full_name), ''), mu.name) AS "managerName"
          FROM p
          LEFT JOIN cur ON cur.attendance_id = p."attendanceId"
          LEFT JOIN drm.hr_shifts s ON s.id = cur.shift_id
          LEFT JOIN nxt ON nxt.attendance_id = p."attendanceId"
          LEFT JOIN drm.hr_shifts ns ON ns.id = nxt.shift_id
          LEFT JOIN LATERAL (SELECT manager_id FROM drm.user_team_members t WHERE t.member_id = p."userId"
                              ORDER BY added_at LIMIT 1) mgr ON true
          LEFT JOIN drm.users mu ON mu.id = mgr.manager_id
         ORDER BY p.name`);
      res.json(rows);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  /** Put people on a shift from a date. countLateOverride: null = follow shift, false = never count late. */
  app.put("/api/hr/shift-people", async (req, res) => {
    if (!guard(req, res)) return;
    const ids: string[] = Array.isArray(req.body?.attendanceIds)
      ? Array.from(new Set(req.body.attendanceIds.map((x: any) => String(x).trim()).filter(Boolean))) : [];
    const shiftId = Number(req.body?.shiftId);
    const from = String(req.body?.effectiveFrom ?? "");
    const ov = req.body?.countLateOverride;
    const override = ov === true || ov === false ? ov : null;
    if (!ids.length) return res.status(400).json({ error: "Select at least one person." });
    if (!Number.isInteger(shiftId)) return res.status(400).json({ error: "Select a shift." });
    if (!DATE_RE.test(from)) return res.status(400).json({ error: "Effective from date is required." });
    try {
      const s = await pool.query(`SELECT 1 FROM drm.hr_shifts WHERE id=$1 AND is_active`, [shiftId]);
      if (!s.rowCount) return res.status(400).json({ error: "Shift not found or inactive." });
      const { rowCount } = await pool.query(
        `INSERT INTO drm.hr_shift_assignments (attendance_id, shift_id, effective_from, count_late_override, created_by)
         SELECT unnest($1::text[]), $2, $3::date, $4, $5
         ON CONFLICT (attendance_id, effective_from)
         DO UPDATE SET shift_id = EXCLUDED.shift_id, count_late_override = EXCLUDED.count_late_override,
                       created_by = EXCLUDED.created_by, created_at = now()`,
        [ids, shiftId, from, override, userId(req)]);
      res.json({ ok: true, updated: rowCount });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  /** Late on/off for one person on their current shift row. */
  app.put("/api/hr/shift-people/:attendanceId/late", async (req, res) => {
    if (!guard(req, res)) return;
    const ov = req.body?.countLateOverride;
    const override = ov === true || ov === false ? ov : null;
    try {
      const { rowCount } = await pool.query(
        `UPDATE drm.hr_shift_assignments SET count_late_override = $2
          WHERE id = (SELECT id FROM drm.hr_shift_assignments
                       WHERE attendance_id = $1 AND effective_from <= current_date
                       ORDER BY effective_from DESC LIMIT 1)`, [req.params.attendanceId, override]);
      if (!rowCount) return res.status(400).json({ error: "This person has no shift yet." });
      res.json({ ok: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ── Teams ─────────────────────────────────────────────────────────────────
  /** Set (or clear with managerId null) the manager of a member. One manager per member here. */
  app.put("/api/hr/teams/member", async (req, res) => {
    if (!guard(req, res)) return;
    const memberId = String(req.body?.memberId ?? "");
    const managerId = req.body?.managerId ? String(req.body.managerId) : null;
    if (!memberId) return res.status(400).json({ error: "Member is required." });
    if (managerId === memberId) return res.status(400).json({ error: "A person cannot be their own manager." });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`DELETE FROM drm.user_team_members WHERE member_id = $1`, [memberId]);
      if (managerId) {
        await client.query(`INSERT INTO drm.user_team_members (manager_id, member_id) VALUES ($1, $2)`, [managerId, memberId]);
      }
      await client.query("COMMIT");
      res.json({ ok: true });
    } catch (e: any) {
      await client.query("ROLLBACK").catch(() => {});
      res.status(500).json({ error: e.message });
    } finally {
      client.release();
    }
  });

  // ── Public holidays ───────────────────────────────────────────────────────
  /** For every signed-in user (Attendance page banner): holidays from today to 4 days ahead
   *  (Pakistan date). Back-to-back days of the same holiday (e.g. Eid) come as one entry. */
  app.get("/api/hr/holidays/upcoming", async (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    try {
      const { rows } = await pool.query(`
        WITH today AS (SELECT (now() AT TIME ZONE 'Asia/Karachi')::date AS d),
        h AS (
          SELECT holiday_date, name, tentative,
                 holiday_date - (row_number() OVER (PARTITION BY name ORDER BY holiday_date))::int AS grp
            FROM drm.hr_public_holidays, today
           WHERE holiday_date BETWEEN today.d AND today.d + 4)
        SELECT name, bool_or(tentative) AS tentative,
               to_char(min(holiday_date), 'YYYY-MM-DD') AS "startDate",
               to_char(max(holiday_date), 'YYYY-MM-DD') AS "endDate",
               (min(holiday_date) - (SELECT d FROM today))::int AS "daysLeft"
          FROM h GROUP BY name, grp ORDER BY min(holiday_date)`);
      res.json(rows);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get("/api/hr/holidays", async (req, res) => {
    if (!guard(req, res)) return;
    try {
      const { rows } = await pool.query(
        `SELECT id, to_char(holiday_date, 'YYYY-MM-DD') AS date, name, tentative
           FROM drm.hr_public_holidays ORDER BY holiday_date`);
      res.json(rows);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  const readHoliday = (b: any) => {
    const date = String(b?.date ?? "");
    const name = String(b?.name ?? "").trim();
    if (!DATE_RE.test(date)) return { error: "Date is required." };
    if (!name) return { error: "Holiday name is required." };
    return { v: [date, name, b?.tentative === true] };
  };

  app.post("/api/hr/holidays", async (req, res) => {
    if (!guard(req, res)) return;
    const r = readHoliday(req.body);
    if ("error" in r) return res.status(400).json({ error: r.error });
    try {
      await pool.query(
        `INSERT INTO drm.hr_public_holidays (holiday_date, name, tentative, created_by) VALUES ($1,$2,$3,$4)`,
        [...r.v, userId(req)]);
      res.json({ ok: true });
    } catch (e: any) {
      if (e.code === "23505") return res.status(400).json({ error: "A holiday already exists on this date." });
      res.status(500).json({ error: e.message });
    }
  });

  app.put("/api/hr/holidays/:id", async (req, res) => {
    if (!guard(req, res)) return;
    const r = readHoliday(req.body);
    if ("error" in r) return res.status(400).json({ error: r.error });
    try {
      const { rowCount } = await pool.query(
        `UPDATE drm.hr_public_holidays SET holiday_date=$1, name=$2, tentative=$3 WHERE id=$4`,
        [...r.v, Number(req.params.id)]);
      if (!rowCount) return res.status(404).json({ error: "Holiday not found." });
      res.json({ ok: true });
    } catch (e: any) {
      if (e.code === "23505") return res.status(400).json({ error: "A holiday already exists on this date." });
      res.status(500).json({ error: e.message });
    }
  });

  app.delete("/api/hr/holidays/:id", async (req, res) => {
    if (!guard(req, res)) return;
    try {
      await pool.query(`DELETE FROM drm.hr_public_holidays WHERE id=$1`, [Number(req.params.id)]);
      res.json({ ok: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });
}
