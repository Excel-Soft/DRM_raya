import { DashboardPromotionAside } from "@/components/dashboard-promotion-aside";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest, queryClient, getAuthHeader } from "@/lib/queryClient";
import { useState, useEffect, useMemo } from "react";
import { Link, useLocation } from "wouter";
import { GmApprovalCard } from "@/components/gm-approval-card";
import { AccountsGmSummaryWidget } from "@/components/accounts-gm-summary-widget";
import { useToast } from "@/hooks/use-toast";
import {
    formatPkr,
    invoiceMinimumProjectPkr,
    meetsInvoiceProjectThreshold,
    resolveInvoiceTotalPkr,
} from "@shared/invoice-project-threshold";

function todayYmd() {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
import {
    Users,
    CreditCard,
    Briefcase,
    FileText,
    TrendingUp,
    Activity,
    ArrowUpRight,
    ArrowDownRight,
    MoreHorizontal,
    Plus,
    Loader2,
    Search,
    CheckCircle2,
    Clock,
    AlertCircle,
    Wallet,
    Building2,
    Receipt,
    PieChart,
    ArrowRight,
    DollarSign,
    Check,
    X as XIcon,
    Calendar,
    Eye,
    X,
    Edit,
    PlusCircle,
    ChevronLeft,
    ChevronRight
} from "lucide-react";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
    DialogDescription,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { InvoiceReceipt } from "@/components/invoice/InvoiceReceipt";
import { format } from "date-fns";
import { AccountApprovalModal } from "@/components/account-approval-modal";
import { TableRowsSkeleton } from "@/components/skeletons";

function isInvoiceLockedForEdit(inv: { status?: string } | null | undefined): boolean {
    const s = String(inv?.status ?? "").toLowerCase();
    return s === "paid" || s === "approved";
}

function formatAccountPaymentMethod(raw: string | null | undefined): string {
    if (!raw || !String(raw).trim()) return "-";
    const key = String(raw).toLowerCase().replace(/[^a-z]/g, "");
    const map: Record<string, string> = {
        cash: "Cash",
        banktransfer: "Bank Transfer",
        banktransfar: "Bank Transfer",
        creditcard: "Credit Card",
        cheque: "Cheque",
        check: "Cheque",
        online: "Online",
        free: "Free",
        delay: "Delay",
    };
    return map[key] || raw;
}

function parseInvoiceMeta(inv: { notes?: string | null; paymentMethod?: string | null }) {
    let receiptNumber = "";
    let notePayment = "";
    try {
        if (inv.notes) {
            const p = JSON.parse(inv.notes);
            receiptNumber = p.receiptNumber || "";
            notePayment = p.paymentMethod || "";
        }
    } catch { /* non-JSON notes */ }
    return {
        receiptNumber,
        paymentMethod: inv.paymentMethod || notePayment,
    };
}

const DASHBOARD_PAGE_SIZE = 10;
const MONTHLY_TASK_PAGE_SIZE = 10; // old DRM: 10 per page

export default function AccountManagerDashboard() {
    const { toast } = useToast();
    const [, setLocation] = useLocation();
    // Defaults to "all" — a HOD-approved invoice waiting on a project doesn't
    // stop being actionable just because it wasn't approved today, so the
    // Create Project queue must not hide it by default.
    const [filterType, setFilterType] = useState<'today' | 'account-pending' | 'hod-pending' | 'monthly' | 'monthly-task' | 'martini-status'>('today');
    const [createProjectPage, setCreateProjectPage] = useState(1);
    // Account Quick Approval search (all tabs). Invoice tabs search on the server
    // (they are paged there); Monthly Task / Martini filter their loaded rows.
    const [quickSearch, setQuickSearch] = useState("");
    const [quickSearchQ, setQuickSearchQ] = useState("");
    useEffect(() => {
        const t = setTimeout(() => {
            setQuickSearchQ(quickSearch.trim());
            setCreateProjectPage(1);
        }, 350);
        return () => clearTimeout(t);
    }, [quickSearch]);
    const [invoicePage, setInvoicePage] = useState(1);
    const [createProjectOpen, setCreateProjectOpen] = useState(false);
    const [projectSubmitting, setProjectSubmitting] = useState(false);
    const [selectedGm, setSelectedGm] = useState<any>(null);
    const [approvalModalOpen, setApprovalModalOpen] = useState(false);
    const [approvalGm, setApprovalGm] = useState<any>(null);
    const [viewInvoiceOpen, setViewInvoiceOpen] = useState(false);
    const [viewGm, setViewGm] = useState<any>(null);

    // What was actually invoiced — used for the "Create Project" modal's
    // Project tag, which previously just hardcoded a label from `item.source`
    // (which of the 3 backing tables the row came from) regardless of what
    // was actually ordered, e.g. every standard_invoice row said "Standard
    // Invoice Project" even when its real item was "Alibaba Minisite". Prefer
    // the invoice's own parsed line item name (the same real data the
    // receipt preview already reads correctly) before falling back to a
    // source-based guess for rows with no items breakdown at all.
    const deriveInvoiceProjectLabel = (item: any): string => {
        if (item?.items) {
            try {
                const parsed = typeof item.items === "string" ? JSON.parse(item.items) : item.items;
                const first = Array.isArray(parsed) ? parsed[0] : null;
                const realName = first?.name || first?.title || first?.productName;
                if (realName) return realName;
            } catch {
                // Not JSON — fall through to the guesses below.
            }
        }
        const sourceFallback = item?.source === "product_posting"
            ? "Alibaba Product Posting"
            : item?.source === "standard_invoice"
                ? "Standard Invoice Project"
                : item?.source === "quotation"
                    ? "Project from Quotation"
                    : null;
        return item?.packageType || item?.note || sourceFallback || item?.entryType || "Product Posting Service";
    };

    // Builds the shared InvoiceReceipt component's data shape from a GM pool
    // entry or a mapped invoice entry (see setViewGm call sites below) so both
    // "View" actions render the same canonical invoice design as HOD/Sales.
    const buildInvoiceReceiptData = (g: any) => {
        // Invoice-sourced rows (pending-quotations) don't carry a GM `packageType` —
        // their real name lives in `note` (project_name/notes/note, depending on
        // `source`), so that must be checked before falling back to the generic
        // 'Invoice' tag the view-click handler stamps on for all invoice rows.
        const sourceFallback = g?.source === "product_posting"
            ? "Alibaba Product Posting"
            : g?.source === "standard_invoice"
                ? "Standard Invoice"
                : g?.source === "quotation"
                    ? "Quotation"
                    : null;
        const pkgName = g?.packageType || g?.note || sourceFallback || g?.entryType || "Product Posting Service";
        const lowerPkg = pkgName.toLowerCase();
        let finalItemName = pkgName;
        let finalQty = 1;
        let finalDetail = g?.notes || `${g?.companyName || ""} Details`;
        if (lowerPkg.includes("minisite")) {
            finalItemName = "Alibaba Minisite Service";
            finalDetail = "1";
        } else if (lowerPkg.includes("listing")) {
            finalItemName = "Listing Page Service";
            finalDetail = "1";
        } else if (lowerPkg.includes("product posting")) {
            finalItemName = "Product Posting Service";
            finalQty = 100;
            finalDetail = "100";
        }
        const invoiceNumber = g?.invoiceNumber || g?.invoice_number || "";
        const amountUsd = Number(g?.amountUsd) || Number(g?.grandTotal) || 0;
        const rate = Number(g?.dollarRate) || 280;
        const isLegacyLeg = /^LEG-/i.test(String(invoiceNumber));
        const subTotalPkr = isLegacyLeg
            ? Math.round(Number(g?.subAmount ?? g?.subtotal ?? g?.grandTotal ?? 0))
            : Math.round(amountUsd * rate);

        const discountType = String(g?.discountType || "").toUpperCase();
        const discountVal = Number(g?.discountValue) || 0;
        let discountPkr = 0;
        if (discountType === "AMOUNT") {
            discountPkr = Math.round(discountVal);
        } else if (discountType === "PERCENT" || discountType === "PERCENTAGE") {
            discountPkr = Math.round((subTotalPkr * discountVal) / 100);
        }

        const totalPkr = resolveInvoiceTotalPkr({
            pkrTotal: g?.pkrTotal,
            amountPkr: g?.amountPkr,
            grandTotal: g?.grandTotal ?? g?.amountUsd,
            total: g?.total,
            dollarRate: g?.dollarRate,
            currency: g?.currency,
            invoiceNumber,
        });
        const netTotalPkr = isLegacyLeg
            ? totalPkr
            : Math.max(0, totalPkr || subTotalPkr - discountPkr);

        let parsedItems: any[] = [];
        if (g?.items) {
            try {
                const rawItems = typeof g.items === "string" ? JSON.parse(g.items) : g.items;
                parsedItems = rawItems.map((ri: any) => {
                    const qty = Number(ri.quantity) || 1;
                    const price = Number(ri.price || ri.unitPrice) || 0;
                    // Older invoices saved the placeholder "Service" when the
                    // productId was a nested catalog id — prefer a real title.
                    const rawName = ri.name || ri.title || ri.productName || "";
                    const name =
                        rawName && String(rawName).trim() !== "" && String(rawName).trim() !== "Service"
                            ? rawName
                            : finalItemName || ri.description || "Service";
                    return {
                        name,
                        detail: ri.detail || ri.description || "Details",
                        price: price,
                        quantity: qty,
                        total: qty * price
                    };
                });
            } catch (e) {
                console.error("Failed to parse invoice items", e);
            }
        }

        if (parsedItems.length === 0) {
            parsedItems = [
                {
                    name: finalItemName,
                    detail: finalDetail,
                    price: amountUsd,
                    quantity: finalQty,
                    total: amountUsd,
                }
            ];
        }
        return {
            invoiceNumber: g?.invoiceNumber || (g?.id ? g.id.toString().replace(/\D/g, "") : "9876"),
            date: g?.createdAt ? new Date(g.createdAt) : new Date(),
            from: {
                name: "Web Excels",
                whatsapp: "+92-334-8086611",
                phone: "+92-52-4271592",
                email: "Support@Webexcels.com",
                address: "Al-Amin Center, Paris Rd, Opposite The Sialkot Chamber Of Commerce, Sialkot 51310 Pakistan.",
            },
            to: {
                name: g?.companyName || "-",
                phone: g?.customerPhone || "-",
                email: g?.email || "-",
                address: g?.customerAddress || "-",
            },
            items: parsedItems,
            subTotalUsd: amountUsd,
            subTotalPkr,
            taxUsd: 0,
            discountPkr,
            totalPkr: netTotalPkr,
        };
    };
    const [projectForm, setProjectForm] = useState({
        name: '',
        due: '0',
        amount: '',
        method: '',
        approvalStatus: 'approved',
        project: '',
        receiptNumber: '',
        receiptImage: null as File | null,
        // Old DRM: Delay / Free payments ask for "Payment Receive" date + comments.
        payReceiveDate: '',
        comments: '',
    });

    const queryClient = useQueryClient();

    const [attendanceImportOpen, setAttendanceImportOpen] = useState(false);
    const [attendanceFile, setAttendanceFile] = useState<File | null>(null);
    const [attendancePreview, setAttendancePreview] = useState<any[] | null>(null);

    const attendanceImportMetaQuery = useQuery({
        queryKey: ["/api/account/attendance/import-meta"],
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/account/attendance/import-meta");
            if (!res.ok) throw new Error("Failed to load attendance meta");
            return res.json();
        },
    });

    const attendanceImportMutation = useMutation({
        mutationFn: async (file: File) => {
            const fd = new FormData();
            fd.append("attentiondoc", file);
            const res = await fetch("/api/account/attendance/import-excel", {
                method: "POST",
                body: fd,
                credentials: "include",
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || "Failed to import attendance");
            return data;
        },
        onSuccess: (data) => {
            setAttendancePreview(data.rows || []);
            queryClient.invalidateQueries({ queryKey: ["/api/account/attendance/import-meta"] });
            toast({
                title: "Attendance updated",
                description: `Imported ${data.imported ?? 0}, skipped ${data.skipped ?? 0}, errors ${data.errors ?? 0}.`,
            });
        },
        onError: (err: any) => {
            toast({ title: "Import failed", description: err?.message || "Could not process Excel", variant: "destructive" });
        },
    });

    const [editInvoiceOpen, setEditInvoiceOpen] = useState(false);
    const [makeInvoiceModalOpen, setMakeInvoiceModalOpen] = useState(false);
    const [selectedInvoice, setSelectedInvoice] = useState<any>(null);
    const [invoiceForm, setInvoiceForm] = useState({
        status: "",
        receiptNumber: "",
        paymentMethod: ""
    });

    const updateInvoiceMutation = useMutation({
        mutationFn: async (data: any) => {
            let notesObj: any = {};
            try {
                if (data.invoice.notes) notesObj = JSON.parse(data.invoice.notes);
            } catch (e) {
                notesObj = { originalNote: data.invoice.notes };
            }

            const newNotes = JSON.stringify({
                ...notesObj,
                receiptNumber: data.receiptNumber,
                paymentMethod: data.paymentMethod
            });

            const res = await apiRequest("PATCH", `/api/account/invoices/${data.invoice.id}`, {
                status: data.status,
                notes: newNotes,
                paymentMethod: data.paymentMethod || "BankTransfer"
            });
            if (!res.ok) {
                const errBody = await res.json().catch(() => ({}));
                const msg =
                    errBody?.error?.message ||
                    (typeof errBody?.error === "string" ? errBody.error : "") ||
                    "Failed to update invoice";
                throw new Error(msg);
            }
            return res.json();
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["account-invoices-recent"] });
            queryClient.invalidateQueries({ queryKey: ["account-invoice-stats"] });
            toast({ title: "Success", description: "Invoice updated successfully" });
            setEditInvoiceOpen(false);
        },
        onError: (err: any) => {
            toast({ title: "Error", description: err.message || "Failed to update invoice", variant: "destructive" });
        }
    });

    const handleEditInvoiceClick = (inv: any) => {
        if (isInvoiceLockedForEdit(inv)) {
            toast({
                title: "Cannot edit",
                description: "Paid invoices are locked and cannot be changed.",
                variant: "destructive",
            });
            return;
        }
        setSelectedInvoice(inv);
        const meta = parseInvoiceMeta(inv);
        setInvoiceForm({
            status: inv.status || "Sent",
            receiptNumber: meta.receiptNumber,
            paymentMethod: formatAccountPaymentMethod(meta.paymentMethod) === "-"
                ? ""
                : formatAccountPaymentMethod(meta.paymentMethod),
        });
        setEditInvoiceOpen(true);
    };

    const submitInvoiceUpdate = () => {
        if (!selectedInvoice) return;
        updateInvoiceMutation.mutate({
            invoice: selectedInvoice,
            status: invoiceForm.status,
            receiptNumber: invoiceForm.receiptNumber,
            paymentMethod: invoiceForm.paymentMethod
        });
    };

    // Stats Overview period dropdown — same LD/WC/MC/QC/YC (Last Day/Week/Month/
    // Quarter/Year Cumulative) convention as the HOD dashboard's Top Selling
    // widget, kept independent of `filterType` above (which only scopes the
    // separate Create Project table).
    const STATS_PERIOD_DAYS: Record<string, number> = { LD: 1, WC: 7, MC: 30, QC: 90, YC: 365 };
    const [statsPeriod, setStatsPeriod] = useState("LD");

    const getStatsPeriodRange = (period: string) => {
        const days = STATS_PERIOD_DAYS[period] ?? 1;
        const now = new Date();
        const dateTo = new Date(now);
        const dateFrom = new Date(now);
        if (period === "LD") {
            dateFrom.setHours(0, 0, 0, 0);
        } else {
            dateFrom.setTime(now.getTime() - days * 24 * 60 * 60 * 1000);
        }
        const prevDateTo = new Date(dateFrom);
        const prevDateFrom = new Date(dateFrom.getTime() - days * 24 * 60 * 60 * 1000);
        return {
            dateFrom: dateFrom.toISOString(),
            dateTo: dateTo.toISOString(),
            prevDateFrom: prevDateFrom.toISOString(),
            prevDateTo: prevDateTo.toISOString(),
        };
    };
    const statsRange = getStatsPeriodRange(statsPeriod);

    // Same GM-entry source of truth the AccountsGmSummaryWidget below already
    // uses (real amount_usd figures), instead of the near-empty legacy
    // drm.invoices table this row previously read from.
    const statsSummaryQuery = useQuery({
        queryKey: ["account-stats-summary", statsPeriod],
        queryFn: async () => {
            const res = await apiRequest(
                "GET",
                `/api/accounts/dashboard/gm-summary?dateFrom=${encodeURIComponent(statsRange.dateFrom)}&dateTo=${encodeURIComponent(statsRange.dateTo)}&recentLimit=1`
            );
            if (!res.ok) throw new Error("Failed to load stats summary");
            const body = await res.json();
            return body.data;
        },
    });

    const prevStatsSummaryQuery = useQuery({
        queryKey: ["account-stats-summary-prev", statsPeriod],
        queryFn: async () => {
            const res = await apiRequest(
                "GET",
                `/api/accounts/dashboard/gm-summary?dateFrom=${encodeURIComponent(statsRange.prevDateFrom)}&dateTo=${encodeURIComponent(statsRange.prevDateTo)}&recentLimit=1`
            );
            if (!res.ok) throw new Error("Failed to load previous stats summary");
            const body = await res.json();
            return body.data;
        },
    });

    const statsApprovedAmount = Number(
        statsSummaryQuery.data?.byStatus?.find((s: any) => s.status === "Approved")?.amount || 0
    );
    const prevStatsApprovedAmount = Number(
        prevStatsSummaryQuery.data?.byStatus?.find((s: any) => s.status === "Approved")?.amount || 0
    );
    const statsRevenueTrendPct = prevStatsApprovedAmount > 0
        ? ((statsApprovedAmount - prevStatsApprovedAmount) / prevStatsApprovedAmount) * 100
        : (statsApprovedAmount > 0 ? 100 : 0);
    const statsPendingEntry = statsSummaryQuery.data?.byStatus?.find((s: any) => s.status === "Pending");
    const statsPendingCount = statsPendingEntry?.count || 0;
    const statsPendingAmount = Number(statsPendingEntry?.amount || 0);

    const getDateRange = () => {
        const now = new Date();
        const start = new Date(now);
        const end = new Date(now);

        if (filterType === 'today') {
            start.setHours(0, 0, 0, 0);
            end.setHours(23, 59, 59, 999);
        } else if (filterType === 'monthly' || filterType === 'monthly-task') {
            start.setDate(1);
            start.setHours(0, 0, 0, 0);
            end.setMonth(end.getMonth() + 1);
            end.setDate(0);
            end.setHours(23, 59, 59, 999);
        } else { // martini-status - show all or wider range
            start.setMonth(end.getMonth() - 2); // Last 2 months for Martini
            start.setDate(1);
            start.setHours(0, 0, 0, 0);
        }
        return { start: start.toISOString(), end: end.toISOString() };
    };

    const gmStatsQuery = useQuery({
        queryKey: ["account-gm-stats"],
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/account/gm-entries/stats");
            if (!res.ok) throw new Error("Failed to fetch stats");
            return res.json();
        },
    });

    const invoiceStatsQuery = useQuery({
        queryKey: ["account-invoice-stats"],
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/account/invoices/stats");
            if (!res.ok) throw new Error("Failed to fetch stats");
            return res.json();
        },
    });

    const recentGMsQuery = useQuery({
        queryKey: ["account-gm-entries-recent", filterType],
        queryFn: async () => {
            const { start, end } = getDateRange();
            let url = `/api/account/gm-entries?dateFrom=${start}&dateTo=${end}`;
            if (filterType === "monthly") {
                const now = new Date();
                url = `/api/account/gm-entries?dateFrom=${new Date(now.getFullYear(), now.getMonth(), 1).toISOString()}&dateTo=${now.toISOString()}`;
            }
            // Add specific filter parameters if we had backend support
            // For now, we reuse the date range logic and client-side assumption
            // if (filterType === 'monthly-task') { url += `&type=monthly`; }

            const res = await apiRequest("GET", url);
            if (!res.ok) throw new Error("Failed to fetch GM entries");
            const data = await res.json();
            return Array.isArray(data) ? data : [];
        },
    });

    const recentInvoicesQuery = useQuery({
        queryKey: ["account-invoices-recent"],
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/account/invoices");
            if (!res.ok) throw new Error("Failed to fetch invoices");
            const data = await res.json();
            return Array.isArray(data) ? data : [];
        },
    });

    useEffect(() => {
        setCreateProjectPage(1);
    }, [filterType]);

    // "Monthly Task" tab — recurring account bills/rent (Account Monthly Task
    // attribute category managed at /drm/attributes), not invoices.
    // Server works out each task's due date (next 7 days / overdue) and whether this
    // cycle is already paid (new "Pay" marks + old DRM webxl_acc_month_task logs).
    const monthlyTaskQuery = useQuery({
        queryKey: ["/api/account/monthly-tasks"],
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/account/monthly-tasks");
            if (!res.ok) throw new Error("Failed to fetch");
            return res.json();
        },
        refetchInterval: 60000,
    });
    const monthlyTaskItems: any[] = Array.isArray(monthlyTaskQuery.data?.records) ? monthlyTaskQuery.data.records : [];
    const monthlyTaskPendingCount = Number(monthlyTaskQuery.data?.pendingCount ?? 0);
    const [payingTaskKey, setPayingTaskKey] = useState<string | null>(null);
    const markMonthlyTaskPaid = async (item: any) => {
        if (!window.confirm(`Mark "${item.name}" (due ${item.dueDate}) as paid?`)) return;
        const key = `${item.id}:${item.dueDate}`;
        setPayingTaskKey(key);
        try {
            const res = await apiRequest("POST", `/api/account/monthly-tasks/${item.id}/pay`, { dueDate: item.dueDate });
            if (!res.ok) {
                const d = await res.json().catch(() => ({}));
                throw new Error(d?.error || "Failed to mark paid");
            }
            await queryClient.invalidateQueries({ queryKey: ["/api/account/monthly-tasks"] });
            toast({ title: "Marked as paid", description: item.name });
        } catch (err: any) {
            toast({ title: "Error", description: err?.message || "Failed to mark paid", variant: "destructive" });
        } finally {
            setPayingTaskKey(null);
        }
    };

    // Martini Status: real buyer-dollar PKR liability (how much of a dollar
    // purchase hasn't yet been repaid to the buyer) — ported from the legacy
    // account_dash.php "Martini Status" tab / buyer_dollar_ab_show_acc_not_pay().
    const [martiniBuyerRefFilter, setMartiniBuyerRefFilter] = useState<string>("all");
    const [martiniInstallmentsOpen, setMartiniInstallmentsOpen] = useState(false);
    const [martiniPaymentOpen, setMartiniPaymentOpen] = useState(false);
    const [selectedMartiniRecord, setSelectedMartiniRecord] = useState<any>(null);
    const [martiniPaymentForm, setMartiniPaymentForm] = useState({ amountPkr: "", status: "", note: "", payDate: "", imageFile: null as File | null });

    const martiniBadgeCountQuery = useQuery({
        queryKey: ["account-martini-status-count"],
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/account/dollar-system/martini-status/count");
            if (!res.ok) throw new Error("Failed to fetch count");
            return res.json();
        },
    });
    const martiniBadgeCount = martiniBadgeCountQuery.data?.count ?? 0;

    const martiniStatusQuery = useQuery({
        queryKey: ["account-martini-status", martiniBuyerRefFilter],
        queryFn: async () => {
            const qs = martiniBuyerRefFilter !== "all" ? `?buyerReference=${encodeURIComponent(martiniBuyerRefFilter)}` : "";
            const res = await apiRequest("GET", `/api/account/dollar-system/martini-status${qs}`);
            if (!res.ok) throw new Error("Failed to fetch martini status");
            return res.json();
        },
        enabled: filterType === "martini-status",
    });
    const martiniRecordsAll: any[] = martiniStatusQuery.data?.records || [];
    const martiniTotals = martiniStatusQuery.data?.totals || { totalPkr: 0, totalPaid: 0, totalRemaining: 0, totalDollar: 0 };

    const martiniBuyerRefsQuery = useQuery({
        queryKey: ["account-martini-status-buyer-refs"],
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/account/dollar-system/martini-status/buyer-references");
            if (!res.ok) throw new Error("Failed to fetch buyer references");
            return res.json();
        },
        enabled: filterType === "martini-status",
    });
    const martiniBuyerRefs: string[] = martiniBuyerRefsQuery.data?.records || [];

    const martiniInstallmentsQuery = useQuery({
        queryKey: ["account-martini-installments", selectedMartiniRecord?.id],
        queryFn: async () => {
            const res = await apiRequest("GET", `/api/account/dollar-system/martini-status/${selectedMartiniRecord.id}/installments`);
            if (!res.ok) throw new Error("Failed to fetch installment history");
            return res.json();
        },
        enabled: !!selectedMartiniRecord?.id && martiniInstallmentsOpen,
    });
    const martiniInstallments: any[] = martiniInstallmentsQuery.data?.records || [];

    const martiniPaymentMutation = useMutation({
        mutationFn: async () => {
            if (!selectedMartiniRecord) throw new Error("No record selected");
            const amount = Number(martiniPaymentForm.amountPkr);
            if (!amount || amount <= 0) throw new Error("Amount must be greater than 0");
            if (!martiniPaymentForm.payDate?.trim()) throw new Error("Payment date is required");

            let imageUrl: string | undefined;
            if (martiniPaymentForm.imageFile) {
                const fd = new FormData();
                fd.append("file", martiniPaymentForm.imageFile);
                const uploadRes = await apiRequest("POST", "/api/account/dollar-system/martini-status/upload-image", fd);
                if (!uploadRes.ok) throw new Error("Image upload failed");
                const uploadData = await uploadRes.json();
                imageUrl = uploadData.url;
            }

            const res = await apiRequest("POST", `/api/account/dollar-system/martini-status/${selectedMartiniRecord.id}/payment`, {
                amountPkr: amount,
                status: martiniPaymentForm.status || undefined,
                note: martiniPaymentForm.note || undefined,
                payDate: martiniPaymentForm.payDate.trim().slice(0, 10),
                imageUrl,
            });
            if (!res.ok) {
                const errorData = await res.json().catch(() => ({}));
                throw new Error(errorData?.error || "Failed to record payment");
            }
            return res.json();
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["account-martini-status"] });
            queryClient.invalidateQueries({ queryKey: ["account-martini-status-count"] });
            queryClient.invalidateQueries({ queryKey: ["account-martini-installments"] });
            queryClient.invalidateQueries({ queryKey: ["/api/account/buying"] });
            setMartiniPaymentOpen(false);
            setMartiniPaymentForm({ amountPkr: "", status: "", note: "", payDate: todayYmd(), imageFile: null });
            toast({ title: "Payment recorded", description: "Installment added successfully." });
        },
        onError: (err: any) => toast({ title: "Error", description: err?.message || "Failed to record payment", variant: "destructive" }),
    });

    const quickSearchLower = quickSearchQ.toLowerCase();
    const matchesQuickSearch = (...vals: any[]) =>
        !quickSearchLower || vals.some((v) => v != null && String(v).toLowerCase().includes(quickSearchLower));
    const upcomingMonthlyTaskItems = (monthlyTaskItems as any[]).filter((t: any) =>
        matchesQuickSearch(t?.name, t?.branch, t?.dateLabel));
    const martiniRecords: any[] = martiniRecordsAll.filter((r: any) =>
        matchesQuickSearch(r?.buyer_name, r?.buyer_name_full, r?.buyer_reference, r?.legacy_history_id, r?.pay_status));

    // Create Project list — server-side pagination + monthly/today filters (old DRM:
    // MONTH(webxl_invoice.create_date) = MONTH(now())).
    const createProjectListQuery = useQuery({
        queryKey: ["account-pending-quotations", "list", filterType, createProjectPage, quickSearchQ],
        queryFn: async () => {
            const params = new URLSearchParams();
            params.set("limit", String(DASHBOARD_PAGE_SIZE));
            params.set("page", String(createProjectPage));
            if (quickSearchQ) params.set("q", quickSearchQ);
            if (filterType === "monthly") params.set("period", "monthly");
            else if (filterType === "today") { params.set("period", "today"); }
            else if (filterType === "account-pending") { params.set("hod", "approved"); params.set("account", "pending"); }
            else if (filterType === "hod-pending") params.set("hod", "pending");
            const res = await apiRequest("GET", `/api/account/pending-quotations?${params}`);
            if (!res.ok) throw new Error("Failed to fetch");
            return res.json();
        },
        enabled: filterType !== "martini-status" && filterType !== "monthly-task",
        refetchInterval: 30000,
    });

    // Create Project "Pending" tab — only invoices still waiting on Account
    // (quotations pending_account_manager, product_posting PENDING_ACCOUNT,
    // standard invoices Sent).
    // Tab badges: Today (HOD approved, created today), Account Pending (HOD approved,
    // Account pending), HOD Pending.
    const createProjectCountsQuery = useQuery({
        queryKey: ["account-pending-quotations", "counts"],
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/account/pending-quotations?countsOnly=1");
            if (!res.ok) throw new Error("Failed to fetch counts");
            return res.json();
        },
        refetchInterval: 30000,
    });
    const createProjectCounts = createProjectCountsQuery.data?.counts || { today: 0, monthly: 0, accountPending: 0, hodPending: 0 };

    const dollarSystemQuery = useQuery({
        queryKey: ["account-dollar-system-list"],
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/account/dollar-system/list");
            if (!res.ok) throw new Error("Failed to fetch dollar system list");
            return res.json();
        },
        refetchInterval: 60000,
    });
    const martiniItems = dollarSystemQuery.data?.dailyTxSummary?.martini?.items || [];

    const processQuotationMutation = useMutation({
        // Fixed 2026-07-21 (D-015): this never checked res.ok before returning
        // res.json() as the mutation's "result" -- a 403/404/500 error body was
        // silently treated as success, so onSuccess fired ("Invoice Approved ✅")
        // even when the Account Manager's approval was rejected server-side and
        // nothing in the database actually changed. Matches the pattern
        // createProjectFromGmMutation (below) already used correctly.
        mutationFn: async ({ id, action, note, amount, paymentMethod, receiptNumber, receiptImage, projectName, payReceiveDate }: {
            id: string;
            action: "approve" | "reject" | "not_pay";
            payReceiveDate?: string;
            note?: string;
            amount?: string;
            paymentMethod?: string;
            receiptNumber?: string;
            receiptImage?: string;
            projectName?: string;
        }) => {
            const res = await apiRequest("POST", `/api/account/pending-quotations/${id}/approve`, {
                action,
                note,
                amount,
                paymentMethod,
                receiptNumber,
                receiptImage,
                projectName,
                payReceiveDate: payReceiveDate || undefined,
            });
            if (!res.ok) {
                const errorData = await res.json().catch(() => ({}));
                // Fixed 2026-07-21 (D-016): errorData.error is not always a string --
                // this codebase's error envelope is sometimes {error:{message,code}}
                // (the "Stage 10" shape used by ApiError/sendError) and sometimes the
                // legacy {error:"some string"} shape. Passing the object form straight
                // into `new Error(...)` stringifies it to the literal text
                // "[object Object]" (matches auth.tsx's existing unwrapping for the
                // same reason). Unwrap both shapes before throwing.
                const message =
                    errorData?.details ||
                    errorData?.error?.message ||
                    (typeof errorData?.error === "string" ? errorData.error : "") ||
                    errorData?.message ||
                    `Failed to ${action} invoice`;
                throw new Error(message);
            }
            return res.json();
        },
        onSuccess: (_, vars) => {
            queryClient.invalidateQueries({ queryKey: ["account-pending-quotations"] });
            queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
            queryClient.invalidateQueries({ queryKey: ["account-dashboard-invoices"] });
            setCreateProjectOpen(false);
            toast({
                title: vars.action === "approve" ? "Invoice Approved ✅" : vars.action === "not_pay" ? "Payment saved (Not Pay)" : "Invoice Rejected",
                description: vars.action === "approve"
                    ? "Invoice has been approved successfully."
                    : vars.action === "not_pay"
                        ? "Payment recorded; the invoice stays in Account Pending."
                        : "Invoice has been rejected.",
            });
        },
        onError: (err: any) => toast({ title: "Error", description: err?.message || "Failed", variant: "destructive" }),
    });

    const createProjectFromGmMutation = useMutation({
        mutationFn: async (data: any) => {
            const res = await apiRequest("POST", "/api/account/create-project-from-gm", data);
            if (!res.ok) {
                const errorData = await res.json().catch(() => ({}));
                throw new Error(errorData.details || errorData.error || "Failed to create project");
            }
            return res.json();
        },
        onSuccess: () => {
            toast({ title: "Success", description: "Project created and Sales Executive notified ✅" });
            setCreateProjectOpen(false);
            setLocation("/pms/approvals");
        },
        onError: (err: any) => {
            toast({ title: "Error", description: err.message || "Failed to create project", variant: "destructive" });
        }
    });

    const selectedInvoiceTotalPkr = selectedGm
        ? resolveInvoiceTotalPkr({
            pkrTotal: selectedGm.pkrTotal,
            amountPkr: selectedGm.amountPkr,
            grandTotal: selectedGm.grandTotal ?? selectedGm.totalAmount,
            dollarRate: selectedGm.dollarRate,
            currency: selectedGm.currency,
            invoiceNumber: selectedGm.invoiceNumber,
        })
        : 0;
    const enteredApprovalPkr = Number(projectForm.amount) || 0;
    const projectMinPkr = invoiceMinimumProjectPkr(selectedInvoiceTotalPkr);
    const projectCreationDeferred =
        selectedGm?.entrySource === "invoice"
        && projectForm.approvalStatus === "approved"
        && enteredApprovalPkr > 0
        && !meetsInvoiceProjectThreshold(enteredApprovalPkr, selectedInvoiceTotalPkr);

    const isCreateProjectSaving =
        projectSubmitting ||
        processQuotationMutation.isPending ||
        createProjectFromGmMutation.isPending;

    const handleSaveProject = async () => {
        if (!selectedGm || isCreateProjectSaving) return;

        const action = projectForm.approvalStatus === 'rejected' ? 'reject' : projectForm.approvalStatus === 'not_pay' ? 'not_pay' : 'approve';
        const isDelayOrFree = projectForm.method === 'delay' || projectForm.method === 'free';
        let proofUrl: string | undefined;

        setProjectSubmitting(true);
        try {
            if (projectForm.receiptImage) {
                const formData = new FormData();
                formData.append("file", projectForm.receiptImage);
                formData.append("entryId", selectedGm.id);
                const res = await fetch("/api/account/dollar-system/attach", {
                    method: "POST",
                    headers: getAuthHeader(),
                    credentials: "include",
                    body: formData,
                });
                if (res.ok) {
                    const data = await res.json();
                    if (data.proofUrl) proofUrl = data.proofUrl;
                }
            }

            if (selectedGm.entrySource === 'invoice') {
                await processQuotationMutation.mutateAsync({
                    id: selectedGm.id,
                    action,
                    amount: projectForm.amount,
                    paymentMethod: projectForm.method,
                    receiptNumber: projectForm.receiptNumber,
                    receiptImage: proofUrl,
                    projectName: projectForm.name,
                    payReceiveDate: isDelayOrFree ? projectForm.payReceiveDate : undefined,
                    note: isDelayOrFree && projectForm.comments.trim() ? projectForm.comments.trim() : undefined,
                });
            } else {
                await createProjectFromGmMutation.mutateAsync({
                    gmId: selectedGm.id,
                    projectName: projectForm.name,
                    dueAmount: Number(projectForm.due),
                    totalAmount: Number(projectForm.amount),
                    paymentMethod: projectForm.method,
                    approvalStatus: projectForm.approvalStatus,
                    proofUrl,
                });
            }
        } catch {
            // mutate onError already shows toast
        } finally {
            setProjectSubmitting(false);
        }
    };

    const StatCard = ({ title, value, subValue, icon: Icon, trend, trendValue, colorClass }: any) => (
        <Card className="overflow-hidden border-none shadow-sm bg-white hover:shadow-md transition-shadow dark:bg-zinc-900">
            <CardContent className="p-4">
                <div className="flex items-center justify-between space-y-0 pb-2">
                    <p className="text-xs font-medium text-muted-foreground">{title}</p>
                    <div className={`p-1.5 rounded-full ${colorClass} bg-opacity-10`}>
                        <Icon className={`h-3 w-3 ${colorClass.replace('bg-', 'text-')}`} />
                    </div>
                </div>
                <div className="flex items-baseline space-x-2">
                    <div className="text-lg font-bold">{value}</div>
                    {subValue && <span className="text-[10px] text-muted-foreground">({subValue})</span>}
                </div>
                {trend && (
                    <div className="flex items-center mt-1 text-[10px]">
                        {trend === 'up' ? (
                            <ArrowUpRight className="h-3 w-3 text-emerald-500 mr-1" />
                        ) : (
                            <ArrowDownRight className="h-3 w-3 text-rose-500 mr-1" />
                        )}
                        <span className={trend === 'up' ? 'text-emerald-500 font-medium' : 'text-rose-500 font-medium'}>
                            {trendValue}
                        </span>
                        <span className="text-muted-foreground ml-1">vs last month</span>
                    </div>
                )}
            </CardContent>
        </Card>
    );

    const ActionCard = ({ icon: Icon, title, description, href, color }: any) => (
        <Link href={href}>
            <div className="group relative overflow-hidden rounded-xl border bg-white p-4 hover:border-primary/50 hover:shadow-md transition-all cursor-pointer dark:bg-zinc-900">
                <div className={`absolute right-2 top-2 h-16 w-16 -translate-y-4 translate-x-4 rounded-full ${color} opacity-10 group-hover:scale-150 transition-transform`} />
                <div className="relative flex items-center gap-3">
                    <div className={`flex h-10 w-10 items-center justify-center rounded-lg ${color} bg-opacity-20`}>
                        <Icon className={`h-5 w-5 ${color.replace('bg-', 'text-')}`} />
                    </div>
                    <div>
                        <h3 className="font-semibold leading-none tracking-tight">{title}</h3>
                        {description && <p className="text-xs text-muted-foreground mt-1">{description}</p>}
                    </div>
                </div>
            </div>
        </Link>
    );

    const ActivityProgress = ({ label, value, total, color }: any) => (
        <div className="space-y-1">
            <div className="flex justify-between text-sm">
                <span className="font-medium text-slate-700 dark:text-zinc-400">{label}</span>
                <span className="font-bold text-slate-900 dark:text-zinc-100">{value}</span>
            </div>
            <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden dark:bg-zinc-900">
                <div
                    className={`h-full ${color} rounded-full`}
                    style={{ width: `${Math.min((value / total) * 100, 100)}%` }}
                />
            </div>
        </div>
    );

    const QuickLink = ({ label, href, badge, badgeColor, onClick }: any) => {
        const content = (
            <div onClick={onClick} className="flex items-center justify-between p-3 rounded-lg border bg-slate-50 hover:bg-white hover:shadow-sm hover:border-primary/20 transition-all cursor-pointer group dark:bg-zinc-900 dark:hover:bg-zinc-800">
                <div className="flex items-center gap-2 overflow-hidden">
                    <span className="text-sm font-medium text-slate-700 group-hover:text-primary truncate dark:text-zinc-400">{label}</span>
                    {badge && <span className={`text-[10px] ${badgeColor} font-normal truncate`}>{badge}</span>}
                </div>
                <ArrowRight className="h-3 w-3 text-slate-400 group-hover:text-primary group-hover:translate-x-1 transition-transform" />
            </div>
        );
        return href ? <Link href={href}>{content}</Link> : content;
    };

    // Helper for button styles
    const getButtonStyle = (isActive: boolean) =>
        `h-9 font-medium border transition-colors ${isActive
            ? 'bg-emerald-600 text-white hover:bg-emerald-700 border-transparent shadow-sm'
            : 'bg-slate-100 text-slate-700 border-emerald-500 hover:bg-slate-200'
        }`;

    // "Create Project" section: GM entries excluded. Pending tab uses the
    // pending-only API; All/Today/Monthly keep the broader list.
    const isHodApprovedInvoice = (item: any) => {
        const hs = String(item?.hodStatus ?? "").trim().toLowerCase();
        if (hs) {
            if (hs.includes("reject")) return false;
            return hs.includes("approv") || hs === "done";
        }
        // Rows on this queue are HOD-approved except explicit pending_hod invoices.
        const status = String(item?.saveStatus ?? "").trim().toUpperCase();
        if (item?.source === "quotation" && status === "PENDING_ACCOUNT_MANAGER") return true;
        if (item?.source === "product_posting" && (status === "PENDING_ACCOUNT" || status === "APPROVED")) return true;
        if (item?.source === "standard_invoice" && status === "SENT") return true;
        if (item?.source === "standard_invoice" && ["PAID", "APPROVED", "PARTIAL", "OVERDUE"].includes(status)) return true;
        return false;
    };
    const isAccountPendingInvoice = (item: any) => {
        const status = String(item?.saveStatus || "").trim();
        const statusUpper = status.toUpperCase();
        if (item?.source === "quotation" || status === "pending_account_manager") {
            return status === "pending_account_manager";
        }
        if (item?.source === "product_posting" || statusUpper === "PENDING_ACCOUNT") {
            return statusUpper === "PENDING_ACCOUNT";
        }
        if (item?.source === "standard_invoice") {
            return statusUpper === "SENT";
        }
        // Fallback: anything Account can still act on (Create Project enabled).
        return statusUpper !== "APPROVED" && statusUpper !== "PAID";
    };
    // Server filters (period / hod / account) and pages the list; rows here are one page.
    const createProjectSourceRows = Array.isArray(createProjectListQuery.data?.data) ? createProjectListQuery.data.data : [];
    const createProjectFilteredItems = createProjectSourceRows.map((q: any) => ({ ...q, entrySource: "invoice" }));
    const createProjectTotalFromApi = Number(createProjectListQuery.data?.meta?.total ?? createProjectFilteredItems.length);
    const createProjectTotalPages = Math.max(1, Math.ceil(createProjectTotalFromApi / DASHBOARD_PAGE_SIZE));
    const createProjectCurrentPage = Math.min(createProjectPage, createProjectTotalPages);
    const createProjectPagedItems = createProjectFilteredItems.slice(0, DASHBOARD_PAGE_SIZE);

    // "Monthly Task" tab shares the same page counter as the table above (only
    // one of the two is ever visible at a time) but shows 5 rows at a time.
    const monthlyTaskTotalPages = Math.max(1, Math.ceil(upcomingMonthlyTaskItems.length / MONTHLY_TASK_PAGE_SIZE));
    const monthlyTaskCurrentPage = Math.min(createProjectPage, monthlyTaskTotalPages);
    const monthlyTaskPagedItems = upcomingMonthlyTaskItems.slice(
        (monthlyTaskCurrentPage - 1) * MONTHLY_TASK_PAGE_SIZE,
        monthlyTaskCurrentPage * MONTHLY_TASK_PAGE_SIZE
    );

    // "Invoice" (Customer Monthly) section: paginate recent invoices
    const invoiceItemsRaw = Array.isArray(recentInvoicesQuery.data) 
        ? [...recentInvoicesQuery.data].sort((a: any, b: any) => new Date(b.updatedAt || b.createdAt).getTime() - new Date(a.updatedAt || a.createdAt).getTime()) 
        : [];
    const invoiceItems = invoiceItemsRaw;
    const invoiceTotalPages = Math.max(1, Math.ceil(invoiceItems.length / DASHBOARD_PAGE_SIZE));
    const invoiceCurrentPage = Math.min(invoicePage, invoiceTotalPages);
    const invoicePagedItems = invoiceItems.slice(
        (invoiceCurrentPage - 1) * DASHBOARD_PAGE_SIZE,
        invoiceCurrentPage * DASHBOARD_PAGE_SIZE
    );

    return (
        <div className="flex flex-col min-h-screen bg-slate-50/50 dark:bg-zinc-950 space-y-8 p-8">

            {/* Header */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                    <h1 className="text-3xl font-bold tracking-tight text-slate-900 dark:text-zinc-100">Account Manager</h1>
                    <p className="text-muted-foreground mt-1">
                        Welcome back. Here's your financial overview for today.
                    </p>
                </div>
            </div>

            {/* Stats Overview */}
            <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-500 uppercase tracking-wide dark:text-zinc-400">Overview</h2>
                <Select value={statsPeriod} onValueChange={setStatsPeriod}>
                    <SelectTrigger className="w-[80px] h-8 bg-white border-slate-200 dark:bg-zinc-900 dark:border-zinc-800">
                        <SelectValue placeholder="LD" />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="LD">LD</SelectItem>
                        <SelectItem value="WC">WC</SelectItem>
                        <SelectItem value="MC">MC</SelectItem>
                        <SelectItem value="QC">QC</SelectItem>
                        <SelectItem value="YC">YC</SelectItem>
                    </SelectContent>
                </Select>
            </div>
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
                <StatCard
                    title="Total Revenue"
                    value={`$${Number(gmStatsQuery.data?.totalAmountUsd || statsApprovedAmount).toLocaleString()}`}
                    icon={TrendingUp}
                    colorClass="bg-emerald-500 text-emerald-500"
                    trend={statsRevenueTrendPct >= 0 ? "up" : "down"}
                    trendValue={`${statsRevenueTrendPct >= 0 ? "+" : ""}${statsRevenueTrendPct.toFixed(1)}%`}
                />
                <StatCard
                    title="Outstanding Invoices"
                    value={invoiceStatsQuery.data?.pendingCount || statsPendingCount}
                    subValue={`$${Number(invoiceStatsQuery.data?.pendingAmount || statsPendingAmount).toLocaleString()}`}
                    icon={AlertCircle}
                    colorClass="bg-amber-500 text-amber-500"
                />
                <StatCard
                    title="Active Projects"
                    value={gmStatsQuery.data?.totalCount || statsSummaryQuery.data?.totals?.totalGmCount || 0}
                    icon={Briefcase}
                    colorClass="bg-blue-500 text-blue-500"
                />
                <StatCard
                    title="Total Clients"
                    value={statsSummaryQuery.data?.totals?.distinctClientCount || gmStatsQuery.data?.totalCount || 0}
                    icon={Users}
                    colorClass="bg-violet-500 text-violet-500"
                />
            </div>

            <div className="grid gap-8 lg:grid-cols-3">
                {/* Main Content Area (2 Cols) */}
                <div className="lg:col-span-2 space-y-8">
                    
                    <AccountApprovalModal 
                        open={approvalModalOpen}
                        onOpenChange={setApprovalModalOpen}
                        gmEntry={approvalGm}
                    />

                    {/* Create Project Section */}
                    <Card className="border-none shadow-md bg-white dark:bg-zinc-900">
                        <CardHeader className="flex flex-col items-start gap-3 py-4 px-6 border-b">
                            <CardTitle className="text-xl font-bold text-slate-800 dark:text-zinc-100">Account Quick Approval</CardTitle>
                            <div className="flex flex-wrap items-center gap-4 w-full">
                                <div className="flex flex-wrap items-center gap-2">
                                    <Button
                                        variant={filterType === 'today' ? 'default' : 'ghost'}
                                        onClick={() => { setFilterType('today'); setCreateProjectPage(1); }}
                                        className={filterType === 'today' ? 'bg-emerald-600 hover:bg-emerald-700 h-10 px-6 rounded-md' : 'text-slate-600 dark:text-slate-300 h-10 px-4'}
                                    >
                                        <span className="flex items-center gap-1.5">
                                            Today
                                            <span className="flex items-center justify-center bg-emerald-500 text-white min-w-[1.25rem] h-5 px-1 rounded-full text-[10px] font-bold">
                                                {createProjectCounts.today}
                                            </span>
                                        </span>
                                    </Button>
                                    <Button
                                        variant={filterType === 'monthly' ? 'default' : 'ghost'}
                                        onClick={() => { setFilterType('monthly'); setCreateProjectPage(1); }}
                                        className={filterType === 'monthly' ? 'bg-emerald-600 hover:bg-emerald-700 h-10 px-6 rounded-md' : 'text-slate-600 dark:text-slate-300 h-10 px-4'}
                                    >
                                        <span className="flex items-center gap-1.5">
                                            Monthly
                                            <span className="flex items-center justify-center bg-sky-500 text-white min-w-[1.25rem] h-5 px-1 rounded-full text-[10px] font-bold">
                                                {createProjectCounts.monthly ?? 0}
                                            </span>
                                        </span>
                                    </Button>
                                    <Button
                                        variant={filterType === 'monthly-task' ? 'default' : 'ghost'}
                                        onClick={() => setFilterType('monthly-task')}
                                        className={filterType === 'monthly-task' ? 'bg-emerald-600 hover:bg-emerald-700 h-10 px-6 rounded-md' : 'text-slate-600 dark:text-slate-300 h-10 px-4'}
                                    >
                                        <span className="flex items-center gap-1.5">
                                            Monthly Task
                                            <span className="flex items-center justify-center bg-rose-500 text-white w-5 h-5 rounded-full text-[10px] font-bold">
                                                {monthlyTaskPendingCount}
                                            </span>
                                        </span>
                                    </Button>
                                </div>
                                <div
                                    onClick={() => setFilterType('martini-status')}
                                    className="flex items-center gap-1.5 cursor-pointer group"
                                >
                                    <span className="text-sm font-semibold text-slate-700 dark:text-zinc-400">Martini Status</span>
                                    <div className="flex items-center justify-center bg-rose-500 text-white w-5 h-5 rounded-full text-[10px] font-bold">
                                        {martiniBadgeCount}
                                    </div>
                                </div>
                            </div>
                            <div className="w-full">
                                <Input
                                    value={quickSearch}
                                    onChange={(e) => setQuickSearch(e.target.value)}
                                    placeholder={
                                        filterType === "monthly-task" ? "Search name or branch..."
                                        : filterType === "martini-status" ? "Search buyer, reference or record ID..."
                                        : "Search invoice #, company or sale person..."
                                    }
                                    className="h-9 w-full max-w-md"
                                />
                            </div>
                        </CardHeader>
                        <CardContent className="p-0">
                          {filterType === 'monthly-task' ? (
                            <>
                            <p className="px-6 pt-3 text-xs text-slate-500 dark:text-zinc-400">
                                Recurring bills appear <strong>5 days before</strong> the due date. Overdue items are highlighted in red. Paid items disappear from this list.
                            </p>
                            <Table>
                                <TableHeader className="bg-slate-100/50">
                                    <TableRow>
                                        <TableHead className="w-[60px] font-bold text-slate-700 dark:text-zinc-400">No</TableHead>
                                        <TableHead className="font-bold text-slate-700 dark:text-zinc-400">Name</TableHead>
                                        <TableHead className="font-bold text-slate-700 dark:text-zinc-400">Branch</TableHead>
                                        <TableHead className="font-bold text-slate-700 dark:text-zinc-400">Due Date</TableHead>
                                        <TableHead className="font-bold text-slate-700 text-center dark:text-zinc-400">Action</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {monthlyTaskQuery.isLoading ? (
                                        <TableRow>
                                            <TableCell colSpan={5} className="p-0"><table className="w-full"><tbody><TableRowsSkeleton rows={5} cols={5} /></tbody></table></TableCell>
                                        </TableRow>
                                    ) : upcomingMonthlyTaskItems.length === 0 ? (
                                        <TableRow>
                                            <TableCell colSpan={5} className="text-center text-slate-400 py-8">No monthly tasks in the 5-day window right now.</TableCell>
                                        </TableRow>
                                    ) : (
                                        monthlyTaskPagedItems.map((item: any, idx: number) => (
                                            <TableRow key={`${item.id}:${item.dueDate}`} className={item.daysUntil < 0 ? "bg-rose-50 dark:bg-rose-950/30" : ""} title={item.state}>
                                                <TableCell className="text-slate-600 dark:text-zinc-300">{(monthlyTaskCurrentPage - 1) * MONTHLY_TASK_PAGE_SIZE + idx + 1}</TableCell>
                                                <TableCell className="font-medium text-slate-700 dark:text-zinc-300">{item.name}</TableCell>
                                                <TableCell className="text-slate-600 dark:text-zinc-400">{item.branch || "-"}</TableCell>
                                                <TableCell className="whitespace-nowrap">
                                                    <div className="font-semibold text-slate-700 dark:text-zinc-300">{item.dueDate ? format(new Date(`${item.dueDate}T00:00:00`), "dd, MMM") : item.dateLabel || "-"}</div>
                                                    {item.daysUntil < 0 ? (
                                                        <div className="text-xs font-semibold text-rose-600">{-item.daysUntil} day{item.daysUntil === -1 ? "" : "s"} overdue</div>
                                                    ) : item.daysUntil === 0 ? (
                                                        <div className="text-xs font-semibold text-amber-600">Due today</div>
                                                    ) : (
                                                        <div className={`text-xs ${item.daysUntil <= 2 ? "font-semibold text-amber-600" : "text-slate-500"}`}>Due in {item.daysUntil} day{item.daysUntil === 1 ? "" : "s"}</div>
                                                    )}
                                                </TableCell>
                                                <TableCell className="text-center">
                                                    {/* Account chooses: Paid removes the task from this list for this cycle. */}
                                                    <select
                                                        value="unpaid"
                                                        disabled={payingTaskKey === `${item.id}:${item.dueDate}`}
                                                        onChange={(e) => { if (e.target.value === "paid") markMonthlyTaskPaid(item); }}
                                                        className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs font-semibold text-rose-600 dark:bg-zinc-900 dark:border-zinc-700"
                                                    >
                                                        <option value="unpaid">{payingTaskKey === `${item.id}:${item.dueDate}` ? "Saving..." : "Unpaid"}</option>
                                                        <option value="paid">Paid</option>
                                                    </select>
                                                </TableCell>
                                            </TableRow>
                                        ))
                                    )}
                                </TableBody>
                            </Table>
                            {upcomingMonthlyTaskItems.length > 0 && (
                                <div className="flex items-center justify-between px-6 py-3 border-t">
                                    <p className="text-xs text-slate-500 dark:text-zinc-400">
                                        Page {monthlyTaskCurrentPage} of {monthlyTaskTotalPages} · {upcomingMonthlyTaskItems.length} entries
                                    </p>
                                    <div className="flex items-center gap-2">
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            onClick={() => setCreateProjectPage((p) => Math.max(1, p - 1))}
                                            disabled={monthlyTaskCurrentPage <= 1}
                                        >
                                            <ChevronLeft className="h-4 w-4 mr-1" />
                                            Previous
                                        </Button>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            onClick={() => setCreateProjectPage((p) => Math.min(monthlyTaskTotalPages, p + 1))}
                                            disabled={monthlyTaskCurrentPage >= monthlyTaskTotalPages}
                                        >
                                            Next
                                            <ChevronRight className="h-4 w-4 ml-1" />
                                        </Button>
                                    </div>
                                </div>
                            )}
                            </>
                          ) : filterType === 'martini-status' ? (
                            <>
                            <div className="flex items-center justify-between gap-2 px-6 py-3 border-b flex-wrap">
                                <p className="text-sm text-slate-500 dark:text-zinc-400">Buyer Dollar Pending Accounts</p>
                                <div className="flex items-center gap-2">
                                    <Select value={martiniBuyerRefFilter} onValueChange={setMartiniBuyerRefFilter}>
                                        <SelectTrigger className="h-9 w-[220px] text-sm">
                                            <SelectValue placeholder="All Buyer References" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="all">All Buyer References</SelectItem>
                                            {martiniBuyerRefs.map((ref) => (
                                                <SelectItem key={ref} value={ref}>{ref}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    {martiniBuyerRefFilter !== "all" && (
                                        <Button variant="outline" size="sm" onClick={() => setMartiniBuyerRefFilter("all")}>Clear</Button>
                                    )}
                                </div>
                            </div>
                            <Table>
                                <TableHeader className="bg-slate-100/50">
                                    <TableRow>
                                        <TableHead className="font-bold text-slate-700 dark:text-zinc-400">Buyer</TableHead>
                                        <TableHead className="font-bold text-slate-700 dark:text-zinc-400">Buyer Reference</TableHead>
                                        <TableHead className="font-bold text-slate-700 dark:text-zinc-400">Date</TableHead>
                                        <TableHead className="font-bold text-slate-700 dark:text-zinc-400">Email</TableHead>
                                        <TableHead className="text-right font-bold text-slate-700 dark:text-zinc-400">Total PKR</TableHead>
                                        <TableHead className="text-right font-bold text-slate-700 dark:text-zinc-400">Paid PKR</TableHead>
                                        <TableHead className="text-right font-bold text-slate-700 dark:text-zinc-400">Remaining PKR</TableHead>
                                        <TableHead className="text-right font-bold text-slate-700 dark:text-zinc-400">Rate</TableHead>
                                        <TableHead className="text-right font-bold text-slate-700 dark:text-zinc-400">$</TableHead>
                                        <TableHead className="font-bold text-slate-700 dark:text-zinc-400">Status</TableHead>
                                        <TableHead className="text-center font-bold text-slate-700 dark:text-zinc-400">Installments</TableHead>
                                        <TableHead className="text-right font-bold text-slate-700 dark:text-zinc-400">Action</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {martiniStatusQuery.isLoading ? (
                                        <TableRowsSkeleton rows={5} cols={12} />
                                    ) : martiniRecords.length === 0 ? (
                                        <TableRow>
                                            <TableCell colSpan={12} className="text-center text-slate-400 py-8">No pending buyer dollar accounts</TableCell>
                                        </TableRow>
                                    ) : (
                                        martiniRecords.map((r: any) => {
                                            // Whole rupees only: paisa left over from the dollar-rate maths (e.g. 0.1) is ignored.
                                            const totalPkr = Math.round(Number(r.pkr_amount || 0));
                                            const paidPkr = Math.round(Number(r.paid_pkr || 0));
                                            const rawRemaining = Number(r.remaining_pkr || 0);
                                            const remainingPkr = rawRemaining < 1 ? 0 : Math.round(rawRemaining);
                                            const progress = totalPkr > 0 ? Math.min(100, Math.round((paidPkr / totalPkr) * 100)) : 0;
                                            const statusColor = r.pay_status === "Paid" ? "bg-emerald-500" : r.pay_status === "Delay" ? "bg-rose-500" : r.pay_status === "Not Show" ? "bg-slate-800" : r.pay_status === "Refund" ? "bg-slate-500" : r.pay_status === "Installment" ? "bg-amber-500" : "bg-slate-400";
                                            return (
                                                <TableRow key={r.id}>
                                                    <TableCell className="font-medium text-slate-700 dark:text-zinc-300">
                                                        <div>{r.buyer_name || r.buyer_name_full || "-"}</div>
                                                        <div className="text-[11px] text-slate-400">Record ID: {r.legacy_history_id || String(r.id).replace(/^legacy-(inst-)?/, "").slice(0, 8)}</div>
                                                    </TableCell>
                                                    <TableCell className="text-slate-600 dark:text-zinc-400">{r.buyer_reference || "N/A"}</TableCell>
                                                    <TableCell className="text-slate-600 dark:text-zinc-400">{r.buy_date ? format(new Date(r.buy_date), "dd-MM-yyyy") : "-"}</TableCell>
                                                    <TableCell className="min-w-[140px]">
                                                        <div className="text-xs text-slate-500 dark:text-zinc-400">{r.paypal_email || "-"}</div>
                                                        <div className="h-1 w-full bg-slate-100 dark:bg-zinc-800 rounded mt-1">
                                                            <div className="h-1 bg-emerald-500 rounded" style={{ width: `${progress}%` }} />
                                                        </div>
                                                        <div className="text-[10px] text-slate-400">{progress}% paid</div>
                                                    </TableCell>
                                                    <TableCell className="text-right">PKR {totalPkr.toLocaleString()}</TableCell>
                                                    <TableCell className="text-right text-emerald-600">PKR {paidPkr.toLocaleString()}</TableCell>
                                                    <TableCell className="text-right text-rose-500">PKR {remainingPkr.toLocaleString()}</TableCell>
                                                    <TableCell className="text-right">{r.dollar_rate}</TableCell>
                                                    <TableCell className="text-right">$ {r.dollar_amount}</TableCell>
                                                    <TableCell>
                                                        <Badge className={`${statusColor} text-white hover:${statusColor}`}>{r.pay_status}</Badge>
                                                    </TableCell>
                                                    <TableCell className="text-center">
                                                        <Button
                                                            variant="outline" size="icon" className="h-8 w-8 rounded-full"
                                                            title="View Installments"
                                                            onClick={() => { setSelectedMartiniRecord(r); setMartiniInstallmentsOpen(true); }}
                                                        >
                                                            <Eye className="h-4 w-4" />
                                                        </Button>
                                                    </TableCell>
                                                    <TableCell className="text-right">
                                                        <Button
                                                            size="icon" className="h-8 w-8 rounded-full bg-emerald-600 hover:bg-emerald-700"
                                                            title="Payment / Installment"
                                                            onClick={() => {
                                                                setSelectedMartiniRecord(r);
                                                                setMartiniPaymentForm({ amountPkr: "", status: "", note: "", payDate: todayYmd(), imageFile: null });
                                                                setMartiniPaymentOpen(true);
                                                            }}
                                                        >
                                                            <Edit className="h-4 w-4" />
                                                        </Button>
                                                    </TableCell>
                                                </TableRow>
                                            );
                                        })
                                    )}
                                </TableBody>
                                {martiniRecords.length > 0 && (
                                    <tfoot>
                                        <TableRow className="bg-slate-50 dark:bg-zinc-900 font-bold">
                                            <TableCell colSpan={4}>Total</TableCell>
                                            <TableCell className="text-right">PKR {Math.round(Number(martiniTotals.totalPkr) || 0).toLocaleString()}</TableCell>
                                            <TableCell className="text-right text-emerald-600">PKR {Math.round(Number(martiniTotals.totalPaid) || 0).toLocaleString()}</TableCell>
                                            <TableCell className="text-right text-rose-500">PKR {Math.round(Number(martiniTotals.totalRemaining) || 0).toLocaleString()}</TableCell>
                                            <TableCell />
                                            <TableCell className="text-right">$ {martiniTotals.totalDollar.toLocaleString()}</TableCell>
                                            <TableCell colSpan={3} />
                                        </TableRow>
                                    </tfoot>
                                )}
                            </Table>
                            </>
                          ) : (
                            <>
                            <Table>
                                <TableHeader className="bg-slate-100/50">
                                    <TableRow>
                                        <TableHead className="w-[60px] font-bold text-slate-700 dark:text-zinc-400">No</TableHead>
                                        <TableHead className="font-bold text-slate-700 dark:text-zinc-400">Inv ID</TableHead>
                                        <TableHead className="font-bold text-slate-700 dark:text-zinc-400">Type</TableHead>
                                        <TableHead className="font-bold text-slate-700 dark:text-zinc-400">Company</TableHead>
                                        <TableHead className="font-bold text-slate-700 dark:text-zinc-400">Sale Person</TableHead>
                                        <TableHead className="font-bold text-slate-700 dark:text-zinc-400">Create</TableHead>
                                        <TableHead className="font-bold text-slate-700 dark:text-zinc-400">Payment</TableHead>
                                        <TableHead className="font-bold text-slate-700 dark:text-zinc-400">Hod</TableHead>
                                        <TableHead className="font-bold text-slate-700 text-center dark:text-zinc-400">Action</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {createProjectListQuery.isFetching && createProjectFilteredItems.length === 0 && <TableRowsSkeleton rows={5} cols={9} />}
                                    {(() => {
                                        return createProjectPagedItems.map((item: any, index: number) => {
                                            const isInvoice = item.entrySource === 'invoice';
                                            return (
                                                <TableRow key={item.id} className={`hover:bg-slate-50/50 dark:hover:bg-zinc-800 ${isInvoice ? 'border-l-4 border-l-purple-400' : 'border-l-4 border-l-blue-400'}`}>
                                                    <TableCell className="font-medium text-slate-600 dark:text-zinc-300">{(createProjectCurrentPage - 1) * DASHBOARD_PAGE_SIZE + index + 1}</TableCell>
                                                    <TableCell className="text-slate-600 font-medium dark:text-zinc-300">
                                                        {isInvoice
                                                            ? (item.invoiceNumber || item.orderId || item.id.toString().substring(0, 4))
                                                            : (item.orderId || item.id.toString().substring(0, 4))}
                                                    </TableCell>
                                                    <TableCell>
                                                        {isInvoice ? (
                                                            <Badge className="bg-purple-100 text-purple-700 border-purple-200 text-[11px] font-semibold hover:bg-purple-100">📄 Invoice</Badge>
                                                        ) : (
                                                            <Badge className="bg-blue-100 text-blue-700 border-blue-200 text-[11px] font-semibold hover:bg-blue-100">📊 GM</Badge>
                                                        )}
                                                    </TableCell>
                                                    <TableCell className="font-medium text-slate-700 dark:text-zinc-400">
                                                        {isInvoice ? item.company : item.companyName}
                                                    </TableCell>
                                                    <TableCell className="text-slate-600 dark:text-zinc-300">
                                                        {item.salesPersonName || item.submittedByName || "-"}
                                                    </TableCell>
                                                    <TableCell className="text-slate-600 dark:text-zinc-300">
                                                        {format(new Date(item.createdAt), "MM/dd/yyyy hh:mm a")}
                                                    </TableCell>
                                                    <TableCell className="text-slate-600 font-medium text-center dark:text-zinc-300">
                                                        {`${resolveInvoiceTotalPkr({
                                                            pkrTotal: item.pkrTotal,
                                                            amountPkr: item.amountPkr,
                                                            grandTotal: isInvoice ? item.grandTotal : item.amountUsd ?? item.grandTotal,
                                                            total: item.total,
                                                            dollarRate: item.dollarRate,
                                                            currency: item.currency,
                                                            invoiceNumber: item.invoiceNumber,
                                                        }).toLocaleString()} PKR`}
                                                    </TableCell>
                                                    <TableCell className="text-center">
                                                        <div className="flex flex-col gap-1 items-center justify-center">
                                                            {isHodApprovedInvoice(item) ? (
                                                                <span className="text-emerald-600 font-medium">Approved</span>
                                                            ) : String(item?.hodStatus ?? "").toLowerCase().includes("reject") ? (
                                                                <span className="text-rose-600 font-medium">Rejected</span>
                                                            ) : (
                                                                <span className="text-amber-600 font-medium">Pending</span>
                                                            )}
                                                        </div>
                                                    </TableCell>
                                                    <TableCell>
                                                        <div className="flex items-center justify-center gap-2">
                                                            {isInvoice ? (
                                                                <>
                                                                    <button
                                                                        onClick={() => {
                                                                            // Prepare viewGm state to handle invoice data format
                                                                            setViewGm({
                                                                                ...item,
                                                                                companyName: item.company,
                                                                                amountUsd: item.grandTotal,
                                                                                amountPkr: item.pkrTotal ?? item.amountPkr ?? 0,
                                                                                pkrTotal: item.pkrTotal,
                                                                                discountType: item.discountType,
                                                                                discountValue: item.discountValue,
                                                                                dollarRate: item.dollarRate,
                                                                                salesPersonName: item.salesPersonName,
                                                                                createdAt: item.createdAt,
                                                                                entryType: 'Invoice'
                                                                            });
                                                                            setViewInvoiceOpen(true);
                                                                        }}
                                                                        className="text-emerald-500 hover:text-emerald-600 transition-colors"
                                                                        title="View Invoice"
                                                                    >
                                                                        <Eye className="h-5 w-5" />
                                                                    </button>
                                                                    {isHodApprovedInvoice(item) && (
                                                                    <button
                                                                        onClick={() => {
                                                                            setSelectedGm({...item, entrySource: 'invoice'});
                                                                            // Prefer quotation net PKR (after Extra/PKR discount); do not
                                                                            // rebuild from USD×rate or a 100% discount becomes 56000 again.
                                                                            const totalPkr = resolveInvoiceTotalPkr({
                                                                                pkrTotal: item.pkrTotal,
                                                                                amountPkr: item.amountPkr,
                                                                                grandTotal: item.grandTotal,
                                                                                total: item.total,
                                                                                dollarRate: item.dollarRate,
                                                                                currency: item.currency,
                                                                                invoiceNumber: item.invoiceNumber,
                                                                            });
                                                                            // Old DRM: Due = total - already paid (read-only).
                                                                            const remainingPkr = Math.max(0, totalPkr - Number(item.paidPkr || 0));
                                                                            setProjectForm({
                                                                                name: item.company,
                                                                                due: remainingPkr.toString(),
                                                                                amount: remainingPkr.toString(),
                                                                                method: "",
                                                                                approvalStatus: 'approved',
                                                                                project: deriveInvoiceProjectLabel(item),
                                                                                receiptNumber: "",
                                                                                receiptImage: null,
                                                                                payReceiveDate: "",
                                                                                comments: "",
                                                                            });
                                                                            setCreateProjectOpen(true);
                                                                        }}
                                                                        disabled={processQuotationMutation.isPending || item.saveStatus === 'APPROVED' || item.saveStatus === 'Paid'}
                                                                        className={(item.saveStatus === 'APPROVED' || item.saveStatus === 'Paid')
                                                                            ? 'text-emerald-500 opacity-70 cursor-not-allowed'
                                                                            : Number(item.paidPkr || 0) > 0
                                                                                ? 'text-emerald-500 hover:text-emerald-600 transition-colors'
                                                                                : 'text-rose-500 hover:text-rose-600 transition-colors'}
                                                                        title={(item.saveStatus === 'APPROVED' || item.saveStatus === 'Paid') ? 'Invoice Paid' : Number(item.paidPkr || 0) > 0 ? 'Payed (partial) — Create Project' : 'Pending — Create Project'}
                                                                    >
                                                                        <PlusCircle className="h-5 w-5" />
                                                                    </button>
                                                                    )}
                                                                </>
                                                            ) : (
                                                                <>
                                                                    <button
                                                                        onClick={() => {
                                                                            setViewGm(item);
                                                                            setViewInvoiceOpen(true);
                                                                        }}
                                                                        className="text-emerald-500 hover:text-emerald-600 transition-colors"
                                                                    >
                                                                        <Eye className="h-5 w-5" />
                                                                    </button>
                                                                    <button
                                                                        onClick={() => {
                                                                            setSelectedGm({...item, entrySource: 'gm'});
                                                                            const totalPkr = resolveInvoiceTotalPkr({
                                                                                pkrTotal: item.pkrTotal,
                                                                                amountPkr: item.amountPkr,
                                                                                grandTotal: item.grandTotal ?? item.amountUsd,
                                                                                dollarRate: item.dollarRate,
                                                                                currency: item.currency,
                                                                                invoiceNumber: item.invoiceNumber,
                                                                            });
                                                                            setProjectForm(prev => ({
                                                                                ...prev,
                                                                                name: item.companyName,
                                                                                due: "0",
                                                                                amount: totalPkr.toString(),
                                                                                method: "",
                                                                                approvalStatus: 'approved',
                                                                                receiptNumber: "",
                                                                                receiptImage: null
                                                                            }));
                                                                            setCreateProjectOpen(true);
                                                                        }}
                                                                        className={`${(Number(item.isPartialPayment || item.is_partial_payment) !== 1 && Number(item.isLoan || item.is_loan) !== 1 && item.status !== 'Partial') ? 'text-emerald-500 hover:text-emerald-600' : 'text-rose-500 hover:text-rose-600'} transition-colors`}
                                                                        title="Paid"
                                                                    >
                                                                        <PlusCircle className="h-5 w-5" />
                                                                    </button>
                                                                </>
                                                            )}
                                                        </div>
                                                    </TableCell>
                                                </TableRow>
                                            );
                                        });
                                    })()}
                                    {createProjectFilteredItems.length === 0 && !createProjectListQuery.isFetching && (
                                        <TableRow>
                                            <TableCell colSpan={9} className="text-center text-slate-400 py-8">No entries found</TableCell>
                                        </TableRow>
                                    )}
                                </TableBody>
                            </Table>
                            <div className="flex items-center justify-between px-6 py-3 border-t">
                                <p className="text-xs text-slate-500 dark:text-zinc-400">
                                    Page {createProjectCurrentPage} of {createProjectTotalPages} · {createProjectTotalFromApi} entries
                                </p>
                                <div className="flex items-center gap-2">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => setCreateProjectPage((p) => Math.max(1, p - 1))}
                                        disabled={createProjectCurrentPage <= 1}
                                        data-testid="button-create-project-prev-page"
                                    >
                                        <ChevronLeft className="h-4 w-4 mr-1" />
                                        Previous
                                    </Button>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => setCreateProjectPage((p) => Math.min(createProjectTotalPages, p + 1))}
                                        disabled={createProjectCurrentPage >= createProjectTotalPages}
                                        data-testid="button-create-project-next-page"
                                    >
                                        Next
                                        <ChevronRight className="h-4 w-4 ml-1" />
                                    </Button>
                                </div>
                            </div>
                            </>
                          )}
                        </CardContent>
                    </Card>

                    {/* GM & Invoice Overview — kept just above Customer Monthly */}
                    <AccountsGmSummaryWidget onCreateProject={(gm) => {
                        setApprovalGm(gm);
                        setApprovalModalOpen(true);
                    }} />

                    {/* Customer Monthly Table */}
                    <Card className="border-none shadow-md">
                        <CardHeader className="flex flex-row items-center justify-between">
                            <div>
                                <CardTitle>Customer Monthly</CardTitle>
                            </div>
                            <div className="flex items-center gap-2">
                                {/* Removed REC Filter as requested */}
                            </div>
                        </CardHeader>
                        <CardContent>
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>Invoice</TableHead>
                                        <TableHead>Recept</TableHead>
                                        <TableHead>Amount</TableHead>
                                        <TableHead>Method</TableHead>
                                        <TableHead>Status</TableHead>
                                        <TableHead>Create</TableHead>
                                        <TableHead>Action</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {invoicePagedItems.map((inv: any) => {
                                        const meta = parseInvoiceMeta(inv);
                                        const locked = isInvoiceLockedForEdit(inv);
                                        return (
                                        <TableRow key={inv.id}>
                                            <TableCell className="font-medium">{inv.invoiceNumber}</TableCell>
                                            <TableCell>{meta.receiptNumber || "-"}</TableCell>
                                            <TableCell>{parseFloat(inv.total).toLocaleString()} {inv.currency || 'USD'}</TableCell>
                                            <TableCell>{formatAccountPaymentMethod(meta.paymentMethod)}</TableCell>
                                            <TableCell><Badge variant="outline" className={inv.status === 'Paid' ? 'border-emerald-500 text-emerald-600' : inv.status === 'Overdue' ? 'border-rose-500 text-rose-600' : 'border-amber-500 text-amber-600'}>{inv.status}</Badge></TableCell>
                                            <TableCell>{format(new Date(inv.issueDate), "MM/dd/yyyy hh:mm a")}</TableCell>
                                            <TableCell>
                                                <div className="flex items-center gap-1">
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        className={`h-8 w-8 ${locked ? "text-slate-300 cursor-not-allowed" : "text-blue-500 hover:text-blue-600 hover:bg-blue-50"}`}
                                                        onClick={() => handleEditInvoiceClick(inv)}
                                                        disabled={locked}
                                                        title={locked ? "Paid invoices cannot be edited" : "Edit invoice"}
                                                    >
                                                        <Edit className="h-4 w-4" />
                                                    </Button>
                                                    {(() => {
                                                        try {
                                                            const p = typeof inv.notes === 'string' ? JSON.parse(inv.notes) : (inv.notes || {});
                                                            const receiptImage = p.receiptImage || p.proofUrl;
                                                            if (receiptImage) {
                                                                return (
                                                                    <Button variant="ghost" size="icon" className="h-8 w-8 text-emerald-500 hover:text-emerald-600 hover:bg-emerald-50" onClick={() => window.open(receiptImage, '_blank')}>
                                                                        <Eye className="h-4 w-4" />
                                                                    </Button>
                                                                );
                                                            }
                                                        } catch (e) {}
                                                        return null;
                                                    })()}
                                                </div>
                                            </TableCell>
                                        </TableRow>
                                    );
                                    })}
                                    {invoiceItems.length === 0 && (
                                        <TableRow>
                                            <TableCell colSpan={6} className="text-center text-slate-400 py-8">No invoices found</TableCell>
                                        </TableRow>
                                    )}
                                </TableBody>
                            </Table>
                            <div className="flex items-center justify-between pt-3 border-t">
                                <p className="text-xs text-slate-500 dark:text-zinc-400">
                                    Page {invoiceCurrentPage} of {invoiceTotalPages} · {invoiceItems.length} entries
                                </p>
                                <div className="flex items-center gap-2">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => setInvoicePage((p) => Math.max(1, p - 1))}
                                        disabled={invoiceCurrentPage <= 1}
                                        data-testid="button-invoice-prev-page"
                                    >
                                        <ChevronLeft className="h-4 w-4 mr-1" />
                                        Previous
                                    </Button>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => setInvoicePage((p) => Math.min(invoiceTotalPages, p + 1))}
                                        disabled={invoiceCurrentPage >= invoiceTotalPages}
                                        data-testid="button-invoice-next-page"
                                    >
                                        Next
                                        <ChevronRight className="h-4 w-4 ml-1" />
                                    </Button>
                                </div>
                            </div>
                        </CardContent>
                    </Card>

                </div>

                {/* Right Sidebar (1 Col) */}
                <div className="space-y-6">
                    <DashboardPromotionAside />

                    {/* Quick Actions Grid */}
                    <Card className="border-none shadow-md bg-white dark:bg-zinc-900">
                        <CardHeader>
                            <CardTitle>Quick Entries</CardTitle>
                        </CardHeader>
                        <CardContent>
                            <div className="grid grid-cols-2 gap-3">
                                <QuickLink label="Dollar System" href="/account/dollar-system" />
                                <QuickLink label="Ab Closing Report" href="/account/ab-report" />
                                <QuickLink label="Add Gm" href="/account/gm-entries" />
                                <QuickLink label="Make Invoice" href="/account/invoices" />
                                <QuickLink label="Ledger" href="/account/ledger" />
                                <QuickLink label="Office Vas" href="/office/vas" />
                                <QuickLink label="Expense" href="/office/expenses" />
                                <QuickLink label="Set Target" href="/target-system/set" />
                                <QuickLink label="Salary Create" href="/reports/salary-create" />
                                <QuickLink label="Salary Report" href="/reports/salary" />
                                <QuickLink label="Attendance" href="/reports/attendance" />
                                <QuickLink label="Vas Report" href="/reports/vas/new" />
                                <QuickLink label="Gm Checking" href="/analytics/gm" />
                                <QuickLink label="Settings" href="/account/settings" />
                                <QuickLink label="BV Checking" href="/reports/bv/new" />
                                <QuickLink label="Add Penalty" href="/drm/add-penalty" />
                                <QuickLink label="Over Time" href="/hr/overtime" />
                                <QuickLink label="Remote Application" href="/hr/leave-request?tab=remote" />
                                <QuickLink label="Late Minute Adjustment" href="/hr/overtime?tab=late" />
                                <QuickLink label="Increment" href="/drm/increment" />
                                <QuickLink label="Loan Application" href="/hr/loan" />
                                <QuickLink label="Due Payment" href="/reports/due-payment" />
                                <QuickLink label="Commission Verification" href="#" />
                            </div>
                        </CardContent>
                    </Card>

                    {/* GM Approvals */}
                    <GmApprovalCard role="account-manager" />

                    {/* Attendance Widget */}
                    <Card className="border-none shadow-md bg-white dark:bg-zinc-900">
                        <CardHeader className="pb-2 flex flex-row items-center justify-between space-y-0">
                            <CardTitle>Attendance</CardTitle>
                            <button
                                type="button"
                                title="Upload attendance Excel"
                                onClick={() => {
                                    setAttendanceFile(null);
                                    setAttendancePreview(null);
                                    setAttendanceImportOpen(true);
                                }}
                                className="rounded-full p-0.5 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                            >
                                <Plus className="h-5 w-5 text-emerald-500" />
                            </button>
                        </CardHeader>
                        <CardContent>
                            <div className="flex items-center gap-2 text-sm text-slate-500 dark:text-zinc-400">
                                <div className="flex items-center gap-1">
                                    <ArrowRight className="h-4 w-4" />
                                    <span>Last Date</span>
                                </div>
                                <span className="ml-auto font-medium text-slate-900 dark:text-zinc-100">
                                    {attendanceImportMetaQuery.data?.lastDate || "—"}
                                </span>
                            </div>
                        </CardContent>
                    </Card>
                    {/* Important Info Widget */}
                    <Card className="shadow-none border-gray-100 dark:border-zinc-800">
                        <CardHeader className="pb-3 border-b border-gray-100 dark:border-zinc-800 bg-slate-50/50 dark:bg-zinc-900/50">
                            <CardTitle className="text-[13px] font-semibold text-slate-800 dark:text-zinc-100 flex items-center gap-2">
                                <Activity className="h-4 w-4 text-emerald-500" />
                                Statistics
                            </CardTitle>
                        </CardHeader>
                        <CardContent className="pt-4 p-0">
                            <div className="px-4 pb-2">
                                {[
                                // Dollar / Monthly / Total come from /gm-entries/stats only —
                                // never from recentGMsQuery.length (that list UNION ALLs
                                // product_posting_invoices, which inflated Monthly Gm to match Invoices).
                                { label: "Dollar Rate", value: (() => {
                                    const raw = gmStatsQuery.data?.dollarRate ?? recentGMsQuery.data?.find((g: any) => g.dollarRate)?.dollarRate;
                                    const n = Number(raw);
                                    return Number.isFinite(n) ? n.toFixed(2) : '-';
                                })(), icon: DollarSign, bg: "bg-emerald-100", text: "text-emerald-600", href: "#" },
                                { label: "Monthly Gm", value: gmStatsQuery.data?.monthlyCount ?? 0, icon: Briefcase, bg: "bg-blue-100", text: "text-blue-600", href: "/account/gm-entries" },
                                { label: "Total Gm", value: gmStatsQuery.data?.totalCount || 0, icon: Clock, bg: "bg-slate-100", text: "text-slate-600 dark:text-slate-300", href: "/account/gm-entries" },
                                { label: "Pending GM", value: gmStatsQuery.data?.pendingCount || 0, icon: TrendingUp, bg: "bg-violet-100", text: "text-violet-600", href: "/account/gm-entries" },
                                { label: "Loans", value: gmStatsQuery.data?.loanCount || 0, icon: Calendar, bg: "bg-rose-100", text: "text-rose-600", href: "/account/gm-entries" },
                                { label: "Partial Pay", value: gmStatsQuery.data?.partialPaymentCount || 0, icon: AlertCircle, bg: "bg-red-100", text: "text-red-600", href: "/account/gm-entries" },
                                { label: "Invoices", value: invoiceStatsQuery.data?.totalCount || 0, icon: FileText, bg: "bg-orange-100", text: "text-orange-600", href: "/account/invoices" },
                                { label: "Paid Inv", value: invoiceStatsQuery.data?.paidCount || 0, icon: Users, bg: "bg-indigo-100", text: "text-indigo-600", href: "/account/invoices" },
                            ].map((stat, rowIndex) => (
                                <div key={rowIndex} className="flex justify-between items-center py-1.5 border-b border-gray-100 last:border-0 dark:border-zinc-800">
                                    <Link href={stat.href} className="flex flex-1 justify-between text-[13px] hover:opacity-80 transition-opacity">
                                        <span className="text-gray-600 font-medium dark:text-zinc-300">{stat.label}</span>
                                        <span className="text-gray-900 font-bold dark:text-zinc-100">{stat.value}</span>
                                    </Link>
                                </div>
                            ))}
                        </div>
                    </CardContent>
                </Card>

                {/* Activities Widget */}
                    <Card className="border-none shadow-md bg-white dark:bg-zinc-900">
                        <CardHeader className="pb-2 flex flex-row items-center justify-between space-y-0">
                            <CardTitle>Activities</CardTitle>
                            <div className="flex items-center gap-2">
                                <Badge variant="outline" className="cursor-pointer hover:bg-slate-100 dark:hover:bg-zinc-800">TD</Badge>
                            </div>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            <ActivityProgress label="GM" value={gmStatsQuery.data?.monthlyCount ?? 0} total={Math.max(gmStatsQuery.data?.totalCount || 1, 1)} color="bg-emerald-500" />
                            <ActivityProgress label="Pending GM" value={gmStatsQuery.data?.pendingCount || 0} total={Math.max(gmStatsQuery.data?.totalCount || 1, 1)} color="bg-amber-500" />
                            <ActivityProgress label="Invoice" value={invoiceStatsQuery.data?.totalCount || 0} total={Math.max(invoiceStatsQuery.data?.totalCount || 1, 1)} color="bg-emerald-500" />
                            <ActivityProgress label="Paid" value={invoiceStatsQuery.data?.paidCount || 0} total={Math.max(invoiceStatsQuery.data?.totalCount || 1, 1)} color="bg-slate-400" />
                            <ActivityProgress label="Overdue" value={invoiceStatsQuery.data?.overdueCount || 0} total={Math.max(invoiceStatsQuery.data?.totalCount || 1, 1)} color="bg-rose-500" />
                        </CardContent>
                    </Card>

                </div>
            </div>

            {/* Attendance Excel Import (legacy attentiondoc_excel_file) */}
            <Dialog open={attendanceImportOpen} onOpenChange={setAttendanceImportOpen}>
                <DialogContent className="sm:max-w-[720px] max-h-[90vh] flex flex-col">
                    <DialogHeader>
                        <DialogTitle>Attendance</DialogTitle>
                        <DialogDescription>
                            Upload the biometric Excel export (.xlsx / .xls). Rows are processed like the legacy attentiondoc upload.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4 overflow-y-auto flex-1 min-h-0 py-2">
                        <div className="space-y-2">
                            <Label className="text-sm font-semibold">Excel file</Label>
                            <Input
                                type="file"
                                accept=".xlsx,.xls,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                                onChange={(e) => {
                                    setAttendanceFile(e.target.files?.[0] || null);
                                    setAttendancePreview(null);
                                }}
                            />
                            {attendanceFile && (
                                <p className="text-xs text-slate-500">{attendanceFile.name}</p>
                            )}
                        </div>
                        {attendancePreview && attendancePreview.length > 0 && (
                            <div className="border rounded-md overflow-auto max-h-[280px] text-xs">
                                <table className="w-full">
                                    <thead className="bg-slate-50 dark:bg-zinc-800 sticky top-0">
                                        <tr>
                                            <th className="p-2 text-left">ID</th>
                                            <th className="p-2 text-left">Name</th>
                                            <th className="p-2 text-left">In</th>
                                            <th className="p-2 text-left">Out</th>
                                            <th className="p-2 text-left">Late</th>
                                            <th className="p-2 text-left">Date</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {attendancePreview.slice(0, 100).map((row: any, idx: number) => (
                                            <tr key={idx} className="border-t border-slate-100 dark:border-zinc-800">
                                                <td className="p-2">{row.attId}</td>
                                                <td className="p-2">{row.name}</td>
                                                <td className="p-2">{row.timeIn || "—"}</td>
                                                <td className="p-2">{row.timeOut || "—"}</td>
                                                <td className="p-2">{row.lateDuration}</td>
                                                <td className="p-2">{row.date}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                                {attendancePreview.length > 100 && (
                                    <p className="p-2 text-slate-400">Showing first 100 of {attendancePreview.length} rows.</p>
                                )}
                            </div>
                        )}
                    </div>
                    <DialogFooter className="gap-2 sm:gap-0">
                        <Button type="button" variant="outline" onClick={() => setAttendanceImportOpen(false)}>
                            Close
                        </Button>
                        <Button
                            type="button"
                            className="bg-emerald-600 hover:bg-emerald-700 text-white"
                            disabled={!attendanceFile || attendanceImportMutation.isPending}
                            onClick={() => attendanceFile && attendanceImportMutation.mutate(attendanceFile)}
                        >
                            {attendanceImportMutation.isPending ? (
                                <>
                                    <Loader2 className="h-4 w-4 animate-spin mr-2" />
                                    Processing…
                                </>
                            ) : (
                                "Upload & Update Attendance"
                            )}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Create Project Modal */}
            <Dialog
                open={createProjectOpen}
                onOpenChange={(open) => {
                    if (!open && isCreateProjectSaving) return;
                    setCreateProjectOpen(open);
                }}
            >
                <DialogContent className="sm:max-w-[550px] p-0 gap-0 rounded-xl overflow-hidden">
                    <DialogHeader className="p-6 pb-4 border-b">
                        <DialogTitle className="text-2xl font-semibold text-slate-800 flex items-center gap-2 dark:text-zinc-100">
                            Create Project — <span className="text-emerald-400 font-medium text-lg">{format(new Date(), "dd-MM-yyyy hh:mm a")}</span>
                        </DialogTitle>
                        <DialogDescription className="sr-only">Create a new project entry</DialogDescription>
                    </DialogHeader>
                    <div className="p-6 space-y-5 relative">
                        {isCreateProjectSaving && (
                            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 rounded-lg bg-white/85 backdrop-blur-[1px] dark:bg-zinc-950/85">
                                <Loader2 className="h-9 w-9 animate-spin text-emerald-600" />
                                <p className="text-sm font-semibold text-slate-700 dark:text-zinc-200">
                                    {projectForm.approvalStatus === "rejected"
                                        ? "Rejecting invoice…"
                                        : projectForm.approvalStatus === "not_pay"
                                        ? "Saving payment…"
                                        : "Approving invoice & creating project…"}
                                </p>
                                <p className="text-xs text-muted-foreground">Please wait — do not close this window.</p>
                            </div>
                        )}
                        {/* Name & Due */}
                        <div className="grid grid-cols-2 gap-4">
                            <div className="space-y-2">
                                <Label className="text-sm font-semibold text-slate-600 dark:text-zinc-300">Name</Label>
                                <Input
                                    value={projectForm.name}
                                    readOnly
                                    className="bg-slate-100 border-slate-200 h-11 cursor-not-allowed focus-visible:ring-0 dark:border-zinc-800 dark:bg-zinc-900"
                                />
                            </div>
                            <div className="space-y-2">
                                <Label className="text-sm font-semibold text-slate-600 dark:text-zinc-300">Due</Label>
                                <Input
                                    value={projectForm.due}
                                    readOnly
                                    className="bg-slate-100 border-slate-200 h-11 cursor-not-allowed focus-visible:ring-0 dark:border-zinc-800 dark:bg-zinc-900"
                                />
                            </div>
                        </div>

                        {/* Amount, Method, Receipt Number */}
                        <div className="grid grid-cols-3 gap-4">
                            <div className="space-y-2">
                                <Label className="text-sm font-semibold text-slate-600 dark:text-zinc-300">Amount</Label>
                                <Input
                                    value={projectForm.amount}
                                    onChange={(e) => {
                                        const newAmountStr = e.target.value;
                                        setProjectForm(prev => {
                                            const totalPkr = selectedGm
                                                ? resolveInvoiceTotalPkr({
                                                    pkrTotal: selectedGm.pkrTotal,
                                                    amountPkr: selectedGm.amountPkr,
                                                    grandTotal: selectedGm.grandTotal ?? selectedGm.totalAmount,
                                                    dollarRate: selectedGm.dollarRate,
                                                    currency: selectedGm.currency,
                                                })
                                                : 0;
                                            void totalPkr;
                                            return { ...prev, amount: newAmountStr };
                                        });
                                    }}
                                    className="bg-slate-50 border-slate-200 h-11 dark:bg-zinc-900 dark:border-zinc-800"
                                    placeholder=""
                                />
                            </div>
                            <div className="space-y-2">
                                <Label className="text-sm font-semibold text-slate-600 dark:text-zinc-300">Method</Label>
                                <Select
                                    value={projectForm.method}
                                    onValueChange={(val) => setProjectForm(prev => ({ ...prev, method: val }))}
                                >
                                    <SelectTrigger className="bg-slate-50 border-slate-200 h-11 dark:bg-zinc-900 dark:border-zinc-800">
                                        <SelectValue placeholder="Choose ..." />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="cash">Cash</SelectItem>
                                        <SelectItem value="bank-transfar">Bank Transfar</SelectItem>
                                        <SelectItem value="free">Free</SelectItem>
                                        <SelectItem value="delay">Delay</SelectItem>
                                    </SelectContent>
                                </Select>
                            </div>
                            <div className="space-y-2">
                                <Label className="text-sm font-semibold text-slate-600 dark:text-zinc-300">Invoice Status</Label>
                                <Select
                                    value={projectForm.approvalStatus}
                                    onValueChange={(val) => setProjectForm(prev => ({ ...prev, approvalStatus: val }))}
                                >
                                    <SelectTrigger className="bg-slate-50 border-slate-200 h-11 dark:bg-zinc-900 dark:border-zinc-800">
                                        <SelectValue placeholder="Select status ..." />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="approved">
                                            <span className="flex items-center gap-2 text-emerald-600 font-semibold">✅ Paid</span>
                                        </SelectItem>
                                        {selectedGm?.entrySource === 'invoice' && (
                                            <SelectItem value="not_pay">
                                                <span className="flex items-center gap-2 text-amber-600 font-semibold">⏳ Not Pay</span>
                                            </SelectItem>
                                        )}
                                        <SelectItem value="rejected">
                                            <span className="flex items-center gap-2 text-rose-600 font-semibold">❌ Rejected</span>
                                        </SelectItem>
                                    </SelectContent>
                                </Select>
                            </div>
                            <div className="space-y-2">
                                <Label className="text-sm font-semibold text-slate-600 dark:text-zinc-300">Receipt Number</Label>
                                <Input
                                    value={projectForm.receiptNumber}
                                    onChange={(e) => setProjectForm(prev => ({ ...prev, receiptNumber: e.target.value }))}
                                    className="bg-slate-50 border-slate-200 h-11 dark:bg-zinc-900 dark:border-zinc-800"
                                    placeholder="Optional"
                                />
                            </div>
                            <div className="space-y-2 col-span-2">
                                <Label className="text-sm font-semibold text-slate-600 dark:text-zinc-300">Receipt Image (Optional)</Label>
                                <Input
                                    type="file"
                                    accept="image/*"
                                    onChange={(e) => {
                                        if (e.target.files && e.target.files.length > 0) {
                                            setProjectForm(prev => ({ ...prev, receiptImage: e.target.files![0] }));
                                        }
                                    }}
                                    className="bg-slate-50 border-slate-200 h-11 pt-2 dark:bg-zinc-900 dark:border-zinc-800"
                                />
                            </div>
                            {(projectForm.method === 'delay' || projectForm.method === 'free') && (
                                <>
                                    <div className="space-y-2">
                                        <Label className="text-sm font-semibold text-slate-600 dark:text-zinc-300">Payment Receive</Label>
                                        <Input
                                            type="date"
                                            value={projectForm.payReceiveDate}
                                            onChange={(e) => setProjectForm(prev => ({ ...prev, payReceiveDate: e.target.value }))}
                                            className="bg-slate-50 border-slate-200 h-11 dark:bg-zinc-900 dark:border-zinc-800"
                                        />
                                    </div>
                                    <div className="space-y-2 col-span-2">
                                        <Label className="text-sm font-semibold text-slate-600 dark:text-zinc-300">Comments</Label>
                                        <Textarea
                                            rows={1}
                                            value={projectForm.comments}
                                            onChange={(e) => setProjectForm(prev => ({ ...prev, comments: e.target.value }))}
                                            className="bg-slate-50 border-slate-200 dark:bg-zinc-900 dark:border-zinc-800"
                                        />
                                    </div>
                                </>
                            )}
                        </div>

                        {projectCreationDeferred && (
                            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/40 dark:bg-amber-950/40 dark:text-amber-100">
                                You are recording {formatPkr(enteredApprovalPkr)} — below the 33% minimum ({formatPkr(projectMinPkr)} of {formatPkr(selectedInvoiceTotalPkr)}).
                                You can still approve; the PMS project will <span className="font-bold">not</span> be created until total received reaches at least 33%.
                                Add further payments from Account History when the customer pays more.
                            </div>
                        )}

                        {/* Project */}
                        <div className="space-y-2">
                            <div className="flex items-center gap-2">
                                <Label className="text-sm font-semibold text-slate-600 dark:text-zinc-300">Project</Label>
                                <Badge className="bg-rose-100 text-rose-500 rounded px-1.5 py-0 text-[10px] font-bold border-none">1</Badge>
                            </div>
                            <div className="flex flex-wrap gap-2 p-3 border border-slate-200 rounded-md bg-white min-h-[48px] dark:bg-zinc-900 dark:border-zinc-800">
                                {selectedGm && (
                                        <span className="inline-flex items-center gap-2 bg-blue-50 border border-blue-100 rounded-md px-3 py-1.5 text-sm text-blue-700 font-medium">
                                            <button
                                                onClick={() => setSelectedGm(null)}
                                                className="text-blue-400 hover:text-blue-600"
                                            >
                                                <X className="h-3.5 w-3.5" />
                                            </button>
                                            {projectForm.project} ({projectMinPkr})-({Number(selectedGm?.paidPkr || 0).toLocaleString()})
                                        </span>
                                )}
                            </div>
                        </div>
                    </div>
                    <DialogFooter className="p-6 pt-4 border-t gap-2 flex-col sm:flex-row sm:justify-between items-center">
                        <div className="flex-1">
                            {(selectedGm?.status === 'Paid' || selectedGm?.saveStatus === 'Paid' || selectedGm?.accountStatus === 'Approved') && (
                                <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">Paid</Badge>
                            )}
                        </div>
                        <div className="flex gap-2 w-full sm:w-auto">
                            <Button
                                variant="outline"
                                onClick={() => setCreateProjectOpen(false)}
                                className="px-6 flex-1 sm:flex-none"
                                disabled={isCreateProjectSaving}
                            >
                                Close
                            </Button>
                            <Button
                                className={`text-white px-6 flex-1 sm:flex-none ${
                                    projectForm.approvalStatus === 'rejected'
                                        ? 'bg-rose-600 hover:bg-rose-700'
                                        : 'bg-emerald-600 hover:bg-emerald-700'
                                }`}
                                onClick={handleSaveProject}
                                disabled={isCreateProjectSaving || !selectedGm || selectedGm.status === 'Paid'}
                            >
                                {isCreateProjectSaving ? (
                                    <>
                                        <Loader2 className="h-4 w-4 animate-spin mr-2" />
                                        {projectForm.approvalStatus === 'rejected' ? "Rejecting…" : projectForm.approvalStatus === 'not_pay' ? "Saving…" : "Approving…"}
                                    </>
                                ) : (
                                    projectForm.approvalStatus === 'rejected' ? "Reject" : projectForm.approvalStatus === 'not_pay' ? "Save (Not Pay)" : "Approve"
                                )}
                            </Button>
                        </div>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Invoice View Modal */}
            <Dialog open={viewInvoiceOpen} onOpenChange={setViewInvoiceOpen}>
                <DialogContent className="max-w-[750px] p-0 border-none bg-transparent shadow-none max-h-[95vh] overflow-y-auto thin-scrollbar">
                    <DialogDescription className="sr-only">Invoice details view</DialogDescription>
                    {viewGm && (
                        <InvoiceReceipt
                            invoiceData={buildInvoiceReceiptData(viewGm)}
                            onClose={() => setViewInvoiceOpen(false)}
                        />
                    )}
                </DialogContent>
            </Dialog>
            {/* Edit Invoice Modal */}
            <Dialog open={editInvoiceOpen} onOpenChange={setEditInvoiceOpen}>
                <DialogContent className="sm:max-w-[450px]">
                    <DialogHeader>
                        <DialogTitle>Update Invoice Details</DialogTitle>
                        <DialogDescription>Verify, add receipt number, and update payment status.</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-4 py-4">
                        <div className="space-y-2">
                            <Label>Status</Label>
                            <Select value={invoiceForm.status || ''} onValueChange={(val) => setInvoiceForm(prev => ({ ...prev, status: val }))}>
                                <SelectTrigger>
                                    <SelectValue placeholder="Status" />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="Draft">Draft</SelectItem>
                                    <SelectItem value="Pending">Pending</SelectItem>
                                    <SelectItem value="Sent">Sent (Verified)</SelectItem>
                                    <SelectItem value="Paid">Paid</SelectItem>
                                    <SelectItem value="Overdue">Overdue</SelectItem>
                                    <SelectItem value="Cancelled">Cancelled</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="space-y-2">
                            <Label>Receipt / Reference Number</Label>
                            <Input
                                placeholder="Enter receipt NO..."
                                value={invoiceForm.receiptNumber}
                                onChange={(e) => setInvoiceForm(prev => ({ ...prev, receiptNumber: e.target.value }))}
                            />
                        </div>
                        <div className="space-y-2">
                            <Label>Payment Method</Label>
                            <Select value={invoiceForm.paymentMethod || ''} onValueChange={(val) => setInvoiceForm(prev => ({ ...prev, paymentMethod: val }))}>
                                <SelectTrigger>
                                    <SelectValue placeholder="Method" />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="Bank Transfer">Bank Transfer</SelectItem>
                                    <SelectItem value="Cash">Cash</SelectItem>
                                    <SelectItem value="Cheque">Cheque</SelectItem>
                                    <SelectItem value="Online">Online</SelectItem>
                                    <SelectItem value="Other">Other</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setEditInvoiceOpen(false)}>Cancel</Button>
                        <Button onClick={submitInvoiceUpdate} disabled={updateInvoiceMutation.isPending}>
                            {updateInvoiceMutation.isPending ? "Saving..." : "Save Changes"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Martini Status: Installment History */}
            <Dialog open={martiniInstallmentsOpen} onOpenChange={setMartiniInstallmentsOpen}>
                <DialogContent className="max-w-3xl">
                    <DialogHeader>
                        <DialogTitle>
                            Installment History - {selectedMartiniRecord?.buyer_name || selectedMartiniRecord?.buyer_name_full || "Buyer"}
                        </DialogTitle>
                    </DialogHeader>
                    <div className="overflow-x-auto">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>#</TableHead>
                                    <TableHead>Date</TableHead>
                                    <TableHead>Status</TableHead>
                                    <TableHead className="text-right">Amount</TableHead>
                                    <TableHead>Note</TableHead>
                                    <TableHead>Image</TableHead>
                                    <TableHead>Created By</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {martiniInstallmentsQuery.isLoading ? (
                                    <TableRow><TableCell colSpan={7} className="text-center text-slate-400 py-6">Loading...</TableCell></TableRow>
                                ) : martiniInstallments.length === 0 ? (
                                    <TableRow><TableCell colSpan={7} className="text-center text-slate-400 py-6">No record found</TableCell></TableRow>
                                ) : (
                                    martiniInstallments.map((inst: any, idx: number) => (
                                        <TableRow key={idx}>
                                            <TableCell>{idx + 1}</TableCell>
                                            <TableCell>
                                                {inst.payDate ? format(new Date(inst.payDate), "dd-MM-yyyy") : (inst.createdAt ? format(new Date(inst.createdAt), "dd-MM-yyyy") : "-")}
                                            </TableCell>
                                            <TableCell><Badge variant="outline">{inst.status || "-"}</Badge></TableCell>
                                            <TableCell className="text-right">PKR {Number(inst.amountPkr || 0).toLocaleString()}</TableCell>
                                            <TableCell className="max-w-[200px] truncate" title={inst.note || ""}>{inst.note || "-"}</TableCell>
                                            <TableCell>
                                                {inst.imageUrl ? (
                                                    <a href={inst.imageUrl} target="_blank" rel="noreferrer" className="text-emerald-600 underline">View</a>
                                                ) : "-"}
                                            </TableCell>
                                            <TableCell>{inst.createdByName || "-"}</TableCell>
                                        </TableRow>
                                    ))
                                )}
                            </TableBody>
                        </Table>
                    </div>
                </DialogContent>
            </Dialog>

            {/* Martini Status: Payment / Installment */}
            <Dialog open={martiniPaymentOpen} onOpenChange={setMartiniPaymentOpen}>
                <DialogContent className="max-w-lg">
                    <DialogHeader>
                        <DialogTitle>{selectedMartiniRecord?.buyer_name || selectedMartiniRecord?.buyer_name_full || "Buyer"}</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-3">
                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <Label>Total PKR</Label>
                                <Input readOnly value={Number(selectedMartiniRecord?.pkr_amount || 0).toFixed(0)} />
                            </div>
                            <div>
                                <Label>Remaining PKR</Label>
                                <Input readOnly value={Number(selectedMartiniRecord?.remaining_pkr || 0).toFixed(0)} />
                            </div>
                        </div>
                        <div>
                            <Label>AB Payment Status</Label>
                            <Select value={martiniPaymentForm.status} onValueChange={(v) => setMartiniPaymentForm((f) => ({ ...f, status: v }))}>
                                <SelectTrigger><SelectValue placeholder="Choose..." /></SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="Paid">Paid</SelectItem>
                                    <SelectItem value="Delay">Delay</SelectItem>
                                    <SelectItem value="Not Show">Not Show</SelectItem>
                                    <SelectItem value="Refund">Refund</SelectItem>
                                    <SelectItem value="Installment">Installment</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                        <div>
                            <Label>Amount</Label>
                            <Input
                                type="number"
                                placeholder="Enter installment amount"
                                value={martiniPaymentForm.amountPkr}
                                onChange={(e) => setMartiniPaymentForm((f) => ({ ...f, amountPkr: e.target.value }))}
                            />
                        </div>
                        <div>
                            <Label>Date <span className="text-rose-600">*</span></Label>
                            <Input type="date" required value={martiniPaymentForm.payDate} onChange={(e) => setMartiniPaymentForm((f) => ({ ...f, payDate: e.target.value }))} />
                        </div>
                        <div>
                            <Label>Note</Label>
                            <textarea
                                className="flex w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm"
                                rows={3}
                                value={martiniPaymentForm.note}
                                onChange={(e) => setMartiniPaymentForm((f) => ({ ...f, note: e.target.value }))}
                            />
                        </div>
                        <div>
                            <Label>Image</Label>
                            <Input
                                type="file"
                                accept=".jpg,.jpeg,.png,.webp"
                                onChange={(e) => setMartiniPaymentForm((f) => ({ ...f, imageFile: e.target.files?.[0] || null }))}
                            />
                            <p className="text-xs text-slate-400 mt-1">Allowed: jpg, jpeg, png, webp</p>
                        </div>
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setMartiniPaymentOpen(false)}>Close</Button>
                        <Button
                            onClick={() => {
                                const amount = Number(martiniPaymentForm.amountPkr);
                                const remaining = Number(selectedMartiniRecord?.remaining_pkr || 0);
                                if (!amount || amount <= 0) {
                                    toast({ title: "Error", description: "Amount must be greater than 0", variant: "destructive" });
                                    return;
                                }
                                // Remaining is shown rounded to whole rupees; under 1 PKR over is fine (server settles it).
                                if (amount - remaining >= 1) {
                                    toast({ title: "Error", description: "Installment amount cannot exceed remaining amount!", variant: "destructive" });
                                    return;
                                }
                                if (!martiniPaymentForm.payDate?.trim()) {
                                    toast({ title: "Error", description: "Payment date is required", variant: "destructive" });
                                    return;
                                }
                                martiniPaymentMutation.mutate();
                            }}
                            disabled={martiniPaymentMutation.isPending}
                            className="bg-emerald-600 hover:bg-emerald-700"
                        >
                            {martiniPaymentMutation.isPending ? "Submitting..." : "Submit"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
