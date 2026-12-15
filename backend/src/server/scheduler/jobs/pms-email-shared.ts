// Shared bits for the PMS (D&D / P&P) scheduled emails: read-only DB access, Pakistan-time
// formatting, and the D&D manager "Daily Report" free-time rule
// (routes/dd-team-daily-report-routes.ts, GET /api/dd-manager/team-daily-report?period=today).
import type { PoolClient } from "pg";
import { pool } from "../../db";
import { pktDate, pktMidnight } from "../cron";
import { sqlDepartmentFamilyIn } from "@shared/project-department-variants";

/** Runs fn inside a READ ONLY transaction with a 20 s statement timeout (repeatable = one snapshot for all statements). */
export async function readOnly<T>(fn: (c: PoolClient) => Promise<T>, repeatable = false): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(repeatable ? "BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ" : "BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = 20000");
    await client.query("SET LOCAL jit = off");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Today's PKT day and its [from, to) UTC instants. */
export function pktDay(now: Date) {
  const day = pktDate(now);
  const from = pktMidnight(day);
  const to = new Date(from.getTime() + 86_400_000);
  const pk = new Date(now.getTime() + 5 * 3_600_000);
  return { day, from, to, nowMin: pk.getUTCHours() * 60 + pk.getUTCMinutes() };
}

/** Departments of these emails: option value -> old DRM dep_id, short name, new-app family. */
export const PMS_DEPARTMENTS = {
  dd: { depId: "10", short: "D&D", family: "dnd" as const },
  pp: { depId: "9", short: "P&P", family: "product_posting" as const },
};
export const pickDepartment = (v: unknown) => PMS_DEPARTMENTS[v === "pp" ? "pp" : "dd"];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ymdParts = (ymd: string) => ymd.slice(0, 10).split("-");
/** 2026-12-04 -> 04 Dec 2026 */
export const fmtDayMon = (ymd: string) => { const [y, m, d] = ymdParts(ymd); return `${d} ${MONTHS[+m - 1]} ${y}`; };
/** 2026-12-04 -> 04-Dec-2026 */
export const fmtDayMonDash = (ymd: string) => { const [y, m, d] = ymdParts(ymd); return `${d}-${MONTHS[+m - 1]}-${y}`; };
/** 2026-12-04 -> December 04, 2026 */
export const fmtLong = (ymd: string) => { const [y, m, d] = ymdParts(ymd); return `${MONTHS_LONG[+m - 1]} ${d}, ${y}`; };
/** "2026-12-04[ 11:15[:00]]" -> "04-12-2026" (withTime: "04-12-2026 11:15 AM" when a time is present) */
export function fmtDmy(raw: string | null | undefined, withTime = false): string {
  const s = String(raw || "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(s);
  if (!m) return s;
  const date = `${m[3]}-${m[2]}-${m[1]}`;
  return withTime && m[4] ? `${date} ${ampm(`${m[4]}:${m[5]}`)}` : date;
}
/** "17:05" -> "05:05 PM" */
export function ampm(hhmm: string | null | undefined): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || ""));
  if (!m) return "";
  const h = +m[1];
  return `${String(h % 12 || 12).padStart(2, "0")}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}
/** minutes -> "hh:mm" (as the Daily Report screen) */
export const hhmm = (min: number) => {
  const m = Math.max(0, Math.round(min));
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
/** seconds -> "h:mm:ss" (old DRM timer format) */
export const hms = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
/** Old DRM duration "Nd hh:mm:ss" / "h:m[:s]" -> minutes (same parser as the Daily Report screen). */
export function durMinutes(v: string | null | undefined): number {
  const s = String(v || "").trim();
  let m = /^(\d+)d\s+(\d+):(\d+):(\d+)$/.exec(s);
  if (m) return +m[1] * 1440 + +m[2] * 60 + +m[3] + +m[4] / 60;
  m = /^(\d+):(\d+)(?::(\d+))?$/.exec(s);
  if (m) return +m[1] * 60 + +m[2] + (m[3] ? +m[3] / 60 : 0);
  return 0;
}

/** Old company name of a webxl_* com_id column. */
export const legacyCompanySql = (col: string) =>
  `(SELECT btrim(c.cname) FROM legacy_archive.webxl_company c
     WHERE c._source_table = 'webxl_company' AND c._legacy_pk = btrim(${col}) LIMIT 1)`;

export const SHIFT_START_MIN = 9 * 60;
export const WORK_MINUTES = 9 * 60 - 90;

export type DailyTask = {
  src: "legacy" | "new";
  taskId: string;
  userId: string;
  userName: string;
  email: string | null;
  comKey: string | null;
  company: string | null;
  project: string | null;
  taskName: string | null;
  detail: string | null;
  status: string;
  taskMin: number;
  remaining: string | null;
  /** legacy: raw totalTimespent; new: minutes logged (all time) */
  totalSpent: string | null;
  at: string;
};

/**
 * The tasks of the D&D manager "Daily Report" for today (same query as
 * GET /api/dd-manager/team-daily-report?period=today): old-DRM webxl_task_assign rows assigned
 * today on the department's projects + new-app tasks created today on the department's projects.
 */
export async function fetchTodayDepartmentTasks(c: PoolClient, depId: string, now: Date): Promise<DailyTask[]> {
  const { day, from } = pktDay(now);
  const family = depId === "9" ? "product_posting" : "dnd";
  const { rows } = await c.query(
    `WITH dep_svc AS MATERIALIZED (
       SELECT DISTINCT btrim(name) AS name FROM legacy_archive.webxl_quotation_services WHERE btrim(coalesce(dep_id, '')) = $1
     ),
     legacy AS (
       SELECT a._legacy_pk AS task_id, mli.modern_id AS user_id, btrim(cp.com_id) AS com_key,
              ${legacyCompanySql("cp.com_id")} AS company,
              btrim(cp.project) AS project, btrim(tl.name) AS task_name, nullif(btrim(tl.detail), '') AS detail,
              btrim(coalesce(a.stauts, '')) AS status,
              COALESCE(NULLIF(regexp_replace(coalesce(a.hours, ''), '[^0-9]', '', 'g'), '')::int, 0) * 60
                + COALESCE(NULLIF(regexp_replace(coalesce(a.min, ''), '[^0-9]', '', 'g'), '')::int, 0) AS task_min,
              a.timespent AS remaining, a."totalTimespent" AS total_spent, a.assign_date AS at
         FROM legacy_archive.webxl_task_assign a
         JOIN legacy_archive.webxl_create_project cp ON btrim(cp.pro_id) = btrim(a.pro_id)
         JOIN dep_svc sv ON sv.name = btrim(cp.project)
         LEFT JOIN legacy_archive.webxl_tasks_list tl ON tl._legacy_pk = btrim(a.task_id)
         JOIN migration_meta.migration_legacy_ids mli ON mli.entity_type = 'user' AND mli.legacy_id = btrim(a.user_id)
        WHERE left(coalesce(a.assign_date, ''), 10) >= $2
     ),
     modern AS (
       SELECT t.id::text AS task_id, t.assigned_to_user_id::text AS user_id, COALESCE(p.customer_id, inv.customer_id)::text AS com_key,
              COALESCE(cu.company_name, inv.company_name, p.name) AS company,
              COALESCE(NULLIF(inv.project_name, ''), p.name) AS project, t.title AS task_name,
              nullif(btrim(t.description), '') AS detail, t.status::text AS status,
              COALESCE(substring(coalesce(t.notes, '') from '"duration"\\s*:\\s*"?([0-9]+)')::int, 0) AS task_min,
              NULL::text AS remaining,
              (SELECT COALESCE(sum(x.duration_minutes), 0)::int FROM drm.task_time_logs x WHERE x.task_id = t.id)::text AS total_spent,
              t.created_at::text AS at
         FROM drm.tasks t
         JOIN drm.projects p ON p.id = t.project_id
         LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
         LEFT JOIN drm.customers cu ON cu.id = COALESCE(p.customer_id, inv.customer_id)
        WHERE coalesce(t.is_deleted, false) = false AND t.assigned_to_user_id IS NOT NULL
          AND t.created_at >= $3
          -- an old task moved into this app (legacy_task_reviews) was assigned in the old DRM, not today
          AND NOT EXISTS (SELECT 1 FROM drm.legacy_task_reviews r WHERE r.task_id = t.id)
          AND ${sqlDepartmentFamilyIn("p.department_type", family)}
     ),
     all_tasks AS (SELECT *, 'legacy' AS src FROM legacy UNION ALL SELECT *, 'new' AS src FROM modern)
     SELECT at2.*, COALESCE(nullif(btrim(u.full_name), ''), u.name, u.username) AS user_name, u.email
       FROM all_tasks at2
       LEFT JOIN drm.users u ON u.id::text = at2.user_id
      ORDER BY user_name, at2.at`,
    [depId, day, from],
  );
  return rows.map((r: any) => ({
    src: r.src, taskId: String(r.task_id), userId: String(r.user_id), userName: r.user_name || "Unknown",
    email: r.email || null, comKey: r.com_key, company: r.company, project: r.project, taskName: r.task_name,
    detail: r.detail, status: r.status || "", taskMin: Number(r.task_min) || 0, remaining: r.remaining,
    totalSpent: r.total_spent, at: r.at,
  }));
}

/**
 * Today's login time (PKT "HH:MM") per user: the earliest of the attendance check-in (as the
 * Daily Report screen uses; 00:00 placeholders ignored), the first login to this app
 * (drm.login_audit) and the old DRM login (legacy webxl_login, while the old DRM is in use).
 */
export async function fetchLoginTimes(c: PoolClient, userIds: string[], now: Date): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!userIds.length) return out;
  const { day, from, to } = pktDay(now);
  const { rows } = await c.query(
    `WITH u AS (SELECT unnest($1::uuid[]) AS id),
     att AS (
       SELECT a.user_id, min(to_char(a.check_in, 'HH24:MI')) AS t
         FROM drm.attendance a JOIN u ON u.id = a.user_id
        WHERE a.date >= $2::timestamp AND a.date < $2::timestamp + interval '1 day'
          AND a.check_in IS NOT NULL AND a.check_in::time <> '00:00' AND a.check_in::date = $2::date
        GROUP BY 1
     ),
     app AS (
       SELECT l.user_id, to_char(min(l.created_at) AT TIME ZONE 'Asia/Karachi', 'HH24:MI') AS t
         FROM drm.login_audit l JOIN u ON u.id = l.user_id
        WHERE l.event = 'login_success' AND l.created_at >= $3 AND l.created_at < $4
        GROUP BY 1
     ),
     old AS (
       SELECT mli.modern_id::uuid AS user_id, min(substr(btrim(w.last_login), 12, 5)) AS t
         FROM migration_meta.migration_legacy_ids mli
         JOIN u ON u.id::text = mli.modern_id
         JOIN legacy_archive.webxl_login w ON btrim(w.user_id) = mli.legacy_id
        WHERE mli.modern_table = 'users' AND mli.legacy_table = 'webxl_user'
          AND left(btrim(w.last_login), 10) = $2::text
        GROUP BY 1
     )
     SELECT u.id::text AS id, (SELECT min(x) FROM unnest(ARRAY[att.t, app.t, old.t]) x) AS t
       FROM u LEFT JOIN att ON att.user_id = u.id LEFT JOIN app ON app.user_id = u.id LEFT JOIN old ON old.user_id = u.id`,
    [userIds, day, from, to],
  );
  rows.forEach((r: any) => { if (r.t) out.set(r.id, r.t); });
  return out;
}

const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };

/**
 * Daily Report free-time rule: min(now - max(login, 09:00), 450) - time spent on today's tasks,
 * never negative; no login today = 0 worked minutes.
 */
export function freeMinutes(login: string | undefined, tasks: DailyTask[], nowMin: number): number {
  const loginMin = login ? Math.max(SHIFT_START_MIN, toMin(login)) : SHIFT_START_MIN;
  const worked = login ? Math.min(Math.max(0, nowMin - loginMin), WORK_MINUTES) : 0;
  const spent = tasks.reduce((s, t) => s + spentMinutes(t), 0);
  return Math.max(0, worked - spent);
}
export const spentMinutes = (t: DailyTask) => (t.src === "new" ? Number(t.totalSpent) || 0 : durMinutes(t.totalSpent));

export function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k)!.push(r); }
  return m;
}
