/**
 * Admin / HOD "Follow-Up Meeting Report" — port of old DRM sale_meeting_report.php
 * (+ MeetingController getMeetings and the func.php activity helpers).
 *
 * Meetings table
 *   Old webxl_hod_meeting rows (migrated only into legacy_archive, never into
 *   drm.meetings — drm.meetings holds visit meetings, a different thing) plus the
 *   new app's "Team Meeting" rows (drm.meetings, started from the manager
 *   dashboards' Daily Team Meeting card). Ids are "L:<legacy id>" / "N:<uuid>".
 *   Admin / Super Admin / Super HOD / HOD see every meeting; anyone else sees the
 *   meetings they held. Dep.Comment: old page only for Usman Anwar Mirza (legacy
 *   54427, sales manager) — kept, plus admin. HOD Comment: HOD / Super HOD.
 *   Comments on old rows are stored in drm.legacy_hod_meeting_comments (the
 *   archive stays read-only).
 *
 * Activities table (old page, per Sales Manager then their agents)
 *   managers  webxl_user roleId = 2   (MySQL: leading number of '2,25…'),
 *             ordered by team size desc, branch desc
 *   agents    webxl_user roleId = 25 under that manager
 *   columns   role-25 day targets in the old method order
 *   cell      (achieved) pct% default-minutes; achieved = Σ webxl_day_book.followup,
 *             default = achieved × (int) attribute time
 *   TT-Time   Σ webxl_follow_up_services.talk_time;  D-Time = Σ default minutes of
 *             methods that had talk time; Spent = TT + D; Free = max(0, 480 − Spent)
 *   A- / B+   distinct companies of that grade followed up by the user
 *   M-Time    meeting minutes (end or now − start) + comments of the latest meeting
 *   Total row old formula: team target = per-person target × number of managers.
 */
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { normalizeRole } from "../utils/role-utils";

const SEE_ALL_ROLES = new Set(["admin", "super_admin", "super_hod", "hod"]);
const HOD_COMMENT_ROLES = new Set(["hod", "super_hod"]);
const DEP_COMMENT_LEGACY_USER = "54427";
const METHOD_ORDER = ["Mobile", "Whatsapp", "WH-Call", "In-meeting", "Out-meeting", "E-mail", "Appointment", "Seminar", "OL-Meeting"];

const T = (col: string) =>
  `(CASE WHEN ${col}::text ~ '^\\d{4}-\\d{2}-\\d{2}' AND ${col}::text NOT LIKE '0000%' THEN substr(${col}::text, 1, 19)::timestamp END)`;
const LEAD = (col: string) => `(regexp_match(btrim(coalesce(${col}::text, '')), '^\\d+'))[1]`;

let ensuring: Promise<void> | null = null;
function ensureTables(): Promise<void> {
  if (!ensuring) {
    ensuring = (async () => {
      await pool.query(`alter table drm.meetings add column if not exists dept_comment text`);
      await pool.query(`alter table drm.meetings add column if not exists hod_comment text`);
      await pool.query(`
        create table if not exists drm.legacy_hod_meeting_comments (
          legacy_id text primary key,
          sc_comment text, sc_by uuid, sc_at timestamptz,
          hod_comment text, hod_by uuid, hod_at timestamptz
        )`);
    })().catch((err) => { ensuring = null; throw err; });
  }
  return ensuring;
}

function role(req: Request) {
  return normalizeRole((req.user as any)?.activeRoleId || (req.user as any)?.roleId);
}
function reportTitle(r: string) {
  if (r === "hod" || r === "super_hod") return "HOD Meetings Report";
  if (r === "sales_manager") return "Sales Manager Meetings Report";
  if (r === "admin" || r === "super_admin") return "Admin Meetings Report";
  return "Department Meetings Report";
}
async function canDepComment(req: Request) {
  const r = role(req);
  if (r === "admin" || r === "super_admin") return true;
  if (r !== "sales_manager") return false;
  const { rows } = await pool.query(
    `select 1 from migration_meta.migration_legacy_ids
      where entity_type = 'user' and legacy_table = 'webxl_user' and legacy_id = $1 and modern_id = $2`,
    [DEP_COMMENT_LEGACY_USER, String((req.user as any).userId)]);
  return rows.length > 0;
}

function parseRange(req: Request, res: Response) {
  const s = String(req.query.startDate ?? "");
  const e = String(req.query.endDate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !/^\d{4}-\d{2}-\d{2}$/.test(e) || s > e) {
    res.status(400).json({ success: false, message: "Select a valid start and end date" });
    return null;
  }
  return { start: s, end: e };
}

// Old + new meetings in one shape. $1/$2 = date range.
const MEETINGS_SQL = `
  SELECT 'L:' || h.id::text AS id,
         ${T("h.create_date")} AS create_date,
         su.name AS sale_person, mu.name AS manager,
         sm.modern_id AS manager_modern_id,
         h.meeting_type, h.detail,
         ${T("h.start_time")} AS start_time, ${T("h.end_time")} AS end_time,
         (btrim(coalesce(h.status, '')) = '1') AS complete,
         coalesce(nullif(o.sc_comment, ''), nullif(h.sc_comment, '')) AS dep_comment,
         coalesce(nullif(o.hod_comment, ''), nullif(h.hod_comment, '')) AS hod_comment
    FROM legacy_archive.webxl_hod_meeting h
    LEFT JOIN legacy_archive.webxl_user su ON su.user_id::text = h.user_id::text
    LEFT JOIN legacy_archive.webxl_user mu ON mu.user_id::text = h.meeting_by::text
    LEFT JOIN migration_meta.migration_legacy_ids sm
           ON sm.entity_type = 'user' AND sm.legacy_table = 'webxl_user' AND sm.legacy_id = h.meeting_by::text
    LEFT JOIN drm.legacy_hod_meeting_comments o ON o.legacy_id = h.id::text
   WHERE ${T("h.create_date")}::date BETWEEN $1::date AND $2::date
  UNION ALL
  SELECT 'N:' || m.id::text,
         (m.created_at AT TIME ZONE 'Asia/Karachi'),
         coalesce(nullif(su.full_name, ''), su.name, m.person_name), coalesce(nullif(mu.full_name, ''), mu.name),
         m.created_by::text,
         m.meeting_type, NULL::text,
         (m.start_time AT TIME ZONE 'Asia/Karachi'), (m.end_time AT TIME ZONE 'Asia/Karachi'),
         (m.status::text = 'ended'),
         m.dept_comment, m.hod_comment
    FROM drm.meetings m
    LEFT JOIN drm.users su ON su.id = m.user_id
    LEFT JOIN drm.users mu ON mu.id = m.created_by
   WHERE m.meeting_type = 'Team Meeting'
     AND (m.created_at AT TIME ZONE 'Asia/Karachi')::date BETWEEN $1::date AND $2::date`;

const fmt = (d: Date | null) => {
  if (!d) return null;
  const x = new Date(d);
  if (Number.isNaN(x.getTime())) return null;
  const p = (n: number) => String(n).padStart(2, "0");
  // values are already Pakistan wall-clock timestamps (no zone)
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())} ${p(x.getHours())}:${p(x.getMinutes())}:${p(x.getSeconds())}`;
};

export function registerHodMeetingReportRoutes(app: Express) {
  // ─── Meetings table ─────────────────────────────────────────────────────
  app.get("/api/reports/hod-meeting/meetings", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ success: false, message: "Unauthorized" });
      await ensureTables();
      const range = parseRange(req, res);
      if (!range) return;
      const r = role(req);
      const search = String(req.query.search ?? "").trim();
      const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);
      const limit = [10, 20, 50, 100].includes(Number(req.query.limit)) ? Number(req.query.limit) : 20;

      const params: any[] = [range.start, range.end];
      const where: string[] = [];
      if (!SEE_ALL_ROLES.has(r)) {
        params.push(String((req.user as any).userId));
        where.push(`x.manager_modern_id = $${params.length}`);
      }
      if (search) {
        params.push(`%${search}%`);
        const p = `$${params.length}`;
        where.push(`(x.sale_person ILIKE ${p} OR x.manager ILIKE ${p} OR x.meeting_type ILIKE ${p} OR x.detail ILIKE ${p})`);
      }
      const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

      const [countRes, dataRes, depAllowed] = await Promise.all([
        pool.query(`SELECT count(*)::int AS n FROM (${MEETINGS_SQL}) x ${whereSql}`, params),
        pool.query(
          `SELECT * FROM (${MEETINGS_SQL}) x ${whereSql}
            ORDER BY x.create_date DESC NULLS LAST
            LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
          [...params, limit, (page - 1) * limit]),
        canDepComment(req),
      ]);

      res.json({
        success: true,
        title: reportTitle(r),
        canDeptComment: depAllowed,
        canHodComment: HOD_COMMENT_ROLES.has(r),
        total: Number(countRes.rows[0]?.n ?? 0),
        page,
        limit,
        rows: dataRes.rows.map((m: any, i: number) => {
          const st = m.start_time ? new Date(m.start_time) : null;
          const en = m.end_time ? new Date(m.end_time) : null;
          return {
            no: (page - 1) * limit + i + 1,
            id: m.id,
            createDate: fmt(m.create_date),
            salePerson: m.sale_person ?? "-",
            manager: m.manager ?? "-",
            type: m.meeting_type ?? "-",
            detail: m.detail ?? "",
            durationSeconds: st && en ? Math.max(0, Math.round((en.getTime() - st.getTime()) / 1000)) : null,
            status: m.complete ? "Complete" : "In Progress",
            start: fmt(m.start_time),
            end: fmt(m.end_time),
            deptComment: m.dep_comment ?? null,
            hodComment: m.hod_comment ?? null,
          };
        }),
      });
    } catch (error) {
      console.error("Error building meeting report", error);
      res.status(500).json({ success: false, message: "Failed to load the meeting report" });
    }
  });

  const saveComment = (kind: "dept" | "hod") => async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ success: false, message: "Unauthorized" });
      await ensureTables();
      const allowed = kind === "hod" ? HOD_COMMENT_ROLES.has(role(req)) : await canDepComment(req);
      if (!allowed) {
        return res.status(403).json({ success: false, message: kind === "hod" ? "Only HOD can add comment" : "You cannot add a department comment" });
      }
      const comment = String(req.body?.comment ?? "").trim();
      if (!comment) return res.status(400).json({ success: false, message: "Please enter comment" });
      const id = String(req.params.id ?? "");
      const userId = String((req.user as any).userId);

      if (id.startsWith("L:")) {
        const legacyId = id.slice(2);
        const exists = await pool.query(`select 1 from legacy_archive.webxl_hod_meeting where id::text = $1`, [legacyId]);
        if (!exists.rowCount) return res.status(404).json({ success: false, message: "Meeting not found" });
        const sql = kind === "hod"
          ? `insert into drm.legacy_hod_meeting_comments (legacy_id, hod_comment, hod_by, hod_at) values ($1, $2, $3::uuid, now())
             on conflict (legacy_id) do update set hod_comment = excluded.hod_comment, hod_by = excluded.hod_by, hod_at = now()`
          : `insert into drm.legacy_hod_meeting_comments (legacy_id, sc_comment, sc_by, sc_at) values ($1, $2, $3::uuid, now())
             on conflict (legacy_id) do update set sc_comment = excluded.sc_comment, sc_by = excluded.sc_by, sc_at = now()`;
        await pool.query(sql, [legacyId, comment, userId]);
      } else if (id.startsWith("N:")) {
        const col = kind === "hod" ? "hod_comment" : "dept_comment";
        const r = await pool.query(`update drm.meetings set ${col} = $2, updated_at = now() where id::text = $1 returning id`, [id.slice(2), comment]);
        if (!r.rowCount) return res.status(404).json({ success: false, message: "Meeting not found" });
      } else {
        return res.status(400).json({ success: false, message: "Unknown meeting" });
      }
      res.json({ success: true });
    } catch (error) {
      console.error(`Error saving ${kind} comment (meeting)`, error);
      res.status(500).json({ success: false, message: "Failed to save comment" });
    }
  };
  app.post("/api/reports/hod-meeting/:id/dept-comment", saveComment("dept"));
  app.post("/api/reports/hod-meeting/:id/hod-comment", saveComment("hod"));

  // ─── Activities (Sales Manager → agents) ────────────────────────────────
  app.get("/api/reports/hod-meeting/activities", async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ success: false, message: "Unauthorized" });
      await ensureTables();
      const range = parseRange(req, res);
      if (!range) return;

      // Columns: role-25 day targets, old method order; attribute time = first row, int-cast like PHP.
      const [targetsRes, timesRes, managersRes] = await Promise.all([
        pool.query(`SELECT btrim(method) AS method, target FROM legacy_archive.webxl_day_target WHERE btrim(role::text) = '25'`),
        pool.query(
          `SELECT DISTINCT ON (btrim(name)) btrim(name) AS name, time FROM legacy_archive.webxl_attribute
            WHERE "refId"::text = '8' ORDER BY btrim(name), nullif(regexp_replace(id::text, '[^0-9]', '', 'g'), '')::bigint`),
        pool.query(
          `SELECT u.user_id::text AS id, u.name,
                  (SELECT count(*) FROM legacy_archive.webxl_user s WHERE btrim(s."underWork"::text) = u.user_id::text) AS team
             FROM legacy_archive.webxl_user u
            WHERE ${LEAD('u."roleId"')} = '2'
            ORDER BY team DESC, u.branch DESC NULLS LAST`),
      ]);
      const targetOf = new Map(targetsRes.rows.map((r: any) => [String(r.method), parseInt(String(r.target ?? "0"), 10) || 0]));
      const timeOf = new Map(timesRes.rows.map((r: any) => [String(r.name), parseInt(String(r.time ?? "0"), 10) || 0]));
      let columns = METHOD_ORDER.filter((m) => targetOf.has(m)).map((m) => ({ method: m, target: targetOf.get(m) ?? 0 }));
      if (!columns.length) columns = METHOD_ORDER.map((m) => ({ method: m, target: 0 }));

      const managers = managersRes.rows as any[];
      const agentsRes = managers.length
        ? await pool.query(
            `SELECT u.user_id::text AS id, u.name, btrim(u."underWork"::text) AS mgr
               FROM legacy_archive.webxl_user u
              WHERE ${LEAD('u."roleId"')} = '25' AND btrim(u."underWork"::text) = ANY($1::text[])
              ORDER BY nullif(regexp_replace(u.user_id::text, '[^0-9]', '', 'g'), '')::bigint`,
            [managers.map((m) => m.id)])
        : { rows: [] as any[] };
      const ids = [...managers.map((m) => m.id), ...(agentsRes.rows as any[]).map((a) => a.id)];
      const methods = columns.map((c) => c.method);
      const args = [range.start, range.end, ids];

      const [dayBook, talk, grades, meetLegacy, meetNew] = await Promise.all([
        pool.query(
          `SELECT user_id::text AS uid, btrim(method) AS method,
                  sum(coalesce(nullif(regexp_replace(coalesce(followup::text, ''), '[^0-9]', '', 'g'), '')::int, 0))::int AS n
             FROM legacy_archive.webxl_day_book
            WHERE user_id::text = ANY($3::text[]) AND btrim(method) = ANY($4::text[])
              AND date::date BETWEEN $1::date AND $2::date
            GROUP BY 1, 2`, [...args, methods]),
        pool.query(
          `SELECT added_by::text AS uid, btrim(coalesce(method, '')) AS method,
                  sum(coalesce(nullif(regexp_replace(coalesce(talk_time::text, ''), '[^0-9]', '', 'g'), '')::int, 0))::int AS talk
             FROM legacy_archive.webxl_follow_up_services
            WHERE added_by::text = ANY($3::text[]) AND ${T("created_at")}::date BETWEEN $1::date AND $2::date
            GROUP BY 1, 2`, args),
        pool.query(
          `SELECT f.uid::text AS uid, btrim(c.grade) AS grade, count(DISTINCT c.id)::int AS n
             FROM legacy_archive.webxl_followup f
             JOIN legacy_archive.webxl_company c ON c.id::text = f.com_id::text
            WHERE f.uid::text = ANY($3::text[]) AND btrim(c.grade) IN ('A-', 'B+')
              AND ${T("f.create_date")}::date BETWEEN $1::date AND $2::date
            GROUP BY 1, 2`, args),
        pool.query(
          `SELECT h.user_id::text AS uid,
                  coalesce(sum(extract(epoch from (coalesce(${T("h.end_time")}, (now() AT TIME ZONE 'Asia/Karachi')) - ${T("h.start_time")})) / 60), 0)::float AS minutes,
                  max(h.detail) AS m_comment,
                  max(coalesce(nullif(o.sc_comment, ''), h.sc_comment)) AS dep_comment,
                  max(coalesce(nullif(o.hod_comment, ''), h.hod_comment)) AS hod_comment,
                  max(nullif(regexp_replace(h.id::text, '[^0-9]', '', 'g'), '')::bigint) AS last_id
             FROM legacy_archive.webxl_hod_meeting h
             LEFT JOIN drm.legacy_hod_meeting_comments o ON o.legacy_id = h.id::text
            WHERE h.user_id::text = ANY($3::text[]) AND ${T("h.create_date")}::date BETWEEN $1::date AND $2::date
            GROUP BY 1`, args),
        // new-app Team Meetings of the same people (mapped back to their legacy id)
        pool.query(
          `SELECT lm.legacy_id AS uid,
                  coalesce(sum(extract(epoch from (coalesce(m.end_time, now()) - m.start_time)) / 60), 0)::float AS minutes,
                  NULL::text AS m_comment,
                  (array_agg(m.dept_comment ORDER BY m.start_time DESC))[1] AS dep_comment,
                  (array_agg(m.hod_comment ORDER BY m.start_time DESC))[1] AS hod_comment,
                  (array_agg(m.id::text ORDER BY m.start_time DESC))[1] AS last_id
             FROM drm.meetings m
             JOIN migration_meta.migration_legacy_ids lm
               ON lm.entity_type = 'user' AND lm.legacy_table = 'webxl_user' AND lm.modern_id = m.user_id::text
            WHERE m.meeting_type = 'Team Meeting' AND lm.legacy_id = ANY($3::text[])
              AND (m.created_at AT TIME ZONE 'Asia/Karachi')::date BETWEEN $1::date AND $2::date
            GROUP BY 1`, args),
      ]);

      const ach: Record<string, Record<string, number>> = {};
      for (const r of dayBook.rows as any[]) (ach[r.uid] ??= {})[r.method] = Number(r.n);
      const talkBy: Record<string, Record<string, number>> = {};
      const ttBy: Record<string, number> = {};
      for (const r of talk.rows as any[]) {
        (talkBy[r.uid] ??= {})[r.method] = Number(r.talk);
        ttBy[r.uid] = (ttBy[r.uid] ?? 0) + Number(r.talk);
      }
      const gradeBy: Record<string, { aMinus: number; bPlus: number }> = {};
      for (const r of grades.rows as any[]) {
        const g = (gradeBy[r.uid] ??= { aMinus: 0, bPlus: 0 });
        if (r.grade === "A-") g.aMinus = Number(r.n); else g.bPlus = Number(r.n);
      }
      const meetBy: Record<string, { minutes: number; mComment: string | null; depComment: string | null; hodComment: string | null; meetingId: string | null }> = {};
      for (const r of meetLegacy.rows as any[]) {
        meetBy[r.uid] = { minutes: Number(r.minutes), mComment: r.m_comment, depComment: r.dep_comment, hodComment: r.hod_comment, meetingId: r.last_id ? `L:${r.last_id}` : null };
      }
      for (const r of meetNew.rows as any[]) {
        const cur = meetBy[r.uid];
        meetBy[r.uid] = {
          minutes: (cur?.minutes ?? 0) + Number(r.minutes),
          mComment: r.m_comment ?? cur?.mComment ?? null,
          depComment: r.dep_comment ?? cur?.depComment ?? null,
          hodComment: r.hod_comment ?? cur?.hodComment ?? null,
          meetingId: `N:${r.last_id}`,
        };
      }

      const pct = (a: number, t: number) => (t === 0 ? 0 : Math.round((a / t) * 100));
      const teamTotals: Record<string, number> = Object.fromEntries(methods.map((m) => [m, 0]));
      const totals = { aMinus: 0, bPlus: 0, tt: 0, dTime: 0, spent: 0, free: 0, meet: 0 };

      const buildRow = (u: { id: string; name: string }, isManager: boolean, sn: number) => {
        let dTime = 0;
        const cells = columns.map((c) => {
          const a = ach[u.id]?.[c.method] ?? 0;
          teamTotals[c.method] += a;
          const def = a * (timeOf.get(c.method) ?? 0);
          if ((talkBy[u.id]?.[c.method] ?? 0) > 0) dTime += def;
          return { method: c.method, achieved: a, percent: pct(a, c.target), defaultMinutes: def };
        });
        const tt = ttBy[u.id] ?? 0;
        const spent = tt + dTime;
        const free = Math.max(0, 480 - spent);
        const g = gradeBy[u.id] ?? { aMinus: 0, bPlus: 0 };
        const meet = meetBy[u.id];
        const meetMinutes = Math.floor(meet?.minutes ?? 0);
        totals.aMinus += g.aMinus; totals.bPlus += g.bPlus; totals.tt += tt; totals.dTime += dTime;
        totals.spent += spent; totals.free += free; totals.meet += meetMinutes;
        return {
          sn, legacyId: u.id, name: u.name, isManager, cells,
          aMinus: { n: g.aMinus, percent: pct(g.aMinus, 6) },
          bPlus: { n: g.bPlus, percent: pct(g.bPlus, 13) },
          ttMinutes: tt, dMinutes: dTime, spentMinutes: spent, freeMinutes: free, meetMinutes,
          mComment: meet?.mComment ?? null, deptComment: meet?.depComment ?? null, hodComment: meet?.hodComment ?? null,
          meetingId: meet?.meetingId ?? null,
        };
      };

      const rows: any[] = [];
      managers.forEach((m, i) => {
        rows.push(buildRow(m, true, i + 1));
        (agentsRes.rows as any[]).filter((a) => a.mgr === m.id).forEach((a, j) => rows.push(buildRow(a, false, j + 1)));
      });
      const team = managers.length;
      res.json({
        success: true,
        canHodComment: HOD_COMMENT_ROLES.has(role(req)),
        columns,
        rows,
        totals: {
          methods: columns.map((c) => {
            const t = c.target * team;
            return { method: c.method, achieved: teamTotals[c.method], target: t, percent: pct(teamTotals[c.method], t) };
          }),
          aMinus: { n: totals.aMinus, target: 6 * team, percent: pct(totals.aMinus, 6 * team) },
          bPlus: { n: totals.bPlus, target: 13 * team, percent: pct(totals.bPlus, 13 * team) },
          ttMinutes: totals.tt, dMinutes: totals.dTime, spentMinutes: totals.spent, freeMinutes: totals.free, meetMinutes: totals.meet,
        },
      });
    } catch (error) {
      console.error("Error building meeting report activities", error);
      res.status(500).json({ success: false, message: "Failed to load activities" });
    }
  });
}
