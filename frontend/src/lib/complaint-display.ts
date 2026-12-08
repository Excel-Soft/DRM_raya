/** Shared labels for complaint tickets (My Complaints + review popup). */

export type ComplaintDisplayTicket = {
  id: string;
  subject: string;
  externalReference?: string | null;
  ticketNo?: string | null;
  project?: string | null;
  detail?: string | null;
  customer?: { companyName?: string | null } | null;
  taskerName?: string | null;
  submittedByName?: string | null;
  displayStatus?: string | null;
  userStatus?: string | null;
  priority?: string;
};

export function complaintCompanyName(t: ComplaintDisplayTicket) {
  return t.customer?.companyName?.trim() || "No company linked";
}

export function complaintTicketNo(t: ComplaintDisplayTicket) {
  const ref = t.ticketNo || t.externalReference?.trim();
  if (ref) return ref;
  return `TKT-${t.id.slice(0, 8).toUpperCase()}`;
}

export function complaintProjectLabel(t: ComplaintDisplayTicket) {
  if (t.project?.trim()) return t.project.trim();
  const subj = t.subject?.trim() || "";
  if (subj && !/^\d+$/.test(subj)) return subj;
  return "—";
}

export function complaintDetailLabel(t: ComplaintDisplayTicket) {
  if (t.detail?.trim()) return t.detail.trim();
  const parts = t.subject.split("·").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) return parts[parts.length - 1];
  return "—";
}