/**
 * Performance Evaluation Form — port of the old DRM page `performance-evalution` (func.php).
 *
 * Marks (20 each, total 100):
 *   Leaves      : leaves above the allowance (2 per month)   0→20, 1→15, 2→10, 3→5, more→0
 *   Attendance  : late hours above the relaxation             0→20, 1-4→15, 5-8→10, 12→5, else→0
 *   Job / Target: achieved % of target                        ≤30→5, 31-60→10, 61-90→15, ≥91→20 (no target→0)
 *   Skills      : only the manager's "Add Other Data" value
 *   Disciplinary: notices in the period                       0→20, 1→15, 2→10, 3→5, more→0
 * A manager value for Job Performance / Disciplinary (Add Other Data, this year) replaces the calculated one.
 * Increment: 91-100→20%, 81-90→15%, 71-80→13%, 61-70→10%, 51-60→8%, else 0% of basic salary.
 *
 * Data: monthly attendance from drm.attendance_month (old months are synced into it); targets, GM,
 * service pool and old tasks from legacy_archive; notices and tasks from both systems.
 */
import { pool } from "../db";
import type { UserRecord } from "./increment.service";

const SALES_ROLES = ["sales_executive", "sales_manager", "sales_assistant_manager"];
const SERVICE_ROLES = ["service_manager", "service_assistant_manager", "service_executive"];

function ymd(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** PHP DateTime::diff → y*12 + m, then +1 (old code). */
function phpMonths(from: Date, to: Date): number {
  let months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth());
  if (to.getUTCDate() < from.getUTCDate()) months -= 1;
  return Math.max(0, months) + 1;
}

function countMark(n: number): number {
  if (n === 0) return 20;
  if (n === 1) return 15;
  if (n === 2) return 10;
  if (n === 3) return 5;
  return 0;
}

function lateMark(hours: number): number {
  if (hours === 0) return 20;
  if (hours >= 1 && hours <= 4) return 15;
  if (hours >= 5 && hours <= 8) return 10;
  if (hours === 12) return 5;
  return 0;
}

function taskMark(pct: number | null): number {
  if (pct === null || !Number.isFinite(pct)) return 0;
  if (pct <= 30) return 5;
  if (pct <= 60) return 10;
  if (pct <= 90) return 15;
  return 20;
}

function incrementPercent(total: number): number {
  if (total >= 91) return 20;
  if (total >= 81) return 15;
  if (total >= 71) return 13;
  if (total >= 61) return 10;
  if (total >= 51) return 8;
  return 0;
}

function num(v: any): number {
  const n = Number(String(v ?? "").replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

/** PHP truthiness of a stored mark ("", "0", null → not set). */
function manualValue(v: any): number | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (s === "" || s === "0" || Number(s) === 0) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

async function legacyUserId(employeeId: string): Promise<string | null> {
  const { rows } = await pool.query(
    `SELECT legacy_id FROM migration_meta.migration_legacy_ids
      WHERE modern_table = 'users' AND modern_id = $1 LIMIT 1`,
    [employeeId],
  );
  return rows[0]?.legacy_id ? String(rows[0].legacy_id) : null;
}

export async function buildPerformanceForm(user: UserRecord, from: Date, to: Date) {
  const employeeId = user.id;
  const s = ymd(from);
  const e = ymd(to);
  const legacyId = await legacyUserId(employeeId);

  // ── Old profile: role ids, designation, department, salary, join date, relaxation ──
  let roleIds: string[] = [];
  let designation: string | null = null;
  let department: string | null = null;
  let legacySalary: number | null = null;
  let legacyJoin: string | null = null;
  let legacyRelax: number | null = null;
  if (legacyId) {
    const { rows } = await pool.query(
      `SELECT u."roleId" AS role_ids, u."basicSalary" AS basic, u."joinDate" AS join_date, u."relaxationMin" AS relax,
              btrim(r.name, chr(9) || ' ') AS role_name, btrim(r.department, chr(9) || ' ') AS department
         FROM legacy_archive.webxl_user u
         LEFT JOIN legacy_archive.webxl_role r
           ON r._source_table = 'webxl_role' AND r.id = split_part(btrim(u."roleId"), ',', 1)
        WHERE u._source_table = 'webxl_user' AND u.user_id = $1
        LIMIT 1`,
      [legacyId],
    );
    const r = rows[0];
    if (r) {
      roleIds = String(r.role_ids || "").split(",").map((x: string) => x.trim()).filter(Boolean);
      designation = r.role_name || null;
      department = r.department || null;
      legacySalary = r.basic ? num(r.basic) : null;
      legacyJoin = r.join_date ? String(r.join_date).slice(0, 10) : null;
      legacyRelax = r.relax ? num(r.relax) : null;
    }
  }
  const modernRole = String(user.role || "").toLowerCase();
  const single = roleIds.length === 1 ? roleIds[0] : null;
  const isSales =
    (single !== null && ["25", "26", "2"].includes(single)) || roleIds.includes("25") ||
    (roleIds.length === 0 && SALES_ROLES.includes(modernRole));
  const isService =
    !isSales &&
    ((single !== null && ["27", "28", "29"].includes(single)) || roleIds.includes("27") ||
      (roleIds.length === 0 && SERVICE_ROLES.includes(modernRole)));

  const basicSalary = user.basicSalary ?? legacySalary ?? 0;
  const joinDate = user.joinDate ?? legacyJoin;
  const relaxationMin = user.relaxationMinutes ?? legacyRelax ?? 0;

  // ── Leaves + late (monthly attendance) ──
  const months = phpMonths(from, to);
  const allowedLeaves = months * 2;
  const { rows: att } = await pool.query(
    `SELECT COALESCE(SUM(leaves), 0) AS leaves, COALESCE(SUM(late_hour), 0) AS late_hour, COALESCE(SUM(late_min), 0) AS late_min
       FROM drm.attendance_month
      WHERE user_id = $1::uuid
        AND make_date(year::int, month::int, 1) BETWEEN date_trunc('month', $2::date) AND date_trunc('month', $3::date)`,
    [employeeId, s, e],
  );
  const totalLeaves = num(att[0]?.leaves);
  const extraLeaves = totalLeaves > allowedLeaves ? totalLeaves - allowedLeaves : 0;
  const totalLateMin = Math.round(num(att[0]?.late_hour) * 60) + num(att[0]?.late_min);
  const allowedRelaxMin = relaxationMin * months + 10 * 26 * months;
  const incrementMin = totalLateMin > allowedRelaxMin ? totalLateMin - allowedRelaxMin : 0;
  const lateHours = Math.round(incrementMin / 60);

  // ── Notices (old assign_notice + new notice_assignments) ──
  const noticeEnd = `${e.slice(0, 7)}-31`;
  const { rows: nRows } = await pool.query(
    `SELECT (
        SELECT count(*) FROM legacy_archive.webxl_assign_notice
         WHERE _source_table = 'webxl_assign_notice' AND $1::text IS NOT NULL AND user_id = $1
           AND left(assign_date, 10) BETWEEN $3 AND $4
      ) + (
        SELECT count(*) FROM drm.notice_assignments
         WHERE user_id::text = $2 AND assigned_at::date BETWEEN $3::date AND (date_trunc('month', $5::date) + interval '1 month - 1 day')::date
      ) AS n`,
    [legacyId, employeeId, s, noticeEnd, e],
  );
  const notices = num(nRows[0]?.n);

  // ── Job performance / target ──
  let target = 0;
  let achieved = 0;
  let pending = 0;
  let running = 0;
  let basis: "sales" | "service" | "tasks" = "tasks";
  if (isSales) {
    basis = "sales";
    if (legacyId) {
      const { rows: t } = await pool.query(
        `SELECT SUM(NULLIF(regexp_replace(target_num, '[^0-9.]', '', 'g'), '')::numeric) AS total
           FROM legacy_archive.webxl_setterget
          WHERE _source_table = 'webxl_setterget' AND terget_cat = '1' AND user_id = $1
            AND start_date >= $2 AND end_date <= $3
          GROUP BY "singDate" ORDER BY "singDate" DESC LIMIT 1`,
        [legacyId, s, e],
      );
      target = num(t[0]?.total);
      const { rows: a } = await pool.query(
        `SELECT count(*) AS n
           FROM legacy_archive.webxl_gmaccount g
           JOIN legacy_archive.webxl_verify_gm v ON v._source_table = 'webxl_verify_gm' AND v.com_id = g.com_id
          WHERE g._source_table = 'webxl_gmaccount' AND v.renwal = '1' AND g.user_id = $1
            AND left(v.create_date, 10) BETWEEN $2 AND $3`,
        [legacyId, s, e],
      );
      achieved = num(a[0]?.n);
    }
  } else if (isService) {
    basis = "service";
    if (legacyId) {
      const { rows: t } = await pool.query(
        `SELECT count(*) AS n
           FROM legacy_archive.webxl_servicepool sp
           LEFT JOIN legacy_archive.webxl_gmaccount g ON g._source_table = 'webxl_gmaccount' AND g.com_id = sp.com_id
          WHERE sp._source_table = 'webxl_servicepool' AND sp.user_id = $1
            AND left(g."endData", 10) BETWEEN $2 AND $3`,
        [legacyId, s, e],
      );
      target = Math.round((num(t[0]?.n) * 60) / 100);
      const { rows: a } = await pool.query(
        `SELECT count(*) AS n FROM legacy_archive.webxl_verify_gm
          WHERE _source_table = 'webxl_verify_gm' AND renwal = '0' AND user_id = $1
            AND create_date BETWEEN $2 AND $3`,
        [legacyId, s, e],
      );
      achieved = num(a[0]?.n);
    }
  } else {
    // Projects of the user's department: old task_assign (all time, as the old page) + new-app tasks.
    if (legacyId) {
      const { rows: t } = await pool.query(
        `SELECT count(*) AS total,
                count(*) FILTER (WHERE lower(ta.stauts) = 'panding') AS pending,
                count(*) FILTER (WHERE ta.stauts = 'Stop') AS running,
                count(*) FILTER (WHERE ta.stauts = 'End') AS done
           FROM legacy_archive.webxl_task_assign ta
           JOIN legacy_archive.webxl_create_project cp ON cp._source_table = 'webxl_create_project' AND cp.pro_id = ta.pro_id
           JOIN legacy_archive.webxl_quotation_services qs ON qs._source_table = 'webxl_quotation_services' AND qs.name = cp.project
           JOIN legacy_archive.webxl_department d ON d._source_table = 'webxl_department' AND d.id = qs.dep_id
          WHERE ta._source_table = 'webxl_task_assign' AND ta.user_id = $1
            AND $2::text IS NOT NULL AND btrim(d.name, chr(9) || ' ') = $2`,
        [legacyId, department],
      );
      target += num(t[0]?.total);
      pending += num(t[0]?.pending);
      running += num(t[0]?.running);
      achieved += num(t[0]?.done);
    }
    const { rows: m } = await pool.query(
      `SELECT count(*) AS total,
              count(*) FILTER (WHERE status::text = 'ToDo') AS pending,
              count(*) FILTER (WHERE status::text IN ('InProgress', 'READY_FOR_QA', 'Blocked')) AS running,
              count(*) FILTER (WHERE status::text = 'Completed') AS done
         FROM drm.tasks
        WHERE assigned_to_user_id::text = $1 AND COALESCE(is_deleted, false) = false`,
      [employeeId],
    );
    target += num(m[0]?.total);
    pending += num(m[0]?.pending);
    running += num(m[0]?.running);
    achieved += num(m[0]?.done);
  }
  const achievedPct = target > 0 ? Math.round((achieved / target) * 100) : null;

  // ── Manager "Add Other Data" (this year's latest entry, old or new) ──
  const year = new Date().getFullYear();
  const { rows: manualRows } = await pool.query(
    `SELECT target_achievement, skills, disciplinary, feedback, created_at FROM (
        SELECT target_achievement::text, skills::text, disciplinary::text, feedback, created_at
          FROM drm.increment_performance_inputs
         WHERE employee_id = $1::uuid AND extract(year FROM created_at) = $3
        UNION ALL
        SELECT target_achievment, skills, disciplinary, feedback,
               CASE WHEN create_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN left(create_at, 10)::timestamp END
          FROM legacy_archive.webxl_increments
         WHERE _source_table = 'webxl_increments' AND $2::text IS NOT NULL AND user_id = $2
           AND left(create_at, 4) = $3::text
      ) x ORDER BY created_at DESC LIMIT 1`,
    [employeeId, legacyId, year],
  );
  const manual = manualRows[0] || null;

  const leaveMark = countMark(extraLeaves);
  const attendanceMark = lateMark(lateHours);
  const calcTaskMark = taskMark(achievedPct);
  const calcDisciplineMark = countMark(notices);
  const performanceMark = manualValue(manual?.target_achievement) ?? calcTaskMark;
  const skillsMark = manualValue(manual?.skills) ?? 0;
  const disciplinaryMark = manualValue(manual?.disciplinary) ?? calcDisciplineMark;
  const total = leaveMark + attendanceMark + performanceMark + skillsMark + disciplinaryMark;
  const percent = incrementPercent(total);

  let experienceYears: number | null = null;
  if (joinDate) {
    const j = new Date(joinDate);
    if (!isNaN(j.getTime())) experienceYears = Math.round(((Date.now() - j.getTime()) / (365.25 * 86_400_000)) * 10) / 10;
  }

  return {
    employee: {
      id: employeeId,
      name: user.fullName || user.name,
      designation: designation || user.designation || user.role,
      department: department || user.department,
      joinDate,
      basicSalary,
      experienceYears,
    },
    period: { startDate: s, endDate: e, months },
    inputs: {
      totalLeaves, allowedLeaves, extraLeaves,
      totalLateMin, allowedRelaxMin, incrementMin, lateHours,
      notices,
      basis, target, achieved, pending, running, achievedPct,
    },
    marks: {
      leaves: leaveMark,
      attendance: attendanceMark,
      performance: performanceMark,
      performanceIsManual: manualValue(manual?.target_achievement) !== null,
      skills: skillsMark,
      skillsIsSet: manualValue(manual?.skills) !== null,
      disciplinary: disciplinaryMark,
      disciplinaryIsManual: manualValue(manual?.disciplinary) !== null,
      total,
    },
    increment: { percent, amount: Math.round((percent * basicSalary) / 100) },
    feedback: manual?.feedback || null,
    manualSavedAt: manual?.created_at ? new Date(manual.created_at).toISOString() : null,
  };
}

export async function savePerformanceInputs(
  employeeId: string,
  createdBy: string,
  input: { targetAchievement?: any; skills?: any; disciplinary?: any; feedback?: any },
) {
  const clamp = (v: any) => {
    if (v === null || v === undefined || String(v).trim() === "") return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 20) throw new Error("Marks must be between 0 and 20");
    return n;
  };
  const { rows } = await pool.query(
    `INSERT INTO drm.increment_performance_inputs (employee_id, target_achievement, skills, disciplinary, feedback, created_by)
     VALUES ($1::uuid, $2, $3, $4, $5, $6::uuid) RETURNING id`,
    [
      employeeId,
      clamp(input.targetAchievement),
      clamp(input.skills),
      clamp(input.disciplinary),
      input.feedback ? String(input.feedback).slice(0, 2000) : null,
      createdBy,
    ],
  );
  return rows[0];
}
