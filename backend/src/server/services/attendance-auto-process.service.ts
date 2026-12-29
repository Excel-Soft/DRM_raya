/**
 * Auto attendance processing (user decision 2026-12-29). Switched on for one month from
 * Raw Attendance → Process Attendance (drm.attendance_auto_process). Once a day after 01:00
 * Pakistan time the server processes, for each chosen office, the days not yet processed
 * (first run: from the 1st of the month) plus the 2 days before yesterday again, so late machine
 * pushes are picked up — up to yesterday. Each office run is a normal processing run (listed under
 * "Recent runs" and undoable). After the month's last day is processed the switch turns itself off.
 */
import { pool } from "../db";
import { ENGINE_OFFICES, pkToday, processAttendance, type EngineOffice } from "./attendance-engine.service";

const LOCK_KEY = 74312; // advisory lock: one auto run at a time
const CHECK_EVERY_MS = 10 * 60_000;
const RUN_AFTER_PK_HOUR = 1;

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
const monthEnd = (d: string) => addDays(`${addDays(monthStart(d), 32).slice(0, 7)}-01`, -1);
const pkHour = () => new Date(Date.now() + 5 * 3600_000).getUTCHours();

export type AutoProcessSetting = {
  month: string;
  enabled: boolean;
  offices: string[];
  enabledByName: string | null;
  enabledAt: string | null;
  disabledAt: string | null;
  disabledReason: string | null;
  lastRunDay: string | null;
  lastRunAt: string | null;
  lastResult: any;
};

export async function getAutoProcess(month = monthStart(pkToday())): Promise<AutoProcessSetting> {
  const { rows: [r] } = await pool.query(
    `SELECT to_char(a.month, 'YYYY-MM-DD') AS month, a.enabled, a.offices, a.enabled_at, a.disabled_at, a.disabled_reason,
            to_char(a.last_run_day, 'YYYY-MM-DD') AS last_run_day, a.last_run_at, a.last_result,
            coalesce(nullif(btrim(u.full_name), ''), u.name) AS enabled_by_name
       FROM drm.attendance_auto_process a LEFT JOIN drm.users u ON u.id = a.enabled_by
      WHERE a.month = $1::date`,
    [month],
  );
  return {
    month,
    enabled: !!r?.enabled,
    offices: r?.offices ?? ["Lahore", "Sialkot"],
    enabledByName: r?.enabled_by_name ?? null,
    enabledAt: r?.enabled_at ?? null,
    disabledAt: r?.disabled_at ?? null,
    disabledReason: r?.disabled_reason ?? null,
    lastRunDay: r?.last_run_day ?? null,
    lastRunAt: r?.last_run_at ?? null,
    lastResult: r?.last_result ?? null,
  };
}

export async function setAutoProcess(enabled: boolean, offices: string[], actorId: string): Promise<AutoProcessSetting> {
  const month = monthStart(pkToday());
  const valid = offices.filter((o) => (ENGINE_OFFICES as string[]).includes(o));
  if (enabled && valid.length === 0) throw new Error("Select at least one office.");
  await pool.query(
    `INSERT INTO drm.attendance_auto_process (month, offices, enabled, enabled_by, enabled_at, disabled_at, disabled_reason)
     VALUES ($1::date, $2::text[], $3, $4, now(), CASE WHEN $3 THEN NULL ELSE now() END, CASE WHEN $3 THEN NULL ELSE 'switched off' END)
     ON CONFLICT (month) DO UPDATE SET
       offices = CASE WHEN $3 THEN EXCLUDED.offices ELSE drm.attendance_auto_process.offices END,
       enabled = $3,
       enabled_by = CASE WHEN $3 THEN EXCLUDED.enabled_by ELSE drm.attendance_auto_process.enabled_by END,
       enabled_at = CASE WHEN $3 THEN now() ELSE drm.attendance_auto_process.enabled_at END,
       disabled_at = CASE WHEN $3 THEN NULL ELSE now() END,
       disabled_reason = CASE WHEN $3 THEN NULL ELSE 'switched off' END,
       updated_at = now()`,
    [month, valid.length ? valid : ["Lahore", "Sialkot"], enabled, actorId],
  );
  return getAutoProcess(month);
}

/** One pass: process every enabled month that has unprocessed days up to yesterday. */
export async function runAutoProcessOnce(opts: { force?: boolean } = {}): Promise<string[]> {
  const done: string[] = [];
  if (!opts.force && pkHour() < RUN_AFTER_PK_HOUR) return done;
  const client = await pool.connect();
  let locked = false;
  try {
    locked = (await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK_KEY])).rows[0].ok;
    if (!locked) return done;
    const yesterday = addDays(pkToday(), -1);
    const { rows } = await client.query(
      `SELECT id, to_char(month, 'YYYY-MM-DD') AS month, offices, enabled_by::text AS enabled_by,
              to_char(last_run_day, 'YYYY-MM-DD') AS last_run_day, last_run_at
         FROM drm.attendance_auto_process WHERE enabled ORDER BY month`,
    );
    for (const s of rows) {
      const mEnd = monthEnd(s.month);
      const to = yesterday < mEnd ? yesterday : mEnd;
      const ranToday = s.last_run_at && new Date(new Date(s.last_run_at).getTime() + 5 * 3600_000).toISOString().slice(0, 10) === pkToday();
      if (to < s.month || (ranToday && !opts.force)) continue; // once a day
      let from = s.last_run_day ? addDays(s.last_run_day < to ? s.last_run_day : to, -2) : s.month;
      if (from < s.month) from = s.month;
      const result: Record<string, any> = { from, to };
      for (const office of s.offices as EngineOffice[]) {
        try {
          const r = await processAttendance({ from, to, office, dryRun: false, actorId: s.enabled_by });
          result[office] = { runId: r.runId, rows: r.summary.rowsWritten ?? 0, months: r.monthsRecalculated };
        } catch (e: any) {
          console.error(`[attendance-auto] ${office} ${from}..${to}`, e?.message ?? e);
          result[office] = { error: String(e?.message ?? e).slice(0, 300) };
        }
      }
      const finished = to === mEnd;
      await client.query(
        `UPDATE drm.attendance_auto_process
            SET last_run_day = $2::date, last_run_at = now(), last_result = $3::jsonb, updated_at = now(),
                enabled = CASE WHEN $4 THEN false ELSE enabled END,
                disabled_at = CASE WHEN $4 THEN now() ELSE disabled_at END,
                disabled_reason = CASE WHEN $4 THEN 'month finished' ELSE disabled_reason END
          WHERE id = $1`,
        [s.id, to, JSON.stringify(result), finished],
      );
      done.push(`${s.month}: ${from}..${to}${finished ? " (month finished, switched off)" : ""}`);
    }
  } finally {
    if (locked) await client.query(`SELECT pg_advisory_unlock($1)`, [LOCK_KEY]).catch(() => undefined);
    client.release();
  }
  return done;
}

let timer: NodeJS.Timeout | null = null;
export function startAttendanceAutoProcess() {
  if (timer) return;
  const tick = () => {
    runAutoProcessOnce()
      .then((d) => d.length && console.log(`[attendance-auto] processed ${d.join("; ")}`))
      .catch((e) => console.error("[attendance-auto] failed:", e?.message ?? e));
  };
  setTimeout(tick, 90_000);
  timer = setInterval(tick, CHECK_EVERY_MS);
}
