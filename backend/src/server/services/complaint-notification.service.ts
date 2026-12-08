import { pool } from "../db";
import { NotificationService } from "./notification-service";

/** In-app bell notification for the user a complaint ticket was assigned to. */
export async function notifyComplaintAssignedToUser(opts: {
  assigneeUserId: string;
  ticketId: string;
  subject: string;
  companyName?: string | null;
}): Promise<void> {
  const assigneeUserId = String(opts.assigneeUserId || "").trim();
  if (!assigneeUserId) return;

  const label = opts.companyName?.trim() || "Customer";
  const subj = String(opts.subject || "Complaint").trim().slice(0, 120);
  const message = `New complaint assigned to you: ${label} — ${subj}`;
  const targetUrl = "/dashboard";

  const input = {
    userId: assigneeUserId,
    message,
    type: "WARNING",
    module: "complaints",
    entityType: "support_ticket",
    entityId: opts.ticketId,
    targetUrl,
    priority: "high",
  };

  try {
    await NotificationService.notify(input);
    return;
  } catch (err) {
    console.error("[complaint-notify] NotificationService.notify failed:", err);
  }

  await pool.query(
    `INSERT INTO drm.notifications
       (user_id, message, type, read_status, target_url, link, module, entity_type, entity_id, priority)
     VALUES ($1::uuid, $2, $3, 'UNREAD', $4, $4, $5, $6, $7, $8)`,
    [assigneeUserId, message, "WARNING", targetUrl, "complaints", "support_ticket", opts.ticketId, "high"],
  );
}