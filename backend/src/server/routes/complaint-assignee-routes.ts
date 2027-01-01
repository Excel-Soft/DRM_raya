/**
 * Complaint assignee surface — always on (not gated by SUPPORT_MODULE_ENABLED).
 * Any authenticated user can list/respond to tickets assigned to them, and
 * creators can approve submitted work.
 */
import { Request, Response, Router } from "express";
import { ensureSupportTicketsSchema, ticketsRepository } from "../repositories/tickets.repository";
import { supportMessagesRepository } from "../repositories/support-messages.repository";
import { NotificationService } from "../services/notification-service";
import {
  attachComplaintDisplay,
  loadComplaintDisplayByTicketIds,
} from "../services/complaint-ticket-display.service";
import { pool } from "../db";

const router = Router();

void ensureSupportTicketsSchema().catch((err) =>
  console.error("support_tickets schema ensure (complaint assignee):", err),
);

const COMPLAINT_REVIEW_ROLE_BASES = new Set([
  "complaint_manager",
  "manager",
  "hod",
  "super_hod",
  "admin",
  "super_admin",
]);

function callerId(req: Request): string {
  return String((req as any).user?.userId || (req as any).user?.id || "").trim();
}

function callerRoleIds(req: Request): string[] {
  const u = (req as any).user;
  const out = new Set<string>();
  for (const raw of [u?.activeRoleId, u?.roleId, u?.role]) {
    if (raw) out.add(String(raw).toLowerCase());
  }
  if (Array.isArray(u?.roles)) {
    for (const r of u.roles) out.add(String(r).toLowerCase());
  }
  return [...out];
}

function canManageComplaintReviews(req: Request): boolean {
  return callerRoleIds(req).some((r) => {
    const base = r.replace(/_l\d+$/i, "");
    return COMPLAINT_REVIEW_ROLE_BASES.has(base) || COMPLAINT_REVIEW_ROLE_BASES.has(r);
  });
}

async function enrichTickets<T extends { id: string; subject: string; externalReference?: string | null }>(tickets: T[]) {
  const map = await loadComplaintDisplayByTicketIds(tickets.map((t) => t.id));
  return tickets.map((t) => attachComplaintDisplay(t, map[t.id]));
}

async function userDisplayName(userId: string): Promise<string> {
  const { rows } = await pool.query<{ n: string }>(
    `SELECT COALESCE(NULLIF(btrim(full_name), ''), NULLIF(btrim(name), ''), 'Staff') AS n
     FROM drm.users WHERE id::text = $1 LIMIT 1`,
    [userId],
  );
  return rows[0]?.n || "Staff";
}

router.get("/assignments/pending", async (req: Request, res: Response) => {
  try {
    const userId = callerId(req);
    if (!userId) return res.status(401).json({ error: "Not authenticated" });
    const tickets = await enrichTickets(await ticketsRepository.findPendingAssignmentsForUser(userId));
    res.json(tickets);
  } catch (error) {
    console.error("[my-complaints] pending assignments:", error);
    res.status(500).json({ error: "Failed to fetch pending assignments" });
  }
});

router.get("/assignments/accepted", async (req: Request, res: Response) => {
  try {
    const userId = callerId(req);
    if (!userId) return res.status(401).json({ error: "Not authenticated" });
    const tickets = await enrichTickets(await ticketsRepository.findAcceptedForUser(userId));
    res.json(tickets);
  } catch (error) {
    console.error("[my-complaints] accepted assignments:", error);
    res.status(500).json({ error: "Failed to fetch accepted assignments" });
  }
});

router.get("/all", async (req: Request, res: Response) => {
  try {
    const userId = callerId(req);
    if (!userId) return res.status(401).json({ error: "Not authenticated" });
    const tickets = await enrichTickets(await ticketsRepository.findAllForUser(userId));
    res.json(tickets);
  } catch (error) {
    console.error("[my-complaints] list all:", error);
    res.status(500).json({ error: "Failed to fetch complaints" });
  }
});

router.post("/tickets/:id/accept", async (req: Request, res: Response) => {
  try {
    const userId = callerId(req);
    if (!userId) return res.status(401).json({ error: "Not authenticated" });
    const updated = await ticketsRepository.acceptAssignment(req.params.id, userId);
    if (!updated) return res.status(404).json({ error: "Ticket not found or not assigned to you" });
    res.json(updated);
  } catch (error) {
    console.error("[my-complaints] accept:", error);
    res.status(500).json({ error: "Failed to accept assignment" });
  }
});

router.post("/tickets/:id/reject", async (req: Request, res: Response) => {
  try {
    const userId = callerId(req);
    if (!userId) return res.status(401).json({ error: "Not authenticated" });
    const updated = await ticketsRepository.rejectAssignment(req.params.id, userId);
    if (!updated) return res.status(404).json({ error: "Ticket not found or not assigned to you" });

    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    if (!reason) {
      return res.status(400).json({ error: "Rejection reason is required" });
    }
    try {
      await supportMessagesRepository.create({
        ticketId: req.params.id,
        senderUserId: userId,
        message: `[Rejected assignment] ${reason}`,
      });
    } catch (msgErr) {
      console.error("[my-complaints] reject message (non-fatal):", msgErr);
    }

    const full = await ticketsRepository.findById(req.params.id);
    const who = await userDisplayName(userId);
    const label = full?.customer?.companyName?.trim() || "Customer";
    const subj = String(full?.subject || "Complaint").trim().slice(0, 100);
    const note = reason.slice(0, 200);
    NotificationService.notifyRole(
      "complaint_manager",
      `${who} rejected complaint: ${label} — ${subj}. Reason: ${note}`,
      "WARNING",
      {
        targetUrl: "/dashboard/complaint-manager",
        module: "complaints",
        entityType: "support_ticket",
        entityId: req.params.id,
      },
    ).catch((err) => console.error("[my-complaints] notify CM on reject:", err));

    res.json(updated);
  } catch (error) {
    console.error("[my-complaints] reject:", error);
    res.status(500).json({ error: "Failed to reject assignment" });
  }
});

router.post("/tickets/:id/submit", async (req: Request, res: Response) => {
  try {
    const userId = callerId(req);
    if (!userId) return res.status(401).json({ error: "Not authenticated" });
    const comment = typeof req.body?.comment === "string" ? req.body.comment.trim() : "";
    if (!comment) {
      return res.status(400).json({ error: "Comment is required when submitting a resolved complaint" });
    }

    const updated = await ticketsRepository.submitForReview(req.params.id, userId);
    if (!updated) return res.status(404).json({ error: "Ticket not found or not assigned to you" });

    try {
      await supportMessagesRepository.create({
        ticketId: updated.id,
        senderUserId: userId,
        message: `[Submitted for review] ${comment}`,
      });
    } catch (msgErr) {
      console.error("[my-complaints] submit message (non-fatal):", msgErr);
    }

    const who = await userDisplayName(userId);
    const full = await ticketsRepository.findById(updated.id);
    const label = full?.customer?.companyName?.trim() || "Customer";
    const display = (await loadComplaintDisplayByTicketIds([updated.id]))[updated.id];
    const project = display?.project || "";
    const msg = `${who} resolved complaint: ${label}${project ? ` (${project})` : ""}. Comment: ${comment.slice(0, 220)}`;

    NotificationService.notifyRole("complaint_manager", msg, "WARNING", {
      targetUrl: "/dashboard/complaint-manager",
      module: "complaints",
      entityType: "support_ticket",
      entityId: updated.id,
    }).catch((err) => console.error("[my-complaints] notify CM on submit:", err));

    if (updated.createdBy && updated.createdBy !== userId) {
      NotificationService.createNotification({
        userId: updated.createdBy,
        message: msg,
        type: "WARNING",
        module: "complaints",
        entityType: "support_ticket",
        entityId: updated.id,
        targetUrl: "/dashboard/complaint-manager",
        priority: "high",
      }).catch((err) => console.error("[my-complaints] notify creator on submit:", err));
    }

    res.json(updated);
  } catch (error) {
    console.error("[my-complaints] submit:", error);
    res.status(500).json({ error: "Failed to submit ticket" });
  }
});

router.get("/submissions/pending-review", async (req: Request, res: Response) => {
  try {
    const userId = callerId(req);
    if (!userId) return res.status(401).json({ error: "Not authenticated" });
    // Only the person who CREATED the ticket (service / support manager) gets the
    // "Complaint resolved — your review" popup. HOD / Super HOD / managers no longer
    // see everyone's reviews here; they can still approve from the complaint pages.
    const tickets = await enrichTickets(await ticketsRepository.findPendingReviews(userId, false));
    res.json(tickets);
  } catch (error) {
    console.error("[my-complaints] pending review:", error);
    res.status(500).json({ error: "Failed to fetch pending reviews" });
  }
});

router.post("/tickets/:id/approve", async (req: Request, res: Response) => {
  try {
    const userId = callerId(req);
    if (!userId) return res.status(401).json({ error: "Not authenticated" });
    const cmView = canManageComplaintReviews(req);
    const updated = await ticketsRepository.approveReview(req.params.id, userId, cmView);
    if (!updated) {
      return res.status(404).json({ error: "Ticket not found or you cannot approve this review" });
    }
    res.json(updated);
  } catch (error) {
    console.error("[my-complaints] approve:", error);
    res.status(500).json({ error: "Failed to approve ticket" });
  }
});

export default router;