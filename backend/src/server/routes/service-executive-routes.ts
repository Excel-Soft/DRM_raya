import { Express, Request, Response } from "express";
import { z } from "zod";

import { requireRole } from "../middleware/auth.middleware";
import { db, pool } from "../db";
import {
  serviceCustomers,
  serviceActivities,
  serviceTargets,
  serviceFollowups,
  appointments,
  customers,
  services,
  opportunities,
  serviceComplaints,
  serviceDropouts,
  targetSystemDailyTargets,
  targetSystemUserTargets,
  users
} from "../../shared/schema";
import { eq, and, sql, gte, lte, desc, inArray } from "drizzle-orm";
import { startOfDay, endOfDay, startOfMonth, endOfMonth } from "date-fns";
import { computeExpiryState } from "../utils/service-expiry";
import { opportunitiesRepository } from "../repositories/opportunities.repository";
import { countSalesStagesLikeOldDrm } from "../services/sales-stage-counts.service";
import { appointmentsRepository } from "../repositories/appointments.repository";
import { servicesRepository } from "../repositories/services.repository";
import { reservedClientFollowupBlock } from "../services/public-pool-followup.service";
const SERVICE_EXEC_GM_WITH_LEGACY_SQL = `
  SELECT g.id, coalesce(g.sales_person_id, g.created_by)::text AS user_id, g.created_at,
         -- Old DRM (MySQL) matched renwal = 0 for a blank renwal too, so a migrated
         -- row with an empty renwal counts as Renew, like the old dashboard did.
         CASE WHEN v._legacy_pk IS NOT NULL THEN coalesce(nullif(trim(v.renwal),''), '0')
              WHEN g.entry_type ~ '^[0-9]+$' THEN g.entry_type
              WHEN lower(coalesce(g.entry_type,'')) = 'new' THEN '1' END AS renwal,
         -- Old 2022 rows with no dollar rate stored the price in PKR (e.g. 388000): convert
         -- those to dollars with the rate, so the dollar totals are not inflated.
         CASE WHEN x.pkr_price THEN CASE WHEN x.rate > 0 THEN x.raw_price / x.rate ELSE 0 END
              ELSE x.raw_price END::float AS price,
         coalesce(nullif(v.package,''), g.package_type) AS package,
         -- PKR of the same figure: dollars x that GM's own rate (latest system rate if none).
         CASE WHEN x.pkr_price THEN x.raw_price ELSE x.raw_price * x.rate END::float AS pkr
    FROM drm.gm_entries g
    LEFT JOIN migration_meta.migration_legacy_ids m
           ON m.modern_table = 'gm_entries' AND m.legacy_table = 'webxl_verify_gm' AND m.modern_id = g.id::text
    LEFT JOIN drm.webxl_verify_gm_effective v
           ON v._source_table = 'webxl_verify_gm' AND v._legacy_pk = m.legacy_id
    CROSS JOIN LATERAL (
      SELECT y.raw_price, y.rate,
             (y.own_rate IS NULL AND v._legacy_pk IS NOT NULL AND y.raw_price > 20000) AS pkr_price
        FROM (SELECT coalesce(CASE WHEN v.price ~ '^-?[0-9.]+$' THEN v.price::numeric END,
                              g.final_order_usd, g.package_price_usd, g.amount_usd, 0) AS raw_price,
                     coalesce(CASE WHEN v.dollar_rate ~ '^[0-9.]+$' THEN nullif(v.dollar_rate::numeric, 0) END,
                              nullif(g.dollar_rate, 0)) AS own_rate,
                     coalesce(CASE WHEN v.dollar_rate ~ '^[0-9.]+$' THEN nullif(v.dollar_rate::numeric, 0) END,
                              nullif(g.dollar_rate, 0),
                              (SELECT r.dollar_rate FROM drm.gm_entries r
                                WHERE r.dollar_rate > 0 AND coalesce(r.is_deleted, false) = false
                                ORDER BY r.created_at DESC LIMIT 1), 0) AS rate) y
    ) x
   WHERE coalesce(g.is_deleted,false) = false`;

function pkToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
}

/** Old service-executive dashboard periods (Pakistan calendar), same as service manager. */
function oldDrmPeriodStart(periodRaw: string): { start: string; days: number } {
  const period = String(periodRaw || "WC").toUpperCase();
  if (period === "OVERALL") return { start: "2000-01-01", days: 99999 };
  const [y, m, d] = pkToday().split("-").map(Number);
  const base = new Date(Date.UTC(y, m - 1, d));
  let days = 7;
  switch (period) {
    case "TD":
      base.setUTCDate(base.getUTCDate() - 1);
      days = 1;
      break;
    case "MC":
      base.setUTCMonth(base.getUTCMonth() - 1);
      days = 30;
      break;
    case "QC":
      base.setUTCMonth(base.getUTCMonth() - 3);
      days = 90;
      break;
    case "YC":
      base.setUTCFullYear(base.getUTCFullYear() - 1);
      days = 365;
      break;
    default:
      base.setUTCDate(base.getUTCDate() - 7);
      days = 7;
  }
  return { start: base.toISOString().slice(0, 10), days };
}

/**
 * Executive KPI cards (old DRM executive dashboard): GM entries owned by the executive by
 * renewal type / package, KWA / PSA / Sponsor records, and assigned companies. Each card has
 * the dollar amount and its PKR amount. Shared by the Service and Sales Executive dashboards.
 */
export async function computeExecutiveKpiCards(execId: string, periodRaw: string) {
  const period = String(periodRaw || "WC").toUpperCase() === "ALL" ? "OVERALL" : String(periodRaw || "WC");
  const { start: from } = oldDrmPeriodStart(period);
  const to = "9999-12-31";

  const gm = await pool.query(
    `WITH gm AS (${SERVICE_EXEC_GM_WITH_LEGACY_SQL}
       AND g.created_at >= $1::date AND g.created_at < ($2::date + 1)
       -- owner (old verify_gm.user_id), not whoever typed the entry (add_by)
       AND coalesce(g.sales_person_id, g.created_by)::text = $3)
     SELECT count(*)::int AS total_n, coalesce(sum(price),0)::float AS total_a, coalesce(sum(pkr),0)::float AS total_p,
            count(*) FILTER (WHERE renwal = '1')::int AS new_n, coalesce(sum(price) FILTER (WHERE renwal = '1'),0)::float AS new_a,
            coalesce(sum(pkr) FILTER (WHERE renwal = '1'),0)::float AS new_p,
            count(*) FILTER (WHERE renwal = '0')::int AS renew_n, coalesce(sum(price) FILTER (WHERE renwal = '0'),0)::float AS renew_a,
            coalesce(sum(pkr) FILTER (WHERE renwal = '0'),0)::float AS renew_p,
            count(*) FILTER (WHERE renwal = '2')::int AS exp_n, coalesce(sum(price) FILTER (WHERE renwal = '2'),0)::float AS exp_a,
            coalesce(sum(pkr) FILTER (WHERE renwal = '2'),0)::float AS exp_p,
            -- VM / KWE-KWA / PSA / Sponsor Brand come from the GM package type.
            count(*) FILTER (WHERE lower(btrim(package)) LIKE 'verified supplier%' OR lower(package) LIKE '%year vm%')::int AS vm_n,
            coalesce(sum(price) FILTER (WHERE lower(btrim(package)) LIKE 'verified supplier%' OR lower(package) LIKE '%year vm%'),0)::float AS vm_a,
            coalesce(sum(pkr) FILTER (WHERE lower(btrim(package)) LIKE 'verified supplier%' OR lower(package) LIKE '%year vm%'),0)::float AS vm_p,
            count(*) FILTER (WHERE lower(btrim(package)) LIKE 'kwa%' OR lower(btrim(package)) LIKE 'kap%')::int AS kwa_n,
            coalesce(sum(price) FILTER (WHERE lower(btrim(package)) LIKE 'kwa%' OR lower(btrim(package)) LIKE 'kap%'),0)::float AS kwa_a,
            coalesce(sum(pkr) FILTER (WHERE lower(btrim(package)) LIKE 'kwa%' OR lower(btrim(package)) LIKE 'kap%'),0)::float AS kwa_p,
            count(*) FILTER (WHERE lower(btrim(package)) LIKE 'psa%')::int AS psa_n,
            coalesce(sum(price) FILTER (WHERE lower(btrim(package)) LIKE 'psa%'),0)::float AS psa_a,
            coalesce(sum(pkr) FILTER (WHERE lower(btrim(package)) LIKE 'psa%'),0)::float AS psa_p,
            count(*) FILTER (WHERE lower(package) LIKE '%sponsor%')::int AS sp_n,
            coalesce(sum(price) FILTER (WHERE lower(package) LIKE '%sponsor%'),0)::float AS sp_a,
            coalesce(sum(pkr) FILTER (WHERE lower(package) LIKE '%sponsor%'),0)::float AS sp_p
       FROM gm`,
    [from, to, execId],
  );

  // Total Contact (old DRM): companies assigned to the executive
  // (webxl_company.assignId), plus companies owned in the new app that
  // never existed in the old DRM. Period = company create date.
  let contactCount = 0;
  let contactAmount: number | null = null;
  try {
    const legacyUser = await pool.query<{ legacy_id: string }>(
      `SELECT m.legacy_id FROM migration_meta.migration_legacy_ids m
        WHERE m.modern_table = 'users' AND m.legacy_table = 'webxl_user' AND m.modern_id = $1
        LIMIT 1`,
      [execId],
    );
    const legacyUserId = legacyUser.rows[0]?.legacy_id;
    if (legacyUserId) {
      const lc = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM legacy_archive.webxl_company
          WHERE btrim("assignId") = $1 AND coalesce(create_date, '') >= $2`,
        [String(legacyUserId).trim(), from],
      );
      contactCount += Number(lc.rows[0]?.n ?? 0);
      // Old func.php userTotalAmount: payments of the assigned companies.
      const lp = await pool.query<{ a: number }>(
        `SELECT coalesce(sum(CASE WHEN p.amount ~ '^-?[0-9.]+$' THEN p.amount::numeric END), 0)::float AS a
           FROM legacy_archive.webxl_payments p
          WHERE btrim(p.com_id) IN (SELECT btrim(id) FROM legacy_archive.webxl_company WHERE btrim("assignId") = $1)
            AND coalesce(p.create_date, '') >= $2`,
        [String(legacyUserId).trim(), from],
      );
      contactAmount = Number(lp.rows[0]?.a ?? 0);
    }
    const mc = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM drm.customers c
        WHERE c.owner_user_id = $1::uuid AND coalesce(c.is_deleted, false) = false
          AND c.created_at >= $2::date
          AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids m
                           WHERE m.modern_table = 'customers' AND m.legacy_table = 'webxl_company'
                             AND m.modern_id = c.id::text)`,
      [execId, from],
    );
    contactCount += Number(mc.rows[0]?.n ?? 0);
  } catch (e) {
    console.error("[service/executive/stats] contact count failed", e);
  }

  // Old company payments (Total Contact) are PKR only: their dollar value uses the latest
  // GM dollar rate in the system.
  const rateRes = await pool.query<{ rate: number }>(
    `SELECT dollar_rate::float AS rate FROM drm.gm_entries
      WHERE dollar_rate IS NOT NULL AND dollar_rate > 0 AND coalesce(is_deleted, false) = false
      ORDER BY created_at DESC LIMIT 1`,
  );
  const currentRate = Number(rateRes.rows[0]?.rate ?? 0);

  const r = gm.rows[0] ?? {};
  const card = (n: unknown, a: unknown, p?: unknown) => ({
    count: Number(n ?? 0),
    amount: Math.round(Number(a ?? 0)),
    pkr: Math.round(p != null ? Number(p) : Number(a ?? 0) * currentRate),
  });

  return {
    // Old company payments (webxl_payments.amount) are PKR; show their dollar value too.
    totalContact: contactAmount != null
      ? card(contactCount, currentRate > 0 ? contactAmount / currentRate : 0, contactAmount)
      : card(contactCount, r.total_a, r.total_p),
    new: card(r.new_n, r.new_a, r.new_p),
    renew: card(r.renew_n, r.renew_a, r.renew_p),
    expire: card(r.exp_n, r.exp_a, r.exp_p),
    vm: card(r.vm_n, r.vm_a, r.vm_p),
    kwa: card(r.kwa_n, r.kwa_a, r.kwa_p),
    psa: card(r.psa_n, r.psa_a, r.psa_p),
    sponsor: card(r.sp_n, r.sp_a, r.sp_p),
  };
}

function executiveActivityPeriodRange(periodRaw: string): { from: Date; to: Date } {
  const { start } = oldDrmPeriodStart(periodRaw);
  const from = new Date(`${start}T00:00:00+05:00`);
  const to = new Date();
  to.setHours(23, 59, 59, 999);
  return { from, to };
}

const normActivityMethod = (m: string) => String(m || "").toLowerCase().replace(/[^a-z0-9]/g, "");

const EXEC_ACTIVITY_METHODS = [
  "Mobile",
  "OnSite Visit",
  "Whatsapp",
  "VAS Call",
  "E-mail",
  "Webinar",
  "Seminar",
  "Copy Product",
  "New Product",
  "ShowCase",
] as const;

/** Methods shown on the old DRM service home "Activities" card, in its order. */
const OLD_SERVICE_HOME_METHODS = [
  "Mobile",
  "Whatsapp",
  "WH-Call",
  "In-meeting",
  "Out-meeting",
  "E-mail",
  "Appointment",
  "Seminar",
  "OL-Meeting",
  "Diagnose",
  "Others",
] as const;

/** Map a day-book / follow-up method onto the old service home list ("" = none). */
function matchOldServiceMethod(raw: string): string {
  const n = normActivityMethod(raw);
  if (!n) return "";
  for (const label of OLD_SERVICE_HOME_METHODS) {
    if (n === normActivityMethod(label)) return label;
  }
  if (n.includes("whatsapp")) return "Whatsapp";
  if (n.includes("email") || n === "mail") return "E-mail";
  if (n === "call" || n.includes("mobile") || n.includes("phone")) return "Mobile";
  if (n.includes("appointment")) return "Appointment";
  if (n.includes("seminar")) return "Seminar";
  if (n.includes("diagnose")) return "Diagnose";
  if (n.includes("online") && n.includes("meeting")) return "OL-Meeting";
  if (n.includes("visit")) return "Out-meeting";
  if (n.includes("meeting")) return "In-meeting";
  return "Others";
}

function matchExecActivityMethod(raw: string): string {
  const n = normActivityMethod(raw);
  if (!n) return "";
  for (const label of EXEC_ACTIVITY_METHODS) {
    const ln = normActivityMethod(label);
    if (n === ln || n.includes(ln) || ln.includes(n)) return label;
  }
  if (n.includes("onsite") || n.includes("onsitevisit")) return "OnSite Visit";
  if (n.includes("whatsapp")) return "Whatsapp";
  if (n.includes("email") || n.includes("mail")) return "E-mail";
  if (n.includes("mobile") || n.includes("phone")) return "Mobile";
  if (n.includes("vas")) return "VAS Call";
  if (n.includes("webinar")) return "Webinar";
  if (n.includes("seminar")) return "Seminar";
  if (n.includes("copy")) return "Copy Product";
  if (n.includes("newproduct")) return "New Product";
  if (n.includes("showcase")) return "ShowCase";
  return "";
}

export function registerServiceExecutiveRoutes(app: Express) {
  // Mirrors the Service Manager module's own gate (Phase 16 / SRV-002):
  // these endpoints previously had no role restriction beyond global auth.
  const serviceExecutiveGate = requireRole("service_executive", "admin");

  // Statistics for Executive top cards
  app.get("/api/service/executive/stats", serviceExecutiveGate, async (req: Request, res: Response) => {
    try {
      const execId = req.user!.userId || (req.user as any)!.id;
      res.json(await computeExecutiveKpiCards(execId, String(req.query.period ?? "WC")));
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch stats" });
    }
  });

  // User's Activity Breakdown
  app.get("/api/service/executive/activities", serviceExecutiveGate, async (req: Request, res: Response) => {
    try {
      const execId = req.user!.userId || (req.user as any)!.id;
      const period = String(req.query.period ?? "TD");
      const { from, to } = executiveActivityPeriodRange(period);

      const methodStats: Record<string, { count: number; minutes: number }> = {};
      const bump = (label: string, count: number, minutes = 0) => {
        if (!label) return;
        if (!methodStats[label]) methodStats[label] = { count: 0, minutes: 0 };
        methodStats[label].count += count;
        methodStats[label].minutes += minutes;
      };

      const activities = await db
        .select()
        .from(serviceActivities)
        .where(
          and(
            eq(serviceActivities.userId, execId),
            gte(serviceActivities.activityDate, from),
            lte(serviceActivities.activityDate, to),
          ),
        );
      for (const a of activities) {
        const label = matchOldServiceMethod(a.method);
        bump(label, 1, a.durationMinutes || 0);
      }

      const legacyUser = await pool.query<{ legacy_id: string | null }>(
        `SELECT m.legacy_id
           FROM migration_meta.migration_legacy_ids m
          WHERE m.modern_table = 'users' AND m.legacy_table = 'webxl_user' AND m.modern_id = $1
          LIMIT 1`,
        [execId],
      );
      const legacyUserId = legacyUser.rows[0]?.legacy_id;

      const fuRows = await pool.query<{ method: string; n: string }>(
        `SELECT coalesce(d.method, f.method) AS method, count(*)::int AS n
           FROM drm.follow_ups f
           LEFT JOIN drm.followup_subservice_details d ON d.followup_id = f.id
          WHERE coalesce(f.is_deleted, false) = false
            AND f.assigned_to = $1::uuid
            AND f.created_at >= $2 AND f.created_at <= $3
          GROUP BY 1`,
        [execId, from, to],
      );
      for (const row of fuRows.rows) {
        const label = matchOldServiceMethod(row.method);
        bump(label, Number(row.n) || 0);
      }

      if (legacyUserId) {
        const dayBook = await pool.query<{ method: string; n: string }>(
          `SELECT btrim(b.method) AS method,
                  sum(coalesce(nullif(regexp_replace(coalesce(b.followup, ''), '[^0-9]', '', 'g'), '')::int, 0))::int AS n
             FROM legacy_archive.webxl_day_book b
            WHERE btrim(b.user_id) = $1
              AND b.date >= $2::text AND b.date <= $3::text -- day_book.date is text 'YYYY-MM-DD'
            GROUP BY 1`,
          [legacyUserId, oldDrmPeriodStart(period).start, pkToday()],
        );
        for (const row of dayBook.rows) {
          const label = matchOldServiceMethod(row.method);
          bump(label, Number(row.n) || 0);
        }
      }

      const minutesPer = new Map(
        (
          await pool.query<{ name: string; time: string }>(
            `SELECT name, time FROM legacy_archive.webxl_attribute WHERE "refId" = '8'`,
          )
        ).rows.map((r) => [normActivityMethod(r.name), Number(r.time) || 0] as [string, number]),
      );

      // Old DRM took the day targets of the user's login role — the first id in
      // webxl_user.roleId (e.g. "25,27,29" -> 25). Service executive (29) when unknown.
      let targetRole = "29";
      if (legacyUserId) {
        const lr = await pool.query<{ role_id: string | null }>(
          `SELECT "roleId" AS role_id FROM legacy_archive.webxl_user WHERE btrim(user_id) = $1 LIMIT 1`,
          [String(legacyUserId).trim()],
        );
        const first = String(lr.rows[0]?.role_id ?? "").split(",").map((x) => x.trim()).find(Boolean);
        if (first) targetRole = first;
      }
      const roleTargets = (
        await pool.query<{ method: string; target: string }>(
          `SELECT btrim(method) AS method, target FROM legacy_archive.webxl_day_target
            WHERE btrim(role) = $1 ORDER BY _archive_row_id`,
          [targetRole],
        )
      ).rows;

      const defaultActivities = OLD_SERVICE_HOME_METHODS.map((act) => {
        const targetRow = roleTargets.find((t) => normActivityMethod(t.method) === normActivityMethod(act));
        const targetNum = Number(String(targetRow?.target ?? "").replace(/[^0-9.]/g, "")) || 0;
        const stat = methodStats[act] || { count: 0, minutes: 0 };
        let minutes = stat.minutes;
        if (minutes <= 0 && stat.count > 0) {
          const per = minutesPer.get(normActivityMethod(act)) || 0;
          minutes = Math.round(stat.count * per);
        }
        const percent = targetNum > 0 ? Math.round((stat.count / targetNum) * 100) : 0;
        return { method: act, target: `${targetNum} (${stat.count}) ${percent}%`, time: minutes };
      });

      res.json(defaultActivities);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch activities" });
    }
  });

  // User Targets vs Achievement
  app.get("/api/service/executive/targets", serviceExecutiveGate, async (req: Request, res: Response) => {
    try {
      const execId = req.user!.userId || (req.user as any)!.id;
      
      const targetRoleName = "service_executive";
      
      let targetUserId = execId;
      const roleIds = [
        (req.user as any)?.activeRoleId,
        req.user?.roleId,
        ...(((req.user as any)?.roles as string[]) || []),
      ]
        .filter(Boolean)
        .map((r) => String(r).toLowerCase().replace(/\s+/g, "_"));
      if (!roleIds.includes(targetRoleName) && !roleIds.includes("admin") && !roleIds.includes("super_admin")) {
        const serviceExec = await db.select().from(users).where(eq(users.role, targetRoleName)).limit(1);
        if (serviceExec.length > 0) targetUserId = serviceExec[0].id;
      }

      // Fetch targets from the master table (both user and role)
      const allTargetsRes = await db.select().from(targetSystemUserTargets);
      
      const allTargets = allTargetsRes.filter(t => 
        t.userId === targetUserId || t.userId === targetRoleName
      );
      
      const ab = allTargets.filter(t => t.category && t.category.toLowerCase().includes("ab new")).map(t => ({
        target: `${t.targetName} [${t.target || 0}]`,
        bonus: t.bonus,
        price: t.price,
        reward: t.reward,
        kwa: t.kwa,
        vas: t.vas
      }));

      const vas = allTargets.filter(t => t.category && t.category.toLowerCase().includes("vas")).map(t => ({
        target: `${t.targetName} [${t.target || 0}]`,
        bonus: t.bonus,
        price: t.price,
        reward: t.reward
      }));

      const opportunityCounts = await opportunitiesRepository.countByStage(targetUserId);
      // Old DRM chart: real customer / follow-up / invoice / GM records of this
      // month (same counting as the sales Target chart); AY/PM stay on opportunities.
      let realCounts: Record<string, number> = {};
      try {
        const [py, pm] = pkToday().split("-").map(Number);
        realCounts = await countSalesStagesLikeOldDrm({
          userIds: [String(targetUserId)],
          dateFrom: new Date(Date.UTC(py, pm - 1, 1, -5, 0, 0, 0)), // 1st of month 00:00 PKT
          dateTo: new Date(),
        });
      } catch (e) {
        console.error("[service/executive/targets] stage counts failed", e);
      }
      const stageCounts: Record<string, number> = { ...opportunityCounts, ...realCounts };
      const overall = [
          { name: "LD", value: stageCounts["LD"] || 0 },
          { name: "QF", value: stageCounts["QF"] || 0 },
          { name: "AY", value: stageCounts["AY"] || 0 },
          { name: "IN", value: stageCounts["IN"] || 0 },
          { name: "PM", value: stageCounts["PM"] || 0 },
          { name: "GM", value: stageCounts["GM"] || 0 },
          { name: "BV", value: stageCounts["BV"] || 0 },
          { name: "NC", value: stageCounts["NC"] || 0 },
          { name: "RC", value: stageCounts["RC"] || 0 },
          { name: "EC", value: stageCounts["EC"] || 0 },
          { name: "FW", value: stageCounts["FW"] || 0 },
          { name: "NF", value: stageCounts["NF"] || 0 },
      ];

      res.json({
        ab,
        vas,
        overall
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch targets" });
    }
  });

  // Appointments — mirrors /api/sales/appointments' two shapes via the same
  // ?all=true switch: today-only (plain array, for the TodayAppointment card)
  // vs. the full book (`{ data, meta }`, for the create/manage modal).
  app.get("/api/service/executive/appointments", serviceExecutiveGate, async (req: Request, res: Response) => {
    try {
      const execId = req.user!.userId || (req.user as any)!.id;
      const isAll = req.query.all === "true";

      const list = isAll
        ? await appointmentsRepository.findByUserId(execId)
        : await appointmentsRepository.getTodayAppointments(execId);

      const formatted = list.map((apt: any) => {
        const time = apt.startsAt
          ? new Date(apt.startsAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true })
          : "";
        return {
          id: apt.id,
          company: apt.customer?.company_name || apt.customer?.companyName || "Unknown",
          purpose: apt.notes || "Meeting",
          time,
          startsAt: apt.startsAt ? new Date(apt.startsAt).toISOString() : null,
          endsAt: apt.endsAt ? new Date(apt.endsAt).toISOString() : null,
          meetingBy: "Self",
        };
      });

      let combined = formatted;
      if (!isAll) {
        const startOfDay = new Date();
        startOfDay.setHours(0, 0, 0, 0);
        const endOfDay = new Date(startOfDay);
        endOfDay.setDate(endOfDay.getDate() + 1);
        const followupRows = await pool.query(
          `select f.id,
                  c.company_name,
                  coalesce(f.date_time, f.due_at, f.created_at) as dt,
                  coalesce(f.notes, detail.purpose, 'Follow-up') as purpose
             from drm.follow_ups f
             left join drm.customers c on c.id = f.customer_id
             left join lateral (
               select d.purpose from drm.followup_subservice_details d where d.followup_id = f.id limit 1
             ) detail on true
            where coalesce(f.is_deleted,false)=false
              and coalesce(f.date_time, f.due_at, f.created_at) >= $1
              and coalesce(f.date_time, f.due_at, f.created_at) < $2
              and coalesce(f.assigned_to, f.created_by) = $3`,
          [startOfDay, endOfDay, execId],
        );
        const fromFollowups = followupRows.rows.map((row: any) => ({
          id: `fu-${row.id}`,
          company: row.company_name ?? "Follow-up",
          purpose: row.purpose ?? "Follow-up",
          time: row.dt
            ? new Date(row.dt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true })
            : "",
        }));
        combined = [...formatted, ...fromFollowups];
      }

      if (isAll) {
        res.json({ data: combined, meta: { total: combined.length } });
      } else {
        res.json(combined);
      }
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch appointments" });
    }
  });

  // Create an appointment tied to one of this executive's own service
  // customers (mirrors POST /api/sales/appointments' validation/shape).
  app.post("/api/service/executive/appointments", serviceExecutiveGate, async (req: Request, res: Response) => {
    try {
      const execId = req.user!.userId || (req.user as any)!.id;
      const { customerId, purpose, date, time, location } = req.body || {};
      const uuidPattern = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;
      if (!customerId || !uuidPattern.test(String(customerId))) {
        return res.status(400).json({ error: "Valid customerId (uuid) is required" });
      }
      if (!date || Number.isNaN(Date.parse(date))) {
        return res.status(400).json({ error: "Valid date (YYYY-MM-DD) is required" });
      }
      const startsAt = new Date(`${date}T${time || "00:00"}`);
      const created = await appointmentsRepository.create({
        userId: execId,
        customerId,
        startsAt,
        notes: purpose,
        location,
      });
      res.status(201).json(created);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to create appointment" });
    }
  });

  // End an appointment (own records only).
  app.patch("/api/service/executive/appointments/:id/end", serviceExecutiveGate, async (req: Request, res: Response) => {
    try {
      const execId = req.user!.userId || (req.user as any)!.id;
      const { id } = req.params;
      const result = await pool.query(
        `update drm.appointments set ends_at = now() where id = $1 and assigned_to = $2 returning *`,
        [id, execId],
      );
      if (result.rowCount === 0) {
        return res.status(404).json({ error: "Appointment not found" });
      }
      res.json(result.rows[0]);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to end appointment" });
    }
  });

  // "Follow The Customer" — writes to the same drm.follow_ups (+
  // followup_services/followup_subservices/followup_subservice_details)
  // tables the Sales equivalent (POST /api/sales/followups) writes to, which
  // is exactly what GET /api/dashboard/followups reads for the Service
  // Executive dashboard's "Follow Up Details" table (confirmed: purpose/
  // grade/method/notes/dueAt all round-trip through those same tables/
  // columns). A dedicated endpoint (rather than reusing /api/sales/followups)
  // is needed because that route's ownership check (assertCanEditCustomer)
  // requires the caller to be the customer's Sales owner_user_id, which a
  // service executive normally is not — it would 403. Ownership here is
  // instead scoped to the executive's own drm.service_customers assignment.
  //
  // Accepts multiple services/sub-services per submission (one
  // followup_subservice_details row each), matching func.php's real
  // "LatestfollowupMethod" handler — the previous single-subServiceId version
  // this replaced only ever exposed 2-3 of the real catalog's 5 top-level
  // services because the picker hard-restricted the list client-side.
  const reservationCodes = new Set(["MOBILE", "W_CALL", "ON_SITE_APPOINTMENT", "E_MAIL", "VM_APPOINTMENT", "FAX", "NO_NEED"]);
  // "Review" multi-select checklist added to the "Follow The Customer" form.
  // No existing column on drm.followup_subservice_details fits (comment is a
  // genuinely distinct field written by the Sales follow-up flow) so a new
  // nullable `review` text column is added here, idempotently, the same way
  // sales-routes.ts's ensureFollowupDetailsTables() evolves this table. Kept
  // submission-wide (not per sub-service) since the form only ever presented
  // it as a single shared checklist.
  const FOLLOW_REVIEW_OPTIONS = new Set([
    "Report", "Start Rating", "Up Selling", "Rfq", "Products", "Follow Rate",
    "Sample", "Order", "Revenue", "Happay With Alibaba", "Happay With Webxl",
  ]);
  let ensuredFollowupReviewColumn = false;
  async function ensureFollowupReviewColumn() {
    if (ensuredFollowupReviewColumn) return;
    await pool.query(`alter table drm.followup_subservice_details add column if not exists review text null`);
    ensuredFollowupReviewColumn = true;
  }

  const followUpDetailSchema = z.object({
    subServiceId: z.string().uuid(),
    purpose: z.string().trim().min(1),
    grade: z.string().trim().min(1),
    method: z.string().trim().min(1),
    comment: z.string().trim().min(1),
    note: z.string().trim().min(1),
    dateTime: z.string().trim().optional(),
    talkTimeMinutes: z.number().int().min(1).max(600).optional().nullable(),
  });
  const followUpCreateSchema = z.object({
    customerId: z.string().uuid(),
    subServiceDetails: z.array(followUpDetailSchema).min(1, "At least one service must be selected"),
    review: z.array(z.string()).min(1),
    note: z.string().trim().optional(),
    nextDate: z.string().trim().optional(),
    method: z.string().trim().max(50).optional(),
    reservationType: z.string().trim().optional(),
  });

  // AI Services' real sub-services (AI Cloud CRM, AI RAG ChatBot, etc.) carry
  // a 60-day exclusivity lock per func.php's "LatestfollowupMethod" handler:
  // once one rep follows up on a given AI sub-service for a company, no other
  // rep can touch that same sub-service for 60 days, and selecting the "AI
  // Bundel" sub-service locks out every other AI sub-service for that
  // company (and vice versa) for the same window. No other service (Alibaba
  // Membership/Services, Design Development, Domain Hosting) has this rule in
  // the legacy source — scoped here to service_code === 'AI_SERVICES' only.
  const AI_SERVICES_CODE = "AI_SERVICES";
  const AI_BUNDEL_CODE = "AI_BUNDEL";

  app.post("/api/service/executive/follow-ups", serviceExecutiveGate, async (req: Request, res: Response) => {
    try {
      const execId = req.user!.userId || (req.user as any)!.id;
      const parsed = followUpCreateSchema.parse(req.body || {});

      if (!parsed.review.every((r) => FOLLOW_REVIEW_OPTIONS.has(r))) {
        return res.status(400).json({ error: "review contains an invalid option", allowed: Array.from(FOLLOW_REVIEW_OPTIONS) });
      }
      const reviewValue = parsed.review.join(", ");

      let reservationNormalized: string | undefined;
      if (parsed.reservationType) {
        reservationNormalized = parsed.reservationType.trim().toUpperCase().replace(/[\s-]+/g, "_");
        if (!reservationCodes.has(reservationNormalized)) {
          return res.status(400).json({ error: "Invalid reservationType", allowed: Array.from(reservationCodes) });
        }
      }

      {
        const reservedMsg = await reservedClientFollowupBlock(parsed.customerId, req.user!.userId || (req.user as any)?.id);
        if (reservedMsg) return res.status(409).json({ error: reservedMsg, code: "CLIENT_RESERVED" });
      }

      // Scope check: this executive must legitimately be connected to the
      // target customer via one of the two (disjoint) service-assignment
      // mechanisms in this codebase — either a drm.service_customers row
      // assigned to them (the original/"in-service" picker path), OR a
      // drm.service_pool_entries row where they are the assigned Service
      // Person (the Service Pool page's separate assignment concept, set by
      // servicePoolRepository.assign/transfer). Without the second check,
      // follow-ups submitted for a customer clicked from the Service Pool
      // page's ID column would always 403 here, since assign/transfer never
      // touch drm.service_customers.
      const ownedViaServiceCustomers = await db
        .select({ id: serviceCustomers.id })
        .from(serviceCustomers)
        .where(and(eq(serviceCustomers.customerId, parsed.customerId), eq(serviceCustomers.assignedTo, execId)))
        .limit(1);
      let owned = ownedViaServiceCustomers.length > 0;
      if (!owned) {
        const ownedViaPool = await pool.query(
          `select 1 from drm.service_pool_entries where customer_id = $1 and service_person_id = $2 limit 1`,
          [parsed.customerId, execId],
        );
        owned = (ownedViaPool.rowCount ?? 0) > 0;
      }
      if (!owned) {
        return res.status(403).json({ error: "This customer is not in your service pool" });
      }

      const subServiceIds = Array.from(new Set(parsed.subServiceDetails.map((d) => d.subServiceId)));
      const subs = await servicesRepository.findSubservicesByIds(subServiceIds);
      if (subs.length !== subServiceIds.length) {
        const foundIds = new Set(subs.map((s) => s.id));
        return res.status(400).json({
          error: "INVALID_SUBSERVICES",
          invalid: subServiceIds.filter((id) => !foundIds.has(id)),
        });
      }
      const subsById = new Map(subs.map((s) => [s.id, s]));

      const dueAt = parsed.nextDate && !Number.isNaN(Date.parse(parsed.nextDate)) ? new Date(parsed.nextDate) : new Date();
      await ensureFollowupReviewColumn();

      const client = await pool.connect();
      try {
        await client.query("begin");

        const lockedDetails: Array<{ subServiceId: string; name: string; reason: string }> = [];
        const validDetails: typeof parsed.subServiceDetails = [];
        const bundleInThisSubmission = subServiceIds.some((id) => subsById.get(id)?.code === AI_BUNDEL_CODE);

        for (const detail of parsed.subServiceDetails) {
          const meta = subsById.get(detail.subServiceId)!;
          if (meta.serviceCode === AI_SERVICES_CODE) {
            const lockRes = await client.query(
              `select f.created_by, u.name
                 from drm.followup_subservice_details d
                 join drm.follow_ups f on f.id = d.followup_id
                 left join drm.users u on u.id = f.created_by
                where f.customer_id = $1 and d.subservice_id = $2
                  and d.created_at >= now() - interval '60 days'
                order by d.created_at desc limit 1`,
              [parsed.customerId, meta.id],
            );
            const lockRow = lockRes.rows[0] as { created_by: string; name: string | null } | undefined;
            if (lockRow && lockRow.created_by !== execId) {
              lockedDetails.push({ subServiceId: meta.id, name: meta.name, reason: "locked — another user is working on this service (60 days)" });
              continue;
            }

            if (meta.code !== AI_BUNDEL_CODE) {
              const bundleRes = await client.query(
                `select 1
                   from drm.followup_subservice_details d
                   join drm.follow_ups f on f.id = d.followup_id
                   join drm.service_subservices ss on ss.id = d.subservice_id
                  where f.customer_id = $1 and ss.code = $2
                    and d.created_at >= now() - interval '60 days'
                  limit 1`,
                [parsed.customerId, AI_BUNDEL_CODE],
              );
              if ((bundleRes.rowCount ?? 0) > 0) {
                lockedDetails.push({ subServiceId: meta.id, name: meta.name, reason: "locked because AI Bundel is already active for this company" });
                continue;
              }
              if (bundleInThisSubmission) {
                lockedDetails.push({ subServiceId: meta.id, name: meta.name, reason: "locked because AI Bundel is selected in this submission" });
                continue;
              }
            }
          }
          validDetails.push(detail);
        }

        if (validDetails.length === 0) {
          await client.query("rollback");
          return res.status(409).json({ error: "ALL_SERVICES_LOCKED", locked: lockedDetails });
        }

        const followupResult = await client.query(
          `insert into drm.follow_ups (customer_id, assigned_to, created_by, due_at, status, notes, method, reservation_type, talk_time_seconds, date_time, created_at, updated_at, is_deleted)
             values ($1, $2, $2, $3, 'Open', $4, $5, $6, 0, $3, now(), now(), false)
             returning *`,
          [parsed.customerId, execId, dueAt, parsed.note ?? null, parsed.method ?? null, reservationNormalized ?? null],
        );
        const followup = followupResult.rows[0];

        const serviceIds = Array.from(new Set(validDetails.map((d) => subsById.get(d.subServiceId)!.serviceId)));
        for (const serviceId of serviceIds) {
          await client.query(
            `insert into drm.followup_services (followup_id, service_id) values ($1, $2) on conflict do nothing`,
            [followup.id, serviceId],
          );
        }
        for (const detail of validDetails) {
          const meta = subsById.get(detail.subServiceId)!;
          await client.query(
            `insert into drm.followup_subservices (followup_id, subservice_id) values ($1, $2) on conflict do nothing`,
            [followup.id, meta.id],
          );
          const activityAt = detail.dateTime && !Number.isNaN(Date.parse(detail.dateTime)) ? new Date(detail.dateTime) : dueAt;
          await client.query(
            `insert into drm.followup_subservice_details
              (followup_id, service_id, subservice_id, service_code, subservice_code, purpose, grade, method, comment, note, talk_time_minutes, activity_at, review)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [
              followup.id, meta.serviceId, meta.id, meta.serviceCode, meta.code,
              detail.purpose, detail.grade, detail.method, detail.comment, detail.note,
              detail.talkTimeMinutes ?? null, activityAt, reviewValue,
            ],
          );
        }

        await client.query("update drm.customers set last_followup_date = $1 where id = $2", [dueAt, parsed.customerId]);

        await client.query("commit");
        res.status(201).json({ success: true, data: followup, locked: lockedDetails.length ? lockedDetails : undefined });
      } catch (err) {
        await client.query("rollback");
        throw err;
      } finally {
        client.release();
      }
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ error: "Invalid follow-up request", details: err.errors });
      }
      console.error(err);
      res.status(500).json({ error: "Failed to create follow-up" });
    }
  });

  // Customer Queue Data (In-Service, Expiring)
  app.get("/api/service/executive/customers/:filter", serviceExecutiveGate, async (req: Request, res: Response) => {
    try {
      const execId = req.user!.userId || (req.user as any)!.id;
      const { filter } = req.params; // 'in-service', 'expiring', 'expired'
      // Optional pool_type constraint (e.g. "Service"), mirroring
      // buildLeadPoolList's "service" case in sales-routes.ts. Only applied
      // when explicitly requested via ?poolType=, so existing consumers of
      // this endpoint (In-Service modal, ImportantMetrics) that intentionally
      // show every assigned service customer regardless of pool are untouched.
      const poolType = typeof req.query.poolType === "string" ? req.query.poolType : undefined;

      const whereConditions = [eq(serviceCustomers.assignedTo, execId)];
      if (poolType) whereConditions.push(eq(customers.poolType, poolType));

      const results = await db.select({
        serviceCustomer: serviceCustomers,
        customerDetails: customers,
        packageDetails: services
      })
      .from(serviceCustomers)
      .leftJoin(customers, eq(serviceCustomers.customerId, customers.id))
      .leftJoin(services, eq(serviceCustomers.packageId, services.id))
      .where(and(...whereConditions));

      // Filter by dynamic expiry state in memory
      const filtered = results.filter(r => {
        const state = computeExpiryState(r.serviceCustomer.expiryDate);
        if (filter === "expiring") return state === "expiring";
        if (filter === "expired") return state === "expired";
        return state === "active"; // defaults to in-service
      });

      res.json(filtered);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch filtered customers" });
    }
  });
}
