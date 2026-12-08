import { pool } from "../db";

// Live DB columns: ticket_id (uuid), "from" (drm.support_message_from), body, sent_at.
export type SupportMessageRow = {
  id: string;
  ticketId: string;
  senderUserId: string | null;
  senderName?: string | null;
  message: string;
  createdAt: string;
  updatedAt: string;
};

function mapRow(r: any, senderUserId?: string | null): SupportMessageRow {
  const sent = r.sent_at ?? r.created_at ?? new Date().toISOString();
  return {
    id: r.id,
    ticketId: r.ticket_id,
    senderUserId: senderUserId ?? null,
    senderName: r.sender_name ?? null,
    message: r.body ?? r.message ?? "",
    createdAt: typeof sent === "string" ? sent : sent.toISOString?.() ?? String(sent),
    updatedAt: typeof sent === "string" ? sent : sent.toISOString?.() ?? String(sent),
  };
}

export class SupportMessagesRepository {
  async create(data: { ticketId: string; senderUserId?: string | null; message: string }): Promise<SupportMessageRow> {
    const fromRole = data.senderUserId ? "agent" : "system";
    const { rows } = await pool.query(
      `INSERT INTO drm.support_messages (ticket_id, "from", body)
       VALUES ($1::uuid, $2::drm.support_message_from, $3)
       RETURNING id, ticket_id, "from", body, sent_at`,
      [data.ticketId, fromRole, data.message],
    );
    return mapRow(rows[0], data.senderUserId ?? null);
  }

  async findById(id: string): Promise<SupportMessageRow | undefined> {
    const { rows } = await pool.query(
      `SELECT id, ticket_id, "from", body, sent_at FROM drm.support_messages WHERE id = $1`,
      [id],
    );
    return rows[0] ? mapRow(rows[0]) : undefined;
  }

  async findByTicketId(ticketId: string): Promise<SupportMessageRow[]> {
    const { rows } = await pool.query(
      `SELECT id, ticket_id, "from", body, sent_at
       FROM drm.support_messages
       WHERE ticket_id = $1::uuid
       ORDER BY sent_at ASC`,
      [ticketId],
    );
    return rows.map((r) => {
      const body = String(r.body ?? "");
      let senderName: string | null =
        r.from === "customer" ? "Customer" : r.from === "system" ? "System" : "Complaint Manager";
      if (body.startsWith("[Rejected assignment]")) senderName = "Assignee";
      else if (body.startsWith("[Submitted for review]")) senderName = "Executive";
      else if (body.startsWith("[Complaint Manager]")) senderName = "Complaint Manager";
      return { ...mapRow(r, null), senderName, message: body };
    });
  }

  async delete(id: string): Promise<boolean> {
    const result = await pool.query(`DELETE FROM drm.support_messages WHERE id = $1`, [id]);
    return (result.rowCount ?? 0) > 0;
  }
}

export const supportMessagesRepository = new SupportMessagesRepository();