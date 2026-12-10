import { Express, Request, Response } from "express";

import { requireRole } from "../middleware/auth.middleware";
import { db, pool } from "../db";
import {
  serviceCustomers,
  serviceActivities,
  serviceTargets,
  serviceFollowups,
  serviceRenewals,
  appointments,
  meetings,
  customers,
  users,
  serviceComplaints,
  serviceDropouts,
  serviceCustomerFeedback,
  serviceSampleRequests
} from "../../shared/schema";
import { eq, and, sql, gte, lte, desc, inArray } from "drizzle-orm";
import { startOfMonth, endOfMonth, eachDayOfInterval, format } from "date-fns";
import { computeExpiryState } from "../utils/service-expiry";
import { ensureBridgeLinksTable } from "./services/service-bridge.service";
import { bucketServiceKpis } from "../utils/service-kpi";
import { getPeriodRange } from "./dashboard-routes";
import { ensureServiceFeedbackTables } from "./service-core-routes";
import { normalizeRole, ROLES } from "../utils/role-utils";

/**
 * Scopes this module's per-user widgets (queue performance, team work
 * performance, VAS target, GM/BV customer lists, the team-executive picker)
 * to the caller's own reporting line instead of every service_* user in the
 * org. dashboard-routes.ts's shared getDepartmentFilterUserIds() is a
 * permanent stub that always returns null ("no restriction") because no
 * department hierarchy was available when it was written — using it here
 * meant a Service Manager's dashboard showed every service_* account
 * company-wide (confirmed live: a service_manager with a real team recorded
 * via under_works still saw unrelated managers'/executives' rows). But
 * drm.users.under_works IS a real, populated reporting-line column for this
 * module (set via the Users admin screen) and is already used this way for
 * GM approval scope (see resolveGmListScopeUserIds in gm-pool-routes.ts).
 * Reusing that same recursive-walk + self-only-fallback policy (rather than
 * an organization-wide fallback) avoids a data-exposure regression on this
 * read-only dashboard: a manager whose under_works chain resolves to nobody
 * should see their own numbers, not everyone else's. admin keeps the
 * unrestricted (`null`) view since this module's gate explicitly allows admin
 * to use these same endpoints.
 */
async function resolveServiceManagerTeamUserIds(req: Request): Promise<string[] | null> {
  const activeRoleId = normalizeRole((req.user as any)?.activeRoleId || (req.user as any)?.roleId);
  if (activeRoleId === ROLES.ADMIN) return null;

  const callerId = String((req.user as any)?.userId ?? "");
  try {
    const { rows } = await pool.query(
      `WITH RECURSIVE scope_ids AS (
         SELECT $1::text AS id
         UNION
         SELECT u.id::text FROM drm.users u
         INNER JOIN scope_ids s ON u.under_works::text = s.id
       )
       SELECT id FROM scope_ids`,
      [callerId],
    );
    const ids = rows.map((r: any) => String(r.id));
    if (!ids.includes(callerId)) ids.push(callerId);
    return ids;
  } catch (err) {
    console.error("[service-manager] reporting-line lookup failed, failing closed to self-only", err);
    return [callerId];
  }
}

/**
 * Old-DRM team definition for the Service Manager dashboard: the people whose
 * under_works is this manager AND who sit in the manager's branch (old DRM:
 * `webxl_user.underWork = '$user_id' AND webxl_user.branch = '$branch'`).
 * Team members are mostly sales_executive by role, so filtering on role/role_id
 * (role_id holds numeric ids like "25,27,29") returned nobody. Admin → null
 * (no narrowing).
 */
type TeamMember = { id: string; name: string };
async function resolveOldDrmTeam(req: Request): Promise<TeamMember[] | null> {
  const activeRoleId = normalizeRole((req.user as any)?.activeRoleId || (req.user as any)?.roleId);
  if (activeRoleId === ROLES.ADMIN) return null;
  const callerId = String((req.user as any)?.userId ?? "");
  const { rows } = await pool.query(
    `SELECT u.id::text AS id, coalesce(nullif(u.full_name,''), nullif(u.name,''), u.username) AS name
       FROM drm.users u
       JOIN drm.users mgr ON mgr.id = $1::uuid
      WHERE u.under_works::text = $1::text
        AND coalesce(u.is_active, true) = true
        AND (coalesce(mgr.branch,'') = '' OR coalesce(u.branch,'') = mgr.branch)
      ORDER BY 2`,
    [callerId],
  );
  return rows.map((r: any) => ({ id: String(r.id), name: String(r.name ?? "Unknown") }));
}

/**
 * "Department" view of Team Performance (as shown on the old DRM screen): the
 * team of the caller's own manager — everyone whose under_works equals the
 * caller's under_works, in the caller's branch (the caller is included).
 * Falls back to the caller's own team when the caller has no manager. Admin → null.
 */
async function resolveDeptTeam(req: Request): Promise<TeamMember[] | null> {
  const activeRoleId = normalizeRole((req.user as any)?.activeRoleId || (req.user as any)?.roleId);
  if (activeRoleId === ROLES.ADMIN) return null;
  const callerId = String((req.user as any)?.userId ?? "");
  const { rows } = await pool.query(
    `SELECT u.id::text AS id, coalesce(nullif(u.full_name,''), nullif(u.name,''), u.username) AS name
       FROM drm.users me
       JOIN drm.users u ON u.under_works::text = me.under_works::text
      WHERE me.id = $1::uuid AND coalesce(me.under_works::text, '') <> ''
        AND coalesce(u.is_active, true) = true
        AND (coalesce(me.branch,'') = '' OR coalesce(u.branch,'') = me.branch)
      ORDER BY 2`,
    [callerId],
  );
  if (rows.length === 0) return resolveOldDrmTeam(req);
  return rows.map((r: any) => ({ id: String(r.id), name: String(r.name ?? "Unknown") }));
}

/** Team member list for per-person widgets (admin: every service_* user). */
async function resolveTeamForList(req: Request): Promise<TeamMember[]> {
  const team = await resolveOldDrmTeam(req);
  if (team) return team;
  const { rows } = await pool.query(
    `SELECT id::text AS id, coalesce(nullif(full_name,''), nullif(name,''), username) AS name
       FROM drm.users WHERE coalesce(is_active,true) = true AND role ILIKE 'service%' ORDER BY 2`,
  );
  return rows.map((r: any) => ({ id: String(r.id), name: String(r.name ?? "Unknown") }));
}

/**
 * GM rows with the old-DRM fields resolved: migrated rows read price / renwal /
 * package from legacy_archive.webxl_verify_gm (gm_entries has no `price`, and
 * its renwal column was never filled); rows created in the new app fall back
 * to entry_type and the package price.
 */
/**
 * Old-DRM dashboard periods on Pakistan calendar dates. Old manager cards use
 * `DATE(x) >= DATE_SUB(CURDATE(), INTERVAL n)` — TD=1 DAY, WC=1 WEEK,
 * MC=1 MONTH, QC=3 MONTH, YC=1 YEAR. Returned as 'YYYY-MM-DD' strings because
 * the migrated timestamps are naive Pakistan-local times.
 */
function pkToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
}
function oldDrmPeriodStart(periodRaw: string, opts: { todayOnlyForTD?: boolean } = {}): { start: string; days: number } {
  const period = String(periodRaw || "WC").toUpperCase();
  if (period === "OVERALL" || period === "ALL") return { start: "2000-01-01", days: 99999 };
  const [y, m, d] = pkToday().split("-").map(Number);
  const base = new Date(Date.UTC(y, m - 1, d));
  let days = 7;
  switch (period) {
    case "TD": base.setUTCDate(base.getUTCDate() - (opts.todayOnlyForTD ? 0 : 1)); days = 1; break;
    case "MC": case "MONTH": base.setUTCMonth(base.getUTCMonth() - 1); days = 30; break;
    case "QC": base.setUTCMonth(base.getUTCMonth() - 3); days = 90; break;
    case "YC": base.setUTCFullYear(base.getUTCFullYear() - 1); days = 365; break;
    default: base.setUTCDate(base.getUTCDate() - 7); days = 7;
  }
  return { start: base.toISOString().slice(0, 10), days };
}

const GM_WITH_LEGACY_SQL = `
  SELECT g.id, g.created_by::text AS user_id, g.created_at,
         -- old DRM (MySQL) matched renwal = 0 for a blank renwal too
         CASE WHEN v._legacy_pk IS NOT NULL THEN coalesce(nullif(trim(v.renwal),''), '0')
              WHEN g.entry_type ~ '^[0-9]+$' THEN g.entry_type
              WHEN lower(coalesce(g.entry_type,'')) = 'new' THEN '1' END AS renwal,
         coalesce(CASE WHEN v.price ~ '^-?[0-9.]+$' THEN v.price::numeric END,
                  g.final_order_usd, g.package_price_usd, g.amount_usd, 0)::float AS price,
         coalesce(nullif(v.package,''), g.package_type) AS package
    FROM drm.gm_entries g
    LEFT JOIN migration_meta.migration_legacy_ids m
           ON m.modern_table = 'gm_entries' AND m.legacy_table = 'webxl_verify_gm' AND m.modern_id = g.id::text
    LEFT JOIN legacy_archive.webxl_verify_gm v
           ON v._source_table = 'webxl_verify_gm' AND v._legacy_pk = m.legacy_id
   WHERE coalesce(g.is_deleted,false) = false`;

export function registerServiceManagerRoutes(app: Express) {
  // Phase 16 (SRV-002) — these 5 endpoints previously had no role restriction
  // beyond global auth; any authenticated user of any role could read Service
  // Manager stats/activities/queue-performance/graph/team-performance. Gated
  // to the roles the module's own name and content imply. service_assistant_manager
  // is included because service-assistant-manager-dashboard.tsx calls these
  // same endpoints for its own Top Selling / Activities widgets.
  const serviceManagerGate = requireRole("service_manager", "service_assistant_manager", "admin");

  // Manager Stats / Top Cards — old-DRM formulas (userTotalOverAllQueMng,
  // userTotalNCMng / RCMng / ECMng, AdminVmuserTotalRCMngTeam,
  // AdminVmuserTotalRCMngKWATeam): GMs of the manager's team in the period,
  // split by renwal (1 = New, 0 = Renew, 2 = Expire), VM = "Verified Supplier"
  // package, KWA/PSA/Sponsor from the KWA records. Every card is count + $.
  app.get("/api/service/manager/stats", serviceManagerGate, async (req: Request, res: Response) => {
    try {
      // Date-level window like old DRM (open-ended up to now).
      const { start: from } = oldDrmPeriodStart(String(req.query.period ?? "WC"));
      const to = "9999-12-31";
      const scope = String(req.query.scope ?? "team").toLowerCase() === "dept" ? "dept" : "team";
      const team = scope === "dept" ? await resolveDeptTeam(req) : await resolveOldDrmTeam(req);
      const ids = team ? team.map((t) => t.id) : null;
      const names = team ? team.map((t) => t.name) : null;
      if (ids && ids.length === 0) {
        const zero = { count: 0, amount: 0 };
        return res.json({ totalRevenue: 0, new: 0, renew: 0, expire: 0, inService: 0, vm: 0, kwa: 0, psa: 0, sponsorBrand: 0,
          cards: { totalRevenue: zero, new: zero, renew: zero, expire: zero, vm: zero, kwa: zero, psa: zero, sponsorBrand: zero } });
      }

      // Old DRM (func.php team cards): verify_gm.user_id = the owner (sales
      // person), not who typed the entry, and DATE(verify_gm.create_date) —
      // which the old DRM moves forward on renewal — so migrated rows use the
      // legacy create_date; rows made in the new app use created_at.
      const gmParams: any[] = [from, to];
      let gmScope = "";
      if (ids) { gmParams.push(ids); gmScope = ` AND coalesce(g.sales_person_id, g.created_by)::text = ANY($3::text[])`; }
      const gm = await pool.query(
        `WITH base AS (
           SELECT g.id, g.created_at, g.entry_type, g.package_type, g.final_order_usd, g.package_price_usd, g.amount_usd,
                  -- text 'YYYY-MM-DD' (legacy has values like '0000-00-00' that ::date rejects)
                  CASE WHEN v.create_date ~ '^(19|20)[0-9]{2}-[01][0-9]-[0-3][0-9]' THEN left(v.create_date, 10)
                       ELSE to_char(g.created_at, 'YYYY-MM-DD') END AS eff_date,
                  v._legacy_pk, v.renwal AS v_renwal, v.price AS v_price, v.package AS v_package
             FROM drm.gm_entries g
             LEFT JOIN migration_meta.migration_legacy_ids m
                    ON m.modern_table = 'gm_entries' AND m.legacy_table = 'webxl_verify_gm' AND m.modern_id = g.id::text
             LEFT JOIN legacy_archive.webxl_verify_gm v
                    ON v._source_table = 'webxl_verify_gm' AND v._legacy_pk = m.legacy_id
            WHERE coalesce(g.is_deleted,false) = false ${gmScope}
         ), gm AS (
           SELECT CASE WHEN _legacy_pk IS NOT NULL THEN coalesce(nullif(trim(v_renwal),''), '0')
                       WHEN entry_type ~ '^[0-9]+$' THEN entry_type
                       WHEN lower(coalesce(entry_type,'')) = 'new' THEN '1' END AS renwal,
                  coalesce(CASE WHEN v_price ~ '^-?[0-9.]+$' THEN v_price::numeric END,
                           final_order_usd, package_price_usd, amount_usd, 0)::float AS price,
                  coalesce(nullif(v_package,''), package_type) AS package
             FROM base WHERE eff_date >= $1::text AND eff_date <= $2::text
         )
         SELECT count(*)::int AS total_n, coalesce(sum(price),0)::float AS total_a,
                count(*) FILTER (WHERE renwal = '1')::int AS new_n, coalesce(sum(price) FILTER (WHERE renwal = '1'),0)::float AS new_a,
                count(*) FILTER (WHERE renwal = '0')::int AS renew_n, coalesce(sum(price) FILTER (WHERE renwal = '0'),0)::float AS renew_a,
                count(*) FILTER (WHERE renwal = '2')::int AS exp_n, coalesce(sum(price) FILTER (WHERE renwal = '2'),0)::float AS exp_a,
                count(*) FILTER (WHERE package = 'Verified Supplier')::int AS vm_n,
                coalesce(sum(price) FILTER (WHERE package = 'Verified Supplier'),0)::float AS vm_a
           FROM gm`,
        gmParams,
      );

      // KWA records carry the employee by name (old webxl_kwa.user_id was
      // flattened to a name on import, and new KWA rows are written the same way).
      const kwaParams: any[] = [from, to];
      let kwaScope = "";
      if (names) { kwaParams.push(names); kwaScope = ` AND k.employee = ANY($3::text[])`; }
      const kwa = await pool.query(
        `SELECT lower(k.type) AS type, count(*)::int AS n, coalesce(sum(k.kwa),0)::float AS a
           FROM drm.target_system_kwa_records k
          WHERE k.created_at >= $1::date AND k.created_at < ($2::date + 1) ${kwaScope}
          GROUP BY 1`,
        kwaParams,
      );
      const kwaBy = (types: string[]) => kwa.rows
        .filter((r: any) => types.includes(String(r.type)))
        .reduce((acc: any, r: any) => ({ count: acc.count + Number(r.n), amount: acc.amount + Number(r.a) }), { count: 0, amount: 0 });

      const r = gm.rows[0] ?? {};
      const card = (n: any, a: any) => ({ count: Number(n ?? 0), amount: Math.round(Number(a ?? 0)) });
      const cards = {
        totalRevenue: card(r.total_n, r.total_a),
        new: card(r.new_n, r.new_a),
        renew: card(r.renew_n, r.renew_a),
        expire: card(r.exp_n, r.exp_a),
        vm: card(r.vm_n, r.vm_a),
        kwa: kwaBy(["kwa"]),
        psa: kwaBy(["psa"]),
        sponsorBrand: kwaBy(["sponsor add"]),
      };

      // Flat numeric fields kept for service-assistant-manager-dashboard.
      res.json({
        totalRevenue: cards.totalRevenue.amount,
        new: cards.new.count,
        renew: cards.renew.count,
        expire: cards.expire.count,
        inService: cards.totalRevenue.count,
        vm: cards.vm.count,
        kwa: cards.kwa.count,
        psa: cards.psa.count,
        sponsorBrand: cards.sponsorBrand.count,
        cards,
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch stats" });
    }
  });

  // Activities — old-DRM manager team matrix (func.php `activityFilter`):
  //   rows    = team members whose legacy roleId includes 29 (service executive),
  //             newest legacy user first
  //   columns = Service Executive daily targets (webxl_day_target role 29)
  //   cell    = (done) pct% minutes, minutes = done × webxl_attribute.time
  //   last    = Talk Time (x) W-H 8(480 M) Spent(total minutes)
  // done = legacy webxl_day_book counts (exact method name, like old DRM) plus
  // follow-ups logged in the new app (not migrated rows, to avoid double count).
  app.get("/api/service/manager/activities", serviceManagerGate, async (req: Request, res: Response) => {
    try {
      const period = String(req.query.period ?? "TD").toUpperCase();
      const { start, days } = oldDrmPeriodStart(period, { todayOnlyForTD: true });
      const end = pkToday();

      const allTeam = await resolveTeamForList(req);
      const ids = allTeam.map((t) => t.id);

      const targetsRes = await pool.query(
        `SELECT method, target FROM drm.target_system_daily_targets WHERE role = 'Service Executive' ORDER BY id`,
      );
      const columns: { method: string; target: number; minutes: number }[] = [];
      const timeRes = await pool.query(
        `SELECT btrim(name) AS name, max(nullif(regexp_replace(coalesce(time::text,''),'[^0-9.]','','g'),'')::numeric)::float AS t
           FROM legacy_archive.webxl_attribute WHERE "refId"::text = '8' GROUP BY 1`,
      ).catch(() => ({ rows: [] as any[] }));
      const timeOf = new Map((timeRes.rows as any[]).map((r) => [String(r.name), Number(r.t ?? 0)]));
      for (const r of targetsRes.rows as any[]) {
        columns.push({ method: String(r.method), target: Number(r.target ?? 0), minutes: timeOf.get(String(r.method)) ?? 0 });
      }

      if (ids.length === 0) {
        return res.json({ columns, rows: [], methodCounts: {}, methodTargets: {}, totalMinutes: 0, period, from: start, to: end });
      }

      // Team members shown in the matrix: legacy roleId contains 29, ordered by legacy id desc.
      const membersRes = await pool.query(
        `SELECT u.id::text AS id, coalesce(nullif(u.full_name,''), nullif(u.name,''), u.username) AS name,
                m.legacy_id
           FROM drm.users u
           LEFT JOIN migration_meta.migration_legacy_ids m
                  ON m.entity_type = 'user' AND m.legacy_table = 'webxl_user' AND m.modern_id = u.id::text
          WHERE u.id::text = ANY($1::text[])
            AND ('29' = ANY(string_to_array(replace(coalesce(u.role_id,''),' ',''), ','))
                 OR u.role ILIKE 'service_executive%' OR u.roles::text ILIKE '%service_executive%')
          ORDER BY nullif(regexp_replace(coalesce(m.legacy_id,''),'[^0-9]','','g'),'')::bigint DESC NULLS LAST, 2`,
        [ids],
      );
      const members = membersRes.rows as any[];
      const memberIds = members.map((r) => String(r.id));
      const legacyToUser = new Map(members.filter((r) => r.legacy_id).map((r) => [String(r.legacy_id), String(r.id)]));

      const counts: Record<string, Record<string, number>> = {};
      const bump = (uid: string, method: string, n: number) => {
        if (!counts[uid]) counts[uid] = {};
        counts[uid][method] = (counts[uid][method] ?? 0) + n;
      };

      if (legacyToUser.size) {
        const legacy = await pool.query(
          `SELECT b.user_id::text AS legacy_id, btrim(b.method) AS method,
                  sum(coalesce(nullif(regexp_replace(coalesce(b.followup::text,''),'[^0-9]','','g'),'')::int,0))::int AS n
             FROM legacy_archive.webxl_day_book b
            WHERE b.date::date >= $1::date AND b.date::date <= $2::date
              AND b.user_id::text = ANY($3::text[])
            GROUP BY 1, 2`,
          [start, end, [...legacyToUser.keys()]],
        );
        for (const r of legacy.rows as any[]) {
          const uid = legacyToUser.get(String(r.legacy_id));
          if (uid) bump(uid, String(r.method), Number(r.n ?? 0));
        }
      }

      const talkByUser: Record<string, number> = {};
      if (memberIds.length) {
        const modern = await pool.query(
          `SELECT f.assigned_to::text AS user_id, btrim(coalesce(f.method,'')) AS method,
                  count(*) FILTER (WHERE NOT EXISTS (
                     SELECT 1 FROM migration_meta.migration_legacy_ids lm
                      WHERE lm.modern_table = 'follow_ups' AND lm.modern_id = f.id::text))::int AS n,
                  coalesce(sum(f.talk_time_seconds),0)::float AS secs
             FROM drm.follow_ups f
            WHERE coalesce(f.is_deleted,false) = false
              AND coalesce(f.date_time, f.created_at)::date >= $1::date
              AND coalesce(f.date_time, f.created_at)::date <= $2::date
              AND f.assigned_to::text = ANY($3::text[])
            GROUP BY 1, 2`,
          [start, end, memberIds],
        );
        for (const r of modern.rows as any[]) {
          if (Number(r.n) > 0 && r.method) bump(String(r.user_id), String(r.method), Number(r.n));
          talkByUser[r.user_id] = (talkByUser[r.user_id] ?? 0) + Number(r.secs ?? 0) / 60;
        }
      }

      const methodCounts: Record<string, number> = {};
      let teamMinutes = 0;
      const rows = members.map((mem) => {
        const uid = String(mem.id);
        const c = counts[uid] ?? {};
        let spent = 0;
        const cells = columns.map((col) => {
          const done = c[col.method] ?? 0;
          const minutes = Math.round(done * col.minutes * 10) / 10;
          spent += minutes;
          methodCounts[col.method] = (methodCounts[col.method] ?? 0) + done;
          const target = col.target * days;
          const pct = target > 0 ? Math.round((done / target) * 100) : 0;
          return { method: col.method, done, target, pct, minutes };
        });
        teamMinutes += spent;
        return {
          userId: uid,
          name: String(mem.name ?? "Unknown"),
          cells,
          talkMinutes: Math.round(talkByUser[uid] ?? 0),
          workMinutes: 480 * days,
          spentMinutes: Math.round(spent),
        };
      });

      res.json({ columns, rows, period, from: start, to: end, methodCounts, methodTargets: {}, totalMinutes: Math.round(teamMinutes) });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch manager activities" });
    }
  });

  // Follow Up Details — old serv_dash "Follow Up Details" (ServiceFollowupController
  // getFollowUpData): service review follow-ups of the team (drm.diagnose_followups
  // = migrated webxl_followup_service), server-side paginated. Alibaba Membership
  // (316) / Alibaba Services (317) = companies that have follow-up service lines
  // for that service. Manager / SM comments come from the legacy row.
  app.get("/api/service/manager/followup-details", serviceManagerGate, async (req: Request, res: Response) => {
    try {
      const team = await resolveTeamForList(req);
      const teamIds = team.map((t) => t.id);
      const users = team.map((t) => ({ id: t.id, name: t.name }));
      const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit ?? "20"), 10) || 20));
      const isDate = (v: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(v ?? ""));
      const to = isDate(req.query.to) ? String(req.query.to) : pkToday();
      const from = isDate(req.query.from)
        ? String(req.query.from)
        : (() => { const d = new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 30); return d.toISOString().slice(0, 10); })();
      const userId = req.query.userId ? String(req.query.userId) : "";
      const serviceId = ["316", "317"].includes(String(req.query.serviceId ?? "")) ? String(req.query.serviceId) : "";
      const search = String(req.query.search ?? "").trim();

      const empty = { rows: [], total: 0, page, limit, counts: { membership: 0, services: 0 }, users, from, to };
      const scopeIds = userId ? teamIds.filter((id) => id === userId) : teamIds;
      if (scopeIds.length === 0) return res.json(empty);

      const params: any[] = [from, to, scopeIds];
      const base = [
        "d.create_date >= $1::date",
        "d.create_date < ($2::date + 1)",
        "d.user_id::text = ANY($3::text[])",
      ];
      if (search) {
        params.push(`%${search}%`);
        base.push(`(c.company_name ILIKE $${params.length} OR coalesce(u.full_name, u.name, u.username) ILIKE $${params.length})`);
      }
      const hasService = (sid: "316" | "317") =>
        `EXISTS (SELECT 1 FROM drm.follow_up_service_lines l
                  WHERE l.customer_id = d.company_id AND l.legacy_service_id = '${sid}')`;
      const fromSql = `FROM drm.diagnose_followups d
        LEFT JOIN drm.customers c ON c.id = d.company_id
        LEFT JOIN drm.users u ON u.id = d.user_id`;

      const countsRes = await pool.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE ${hasService("316")})::int AS membership,
                count(*) FILTER (WHERE ${hasService("317")})::int AS services
           ${fromSql} WHERE ${base.join(" AND ")}`,
        params,
      );
      const counts = {
        membership: Number(countsRes.rows[0]?.membership ?? 0),
        services: Number(countsRes.rows[0]?.services ?? 0),
      };
      const where = serviceId ? [...base, hasService(serviceId as "316" | "317")] : base;
      const total = serviceId
        ? (serviceId === "316" ? counts.membership : counts.services)
        : Number(countsRes.rows[0]?.total ?? 0);

      const dataParams = [...params, limit, (page - 1) * limit];
      const dataRes = await pool.query(
        `SELECT d.id, c.company_name, coalesce(u.full_name, u.name, u.username) AS user_name,
                d.report, d.start_rating, d.up_salling, d.rfq, d.products, d.follow_rate, d.sample,
                d.order_info, d.revenue, d.happy_alibaba, d.happy_webxl,
                to_char(d.create_date, 'DD-MM-YYYY HH12:MI AM') AS create_date,
                CASE WHEN ${hasService("316")} AND ${hasService("317")} THEN 'Alibaba Membership, Alibaba Services'
                     WHEN ${hasService("316")} THEN 'Alibaba Membership'
                     WHEN ${hasService("317")} THEN 'Alibaba Services' END AS service_for,
                nullif(v.manager_comment, '') AS manager_comment,
                nullif(v.sm_comment, '') AS sm_comment,
                coalesce(smu.full_name, smu.name) AS sm_name
           ${fromSql}
           LEFT JOIN migration_meta.migration_legacy_ids m
                  ON m.modern_table = 'diagnose_followups' AND m.modern_id = d.id::text
           LEFT JOIN legacy_archive.webxl_followup_service v
                  ON v._source_table = 'webxl_followup_service' AND v._legacy_pk = m.legacy_id
           LEFT JOIN migration_meta.migration_legacy_ids sm
                  ON sm.entity_type = 'user' AND sm.legacy_table = 'webxl_user' AND sm.legacy_id = nullif(v.sm_id, '')
           LEFT JOIN drm.users smu ON smu.id::text = sm.modern_id
          WHERE ${where.join(" AND ")}
          ORDER BY d.create_date DESC
          LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
        dataParams,
      );

      const clean = (v: any) => {
        const t = String(v ?? "").trim();
        return t === "" ? "-" : t;
      };
      const rows = dataRes.rows.map((r: any, i: number) => ({
        no: (page - 1) * limit + i + 1,
        id: r.id,
        company: clean(r.company_name),
        user: clean(r.user_name),
        serviceFor: clean(r.service_for),
        report: clean(r.report),
        startRating: clean(r.start_rating),
        upSelling: clean(r.up_salling),
        rfq: clean(r.rfq),
        products: clean(r.products),
        followRate: clean(r.follow_rate),
        sample: clean(r.sample),
        order: clean(r.order_info),
        revenue: clean(r.revenue),
        happyAlibaba: clean(r.happy_alibaba),
        happyWebxl: clean(r.happy_webxl),
        createdDate: r.create_date,
        managerComment: clean(r.manager_comment),
        smName: clean(r.sm_name),
        smComment: clean(r.sm_comment),
      }));

      res.json({ rows, total, page, limit, counts, users, from, to });
    } catch (err) {
      console.error(err);
      res.status(500).json({
        error: "Failed to fetch follow up details",
        rows: [],
        total: 0,
        counts: { membership: 0, services: 0 },
        users: [],
      });
    }
  });

  // Team Queue Sale Performance — per team member for the current quarter
  // (old AutoQueSystemDate): Target = AB new target, Total = all GMs,
  // Achieve = new (renwal 1) GMs, GM/BV = active service bridge links.
  app.get("/api/service/manager/queue-performance", serviceManagerGate, async (req: Request, res: Response) => {
    try {
      const team = await resolveTeamForList(req);
      const ids = team.map((t) => t.id);
      if (ids.length === 0) return res.json([]);

      const now = new Date();
      const qStartMonth = Math.floor(now.getMonth() / 3) * 3;
      const qStart = new Date(now.getFullYear(), qStartMonth, 1);
      const qEnd = new Date(now.getFullYear(), qStartMonth + 3, 1);

      const gm = await pool.query(
        `WITH gm AS (${GM_WITH_LEGACY_SQL} AND g.created_at >= $1 AND g.created_at < $2 AND g.created_by::text = ANY($3::text[]))
         SELECT user_id, count(*)::int AS total, count(*) FILTER (WHERE renwal = '1')::int AS achieve
           FROM gm GROUP BY user_id`,
        [qStart, qEnd, ids],
      );
      const targets = await pool.query(
        `SELECT user_id::text AS user_id, max(nullif(regexp_replace(target::text,'[^0-9.]','','g'),'')::numeric)::float AS target
           FROM drm.target_system_user_targets
          WHERE user_id::text = ANY($1::text[])
            AND category ILIKE 'AB New%'
            AND start_date < $3 AND coalesce(end_date, start_date) >= $2
          GROUP BY 1`,
        [ids, qStart, qEnd],
      );
      const grades = await pool.query(
        `SELECT coalesce(owner_user_id, created_by)::text AS user_id, count(*)::int AS n
           FROM drm.customers
          WHERE grade = 'A-' AND coalesce(owner_user_id, created_by)::text = ANY($1::text[])
          GROUP BY 1`,
        [ids],
      );

      const bridgeCounts: Record<string, { gm: number; bv: number }> = {};
      try {
        await ensureBridgeLinksTable();
        const { rows } = await pool.query<{ createdBy: string; targetModule: string; n: number }>(
          `SELECT created_by AS "createdBy", target_module AS "targetModule", COUNT(*)::int AS n
             FROM drm.service_bridge_links
            WHERE status = 'active' AND target_module IN ('gm','bv') AND created_by::text = ANY($1::text[])
            GROUP BY created_by, target_module`,
          [ids],
        );
        for (const r of rows) {
          const key = String(r.createdBy);
          if (!bridgeCounts[key]) bridgeCounts[key] = { gm: 0, bv: 0 };
          if (r.targetModule === "gm") bridgeCounts[key].gm = r.n;
          else if (r.targetModule === "bv") bridgeCounts[key].bv = r.n;
        }
      } catch (bridgeErr) {
        console.error("[ServiceManager] bridge counts unavailable", bridgeErr);
      }

      const gmBy = new Map(gm.rows.map((r: any) => [String(r.user_id), r]));
      const targetBy = new Map(targets.rows.map((r: any) => [String(r.user_id), Number(r.target ?? 0)]));
      const gradeBy = new Map(grades.rows.map((r: any) => [String(r.user_id), Number(r.n ?? 0)]));

      res.json(team.map((t) => {
        const g: any = gmBy.get(t.id) ?? { total: 0, achieve: 0 };
        const target = targetBy.get(t.id) ?? 0;
        const achieve = Number(g.achieve ?? 0);
        return {
          user: t.name,
          total: Number(g.total ?? 0),
          target,
          achieve,
          remain: Math.max(0, target - achieve),
          aMinus: gradeBy.get(t.id) ?? 0,
          prediction: achieve,
          gm: bridgeCounts[t.id]?.gm ?? 0,
          bv: bridgeCounts[t.id]?.bv ?? 0,
        };
      }));
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch queue performance" });
    }
  });

  // Current Month Team Achievement — per team member, sum of this month's
  // GM price (old DRM "Current Month Team Achievement" bar chart).
  app.get("/api/service/manager/current-month-graph", serviceManagerGate, async (req: Request, res: Response) => {
    try {
      const team = await resolveTeamForList(req);
      const ids = team.map((t) => t.id);
      if (ids.length === 0) return res.json([]);
      const now = new Date();
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
      const { rows } = await pool.query(
        `WITH gm AS (${GM_WITH_LEGACY_SQL} AND g.created_at >= $1 AND g.created_at < $2 AND g.created_by::text = ANY($3::text[]))
         SELECT user_id, count(*)::int AS n, coalesce(sum(price),0)::float AS amount FROM gm GROUP BY user_id`,
        [start, end, ids],
      );
      const by = new Map(rows.map((r: any) => [String(r.user_id), r]));
      res.json(team.map((t) => {
        const r: any = by.get(t.id);
        return { name: t.name, count: Number(r?.n ?? 0), amount: Math.round(Number(r?.amount ?? 0)) };
      }));
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch month graph" });
    }
  });

  // Most Detailed Team Work Performance
  app.get("/api/service/manager/team-work-performance", serviceManagerGate, async (req: Request, res: Response) => {
    try {
      await ensureServiceFeedbackTables();
      const start = req.query.start ? new Date(String(req.query.start)) : new Date(Date.now() - 30 * 86400000);
      const end = req.query.end ? new Date(String(req.query.end)) : new Date();

      // Same role_id-based filter as queue-performance above — users.department
      // is never populated for service_* accounts.
      // Team = old-DRM reporting line (under_works + branch). The previous
      // role_id ILIKE 'service_%' filter matched nobody (role_id holds numeric ids).
      const teamList = await resolveTeamForList(req);
      const serviceUsers = teamList.length
        ? await db.select().from(users).where(inArray(users.id, teamList.map((t) => t.id)))
        : [];
      const userIds = serviceUsers.map((u) => u.id);
      if (userIds.length === 0) {
        return res.json([]);
      }

      // Case load + grade mix (the whole assigned book, not date-scoped — a
      // case load isn't bounded by the report's date range).
      const caseloadRows = await db
        .select({
          assignedTo: serviceCustomers.assignedTo,
          id: serviceCustomers.id,
          customerId: serviceCustomers.customerId,
          grade: customers.grade,
          serviceTypes: customers.serviceTypes,
        })
        .from(serviceCustomers)
        .leftJoin(customers, eq(serviceCustomers.customerId, customers.id))
        .where(inArray(serviceCustomers.assignedTo, userIds));

      const leadsByUser: Record<string, number> = {};
      const gradeByUser: Record<string, { aMinus: number; bPlus: number; b: number; bMinus: number }> = {};
      const serviceCustomerToUser: Record<string, string> = {};
      const customerToUser: Record<string, string> = {};
      const productsByUser: Record<string, number> = {};
      for (const row of caseloadRows) {
        const key = row.assignedTo ? String(row.assignedTo) : null;
        if (!key) continue;
        leadsByUser[key] = (leadsByUser[key] ?? 0) + 1;
        if (!gradeByUser[key]) gradeByUser[key] = { aMinus: 0, bPlus: 0, b: 0, bMinus: 0 };
        if (row.grade === "A-") gradeByUser[key].aMinus++;
        else if (row.grade === "B+") gradeByUser[key].bPlus++;
        else if (row.grade === "B") gradeByUser[key].b++;
        else if (row.grade === "B-") gradeByUser[key].bMinus++;
        serviceCustomerToUser[row.id] = key;
        if (row.customerId) customerToUser[String(row.customerId)] = key;
        productsByUser[key] = (productsByUser[key] ?? 0) + (row.serviceTypes?.length ?? 0);
      }

      // Quotations (RFQs) raised in range for this rep's customers — real
      // Quotation records (server/quotation-routes.ts), attributed back to the
      // assigned rep via the same customer->rep map used above (quotations has
      // no rep column of its own).
      const rfqByUser: Record<string, number> = {};
      try {
        const customerIds = Object.keys(customerToUser);
        if (customerIds.length > 0) {
          const quotationRows = await pool.query<{ customer_id: string | null }>(
            `select customer_id from quotations where customer_id = ANY($1::text[]) and created_at between $2 and $3`,
            [customerIds, start, end],
          );
          for (const row of quotationRows.rows) {
            const userId = row.customer_id ? customerToUser[row.customer_id] : undefined;
            if (userId) rfqByUser[userId] = (rfqByUser[userId] ?? 0) + 1;
          }
        }
      } catch (err) {
        console.error("Failed to fetch quotations for team work performance", err);
      }

      // Follow-ups created within the selected range, assigned to the user.
      const followupRows = await db
        .select({
          assignedTo: serviceFollowups.assignedTo,
          status: serviceFollowups.status,
        })
        .from(serviceFollowups)
        .where(
          and(
            inArray(serviceFollowups.assignedTo, userIds),
            gte(serviceFollowups.createdAt, start),
            lte(serviceFollowups.createdAt, end),
          ),
        );

      const followByUser: Record<string, number> = {};
      const notFollowByUser: Record<string, number> = {};
      const notResponseByUser: Record<string, number> = {};
      for (const row of followupRows) {
        const key = row.assignedTo ? String(row.assignedTo) : null;
        if (!key) continue;
        if (row.status === "completed") followByUser[key] = (followByUser[key] ?? 0) + 1;
        else notFollowByUser[key] = (notFollowByUser[key] ?? 0) + 1;
        if (row.status === "missed") notResponseByUser[key] = (notResponseByUser[key] ?? 0) + 1;
      }

      // Renewals/upgrades within range, attributed back to the assigned rep
      // via service_customers (service_renewals has no user column itself).
      const renewalRows = await db
        .select({
          serviceCustomerId: serviceRenewals.serviceCustomerId,
          renewalType: serviceRenewals.renewalType,
          amount: serviceRenewals.amount,
        })
        .from(serviceRenewals)
        .where(and(gte(serviceRenewals.createdAt, start), lte(serviceRenewals.createdAt, end)));

      const upSellingByUser: Record<string, number> = {};
      const orderByUser: Record<string, number> = {};
      const revenueByUser: Record<string, number> = {};
      for (const row of renewalRows) {
        const userId = serviceCustomerToUser[row.serviceCustomerId];
        if (!userId) continue;
        const amt = Number(row.amount) || 0;
        revenueByUser[userId] = (revenueByUser[userId] ?? 0) + amt;
        if (row.renewalType === "upgrade") upSellingByUser[userId] = (upSellingByUser[userId] ?? 0) + 1;
        else orderByUser[userId] = (orderByUser[userId] ?? 0) + 1;
      }

      // Activities within range -> "Call Connected" (method mentions a call).
      const activityRows = await db
        .select({
          userId: serviceActivities.userId,
          method: serviceActivities.method,
        })
        .from(serviceActivities)
        .where(
          and(
            inArray(serviceActivities.userId, userIds),
            gte(serviceActivities.activityDate, start),
            lte(serviceActivities.activityDate, end),
          ),
        );

      const callConnectedByUser: Record<string, number> = {};
      for (const row of activityRows) {
        const key = row.userId ? String(row.userId) : null;
        if (!key) continue;
        const method = (row.method || "").toLowerCase();
        if (method.includes("call") || method.includes("mobile")) {
          callConnectedByUser[key] = (callConnectedByUser[key] ?? 0) + 1;
        }
      }

      // Appointments within range.
      const appointmentRows = await db
        .select({ userId: appointments.userId })
        .from(appointments)
        .where(
          and(
            inArray(appointments.userId, userIds),
            gte(appointments.startsAt, start),
            lte(appointments.startsAt, end),
          ),
        );

      const appointmentByUser: Record<string, number> = {};
      for (const row of appointmentRows) {
        const key = row.userId ? String(row.userId) : null;
        if (!key) continue;
        appointmentByUser[key] = (appointmentByUser[key] ?? 0) + 1;
      }

      // "Team Meeting" entries within range — the same drm.meetings rows the
      // Daily Team Meeting card reads.
      const meetingRows = await db
        .select({ userId: meetings.userId })
        .from(meetings)
        .where(
          and(
            inArray(meetings.userId, userIds),
            eq(meetings.meetingType, "Team Meeting"),
            gte(meetings.meetingDate, start),
            lte(meetings.meetingDate, end),
          ),
        );

      const meetingByUser: Record<string, number> = {};
      for (const row of meetingRows) {
        const key = row.userId ? String(row.userId) : null;
        if (!key) continue;
        meetingByUser[key] = (meetingByUser[key] ?? 0) + 1;
      }

      // "report": complaints + dropouts logged by the rep in range — the real
      // "Service Reports" tracking this codebase already has, reused instead
      // of inventing a parallel report entity.
      const reportByUser: Record<string, number> = {};
      const [complaintRows, dropoutRows] = await Promise.all([
        db.select({ createdBy: serviceComplaints.createdBy }).from(serviceComplaints).where(
          and(inArray(serviceComplaints.createdBy, userIds), gte(serviceComplaints.createdAt, start), lte(serviceComplaints.createdAt, end)),
        ),
        db.select({ createdBy: serviceDropouts.createdBy }).from(serviceDropouts).where(
          and(inArray(serviceDropouts.createdBy, userIds), gte(serviceDropouts.createdAt, start), lte(serviceDropouts.createdAt, end)),
        ),
      ]);
      for (const row of [...complaintRows, ...dropoutRows]) {
        const key = row.createdBy ? String(row.createdBy) : null;
        if (!key) continue;
        reportByUser[key] = (reportByUser[key] ?? 0) + 1;
      }

      // "startRating"/"happyAlibaba"/"happyWebxl": real customer-satisfaction
      // ratings recorded via POST /api/service/feedback, joined to the
      // customer's acquisition channel for the Alibaba/WebExcels split.
      const ratingRows = await db
        .select({
          createdBy: serviceCustomerFeedback.createdByUserId,
          rating: serviceCustomerFeedback.rating,
          source: customers.source,
        })
        .from(serviceCustomerFeedback)
        .leftJoin(customers, eq(serviceCustomerFeedback.customerId, customers.id))
        .where(
          and(
            inArray(serviceCustomerFeedback.createdByUserId, userIds),
            gte(serviceCustomerFeedback.createdAt, start),
            lte(serviceCustomerFeedback.createdAt, end),
          ),
        );

      const ratingSumByUser: Record<string, { sum: number; count: number }> = {};
      const happyAlibabaByUser: Record<string, number> = {};
      const happyWebxlByUser: Record<string, number> = {};
      for (const row of ratingRows) {
        const key = row.createdBy ? String(row.createdBy) : null;
        if (!key) continue;
        if (!ratingSumByUser[key]) ratingSumByUser[key] = { sum: 0, count: 0 };
        ratingSumByUser[key].sum += row.rating;
        ratingSumByUser[key].count += 1;
        if (row.rating >= 4) {
          if (row.source === "Alibaba") happyAlibabaByUser[key] = (happyAlibabaByUser[key] ?? 0) + 1;
          else if (row.source === "WebExcels") happyWebxlByUser[key] = (happyWebxlByUser[key] ?? 0) + 1;
        }
      }

      // "sample": sample requests logged by the rep in range.
      const sampleRows = await db
        .select({ createdBy: serviceSampleRequests.createdByUserId })
        .from(serviceSampleRequests)
        .where(
          and(
            inArray(serviceSampleRequests.createdByUserId, userIds),
            gte(serviceSampleRequests.createdAt, start),
            lte(serviceSampleRequests.createdAt, end),
          ),
        );
      const sampleByUser: Record<string, number> = {};
      for (const row of sampleRows) {
        const key = row.createdBy ? String(row.createdBy) : null;
        if (!key) continue;
        sampleByUser[key] = (sampleByUser[key] ?? 0) + 1;
      }

      const items = serviceUsers.map((user) => {
        const leads = leadsByUser[user.id] ?? 0;
        const follow = followByUser[user.id] ?? 0;
        const grades = gradeByUser[user.id] ?? { aMinus: 0, bPlus: 0, b: 0, bMinus: 0 };
        return {
          name: user.fullName || user.username,
          leads,
          follow,
          notFollow: notFollowByUser[user.id] ?? 0,
          aMinusCus: grades.aMinus,
          bPlusCus: grades.bPlus,
          bCus: grades.b,
          bMinusCsu: grades.bMinus,
          report: reportByUser[user.id] ?? 0,
          startRating: ratingSumByUser[user.id] ? Math.round((ratingSumByUser[user.id].sum / ratingSumByUser[user.id].count) * 10) / 10 : 0,
          upSelling: upSellingByUser[user.id] ?? 0,
          rfq: rfqByUser[user.id] ?? 0,
          products: productsByUser[user.id] ?? 0,
          followRate: leads > 0 ? Math.round((follow / leads) * 100) : 0,
          sample: sampleByUser[user.id] ?? 0,
          order: orderByUser[user.id] ?? 0,
          revenue: Math.round(revenueByUser[user.id] ?? 0),
          happyAlibaba: happyAlibabaByUser[user.id] ?? 0,
          happyWebxl: happyWebxlByUser[user.id] ?? 0,
          callConnected: callConnectedByUser[user.id] ?? 0,
          notResponse: notResponseByUser[user.id] ?? 0,
          appointment: appointmentByUser[user.id] ?? 0,
          meeting: meetingByUser[user.id] ?? 0,
        };
      });

      res.json(items);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch team work performance" });
    }
  });

  // "This month vas" achieved/target. There is no dedicated VAS-revenue table
  // for the service department (checked: only the sales-side vasProgressSnapshots
  // table has that shape, and it's unused/unpopulated) — serviceRenewals.amount
  // is the same real revenue figure /stats already sums as totalRevenue, and
  // is the most defensible real "achieved" number available today. Target is
  // the team's assigned serviceTargets.targetValue total, same source
  // /queue-performance already sums.
  app.get("/api/service/manager/vas-target", serviceManagerGate, async (req: Request, res: Response) => {
    try {
      const { from, to } = getPeriodRange(String(req.query.period ?? "MONTH"));
      const allowedUserIds = await resolveServiceManagerTeamUserIds(req);

      const achievedRows = await db
        .select({ achieved: sql<number>`COALESCE(SUM(${serviceRenewals.amount}), 0)::float` })
        .from(serviceRenewals)
        .where(and(gte(serviceRenewals.createdAt, from), lte(serviceRenewals.createdAt, to)));
      const achieved = achievedRows[0]?.achieved ?? 0;

      let target = 0;
      if (!allowedUserIds || allowedUserIds.length > 0) {
        const targetConditions = allowedUserIds ? [inArray(serviceTargets.userId, allowedUserIds)] : [];
        const targetRows = await db
          .select({ target: sql<number>`COALESCE(SUM(${serviceTargets.targetValue}), 0)::float` })
          .from(serviceTargets)
          .where(and(...targetConditions));
        target = targetRows[0]?.target ?? 0;
      }

      const percent = target > 0 ? Math.round((achieved / target) * 100) : 0;
      res.json({ achieved, target, percent });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch VAS target" });
    }
  });

  // Real customer rows for the "Chart Data" pipeline widget. Only stages with
  // an unambiguous real signal on the service side are computed (NC/RC/EC from
  // service_customers life-cycle state, FW/NF from service_followups.status);
  // LD/QF/AY/IN/PM/GM/BV have no service-side equivalent (that enum only
  // exists on the sales `opportunities` pipeline, which service reps never
  // populate) — those return an explicit notTracked flag instead of a fake
  // empty-looking-like-zero-results list.
  const PIPELINE_NOT_TRACKED = new Set(["LD", "QF", "AY", "IN", "PM", "GM", "BV"]);
  app.get("/api/service/manager/pipeline-customers", serviceManagerGate, async (req: Request, res: Response) => {
    try {
      const stage = String(req.query.stage || "").toUpperCase();
      if (PIPELINE_NOT_TRACKED.has(stage)) {
        return res.json({ rows: [], notTracked: true });
      }
      if (!["NC", "RC", "EC", "FW", "NF"].includes(stage)) {
        return res.status(400).json({ error: "Unknown stage" });
      }

      const rows = await db
        .select({
          id: serviceCustomers.id,
          customerId: customers.id,
          drmId: customers.drmId,
          company: customers.companyName,
          accountName: customers.accountName,
          email: customers.email,
          phone: customers.phone,
          grade: customers.grade,
          createdAt: serviceCustomers.createdAt,
          status: serviceCustomers.status,
          expiryDate: serviceCustomers.expiryDate,
        })
        .from(serviceCustomers)
        .leftJoin(customers, eq(serviceCustomers.customerId, customers.id));

      let filtered = rows;
      if (stage === "NC") {
        filtered = rows.filter((r) => r.status === "active");
      } else if (stage === "RC") {
        filtered = rows.filter((r) => r.status === "renewed" || r.status === "upgraded");
      } else if (stage === "EC") {
        filtered = rows.filter((r) => computeExpiryState(r.expiryDate) === "expiring");
      } else {
        const followupRows = await db
          .select({ serviceCustomerId: serviceFollowups.serviceCustomerId, status: serviceFollowups.status })
          .from(serviceFollowups);
        const followedIds = new Set(
          followupRows.filter((f) => f.status === "completed").map((f) => f.serviceCustomerId),
        );
        filtered = stage === "FW"
          ? rows.filter((r) => followedIds.has(r.id))
          : rows.filter((r) => !followedIds.has(r.id));
      }

      res.json({
        rows: filtered.map((r) => ({
          id: r.customerId ?? r.id,
          drmId: r.drmId,
          company: r.company,
          account: r.accountName,
          email: r.email,
          phone: r.phone,
          grade: r.grade,
          createdAt: r.createdAt,
        })),
        notTracked: false,
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch pipeline customers" });
    }
  });

  // Real GM/BV customer list for the "Customer Monthly" widget. isGoldMember/
  // isBusinessVerified are real columns on drm.customers, but checked: no
  // current workflow ever sets them to 1, so this will legitimately return an
  // empty list today for both types until something starts flipping those
  // flags — that's honest given real data, not a bug in this query.
  app.get("/api/service/manager/customers", serviceManagerGate, async (req: Request, res: Response) => {
    try {
      const type = String(req.query.type || "gm").toLowerCase();
      const allowedUserIds = await resolveServiceManagerTeamUserIds(req);
      if (allowedUserIds && allowedUserIds.length === 0) {
        return res.json([]);
      }

      const flagColumn = type === "bv" ? customers.isBusinessVerified : customers.isGoldMember;
      const conditions = [eq(flagColumn, 1)];
      if (allowedUserIds) {
        conditions.push(inArray(serviceCustomers.assignedTo, allowedUserIds));
      }

      const rows = await db
        .select({
          id: customers.id,
          drmId: customers.drmId,
          company: customers.companyName,
          accountName: customers.accountName,
          email: customers.email,
          phone: customers.phone,
          ntn: customers.ntn,
          cnic: customers.cnic,
          grade: customers.grade,
          createdAt: customers.createdAt,
        })
        .from(serviceCustomers)
        .innerJoin(customers, eq(serviceCustomers.customerId, customers.id))
        .where(and(...conditions));

      const followCountRows = await db
        .select({
          customerId: serviceFollowups.customerId,
          count: sql<number>`count(${serviceFollowups.id})::int`,
        })
        .from(serviceFollowups)
        .groupBy(serviceFollowups.customerId);
      const followCounts: Record<string, number> = {};
      followCountRows.forEach((f) => { if (f.customerId) followCounts[f.customerId] = f.count; });

      res.json(rows.map((r) => ({ ...r, followCount: followCounts[r.id] ?? 0 })));
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch customers" });
    }
  });

  // Team executives, for the "assign to" picker when onboarding a company
  // into the service module — without this, onboarding always self-assigns
  // to whoever clicks Onboard, so the customer never shows up in any
  // executive's own in-service queue/appointment picker.
  app.get("/api/service/manager/team-executives", serviceManagerGate, async (req: Request, res: Response) => {
    try {
      let serviceUsers = await db.select({ id: users.id, fullName: users.fullName, username: users.username, roleId: users.roleId })
        .from(users)
        .where(sql`${users.roleId} ILIKE 'service_%'`);
      const allowedUserIds = await resolveServiceManagerTeamUserIds(req);
      if (allowedUserIds) {
        const allowedSet = new Set(allowedUserIds);
        serviceUsers = serviceUsers.filter((u) => allowedSet.has(u.id));
      }
      res.json(serviceUsers.map((u) => ({ id: u.id, name: u.fullName || u.username, roleId: u.roleId })));
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch team executives" });
    }
  });
}
