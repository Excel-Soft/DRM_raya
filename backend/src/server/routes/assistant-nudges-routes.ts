import { Router, type Request, type Response } from "express";
import { pool, isDbAvailable } from "../db";
import { normalizeRole } from "../utils/role-utils";

/**
 * GET /api/assistant/nudges
 *
 * Small, personal "what needs my attention" list for the floating assistant
 * robot. Every block is best-effort (its own try/catch) so one failing query
 * never hides the rest. Read-only, light queries on small tables.
 *
 * url: a frontend path, or "home" = the user's role dashboard.
 */
type Nudge = { key: string; text: string; url: string; count: number; priority: number };

const PK_TODAY = `(now() AT TIME ZONE 'Asia/Karachi')::date`;

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

async function one(sql: string, params: any[]): Promise<any | null> {
  const r = await pool.query(sql, params);
  return r.rows[0] ?? null;
}

const router = Router();

router.get("/assistant/nudges", async (req: Request, res: Response) => {
  const user = (req as any).user;
  if (!user?.userId) return res.status(401).json({ error: "Unauthorized" });
  if (!isDbAvailable()) return res.json({ nudges: [] });

  const uid = String(user.userId);
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uid);
  const role = normalizeRole(user.activeRoleId || user.roleId);
  const nudges: Nudge[] = [];
  const safe = async (label: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e: any) {
      console.warn(`[assistant-nudges] ${label} skipped:`, e?.message || e);
    }
  };

  if (isUuid) {
    // ---- Everyone: unread notifications ----
    await safe("notifications", async () => {
      const r = await one(
        `SELECT count(*)::int AS n,
                (array_agg(message ORDER BY created_at DESC))[1] AS latest
           FROM drm.notifications
          WHERE user_id = $1::uuid AND lower(coalesce(read_status, '')) = 'unread'`,
        [uid],
      );
      const n = Number(r?.n || 0);
      if (n > 0) {
        const latest = String(r?.latest || "").replace(/\s+/g, " ").trim().slice(0, 90);
        nudges.push({
          key: "notifications",
          count: n,
          priority: 40,
          url: "/notifications",
          text: `You have ${plural(n, "unread notification", "unread notifications")}.${latest ? ` Latest: "${latest}"` : ""}`,
        });
      }
    });

    // ---- Everyone: my open tasks ----
    await safe("tasks", async () => {
      const r = await one(
        `SELECT count(*)::int AS open,
                count(*) FILTER (WHERE due_date < now())::int AS overdue,
                count(*) FILTER (WHERE (due_date AT TIME ZONE 'Asia/Karachi')::date = ${PK_TODAY})::int AS today
           FROM drm.tasks
          WHERE assigned_to_user_id = $1::uuid
            AND coalesce(is_deleted, false) = false
            AND status::text <> 'Completed'`,
        [uid],
      );
      const open = Number(r?.open || 0);
      const overdue = Number(r?.overdue || 0);
      const today = Number(r?.today || 0);
      if (open > 0) {
        const parts: string[] = [];
        if (overdue > 0) parts.push(`${overdue} overdue`);
        if (today > 0) parts.push(`${today} due today`);
        nudges.push({
          key: "tasks",
          count: open,
          priority: overdue > 0 ? 90 : today > 0 ? 80 : 30,
          url: "/pms/tasks",
          text: `You have ${plural(open, "pending task", "pending tasks")}${parts.length ? ` (${parts.join(", ")})` : ""}. Don't forget to complete them.`,
        });
      }
    });

    // ---- Everyone: today's meetings ----
    await safe("meetings", async () => {
      const r = await one(
        `SELECT count(*)::int AS n,
                (array_agg(nullif(scheduled_time, '') ORDER BY meeting_date))[1] AS first_time
           FROM drm.meetings
          WHERE (user_id = $1::uuid OR created_by = $1::uuid)
            AND status::text <> 'ended'
            AND (meeting_date AT TIME ZONE 'Asia/Karachi')::date = ${PK_TODAY}`,
        [uid],
      );
      const n = Number(r?.n || 0);
      if (n > 0) {
        nudges.push({
          key: "meetings",
          count: n,
          priority: 85,
          url: "home",
          text: `You have ${plural(n, "meeting", "meetings")} booked for today${r?.first_time ? `, the first one at ${r.first_time}` : ""}. Be ready!`,
        });
      }
    });

    // ---- Everyone: today's / overdue follow-ups ----
    await safe("follow_ups", async () => {
      // due_at is "timestamp without time zone" holding UTC (drizzle default).
      const r = await one(
        `SELECT count(*) FILTER (WHERE ((due_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Karachi')::date = ${PK_TODAY})::int AS today,
                count(*) FILTER (WHERE ((due_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Karachi')::date < ${PK_TODAY}
                                   AND due_at > now() - interval '30 days')::int AS missed
           FROM drm.follow_ups
          WHERE assigned_to = $1::uuid
            AND coalesce(is_deleted, false) = false
            AND status = 'Open'`,
        [uid],
      );
      const today = Number(r?.today || 0);
      const missed = Number(r?.missed || 0);
      if (today > 0) {
        nudges.push({
          key: "followups_today",
          count: today,
          priority: 75,
          url: "home",
          text: `You have ${plural(today, "follow-up", "follow-ups")} to do today.`,
        });
      }
      if (missed > 0) {
        nudges.push({
          key: "followups_missed",
          count: missed,
          priority: 60,
          url: "home",
          text: `${plural(missed, "follow-up is", "follow-ups are")} still open from earlier days. Please close them.`,
        });
      }
    });

    // ---- Everyone: today's appointments ----
    await safe("appointments", async () => {
      const r = await one(
        `SELECT count(*)::int AS n
           FROM drm.appointments
          WHERE assigned_to = $1::uuid
            AND coalesce(is_deleted, false) = false
            AND (starts_at AT TIME ZONE 'Asia/Karachi')::date = ${PK_TODAY}`,
        [uid],
      );
      const n = Number(r?.n || 0);
      if (n > 0) {
        nudges.push({
          key: "appointments",
          count: n,
          priority: 70,
          url: "home",
          text: `You have ${plural(n, "appointment", "appointments")} today.`,
        });
      }
    });
  }

  // ---- HOD / Super HOD approvals ----
  if (role === "hod" || role === "super_hod") {
    await safe("hod_quotations", async () => {
      const r = await one(
        `SELECT count(*)::int AS n FROM drm.quotations
          WHERE confirmed_at IS NOT NULL
            AND (hod_status IS NULL OR lower(hod_status) = 'pending')`,
        [],
      );
      const n = Number(r?.n || 0);
      if (n > 0) {
        nudges.push({
          key: "hod_quotations",
          count: n,
          priority: 88,
          url: "home",
          text: `${plural(n, "quotation is", "quotations are")} waiting for your approval.`,
        });
      }
    });
    await safe("hod_gms", async () => {
      const r = await one(
        `SELECT count(*)::int AS n FROM drm.gm_entries
          WHERE coalesce(is_deleted, false) = false AND approval_status = 'pending_hod'`,
        [],
      );
      const n = Number(r?.n || 0);
      if (n > 0) {
        nudges.push({
          key: "hod_gms",
          count: n,
          priority: 89,
          url: "home",
          text: `${plural(n, "GM is", "GMs are")} waiting for your approval.`,
        });
      }
    });
  }

  if (role === "super_hod") {
    await safe("super_hod_gms", async () => {
      const r = await one(
        `SELECT count(*)::int AS n FROM drm.gm_entries
          WHERE coalesce(is_deleted, false) = false
            AND (approval_status = 'pending_super_hod' OR update_request_status = 'pending_super_hod')`,
        [],
      );
      const n = Number(r?.n || 0);
      if (n > 0) {
        nudges.push({
          key: "super_hod_gms",
          count: n,
          priority: 87,
          url: "home",
          text: `${plural(n, "GM update request needs", "GM update requests need")} your approval.`,
        });
      }
    });
  }

  if (role === "hod" || role === "super_hod" || role === "admin") {
    await safe("leaves", async () => {
      const r = await one(`SELECT count(*)::int AS n FROM drm.leave_requests WHERE status::text = 'Pending'`, []);
      const n = Number(r?.n || 0);
      if (n > 0) {
        nudges.push({
          key: "leaves",
          count: n,
          priority: 65,
          url: "/hr/leave-request",
          text: `${plural(n, "leave request is", "leave requests are")} pending for approval.`,
        });
      }
    });
  }

  // ---- Accounts approvals ----
  if (role === "account_manager") {
    await safe("acc_gms", async () => {
      const r = await one(
        `SELECT count(*)::int AS n FROM drm.gm_entries
          WHERE coalesce(is_deleted, false) = false
            AND approval_status = 'pending_managers'
            AND coalesce(account_manager_status, 'pending') = 'pending'`,
        [],
      );
      const n = Number(r?.n || 0);
      if (n > 0) {
        nudges.push({
          key: "acc_gms",
          count: n,
          priority: 89,
          url: "home",
          text: `${plural(n, "GM is", "GMs are")} waiting for your approval in Accounts.`,
        });
      }
    });
    await safe("acc_pp_invoices", async () => {
      const r = await one(
        `SELECT count(*)::int AS n FROM drm.product_posting_invoices WHERE status = 'PENDING_ACCOUNT'`,
        [],
      );
      const n = Number(r?.n || 0);
      if (n > 0) {
        nudges.push({
          key: "acc_pp_invoices",
          count: n,
          priority: 86,
          url: "home",
          text: `${plural(n, "product posting invoice is", "product posting invoices are")} waiting for your approval.`,
        });
      }
    });
    await safe("acc_invoices", async () => {
      const r = await one(
        `SELECT count(*)::int AS n FROM drm.invoices
          WHERE coalesce(is_deleted, false) = false AND status = 'Sent'`,
        [],
      );
      const n = Number(r?.n || 0);
      if (n > 0) {
        nudges.push({
          key: "acc_invoices",
          count: n,
          priority: 55,
          url: "home",
          text: `${plural(n, "invoice is", "invoices are")} still waiting for payment.`,
        });
      }
    });
  }

  nudges.sort((a, b) => b.priority - a.priority);
  res.json({ nudges, role });
});

export default router;
