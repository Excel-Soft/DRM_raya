import { db, pool } from "../db";
import { supportTickets, customers, users, type SupportTicket, type InsertSupportTicket } from "@shared/schema";
import { eq, and, or, desc, isNull, isNotNull, ne, inArray, sql } from "drizzle-orm";
import { notifyComplaintAssignedToUser } from "../services/complaint-notification.service";

export type TicketWithRelations = SupportTicket & {
  customer?: typeof customers.$inferSelect;
  assignedTo?: typeof users.$inferSelect;
};

let ensured = false;
export async function ensureSupportTicketsSchema() {
  if (ensured) return;
  const ddl = `
    alter table drm.support_tickets add column if not exists assigned_to_user_id uuid;
    alter table drm.support_tickets add column if not exists data_send integer default 0;
    alter table drm.support_tickets add column if not exists external_reference text;
    alter table drm.support_tickets add column if not exists is_deleted boolean default false;
    alter table drm.support_tickets add column if not exists assignment_status text default 'pending';
    alter table drm.support_tickets add column if not exists review_status text default 'none';
    update drm.support_tickets set assignment_status = 'pending' where assignment_status is null;
    update drm.support_tickets set review_status = 'none' where review_status is null;
    alter table drm.support_tickets alter column assignment_status set default 'pending';
    alter table drm.support_tickets alter column review_status set default 'none';
  `;
  try {
    await pool.query(ddl);
    try {
      await pool.query(`ALTER TYPE drm.support_ticket_status ADD VALUE IF NOT EXISTS 'Closed'`);
    } catch {
      /* enum may already exist or PG version lacks IF NOT EXISTS */
    }
    ensured = true;
  } catch (err) {
    console.error("Failed ensuring support_tickets schema:", err);
    throw err;
  }
}

export class TicketsRepository {
  async create(data: InsertSupportTicket): Promise<SupportTicket> {
    await ensureSupportTicketsSchema();
    const payload = { ...data };
    if (payload.assignedToUserId && !payload.assignmentStatus) {
      payload.assignmentStatus = "pending";
    }
    const [ticket] = await db.insert(supportTickets).values(payload).returning();
    if (ticket.assignedToUserId) {
      const full = await this.findById(ticket.id);
      notifyComplaintAssignedToUser({
        assigneeUserId: ticket.assignedToUserId,
        ticketId: ticket.id,
        subject: ticket.subject,
        companyName: full?.customer?.companyName,
      }).catch((err) => console.error("[tickets] notify on create:", err));
    }
    return ticket;
  }

  async findById(id: string): Promise<TicketWithRelations | undefined> {
    await ensureSupportTicketsSchema();
    const [result] = await db
      .select()
      .from(supportTickets)
      .leftJoin(customers, eq(supportTickets.customerId, customers.id))
      .leftJoin(users, eq(supportTickets.assignedToUserId, users.id))
      .where(eq(supportTickets.id, id));

    if (!result) return undefined;

    return {
      ...result.support_tickets,
      customer: result.customers || undefined,
      assignedTo: result.users || undefined,
    };
  }

  async findAll(filters?: {
    status?: string;
    channel?: string;
    priority?: string;
    customerId?: string;
    assignedToUserId?: string;
  }): Promise<TicketWithRelations[]> {
    await ensureSupportTicketsSchema();
    const conditions: any[] = [];

    if (filters?.status) {
      conditions.push(eq(supportTickets.status, filters.status as any));
    }

    if (filters?.channel) {
      conditions.push(eq(supportTickets.channel, filters.channel as any));
    }

    if (filters?.priority) {
      conditions.push(eq(supportTickets.priority, filters.priority as any));
    }

    if (filters?.customerId) {
      conditions.push(eq(supportTickets.customerId, filters.customerId));
    }

    if (filters?.assignedToUserId) {
      conditions.push(eq(supportTickets.assignedToUserId, filters.assignedToUserId));
    }

    const results = await db
      .select()
      .from(supportTickets)
      .leftJoin(customers, eq(supportTickets.customerId, customers.id))
      .leftJoin(users, eq(supportTickets.assignedToUserId, users.id))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(supportTickets.createdAt));

    return results.map((row) => ({
      ...row.support_tickets,
      customer: row.customers || undefined,
      assignedTo: row.users || undefined,
    }));
  }

  async update(id: string, data: Partial<InsertSupportTicket>): Promise<SupportTicket | undefined> {
    await ensureSupportTicketsSchema();
    const [updated] = await db
      .update(supportTickets)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(supportTickets.id, id))
      .returning();
    return updated;
  }

  async delete(id: string): Promise<boolean> {
    await ensureSupportTicketsSchema();
    const result = await db.delete(supportTickets).where(eq(supportTickets.id, id));
    return result.rowCount! > 0;
  }

  async updateStatus(id: string, status: string): Promise<SupportTicket | undefined> {
    await ensureSupportTicketsSchema();
    const [updated] = await db
      .update(supportTickets)
      .set({ status: status as any, updatedAt: new Date() })
      .where(eq(supportTickets.id, id))
      .returning();
    return updated;
  }

  async assignTicket(id: string, userId: string): Promise<SupportTicket | undefined> {
    await ensureSupportTicketsSchema();
    const [updated] = await db
      .update(supportTickets)
      // A (re)assignment always resets acknowledgment — the new assignee
      // gets the sticky popup again, same as on initial creation.
      .set({ assignedToUserId: userId, assignmentStatus: "pending", updatedAt: new Date() })
      .where(eq(supportTickets.id, id))
      .returning();
    if (updated?.assignedToUserId) {
      const full = await this.findById(id);
      notifyComplaintAssignedToUser({
        assigneeUserId: updated.assignedToUserId,
        ticketId: updated.id,
        subject: updated.subject,
        companyName: full?.customer?.companyName,
      }).catch((err) => console.error("[tickets] notify on assign:", err));
    }
    return updated;
  }

  async findPendingAssignmentsForUser(userId: string): Promise<TicketWithRelations[]> {
    await ensureSupportTicketsSchema();
    const results = await db
      .select()
      .from(supportTickets)
      .leftJoin(customers, eq(supportTickets.customerId, customers.id))
      .leftJoin(users, eq(supportTickets.assignedToUserId, users.id))
      .where(and(
        eq(supportTickets.assignedToUserId, userId),
        eq(supportTickets.assignmentStatus, "pending"),
      ))
      .orderBy(desc(supportTickets.createdAt));

    return results.map((row) => ({
      ...row.support_tickets,
      customer: row.customers || undefined,
      assignedTo: row.users || undefined,
    }));
  }

  async findAcceptedForUser(userId: string): Promise<TicketWithRelations[]> {
    await ensureSupportTicketsSchema();
    const results = await db
      .select()
      .from(supportTickets)
      .leftJoin(customers, eq(supportTickets.customerId, customers.id))
      .leftJoin(users, eq(supportTickets.assignedToUserId, users.id))
      .where(and(
        or(
          and(eq(supportTickets.assignedToUserId, userId), eq(supportTickets.assignmentStatus, "accepted")),
          // Migrated legacy complaints: assignee stored as created_by, no formal assignment row.
          and(
            eq(supportTickets.createdBy, userId),
            isNull(supportTickets.assignedToUserId),
            inArray(supportTickets.status, ["Open", "InProgress"]),
          ),
        ),
      ))
      .orderBy(desc(supportTickets.createdAt));

    return results.map((row) => ({
      ...row.support_tickets,
      customer: row.customers || undefined,
      assignedTo: row.users || undefined,
    }));
  }

  /** All complaints linked to this user (assignee or legacy owner), newest first. */
  async findAllForUser(userId: string, limit = 150): Promise<TicketWithRelations[]> {
    await ensureSupportTicketsSchema();
    const { rows } = await pool.query<{
      id: string;
      customer_id: string | null;
      created_by: string;
      channel: string;
      subject: string;
      status: string;
      priority: string;
      assigned_to_user_id: string | null;
      assignment_status: string;
      review_status: string;
      data_send: number;
      external_reference: string | null;
      is_deleted: boolean | null;
      created_at: Date;
      updated_at: Date;
      company_name: string | null;
      assignee_name: string | null;
    }>(
      `
      SELECT
        t.id,
        t.customer_id,
        t.created_by,
        t.channel::text,
        t.subject,
        t.status::text,
        t.priority::text,
        t.assigned_to_user_id,
        t.assignment_status,
        t.review_status,
        t.data_send,
        t.external_reference,
        t.is_deleted,
        t.created_at,
        t.updated_at,
        COALESCE(NULLIF(btrim(c.company_name), ''), NULLIF(btrim(c.account_name), '')) AS company_name,
        COALESCE(NULLIF(btrim(u.full_name), ''), NULLIF(btrim(u.name), '')) AS assignee_name
      FROM drm.support_tickets t
      LEFT JOIN drm.customers c ON c.id = t.customer_id
      LEFT JOIN drm.users u ON u.id::text = t.assigned_to_user_id::text
      WHERE coalesce(t.is_deleted, false) = false
        AND (
          t.assigned_to_user_id::text = $1
          OR t.created_by::text = $1
        )
      ORDER BY t.created_at DESC
      LIMIT $2
      `,
      [userId, limit],
    );

    return rows.map((r) => ({
      id: r.id,
      customerId: r.customer_id,
      createdBy: r.created_by,
      channel: r.channel as SupportTicket["channel"],
      subject: r.subject,
      status: r.status as SupportTicket["status"],
      priority: r.priority as SupportTicket["priority"],
      assignedToUserId: r.assigned_to_user_id,
      assignmentStatus: r.assignment_status,
      reviewStatus: r.review_status,
      dataSend: r.data_send,
      externalReference: r.external_reference,
      isDeleted: r.is_deleted ?? false,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      customer: r.company_name ? { companyName: r.company_name } as typeof customers.$inferSelect : undefined,
      assignedTo: r.assignee_name ? { name: r.assignee_name } as typeof users.$inferSelect : undefined,
    }));
  }

  // Ownership-checked: only the assignee themselves can accept/reject their
  // own pending assignment. Returns undefined if not found or not theirs.
  async acceptAssignment(id: string, userId: string): Promise<SupportTicket | undefined> {
    await ensureSupportTicketsSchema();
    const [updated] = await db
      .update(supportTickets)
      .set({ assignmentStatus: "accepted", status: "InProgress", updatedAt: new Date() })
      .where(and(
        eq(supportTickets.id, id),
        eq(supportTickets.assignedToUserId, userId),
        eq(supportTickets.assignmentStatus, "pending"),
      ))
      .returning();
    return updated;
  }

  async rejectAssignment(id: string, userId: string): Promise<SupportTicket | undefined> {
    await ensureSupportTicketsSchema();
    const [updated] = await db
      .update(supportTickets)
      // Unassign on reject so the ticket is free to be handed to someone else.
      .set({ assignmentStatus: "rejected", assignedToUserId: null, updatedAt: new Date() })
      .where(and(
        eq(supportTickets.id, id),
        eq(supportTickets.assignedToUserId, userId),
        eq(supportTickets.assignmentStatus, "pending"),
      ))
      .returning();
    return updated;
  }

  // The assignee marks their accepted ticket as done — moves it from
  // "InProgress" to "Resolved" and flags reviewStatus "pending" so the
  // ticket's creator (the complaint manager) gets a sticky approval popup.
  // Ownership-checked: only the assignee can submit their own ticket.
  async submitForReview(id: string, userId: string): Promise<SupportTicket | undefined> {
    await ensureSupportTicketsSchema();
    const [updated] = await db
      .update(supportTickets)
      .set({ status: "Resolved", reviewStatus: "pending", updatedAt: new Date() })
      .where(and(
        eq(supportTickets.id, id),
        or(
          and(eq(supportTickets.assignedToUserId, userId), eq(supportTickets.assignmentStatus, "accepted")),
          and(eq(supportTickets.createdBy, userId), isNull(supportTickets.assignedToUserId)),
        ),
      ))
      .returning();
    return updated;
  }

  // Tickets this user created that are waiting on their approval after the
  // assignee submitted them (drives the sticky approval popup).
  /**
   * Tickets awaiting final approval after assignee submit.
   * Complaint managers see the full queue; other users only see tickets they
   * created where a *different* user was assignee (avoids legacy self-review loops).
   */
  async findPendingReviews(userId: string, complaintManagerView: boolean): Promise<TicketWithRelations[]> {
    await ensureSupportTicketsSchema();
    const results = await db
      .select()
      .from(supportTickets)
      .leftJoin(customers, eq(supportTickets.customerId, customers.id))
      .leftJoin(users, eq(supportTickets.assignedToUserId, users.id))
      .where(
        complaintManagerView
          ? eq(supportTickets.reviewStatus, "pending")
          : and(
              eq(supportTickets.createdBy, userId),
              eq(supportTickets.reviewStatus, "pending"),
              isNotNull(supportTickets.assignedToUserId),
              // Live DB: assigned_to_user_id is uuid, created_by is varchar — compare as text.
              sql`${supportTickets.assignedToUserId}::text <> ${supportTickets.createdBy}::text`,
            ),
      )
      .orderBy(desc(supportTickets.createdAt));

    return results.map((row) => ({
      ...row.support_tickets,
      customer: row.customers || undefined,
      assignedTo: row.users || undefined,
    }));
  }

  /** @deprecated use findPendingReviews */
  async findPendingReviewForCreator(userId: string): Promise<TicketWithRelations[]> {
    return this.findPendingReviews(userId, false);
  }

  async approveReview(id: string, userId: string, complaintManagerView: boolean): Promise<SupportTicket | undefined> {
    await ensureSupportTicketsSchema();
    const existing = await this.findById(id);
    if (!existing || existing.reviewStatus !== "pending") return undefined;

    const isCreatorDifferentAssignee =
      existing.createdBy === userId &&
      existing.assignedToUserId &&
      existing.assignedToUserId !== existing.createdBy;
    const allowed = complaintManagerView || isCreatorDifferentAssignee;
    if (!allowed) return undefined;

    // Live DB enum may not include "Closed" — keep status Resolved and mark review approved.
    const [updated] = await db
      .update(supportTickets)
      .set({ reviewStatus: "approved", status: "Resolved", updatedAt: new Date() })
      .where(and(eq(supportTickets.id, id), eq(supportTickets.reviewStatus, "pending")))
      .returning();
    return updated;
  }

  async markDataSent(id: string): Promise<SupportTicket | undefined> {
    await ensureSupportTicketsSchema();
    const [updated] = await db
      .update(supportTickets)
      .set({ dataSend: 1, updatedAt: new Date() })
      .where(eq(supportTickets.id, id))
      .returning();
    return updated;
  }
}

export const ticketsRepository = new TicketsRepository();
