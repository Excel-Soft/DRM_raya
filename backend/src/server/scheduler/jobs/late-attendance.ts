// Replaces old DRM emails/attendance_notification.php (11:00 AM Mon-Sat): late notices to each
// late employee, plus the management summary and the per-branch reports.
//
// Data: the same rows the app's attendance screens show. The ZKTeco machine attendance is
// recorded in the old DRM and copied by the Old Data Import into drm.attendance (notes
// "branch=..; meeting=..; late_absent=H:M") and legacy_archive.webxl_attendance. The Late Coming
// page lists drm.attendance rows with is_late / late_checkin, and the Attendance page shows the
// old "late_absent" minutes (H:M), with in-app corrections ("old_view_edit" in the notes) taking
// precedence. drmRowOldText() (legacy-attendance.repository) turns a drm.attendance row into those
// same texts, so the minutes here are the minutes on screen.
//
// Late rule: late when the check-in (in-app correction first) is after the user's own shift start
// (drm.users.shift_time_in, e.g. 09:10 -> 09:11 is 1 minute late). The old PHP fixed rule (09:11,
// or 10:11 for a hard-coded list of Lahore names) is replaced by that per-user shift. The old
// "late_absent" H:M is not used: it also counts early-leave minutes.
// Deactivated users (is_active = false, or role 54 "deactivated") are left out.
import { pool } from "../../db";
import { drmRowOldText, OLD_VIEW_EDIT_MARKER } from "../../repositories/legacy-attendance.repository";
import { pktDate } from "../cron";
import type { JobBuildResult } from "../job-types";
import { catalogJob } from "./old-email-catalog";

export type LateEmployee = {
  userId: string;
  name: string;
  email: string;
  validEmail: boolean;
  branch: string;
  checkIn: string; // "09:34 AM"
  minutesLate: number;
  expectedTime: string; // "9:10 AM"
  shift: string; // "09:10"
  hasSpecialThreshold: boolean;
  source: "DRM System" | "Thumbprint Machine";
};

const EMAIL_RE = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
export const isValidEmail = (e: string) => EMAIL_RE.test(String(e || "").trim());

/** "9:10" / "09:10:00" -> minutes since midnight, or null. */
function hmToMinutes(v: string | null | undefined): number | null {
  const m = String(v ?? "").trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]);
  return h < 24 && mi < 60 ? h * 60 + mi : null;
}
const pad = (n: number) => String(n).padStart(2, "0");
/** date("h:i A") */
const fmtHi = (min: number) => `${pad(Math.floor(min / 60) % 12 || 12)}:${pad(min % 60)} ${min < 720 ? "AM" : "PM"}`;
/** date("g:i A") */
const fmtGi = (min: number) => `${Math.floor(min / 60) % 12 || 12}:${pad(min % 60)} ${min < 720 ? "AM" : "PM"}`;

/** Late employees of one PKT day (YYYY-MM-DD), read-only. */
export async function loadLateEmployees(day: string, asOfMin?: number): Promise<{ late: LateEmployee[]; checked: number; defaultShift: string }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = 20000");
    const users = (await client.query<{ id: string; name: string; email: string | null; branch: string | null; shift: string | null }>(
      `SELECT u.id::text, coalesce(nullif(trim(u.full_name), ''), nullif(trim(u.name), ''), u.email) AS name,
              trim(u.email) AS email, nullif(trim(u.branch), '') AS branch, nullif(trim(u.shift_time_in), '') AS shift
         FROM drm.users u
        WHERE coalesce(u.is_active, true)
          AND NOT (string_to_array(lower(regexp_replace(coalesce(u.role_id, ''), '\\s', '', 'g')), ',') && ARRAY['54', 'deactive'])`,
    )).rows;
    const ids = users.map((u) => u.id);
    const rows = ids.length
      ? (await client.query<{
          user_id: string; status: string; is_late: boolean; late_checkin: boolean; late_minutes: number;
          notes: string | null; check_in_hm: string | null; check_out_hm: string | null;
        }>(
          // one row per user: an in-app correction first, then the latest update
          `SELECT DISTINCT ON (a.user_id) a.user_id::text, a.status::text AS status, a.is_late, a.late_checkin,
                  a.late_minutes, a.notes, to_char(a.check_in, 'HH24:MI') AS check_in_hm,
                  to_char(a.check_out, 'HH24:MI') AS check_out_hm
             FROM drm.attendance a
            WHERE a.user_id = ANY($1::uuid[]) AND a.date >= $2::date AND a.date < $2::date + 1
            ORDER BY a.user_id, (coalesce(a.notes, '') LIKE '%' || $3 || '%') DESC, a.updated_at DESC`,
          [ids, day, OLD_VIEW_EDIT_MARKER],
        )).rows
      : [];
    await client.query("COMMIT");

    // Default shift = the most common shift start (09:10 today); anyone else has a "special" threshold.
    const freq = new Map<number, number>();
    users.forEach((u) => { const m = hmToMinutes(u.shift); if (m != null) freq.set(m, (freq.get(m) || 0) + 1); });
    let defaultMin = 9 * 60 + 10;
    let best = 0;
    freq.forEach((n, m) => { if (n > best) { best = n; defaultMin = m; } });

    const byId = new Map(users.map((u) => [u.id, u]));
    const late: LateEmployee[] = [];
    for (const r of rows) {
      const u = byId.get(r.user_id);
      if (!u) continue;
      if (r.status === "Absent" || r.status === "Leave") continue;
      const text = drmRowOldText(r);
      const inMin = hmToMinutes(text.timeIn) ?? hmToMinutes(r.check_in_hm);
      if (inMin == null) continue; // no check-in: absent, not late
      const shiftMin = hmToMinutes(u.shift) ?? defaultMin;
      // Report time (11:00): afternoon / evening / night shifts have not started yet, and a
      // check-in after the report time cannot be in this report.
      if (asOfMin != null && (shiftMin >= asOfMin || inMin > asOfMin)) continue;
      // Late = check-in after the user's shift start. The old DRM's late_absent (H:M) is NOT used:
      // it also adds early-leave minutes (e.g. in 09:08, out 14:57 -> "2:18"), so it is not "late".
      const minutes = Math.max(0, inMin - shiftMin);
      if (minutes <= 0) continue;
      // Rows copied from the old DRM ("branch=" notes) or imported from the machine's Excel
      // ("importSource" JSON) come from the thumbprint machine; anything else was entered in this app.
      const notes = String(r.notes ?? "");
      const source: LateEmployee["source"] =
        /(^|;\s*)branch=/.test(notes) || /"importSource"/.test(notes) ? "Thumbprint Machine" : "DRM System";
      late.push({
        userId: u.id,
        name: u.name,
        email: u.email || "",
        validEmail: isValidEmail(u.email || ""),
        branch: u.branch || "Unknown Branch",
        checkIn: fmtHi(inMin),
        minutesLate: minutes,
        expectedTime: fmtGi(shiftMin),
        shift: `${pad(Math.floor(shiftMin / 60))}:${pad(shiftMin % 60)}`,
        hasSpecialThreshold: shiftMin !== defaultMin,
        source,
      });
    }
    late.sort((a, b) => b.minutesLate - a.minutesLate || a.name.localeCompare(b.name));
    return { late, checked: rows.length, defaultShift: fmtGi(defaultMin) };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Minutes since midnight in Pakistan time. */
function pktMinutes(now: Date): number {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(now).reduce((o, x) => ({ ...o, [x.type]: x.value }), {} as Record<string, string>);
  return Number(p.hour) * 60 + Number(p.minute);
}

export const lateAttendanceEmployeeJob = catalogJob("late_attendance_employee", async ({ now }): Promise<JobBuildResult> => {
  const day = pktDate(now);
  const { late, checked } = await loadLateEmployees(day, pktMinutes(now));
  const withEmail = late.filter((e) => e.validEmail);
  const noEmail = late.length - withEmail.length;
  const messages = withEmail.map((e) => ({
    to: [e.email],
    name: e.name,
    data: {
      employee: { name: e.name },
      attendance: { checkIn: e.checkIn, minutesLate: e.minutesLate, expectedTime: e.expectedTime, source: e.source },
    },
  }));
  return {
    messages,
    summary: `${day}: ${checked} attendance rows, ${late.length} late, ${messages.length} notices${noEmail ? `, ${noEmail} without a valid email` : ""}`,
    skipReason: late.length === 0
      ? `No late employees on ${day}${checked === 0 ? " (no attendance imported yet for today)" : ""}`
      : messages.length === 0 ? `${late.length} late employee(s) on ${day}, none with a valid email` : undefined,
  };
});

const BRANCHES = ["All", "Lahore", "Sialkot"];

export const lateAttendanceSummaryJob = catalogJob("late_attendance_summary", async ({ options, now }): Promise<JobBuildResult> => {
  const branch = BRANCHES.includes(options.branch) ? options.branch : "All";
  const day = pktDate(now);
  const { late: all, checked } = await loadLateEmployees(day, pktMinutes(now));
  const late = branch === "All" ? all : all.filter((e) => e.branch.toLowerCase().startsWith(branch.toLowerCase()));

  const groups = new Map<string, LateEmployee[]>();
  late.forEach((e) => groups.set(e.branch, [...(groups.get(e.branch) ?? []), e]));
  const branches = Array.from(groups.keys()).sort((a, b) => a.localeCompare(b)).map((name) => {
    const list = groups.get(name)!; // already sorted by minutes late desc
    return {
      name,
      count: list.length,
      employees: list.map((e) => ({
        name: e.name,
        email: e.email,
        checkIn: e.checkIn,
        minutesLate: e.minutesLate,
        isSevere: e.minutesLate > 30,
        isModerate: e.minutesLate > 15 && e.minutesLate <= 30,
        hasSpecialThreshold: e.hasSpecialThreshold,
        expectedTime: e.expectedTime,
        source: e.source,
      })),
    };
  });
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(now).reduce((o, p) => ({ ...o, [p.type]: p.value }), {} as Record<string, string>);
  const data = {
    report: {
      date: day,
      branch: branch === "All" ? "" : branch,
      generatedAt: `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`,
    },
    totals: { late: late.length },
    branches,
  };
  return {
    messages: [{ data }],
    summary: `${day} ${branch}: ${late.length} late in ${branches.length} branch group(s) (${checked} attendance rows)`,
    skipReason: late.length === 0
      ? `No late employees${branch === "All" ? "" : ` in ${branch}`} on ${day}${checked === 0 ? " (no attendance imported yet for today)" : ""}`
      : undefined,
  };
});
