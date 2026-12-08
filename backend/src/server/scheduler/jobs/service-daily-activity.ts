// Replaces old DRM emails/dailytaskemail_ser_dep_sialkot.php (17:05): each service executive's
// follow-ups today per contact method against the role-29 day target, with minutes per method
// and the total out of the 8-hour (480 minute) day.
// Data: the Sales/Service daily activity job (sales-daily-activity.ts) with team "Service":
// drm.follow_ups made in this app + the old DRM's day book for the same day; executives are
// drm.users with role_id 29 (like the old `roleId=29`), active only. Targets come from
// legacy_archive.webxl_day_target (role 29), minutes per method from webxl_attribute refId 8.
import { pool } from "../../db";
import type { JobBuildResult } from "../job-types";
import { catalogJob } from "./old-email-catalog";
import { salesDailyActivityJob } from "./sales-daily-activity";

const norm = (m: string) => String(m || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const round2 = (n: number) => Math.round(n * 100) / 100;

export const serviceDailyActivityJob = catalogJob("service_daily_activity", async ({ options, now }): Promise<JobBuildResult> => {
  const branch = ["Sialkot", "Lahore", "All"].includes(options.branch) ? options.branch : "Sialkot";
  const base = await salesDailyActivityJob.build({ options: { team: "Service", branch }, now });
  const src = base.messages[0]?.data as any;

  const client = await pool.connect();
  let minutesPer: Map<string, number>;
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = 20000");
    minutesPer = new Map((await client.query<{ name: string; time: string }>(
      `SELECT name, time FROM legacy_archive.webxl_attribute WHERE "refId" = '8'`)).rows
      .map((r) => [norm(r.name), Number(r.time) || 0] as [string, number]));
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  const methods: { name: string; target: number }[] = src?.methods ?? [];
  const rows = (src?.rows ?? []).map((r: any) => {
    // Like the PHP: only the target methods count towards the spent time.
    const cells = methods.map((m, i) => {
      const actual = Number(r.cells?.[i]?.actual) || 0;
      return {
        target: m.target,
        actual,
        percent: m.target > 0 ? Math.round((actual / m.target) * 100) : 0,
        minutes: round2(actual * (minutesPer.get(norm(m.name)) || 0)),
      };
    });
    return { name: r.name, totalMinutes: round2(cells.reduce((s, c) => s + c.minutes, 0)), cells };
  });

  const data = {
    report: { date: src?.report?.date ?? "", branch },
    workday: { hours: 8, minutes: 480 },
    // PHP: str_replace('(', '', mb_strimwidth($method, 0, 16))
    methods: methods.map((m) => ({ name: m.name.slice(0, 16).replace(/\(/g, "") })),
    rows,
  };
  const active = rows.filter((r: any) => r.cells.some((c: any) => c.actual > 0)).length;
  return {
    messages: [{ data }],
    summary: `${branch} Service: ${rows.length} executives, ${active} active, ${src?.totals?.followups ?? 0} follow-ups`,
    skipReason: base.skipReason,
  };
});
