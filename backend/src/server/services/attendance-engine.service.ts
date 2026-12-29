/**
 * Daily attendance processing (2026-12-28): machine punches → per-user daily attendance.
 *
 * Input per working day of an employee (same machine id = attendance_id, same office group):
 *   - punches  drm.attendance_raw_punches (att_timestamp is Pakistan wall clock stored as Europe/Berlin)
 *   - shift    drm.hr_shift_assignments → drm.hr_shifts (else users.shift_time_in/out, else 09:00–18:00)
 *   - holidays drm.hr_public_holidays; off days from the shift (Sunday = no row, like old DRM)
 *   - leaves   drm.leave_requests Approved (Full Day = absent "True" like old; Half Day −240, Short −120 min)
 *   - remote   drm.remote_applications Approved → Present 0:0
 *   - event    drm.event_adjustments Approved (manager + Accounts) → Present 0:0
 *   - meetings drm.meetings started that day: no check-out → shift end; started before arrival → arrival late stops at it
 *   - late-minute adjustments drm.late_minute_adjustments Approved → minutes taken off
 *   - drm.attendance_auto_present (CEO, Director, home staff who never punch) → Present 0:0 every working day
 * Late = minutes after shift start + grace, plus early leave before shift end (old DRM). Only one punch
 * (user decision 2026-12-29): the missing side stays empty and counts from the punch to the shift
 * boundary — no check-out = check-in → shift end, no check-in = shift start → check-out.
 * No machine (Gujranwala / Wazirabad, by branch or by the assigned shift's name) = present at shift times.
 *
 * Output: one drm.attendance row per profile per day in the old text format the Attendance Report
 * and the month totals already read ("branch=..; meeting=..; late_absent=H:M|True|<holiday>;
 * time_in=; time_out=; att_engine=<run>"), then drm.attendance_month / _history recalculated
 * (Salary Create reads those). Never touches old-DRM rows, manual edits (old_view_edit) or
 * months locked by a finalized salary run; re-running replaces only its own rows.
 */
import type { PoolClient } from "pg";
import { pool } from "../db";
import { ATT_ENGINE_MARKER, OLD_VIEW_EDIT_MARKER } from "../repositories/legacy-attendance.repository";
import { recalcOldMonth } from "./old-attendance-edit.service";

export type EngineOffice = "Lahore" | "Sialkot" | "Gujranwala" | "Wazirabad";
export const ENGINE_OFFICES: EngineOffice[] = ["Lahore", "Sialkot", "Gujranwala", "Wazirabad"];
const NO_MACHINE: EngineOffice[] = ["Gujranwala", "Wazirabad"];

const OFFICE_GROUP = (c: string) => `(CASE WHEN ${c} ~* 'sialkot' THEN 'Sialkot'
  WHEN ${c} ~* 'lahore|raya|gul[bp]|dha' THEN 'Lahore' WHEN ${c} ~* 'gujranwala' THEN 'Gujranwala'
  WHEN ${c} ~* 'wazirabad' THEN 'Wazirabad' ELSE '' END)`;

export type EngineDay = {
  attendanceId: string;
  name: string;
  date: string;
  shift: string;
  timeIn: string;
  timeOut: string;
  lateAbsent: string; // H:M | True | holiday name
  status: "Present" | "Late" | "Absent" | "Leave";
  lateMinutes: number;
  notes: string[]; // human reasons: "remote", "leave: Casual", "meeting", "adjusted −20", "missing check-out"
  profiles: number;
  result: "new" | "updated" | "kept (manual edit)" | "kept (old DRM)" | "locked (salary)" | "preview";
};

type Shift = { name: string; inM: number; outM: number; grace: number; countLate: boolean; countEarly: boolean; offDays: number[]; is24h: boolean };

const pad = (n: number) => String(n).padStart(2, "0");
const hm = (m: number) => `${pad(Math.floor((((m % 1440) + 1440) % 1440) / 60))}:${pad((((m % 1440) + 1440) % 1440) % 60)}`;
const toMin = (t: string | null | undefined) => {
  const m = String(t ?? "").match(/^(\d{1,2}):(\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const lateText = (m: number) => `${Math.floor(m / 60)}:${m % 60}`;

function days(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (d <= end) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
/** Minutes of `ts` ('YYYY-MM-DD HH:MM') relative to midnight of `day`. */
const relMin = (ts: string, day: string) => {
  const dayMs = Date.parse(`${day}T00:00:00Z`);
  const t = Date.parse(`${ts.slice(0, 10)}T${ts.slice(11, 16)}:00Z`);
  return Math.round((t - dayMs) / 60000);
};

export function pkToday(): string {
  return new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
}

export async function processAttendance(opts: {
  from: string;
  to: string;
  office: EngineOffice;
  dryRun: boolean;
  actorId: string;
}): Promise<{ runId: string | null; days: EngineDay[]; summary: Record<string, number>; monthsRecalculated: number }> {
  const { from, to, office, dryRun } = opts;
  const dates = days(from, to);
  const client = await pool.connect();
  try {
    await client.query("SET statement_timeout = '120s'");

    // ── employees of the office: one group per machine id; every active profile in it gets the row
    const emp = await client.query<{
      id: string; att: string; name: string; branch: string | null; is_child: boolean; legacy_id: string | null;
      sin: string | null; sout: string | null; auto: boolean;
    }>(
      `WITH cand AS (
         SELECT u.id,
                -- auto-present people without a machine id get their own group
                CASE WHEN nullif(btrim(u.attendance_id), '') IS NOT NULL AND btrim(u.attendance_id) NOT IN ('0', '-')
                     THEN btrim(u.attendance_id) ELSE 'u:' || u.id::text END AS att,
                (ap.user_id IS NOT NULL) AS auto,
                coalesce(nullif(btrim(u.full_name), ''), u.name) AS name, u.branch,
                (coalesce(u.full_name, u.name, '') ~ '\\(\\s*[A-Za-z]{1,3}\\s*\\)\\s*$') AS is_child,
                btrim(u.shift_time_in) AS sin, btrim(u.shift_time_out) AS sout
           FROM drm.users u
           LEFT JOIN drm.attendance_auto_present ap ON ap.user_id = u.id
          WHERE u.is_active
            AND ((nullif(btrim(u.attendance_id), '') IS NOT NULL AND btrim(u.attendance_id) NOT IN ('0', '-'))
                 OR ap.user_id IS NOT NULL)
            AND NOT ('deactive' = ANY(coalesce(u.roles, '{}')))
            AND NOT (string_to_array(lower(regexp_replace(coalesce(u.role_id, ''), '\\s', '', 'g')), ',') && ARRAY['54', 'deactive'])
       ), last_shift AS (
         SELECT DISTINCT ON (a.attendance_id) a.attendance_id, s.name
           FROM drm.hr_shift_assignments a JOIN drm.hr_shifts s ON s.id = a.shift_id
          WHERE a.effective_from <= $2::date
          ORDER BY a.attendance_id, a.effective_from DESC
       ), leg AS (
         SELECT DISTINCT ON (m.modern_id) m.modern_id, m.legacy_id
           FROM migration_meta.migration_legacy_ids m
          WHERE m.legacy_table = 'webxl_user' AND m.modern_id IN (SELECT id::text FROM cand)
       ), home AS (
         -- one office per machine id: the assigned shift's city, else the main (non-child) profile's branch;
         -- every profile with that id (child profiles in other branches too) gets the same day
         SELECT DISTINCT ON (c.att) c.att,
                coalesce(nullif(${OFFICE_GROUP("ls.name")}, ''), ${OFFICE_GROUP("c.branch")}) AS office
           FROM cand c LEFT JOIN last_shift ls ON ls.attendance_id = c.att
          ORDER BY c.att, c.is_child, (${OFFICE_GROUP("c.branch")} = ''), c.id
       )
       SELECT c.id::text, c.att, c.name, c.branch, c.is_child, leg.legacy_id, c.sin, c.sout, c.auto
         FROM cand c
         JOIN home h ON h.att = c.att
         LEFT JOIN leg ON leg.modern_id = c.id::text
        WHERE h.office = $1`,
      [office, to],
    );
    const groups = new Map<string, typeof emp.rows>();
    for (const r of emp.rows) {
      const g = groups.get(r.att) ?? [];
      g.push(r);
      groups.set(r.att, g);
    }
    const attIds = Array.from(groups.keys());
    const allUserIds = emp.rows.map((r) => r.id);
    if (!attIds.length) return { runId: null, days: [], summary: { employees: 0 }, monthsRecalculated: 0 };

    // ── shifts (assignment effective on each day)
    const asg = (await client.query(
      `SELECT a.attendance_id AS att, to_char(a.effective_from, 'YYYY-MM-DD') AS f, a.count_late_override AS ovr,
              s.name, to_char(s.time_in, 'HH24:MI') AS tin, to_char(s.time_out, 'HH24:MI') AS tout, s.grace_minutes,
              s.count_late, s.count_early_leave, s.off_days, s.is_24h
         FROM drm.hr_shift_assignments a JOIN drm.hr_shifts s ON s.id = a.shift_id
        WHERE a.attendance_id = ANY($1::text[]) AND a.effective_from <= $2::date
        ORDER BY a.attendance_id, a.effective_from DESC`,
      [attIds, to],
    )).rows;
    const shiftOf = (att: string, day: string, g: typeof emp.rows): Shift => {
      const a = asg.find((x) => x.att === att && x.f <= day);
      if (a) {
        return {
          name: a.name, inM: toMin(a.tin)!, outM: toMin(a.tout)!, grace: Number(a.grace_minutes) || 0,
          countLate: a.ovr === false ? false : !!a.count_late, countEarly: !!a.count_early_leave,
          offDays: (a.off_days as number[]) ?? [0], is24h: !!a.is_24h,
        };
      }
      const main = g.find((x) => !x.is_child) ?? g[0];
      const i = toMin(main.sin), o = toMin(main.sout);
      return { name: i != null && o != null ? "Profile timings" : "Default 09:00–18:00", inM: i ?? 540, outM: o ?? 1080,
        grace: 0, countLate: true, countEarly: true, offDays: [0], is24h: false };
    };

    // ── punches (with a day of margin for night shifts)
    const punches = NO_MACHINE.includes(office) ? [] : (await client.query<{ att: string; ts: string }>(
      `SELECT legacy_uid AS att, to_char(att_timestamp AT TIME ZONE 'Europe/Berlin', 'YYYY-MM-DD HH24:MI') AS ts
         FROM drm.attendance_raw_punches
        WHERE legacy_uid = ANY($1::text[]) AND ${OFFICE_GROUP("office")} = $2
          AND att_timestamp >= ($3::date - 1)::timestamp AT TIME ZONE 'Europe/Berlin'
          AND att_timestamp < ($4::date + 2)::timestamp AT TIME ZONE 'Europe/Berlin'
        ORDER BY att_timestamp`,
      [attIds, office, from, to],
    )).rows;
    const punchesByAtt = new Map<string, string[]>();
    for (const p of punches) {
      const l = punchesByAtt.get(p.att) ?? [];
      l.push(p.ts);
      punchesByAtt.set(p.att, l);
    }

    const holidays = new Map<string, string>(
      (await client.query(`SELECT to_char(holiday_date, 'YYYY-MM-DD') AS d, name FROM drm.hr_public_holidays
                            WHERE holiday_date BETWEEN $1 AND $2`, [from, to])).rows.map((r) => [r.d, r.name]),
    );
    const leaves = (await client.query(
      `SELECT user_id::text AS uid, from_date::date AS f, to_date::date AS t,
              to_char(from_date::date, 'YYYY-MM-DD') AS fs, to_char(to_date::date, 'YYYY-MM-DD') AS ts,
              coalesce(nullif(trim(duration), ''), 'Full Day') AS duration, leave_type
         FROM drm.leave_requests
        WHERE user_id = ANY($1::uuid[]) AND status = 'Approved'
          AND from_date::date <= $3::date AND to_date::date >= $2::date`,
      [allUserIds, from, to],
    )).rows;
    const remote = new Set<string>((await client.query(
      `SELECT user_id::text || '|' || to_char(work_date, 'YYYY-MM-DD') AS k FROM drm.remote_applications
        WHERE user_id = ANY($1::uuid[]) AND status = 'Approved' AND work_date BETWEEN $2 AND $3`,
      [allUserIds, from, to],
    )).rows.map((r) => r.k));
    // Event Adjustment (2026-12-29): approved event days count like remote (Present 0:0)
    const events = new Map<string, string>();
    for (const r of (await client.query(
      `SELECT user_id::text || '|' || to_char(work_date, 'YYYY-MM-DD') AS k, max(event_name) AS n
         FROM drm.event_adjustments
        WHERE user_id = ANY($1::uuid[]) AND status = 'Approved' AND work_date BETWEEN $2 AND $3 GROUP BY 1`,
      [allUserIds, from, to],
    )).rows) events.set(r.k, r.n);
    const adjust = new Map<string, number>();
    for (const r of (await client.query(
      `SELECT user_id::text || '|' || to_char(work_date, 'YYYY-MM-DD') AS k, sum(minutes)::int AS m
         FROM drm.late_minute_adjustments
        WHERE user_id = ANY($1::uuid[]) AND status = 'Approved' AND work_date BETWEEN $2 AND $3 GROUP BY 1`,
      [allUserIds, from, to],
    )).rows) adjust.set(r.k, r.m);
    const meetings = new Map<string, { start: string; end: string | null }>();
    for (const r of (await client.query(
      `SELECT user_id::text AS uid, to_char(start_time AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI') AS st,
              to_char(end_time AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI') AS en
         FROM drm.meetings
        WHERE user_id = ANY($1::uuid[]) AND start_time IS NOT NULL
          AND start_time >= ($2::date)::timestamp AT TIME ZONE 'Asia/Karachi'
          AND start_time < ($3::date + 1)::timestamp AT TIME ZONE 'Asia/Karachi'
        ORDER BY start_time`,
      [allUserIds, from, to],
    )).rows) {
      const k = `${r.uid}|${r.st.slice(0, 10)}`;
      const cur = meetings.get(k);
      if (!cur) meetings.set(k, { start: r.st, end: r.en });
      else if (r.en && (!cur.end || r.en > cur.end)) cur.end = r.en;
    }

    // existing rows: old DRM (legacy archive + copied rows), manual edits, own rows
    const legacyIds = emp.rows.map((r) => r.legacy_id).filter(Boolean) as string[];
    const oldDays = new Set<string>((await client.query(
      `SELECT user_id || '|' || date AS k FROM legacy_archive.webxl_attendance
        WHERE user_id = ANY($1::text[]) AND date BETWEEN $2 AND $3`,
      [legacyIds, from, to],
    )).rows.map((r) => r.k));
    const existing = (await client.query(
      `SELECT id::text, user_id::text AS uid, to_char(date, 'YYYY-MM-DD') AS d, coalesce(notes, '') AS notes
         FROM drm.attendance WHERE user_id = ANY($1::uuid[]) AND date >= $2::date AND date < $3::date + 1`,
      [allUserIds, from, to],
    )).rows;
    const exByKey = new Map<string, typeof existing>();
    for (const r of existing) {
      const k = `${r.uid}|${r.d}`;
      exByKey.set(k, [...(exByKey.get(k) ?? []), r]);
    }
    const lockedMonths = new Set<string>((await client.query(
      `SELECT ri.user_id::text || '|' || r.period_year || '-' || lpad(r.period_month::text, 2, '0') AS k
         FROM drm.salary_run_items ri JOIN drm.salary_runs r ON r.id = ri.run_id
        WHERE ri.user_id = ANY($1::uuid[]) AND r.status = ANY(ARRAY['FINALIZED', 'APPROVED', 'LOCKED'])`,
      [allUserIds],
    )).rows.map((r) => r.k));

    // ── compute
    const out: EngineDay[] = [];
    const writes: Array<{ uid: string; day: string; checkIn: string | null; checkOut: string | null; status: string;
      lateMinutes: number; notes: string; replaceIds: string[] }> = [];
    const branchOf = office;

    for (const [att, g] of Array.from(groups.entries())) {
      const main = g.find((x) => !x.is_child) ?? g[0];
      const ps = punchesByAtt.get(att) ?? [];
      for (const day of dates) {
        const sh = shiftOf(att, day, g);
        const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
        const night = !sh.is24h && sh.outM <= sh.inM;
        const startM = sh.inM, endM = night ? sh.outM + 1440 : sh.outM;
        // punches of this duty day
        const lo = night ? startM - 240 : -1, hi = night ? endM + 360 : 1440;
        const dayPunches = ps.filter((t) => {
          const m = relMin(t, day);
          return night ? m >= lo && m < hi : t.slice(0, 10) === day;
        }).map((t) => relMin(t, day));

        const uidsWithLeave = (pred: (l: any) => boolean) => leaves.find((l) => g.some((p) => p.id === l.uid) && l.fs <= day && l.ts >= day && pred(l));
        const fullLeave = uidsWithLeave((l) => /full/i.test(l.duration));
        const halfLeave = uidsWithLeave((l) => /half/i.test(l.duration));
        const shortLeave = uidsWithLeave((l) => /short/i.test(l.duration));
        const remoteDay = g.some((p) => remote.has(`${p.id}|${day}`));
        const eventName = g.map((p) => events.get(`${p.id}|${day}`)).find(Boolean);
        const isRemote = remoteDay || !!eventName; // away on approved work: Present 0:0
        const awayWhy = remoteDay ? "remote (approved)" : `event (approved): ${eventName}`;
        const adj = g.reduce((s, p) => s + (adjust.get(`${p.id}|${day}`) ?? 0), 0);
        const meet = g.map((p) => meetings.get(`${p.id}|${day}`)).find(Boolean);
        const holiday = holidays.get(day);
        const off = sh.offDays.includes(dow);
        const autoPresent = g.some((p) => p.auto);

        const reasons: string[] = [];
        let timeIn = "", timeOut = "", late = "0:0", status: EngineDay["status"] = "Present", lateMinutes = 0;
        let meetingFlag = "no";

        if (dayPunches.length === 0 && off && !isRemote) continue; // Sunday / off day: no row (old DRM)
        if (holiday && dayPunches.length === 0) {
          late = holiday; status = "Present"; timeIn = "09:00"; timeOut = "18:00"; reasons.push(`holiday: ${holiday}`);
        } else if (isRemote && dayPunches.length === 0) {
          timeIn = hm(startM); timeOut = hm(endM); reasons.push(awayWhy);
        } else if (autoPresent) {
          if (fullLeave && dayPunches.length === 0) { late = "True"; status = "Absent"; reasons.push(`leave: ${fullLeave.leave_type || "approved"}`); }
          else {
            timeIn = hm(dayPunches.length ? dayPunches[0] : startM);
            timeOut = hm(dayPunches.length > 1 ? dayPunches[dayPunches.length - 1] : endM);
            reasons.push("auto present (no punch needed)");
          }
        } else if (NO_MACHINE.includes(office)) {
          if (fullLeave) { late = "True"; status = "Absent"; reasons.push(`leave: ${fullLeave.leave_type || "approved"}`); }
          else { timeIn = hm(startM); timeOut = hm(endM); reasons.push("no machine — present at shift times"); }
        } else if (dayPunches.length === 0) {
          late = "True"; status = "Absent";
          reasons.push(fullLeave ? `leave: ${fullLeave.leave_type || "approved"}` : "no punch");
        } else {
          let first: number | null = dayPunches[0], last: number | null = dayPunches[dayPunches.length - 1];
          if (last - first < 30) {
            // one punch (or punches within 30 min): nearer the shift start = check-in, else check-out; the other side = shift time
            const p = first;
            if (Math.abs(p - startM) <= Math.abs(endM - p)) { last = null; reasons.push("no check-out punch (counted to shift end)"); }
            else { first = null; reasons.push("no check-in punch (counted from shift start)"); }
          }
          const missingIn = first == null, missingOut = last == null;
          let mins = 0;
          if (meet) {
            const ms = relMin(meet.start, day);
            const me = meet.end ? relMin(meet.end, day) : null;
            meetingFlag = "yes";
            reasons.push(`meeting ${hm(ms)}${me != null ? `–${hm(me)}` : ""}`);
            if (first == null || ms < first) first = Math.max(ms, Math.min(first ?? ms, startM)); // went to the meeting first
            if (me == null) last = Math.max(last ?? endM, endM); // meeting without check-out → shift end (old rule)
            else if (last == null || me > last) last = me;
          }
          if (!sh.is24h && sh.countLate) {
            if (first != null && first - startM > sh.grace) mins += first - startM - sh.grace;
            if (last != null && sh.countEarly && endM - last > 0) mins += endM - last;
            // missing punch: the whole span from the known punch to that shift boundary counts
            if (last == null && first != null) mins += Math.max(0, endM - Math.max(first, startM));
            if (first == null && last != null) mins += Math.max(0, Math.min(last, endM) - startM);
          }
          timeIn = first != null ? hm(first) : missingIn ? "" : hm(startM);
          timeOut = last != null ? hm(last) : missingOut ? "" : hm(endM);
          if (halfLeave) { mins = Math.max(0, mins - 240); reasons.push("half-day leave (−240)"); }
          if (shortLeave) { mins = Math.max(0, mins - 120); reasons.push("short leave (−120)"); }
          if (isRemote) { mins = 0; reasons.push(awayWhy); }
          if (adj > 0 && mins > 0) { reasons.push(`late adjusted −${Math.min(adj, mins)}`); mins = Math.max(0, mins - adj); }
          if (holiday) { reasons.push(`worked on ${holiday}`); mins = 0; }
          if (off) { reasons.push("worked on off day"); mins = 0; }
          lateMinutes = mins;
          late = lateText(mins);
          status = mins > 0 ? "Late" : "Present";
        }

        // per profile: skip old-DRM days, manual edits, locked months
        let result: EngineDay["result"] = dryRun ? "preview" : "new";
        let anyWrite = false;
        for (const p of g) {
          if (p.legacy_id && oldDays.has(`${p.legacy_id}|${day}`)) { result = "kept (old DRM)"; continue; }
          const ex = exByKey.get(`${p.id}|${day}`) ?? [];
          if (ex.some((r) => r.notes.includes(OLD_VIEW_EDIT_MARKER))) { result = "kept (manual edit)"; continue; }
          if (ex.some((r) => /(^|;\s*)branch=/.test(r.notes) && !r.notes.includes(ATT_ENGINE_MARKER))) { result = "kept (old DRM)"; continue; }
          if (lockedMonths.has(`${p.id}|${day.slice(0, 7)}`)) { result = "locked (salary)"; continue; }
          // own rows, the remote-approval row and the Excel-import row of the day are replaced
          const replaceIds = ex.filter((r) => r.notes.includes(ATT_ENGINE_MARKER) || /^\s*remote=yes\s*$/.test(r.notes)).map((r) => r.id);
          const foreign = ex.filter((r) => !replaceIds.includes(r.id));
          if (foreign.length) { result = "kept (manual edit)"; continue; }
          if (!dryRun && replaceIds.length) result = "updated";
          anyWrite = true;
          const noteParts = [
            `branch=${branchOf}`, `meeting=${meetingFlag}`, `late_absent=${late}`, `time_in=${timeIn}`, `time_out=${timeOut}`,
            ...(remoteDay ? ["remote=yes"] : []),
            ...(eventName ? ["event=yes"] : []),
            ...(reasons.length ? [`why=${reasons.join(", ").replace(/[;=]/g, " ")}`] : []),
            `${ATT_ENGINE_MARKER}=RUN`,
          ];
          writes.push({
            uid: p.id, day,
            checkIn: timeIn ? `${day} ${timeIn}` : null,
            checkOut: timeOut ? `${toMin(timeOut)! < toMin(timeIn || "00:00")! ? addDays(day, 1) : day} ${timeOut}` : null,
            status, lateMinutes, notes: noteParts.join("; "), replaceIds,
          });
        }
        if (dryRun && anyWrite) result = "preview";
        out.push({ attendanceId: att, name: main.name, date: day, shift: sh.name, timeIn, timeOut, lateAbsent: late,
          status, lateMinutes, notes: reasons, profiles: g.length, result });
      }
    }

    const summary: Record<string, number> = { employees: groups.size, days: out.length };
    for (const d of out) {
      summary[d.status] = (summary[d.status] ?? 0) + 1;
      summary[d.result] = (summary[d.result] ?? 0) + 1;
    }
    if (dryRun) return { runId: null, days: out, summary, monthsRecalculated: 0 };

    // ── write
    await client.query("BEGIN");
    const run = await client.query(
      `INSERT INTO drm.attendance_process_runs (date_from, date_to, office, actor_id, summary)
       VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id`,
      [from, to, office, opts.actorId || null, JSON.stringify(summary)],
    );
    const runId = String(run.rows[0].id);
    const replace = writes.flatMap((w) => w.replaceIds);
    if (replace.length) {
      await client.query(
        `INSERT INTO drm.attendance_process_backup (run_id, attendance_row)
         SELECT $1, to_jsonb(a) FROM drm.attendance a WHERE a.id = ANY($2::uuid[])`, [runId, replace]);
      await client.query(`DELETE FROM drm.attendance WHERE id = ANY($1::uuid[])`, [replace]);
    }
    for (let i = 0; i < writes.length; i += 500) {
      const chunk = writes.slice(i, i + 500);
      await client.query(
        `INSERT INTO drm.attendance (user_id, date, check_in, check_out, status, is_late, late_minutes, notes)
         SELECT x.uid::uuid, x.d::date, x.ci::timestamp, x.co::timestamp, x.st::drm.attendance_status,
                x.lm > 0, x.lm, replace(x.n, '${ATT_ENGINE_MARKER}=RUN', '${ATT_ENGINE_MARKER}=' || $2)
           FROM jsonb_to_recordset($1::jsonb) AS x(uid text, d text, ci text, co text, st text, lm int, n text)`,
        [JSON.stringify(chunk.map((w) => ({ uid: w.uid, d: w.day, ci: w.checkIn, co: w.checkOut, st: w.status, lm: w.lateMinutes, n: w.notes }))), runId],
      );
    }
    // month totals (Salary Create reads drm.attendance_month)
    const months = new Set<string>(writes.map((w) => `${w.uid}|${w.day.slice(0, 7)}`));
    for (const k of Array.from(months)) {
      const [uid, ym] = k.split("|");
      const legacyId = emp.rows.find((r) => r.id === uid)?.legacy_id ?? null;
      await recalcOldMonth(client, uid, legacyId, Number(ym.slice(0, 4)), Number(ym.slice(5, 7)));
    }
    await client.query(`UPDATE drm.attendance_process_runs SET rows_written = $2, months_recalculated = $3 WHERE id = $1`,
      [runId, writes.length, months.size]);
    await client.query("COMMIT");
    return { runId, days: out, summary: { ...summary, rowsWritten: writes.length }, monthsRecalculated: months.size };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Undo one run: delete its rows, restore the rows it replaced, recalc months. */
export async function undoAttendanceRun(runId: string): Promise<{ deleted: number; restored: number }> {
  const client: PoolClient = await pool.connect();
  try {
    await client.query("BEGIN");
    const del = await client.query(
      `DELETE FROM drm.attendance WHERE notes LIKE $1 AND notes NOT LIKE '%${OLD_VIEW_EDIT_MARKER}%'
       RETURNING user_id::text AS uid, to_char(date, 'YYYY-MM') AS ym`, [`%${ATT_ENGINE_MARKER}=${runId}%`]);
    const res = await client.query(
      `INSERT INTO drm.attendance SELECT (jsonb_populate_record(NULL::drm.attendance, b.attendance_row)).*
         FROM drm.attendance_process_backup b WHERE b.run_id = $1
       ON CONFLICT (id) DO NOTHING RETURNING user_id::text AS uid, to_char(date, 'YYYY-MM') AS ym`, [runId]);
    const months = new Set<string>([...del.rows, ...res.rows].map((r) => `${r.uid}|${r.ym}`));
    for (const k of Array.from(months)) {
      const [uid, ym] = k.split("|");
      const l = await client.query(`SELECT legacy_id FROM migration_meta.migration_legacy_ids
                                     WHERE legacy_table = 'webxl_user' AND modern_id = $1 LIMIT 1`, [uid]);
      await recalcOldMonth(client, uid, l.rows[0]?.legacy_id ?? null, Number(ym.slice(0, 4)), Number(ym.slice(5, 7)));
    }
    await client.query(`UPDATE drm.attendance_process_runs SET undone_at = now() WHERE id = $1`, [runId]);
    await client.query("COMMIT");
    return { deleted: del.rowCount ?? 0, restored: res.rowCount ?? 0 };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Re-run the engine for one person's day after a Remote / Late Minute approval, so the saved
 * attendance (every profile on the same machine id) and the month totals pick the approval up.
 * Only when that day was already processed by the engine (its row carries att_engine= and branch=);
 * days still owned by old DRM, or not processed yet, are left alone — a later run honours the approval.
 */
export async function reprocessDayAfterApproval(userId: string, day: string, actorId: string): Promise<string | null> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day >= pkToday()) return null;
  const r = await pool.query(
    `SELECT substring(a.notes from 'branch=([A-Za-z]+)') AS office
       FROM drm.attendance a
      WHERE a.date::date = $2::date
        AND a.notes LIKE '%' || $3 || '%'
        AND a.user_id IN (
          SELECT u2.id FROM drm.users u JOIN drm.users u2
            ON u2.id = u.id OR (coalesce(u.attendance_id, '0') NOT IN ('', '0') AND u2.attendance_id = u.attendance_id)
           WHERE u.id = $1)
      LIMIT 1`,
    [userId, day, ATT_ENGINE_MARKER],
  );
  const office = r.rows[0]?.office as EngineOffice | undefined;
  if (!office || !(["Lahore", "Sialkot", "Gujranwala", "Wazirabad"] as string[]).includes(office)) return null;
  const out = await processAttendance({ from: day, to: day, office, dryRun: false, actorId });
  return out.runId;
}

export type DayShift = {
  name: string; timeIn: string; timeOut: string; grace: number;
  countLate: boolean; countEarly: boolean; is24h: boolean; offDay: boolean; holiday: string | null;
};

/** The shift that applies to one person on one day — same choice as processAttendance (assignment on the
 *  machine id effective that day, else the main profile's own timings, else 09:00–18:00). */
export async function shiftForUserDay(userId: string, day: string): Promise<DayShift | null> {
  const u = (await pool.query(
    `SELECT btrim(u.attendance_id) AS att, btrim(u.shift_time_in) AS sin, btrim(u.shift_time_out) AS sout,
            (coalesce(u.full_name, u.name, '') ~ '\\(\\s*[A-Za-z]{1,3}\\s*\\)\\s*$') AS is_child
       FROM drm.users u WHERE u.id::text = $1`, [userId])).rows[0];
  if (!u) return null;
  const att = u.att && !["0", "-"].includes(u.att) ? u.att : null;
  const a = att ? (await pool.query(
    `SELECT s.name, to_char(s.time_in, 'HH24:MI') AS tin, to_char(s.time_out, 'HH24:MI') AS tout, s.grace_minutes,
            s.count_late, s.count_early_leave, s.off_days, s.is_24h, a.count_late_override AS ovr
       FROM drm.hr_shift_assignments a JOIN drm.hr_shifts s ON s.id = a.shift_id
      WHERE a.attendance_id = $1 AND a.effective_from <= $2::date
      ORDER BY a.effective_from DESC LIMIT 1`, [att, day])).rows[0] : null;
  // profile timings: the main (non-child) profile on the same machine id
  let sin = u.sin as string | null, sout = u.sout as string | null;
  if (!a && att && u.is_child) {
    const m = (await pool.query(
      `SELECT btrim(shift_time_in) AS sin, btrim(shift_time_out) AS sout FROM drm.users
        WHERE btrim(attendance_id) = $1 AND is_active
          AND NOT (coalesce(full_name, name, '') ~ '\\(\\s*[A-Za-z]{1,3}\\s*\\)\\s*$') LIMIT 1`, [att])).rows[0];
    if (m) { sin = m.sin; sout = m.sout; }
  }
  const hol = (await pool.query(
    `SELECT name FROM drm.hr_public_holidays WHERE holiday_date = $1::date LIMIT 1`, [day])).rows[0];
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  if (a) {
    return {
      name: a.name, timeIn: a.tin, timeOut: a.tout, grace: Number(a.grace_minutes) || 0,
      countLate: a.ovr === false ? false : !!a.count_late, countEarly: !!a.count_early_leave, is24h: !!a.is_24h,
      offDay: ((a.off_days as number[]) ?? [0]).includes(dow), holiday: hol?.name ?? null,
    };
  }
  const i = toMin(sin), o = toMin(sout);
  return {
    name: i != null && o != null ? "Profile timings" : "Default 09:00–18:00",
    timeIn: hm(i ?? 540), timeOut: hm(o ?? 1080), grace: 0, countLate: true, countEarly: true, is24h: false,
    offDay: dow === 0, holiday: hol?.name ?? null,
  };
}
