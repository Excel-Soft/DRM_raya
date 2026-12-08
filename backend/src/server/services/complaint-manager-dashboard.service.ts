import { pool } from "../db";

export type ComplaintManagerTicketDto = {
  id: string;
  subject: string;
  status: string;
  priority: string;
  channel: string;
  createdAt: string;
  externalReference: string | null;
  customer: { companyName?: string | null } | null;
  assignedTo: { name?: string | null } | null;
  /** Service / project label (legacy service name or parsed from subject). */
  project: string | null;
  /** Complaint detail text. */
  detail: string | null;
  /** Legacy person_status or assignment acknowledgment label. */
  userStatus: string | null;
  /** Row status for display (Pending, Resolved, …). */
  displayStatus: string | null;
  /** Handler name — assignee, or legacy owner (created_by). */
  taskerName: string | null;
};

function periodWhere(period: string): string {
  const p = (period || "LD").toUpperCase();
  if (p === "WC") {
    return `AND t.created_at >= (NOW() AT TIME ZONE 'Asia/Karachi') - INTERVAL '7 days'`;
  }
  if (p === "MN") {
    return `AND t.created_at >= (NOW() AT TIME ZONE 'Asia/Karachi') - INTERVAL '30 days'`;
  }
  return "";
}

export async function fetchComplaintManagerStats(period: string) {
  const periodFilter = periodWhere(period);
  const { rows } = await pool.query<{
    total: string;
    pending: string;
    resolved: string;
    high_priority: string;
  }>(
    `
    SELECT
      count(*)::text AS total,
      count(*) FILTER (WHERE t.status::text IN ('Open', 'InProgress'))::text AS pending,
      count(*) FILTER (WHERE t.status::text IN ('Resolved', 'Closed'))::text AS resolved,
      count(*) FILTER (WHERE t.priority::text = 'High')::text AS high_priority
    FROM drm.support_tickets t
    WHERE coalesce(t.is_deleted, false) = false
      ${periodFilter}
    `,
  );
  const row = rows[0];
  return {
    totalTickets: Number(row?.total ?? 0),
    pending: Number(row?.pending ?? 0),
    resolved: Number(row?.resolved ?? 0),
    highPriority: Number(row?.high_priority ?? 0),
  };
}

type TicketRow = {
  id: string;
  subject: string;
  status: string;
  priority: string;
  channel: string;
  created_at: Date;
  external_reference: string | null;
  company_name: string | null;
  assignee_name: string | null;
  creator_name: string | null;
  legacy_detail: string | null;
  person_status: string | null;
  legacy_status: string | null;
  project_name: string | null;
  assignment_status: string | null;
};

function parseSubjectParts(subject: string): { project: string | null; detail: string | null } {
  const parts = String(subject || "")
    .split("·")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length >= 3) {
    return { project: parts.slice(0, 2).join(" · "), detail: parts.slice(2).join(" · ") };
  }
  if (parts.length === 2) {
    return { project: parts[0], detail: parts[1] };
  }
  if (parts.length === 1) {
    return { project: parts[0], detail: parts[0] };
  }
  return { project: null, detail: null };
}

function mapStatusForDisplay(status: string, legacyStatus: string | null): string {
  const legacy = legacyStatus?.trim();
  if (legacy) return legacy;
  switch (status) {
    case "Open":
    case "InProgress":
      return "Pending";
    case "Resolved":
      return "Resolved";
    case "Closed":
      return "Closed";
    case "Failed":
      return "Failed";
    default:
      return status;
  }
}

function mapUserStatus(personStatus: string | null, assignmentStatus: string | null): string {
  if (assignmentStatus === "rejected") return "Rejected";
  const legacy = personStatus?.trim();
  if (legacy) return legacy;
  switch (assignmentStatus) {
    case "accepted":
      return "Received";
    case "rejected":
      return "Rejected";
    case "pending":
      return "Pending";
    default:
      return "Pending";
  }
}

function mapTicketRows(rows: TicketRow[]): ComplaintManagerTicketDto[] {
  return rows.map((r) => {
    const parsed = parseSubjectParts(r.subject);
    const project =
      r.project_name?.trim() ||
      parsed.project ||
      (r.subject?.trim() && !/^\d+$/.test(r.subject.trim()) ? r.subject.trim() : null);
    const detail = r.legacy_detail?.trim() || parsed.detail || null;
    const taskerName = r.assignee_name?.trim() || r.creator_name?.trim() || null;

    return {
      id: r.id,
      subject: r.subject,
      status: r.status,
      priority: r.priority,
      channel: r.channel,
      createdAt: r.created_at.toISOString(),
      externalReference: r.external_reference,
      customer: r.company_name ? { companyName: r.company_name } : null,
      assignedTo: taskerName ? { name: taskerName } : null,
      project,
      detail,
      userStatus: mapUserStatus(r.person_status, r.assignment_status),
      displayStatus: mapStatusForDisplay(r.status, r.legacy_status),
      taskerName,
    };
  });
}

export async function fetchComplaintManagerTickets(): Promise<ComplaintManagerTicketDto[]> {
  const { rows } = await pool.query<TicketRow>(
    `
    SELECT
      t.id::text,
      t.subject,
      t.status::text,
      t.priority::text,
      t.channel::text,
      t.created_at,
      t.external_reference,
      t.assignment_status,
      COALESCE(NULLIF(btrim(c.company_name), ''), NULLIF(btrim(c.account_name), '')) AS company_name,
      COALESCE(NULLIF(btrim(u.full_name), ''), NULLIF(btrim(u.name), '')) AS assignee_name,
      COALESCE(NULLIF(btrim(uc.full_name), ''), NULLIF(btrim(uc.name), '')) AS creator_name,
      NULLIF(btrim(lc.detail), '') AS legacy_detail,
      NULLIF(btrim(lc.person_status), '') AS person_status,
      NULLIF(btrim(lc.status), '') AS legacy_status,
      COALESCE(
        NULLIF(btrim(svc.name), ''),
        NULLIF(btrim(drm_svc.name), ''),
        CASE
          WHEN lc.service IS NOT NULL AND btrim(lc.service::text) <> '' AND lc.service::text !~ '^[0-9]+$'
            THEN btrim(lc.service::text)
          ELSE NULL
        END
      ) AS project_name
    FROM drm.support_tickets t
    LEFT JOIN drm.customers c ON c.id = t.customer_id
    LEFT JOIN drm.users u ON u.id::text = t.assigned_to_user_id::text
    LEFT JOIN drm.users uc ON uc.id::text = t.created_by::text
    LEFT JOIN legacy_archive.webxl_complaints lc ON lc.ticket_no = t.external_reference
    LEFT JOIN legacy_archive.webxl_quotation_services svc ON svc.id::text = btrim(lc.service::text)
    LEFT JOIN drm.services drm_svc ON drm_svc.id::text = btrim(lc.service::text)
    WHERE coalesce(t.is_deleted, false) = false
    ORDER BY t.created_at DESC
    `,
  );
  return mapTicketRows(rows);
}