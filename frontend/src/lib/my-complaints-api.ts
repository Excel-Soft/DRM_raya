/** Complaint assignee API (not gated by VITE_SUPPORT_MODULE_ENABLED). */
export const MY_COMPLAINTS = {
  pending: "/api/my-complaints/assignments/pending",
  accepted: "/api/my-complaints/assignments/accepted",
  pendingReview: "/api/my-complaints/submissions/pending-review",
  all: "/api/my-complaints/all",
  ticketAction: (id: string, action: "accept" | "reject" | "submit" | "approve") =>
    `/api/my-complaints/tickets/${id}/${action}`,
} as const;

export { isRoleDashboardPath } from "@/lib/role-dashboards";