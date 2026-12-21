// Replaces old DRM emails/dailytaskemail_sale_dep_sialkot.php (17:07) and
// dailytaskemail_ser_dep_sialkot.php (17:05): today's follow-ups per executive, per contact
// method, against the role's day target, to the branch managers.
// Data: follow-ups made in this app (drm.follow_ups) + old DRM's day book for the same day
// (legacy_archive.webxl_day_book, while the old DRM is still in use). Targets and minutes per
// method still live in the old tables (webxl_day_target, webxl_attribute refId 8).
import { pool } from "../../db";
import { pktDate, pktMidnight } from "../cron";
import type { JobType } from "../job-types";

const norm = (m: string) => String(m || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const TEAMS: Record<string, { roleId: string; label: string; key: string }> = {
  Sales: { roleId: "25", label: "Sales", key: "sales_executive" },
  Service: { roleId: "29", label: "Service", key: "service_executive" },
};

export const salesDailyActivityJob: JobType = {
  key: "sales_daily_activity",
  label: "Sales / Service daily activity report",
  description: "Today's follow-ups of each executive by contact method, against the day target, with minutes worked. One email to the managers.",
  audience: "management",
  replaces: "dailytaskemail_sale_dep_sialkot.php (5:07 PM) and dailytaskemail_ser_dep_sialkot.php (5:05 PM)",
  defaultCron: "7 17 * * 1-6",
  defaultName: "Sialkot Sales daily report",
  ready: true,
  options: [
    { key: "team", label: "Team", type: "select", choices: Object.keys(TEAMS), default: "Sales" },
    { key: "branch", label: "Branch", type: "select", choices: ["Sialkot", "Lahore", "All"], default: "Sialkot" },
  ],
  variables: [
    { name: "report.date", description: "Report date, e.g. 04 Dec 2026" },
    { name: "report.team", description: "Sales or Service" },
    { name: "report.branch", description: "Branch name" },
    { name: "methods", description: "List of methods: {{name}}, {{target}}" },
    { name: "rows", description: "One per executive: {{name}}, {{total}}, {{minutes}}, {{targetPercent}}, and {{#each cells}} {{actual}} {{percent}} {{/each}} in method order" },
    { name: "totals.followups", description: "Team follow-ups today" },
    { name: "totals.minutes", description: "Team minutes today" },
    { name: "totals.executives", description: "Number of executives" },
    { name: "totals.active", description: "Executives with at least one follow-up" },
    { name: "totals.cells", description: "Team total per method: {{actual}}, {{target}}, {{percent}}" },
  ],
  defaultTemplate: {
    name: "Daily activity report (management)",
    subject: "Daily Report - {{report.branch}} {{report.team}} - {{report.date}}",
    body: `<div style="font-family:Arial,sans-serif;font-size:13px;color:#1f2937">
<h2 style="margin:0 0 4px">{{report.branch}} {{report.team}} - Daily Report</h2>
<p style="margin:0 0 12px;color:#6b7280">{{report.date}} &middot; {{totals.active}} of {{totals.executives}} executives active &middot; {{totals.followups}} follow-ups &middot; {{totals.minutes}} minutes</p>
<table cellpadding="6" cellspacing="0" border="1" style="border-collapse:collapse;border-color:#e5e7eb;font-size:12px">
<tr style="background:#f1f5f9"><th align="left">Name</th>{{#each methods}}<th>{{name}}<br><span style="font-weight:normal;color:#6b7280">target {{target}}</span></th>{{/each}}<th>Total</th><th>Minutes</th></tr>
{{#each rows}}<tr><td>{{name}}</td>{{#each cells}}<td align="center">{{actual}} <span style="color:#6b7280">({{percent}}%)</span></td>{{/each}}<td align="center"><b>{{total}}</b></td><td align="center">{{minutes}}</td></tr>{{/each}}
<tr style="background:#f8fafc;font-weight:bold"><td>Total</td>{{#each totals.cells}}<td align="center">{{actual}} / {{target}} ({{percent}}%)</td>{{/each}}<td align="center">{{totals.followups}}</td><td align="center">{{totals.minutes}}</td></tr>
</table>
<p style="color:#9ca3af;font-size:11px;margin-top:12px">Sent automatically by Web Excels DRM.</p>
</div>`,
  },
  sample: (options) => {
    const methods = [{ name: "Mobile", target: 70 }, { name: "Whatsapp", target: 40 }, { name: "E-mail", target: 50 }];
    const mk = (name: string, a: number[]) => ({
      name, total: a.reduce((x, y) => x + y, 0), minutes: a[0] + a[1] + a[2],
      cells: a.map((v, i) => ({ method: methods[i].name, actual: v, percent: Math.round((v / methods[i].target) * 100) })),
    });
    const rows = [mk("Ali Raza", [52, 30, 41]), mk("Sana Khan", [70, 44, 12])];
    return {
      report: { date: "04 Dec 2026", team: options.team || "Sales", branch: options.branch || "Sialkot" },
      methods, rows,
      totals: { followups: 249, minutes: 249, executives: 2, active: 2, cells: methods.map((m, i) => ({ method: m.name, actual: rows[0].cells[i].actual + rows[1].cells[i].actual, target: m.target * 2, percent: 70 })) },
    };
  },
  build: async ({ options, now }) => {
    const team = TEAMS[options.team] ? options.team : "Sales";
    const roleId = TEAMS[team].roleId;
    const branch = ["Sialkot", "Lahore", "All"].includes(options.branch) ? options.branch : "Sialkot";
    const day = pktDate(now);
    const from = pktMidnight(day);
    const to = new Date(from.getTime() + 24 * 60 * 60 * 1000);

    const client = await pool.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL statement_timeout = 20000");
      const users = (await client.query<{ id: string; name: string; legacy_id: string | null }>(
        `SELECT u.id::text, coalesce(nullif(trim(u.full_name), ''), u.name, u.email) AS name,
                (SELECT m.legacy_id FROM migration_meta.migration_legacy_ids m
                  WHERE m.modern_table = 'users' AND m.legacy_table = 'webxl_user' AND m.modern_id = u.id::text LIMIT 1) AS legacy_id
           FROM drm.users u
          -- role_id holds old DRM ids as a comma list ("25", "25,46", "2,25") or a new key
          -- ("sales_executive"); 54 = deactivated.
          WHERE coalesce(u.is_active, true)
            AND (
                 $1 = ANY(string_to_array(regexp_replace(coalesce(u.role_id, ''), '\\s', '', 'g'), ','))
              OR lower(coalesce(u.role_id, '')) = $3
              OR $3 = ANY(coalesce(u.roles, '{}'::text[]))
            )
            AND NOT (string_to_array(lower(regexp_replace(coalesce(u.role_id, ''), '\\s', '', 'g')), ',') && ARRAY['54', 'deactive'])
            AND ($2 = 'All' OR u.branch ILIKE $2 || '%')
          ORDER BY 2`, [roleId, branch, TEAMS[team].key])).rows;
      const targets = (await client.query<{ method: string; target: string }>(
        `SELECT btrim(method) AS method, target FROM legacy_archive.webxl_day_target WHERE role = $1 ORDER BY _archive_row_id`, [roleId])).rows
        .map((t) => ({ name: t.method, target: Number(String(t.target).replace(/[^0-9.]/g, "")) || 0 }))
        .filter((t) => t.name);
      const minutesPer = new Map((await client.query<{ name: string; time: string }>(
        `SELECT name, time FROM legacy_archive.webxl_attribute WHERE "refId" = '8'`)).rows
        .map((r) => [norm(r.name), Number(r.time) || 0] as [string, number]));

      const ids = users.map((u) => u.id);
      const counts = new Map<string, Map<string, number>>(); // userId -> method -> count
      const add = (uid: string, method: string, n: number) => {
        if (!uid || !method) return;
        const m = counts.get(uid) ?? new Map<string, number>();
        m.set(norm(method), (m.get(norm(method)) || 0) + n);
        counts.set(uid, m);
      };
      if (ids.length) {
        const modern = await client.query<{ uid: string; method: string; n: number }>(
          `SELECT f.assigned_to::text AS uid, coalesce(d.method, f.method) AS method, count(*)::int AS n
             FROM drm.follow_ups f
             LEFT JOIN drm.followup_subservice_details d ON d.followup_id = f.id
            WHERE f.assigned_to = ANY($1::uuid[]) AND coalesce(f.is_deleted, false) = false
              AND f.created_at >= $2 AND f.created_at < $3
              AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids lm
                               WHERE lm.modern_table = 'follow_ups' AND lm.modern_id = f.id::text)
            GROUP BY 1, 2`, [ids, from, to]);
        modern.rows.forEach((r) => add(r.uid, r.method, r.n));
        const legacyIds = users.filter((u) => u.legacy_id).map((u) => u.legacy_id!);
        if (legacyIds.length) {
          const byLegacy = new Map(users.filter((u) => u.legacy_id).map((u) => [u.legacy_id!, u.id]));
          const legacy = await client.query<{ lid: string; method: string; n: number }>(
            `SELECT btrim(b.user_id) AS lid, btrim(b.method) AS method,
                    sum(coalesce(nullif(regexp_replace(coalesce(b.followup, ''), '[^0-9]', '', 'g'), '')::int, 0))::int AS n
               FROM legacy_archive.webxl_day_book b
              WHERE b.date = $1 AND btrim(b.user_id) = ANY($2::text[])
              GROUP BY 1, 2`, [day, legacyIds]);
          legacy.rows.forEach((r) => add(byLegacy.get(r.lid) || "", r.method, r.n));
        }
      }
      await client.query("COMMIT");

      const pct = (a: number, t: number) => (t > 0 ? Math.round((a / t) * 100) : 0);
      const rows = users.map((u) => {
        const m = counts.get(u.id) ?? new Map<string, number>();
        const cells = targets.map((t) => { const a = m.get(norm(t.name)) || 0; return { method: t.name, actual: a, target: t.target, percent: pct(a, t.target) }; });
        let total = 0, minutes = 0;
        m.forEach((n, k) => { total += n; minutes += n * (minutesPer.get(k) || 0); });
        const targetSum = targets.reduce((s, t) => s + t.target, 0);
        return { name: u.name, total, minutes: Math.round(minutes), targetPercent: pct(total, targetSum), cells };
      }).sort((a, b) => b.total - a.total);

      const totalsCells = targets.map((t, i) => {
        const actual = rows.reduce((s, r) => s + r.cells[i].actual, 0);
        const target = t.target * rows.length;
        return { method: t.name, actual, target, percent: pct(actual, target) };
      });
      const followups = rows.reduce((s, r) => s + r.total, 0);
      const data = {
        report: {
          date: new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Karachi" }).format(now),
          team, branch,
        },
        methods: targets.map((t) => ({ name: t.name, target: t.target })),
        rows,
        totals: {
          followups, minutes: rows.reduce((s, r) => s + r.minutes, 0),
          executives: rows.length, active: rows.filter((r) => r.total > 0).length, cells: totalsCells,
        },
      };
      return {
        messages: [{ data }],
        summary: `${branch} ${team}: ${rows.length} executives, ${data.totals.active} active, ${followups} follow-ups`,
        skipReason: rows.length === 0 ? `No ${team} executives found in ${branch}` : undefined,
      };
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  },
};
