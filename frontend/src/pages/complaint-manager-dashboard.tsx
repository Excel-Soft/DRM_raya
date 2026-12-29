import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Breadcrumb } from "@/components/breadcrumb";
import { PromotionBannerWidget } from "@/components/promotion-banner-widget";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { apiRequestJson, queryClient } from "@/lib/queryClient";
import {
  Users,
  Repeat,
  Tag,
  Target,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Plus,
  Copy,
  UserPlus,
  Timer,
  Clock,
  CalendarClock,
  BadgeCheck,
  PlusCircle,
  Loader2,
  Send,
} from "lucide-react";

// Backed by the real /api/support/tickets endpoint (support_tickets table) —
// the only real ticket/complaint system that exists in this app so far. See
// backend/src/server/routes/support-routes.ts + repositories/tickets.repository.ts.
type Ticket = {
  id: string;
  subject: string;
  status: "Open" | "InProgress" | "Resolved" | "Failed" | "Closed";
  priority: "Low" | "Medium" | "High";
  channel: string;
  createdAt: string;
  externalReference?: string | null;
  customer?: { companyName?: string; phone?: string } | null;
  assignedTo?: { name?: string } | null;
  project?: string | null;
  detail?: string | null;
  userStatus?: string | null;
  displayStatus?: string | null;
  taskerName?: string | null;
};

type ComplaintTicketsResponse = {
  data: Ticket[];
  stats: {
    totalTickets: number;
    pending: number;
    resolved: number;
    highPriority: number;
  };
};

type CustomerSearchResult = {
  id: string;
  companyName: string;
  accountName?: string;
  drmId?: string;
  ownerRole?: string | null;
};

// Real staff picker for supportTickets.assignedToUserId (GET /api/users —
// same endpoint the admin user-list page uses, supports ?search= across
// name/email/role/department).
type AssigneeResult = {
  id: string;
  fullName: string;
  role: string;
};

function formatRoleLabel(role: string) {
  return role.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function ticketNo(t: Ticket) {
  const ref = t.externalReference?.trim();
  if (ref) return ref;
  return `TKT-${t.id.slice(0, 8).toUpperCase()}`;
}

function formatTicketDate(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleString("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });
}

function displayTicketStatus(t: Ticket) {
  return t.displayStatus || (t.status === "Open" || t.status === "InProgress" ? "Pending" : t.status);
}

function displayUserStatus(t: Ticket) {
  return t.userStatus || "Pending";
}

function statusBadgeClass(label: string) {
  const s = label.toLowerCase();
  if (s.includes("pending")) return "bg-rose-50 text-rose-600 border-rose-100";
  if (s.includes("resolved") || s.includes("closed")) return "bg-emerald-50 text-emerald-700 border-emerald-100";
  if (s.includes("received")) return "bg-cyan-50 text-cyan-700 border-cyan-100";
  return "bg-slate-100 text-slate-600 border-slate-200";
}

function taskerLabel(t: Ticket) {
  return t.taskerName || t.assignedTo?.name || "Unassigned";
}

function projectLabel(t: Ticket) {
  if (t.project?.trim()) return t.project.trim();
  const subj = t.subject?.trim() || "";
  if (subj && !/^\d+$/.test(subj)) return subj;
  return "—";
}

function detailLabel(t: Ticket) {
  if (t.detail?.trim()) return t.detail.trim();
  const parts = (t.subject || "").split("·").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) return parts[parts.length - 1];
  return "—";
}

function formatThreadMessage(raw: string) {
  const m = raw.trim();
  if (m.startsWith("[Rejected assignment]")) return m.replace("[Rejected assignment]", "").trim() || m;
  if (m.startsWith("[Submitted for review]")) return m.replace("[Submitted for review]", "").trim() || m;
  if (m.startsWith("[Complaint Manager]")) return m.replace("[Complaint Manager]", "").trim() || m;
  return m;
}

function threadAuthorLabel(message: string, senderName?: string | null) {
  if (message.startsWith("[Rejected assignment]")) return "Assignee (rejected)";
  if (message.startsWith("[Submitted for review]")) return "Executive (resolved)";
  if (message.startsWith("[Complaint Manager]")) return "Complaint Manager";
  return senderName || "Staff";
}

/** Compact page list — avoids rendering 80+ page buttons on legacy data. */
function buildPageNumbers(current: number, total: number, maxButtons = 7): number[] {
  if (total <= 1) return total === 1 ? [1] : [];
  if (total <= maxButtons) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const half = Math.floor(maxButtons / 2);
  let start = Math.max(1, current - half);
  let end = Math.min(total, start + maxButtons - 1);
  start = Math.max(1, end - maxButtons + 1);
  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}

function TablePaginationBar({
  page,
  pageSize,
  totalItems,
  totalPages,
  onPageChange,
}: {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  onPageChange: (page: number) => void;
}) {
  if (totalItems === 0) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-t border-border/50">
        <p className="text-[12px] text-muted-foreground">Showing 0 entries</p>
      </div>
    );
  }
  const pageNums = buildPageNumbers(page, totalPages);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-t border-border/50">
      <p className="text-[12px] text-muted-foreground">
        {`Showing ${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, totalItems)} of ${totalItems} entries`}
        {totalPages > 1 ? ` (page ${page} of ${totalPages})` : ""}
      </p>
      <div className="flex flex-wrap items-center gap-1">
        <Button
          variant="outline"
          size="sm"
          className="h-8 text-[12px] font-bold"
          disabled={page <= 1}
          onClick={() => onPageChange(Math.max(1, page - 1))}
        >
          Previous
        </Button>
        {pageNums[0] > 1 && (
          <>
            <button
              type="button"
              onClick={() => onPageChange(1)}
              className="h-8 min-w-8 px-1 rounded-md text-[12px] font-bold text-muted-foreground hover:bg-muted"
            >
              1
            </button>
            {pageNums[0] > 2 && <span className="text-[12px] text-muted-foreground px-0.5">…</span>}
          </>
        )}
        {pageNums.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => onPageChange(p)}
            className={cn(
              "h-8 min-w-8 px-1 rounded-md text-[12px] font-bold transition-colors",
              p === page ? "bg-emerald-500 text-white" : "text-muted-foreground hover:bg-muted",
            )}
          >
            {p}
          </button>
        ))}
        {pageNums.length > 0 && pageNums[pageNums.length - 1] < totalPages && (
          <>
            {pageNums[pageNums.length - 1] < totalPages - 1 && (
              <span className="text-[12px] text-muted-foreground px-0.5">…</span>
            )}
            <button
              type="button"
              onClick={() => onPageChange(totalPages)}
              className="h-8 min-w-8 px-1 rounded-md text-[12px] font-bold text-muted-foreground hover:bg-muted"
            >
              {totalPages}
            </button>
          </>
        )}
        <Button
          variant="outline"
          size="sm"
          className="h-8 text-[12px] font-bold"
          disabled={page >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
        >
          Next
        </Button>
      </div>
    </div>
  );
}

function isToday(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

const PRIORITY_OPTIONS = ["Low", "Medium", "High"];
const STATUS_OPTIONS = ["Open", "InProgress", "Resolved", "Failed"];

function StatCard({ icon: Icon, label, value }: { icon: any; label: string; value: number | string }) {
  return (
    <Card className="dashboard-card group hover:scale-[1.02] transition-all duration-300">
      <CardContent className="p-4 flex items-center justify-between">
        <div className="space-y-1">
          <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider dark:text-zinc-400">{label}</p>
          <p className="text-[20px] font-bold text-slate-800 tabular-nums dark:text-zinc-100">{value}</p>
        </div>
        <div className="p-2.5 rounded-full bg-emerald-500 text-white shadow-sm group-hover:scale-110 transition-transform">
          <Icon className="h-5 w-5" />
        </div>
      </CardContent>
    </Card>
  );
}

function OverviewItem({ icon: Icon, label, onClick }: { icon: any; label: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="flex items-center justify-between px-3 py-2.5 rounded-lg border border-border/50 bg-card hover:bg-muted/50 hover:border-border transition-all text-left w-full"
    >
      <span className="text-xs font-bold text-foreground">{label}</span>
      <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
    </button>
  );
}

// Matches the SearchableSelect combobox pattern already used in
// notice-board.tsx — click to expand, dedicated search box inside the panel,
// hover-highlighted options, click-outside to close.
function SearchCombobox<T>({
  placeholder,
  selectedLabel,
  searchValue,
  onSearchChange,
  isLoading,
  options,
  getOptionKey,
  renderOption,
  onSelect,
  emptyText,
}: {
  placeholder: string;
  selectedLabel: string | null;
  searchValue: string;
  onSearchChange: (value: string) => void;
  isLoading: boolean;
  options: T[];
  getOptionKey: (option: T) => string;
  renderOption: (option: T) => React.ReactNode;
  onSelect: (option: T) => void;
  emptyText: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  return (
    <div className="relative w-full" ref={ref}>
      <div
        className="flex h-10 w-full cursor-pointer items-center justify-between rounded-md border border-border bg-background px-3 py-2 text-[13px]"
        onClick={() => setIsOpen((v) => !v)}
      >
        <span className={cn("truncate", !selectedLabel && "text-muted-foreground")}>
          {selectedLabel || placeholder}
        </span>
        {isOpen ? <ChevronUp className="h-4 w-4 text-muted-foreground shrink-0" /> : <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />}
      </div>

      {isOpen && (
        <div className="absolute left-0 z-20 mt-1 w-full rounded-md border border-border bg-background shadow-lg">
          <div className="p-2 border-b border-border">
            <input
              autoFocus
              type="text"
              placeholder="Search..."
              value={searchValue}
              onChange={(e) => onSearchChange(e.target.value)}
              onClick={(e) => e.stopPropagation()}
              className="w-full rounded-md border border-border px-2 py-1.5 text-[12px] outline-none focus:border-emerald-500 bg-transparent"
            />
          </div>
          <div className="max-h-48 overflow-y-auto py-1">
            {isLoading ? (
              <div className="px-3 py-2 text-[12px] text-muted-foreground">Loading...</div>
            ) : options.length === 0 ? (
              <div className="px-3 py-2 text-[12px] text-muted-foreground">{emptyText}</div>
            ) : (
              options.map((option) => (
                <div
                  key={getOptionKey(option)}
                  onClick={() => { onSelect(option); setIsOpen(false); }}
                  className="cursor-pointer px-3 py-2 text-[12px] text-foreground transition-colors hover:bg-emerald-600 hover:text-white"
                >
                  {renderOption(option)}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default function ComplaintManagerDashboard() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();

  const [period, setPeriod] = useState("LD");
  const [ticketTab, setTicketTab] = useState<"today" | "pending" | "resolved">("pending");
  const [ticketsSearch, setTicketsSearch] = useState("");
  const [ticketsPageSize, setTicketsPageSize] = useState(10);
  const [ticketsPage, setTicketsPage] = useState(1);

  const [resolvedFocus, setResolvedFocus] = useState(false);
  const [resolvedPage, setResolvedPage] = useState(1);
  const RESOLVED_PAGE_SIZE = 10;

  const [highPriorityPage, setHighPriorityPage] = useState(1);
  const HIGH_PRIORITY_PAGE_SIZE = 10;

  const [companySearch, setCompanySearch] = useState("");
  const [debouncedCompanySearch, setDebouncedCompanySearch] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerSearchResult | null>(null);

  const [assigneeSearch, setAssigneeSearch] = useState("");
  const [debouncedAssigneeSearch, setDebouncedAssigneeSearch] = useState("");
  const [selectedAssignee, setSelectedAssignee] = useState<AssigneeResult | null>(null);

  const [addTicketForm, setAddTicketForm] = useState({ service: "", department: "", priority: "", detail: "" });

  const [statusDialogTicket, setStatusDialogTicket] = useState<Ticket | null>(null);
  const [statusForm, setStatusForm] = useState({ status: "", comment: "" });

  const [reassignSearch, setReassignSearch] = useState("");
  const [debouncedReassignSearch, setDebouncedReassignSearch] = useState("");
  const [selectedReassignee, setSelectedReassignee] = useState<AssigneeResult | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedCompanySearch(companySearch.trim()), 300);
    return () => clearTimeout(t);
  }, [companySearch]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedReassignSearch(reassignSearch.trim()), 300);
    return () => clearTimeout(t);
  }, [reassignSearch]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedAssigneeSearch(assigneeSearch.trim()), 300);
    return () => clearTimeout(t);
  }, [assigneeSearch]);

  const ticketsQuery = useQuery<ComplaintTicketsResponse>({
    queryKey: ["/api/complaint-manager/tickets", period],
    queryFn: () =>
      apiRequestJson<ComplaintTicketsResponse>(
        "GET",
        `/api/complaint-manager/tickets?period=${encodeURIComponent(period)}`,
      ),
  });
  const tickets = ticketsQuery.data?.data ?? [];

  // Same shared endpoint hod-dashboard/product-posting-dashboard/etc. use for
  // their "Important" widget (see backend hod-routes.ts — it's department-
  // scoped, not HOD-only, despite the route prefix).
  const importantStatsQuery = useQuery<{ success: boolean; data: any }>({
    queryKey: ["/api/hod/dashboard/important-stats"],
  });
  const noticesQuery = useQuery<Array<{ status: string }>>({ queryKey: ["/api/notice-board"] });
  const eventsQuery = useQuery<{ data: any[]; total: number }>({ queryKey: ["/api/events"] });

  const customerSearchQuery = useQuery<CustomerSearchResult[]>({
    queryKey: ["/api/customers/search", debouncedCompanySearch],
    // Empty q returns the most recent companies unfiltered (backend applies no
    // WHERE clause when q is blank) — lets the dropdown list all companies by
    // default instead of staying empty until the user types something.
    // Response shape is `{ customers: [...] }`, not a bare array.
    queryFn: async () => {
      const res = await apiRequestJson<{ customers: CustomerSearchResult[] }>(
        "GET",
        `/api/customers/search?q=${encodeURIComponent(debouncedCompanySearch)}&limit=100`
      );
      return res.customers;
    },
  });

  const assigneeSearchQuery = useQuery<AssigneeResult[]>({
    queryKey: ["/api/users", "assignee-search", debouncedAssigneeSearch],
    queryFn: async () => {
      const res = await apiRequestJson<{ users: Array<{ id: string; fullName: string; role: string; isDeactive?: boolean }> }>(
        "GET",
        `/api/users?search=${encodeURIComponent(debouncedAssigneeSearch)}`
      );
      // Disabled (role 54 "Deactive") profiles can't be assigned.
      return res.users.filter((u) => !u.isDeactive).map((u) => ({ id: u.id, fullName: u.fullName, role: u.role }));
    },
  });

  const reassignSearchQuery = useQuery<AssigneeResult[]>({
    queryKey: ["/api/users", "reassign-search", debouncedReassignSearch],
    queryFn: async () => {
      const res = await apiRequestJson<{ users: Array<{ id: string; fullName: string; role: string; isDeactive?: boolean }> }>(
        "GET",
        `/api/users?search=${encodeURIComponent(debouncedReassignSearch)}`
      );
      // Disabled (role 54 "Deactive") profiles can't be assigned.
      return res.users.filter((u) => !u.isDeactive).map((u) => ({ id: u.id, fullName: u.fullName, role: u.role }));
    },
  });

  const servicesQuery = useQuery<{ success: boolean; data: Array<{ id: string; name: string }> }>({
    queryKey: ["/api/drm/services"],
  });
  const SERVICE_OPTIONS = (servicesQuery.data?.data ?? []).map((s) => s.name);

  const departmentsQuery = useQuery<{ success: boolean; data: Array<{ id: string; name: string }> }>({
    queryKey: ["/api/drm/departments"],
  });
  const DEPARTMENT_OPTIONS = (departmentsQuery.data?.data ?? []).map((d) => d.name);

  const todayList = useMemo(() => {
    const pendingToday = tickets.filter(
      (t) => isToday(t.createdAt) && (t.status === "Open" || t.status === "InProgress"),
    );
    if (pendingToday.length > 0) return pendingToday;
    return tickets.filter((t) => t.status === "Open" || t.status === "InProgress");
  }, [tickets]);
  const pendingList = useMemo(() => tickets.filter((t) => t.status === "Open" || t.status === "InProgress"), [tickets]);
  const resolvedList = useMemo(
    () => tickets.filter((t) => t.status === "Resolved" || t.status === "Closed"),
    [tickets],
  );
  const highPriorityList = useMemo(() => tickets.filter((t) => t.priority === "High"), [tickets]);

  const visibleTicketRows = useMemo(() => {
    const byTab = ticketTab === "pending" ? pendingList : ticketTab === "resolved" ? resolvedList : todayList;
    const query = ticketsSearch.trim().toLowerCase();
    if (!query) return byTab;
    return byTab.filter((t) =>
      [
        ticketNo(t),
        t.customer?.companyName || "",
        taskerLabel(t),
        projectLabel(t),
        detailLabel(t),
        displayTicketStatus(t),
        displayUserStatus(t),
        t.subject,
        t.status,
      ]
        .some((field) => String(field).toLowerCase().includes(query))
    );
  }, [ticketTab, todayList, pendingList, resolvedList, ticketsSearch]);

  const TICKETS_PAGE_SIZE_OPTIONS = [10, 25, 50, 100];

  const ticketsTotalPages = Math.max(1, Math.ceil(visibleTicketRows.length / ticketsPageSize));

  const pagedTicketRows = useMemo(() => {
    const start = (ticketsPage - 1) * ticketsPageSize;
    return visibleTicketRows.slice(start, start + ticketsPageSize);
  }, [visibleTicketRows, ticketsPage, ticketsPageSize]);

  const pagedResolved = useMemo(() => {
    const rows = resolvedFocus ? resolvedList.slice(0, 1) : resolvedList;
    const start = (resolvedPage - 1) * RESOLVED_PAGE_SIZE;
    return rows.slice(start, start + RESOLVED_PAGE_SIZE);
  }, [resolvedList, resolvedFocus, resolvedPage]);

  const resolvedTotalPages = Math.max(1, Math.ceil((resolvedFocus ? 1 : resolvedList.length) / RESOLVED_PAGE_SIZE));

  const highPriorityTotalPages = Math.max(1, Math.ceil(highPriorityList.length / HIGH_PRIORITY_PAGE_SIZE));
  const pagedHighPriority = useMemo(() => {
    const start = (highPriorityPage - 1) * HIGH_PRIORITY_PAGE_SIZE;
    return highPriorityList.slice(start, start + HIGH_PRIORITY_PAGE_SIZE);
  }, [highPriorityList, highPriorityPage]);

  const stats = {
    totalTickets: ticketsQuery.data?.stats?.totalTickets ?? tickets.length,
    pending: ticketsQuery.data?.stats?.pending ?? pendingList.length,
    resolved: ticketsQuery.data?.stats?.resolved ?? resolvedList.length,
    highPriority: ticketsQuery.data?.stats?.highPriority ?? highPriorityList.length,
  };

  const importantStats = {
    delayProjects: importantStatsQuery.data?.data?.delayProjects ?? 0,
    notices: (noticesQuery.data || []).filter((n) => n.status === "Active").length,
    complaints: tickets.length,
    events: eventsQuery.data?.total ?? 0,
  };

  const createTicketMutation = useMutation({
    mutationFn: async () => {
      if (!addTicketForm.detail.trim()) {
        throw new Error("Detail is required");
      }
      // supportTickets has no dedicated service/department columns, so fold
      // the real Service/Department selections into the subject as a visible
      // prefix instead of silently dropping them.
      const subjectParts = [addTicketForm.service, addTicketForm.department].filter(Boolean);
      subjectParts.push(addTicketForm.detail.trim());
      return apiRequestJson("POST", "/api/complaint-manager/tickets", {
        customerId: selectedCustomer?.id,
        assignedToUserId: selectedAssignee?.id,
        subject: subjectParts.join(" · "),
        priority: addTicketForm.priority || "Medium",
        channel: "web",
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/complaint-manager/tickets"] });
      toast({ title: "Ticket added", description: selectedCustomer?.companyName || "No company linked" });
      setAddTicketForm({ service: "", department: "", priority: "", detail: "" });
      setSelectedCustomer(null);
      setCompanySearch("");
      setSelectedAssignee(null);
      setAssigneeSearch("");
    },
    onError: (error: any) => {
      toast({ title: "Failed to add ticket", description: error?.message || "Please try again", variant: "destructive" });
    },
  });

  const handleAddTicket = () => createTicketMutation.mutate();

  const openProjectStatus = (ticket: Ticket) => {
    setStatusDialogTicket(ticket);
    setStatusForm({ status: ticket.status, comment: "" });
    setSelectedReassignee(null);
    setReassignSearch("");
  };

  // Shows prior comments on the ticket thread — including rejection reasons
  // from whoever it was assigned to (see ticket-assignment-popup.tsx).
  const ticketMessagesQuery = useQuery<Array<{ id: string; senderName?: string | null; message: string; createdAt: string }>>({
    queryKey: ["/api/complaint-manager/tickets", statusDialogTicket?.id, "messages"],
    queryFn: () => apiRequestJson("GET", `/api/complaint-manager/tickets/${statusDialogTicket?.id}/messages`),
    enabled: !!statusDialogTicket,
  });

  const saveProjectStatusMutation = useMutation({
    mutationFn: async () => {
      if (!statusDialogTicket) throw new Error("No ticket selected");
      if (!statusForm.status) throw new Error("Status is required");
      await apiRequestJson("POST", `/api/complaint-manager/tickets/${statusDialogTicket.id}/status`, { status: statusForm.status });
      if (statusForm.comment.trim()) {
        await apiRequestJson("POST", "/api/complaint-manager/messages", {
          ticketId: statusDialogTicket.id,
          message: `[Complaint Manager] ${statusForm.comment.trim()}`,
        });
      }
      if (selectedReassignee) {
        await apiRequestJson("POST", `/api/complaint-manager/tickets/${statusDialogTicket.id}/assign`, {
          userId: selectedReassignee.id,
        });
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/complaint-manager/tickets"] });
      if (statusDialogTicket?.id) {
        queryClient.invalidateQueries({
          queryKey: ["/api/complaint-manager/tickets", statusDialogTicket.id, "messages"],
        });
      }
      toast({
        title: "Project status updated",
        description: selectedReassignee
          ? `${statusDialogTicket?.customer?.companyName || "Ticket"} — ${statusForm.status}, reassigned to ${selectedReassignee.fullName}`
          : `${statusDialogTicket?.customer?.companyName || "Ticket"} — ${statusForm.status}`,
      });
      setStatusDialogTicket(null);
    },
    onError: (error: any) => {
      toast({ title: "Failed to update", description: error?.message || "Please try again", variant: "destructive" });
    },
  });

  const handleSaveProjectStatus = () => saveProjectStatusMutation.mutate();

  return (
    <div className="flex-1 overflow-auto bg-background">
      <div className="wide-page p-4 sm:p-6 space-y-6">
        <Breadcrumb items={[{ label: "DASHBOARD" }, { label: "COMPLAINT DEPARTMENT" }, { label: "COMPLAINT MANAGER" }]} />

        <div className="grid grid-cols-12 gap-6">
          {/* Main column */}
          <div className="col-span-12 lg:col-span-8 space-y-6">
            {/* Top Selling */}
            <Card className="dashboard-card overflow-hidden">
              <CardHeader className="py-4 px-6 border-b flex flex-row items-center justify-between bg-muted/5">
                <CardTitle className="text-[14px] font-bold uppercase tracking-wide">Top Selling</CardTitle>
                <Select value={period} onValueChange={setPeriod}>
                  <SelectTrigger className="h-8 w-[90px] rounded-lg text-[12px] font-bold">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="LD">LD</SelectItem>
                    <SelectItem value="WC">WC</SelectItem>
                    <SelectItem value="MN">MN</SelectItem>
                  </SelectContent>
                </Select>
              </CardHeader>
              <CardContent className="p-4">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  <StatCard icon={Users} label="Total Tickets" value={ticketsQuery.isLoading ? "-" : stats.totalTickets} />
                  <StatCard icon={Repeat} label="Pending" value={ticketsQuery.isLoading ? "-" : stats.pending} />
                  <StatCard icon={Tag} label="Resolved" value={ticketsQuery.isLoading ? "-" : stats.resolved} />
                  <StatCard icon={Target} label="High Priority" value={ticketsQuery.isLoading ? "-" : stats.highPriority} />
                </div>
              </CardContent>
            </Card>

            {/* Tickets List */}
            <Card id="tickets-list-card" className="dashboard-card overflow-hidden scroll-mt-4">
              <CardHeader className="py-4 px-6 border-b bg-muted/5">
                <CardTitle className="text-[14px] font-bold uppercase tracking-wide mb-3">Tickets List</CardTitle>
                <div className="flex justify-center gap-2">
                  {(["today", "pending", "resolved"] as const).map((tab) => (
                    <button
                      key={tab}
                      onClick={() => { setTicketTab(tab); setTicketsPage(1); }}
                      className={cn(
                        "px-6 py-2 rounded-lg text-[12px] font-bold transition-all capitalize",
                        ticketTab === tab
                          ? "bg-emerald-500 text-white shadow-[0_4px_12px_rgba(16,185,129,0.2)]"
                          : "text-muted-foreground hover:text-foreground hover:bg-card/50"
                      )}
                    >
                      {tab}
                    </button>
                  ))}
                </div>
              </CardHeader>
              <CardContent className="p-0">
                <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-3">
                  <div className="flex items-center gap-2 text-[12px] font-bold text-muted-foreground">
                    <span>Show</span>
                    <Select
                      value={String(ticketsPageSize)}
                      onValueChange={(v) => { setTicketsPageSize(Number(v)); setTicketsPage(1); }}
                    >
                      <SelectTrigger className="h-8 w-[72px] rounded-lg text-[12px] font-bold">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {TICKETS_PAGE_SIZE_OPTIONS.map((n) => (
                          <SelectItem key={n} value={String(n)}>{n}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <span>entries</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[12px] font-bold text-muted-foreground">Search:</span>
                    <Input
                      value={ticketsSearch}
                      onChange={(e) => { setTicketsSearch(e.target.value); setTicketsPage(1); }}
                      className="h-8 w-[200px] text-[12px]"
                    />
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader className="bg-muted/10">
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="text-[11px] font-bold uppercase pl-6">No#</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase">Ticket No</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase whitespace-nowrap">Create Date</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase">Company</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase">Tasker</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase">Project</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase">Status</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase">User Status</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase min-w-[140px]">Detail</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase pr-6 text-center">Action</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {ticketsQuery.isLoading ? (
                        <TableRow>
                          <TableCell colSpan={10} className="text-center py-16 text-muted-foreground text-[12px]">
                            <Loader2 className="h-5 w-5 animate-spin mx-auto" />
                          </TableCell>
                        </TableRow>
                      ) : pagedTicketRows.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={10} className="text-center py-16 text-muted-foreground font-bold uppercase tracking-widest text-[12px]">
                            No tickets in this queue
                          </TableCell>
                        </TableRow>
                      ) : (
                        pagedTicketRows.map((t, i) => (
                          <TableRow key={t.id}>
                            <TableCell className="pl-6">{(ticketsPage - 1) * ticketsPageSize + i + 1}</TableCell>
                            <TableCell className="font-mono text-[11px] whitespace-nowrap">{ticketNo(t)}</TableCell>
                            <TableCell className="whitespace-nowrap text-[11px]">{formatTicketDate(t.createdAt)}</TableCell>
                            <TableCell className="font-bold text-[12px] max-w-[160px] truncate" title={t.customer?.companyName || ""}>
                              {t.customer?.companyName || "-"}
                            </TableCell>
                            <TableCell className="text-[12px] whitespace-nowrap">{taskerLabel(t)}</TableCell>
                            <TableCell className="text-[12px] max-w-[140px] truncate" title={projectLabel(t)}>{projectLabel(t)}</TableCell>
                            <TableCell>
                              <Badge variant="outline" className={cn("border text-[10px] font-bold", statusBadgeClass(displayTicketStatus(t)))}>
                                {displayTicketStatus(t)}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline" className={cn("border text-[10px] font-bold", statusBadgeClass(displayUserStatus(t)))}>
                                {displayUserStatus(t)}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-[11px] text-muted-foreground max-w-[180px] truncate" title={detailLabel(t)}>
                              {detailLabel(t)}
                            </TableCell>
                            <TableCell className="pr-6 text-center">
                              <button
                                type="button"
                                title="Open ticket / Project status"
                                onClick={() => openProjectStatus(t)}
                                className="h-8 w-8 rounded-md bg-emerald-500 hover:bg-emerald-600 flex items-center justify-center transition-colors mx-auto"
                              >
                                <Send className="h-4 w-4 text-white" />
                              </button>
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </div>
                <TablePaginationBar
                  page={ticketsPage}
                  pageSize={ticketsPageSize}
                  totalItems={visibleTicketRows.length}
                  totalPages={ticketsTotalPages}
                  onPageChange={setTicketsPage}
                />
              </CardContent>
            </Card>

            {/* Resolved Tickets */}
            <Card className="dashboard-card overflow-hidden">
              <CardHeader className="py-4 px-6 border-b bg-muted/5 flex flex-row items-center justify-between">
                <CardTitle className="text-[14px] font-bold uppercase tracking-wide">Resolved Tickets</CardTitle>
                <Button
                  size="sm"
                  onClick={() => { setResolvedFocus((v) => !v); setResolvedPage(1); }}
                  className={cn(
                    "h-8 px-4 text-[12px] font-bold",
                    resolvedFocus ? "bg-slate-700 hover:bg-slate-800" : "bg-slate-500 hover:bg-slate-600"
                  )}
                >
                  Focus
                </Button>
              </CardHeader>
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader className="bg-muted/10">
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="text-[11px] font-bold uppercase pl-6">No#</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase">Ticket No</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase whitespace-nowrap">Date</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase">Company</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase">Tasker</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase">Project</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase">Status</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase">User Status</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase">Detail</TableHead>
                        <TableHead className="text-[11px] font-bold uppercase pr-6">Action</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {pagedResolved.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={10} className="text-center py-16 text-muted-foreground font-bold uppercase tracking-widest text-[12px]">
                            No resolved tickets
                          </TableCell>
                        </TableRow>
                      ) : (
                        pagedResolved.map((r, i) => (
                          <TableRow key={r.id}>
                            <TableCell className="pl-6">{(resolvedPage - 1) * RESOLVED_PAGE_SIZE + i + 1}</TableCell>
                            <TableCell className="font-mono text-[11px]">{ticketNo(r)}</TableCell>
                            <TableCell className="whitespace-nowrap text-[11px]">{formatTicketDate(r.createdAt)}</TableCell>
                            <TableCell className="font-bold text-[12px]">{r.customer?.companyName || "-"}</TableCell>
                            <TableCell className="text-[12px]">{taskerLabel(r)}</TableCell>
                            <TableCell className="text-[12px] max-w-[140px] truncate">{projectLabel(r)}</TableCell>
                            <TableCell>
                              <Badge variant="outline" className={cn("border text-[10px] font-bold", statusBadgeClass(displayTicketStatus(r)))}>
                                {displayTicketStatus(r)}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline" className={cn("border text-[10px] font-bold", statusBadgeClass(displayUserStatus(r)))}>
                                {displayUserStatus(r)}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-[11px] max-w-[160px] truncate">{detailLabel(r)}</TableCell>
                            <TableCell className="pr-6">
                              <Button size="sm" variant="ghost" onClick={() => openProjectStatus(r)}>View</Button>
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </div>
                <TablePaginationBar
                  page={resolvedPage}
                  pageSize={RESOLVED_PAGE_SIZE}
                  totalItems={resolvedFocus ? Math.min(1, resolvedList.length) : resolvedList.length}
                  totalPages={resolvedTotalPages}
                  onPageChange={setResolvedPage}
                />
              </CardContent>
            </Card>
          </div>

          {/* Sidebar */}
          <div className="col-span-12 lg:col-span-4 space-y-6">
            {/* Promotion Banner */}
            <PromotionBannerWidget />

            {/* Projects Overview */}
            <Card className="dashboard-card overflow-hidden">
              <CardHeader className="py-4 px-6 border-b">
                <CardTitle className="text-[14px] font-bold">Projects Overview</CardTitle>
              </CardHeader>
              <CardContent className="p-4">
                <div className="grid grid-cols-2 gap-3">
                  <OverviewItem icon={Copy} label="Duplication" onClick={() => setLocation("/sales/duplicate-checker")} />
                  <OverviewItem icon={UserPlus} label="Add Customer" onClick={() => setLocation("/sales/add-customer")} />
                  <OverviewItem icon={Timer} label="Temporary" onClick={() => setLocation("/customer/temporary-contact")} />
                  <OverviewItem icon={Clock} label="Over Time" onClick={() => setLocation("/hr/overtime")} />
                  <OverviewItem icon={CalendarClock} label="Leave Application" onClick={() => setLocation("/hr/leave-request")} />
                  <OverviewItem icon={CalendarClock} label="Remote Application" onClick={() => setLocation("/hr/leave-request?tab=remote")} />
                  <OverviewItem icon={Clock} label="Late Minute Adjustment" onClick={() => setLocation("/hr/overtime?tab=late")} />
                  <OverviewItem icon={BadgeCheck} label="Attendance" onClick={() => setLocation("/hr/attendance")} />
                </div>
              </CardContent>
            </Card>

            {/* Add Ticket */}
            <Card className="dashboard-card overflow-hidden">
              <CardHeader className="py-4 px-6 border-b flex flex-row items-center justify-between">
                <CardTitle className="text-[14px] font-bold">Add Ticket</CardTitle>
                <PlusCircle className="h-5 w-5 text-emerald-500" />
              </CardHeader>
              <CardContent className="p-4 space-y-3">
                <SearchCombobox
                  placeholder="Search Company Through Id/Name"
                  selectedLabel={selectedCustomer ? `${selectedCustomer.companyName} — ${selectedCustomer.ownerRole ? formatRoleLabel(selectedCustomer.ownerRole) : "Unassigned"}` : null}
                  searchValue={companySearch}
                  onSearchChange={(v) => { setCompanySearch(v); setSelectedCustomer(null); }}
                  isLoading={customerSearchQuery.isLoading}
                  options={customerSearchQuery.data ?? []}
                  getOptionKey={(c) => c.id}
                  renderOption={(c) => (
                    <div className="flex items-center justify-between gap-2">
                      <span>{c.companyName}</span>
                      <span className="text-[11px] opacity-70 whitespace-nowrap">
                        {c.ownerRole ? formatRoleLabel(c.ownerRole) : "Unassigned"}
                      </span>
                    </div>
                  )}
                  onSelect={(c) => { setSelectedCustomer(c); setCompanySearch(""); }}
                  emptyText="No companies found"
                />
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-muted-foreground uppercase">Service</label>
                    <Select value={addTicketForm.service} onValueChange={(v) => setAddTicketForm((f) => ({ ...f, service: v }))}>
                      <SelectTrigger className="h-9 text-[12px]"><SelectValue placeholder="Choose..." /></SelectTrigger>
                      <SelectContent>
                        {SERVICE_OPTIONS.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-muted-foreground uppercase">Department</label>
                    <Select value={addTicketForm.department} onValueChange={(v) => setAddTicketForm((f) => ({ ...f, department: v }))}>
                      <SelectTrigger className="h-9 text-[12px]"><SelectValue placeholder="Choose..." /></SelectTrigger>
                      <SelectContent>
                        {DEPARTMENT_OPTIONS.map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-muted-foreground uppercase">Person</label>
                    <SearchCombobox
                      placeholder="Choose..."
                      selectedLabel={selectedAssignee ? `${selectedAssignee.fullName} — ${formatRoleLabel(selectedAssignee.role)}` : null}
                      searchValue={assigneeSearch}
                      onSearchChange={(v) => { setAssigneeSearch(v); setSelectedAssignee(null); }}
                      isLoading={assigneeSearchQuery.isLoading}
                      options={assigneeSearchQuery.data ?? []}
                      getOptionKey={(u) => u.id}
                      renderOption={(u) => (
                        <div className="flex items-center justify-between gap-2">
                          <span>{u.fullName}</span>
                          <span className="text-[11px] opacity-70">{formatRoleLabel(u.role)}</span>
                        </div>
                      )}
                      onSelect={(u) => { setSelectedAssignee(u); setAssigneeSearch(""); }}
                      emptyText="No staff found"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-muted-foreground uppercase">Priority</label>
                    <Select value={addTicketForm.priority} onValueChange={(v) => setAddTicketForm((f) => ({ ...f, priority: v }))}>
                      <SelectTrigger className="h-9 text-[12px]"><SelectValue placeholder="Choose..." /></SelectTrigger>
                      <SelectContent>
                      {PRIORITY_OPTIONS.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-muted-foreground uppercase">Detail</label>
                  <textarea
                    value={addTicketForm.detail}
                    onChange={(e) => setAddTicketForm((f) => ({ ...f, detail: e.target.value }))}
                    rows={3}
                    className="w-full rounded-md border border-border bg-transparent p-2 text-[13px] resize-none focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
                <Button onClick={handleAddTicket} disabled={createTicketMutation.isPending} className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold h-10">
                  {createTicketMutation.isPending ? (
                    <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                  ) : (
                    <Plus className="h-4 w-4 mr-1.5" />
                  )}
                  Add
                </Button>
              </CardContent>
            </Card>

            {/* Important */}
            <Card className="dashboard-card overflow-hidden">
              <CardHeader className="py-3 px-5 border-b bg-muted/5">
                <CardTitle className="text-[14px] font-bold">Important</CardTitle>
              </CardHeader>
              <CardContent className="p-4 pt-3">
                <div className="grid grid-cols-2 gap-3">
                  <button
                    onClick={() => setLocation("/pms/status")}
                    className="flex justify-between items-center py-1.5 px-2 -mx-2 rounded-md hover:bg-muted/50 transition-colors text-left"
                  >
                    <span className="text-[12px] text-muted-foreground font-medium">Delay Projects</span>
                    <span className="text-[12px] font-bold flex items-center gap-1">
                      {importantStatsQuery.isLoading ? "-" : importantStats.delayProjects}
                      <ChevronRight className="h-3 w-3 text-muted-foreground" />
                    </span>
                  </button>
                  <button
                    onClick={() => setLocation("/notice-board")}
                    className="flex justify-between items-center py-1.5 px-2 -mx-2 rounded-md hover:bg-muted/50 transition-colors text-left"
                  >
                    <span className="text-[12px] text-muted-foreground font-medium">Notice</span>
                    <span className="text-[12px] font-bold flex items-center gap-1">
                      {noticesQuery.isLoading ? "-" : importantStats.notices}
                      <ChevronRight className="h-3 w-3 text-muted-foreground" />
                    </span>
                  </button>
                  <button
                    onClick={() => document.getElementById("tickets-list-card")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                    className="flex justify-between items-center py-1.5 px-2 -mx-2 rounded-md hover:bg-muted/50 transition-colors text-left"
                  >
                    <span className="text-[12px] text-muted-foreground font-medium">Complaints</span>
                    <span className="text-[12px] font-bold italic flex items-center gap-1">
                      {ticketsQuery.isLoading ? "-" : importantStats.complaints}
                      <ChevronRight className="h-3 w-3 text-muted-foreground not-italic" />
                    </span>
                  </button>
                  <button
                    onClick={() => setLocation("/reports/event")}
                    className="flex justify-between items-center py-1.5 px-2 -mx-2 rounded-md hover:bg-muted/50 transition-colors text-left"
                  >
                    <span className="text-[12px] text-muted-foreground font-medium">Event</span>
                    <span className="text-[12px] font-bold italic flex items-center gap-1">
                      {eventsQuery.isLoading ? "-" : importantStats.events}
                      <ChevronRight className="h-3 w-3 text-muted-foreground not-italic" />
                    </span>
                  </button>
                </div>
                <div className="flex justify-between items-center py-1.5 mt-1 border-t border-border/50 pt-2">
                  <span className="text-[12px] text-muted-foreground font-medium">Login Time</span>
                  <span className="text-[12px] font-bold italic">
                    {new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </span>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>

        {/* High Priority Complaints (full width) */}
        <Card className="dashboard-card overflow-hidden">
          <CardHeader className="py-4 px-6 border-b bg-muted/5">
            <CardTitle className="text-[14px] font-bold uppercase tracking-wide">High Priority Complaints</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader className="bg-muted/10">
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="text-[11px] font-bold uppercase pl-6">No#</TableHead>
                    <TableHead className="text-[11px] font-bold uppercase whitespace-nowrap">Ticket No</TableHead>
                    <TableHead className="text-[11px] font-bold uppercase">Company</TableHead>
                    <TableHead className="text-[11px] font-bold uppercase">Phone</TableHead>
                    <TableHead className="text-[11px] font-bold uppercase">Tasker</TableHead>
                    <TableHead className="text-[11px] font-bold uppercase">Project</TableHead>
                    <TableHead className="text-[11px] font-bold uppercase">Priority</TableHead>
                    <TableHead className="text-[11px] font-bold uppercase">Status</TableHead>
                    <TableHead className="text-[11px] font-bold uppercase pr-6">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {highPriorityList.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={9} className="text-center py-16 text-muted-foreground font-bold uppercase tracking-widest text-[12px]">
                        No high priority complaints
                      </TableCell>
                    </TableRow>
                  ) : (
                    pagedHighPriority.map((h, i) => (
                      <TableRow key={h.id}>
                        <TableCell className="pl-6">{(highPriorityPage - 1) * HIGH_PRIORITY_PAGE_SIZE + i + 1}</TableCell>
                        <TableCell className="font-bold whitespace-nowrap">{ticketNo(h)}</TableCell>
                        <TableCell className="font-bold">{h.customer?.companyName || "-"}</TableCell>
                        <TableCell className="whitespace-nowrap">{h.customer?.phone || "-"}</TableCell>
                        <TableCell>{taskerLabel(h)}</TableCell>
                        <TableCell className="max-w-[140px] truncate">{projectLabel(h)}</TableCell>
                        <TableCell><Badge className="bg-rose-50 text-rose-600 border-none">{h.priority}</Badge></TableCell>
                        <TableCell><Badge variant="outline" className={cn("border text-[10px] font-bold", statusBadgeClass(displayTicketStatus(h)))}>{displayTicketStatus(h)}</Badge></TableCell>
                        <TableCell className="pr-6">
                          <Button size="sm" variant="ghost" onClick={() => openProjectStatus(h)}>View</Button>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
            <TablePaginationBar
              page={highPriorityPage}
              pageSize={HIGH_PRIORITY_PAGE_SIZE}
              totalItems={highPriorityList.length}
              totalPages={highPriorityTotalPages}
              onPageChange={setHighPriorityPage}
            />
          </CardContent>
        </Card>

        <Dialog open={!!statusDialogTicket} onOpenChange={(open) => !open && setStatusDialogTicket(null)}>
          <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Project Status</DialogTitle>
            </DialogHeader>
            {statusDialogTicket && (
              <div className="rounded-lg border bg-muted/20 p-3 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <p className="text-[10px] font-bold uppercase text-muted-foreground">Ticket No</p>
                    <p className="text-[13px] font-mono font-bold">{ticketNo(statusDialogTicket)}</p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-[10px] font-bold uppercase text-muted-foreground">Priority</p>
                    <p className="text-[13px] font-bold">{statusDialogTicket.priority}</p>
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <p className="text-[10px] font-bold uppercase text-muted-foreground">Company</p>
                    <p className="text-[13px] font-bold break-words">{statusDialogTicket.customer?.companyName || "—"}</p>
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <p className="text-[10px] font-bold uppercase text-muted-foreground">Project / Service</p>
                    <p className="text-[13px] break-words">{projectLabel(statusDialogTicket)}</p>
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <p className="text-[10px] font-bold uppercase text-muted-foreground">Detail</p>
                    <p className="text-[13px] text-muted-foreground break-words whitespace-pre-wrap">{detailLabel(statusDialogTicket)}</p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-[10px] font-bold uppercase text-muted-foreground">Tasker</p>
                    <p className="text-[13px]">{taskerLabel(statusDialogTicket)}</p>
                  </div>
                  <div className="space-y-1 flex flex-wrap items-end gap-2">
                    <Badge variant="outline" className={cn("text-[10px] font-bold border", statusBadgeClass(displayTicketStatus(statusDialogTicket)))}>
                      Status: {displayTicketStatus(statusDialogTicket)}
                    </Badge>
                    <Badge variant="outline" className={cn("text-[10px] font-bold border", statusBadgeClass(displayUserStatus(statusDialogTicket)))}>
                      User: {displayUserStatus(statusDialogTicket)}
                    </Badge>
                  </div>
                </div>
              </div>
            )}
            <div className="space-y-1.5">
              <label className="text-[12px] font-bold text-muted-foreground">Comments (history)</label>
              <div className="min-h-[72px] max-h-40 overflow-y-auto space-y-2 rounded-md border border-border bg-muted/10 p-2">
                {(ticketMessagesQuery.data?.length ?? 0) === 0 ? (
                  <p className="text-[12px] text-muted-foreground italic px-1">No comments yet.</p>
                ) : (
                  ticketMessagesQuery.data!.map((m) => (
                    <div key={m.id} className="rounded-md bg-background border border-border/60 px-2.5 py-2 text-[12px]">
                      <p className={cn(
                        "font-bold text-[10px] uppercase mb-0.5",
                        m.message.startsWith("[Rejected assignment]") ? "text-rose-600" : m.message.startsWith("[Submitted for review]") ? "text-emerald-700" : "text-muted-foreground",
                      )}>
                        {threadAuthorLabel(m.message, m.senderName)}
                      </p>
                      <p className="text-foreground leading-snug break-words">{formatThreadMessage(m.message)}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
            <div className="space-y-1.5 mt-2">
              <label className="text-[12px] font-bold text-muted-foreground block leading-snug break-words">
                Assign To {!selectedReassignee && statusDialogTicket && `(currently ${taskerLabel(statusDialogTicket)})`}
              </label>
              <SearchCombobox
                placeholder={statusDialogTicket ? `Reassign from ${taskerLabel(statusDialogTicket)}...` : "Search staff to assign..."}
                selectedLabel={selectedReassignee ? `${selectedReassignee.fullName} — ${formatRoleLabel(selectedReassignee.role)}` : null}
                searchValue={reassignSearch}
                onSearchChange={(v) => { setReassignSearch(v); setSelectedReassignee(null); }}
                isLoading={reassignSearchQuery.isLoading}
                options={reassignSearchQuery.data ?? []}
                getOptionKey={(u) => u.id}
                renderOption={(u) => (
                  <div className="flex items-center justify-between gap-2">
                    <span>{u.fullName}</span>
                    <span className="text-[11px] opacity-70">{formatRoleLabel(u.role)}</span>
                  </div>
                )}
                onSelect={(u) => { setSelectedReassignee(u); setReassignSearch(""); }}
                emptyText="No staff found"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-[12px] font-bold text-muted-foreground">Status</label>
              <Select value={statusForm.status} onValueChange={(v) => setStatusForm((f) => ({ ...f, status: v }))}>
                <SelectTrigger className="h-10 text-[13px]"><SelectValue placeholder="Choose..." /></SelectTrigger>
                <SelectContent>
                  {STATUS_OPTIONS.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-[12px] font-bold text-muted-foreground">Your comment</label>
              <textarea
                value={statusForm.comment}
                onChange={(e) => setStatusForm((f) => ({ ...f, comment: e.target.value }))}
                placeholder="Add an update for the tasker or internal note..."
                rows={4}
                className="w-full rounded-md border border-border bg-transparent p-2 text-[13px] resize-none focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
            </div>
            <DialogFooter>
              <Button variant="secondary" onClick={() => setStatusDialogTicket(null)}>Close</Button>
              <Button onClick={handleSaveProjectStatus} disabled={saveProjectStatusMutation.isPending} className="bg-emerald-600 hover:bg-emerald-700 text-white">
                {saveProjectStatusMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
