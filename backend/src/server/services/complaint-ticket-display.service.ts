import { pool } from "../db";

export type ComplaintDisplayFields = {
  project: string | null;
  detail: string | null;
  userStatus: string | null;
  displayStatus: string | null;
  taskerName: string | null;
  submittedByName: string | null;
  externalReference: string | null;
  ticketNo: string;
};

type DisplayRow = {
  id: string;
  subject: string;
  status: string;
  external_reference: string | null;
  assignment_status: string | null;
  company_name: string | null;
  assignee_name: string | null;
  creator_name: string | null;
  legacy_detail: string | null;
  person_status: string | null;
  legacy_status: string | null;
  project_name: string | null;
};

export function parseSubjectParts(subject: string): { project: string | null; detail: string | null } {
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
    return { project: /^\d+$/.test(parts[0]) ? null : parts[0], detail: /^\d+$/.test(parts[0]) ? null : parts[0] };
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
    case "pending":
      return "Pending";
    default:
      return "Pending";
  }
}

function mapRow(r: DisplayRow): ComplaintDisplayFields {
  const parsed = parseSubjectParts(r.subject);
  const project =
    r.project_name?.trim() ||
    parsed.project ||
    (r.subject?.trim() && !/^\d+$/.test(r.subject.trim()) ? r.subject.trim() : null);
  const detail = r.legacy_detail?.trim() || parsed.detail || null;
  const taskerName = r.assignee_name?.trim() || r.creator_name?.trim() || null;
  const submittedByName = r.assignee_name?.trim() || r.creator_name?.trim() || null;
  const ref = r.external_reference?.trim() || null;
  const ticketNo = ref || `TKT-${r.id.slice(0, 8).toUpperCase()}`;

  return {
    project,
    detail,
    userStatus: mapUserStatus(r.person_status, r.assignment_status),
    displayStatus: mapStatusForDisplay(r.status, r.legacy_status),
    taskerName,
    submittedByName,
    externalReference: ref,
    ticketNo,
  };
}

const DISPLAY_SELECT = `
  SELECT
    t.id::text AS id,
    t.subject,
    t.status::text AS status,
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
`;

export async function loadComplaintDisplayByTicketIds(ids: string[]): Promise<Record<string, ComplaintDisplayFields>> {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return {};
  const { rows } = await pool.query<DisplayRow>(`${DISPLAY_SELECT} WHERE t.id = ANY($1::uuid[])`, [uniq]);
  const out: Record<string, ComplaintDisplayFields> = {};
  for (const r of rows) out[r.id] = mapRow(r);
  return out;
}

export function attachComplaintDisplay<T extends { id: string; subject: string; externalReference?: string | null }>(
  ticket: T,
  display?: ComplaintDisplayFields,
): T & ComplaintDisplayFields {
  const parsed = parseSubjectParts(ticket.subject);
  const fallbackNo =
    ticket.externalReference?.trim() || `TKT-${ticket.id.slice(0, 8).toUpperCase()}`;
  return {
    ...ticket,
    project: display?.project ?? parsed.project,
    detail: display?.detail ?? parsed.detail,
    userStatus: display?.userStatus ?? "Pending",
    displayStatus: display?.displayStatus ?? "Pending",
    taskerName: display?.taskerName ?? null,
    submittedByName: display?.submittedByName ?? null,
    externalReference: display?.externalReference ?? ticket.externalReference ?? null,
    ticketNo: display?.ticketNo ?? fallbackNo,
  };
}