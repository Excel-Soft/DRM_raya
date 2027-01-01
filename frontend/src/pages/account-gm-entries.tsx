import { useQuery, useMutation } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent } from "@/components/ui/card";
import { PartialReceiptsDialog } from "@/components/gm/PartialReceiptsDialog";
import { LoanTermsDialog } from "@/components/gm/LoanTermsDialog";
import { GmDetailInvoicesModal } from "@/components/gm-detail-invoices-modal";
import { AccountApprovalModal } from "@/components/account-approval-modal";
import {
  Plus, Eye, Trash2, ChevronLeft, ChevronRight,
  Search, Monitor, UserCog, X, Users, CheckCircle, XCircle, Wallet, Landmark, RotateCcw
} from "lucide-react";
import { useState, useMemo } from "react";
import { useSessionState } from "@/hooks/use-session-state";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { apiRequest, apiRequestJson, queryClient, mutationRequest } from "@/lib/queryClient";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";

interface GmEntry {
  id: string;
  gmType: string;
  drmId: string;
  memberId: string | null;
  orderId: string | null;
  companyName: string;
  salesPersonName: string | null;
  addedByName: string | null;
  packageType: string;
  entryType: string;
  amountUsd: string;
  customerDollar: string | null;
  dollarRate: string | null;
  amountPkr: string | null;
  status: string;          // effectiveStatus from backend
  approvalStatus: string | null;
  accountManagerStatus: string | null;
  hodStatus: string | null;
  alibabaStatus: string | null;
  packagePrice: string | null;
  discount: string | null;
  abDiscount: string | null;
  extraDiscount: string | null;
  extraDiscountDollar: string | null;
  extraDiscountPkr: string | null;
  totalDiscount: string | null;
  paymentProofUrl: string | null;
  payDate: string | null;
  isLoan: boolean;
  isPartialPayment: boolean;
  isRefunded?: boolean;
  fullyPaid?: boolean;
  installmentsTotal?: number;
  installmentsCollected?: number;
  remainingUsd?: number | string | null;
  notes: string | null;
  createdAt: string;
}

interface GmStats {
  totalCount: number;
  totalAmountUsd: string;
  pendingCount: number;
  loanCount: number;
  partialPaymentCount: number;
}

interface User {
  id: string;
  fullName?: string;
  name?: string;
  email: string;
  role?: string;
}

const formSchema = z.object({
  gmType: z.enum(["GM", "TempGM", "RefundGM"]),
  drmId: z.string().min(1, "DRM ID is required"),
  memberId: z.string().optional(),
  orderId: z.string().optional(),
  companyName: z.string().min(1, "Company name is required"),
  salesPersonName: z.string().optional(),
  addedByName: z.string().optional(),
  packageType: z.string().min(1, "Package is required"),
  entryType: z.string().min(1, "Type is required"),
  underWorks: z.string().optional(),
  amountUsd: z.string().min(1, "USD amount is required"),
  customerDollar: z.string().optional(),
  dollarRate: z.string().optional(),
  amountPkr: z.string().optional(),
  isLoan: z.boolean().default(false),
  isPartialPayment: z.boolean().default(false),
  notes: z.string().optional(),
});

type FormValues = z.infer<typeof formSchema>;

const packageTypes = ["Basic", "Basic Plus", "Kwa", "Kwa-Pro", "GG6 Pro", "Verified Supplier", "Gold Supplier", "Premium", "Standard", "Enterprise"];
const entryTypes = ["New", "Rc", "Rc-Up", "Renewal", "Upgrade", "Downgrade"];

// ─── type badge colors ─────────────────────────────────────────────────────
// Old DRM stored the GM type (renwal) as a number: 1 New, 0 Rc, 2 Ec, 3 Rc-Up, 4 Kwa, else None.
const GM_TYPE_BY_CODE: Record<string, string> = { "1": "New", "0": "Rc", "2": "Ec", "3": "Rc-Up", "4": "Kwa" };
function gmTypeLabel(raw: unknown): string {
  const v = String(raw ?? "").trim();
  if (v === "") return "None";
  if (/^\d+$/.test(v)) return GM_TYPE_BY_CODE[v] ?? "None";
  return v; // new entries already store the label (New, Rc, Rc-Up, ...)
}

// Old DRM colours: payment status (Cash Received green, Online Paid amber, else grey),
// Alibaba (Yes green, No grey, anything else = Pending amber).
const PAYMENT_STATUS_BG = (s: string) =>
  s === "Cash Received" ? "bg-emerald-500 text-white" : s === "Online Paid" ? "bg-amber-500 text-white" : "bg-slate-400 text-white";
function alibabaBadge(raw: unknown): { label: string; cls: string } {
  const v = String(raw ?? "").trim().toLowerCase();
  if (v === "yes") return { label: "Yes", cls: "bg-emerald-500 text-white" };
  if (v === "no") return { label: "No", cls: "bg-slate-400 text-white" };
  return { label: "Pending", cls: "bg-amber-500 text-white" };
}

// Old DRM: discount shown with its share of the package price, e.g. "$ 140.00 (7%)".
function discountPct(amount: unknown, packagePrice: unknown) {
  const a = Number(amount) || 0;
  const p = Number(packagePrice) || 0;
  if (!p) return null;
  return <span className="ml-1 text-[10px] text-slate-400">({Math.round((a / p) * 100)}%)</span>;
}

const typeBg: Record<string, string> = {
  New: "bg-green-500 text-white",
  Rc: "bg-blue-500 text-white",
  Ec: "bg-teal-500 text-white",
  Kwa: "bg-pink-500 text-white",
  None: "bg-slate-400 text-white",
  "Rc-Up": "bg-indigo-500 text-white",
  Renewal: "bg-purple-500 text-white",
  Upgrade: "bg-orange-500 text-white",
  Downgrade: "bg-gray-500 text-white",
};

// Partial / Loan GM: Accounts can approve or reject it only after ALL installments are
// received (the backend enforces the same rule). Full GMs: always.
function installmentsComplete(entry: { isPartialPayment?: any; isLoan?: any; fullyPaid?: boolean }): boolean {
  if (!entry.isPartialPayment && !entry.isLoan) return true;
  return entry.fullyPaid === true;
}

export default function AccountGmEntries() {
  const { toast } = useToast();

  // ── top tab: Home | Loan | Partial Payment
  type TopTab = "home" | "loan" | "partial";
  const [topTab, setTopTab] = useSessionState<TopTab>("account-gm-entries:tab", "home");

  // ── status filter — match effective statuses from backend
  type StatusFilter = "Approved" | "HOD Rejected" | "Account Rejected" | "Pending Loan Installment";
  const [statusFilter, setStatusFilter] = useSessionState<StatusFilter>("account-gm-entries:status", "Approved");

  // ── Controls
  // Kept when leaving the page and coming back (sessionStorage).
  const [searchQuery, setSearchQuery] = useSessionState("account-gm-entries:search", "");
  const [pageSize, setPageSize] = useSessionState("account-gm-entries:pageSize", 30);
  const [currentPage, setCurrentPage] = useSessionState("account-gm-entries:page", 1);

  // ── Dialogs
  const [dialogOpen, setDialogOpen] = useState(false);
  const [detailGmId, setDetailGmId] = useState<string | null>(null);

  // ── Patch 5 Stage 3 — partial receipt / loan terms dialogs
  const [partialDialogOpen, setPartialDialogOpen] = useState(false);
  const [loanDialogOpen, setLoanDialogOpen] = useState(false);
  const [approveModalEntry, setApproveModalEntry] = useState<GmEntry | null>(null);

  const closeApproveModal = () => {
    setApproveModalEntry(null);
  };
  // Account Reject — same backend as the modal's "Rejected" option, but straight from the
  // row and with the accountant's own reason (it goes into the sales person's notification).
  const [rejectEntry, setRejectEntry] = useState<GmEntry | null>(null);
  // Re-open an Account Rejected GM: back to pending Account approval (Approved tab).
  const [reopenEntry, setReopenEntry] = useState<GmEntry | null>(null);
  const [reopenReason, setReopenReason] = useState("");
  const accountReopenMutation = useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason: string }) =>
      mutationRequest("POST", `/api/gm-pool/${id}/account-manager-reopen`, { reason }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["accounts-gm-summary"] });
      queryClient.invalidateQueries({ queryKey: ["/api/gm-pool"] });
      queryClient.invalidateQueries({ queryKey: ["/api/account/gm-entries"] });
      queryClient.invalidateQueries({ queryKey: ["account-gm-entries"] });
      setReopenEntry(null);
      setReopenReason("");
      toast({ title: "Re-opened", description: "GM moved back to pending Account approval (Approved tab)." });
    },
    onError: (e: any) => toast({ title: "Error", description: e?.message || "Failed to re-open GM", variant: "destructive" }),
  });
  const [rejectReason, setRejectReason] = useState("");
  const accountRejectMutation = useMutation({
    mutationFn: async ({ id, comment }: { id: string; comment: string }) =>
      mutationRequest("POST", `/api/gm-pool/${id}/account-manager-reject`, { comment }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["accounts-gm-summary"] });
      queryClient.invalidateQueries({ queryKey: ["/api/gm-pool"] });
      queryClient.invalidateQueries({ queryKey: ["/api/account/gm-entries"] });
      queryClient.invalidateQueries({ queryKey: ["account-gm-entries"] });
      setRejectEntry(null);
      setRejectReason("");
      toast({ title: "Rejected", description: "GM entry rejected by Account" });
    },
    onError: (err: any) =>
      toast({ title: "Error", description: err?.message || "Failed to reject GM entry", variant: "destructive" }),
  });
  const [stage3Entry, setStage3Entry] = useState<GmEntry | null>(null);

  // ── Team Members
  const [teamDialogOpen, setTeamDialogOpen] = useState(false);
  const [teamManager, setTeamManager] = useState<User | null>(null);
  const [memberSearch, setMemberSearch] = useState("");

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      gmType: "GM", drmId: "", memberId: "", orderId: "",
      companyName: "", salesPersonName: "", addedByName: "",
      packageType: "", entryType: "", underWorks: "",
      amountUsd: "", customerDollar: "", dollarRate: "", amountPkr: "",
      isLoan: false, isPartialPayment: false, notes: "",
    },
  });

  const companyNameInput = form.watch("companyName");
  const memberIdInput = form.watch("memberId");
  const orderIdInput = form.watch("orderId");

  const { data: acctGmDupCheck } = useQuery<{ memberIdExists?: boolean; orderIdExists?: boolean; companyExists?: boolean }>({
    queryKey: ["acct-check-gm-duplicate", companyNameInput, memberIdInput, orderIdInput],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (companyNameInput?.trim()) params.set("companyName", companyNameInput.trim());
      if (memberIdInput?.trim()) params.set("memberId", memberIdInput.trim());
      if (orderIdInput?.trim()) params.set("orderId", orderIdInput.trim());
      const res = await fetch(`/api/gm-pool/check-duplicate?${params.toString()}`, {
        headers: { Authorization: `Bearer ${sessionStorage.getItem("token") || ""}` },
        credentials: "include",
      });
      if (!res.ok) return {};
      return res.json();
    },
    enabled: (!!companyNameInput && companyNameInput.trim().length >= 2) ||
             (!!memberIdInput && memberIdInput.trim().length >= 2) ||
             (!!orderIdInput && orderIdInput.trim().length >= 2),
    staleTime: 3000,
  });

  const { data: acctDupCheck } = useQuery<{ duplicates?: any[] }>({
    queryKey: ["acct-check-duplicate", companyNameInput],
    queryFn: async () => {
      if (!companyNameInput || companyNameInput.trim().length < 2) return { duplicates: [] };
      const res = await fetch(`/api/check-duplicate?company=${encodeURIComponent(companyNameInput.trim())}`, {
        headers: { Authorization: `Bearer ${sessionStorage.getItem("token") || ""}` },
        credentials: "include",
      });
      if (!res.ok) return { duplicates: [] };
      return res.json();
    },
    enabled: !!companyNameInput && companyNameInput.trim().length >= 2,
    staleTime: 5000,
  });

  const isAcctCompanyDuplicate = useMemo(() => {
    if (acctGmDupCheck?.companyExists) return true;
    if (!companyNameInput || companyNameInput.trim().length < 2) return false;
    if (!acctDupCheck?.duplicates?.length) return false;
    const target = companyNameInput.trim().toLowerCase();
    return acctDupCheck.duplicates.some((d: any) =>
      (d.companyName && d.companyName.trim().toLowerCase() === target) ||
      (d.drmId && d.drmId.trim().toLowerCase() === target)
    );
  }, [companyNameInput, acctGmDupCheck, acctDupCheck]);

  const isAcctMemberIdDuplicate = useMemo(() => {
    if (!memberIdInput || memberIdInput.trim().length < 2) return false;
    return !!acctGmDupCheck?.memberIdExists;
  }, [memberIdInput, acctGmDupCheck?.memberIdExists]);

  const isAcctOrderIdDuplicate = useMemo(() => {
    if (!orderIdInput || orderIdInput.trim().length < 2) return false;
    return !!acctGmDupCheck?.orderIdExists;
  }, [orderIdInput, acctGmDupCheck?.orderIdExists]);

  // ── Queries ───────────────────────────────────────────────────────────────
  // all=1: every GM entry (old DRM + new) - tabs/paging below are client-side.
  const { data: rawData, isLoading } = useQuery<{ data: any[] }>({
    queryKey: ["/api/gm-pool", "all"],
    queryFn: () => apiRequestJson("GET", "/api/gm-pool?all=1"),
  });
  const { data: allUsers } = useQuery<{ users: User[] }>({ queryKey: ["/api/users"] });

  const { data: teamMembersData, refetch: refetchTeam } = useQuery({
    queryKey: ["/api/users", teamManager?.id, "team-members"],
    queryFn: async () => {
      if (!teamManager?.id) return { members: [] };
      const token = sessionStorage.getItem("token");
      const res = await fetch(`/api/users/${teamManager.id}/team-members`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      return res.json();
    },
    enabled: !!teamManager?.id,
  });

  const teamMembers: any[] = teamMembersData?.members || [];

  // ── Mutations ─────────────────────────────────────────────────────────────
  const createMutation = useMutation({
    mutationFn: async (data: FormValues) => mutationRequest("POST", "/api/gm-pool/gm", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/gm-pool"] });
      setDialogOpen(false); form.reset();
      toast({ title: "Success", description: "GM Entry created successfully" });
    },
    onError: (err: any) => toast({ title: "Error", description: err?.message || "Failed to create GM entry", variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/gm-pool/${id}`, undefined),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/gm-pool"] });
      toast({ title: "Deleted", description: "GM Entry has been deleted" });
    },
  });

  const addMemberMutation = useMutation({
    mutationFn: async (memberId: string) => {
      const token = sessionStorage.getItem("token");
      const res = await fetch(`/api/users/${teamManager?.id}/team-members`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ memberId }),
      });
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
    onSuccess: () => { refetchTeam(); toast({ title: "Member added" }); },
    onError: () => toast({ title: "Error", description: "Failed to add member", variant: "destructive" }),
  });

  const removeMemberMutation = useMutation({
    mutationFn: async (memberId: string) => {
      const token = sessionStorage.getItem("token");
      const res = await fetch(`/api/users/${teamManager?.id}/team-members/${memberId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
    onSuccess: () => { refetchTeam(); toast({ title: "Member removed" }); },
    onError: () => toast({ title: "Error", description: "Failed to remove member", variant: "destructive" }),
  });

  // ── Filter logic ──────────────────────────────────────────────────────────
  const allEntries: GmEntry[] = (rawData?.data || []).map((e: any) => ({
    ...e,
    companyName: e.company || e.companyName,
    packageType: e.package || e.packageType,
    entryType: gmTypeLabel(e.type ?? e.entryType),
    amountUsd: e.orderDollar || e.amountUsd,
    amountPkr: e.pkr || e.amountPkr,
    accountManagerStatus: e.accountManagerStatus,
    hodStatus: e.hodStatus,
    alibabaStatus: e.alibabaStatus || e.alibaba_status,
    packagePrice: e.packagePrice || e.package_price,
    discount: e.discount,
    abDiscount: e.abDiscount || e.alibaba_discount_usd,
    extraDiscount: e.extraDiscount || e.extra_discount_usd || e.extraDiscountDollar,
    extraDiscountDollar: e.extraDiscountDollar || e.extra_discount_hod,
    extraDiscountPkr: e.extraPkrDiscount || e.extraDiscountPkr || e.extra_discount_pkr,
    totalDiscount: e.totalDiscount || (Number(e.abDiscount || e.alibaba_discount_usd || 0) + Number(e.extraDiscount || e.extra_discount_usd || e.extraDiscountDollar || 0)).toString(),
    paymentProofUrl: e.paymentProofUrl || e.payment_proof_url,
    paymentStatus: e.paymentStatus || e.payment_status,
    payDate: e.paymentDate || e.payDate || e.pay_date,
    createdAt: e.createdAt || e.created_at,
    // is_loan / is_partial_payment are 0/1 integers in the DB. As raw numbers,
    // `{entry.isLoan && <Badge/>}` rendered a literal "0" (the "000" glued to every
    // DRM ID and the stray "0" in Action) - always booleans from here on.
    isLoan: e.isLoan === true || Number(e.isLoan) === 1,
    isPartialPayment: e.isPartialPayment === true || Number(e.isPartialPayment) === 1,
  }));

  const isVisibleStatus = (e: GmEntry) => {
    // Full / Partial tabs list only entries still waiting on Alibaba (Alibaba Status =
    // Pending); once Alibaba is Yes/No the entry leaves this page. The LOAN tab keeps every
    // loan regardless of Alibaba status, like the old DRM (85 there vs 23 here before).
    if (!e.isLoan && alibabaBadge(e.alibabaStatus).label !== "Pending") return false;
    const isApproved = e.status === "Approved" || e.accountManagerStatus === "approved" || (e.approvalStatus === "pending_managers" && e.accountManagerStatus === "pending");
    const isHodRejected = e.hodStatus === "rejected";
    const isAcctRejected = e.accountManagerStatus === "rejected";
    return isApproved || isHodRejected || isAcctRejected;
  };

  const homeCount = allEntries.filter(e => !e.isLoan && !e.isPartialPayment && isVisibleStatus(e)).length;
  const loanCount = allEntries.filter(e => e.isLoan && isVisibleStatus(e)).length;
  const partialCount = allEntries.filter(e => e.isPartialPayment && isVisibleStatus(e)).length;

  const baseEntries = useMemo(() => {
    const f = allEntries.filter(isVisibleStatus);
    if (topTab === "loan") return f.filter(e => e.isLoan);
    if (topTab === "partial") return f.filter(e => e.isPartialPayment);
    return f.filter(e => !e.isLoan && !e.isPartialPayment);
  }, [allEntries, topTab]);

  const approvedCount = baseEntries.filter(e => e.status === "Approved" || e.accountManagerStatus === "approved" || (e.approvalStatus === "pending_managers" && e.accountManagerStatus === "pending")).length;
  const hodRejectedCount = baseEntries.filter(e => e.hodStatus === "rejected").length;
  const acctRejectedCount = baseEntries.filter(e => e.accountManagerStatus === "rejected").length;
  // LOAN GM → approved loans whose installments are not all collected yet. Balances
  // under $1 are rounding leftovers and are ignored.
  const isPendingLoanInstallment = (e: GmEntry) =>
    e.isLoan && e.accountManagerStatus === "approved" && Number(e.remainingUsd || 0) >= 1;
  const pendingLoanInstCount = baseEntries.filter(isPendingLoanInstallment).length;

  const filteredEntries = useMemo(() => {
    let f = [...baseEntries];

    // (Top tab filtering is already handled by baseEntries)

    // status filter
    if (statusFilter === "Approved") {
      f = f.filter(e => e.status === "Approved" || e.accountManagerStatus === "approved" || (e.approvalStatus === "pending_managers" && e.accountManagerStatus === "pending"));
    } else if (statusFilter === "HOD Rejected") {
      f = f.filter(e => e.hodStatus === "rejected");
    } else if (statusFilter === "Account Rejected") {
      f = f.filter(e => e.accountManagerStatus === "rejected");
    } else if (statusFilter === "Pending Loan Installment") {
      f = topTab === "loan" ? f.filter(isPendingLoanInstallment) : f;
    }

    // search
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      f = f.filter(e =>
        e.drmId.toLowerCase().includes(q) ||
        e.companyName.toLowerCase().includes(q) ||
        e.memberId?.toLowerCase().includes(q) ||
        e.orderId?.toLowerCase().includes(q) ||
        e.salesPersonName?.toLowerCase().includes(q)
      );
    }
    return f;
  }, [allEntries, topTab, statusFilter, searchQuery]);

  const totalPages = Math.ceil(filteredEntries.length / pageSize);
  const paginatedEntries = filteredEntries.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const openTeamDialog = (user: User) => { setTeamManager(user); setMemberSearch(""); setTeamDialogOpen(true); };

  const availableUsers = (allUsers?.users || [])
    .filter(u => u.id !== teamManager?.id && !teamMembers.find(m => m.id === u.id))
    // Disabled profiles (role 54 "Deactive") can't be added to a team.
    .filter(u => !(u as any).isDeactive)
    .filter(u => {
      if (!memberSearch) return true;
      const s = memberSearch.toLowerCase();
      return (u.fullName || u.name || "").toLowerCase().includes(s) || u.email.toLowerCase().includes(s);
    });

  const handleViewEntry = (entry: GmEntry) => { setDetailGmId(entry.id); };

  // ── Row background (Professional styling)
  const rowBg = (i: number) => i % 2 === 0
    ? "bg-white hover:bg-blue-50/50 dark:bg-zinc-900 dark:hover:bg-zinc-800/60"
    : "bg-slate-50 hover:bg-blue-50/50 dark:bg-zinc-900/50 dark:hover:bg-zinc-800/40";

  const fmtUsd = (v: string | null) => v ? `$ ${parseFloat(v).toLocaleString("en-US", { minimumFractionDigits: 2 })}` : "-";
  const fmtPkr = (v: string | null) => v ? Math.round(parseFloat(v)).toLocaleString() : "-";
  // Raw workflow status columns (account/HOD/Alibaba) sometimes hold backend
  // enum values like "NOT_STARTED" instead of a human label — normalize any
  // of those to a friendly Title Case instead of showing the raw value.
  const fmtStatusLabel = (raw: string | null | undefined) => {
    if (!raw) return "—";
    if (raw === "NOT_STARTED") return "Pending";
    return raw.replace(/_/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase());
  };

  // ─────────────────────────────────────────────────────────────────────────
  return (
    <div className="flex flex-col h-full">
      {/* ── Page Title ── */}
      <div className="px-4 pt-3 pb-1 flex items-center justify-between">
        <h1 className="text-lg font-bold text-gray-800 tracking-wide dark:text-zinc-100">
          CREATE GM <span className="text-gray-400 font-light">/ </span>
        </h1>
        {/* "Add GM Entry" button removed on request (GM entries are added from the sales flow). */}
      </div>

      {/* ── Top Tabs: Full GM | LOAN GM | Partial GM ── */}
      <div className="flex flex-wrap border-b border-gray-200 overflow-x-auto dark:border-zinc-800">
        {([
          { key: "home", label: "Full GM", count: homeCount },
          { key: "loan", label: "LOAN GM", count: loanCount },
          { key: "partial", label: "Partial GM", count: partialCount },
        ] as const).map(tab => {
          const isActive = topTab === tab.key;
          return (
            <button
              key={tab.key}
              onClick={() => {
                setTopTab(tab.key as TopTab);
                setCurrentPage(1);
                if (tab.key !== "loan" && statusFilter === "Pending Loan Installment") setStatusFilter("Approved");
              }}
              className={`flex-1 min-w-[120px] py-2.5 text-sm font-semibold flex items-center justify-center gap-2 transition-colors border-r border-gray-200 last:border-r-0 ${
                isActive 
                  ? "bg-blue-600 text-white" 
                  : "bg-white dark:bg-zinc-900 text-slate-600 dark:text-zinc-400 hover:bg-slate-50"
              }`}
            >
              {tab.label}
              <span className={`text-xs font-bold px-2 py-0.5 rounded shadow-sm ${
                isActive ? "bg-white text-blue-700" : "bg-blue-500 text-white"
              }`}>
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* ── Status Buttons ── */}
      <div className="flex flex-wrap border-b border-gray-200 overflow-x-auto dark:border-zinc-800">
        {([
          { key: "Approved", label: "Approved", count: approvedCount, color: "emerald" },
          { key: "HOD Rejected", label: "HOD Rejected", count: hodRejectedCount, color: "rose" },
          { key: "Account Rejected", label: "Account Rejected", count: acctRejectedCount, color: "orange" },
          ...(topTab === "loan"
            ? [{ key: "Pending Loan Installment", label: "Pending Loan Installment", count: pendingLoanInstCount, color: "amber" }]
            : []),
        ] as const).map(tab => {
          const isActive = statusFilter === tab.key;
          const colorMap: Record<string, { active: string; badge: string }> = {
            emerald: { active: "bg-emerald-600 text-white", badge: isActive ? "bg-white text-emerald-700" : "bg-emerald-500 text-white" },
            rose: { active: "bg-rose-600 text-white", badge: isActive ? "bg-white text-rose-700" : "bg-rose-500 text-white" },
            orange: { active: "bg-orange-600 text-white", badge: isActive ? "bg-white text-orange-700" : "bg-orange-500 text-white" },
            amber: { active: "bg-amber-500 text-white", badge: isActive ? "bg-white text-amber-700" : "bg-amber-500 text-white" },
          };
          const c = colorMap[tab.color];
          return (
            <button
              key={tab.key}
              onClick={() => { setStatusFilter(tab.key as StatusFilter); setCurrentPage(1); }}
              className={`flex-1 min-w-[120px] py-2 text-sm font-semibold flex items-center justify-center gap-1.5 transition-colors border-r border-gray-200 last:border-r-0 ${isActive ? c.active : "bg-white dark:bg-zinc-900 text-slate-600 dark:text-zinc-400 hover:bg-slate-50"
                }`}
            >
              {tab.label}
              <span className={`text-xs font-bold px-1.5 py-0.5 rounded shadow-sm ${c.badge}`}>{tab.count}</span>
            </button>
          );
        })}
      </div>

      {/* ── Controls Row: Show / entries + Search ── */}
      <div className="flex items-center justify-between px-3 py-2 bg-white border-b border-gray-200 dark:bg-zinc-900 dark:border-zinc-800">
        <div className="flex items-center gap-1.5 text-sm text-gray-600 dark:text-zinc-300">
          <span>Show</span>
          <select
            value={pageSize}
            onChange={e => { setPageSize(parseInt(e.target.value)); setCurrentPage(1); }}
            className="border border-gray-300 rounded px-2 py-0.5 text-sm bg-white focus:outline-none dark:bg-zinc-900 dark:border-zinc-800"
          >
            {[10, 30, 50, 100].map(n => <option key={n} value={n}>{n}</option>)}
          </select>
          <span>entries</span>
        </div>
        <div className="flex items-center gap-1.5 text-sm text-gray-600 dark:text-zinc-300">
          <span>Search:</span>
          <input
            type="text"
            value={searchQuery}
            onChange={e => { setSearchQuery(e.target.value); setCurrentPage(1); }}
            className="border border-gray-300 rounded px-2 py-0.5 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-blue-400 w-48 dark:bg-zinc-900 dark:border-zinc-800"
          />
        </div>
      </div>

      {/* ── Table ── */}
      <div className="flex-1 overflow-auto bg-white dark:bg-zinc-900">
        {isLoading ? (
          <div className="flex items-center justify-center h-40">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500" />
          </div>
        ) : (
          <table className="w-full text-xs min-w-[1200px] border-collapse">
            <thead>
              <tr className="bg-slate-100/80 text-slate-700 dark:bg-zinc-900 dark:text-zinc-400 border-y border-slate-200 dark:border-zinc-800 shadow-sm">
                {["No", "DRM ID", "Member id", "Order id", "Company", "Sale Person", "Added by", "Package", "Type", "Dollar", "Order Dollar", "Customer Dollar", "Dollar Rate", "PKR", "Screenshot", "Discount", "Extra $ discount", "Extra PKR Discount", "Total Discount", "Status", "Create date", "Account status", "HOD status", "Alibaba Status", "Pay Date", "Action"].map(h => (
                  <th key={h} className="px-3 py-2.5 text-left font-semibold whitespace-nowrap">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {paginatedEntries.length === 0 ? (
                <tr>
                  <td colSpan={15} className="text-center py-12 text-gray-400">No entries found</td>
                </tr>
              ) : paginatedEntries.map((entry, i) => (
                <tr key={entry.id} className={`${rowBg(i)} border-b border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-200 transition-colors`}>
                  <td className="px-3 py-2 font-medium">
                    {(currentPage - 1) * pageSize + i + 1}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <div className="flex items-center gap-1.5 font-medium text-slate-900 dark:text-slate-100">
                      {entry.drmId}
                      {entry.isLoan && <span className="bg-amber-400 text-white text-[10px] px-1.5 py-0.5 rounded shadow-sm">L</span>}
                      {entry.isPartialPayment && <span className="bg-purple-400 text-white text-[10px] px-1.5 py-0.5 rounded shadow-sm">P</span>}
                      {(entry.isPartialPayment || entry.isLoan) && !!entry.installmentsTotal && (
                        <span
                          title="Installments collected / scheduled"
                          className={cn(
                            "text-[10px] px-1.5 py-0.5 rounded shadow-sm font-semibold",
                            entry.fullyPaid ? "bg-emerald-100 text-emerald-700" : "bg-gray-100 text-gray-600"
                          )}
                        >
                          {entry.installmentsCollected || 0}/{entry.installmentsTotal}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2 text-[11px] max-w-[100px] truncate text-slate-500" title={entry.memberId || ""}>{entry.memberId || "—"}</td>
                  <td className="px-3 py-2 text-[11px] max-w-[130px] truncate text-slate-500" title={entry.orderId || ""}>{entry.orderId || "—"}</td>
                  <td className="px-3 py-2 max-w-[160px] font-semibold text-slate-800 dark:text-slate-200">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate" title={entry.companyName}>{entry.companyName}</span>
                      {entry.isRefunded && (
                        <Badge className="bg-red-100 text-red-700 hover:bg-red-100 text-[10px] px-1.5 py-0 shrink-0">Refunded</Badge>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2 truncate max-w-[120px]" title={entry.salesPersonName || ""}>
                    {entry.salesPersonName || "—"}
                  </td>
                  <td className="px-3 py-2 truncate max-w-[120px]" title={entry.addedByName || ""}>{entry.addedByName || "—"}</td>
                  <td className="px-3 py-2 whitespace-nowrap font-medium text-slate-600">{entry.packageType || "—"}</td>
                  <td className="px-3 py-2">
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full shadow-sm ${typeBg[entry.entryType] || "bg-slate-400 text-white"}`}>
                      {entry.entryType || "—"}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap font-medium text-slate-600">{fmtUsd(entry.packagePrice || entry.amountUsd)}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap font-semibold text-slate-800">{fmtUsd(entry.amountUsd)}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap font-medium text-slate-600">{fmtUsd(entry.customerDollar)}</td>
                  <td className="px-3 py-2 text-right font-medium text-slate-500">{entry.dollarRate || "—"}</td>
                  <td className="px-3 py-2 text-right font-bold text-slate-800">{fmtPkr(entry.amountPkr)}</td>
                  <td className="px-3 py-2 text-center">
                    {entry.paymentProofUrl ? (
                      <button
                        onClick={() => window.open(entry.paymentProofUrl || "", "_blank")}
                        className="text-blue-500 hover:text-blue-700 bg-blue-50 hover:bg-blue-100 p-1.5 rounded-full transition-colors"
                        title="View Screenshot"
                      >
                        <Eye className="h-4 w-4" />
                      </button>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap text-slate-600">{fmtUsd(entry.abDiscount) || entry.discount || "—"}{discountPct(entry.abDiscount, entry.packagePrice)}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap text-slate-600">{fmtUsd(entry.extraDiscount) || "—"}{discountPct(entry.extraDiscount, entry.packagePrice)}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap text-slate-600">{fmtPkr(entry.extraDiscountPkr) || "—"}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap font-medium text-slate-700">{fmtUsd(entry.totalDiscount) || "—"}{discountPct(entry.totalDiscount, entry.packagePrice)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {(() => {
                      // Old-DRM entries (status Completed/Pending) show their payment status
                      // (Cash Received / Online Paid / Customer Paid) like the old page.
                      // (old webxl_verify_gm.status - never the Alibaba "Yes"/account pay status)
                      const legacy = String((entry as any).legacyStatus ?? "").trim();
                      if (legacy) {
                        return <span className={`text-[10px] font-bold px-2 py-1 rounded-full shadow-sm ${PAYMENT_STATUS_BG(legacy)}`}>{legacy}</span>;
                      }
                      const s = entry.status;
                      const isAcctRejected = s === "Account Rejected" || s === "Rejected";
                      const label = isAcctRejected ? "Account Rejected" : (s || "—");
                      const cls =
                        s === "Approved" ? "bg-emerald-500 text-white" :
                          s === "HOD Approved" ? "bg-indigo-500 text-white" :
                            s === "Pending" ? "bg-amber-500 text-white" :
                              s === "HOD Rejected" ? "bg-rose-500 text-white" :
                                isAcctRejected ? "bg-orange-500 text-white" :
                                  s === "Withdrawn" ? "bg-slate-500 text-white" :
                                    "bg-slate-400 text-white";
                      return <span className={`text-[10px] font-bold px-2 py-1 rounded-full shadow-sm ${cls}`}>{label}</span>;
                    })()}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-slate-500">
                    {entry.createdAt ? new Date(entry.createdAt).toLocaleDateString() : "—"}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-slate-600 capitalize">
                    {fmtStatusLabel(entry.accountManagerStatus)}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-slate-600 capitalize">
                    {fmtStatusLabel(entry.hodStatus)}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-slate-600 capitalize">
                    {(() => {
                      const b = alibabaBadge(entry.alibabaStatus);
                      return <span className={`text-[10px] font-bold px-2 py-1 rounded-full shadow-sm ${b.cls}`}>{b.label}</span>;
                    })()}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-slate-600">
                    {/* old DRM: d-m-Y, or a grey "Waiting" badge when not paid yet */}
                    {(() => {
                      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(entry.payDate ?? ""));
                      return m ? `${m[3]}-${m[2]}-${m[1]}` : (
                        <span className="text-[10px] font-bold px-2 py-1 rounded-full shadow-sm bg-slate-400 text-white">Waiting</span>
                      );
                    })()}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1.5">
                      {/* ── Account Approve (HOD-approved / pending_managers) ──
                          Opens Accountant Approve modal for Full / Loan / Partial.
                          Loan & Partial: the buttons show only once all installments
                          are collected; screenshot is optional.
                          Full: payment screenshot is required. */}
                      {(entry.approvalStatus === "pending_managers" && entry.accountManagerStatus === "pending" && installmentsComplete(entry)) && (
                        <button
                          onClick={() => setApproveModalEntry(entry)}
                          title="Account Approve"
                          className="flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-600 hover:text-white transition-colors shadow-sm"
                        >
                          <CheckCircle className="h-3.5 w-3.5" />
                          Approve
                        </button>
                      )}
                      {(entry.approvalStatus === "pending_managers" && entry.accountManagerStatus === "pending" && installmentsComplete(entry)) && (
                        <button
                          onClick={() => { setRejectReason(""); setRejectEntry(entry); }}
                          title="Account Reject"
                          className="flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-md bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-600 hover:text-white transition-colors shadow-sm"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Reject
                        </button>
                      )}
                      {entry.accountManagerStatus === "rejected" && String(entry.hodStatus || "").toLowerCase() === "approved" && (
                        <button
                          onClick={() => { setReopenReason(""); setReopenEntry(entry); }}
                          title="Re-open for Account approval"
                          className="flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-md bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-500 hover:text-white transition-colors shadow-sm whitespace-nowrap"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Re-open
                        </button>
                      )}
                      {(entry.approvalStatus === "pending_managers" && entry.accountManagerStatus === "pending" && !installmentsComplete(entry)) && (
                        <span
                          title="Accounts can approve or reject this GM after all installments are received"
                          className="text-[10px] font-semibold px-2 py-1 rounded-md bg-amber-50 text-amber-700 border border-amber-200 whitespace-nowrap"
                        >
                          Installments {entry.installmentsCollected || 0}/{entry.installmentsTotal || "?"}
                        </span>
                      )}
                      {/* ── Installment receipts / loan terms ──
                          Loan & Partial: wallet opens installment ledger.
                          Loan also has terms dialog. Full GM has neither. */}
                      {(entry.isPartialPayment || entry.isLoan) && (
                        <button
                          onClick={() => { setStage3Entry(entry); setPartialDialogOpen(true); }}
                          className="text-purple-600 hover:text-purple-800 bg-purple-50 hover:bg-purple-100 p-1.5 rounded-md transition-colors"
                          title={entry.isLoan ? "Loan installment receipts" : "Partial payment receipts"}
                        >
                          <Wallet className="h-4 w-4" />
                        </button>
                      )}
                      {/* Loan terms (bank) button removed from the LOAN GM tab on request. */}
                      {/* ── Normal actions ── */}
                      <button onClick={() => handleViewEntry(entry)} className="text-blue-600 hover:text-blue-800 bg-blue-50 hover:bg-blue-100 p-1.5 rounded-md transition-colors" title="View">
                        <Eye className="h-4 w-4" />
                      </button>
                      {(() => {
                        const isFullyApproved = entry.hodStatus?.toLowerCase() === "approved" && entry.accountManagerStatus?.toLowerCase() === "approved";
                        const isApprovedTab = statusFilter === "Approved" || statusFilter === "Pending Loan Installment";
                        const disableDelete = isApprovedTab || isFullyApproved || deleteMutation.isPending;

                        return (
                          <button
                            onClick={() => !disableDelete && deleteMutation.mutate(entry.id)}
                            disabled={disableDelete}
                            className={`p-1.5 rounded-md transition-colors ${disableDelete ? "text-slate-400 bg-slate-100 cursor-not-allowed" : "text-rose-600 hover:text-rose-800 bg-rose-50 hover:bg-rose-100"}`}
                            title={disableDelete ? (isApprovedTab ? "Delete disabled in Approved tab" : "Cannot delete fully approved entry") : "Delete"}
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        );
                      })()}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* ── Pagination ── */}
      <div className="flex items-center justify-between px-3 py-2 bg-white border-t border-gray-200 text-xs text-gray-500 dark:bg-zinc-900 dark:text-zinc-400 dark:border-zinc-800">
        <span>
          Showing {paginatedEntries.length > 0 ? (currentPage - 1) * pageSize + 1 : 0} to{" "}
          {Math.min(currentPage * pageSize, filteredEntries.length)} of {filteredEntries.length} entries
        </span>
        <div className="flex items-center gap-1">
          <button
            onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
            disabled={currentPage === 1}
            className="px-2 py-1 border rounded text-xs disabled:opacity-40 hover:bg-gray-50 dark:hover:bg-zinc-800"
          >
            Previous
          </button>
          {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
            let pn = totalPages <= 5 ? i + 1 : currentPage <= 3 ? i + 1 : currentPage >= totalPages - 2 ? totalPages - 4 + i : currentPage - 2 + i;
            return (
              <button
                key={pn}
                onClick={() => setCurrentPage(pn)}
                className={`w-7 h-7 border rounded text-xs ${currentPage === pn ? "bg-blue-600 text-white border-blue-600" : "hover:bg-gray-50"}`}
              >
                {pn}
              </button>
            );
          })}
          <button
            onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
            disabled={currentPage === totalPages || totalPages === 0}
            className="px-2 py-1 border rounded text-xs disabled:opacity-40 hover:bg-gray-50 dark:hover:bg-zinc-800"
          >
            Next
          </button>
        </div>
      </div>

      {/* ════════════ Add GM Entry Dialog ════════════ */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Add GM Entry</DialogTitle></DialogHeader>
          <Form {...form}>
            <form onSubmit={form.handleSubmit(d => {
              if (isAcctCompanyDuplicate || isAcctMemberIdDuplicate || isAcctOrderIdDuplicate) {
                const msg = isAcctMemberIdDuplicate ? "Member ID already exists." : isAcctOrderIdDuplicate ? "Order ID already exists." : "Company already exists.";
                toast({ title: "Validation Error", description: msg, variant: "destructive" });
                return;
              }
              createMutation.mutate(d);
            })} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <FormField control={form.control} name="gmType" render={({ field }) => (
                  <FormItem><FormLabel>GM Type *</FormLabel>
                    <Select onValueChange={field.onChange} defaultValue={field.value}>
                      <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                      <SelectContent>
                        <SelectItem value="GM">GM</SelectItem>
                        <SelectItem value="TempGM">Temp GM</SelectItem>
                        <SelectItem value="RefundGM">Refund GM</SelectItem>
                      </SelectContent>
                    </Select><FormMessage /></FormItem>
                )} />
                <FormField control={form.control} name="drmId" render={({ field }) => (
                  <FormItem><FormLabel>DRM ID *</FormLabel><FormControl><Input placeholder="DRM ID" {...field} /></FormControl><FormMessage /></FormItem>
                )} />
                <FormField control={form.control} name="memberId" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Member ID</FormLabel>
                    <FormControl><Input placeholder="Optional" {...field} /></FormControl>
                    {isAcctMemberIdDuplicate ? <p className="text-xs text-destructive font-semibold mt-1">Member ID already exists.</p> : null}
                    <FormMessage />
                  </FormItem>
                )} />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <FormField control={form.control} name="orderId" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Order ID</FormLabel>
                    <FormControl><Input placeholder="Optional" {...field} /></FormControl>
                    {isAcctOrderIdDuplicate ? <p className="text-xs text-destructive font-semibold mt-1">Order ID already exists.</p> : null}
                    <FormMessage />
                  </FormItem>
                )} />
                <FormField control={form.control} name="companyName" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Company Name *</FormLabel>
                    <FormControl><Input placeholder="Company" {...field} /></FormControl>
                    {isAcctCompanyDuplicate ? <p className="text-xs text-destructive font-semibold mt-1">Company already exists.</p> : null}
                    <FormMessage />
                  </FormItem>
                )} />
                <FormField control={form.control} name="packageType" render={({ field }) => (
                  <FormItem><FormLabel>Package *</FormLabel>
                    <Select onValueChange={field.onChange} defaultValue={field.value}>
                      <FormControl><SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger></FormControl>
                      <SelectContent>{packageTypes.map(p => <SelectItem key={p} value={p}>{p}</SelectItem>)}</SelectContent>
                    </Select><FormMessage /></FormItem>
                )} />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <FormField control={form.control} name="entryType" render={({ field }) => (
                  <FormItem><FormLabel>Type *</FormLabel>
                    <Select onValueChange={field.onChange} defaultValue={field.value}>
                      <FormControl><SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger></FormControl>
                      <SelectContent>{entryTypes.map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
                    </Select><FormMessage /></FormItem>
                )} />
                <FormField control={form.control} name="salesPersonName" render={({ field }) => (
                  <FormItem><FormLabel>Sale Person</FormLabel><FormControl><Input placeholder="Optional" {...field} /></FormControl><FormMessage /></FormItem>
                )} />
                <FormField control={form.control} name="addedByName" render={({ field }) => (
                  <FormItem><FormLabel>Added By</FormLabel><FormControl><Input placeholder="Optional" {...field} /></FormControl><FormMessage /></FormItem>
                )} />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <FormField control={form.control} name="amountUsd" render={({ field }) => (
                  <FormItem><FormLabel>Dollar (USD) *</FormLabel><FormControl><Input type="number" step="0.01" placeholder="0.00" {...field} /></FormControl><FormMessage /></FormItem>
                )} />
                <FormField control={form.control} name="customerDollar" render={({ field }) => (
                  <FormItem><FormLabel>Customer Dollar</FormLabel><FormControl><Input type="number" step="0.01" placeholder="0.00" {...field} /></FormControl><FormMessage /></FormItem>
                )} />
                <FormField control={form.control} name="dollarRate" render={({ field }) => (
                  <FormItem><FormLabel>Dollar Rate</FormLabel><FormControl><Input type="number" step="0.01" placeholder="0.00" {...field} /></FormControl><FormMessage /></FormItem>
                )} />
                <FormField control={form.control} name="amountPkr" render={({ field }) => (
                  <FormItem><FormLabel>PKR</FormLabel><FormControl><Input type="number" step="0.01" placeholder="0.00" {...field} /></FormControl><FormMessage /></FormItem>
                )} />
              </div>
              <div className="flex items-center gap-6">
                <FormField control={form.control} name="isLoan" render={({ field }) => (
                  <FormItem className="flex items-center gap-2 space-y-0">
                    <FormControl><Checkbox checked={field.value} onCheckedChange={field.onChange} /></FormControl>
                    <FormLabel className="font-normal cursor-pointer">Mark as Loan</FormLabel>
                  </FormItem>
                )} />
                <FormField control={form.control} name="isPartialPayment" render={({ field }) => (
                  <FormItem className="flex items-center gap-2 space-y-0">
                    <FormControl><Checkbox checked={field.value} onCheckedChange={field.onChange} /></FormControl>
                    <FormLabel className="font-normal cursor-pointer">Partial Payment</FormLabel>
                  </FormItem>
                )} />
              </div>
              <FormField control={form.control} name="notes" render={({ field }) => (
                <FormItem><FormLabel>Notes</FormLabel><FormControl>
                  <Textarea placeholder="Notes..." className="min-h-[80px]" {...field} />
                </FormControl><FormMessage /></FormItem>
              )} />
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
                <Button type="submit" disabled={createMutation.isPending}>
                  {createMutation.isPending ? "Saving..." : "Add Entry"}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* ════════════ View Dialog ════════════ */}
      <GmDetailInvoicesModal gmId={detailGmId} onClose={() => setDetailGmId(null)} />

      {/* ════════════ Team Members Dialog ════════════ */}
      <Dialog open={teamDialogOpen} onOpenChange={open => { setTeamDialogOpen(open); if (!open) setTeamManager(null); }}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-hidden flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UserCog className="h-5 w-5 text-blue-500" /> Team Members
            </DialogTitle>
            {teamManager && (
              <p className="text-sm text-muted-foreground">
                Managing team for:{" "}
                <span className="font-semibold text-foreground">
                  {teamManager.fullName || teamManager.name || teamManager.email}
                </span>
                {teamManager.role && <span className="ml-1 text-xs bg-muted px-1.5 py-0.5 rounded">{teamManager.role}</span>}
              </p>
            )}
          </DialogHeader>

          <div className="flex-1 overflow-y-auto space-y-4 py-2 pr-1">
            {/* Current Team */}
            <div>
              <div className="flex items-center gap-2 mb-2">
                <Users className="h-4 w-4 text-muted-foreground" />
                <span className="text-sm font-semibold">Current Team</span>
                <span className="bg-primary/10 text-primary text-xs font-bold px-2 py-0.5 rounded-full">{teamMembers.length}</span>
              </div>
              {teamMembers.length === 0 ? (
                <div className="text-sm text-muted-foreground bg-muted/40 rounded-lg p-3 text-center">No team members yet. Add members below.</div>
              ) : (
                <div className="space-y-1.5 max-h-40 overflow-y-auto">
                  {teamMembers.map((member: any) => (
                    <div key={member.id} className="flex items-center justify-between p-2 bg-muted/40 rounded-lg border border-border/40">
                      <div className="flex items-center gap-2">
                        <div className="h-7 w-7 rounded-full bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center text-white text-xs font-bold">
                          {(member.fullName || member.name || member.email || "?")[0].toUpperCase()}
                        </div>
                        <div>
                          <p className="text-sm font-medium leading-none">{member.fullName || member.name || member.email}</p>
                          <p className="text-xs text-muted-foreground">{member.email} · {member.role || "—"}</p>
                        </div>
                      </div>
                      <button onClick={() => removeMemberMutation.mutate(member.id)} disabled={removeMemberMutation.isPending}
                        className="h-6 w-6 rounded-full flex items-center justify-center text-red-400 hover:text-red-600 hover:bg-red-50 transition-colors">
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Add Member */}
            <div>
              <div className="flex items-center gap-2 mb-2">
                <Plus className="h-4 w-4 text-muted-foreground" />
                <span className="text-sm font-semibold">Add Member</span>
              </div>
              <div className="relative mb-2">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                <input type="text" value={memberSearch} onChange={e => setMemberSearch(e.target.value)}
                  placeholder="Search users by name or email..."
                  className="w-full pl-9 pr-3 py-2 text-sm border border-input rounded-md bg-background focus:outline-none focus:ring-2 focus:ring-ring" />
              </div>
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {availableUsers.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-4">
                    {memberSearch ? "No users match your search" : "All users are already in the team"}
                  </p>
                ) : availableUsers.map(user => (
                  <div key={user.id} className="flex items-center justify-between p-2 rounded-lg border border-border/40 hover:bg-muted/30 transition-colors">
                    <div className="flex items-center gap-2">
                      <div className="h-7 w-7 rounded-full bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-white text-xs font-bold">
                        {(user.fullName || user.name || user.email || "?")[0].toUpperCase()}
                      </div>
                      <div>
                        <p className="text-sm font-medium leading-none">{user.fullName || user.name || user.email}</p>
                        <p className="text-xs text-muted-foreground">{user.email} · {user.role || "—"}</p>
                      </div>
                    </div>
                    <button onClick={() => addMemberMutation.mutate(user.id)} disabled={addMemberMutation.isPending}
                      className="flex items-center gap-1 text-xs font-medium text-blue-600 border border-blue-200 rounded px-2 py-1 hover:bg-blue-50 transition-colors">
                      <Plus className="h-3 w-3" /> Add
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <DialogFooter className="pt-2 border-t">
            <Button variant="outline" size="sm" onClick={() => setTeamDialogOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Patch 5 Stage 3: partial receipts / loan terms dialogs ── */}
      <PartialReceiptsDialog
        gmId={stage3Entry?.id ?? null}
        companyName={stage3Entry?.companyName}
        isPartialPayment={stage3Entry?.isPartialPayment ?? false}
        open={partialDialogOpen}
        onOpenChange={setPartialDialogOpen}
      />
      <LoanTermsDialog
        gmId={stage3Entry?.id ?? null}
        companyName={stage3Entry?.companyName}
        open={loanDialogOpen}
        onOpenChange={setLoanDialogOpen}
      />

      {/* ── Account Reject (reason required) ── */}
      <Dialog open={!!rejectEntry} onOpenChange={(open) => { if (!open && !accountRejectMutation.isPending) setRejectEntry(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Reject GM Entry</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-slate-600">
              <span className="font-semibold">{rejectEntry?.companyName || "This GM entry"}</span> will move to the
              Account Rejected tab and the sales person will be notified with your reason.
            </p>
            <Textarea
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Reason for rejection (required)"
              rows={3}
              maxLength={500}
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectEntry(null)} disabled={accountRejectMutation.isPending}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={!rejectReason.trim() || accountRejectMutation.isPending}
              onClick={() => rejectEntry && accountRejectMutation.mutate({ id: rejectEntry.id, comment: rejectReason.trim() })}
            >
              {accountRejectMutation.isPending ? "Rejecting..." : "Reject"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!reopenEntry} onOpenChange={(open) => { if (!open && !accountReopenMutation.isPending) setReopenEntry(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Re-open GM Entry</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-slate-600">
              <span className="font-semibold">{reopenEntry?.companyName || "This GM entry"}</span> will leave the
              Account Rejected tab and wait for Account approval again under the Approved tab.
            </p>
            <Textarea
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              placeholder="Reason (optional)"
              rows={3}
              maxLength={500}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReopenEntry(null)} disabled={accountReopenMutation.isPending}>
              Cancel
            </Button>
            <Button
              disabled={accountReopenMutation.isPending}
              onClick={() => reopenEntry && accountReopenMutation.mutate({ id: reopenEntry.id, reason: reopenReason.trim() })}
            >
              {accountReopenMutation.isPending ? "Re-opening..." : "Re-open"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Accountant Approve Modal (same rules as Account Manager dashboard) ── */}
      <AccountApprovalModal
        open={!!approveModalEntry}
        onOpenChange={(open) => !open && closeApproveModal()}
        gmEntry={
          approveModalEntry
            ? {
                ...approveModalEntry,
                gmType: approveModalEntry.isLoan
                  ? "LOAN"
                  : approveModalEntry.isPartialPayment
                    ? "PARTIAL"
                    : "FULL",
              }
            : null
        }
      />
    </div>
  );
}
