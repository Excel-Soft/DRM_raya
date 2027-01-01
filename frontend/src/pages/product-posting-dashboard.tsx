import { useState, useMemo, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import { apiRequest, apiRequestJson, queryClient, throwIfResNotOk } from "@/lib/queryClient";
import { useLocation } from "wouter";
import { useToast } from "@/hooks/use-toast";

import { Breadcrumb } from "@/components/breadcrumb";
import { PromotionBannerWidget } from "@/components/promotion-banner-widget";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import {
    ChevronRight,
    CheckCircle2,
    TrendingUp,
    RefreshCw,
    ShieldCheck,
    MoreHorizontal,
    Calendar,
    List,
    Clock,
    ArrowRight,
    FileText,
    Users,
    CheckSquare,
    Moon,
    Play,
    Settings,
    ClipboardList,
    BarChart3,
    Briefcase,
    Award,
    DollarSign,
    AlertCircle,
    Target,
    Building2,
    Package,
    Download,
    X,
    ExternalLink,
} from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { ProductPostingExecutiveWidget } from "@/components/product-posting-executive-widget";
import { ProductPostingManagerWidget } from "@/components/product-posting-manager-widget";
import { RoleGroupedUserSelect } from "@/components/role-grouped-user-select";
import { DdTeamDailyReport, PP_TEAM_REPORT_PERIODS } from "@/components/dd-team-daily-report";
import { departmentTypeMatchesFamily } from "@/lib/project-department-variants";

// ── Types ───────────────────────────────────────────────────────────────────

type Project = {
    id: string;
    name: string;
    description?: string;
    status: "Active" | "OnHold" | "Completed";
    workSpace?: string;
    companyName?: string;
    startDate?: string;
    endDate?: string;
    taskStats: {
        total: number;
        toDo: number;
        inProgress: number;
        blocked: number;
        completed: number;
    };
};

type ActivityRow = {
    userId: string;
    name: string;
    methods: {
        [key: string]: { done: number; target: number };
    };
    totals: {
        activities: number;
        timeMinutes: number;
    };
};

// ── Types ──
type TabType = "waiting" | "delay" | "approved" | "assigned";

const VERIFICATION_TAB_LABELS: Record<TabType, string> = {
    waiting: "Pending Approvals",
    delay: "Delay Projects",
    approved: "Approved Projects",
    assigned: "Underprocess Projects",
};

const VERIFICATION_PAGE_SIZE = 10;
const LINKS_QA_PAGE_SIZE = 10;

function TableListPagination({
    page,
    pageSize,
    total,
    onPageChange,
}: {
    page: number;
    pageSize: number;
    total: number;
    onPageChange: (p: number) => void;
}) {
    if (total <= pageSize) return null;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    return (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 px-1 border-t border-border/40">
            <span className="text-[11px] font-medium text-muted-foreground">
                Showing {(safePage - 1) * pageSize + 1} to {Math.min(safePage * pageSize, total)} of {total}
            </span>
            <div className="flex items-center gap-2">
                <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-[11px] px-3"
                    disabled={safePage <= 1}
                    onClick={() => onPageChange(Math.max(1, safePage - 1))}
                >
                    Previous
                </Button>
                <span className="text-[11px] font-medium px-1">
                    Page {safePage} of {totalPages}
                </span>
                <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-[11px] px-3"
                    disabled={safePage >= totalPages}
                    onClick={() => onPageChange(Math.min(totalPages, safePage + 1))}
                >
                    Next
                </Button>
            </div>
        </div>
    );
}

// Keep items that are just links
const projectOverviewLinks: Record<string, Array<{ label: string; icon: any; href: string; highlight?: boolean }>> = {
    General: [
        { label: "Pms Setting", icon: Settings, href: "/drm/pms-setting" },
        { label: "Running Project", icon: Play, href: "/pms/running-projects" },
        { label: "Project Task", icon: ClipboardList, href: "/pms/tasks" },
        { label: "Project Report", icon: FileText, href: "/reports" },
    ],
    Program: [
        { label: "Task Create", icon: CheckSquare, href: "/pms/tasks" },
        { label: "Pending Project", icon: Users, href: "/pms/approvals" },
        { label: "Team Reports", icon: BarChart3, href: "/posting-data/link-report" },
        { label: "Dep Projects", icon: Building2, href: "/pms/dep-projects" },
    ],
    "Project Management": [
        { label: "Project Task", icon: ClipboardList, href: "/pms/tasks" },
        { label: "Project Report", icon: Clock, href: "/reports" },
    ],
    Performance: [
        { label: "Loan Application", icon: Briefcase, href: "/hr/loan" },
        { label: "Performance", icon: Award, href: "/sales/performance-evaluation" },
    ],
    "Performance ": [
        { label: "Over Time", icon: Clock, href: "/hr/overtime" },
        { label: "Remote Application", icon: Clock, href: "/hr/leave-request?tab=remote" },
        { label: "Late Minute Adjustment", icon: Clock, href: "/hr/overtime?tab=late" },
        { label: "Loan Application", icon: Briefcase, href: "/hr/loan" },
        { label: "Increment", icon: Award, href: "/drm/increment" },
        { label: "Project List", icon: ClipboardList, href: "/pms/running-projects" },
        { label: "Commission Verification", icon: DollarSign, href: "/sale/commission-verification" },
    ],
    Other: [
        { label: "Project List", icon: ClipboardList, href: "/pms/running-projects" },
        { label: "Add Penalty", icon: AlertCircle, href: "/drm/add-penalty" },
        { label: "Commission Verification", icon: DollarSign, href: "/sale/commission-verification" },
        { label: "Overall Report", icon: FileText, href: "/drm/overall-report" },
        { label: "Complete Project D&D P&P", icon: Briefcase, href: "/pms/task-history", highlight: true },
    ],
    "General Services": [
        { label: "Customer", icon: Users, href: "/sales/customers" },
        { label: "Attendance", icon: Clock, href: "/hr/attendance" },
        { label: "Lead", icon: Target, href: "/sales/lead-pools" },
        { label: "Training", icon: Award, href: "/training" },
    ],
};



// Donut chart SVG component
// Donut chart SVG component
function DonutChart({ stats }: { stats?: any }) {
    const total = stats?.totalProjects || 0;
    const complete = stats?.completedProjects || 0;
    const pending = stats?.activeProjects || 0;
    const free = stats?.onHoldProjects || 0;
    // Calculate percentages for the donut
    const sum = total + complete + pending + free || 1; // Avoid division by zero

    const radius = 55;
    const cx = 75;
    const cy = 75;
    const strokeWidth = 18;
    const circumference = 2 * Math.PI * radius;

    const segments = [
        { percent: (total / sum) * 100 || 0, color: "#1a7a4a" },    // Total Project (Green)
        { percent: (complete / sum) * 100 || 0, color: "#d4a843" }, // Complete (Yellow)
        { percent: (pending / sum) * 100 || 0, color: "#8bc9a3" },  // Pending (Light Green)
        { percent: (free / sum) * 100 || 0, color: "#4a4a4a" },     // Free (Gray)
    ];

    let offset = 0;

    return (
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <div style={{ position: "relative", width: "150px", height: "150px" }}>
                <svg width="150" height="150" viewBox="0 0 150 150">
                    {segments.map((seg, i) => {
                        const dashArray = `${(seg.percent / 100) * circumference} ${circumference}`;
                        const dashOffset = -(offset / 100) * circumference;
                        offset += seg.percent;
                        return (
                            <circle
                                key={i}
                                cx={cx}
                                cy={cy}
                                r={radius}
                                fill="none"
                                stroke={seg.color}
                                strokeWidth={strokeWidth}
                                strokeDasharray={dashArray}
                                strokeDashoffset={dashOffset}
                                transform={`rotate(-90 ${cx} ${cy})`}
                                style={{ transition: "stroke-dasharray 0.5s ease" }}
                            />
                        );
                    })}
                </svg>
                <div style={{
                    position: "absolute",
                    top: "50%",
                    left: "50%",
                    transform: "translate(-50%, -50%)",
                    textAlign: "center",
                }}>
                    <div style={{ fontSize: "16px", fontWeight: "700", color: "#333" }}>{total.toLocaleString()}</div>
                </div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "11px" }}>
                    <span style={{ width: "8px", height: "8px", borderRadius: "50%", background: "#1a7a4a", display: "inline-block" }} />
                    <span style={{ fontWeight: 600, color: "#333", minWidth: "75px" }}>Total Project</span>
                    <span style={{ fontWeight: 700, color: "#333" }}>{total.toLocaleString()}</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "11px" }}>
                    <span style={{ width: "8px", height: "8px", borderRadius: "50%", background: "#d4a843", display: "inline-block" }} />
                    <span style={{ fontWeight: 600, color: "#333", minWidth: "75px" }}>Complete</span>
                    <span style={{ fontWeight: 700, color: "#333" }}>{complete.toLocaleString()}</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "11px" }}>
                    <span style={{ width: "8px", height: "8px", borderRadius: "50%", background: "#8bc9a3", display: "inline-block" }} />
                    <span style={{ fontWeight: 600, color: "#333", minWidth: "75px" }}>Pending</span>
                    <span style={{ fontWeight: 700, color: "#333" }}>{pending.toLocaleString()}</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "11px" }}>
                    <span style={{ width: "8px", height: "8px", borderRadius: "50%", background: "#4a4a4a", display: "inline-block" }} />
                    <span style={{ fontWeight: 600, color: "#333", minWidth: "75px" }}>Free</span>
                    <span style={{ fontWeight: 700, color: "#333" }}>{free.toLocaleString()}</span>
                </div>
            </div>
        </div>
    );
}

function DetailRow({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex items-center gap-2 text-[14px]">
            <span className="font-bold text-gray-600 min-w-[160px] dark:text-zinc-300">{label}</span>
            <span className="text-gray-400 font-bold">&gt;</span>
            <span className="text-gray-700 font-semibold dark:text-zinc-400">{value || ""}</span>
        </div>
    );
}

// ── Component ─────────────────────────────────────────────────────────────────
export default function ProductPostingDashboard() {
    const { toast } = useToast();
    const [location] = useLocation();
    const forcedExecutive = location.includes("/product-posting/executive");
    const forcedManager = location.includes("/product-posting/manager");
    const userRoleName = (sessionStorage.getItem("userRole") || "").toLowerCase().replace(/\s+/g, "_");

    const isExecutiveView = forcedExecutive || (
        (userRoleName === "product_posting_executive" || userRoleName === "posting_executive") && 
        !forcedManager
    );

    const [storageSync, setStorageSync] = useState(0);

    useEffect(() => {
        const handleStorageChange = () => setStorageSync(prev => prev + 1);
        window.addEventListener('storage', handleStorageChange);
        return () => window.removeEventListener('storage', handleStorageChange);
    }, []);

    const [activeTab, setActiveTab] = useState<TabType>("waiting");
    // Verification card shows either the project tabs or the Links for QA / Rejected Links tabs.
    const [verifyPanel, setVerifyPanel] = useState<"projects" | "links" | "changing">("projects");
    // "QA Changing" tab: new-flow PP tasks with at least one link QA rejected.
    const QA_CHANGING_KEY = "/api/product-posting/manager/qa-changing";
    const { data: qaChangingRes, isLoading: isLoadingQaChanging } = useQuery({
        queryKey: [QA_CHANGING_KEY],
        queryFn: async () => {
            const res = await apiRequest("GET", QA_CHANGING_KEY);
            return res.json();
        },
        refetchInterval: 120000,
    });
    const [qaChangingDetail, setQaChangingDetail] = useState<any | null>(null);
    const refreshAfterQaChangingAction = () => {
        queryClient.invalidateQueries({ queryKey: [QA_CHANGING_KEY] });
        queryClient.invalidateQueries({ queryKey: ["/api/product-posting/manager/queue"] });
        queryClient.invalidateQueries({ queryKey: ["/api/pms/task-history"] });
    };
    const reassignExecMutation = useMutation({
        mutationFn: async (taskId: string) =>
            apiRequestJson("POST", `/api/product-posting/manager/tasks/${taskId}/reassign-executive`, {}),
        onSuccess: () => {
            toast({ title: "Reassigned", description: "Task sent back to the PP Executive to fix the rejected links." });
            refreshAfterQaChangingAction();
        },
        onError: (e: any) => toast({ title: "Reassign failed", description: e?.message || "Error", variant: "destructive" }),
    });
    const resubmitQaMutation = useMutation({
        mutationFn: async (taskId: string) =>
            apiRequestJson("POST", `/api/product-posting/manager/tasks/${taskId}/resubmit-qa`, {}),
        onSuccess: (r: any) => {
            toast({ title: "Submitted to QA", description: `${r?.resubmitted ?? ""} link(s) sent to QA again.` });
            refreshAfterQaChangingAction();
        },
        onError: (e: any) => toast({ title: "Submit to QA failed", description: e?.message || "Error", variant: "destructive" }),
    });
    const [verifySearch, setVerifySearch] = useState("");
    const matchesVerifySearch = (row: any): boolean => {
        const q = verifySearch.trim().toLowerCase();
        if (!q) return true;
        const pick = (v: any): string =>
            v == null ? "" : typeof v === "object" ? Object.values(v).map(pick).join(" ") : String(v);
        return pick(row).toLowerCase().includes(q);
    };
    const qaChangingAll: any[] = Array.isArray(qaChangingRes?.data) ? qaChangingRes.data : [];
    const qaChangingRows: any[] = qaChangingAll.filter(matchesVerifySearch);
    const qaChangingTotal: number = qaChangingAll.length;
    const [verificationPage, setVerificationPage] = useState(1);
    const [linkQaPage, setLinkQaPage] = useState(1);
    const [activityPeriod, setActivityPeriod] = useState(() => sessionStorage.getItem('globalTimePeriod') || "OverAll");
    const [dailyReportPeriod, setDailyReportPeriod] = useState("today");
    const [dailyReportPage, setDailyReportPage] = useState(1);

    useEffect(() => {
        const handlePeriodChange = (e: any) => setActivityPeriod(e.detail);
        window.addEventListener('globalTimePeriodChange', handlePeriodChange);
        return () => window.removeEventListener('globalTimePeriodChange', handlePeriodChange);
    }, []);

    useEffect(() => {
        setVerificationPage(1);
    }, [activeTab]);

    const [selectedProjectForMove, setSelectedProjectForMove] = useState<any>(null);

    const globalPeriod = sessionStorage.getItem("globalPeriod") || "OverAll";

    useEffect(() => {
        if (globalPeriod === "OverAll") {
            setActivityPeriod("OverAll");
            setDailyReportPeriod("today");
        } else if (globalPeriod === "TD") {
            setActivityPeriod("TD");
            setDailyReportPeriod("today");
        } else if (globalPeriod === "WC") {
            setActivityPeriod("WC");
            setDailyReportPeriod("weekly");
        } else if (globalPeriod === "MN") {
            setActivityPeriod("MONTH");
            setDailyReportPeriod("weekly");
        } else if (globalPeriod === "QT") {
            setActivityPeriod("MONTH");
            setDailyReportPeriod("weekly");
        } else if (globalPeriod === "YR") {
            setActivityPeriod("MONTH");
            setDailyReportPeriod("weekly");
        }
    }, [globalPeriod]);

    const [taskDetails, setTaskDetails] = useState({
        assigneeId: "",
        title: "",
        duration: "0",
        links: "",
        dueDate: "",
        detail: ""
    });
    const [verifyDocModalOpen, setVerifyDocModalOpen] = useState(false);
    const [selectedDoc, setSelectedDoc] = useState<any>(null);
    const [rejectionReason, setRejectionReason] = useState("");
    const [moveTaskModalOpen, setMoveTaskModalOpen] = useState(false);
    const [dataVerificationModalOpen, setDataVerificationModalOpen] = useState(false);
    const [confirmSaveModalOpen, setConfirmSaveModalOpen] = useState(false);
    const [confirmAction, setConfirmAction] = useState<"approve" | "reject" | "task" | null>(null);
    const [verificationDetails, setVerificationDetails] = useState({ image: "", detail: "" });
    const [overtimeApprovalModalOpen, setOvertimeApprovalModalOpen] = useState(false);
    const [selectedOvertimeRow, setSelectedOvertimeRow] = useState<any>(null);
    const [approvedMinutesInput, setApprovedMinutesInput] = useState("0");

    // ── Queries ──

    // 1. PMS Stats for KPI cards and donut chart
    const { data: pmsStats, isLoading: isLoadingPmsStats } = useQuery({
        queryKey: ["/api/pms/stats", globalPeriod],
        queryFn: async () => {
            const res = await apiRequest("GET", `/api/pms/stats?period=${globalPeriod}`);
            return res.json();
        }
    });

    // MD-20: this manager's own team/management commission share (this role
    // gets the MD-20 share instead of a duplicate per-post slab, per MD-16(a)).
    const { data: teamShareRes } = useQuery({
        queryKey: ["/api/commission/team-share/me"],
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/commission/team-share/me");
            return res.json();
        }
    });
    const teamShare = teamShareRes?.data;

    // 2. Projects for the status table
    // Manager home does not use the full PMS project list (expensive); stats come from
    // /api/product-posting/manager/project-stats and /api/pms/stats instead.
    const { data: projects = [] } = useQuery<Project[]>({
        queryKey: ["/api/pms/projects?withStats=true"],
        enabled: isExecutiveView,
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/pms/projects?withStats=true");
            return res.json();
        }
    });

    // 3. Dashboard Activities
    const { data: activitiesData } = useQuery({
        queryKey: ["/api/dashboard/activities", activityPeriod],
        enabled: !isExecutiveView,
        staleTime: 90_000,
        queryFn: async () => {
            const res = await apiRequest("GET", `/api/dashboard/activities?period=${activityPeriod}`);
            return res.json();
        }
    });

    // 3b. Product Posting's own project-status counts (Total/Complete/Pending/Free) —
    // /api/pms/projects scopes "my projects" by owner_user_id/under_works, which
    // never matches for this role (Product Posting projects are owned by the
    // originating Sales Executive), so it always came back empty here.
    const { data: ppProjectStats } = useQuery({
        queryKey: ["/api/product-posting/manager/project-stats"],
        enabled: !isExecutiveView,
        staleTime: 120_000,
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/product-posting/manager/project-stats");
            return res.json();
        }
    });


    // 4. Sales Targets for KwA
    const [deferSidebarExtras, setDeferSidebarExtras] = useState(false);
    useEffect(() => {
        const t = window.setTimeout(() => setDeferSidebarExtras(true), 2_500);
        return () => window.clearTimeout(t);
    }, []);

    const { data: targetsData } = useQuery({
        queryKey: ["/api/sales/targets/ab"],
        enabled: deferSidebarExtras && !isExecutiveView,
        staleTime: 300_000,
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/sales/targets/ab");
            return res.json();
        }
    });

    // 5. HOD Daily Report
    const { data: hodDailyReport, isLoading: isLoadingDailyReport } = useQuery({
        queryKey: ["/api/hod/daily-report", dailyReportPeriod],
        enabled: deferSidebarExtras && !isExecutiveView,
        staleTime: 120_000,
        queryFn: async () => {
            const res = await apiRequest("GET", `/api/hod/daily-report?period=${dailyReportPeriod}`);
            return res.json();
        }
    });

    // ── Helper ──
    const renderLinkSection = (sliceStart: number, sliceEnd?: number) => {
        return Object.entries(projectOverviewLinks).slice(sliceStart, sliceEnd).map(([category, links]) => (
            <div key={category}>
                <p style={{ fontSize: "12px", fontWeight: 600 }} className="text-muted-foreground mb-1 mt-2 pb-1">
                    {category.trim()}
                </p>
                {links.map((link, idx) => {
                    const isActive = location === link.href;
                    return (
                        <a
                            key={idx}
                            href={link.href}
                            className={cn(
                                "flex items-center justify-between py-1.5 px-2 rounded transition-all duration-200 group",
                                isActive
                                    ? "bg-emerald-50 border border-emerald-100 shadow-sm"
                                    : "hover:bg-slate-50 dark:bg-zinc-900 border border-transparent",
                                link.highlight && "animate-pulse ring-2 ring-emerald-400 shadow-[0_0_10px_rgba(16,185,129,0.5)]"
                            )}
                        >
                            <div className="flex items-center gap-2">
                                <link.icon className={cn(
                                    "w-3.5 h-3.5 transition-colors",
                                    isActive ? "text-emerald-600" : "text-slate-400 group-hover:text-slate-600 dark:text-slate-300"
                                )} />
                                <span className={cn(
                                    "text-[12px] transition-colors",
                                    isActive ? "text-emerald-700 font-bold" : "text-slate-600 dark:text-slate-300 font-medium"
                                )}>
                                    {link.label}
                                </span>
                            </div>
                            <ChevronRight className={cn(
                                "w-3 h-3 transition-transform",
                                isActive ? "text-emerald-500 translate-x-0.5" : "text-slate-300"
                            )} />
                        </a>
                    );
                })}
            </div>
        ));
    };
    // 6. HOD Important Stats
    const { data: hodImportantStats } = useQuery({
        queryKey: ["/api/hod/dashboard/important-stats"],
        enabled: deferSidebarExtras && !isExecutiveView,
        staleTime: 120_000,
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/hod/dashboard/important-stats");
            return res.json();
        }
    });

    // 7. Current User for profile info
    const { data: userData } = useQuery({
        queryKey: ["/api/auth/me"],
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/auth/me");
            return res.json();
        }
    });

    // 8. Pending Documents
    const { data: pendingDocsData, refetch: refetchPendingDocs } = useQuery({
        queryKey: ["/api/projects/documents/pending"],
        enabled: !isExecutiveView && (verifyDocModalOpen || moveTaskModalOpen),
        staleTime: 60_000,
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/projects/documents/pending");
            return res.json();
        }
    });

    const { data: detailsResponse } = useQuery({
        queryKey: ["project-details", selectedDoc?.projectId],
        enabled: !!selectedDoc?.projectId,
        queryFn: async () => {
            const res = await apiRequest("GET", `/api/projects/${selectedDoc.projectId}/details`);
            return res.json();
        }
    });
    const projectDetails = detailsResponse?.data;

    const { data: managerQueueData, refetch: refetchManagerQueue, isLoading: isLoadingManagerQueue } = useQuery({
        queryKey: ["/api/product-posting/manager/queue"],
        enabled: !isExecutiveView,
        staleTime: 120_000,
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/product-posting/manager/queue");
            return res.json();
        }
    });

    const verifyDocMutation = useMutation({
        mutationFn: async ({ id, action, reason }: { id: string, action: string, reason?: string }) => {
            await apiRequestJson("PUT", `/api/projects/documents/${id}/verify`, { action, reason });
        },
        onSuccess: () => {
            refetchPendingDocs();
            refetchManagerQueue();
            queryClient.invalidateQueries({ queryKey: ["/api/pms/projects?withStats=true"] });
            setVerifyDocModalOpen(false);
            setDataVerificationModalOpen(false);
            setVerificationDetails({ image: "", detail: "" });
            toast({
                title: "Success",
                description: "Document verified successfully.",
                className: "bg-emerald-50 border-emerald-200 text-emerald-800"
            });
        },
        onError: (error: any) => {
            console.error("Verification error:", error);
            toast({
                title: "Verification Failed",
                description: error.message || "Could not verify document. Please try again.",
                variant: "destructive"
            });
        }
    });

    // 9. All Users List for Assignment
    const { data: usersData, error: usersError, isLoading: isLoadingUsers } = useQuery({
        queryKey: ["/api/users"],
        enabled: !isExecutiveView && (moveTaskModalOpen || verifyDocModalOpen),
        staleTime: 300_000,
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/users");
            if (!res.ok) throw new Error(`Failed to fetch users: ${await res.text()}`);
            return res.json();
        },
        retry: 2
    });

    const createTaskMutation = useMutation({
        mutationFn: async (data: any) => {
            const res = await apiRequest("POST", `/api/product-posting/projects/${data.projectId}/assign-task`, data);
            if (!res.ok) {
                // apiRequest does not throw on non-2xx; parse the body so the backend's
                // honest rejection (e.g. Patch 5 Stage 5 LISTING_QA_PENDING hold) is
                // surfaced instead of being mistaken for a successful assignment.
                const body = await res.json().catch(() => ({}));
                const err: any = new Error(body?.error || body?.error?.message || "Failed to assign task");
                err.code = body?.code;
                throw err;
            }
        },
        onSuccess: () => {
            refetchManagerQueue();
            queryClient.invalidateQueries({ queryKey: ["/api/pms/projects?withStats=true"] });
            setMoveTaskModalOpen(false);
            setTaskDetails({ assigneeId: "", title: "", duration: "0", links: "", dueDate: "", detail: "" });
            toast({
                title: "Task Assigned",
                description: "The task has been successfully assigned to the executive.",
                variant: "default",
            });
        },
        onError: (err: any) => {
            // Patch 5 Stage 5 (Part D): show the clear hold reason when Product Posting
            // is blocked on Listing Page QA approval (config-gated); generic otherwise.
            const isHold = err?.code === "LISTING_QA_PENDING";
            toast({
                title: isHold ? "Waiting for Listing Page QA approval" : "Assignment failed",
                description: err?.message || "Could not assign the task.",
                variant: "destructive",
            });
        }
    });

    const managerCompleteMutation = useMutation({
        mutationFn: async ({ taskId }: { taskId: string }) => {
            await apiRequest("POST", `/api/product-posting/tasks/${taskId}/manager-complete`, {});
        },
        onSuccess: () => {
            refetchManagerQueue();
            toast({ title: "Task moved to QA review." });
        }
    });

    // Per-link QA review (legacy "Links for QA" / "Rejected Links" tabs) —
    // additive to everything above, doesn't touch the existing whole-task
    // Verification & Assign Project flow or its table. Matches the legacy
    // layout exactly: a grouped summary row per (project, tasker) with a
    // "View Links" action opening a modal of the individual links.
    const [linkQaTab, setLinkQaTab] = useState<"pending" | "rejected" | "approved">("pending");

    useEffect(() => {
        setLinkQaPage(1);
    }, [linkQaTab]);
    const [linksModalTask, setLinksModalTask] = useState<{
        taskId: string;
        companyName: string;
        projectName: string;
        taskerName: string;
        mode: "qa" | "reject" | "approved";
        legacyProId?: string;
        legacyUserId?: string;
    } | null>(null);
    const [selectedLinkIds, setSelectedLinkIds] = useState<Set<string>>(new Set());
    const [resubmitEdits, setResubmitEdits] = useState<Record<string, string>>({});

    const fetchLinksSummary = (tab: "pending" | "rejected" | "approved") =>
        apiRequestJson(
            "GET",
            `/api/product-posting/manager/links/summary?mode=${tab === "rejected" ? "reject" : tab === "approved" ? "approved" : "qa"}&limit=200`,
        );
    const { data: linksSummaryData, isLoading: isLoadingLinksSummary } = useQuery<{ success: boolean; data: any[] }>({
        queryKey: ["/api/product-posting/manager/links/summary", linkQaTab],
        enabled: !isExecutiveView,
        staleTime: 120_000,
        queryFn: () => fetchLinksSummary(linkQaTab),
    });
    const linksSummary = linksSummaryData?.data ?? [];
    // Tab badges: both lists share the same cache keys as the table query above.
    const { data: linksQaCountData } = useQuery<{ success: boolean; data: any[] }>({
        queryKey: ["/api/product-posting/manager/links/summary", "pending"],
        enabled: !isExecutiveView,
        staleTime: 120_000,
        queryFn: () => fetchLinksSummary("pending"),
    });
    const { data: linksRejectedCountData } = useQuery<{ success: boolean; data: any[] }>({
        queryKey: ["/api/product-posting/manager/links/summary", "rejected"],
        enabled: !isExecutiveView,
        staleTime: 120_000,
        queryFn: () => fetchLinksSummary("rejected"),
    });
    const { data: linksApprovedCountData } = useQuery<{ success: boolean; data: any[] }>({
        queryKey: ["/api/product-posting/manager/links/summary", "approved"],
        enabled: !isExecutiveView,
        staleTime: 120_000,
        queryFn: () => fetchLinksSummary("approved"),
    });
    const linkTabCounts: Record<"pending" | "rejected" | "approved", number | null> = {
        pending: linksQaCountData ? (linksQaCountData.data ?? []).length : null,
        rejected: linksRejectedCountData ? (linksRejectedCountData.data ?? []).length : null,
        approved: linksApprovedCountData ? (linksApprovedCountData.data ?? []).length : null,
    };

    const { data: taskLinksData, isLoading: isLoadingTaskLinks } = useQuery<{ success: boolean; data: any[] }>({
        queryKey: ["/api/product-posting/manager/links/by-task", linksModalTask?.taskId, linksModalTask?.legacyProId, linksModalTask?.legacyUserId],
        enabled: !!linksModalTask,
        queryFn: () => {
            const m = linksModalTask!;
            if (m.legacyProId && m.legacyUserId) {
                const q = m.mode === "reject" ? "?mode=reject" : "";
                return apiRequestJson(
                    "GET",
                    `/api/product-posting/manager/links/by-legacy/${encodeURIComponent(m.legacyProId)}/${encodeURIComponent(m.legacyUserId)}${q}`,
                );
            }
            const taskQ = m.mode === "reject" ? "?mode=reject" : m.mode === "approved" ? "?mode=approved" : "";
            return apiRequestJson("GET", `/api/product-posting/manager/links/by-task/${m.taskId}${taskQ}`);
        },
    });
    const taskLinks = taskLinksData?.data ?? [];

    function refreshLinksData() {
        queryClient.invalidateQueries({ queryKey: ["/api/product-posting/manager/links/summary"] });
        if (linksModalTask) {
            queryClient.invalidateQueries({
                queryKey: [
                    "/api/product-posting/manager/links/by-task",
                    linksModalTask.taskId,
                    linksModalTask.legacyProId,
                    linksModalTask.legacyUserId,
                ],
            });
        }
    }

    const sendToQaMutation = useMutation({
        mutationFn: async (linkIds: string[]) => apiRequestJson("POST", "/api/product-posting/manager/links/send-to-qa", { linkIds }),
        onSuccess: () => {
            refreshLinksData();
            setSelectedLinkIds(new Set());
            toast({ title: "Sent to QA" });
        },
        onError: (err: any) => toast({ title: "Failed to send to QA", description: err?.message, variant: "destructive" }),
    });

    const resubmitLinkMutation = useMutation({
        mutationFn: async ({ id, link }: { id: string; link: string }) =>
            apiRequestJson("POST", `/api/product-posting/manager/links/${id}/resubmit`, { link }),
        onSuccess: (_data, variables) => {
            refreshLinksData();
            setResubmitEdits((prev) => {
                const next = { ...prev };
                delete next[variables.id];
                return next;
            });
            toast({ title: "Resubmitted to QA" });
        },
        onError: (err: any) => toast({ title: "Failed to resubmit", description: err?.message, variant: "destructive" }),
    });

    function getResubmitValue(row: { id: string; link: string }) {
        return resubmitEdits[row.id] ?? row.link;
    }

    function toggleLinkSelected(id: string, checked: boolean) {
        setSelectedLinkIds((prev) => {
            const next = new Set(prev);
            if (checked) next.add(id);
            else next.delete(id);
            return next;
        });
    }

    const isRejectedLinkRow = (l: any) =>
        l.status === "rejected" || String(l.qaComment ?? "").trim().length > 0;

    const modalLinkRows = useMemo(() => {
        if (linksModalTask?.mode === "reject") {
            return taskLinks.filter(isRejectedLinkRow);
        }
        if (linksModalTask?.mode === "approved") {
            return taskLinks.filter((l: any) => l.status === "approved");
        }
        return taskLinks;
    }, [taskLinks, linksModalTask?.mode]);

    const unsentLinkIds = useMemo(
        () => taskLinks.filter((l: any) => l.status === "unsent").map((l: any) => l.id as string),
        [taskLinks],
    );
    const allUnsentSelected =
        unsentLinkIds.length > 0 && unsentLinkIds.every((id) => selectedLinkIds.has(id));
    const someUnsentSelected =
        unsentLinkIds.some((id) => selectedLinkIds.has(id)) && !allUnsentSelected;

    function toggleSelectAllUnsent(checked: boolean) {
        setSelectedLinkIds((prev) => {
            const next = new Set(prev);
            for (const id of unsentLinkIds) {
                if (checked) next.add(id);
                else next.delete(id);
            }
            return next;
        });
    }

    function openLinksModal(row: any, mode: "qa" | "reject" | "approved") {
        setSelectedLinkIds(new Set());
        setResubmitEdits({});
        setLinksModalTask({
            taskId: row.taskId,
            companyName: row.companyName,
            projectName: row.projectName,
            taskerName: row.taskerName,
            mode,
            legacyProId: row.legacyProId,
            legacyUserId: row.legacyUserId,
        });
    }

    // Pakistan-time "dd/mm/yyyy hh:mm" for QA approval timestamps.
    const fmtLinkDate = (v: string | null | undefined) => {
        if (!v) return "-";
        const d = new Date(v);
        if (Number.isNaN(d.getTime())) return "-";
        return d.toLocaleString("en-GB", { timeZone: "Asia/Karachi", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
    };

    const LINK_STATUS_BADGE: Record<string, string> = {
        approved: "bg-emerald-100 text-emerald-700",
        rejected: "bg-rose-100 text-rose-700",
        pending_qa: "bg-blue-100 text-blue-700",
        unsent: "bg-amber-100 text-amber-700",
    };
    const LINK_STATUS_LABEL: Record<string, string> = {
        approved: "Approved",
        rejected: "Rejected",
        pending_qa: "Pending QA",
        unsent: "Unsent",
    };

    const approveOvertimeMutation = useMutation({
        mutationFn: async ({ taskId, approvedMinutes }: { taskId: string, approvedMinutes: number }) => {
            const res = await apiRequest("POST", `/api/product-posting/tasks/${taskId}/approve-overtime`, { approvedMinutes });
            await throwIfResNotOk(res);
        },
        onSuccess: () => {
            refetchManagerQueue();
            setOvertimeApprovalModalOpen(false);
            setSelectedOvertimeRow(null);
            toast({
                title: "Overtime Approved",
                description: "The approved minutes have been saved for this task.",
                className: "bg-emerald-50 border-emerald-200 text-emerald-800"
            });
        },
        onError: (error: any) => {
            toast({
                title: "Approval Failed",
                description: error.message || "Could not approve overtime. Please try again.",
                variant: "destructive"
            });
        }
    });

    // ── Mappings ──

    const dynamicStatCards = useMemo(() => {
        const stats = pmsStats?.tasks || { total: 0, inProgress: 0, completed: 0, overdue: 0 };
        const projectCount = pmsStats?.projects?.total || 0;

        return [
            {
                label: "Total Projects",
                value: projectCount.toLocaleString(),
                subValue: (pmsStats?.projects?.active || 0).toString(),
                trend: "+0%", // Trend logic not available in simple stats
                trendUp: true,
                icon: "📊",
                color: "#1a7a4a",
            },
            {
                label: "Verification",
                value: (pmsStats?.tasks?.blocked || 0).toString(),
                subValue: (pmsStats?.tasks?.blocked || 0).toString(),
                trend: "0%",
                trendUp: true,
                icon: "🔄",
                color: "#d4a843",
            },
            {
                label: "Tasks",
                value: stats.total.toLocaleString(),
                subValue: stats.total.toString(),
                trend: "0%",
                trendUp: true,
                icon: "📋",
                color: "#1a7a4a",
            },
            {
                label: "Free",
                value: (pmsStats?.tasks?.toDo || 0).toString(),
                subValue: "c0",
                trend: "0%",
                trendUp: true,
                icon: "📍",
                color: "#4a4a4a",
            },
        ];
    }, [pmsStats]);

    const dynamicTableData = useMemo(() => {
        let queueItems = managerQueueData?.data || [];
        const userRole = (userData as any)?.activeRoleId || (userData as any)?.role;
        const isAdmin = userRole === "admin";

        // Filter queue items based on manager role
        // NOTE: Server-side already filters by invoiceProjectName per role.
        // Client-side only applies extra filters for dd_manager if needed.
        if (!isAdmin) {
            const isDDManager = userRole === "dd_manager" || userRole === "dd_assistant_manager" || userRole === "d_d_manager";
            const isQAManager = userRole === "qa_manager";

            if (isDDManager) {
                // D&D Manager sees Minisite AND Listing Page projects
                // Server already filters, but also check invoiceProjectName on client for safety
                queueItems = queueItems.filter((item: any) => {
                    const invName = (item.invoiceProjectName || "").toLowerCase();
                    const name = (item.project?.name || "").toLowerCase();
                    // If no invoice linked, hide from DD manager (their items should have invoices)
                    if (!invName) return false;
                    return invName.includes("minisite") || invName.includes("mini site") ||
                           invName.includes("listing") ||
                           name.includes("minisite") || name.includes("listing");
                });
            } else if (isQAManager) {
                queueItems = queueItems.filter((_item: any) => {
                    return false;
                });
            } else {
                // product_posting_manager: ensure only their department projects show
                queueItems = queueItems.filter((item: any) =>
                    departmentTypeMatchesFamily(item.project?.departmentType, "product_posting"),
                );
            }
        }




        const hasDocs = (item: any) => Array.isArray(item.documents) && item.documents.some((d: any) => d?.documentUrl);
        const statusFor = (item: any) => {
            if (item.bucket === "pending") {
                if (item.currentPhase === "RETURNED_FOR_CHANGE") return "Returned to Sales";
                return item.legacyReadOnly || hasDocs(item) ? "Pending Approval" : "Documents Pending";
            }
            if (item.bucket === "assigned") {
                if (item.isDelay) {
                    const due = item.dueAt ? new Date(item.dueAt).getTime() : NaN;
                    return Number.isFinite(due) && due < Date.now() ? "Overdue" : "Due Soon";
                }
                return "Assigned";
            }
            return "Approved";
        };
        const toRow = (item: any, i: number) => ({
            no: item.project.projectNumber ? `#${item.project.projectNumber}` : `${i + 1}/${item.project.id.slice(0, 4)}`,
            company: item.project.companyName || "N/A",
            createdAt: item.projectCreatedAt || null,
            invoiceNumber: item.invoiceNumber || null,
            invoiceDate: item.invoiceDate || null,
            productQty: item.productQty ?? null,
            linkStats: item.linkStats ?? null,
            salesPerson: item.salesPerson || null,
            assigneeName: item.assigneeName || null,
            dueAt: item.dueAt || null,
            bucket: item.bucket,
            legacyReadOnly: !!item.legacyReadOnly,
            project: item.project.name,
            status: statusFor(item),
            doc: item.documents?.length > 0 ? item.documents[0] : null,
            id: item.project.id,
            taskId: item.taskId,
            time: item.updatedAt ? new Date(item.updatedAt).toLocaleString() : "N/A",
            overtimeRequestedMinutes: item.overtimeRequestedMinutes || 0,
            overtimeApprovedMinutes: item.overtimeApprovedMinutes || 0,
            overtimeReason: item.overtimeReason || "",
        });
        // Most recent first (project creation date, else last activity).
        const sorted = [...queueItems].sort((a: any, b: any) =>
            String(b.sortAt || b.projectCreatedAt || b.updatedAt || "").localeCompare(String(a.sortAt || a.projectCreatedAt || a.updatedAt || "")),
        );
        const waiting = sorted.filter((item: any) => item.bucket === "pending").map(toRow);
        const delay = sorted.filter((item: any) => item.bucket === "assigned" && item.isDelay).map(toRow);
        const approved = sorted.filter((item: any) => item.bucket === "approved").map(toRow);
        const assigned = sorted.filter((item: any) => item.bucket === "assigned").map(toRow);

        return { waiting, delay, approved, assigned };
    }, [managerQueueData, storageSync]);

    // Old DRM PP manager home: one row per executive × (Copy Product, New Product)
    // with daily targets from target_system_daily_targets / defaults (90 / 10 on TD).
    const dynamicDailyActivities = useMemo(() => {
        const teamRows = activitiesData?.data?.rows ?? [];
        const flat: Array<{ name: string; method: string; target: number; done: number; time: number }> = [];
        for (const u of teamRows) {
            if (u.isManager) continue;
            const copy = u.methods?.copy;
            const neu = u.methods?.new;
            const timeM = Number(u.totals?.timeMinutes ?? 0);
            flat.push({
                name: u.name || "Unknown",
                method: "Copy Product",
                target: Number(copy?.target ?? 0),
                done: Number(copy?.done ?? 0),
                time: timeM,
            });
            flat.push({
                name: u.name || "Unknown",
                method: "New Product",
                target: Number(neu?.target ?? 0),
                done: Number(neu?.done ?? 0),
                time: 0,
            });
        }
        return flat;
    }, [activitiesData]);

    const donutChartStats = useMemo(() => {
        return {
            totalProjects: ppProjectStats?.total ?? 0,
            completedProjects: ppProjectStats?.complete ?? 0,
            activeProjects: ppProjectStats?.pending ?? 0,
            onHoldProjects: ppProjectStats?.free ?? 0,
        };
    }, [ppProjectStats]);

    const dynamicImportantStats = useMemo(() => {
        const h = hodImportantStats?.data || {};
        const target = targetsData?.rows?.[0] || {};

        return [
            { label: "Upcoming", value: (h.upcoming || 0).toString(), icon: Calendar, color: "#3b82f6", href: "/pms/approvals" },
            { label: "In Progress", value: (h.inProgress || 0).toString(), icon: Play, color: "#f59e0b", href: "/pms/running-projects" },
            { label: "Completed", value: (h.completed || 0).toString(), icon: CheckCircle2, color: "#10b981", href: "/pms/status" },
            { label: "Delay Projects", value: (h.delayProjects || 0).toString(), icon: AlertCircle, color: "#ef4444", href: "/pms/status" },
            { label: "K Kwa", value: target.kwa || "0", icon: TrendingUp, color: "#64748b", href: "/sales/performance-evaluation" },
            { label: "Target", value: target.priceTarget || "$0", icon: Target, color: "#6366f1", href: "/sales/performance-evaluation" },
            { label: "Leave Application", value: (h.leaveApplication || 0).toString(), icon: Users, color: "#a855f7", href: "/hr/leave-request" },
        ];
    }, [hodImportantStats, targetsData]);

    const dynamicDailyReportRows = useMemo(() => {
        if (!hodDailyReport?.success || !hodDailyReport.data) return [];
        return hodDailyReport.data.map((row: any) => ({
            company: row.company,
            project: row.project,
            status: row.status,
            statusColor: row.status === "Approved" ? "green" : (row.status === "Rejected" ? "red" : "yellow"),
            freeTime: `${row.free} hrs`,
            freeTimeSub: "",
            totalSpent: row.spent,
            projectId: row.projectId,
            id: row.projectId || ""
        }));
    }, [hodDailyReport]);

    const verificationRowsAll = dynamicTableData[activeTab].filter(matchesVerifySearch);
    const showAssigneeCols = activeTab === "assigned" || activeTab === "delay";
    const verificationTotalPages = Math.max(1, Math.ceil(verificationRowsAll.length / VERIFICATION_PAGE_SIZE));
    const safeVerificationPage = Math.min(verificationPage, verificationTotalPages);
    const currentTableRows = verificationRowsAll.slice(
        (safeVerificationPage - 1) * VERIFICATION_PAGE_SIZE,
        safeVerificationPage * VERIFICATION_PAGE_SIZE,
    );

    const linksSummaryFiltered = linksSummary.filter(matchesVerifySearch);
    const linkQaTotalPages = Math.max(1, Math.ceil(linksSummaryFiltered.length / LINKS_QA_PAGE_SIZE));
    const safeLinkQaPage = Math.min(linkQaPage, linkQaTotalPages);
    const pagedLinksSummary = linksSummaryFiltered.slice(
        (safeLinkQaPage - 1) * LINKS_QA_PAGE_SIZE,
        safeLinkQaPage * LINKS_QA_PAGE_SIZE,
    );

    const dotColor = (c: string) => {
        switch (c) {
            case "green": return "#00a65a";
            case "orange": return "#f0a500";
            case "blue": return "#3b82f6";
            case "purple": return "#8b5cf6";
            case "red": return "#ef4444";
            case "yellow": return "#eab308";
            default: return "#999";
        }
    };

    return (
        <div className="flex-1 overflow-x-hidden overflow-y-auto" style={{ fontSize: "12px" }}>
            {/* Modals handled at the top of the component for better DOM positioning */}
            <Dialog open={moveTaskModalOpen} onOpenChange={setMoveTaskModalOpen}>
                <DialogContent className="sm:max-w-[550px] p-0 overflow-hidden border-none bg-white rounded-xl shadow-2xl dark:bg-zinc-900">
                    <div className="flex items-center justify-between px-6 py-4 border-b bg-gray-50/30">
                        <div className="flex items-center gap-3">
                            <DialogTitle className="text-[20px] font-bold text-gray-700 dark:text-zinc-400">Create New Task</DialogTitle>
                            <span className="text-[14px] font-bold text-emerald-500">
                                {(() => {
                                    const now = new Date();
                                    const day = String(now.getDate()).padStart(2, '0');
                                    const month = String(now.getMonth() + 1).padStart(2, '0');
                                    const year = now.getFullYear();
                                    let hours = now.getHours();
                                    const minutes = String(now.getMinutes()).padStart(2, '0');
                                    const ampm = hours >= 12 ? 'AM' : 'PM';
                                    hours = hours % 12;
                                    hours = hours ? hours : 12;
                                    const strHours = String(hours).padStart(2, '0');
                                    return `${day}/${month}/${year} ${strHours}:${minutes} ${ampm}`;
                                })()}
                            </span>
                        </div>
                    </div>
                    <div className="p-8 space-y-6">
                        <div className="grid grid-cols-2 gap-6">
                            <div className="space-y-1.5">
                                <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Company</label>
                                <Input
                                    readOnly
                                    value={selectedProjectForMove?.company || ""}
                                    className="bg-slate-50 border-gray-200 text-gray-600 h-10 text-[13px] pointer-events-none dark:bg-zinc-900 dark:text-zinc-300 dark:border-zinc-800"
                                />
                            </div>
                            <div className="space-y-1.5">
                                <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Project</label>
                                <Input
                                    readOnly
                                    value={selectedProjectForMove?.project || ""}
                                    className="bg-slate-50 border-gray-200 text-gray-600 h-10 text-[13px] pointer-events-none dark:bg-zinc-900 dark:text-zinc-300 dark:border-zinc-800"
                                />
                            </div>
                        </div>

                        <div className="grid grid-cols-2 gap-6">
                            <div className="space-y-1.5">
                                <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Person</label>
                                <RoleGroupedUserSelect
                                    grouped={false}
                                    users={(usersData?.users || []).filter((u: any) => {
                                        const uRole = (u.role || "").toLowerCase();
                                        const rs = (u.roles || []).map((r: any) => String(r).toLowerCase());
                                        return uRole === "posting_executive" ||
                                               uRole === "product_posting_executive" ||
                                               rs.includes("posting_executive") ||
                                               rs.includes("product_posting_executive");
                                    })}
                                    value={taskDetails.assigneeId}
                                    onChange={(v) => setTaskDetails(prev => ({ ...prev, assigneeId: v }))}
                                    getLabel={(u: any) => u.fullName || u.username || ""}
                                    placeholder={isLoadingUsers ? "Loading users..." : usersError ? "Error loading users" : "Choose..."}
                                    className="h-10 border-gray-200 text-[13px] text-gray-700 dark:border-zinc-800 dark:text-zinc-400"
                                />
                            </div>
                            <div className="space-y-1.5">
                                        <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Task</label>
                                        <Select 
                                            value={taskDetails.title} 
                                            onValueChange={(v) => {
                                                const defaultTimes: Record<string, string> = {
                                                    "Post Products": "60",
                                                    "Update Images": "30",
                                                    "Keywords Optimization": "45",
                                                    "Minisite Update": "90"
                                                };
                                                setTaskDetails(prev => ({ 
                                                    ...prev, 
                                                    title: v,
                                                    duration: defaultTimes[v] || "0" 
                                                }));
                                            }}
                                        >
                                            <SelectTrigger className="h-10 border-gray-200 text-[13px] text-gray-700 dark:border-zinc-800 dark:text-zinc-400">
                                                <SelectValue placeholder="Choose..." />
                                            </SelectTrigger>
                                            <SelectContent>
                                                {selectedProjectForMove?.project && !["Post Products", "Update Images", "Keywords Optimization", "Minisite Update"].includes(selectedProjectForMove.project) && (
                                                    <SelectItem value={selectedProjectForMove.project}>
                                                        {selectedProjectForMove.project}
                                                    </SelectItem>
                                                )}
                                                <SelectItem value="Post Products">Post Products</SelectItem>
                                                <SelectItem value="Update Images">Update Images</SelectItem>
                                                <SelectItem value="Keywords Optimization">Keywords Optimization</SelectItem>
                                                <SelectItem value="Minisite Update">Minisite Update</SelectItem>
                                            </SelectContent>
                                        </Select>
                                    </div>
                        </div>

                        <div className="grid grid-cols-3 gap-6">
                            <div className="space-y-1.5">
                                <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Task Time (m)</label>
                                <Input
                                    type="number"
                                    value={taskDetails.duration}
                                    onChange={(e) => setTaskDetails(prev => ({ ...prev, duration: e.target.value }))}
                                    className="border-gray-200 h-10 text-[13px] dark:border-zinc-800"
                                />
                                <p className="text-[11px] font-semibold text-red-600">
                                    {Number(taskDetails.duration) || 0} minute{Number(taskDetails.duration) === 1 ? "" : "s"}
                                    {Number(taskDetails.duration) >= 60 ? ` (${Math.floor(Number(taskDetails.duration) / 60)}h ${Number(taskDetails.duration) % 60}m)` : ""}
                                </p>
                            </div>
                            <div className="space-y-1.5">
                                <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Links</label>
                                <Input
                                    placeholder="Working Links"
                                    value={taskDetails.links}
                                    onChange={(e) => setTaskDetails(prev => ({ ...prev, links: e.target.value }))}
                                    className="border-gray-200 h-10 text-[13px] dark:border-zinc-800"
                                />
                            </div>
                            <div className="space-y-1.5">
                                <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Next Day</label>
                                <Input
                                    type="datetime-local"
                                    onClick={(e) => (e.target as any).showPicker?.()}
                                    onFocus={(e) => (e.target as any).showPicker?.()}
                                    value={taskDetails.dueDate}
                                    onChange={(e) => setTaskDetails(prev => ({ ...prev, dueDate: e.target.value }))}
                                    className="border-gray-200 h-10 text-[13px] cursor-pointer dark:border-zinc-800"
                                />
                            </div>
                        </div>

                        <div className="space-y-1.5">
                            <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Detail</label>
                            <textarea
                                className="w-full border border-gray-200 rounded-md p-3 text-[13px] min-h-[100px] outline-none focus:ring-1 focus:ring-emerald-500 dark:border-zinc-800"
                                placeholder="Add detail"
                                value={taskDetails.detail}
                                onChange={(e) => setTaskDetails(prev => ({ ...prev, detail: e.target.value }))}
                            />
                        </div>

                        <div className="flex items-center justify-end gap-3 pt-6 border-t border-gray-50 dark:border-zinc-800">
                            <Button
                                variant="ghost"
                                className="bg-[#f0f2f5] hover:bg-gray-200 text-gray-900 font-bold h-11 px-8 rounded-lg text-[14px] dark:bg-zinc-900 dark:text-zinc-100"
                                onClick={() => setMoveTaskModalOpen(false)}
                            >
                                Close
                            </Button>
                            <Button
                                className="bg-[#00a65a] hover:bg-[#008d4c] text-white font-bold h-11 px-8 rounded-lg shadow-lg active:scale-95 text-[14px]"
                                onClick={() => {
                                    if (!taskDetails.assigneeId || !taskDetails.title) {
                                        toast({ title: "Please select a person and a task type.", variant: "destructive" });
                                        return;
                                    }
                                    setConfirmAction("task");
                                    setConfirmSaveModalOpen(true);
                                    setMoveTaskModalOpen(false);
                                }}
                                disabled={createTaskMutation.isPending}
                            >
                                {createTaskMutation.isPending ? "Saving..." : "Save"}
                            </Button>
                        </div>
                    </div>
                </DialogContent>
            </Dialog>

            {/* Unified Comprehensive Verification Modal */}
            <Dialog open={verifyDocModalOpen} onOpenChange={setVerifyDocModalOpen}>
                <DialogContent className="max-w-[1100px] max-h-[85vh] p-0 flex flex-col overflow-hidden border-none bg-white rounded-xl shadow-2xl dark:bg-zinc-900">
                    <div className="flex items-center justify-between px-6 py-4 border-b bg-gray-50/30 flex-shrink-0">
                        <DialogTitle className="text-[14px] font-bold text-gray-500 uppercase tracking-[0.05em] dark:text-zinc-400">PROJECTS OVERVIEW & VERIFICATION</DialogTitle>
                    </div>

                    <div className="p-8 pb-10 overflow-y-auto">
                        {selectedDoc && (() => {
                            const displayTime = (() => {
                                const rawTime = selectedDoc?.rawRow?.time || selectedDoc?.time || projectDetails?.createdAt || projectDetails?.project?.createdAt;
                                if (!rawTime || rawTime === "N/A") return "N/A";
                                try {
                                    const d = new Date(rawTime);
                                    if (isNaN(d.getTime())) return rawTime;
                                    return d.toLocaleString("en-GB", {
                                        day: "2-digit",
                                        month: "short",
                                        year: "numeric",
                                        hour: "2-digit",
                                        minute: "2-digit",
                                        hour12: true,
                                    }).replace(",", "");
                                } catch (e) {
                                    return "N/A";
                                }
                            })();

                            return (
                                <div className="grid grid-cols-1 lg:grid-cols-[1.5fr,1fr] gap-12">
                                    {/* Left Side: Details & Form */}
                                    <div className="space-y-6">
                                        <div className="flex items-start justify-between">
                                            <div className="flex items-center gap-5">
                                                <div className="w-14 h-14 bg-gradient-to-br from-blue-400 to-blue-600 rounded-lg flex items-center justify-center shadow-lg shadow-blue-100">
                                                    <div className="relative">
                                                         <Building2 className="w-9 h-9 text-white opacity-20 absolute -top-1 -left-1" />
                                                         <Briefcase className="w-7 h-7 text-white relative z-10" />
                                                    </div>
                                                </div>
                                                <div>
                                                    <h3 className="text-[22px] font-bold text-gray-900 leading-tight tracking-tight dark:text-zinc-100">
                                                        {projectDetails?.project?.companyName || selectedDoc?.rawRow?.company || "N/A"}
                                                    </h3>
                                                    <p className="text-[15px] text-gray-500 font-medium dark:text-zinc-400">
                                                        {selectedDoc?.rawRow?.salesPerson ? `Sales Person: ${selectedDoc.rawRow.salesPerson}` : "Sales Person: N/A"}
                                                    </p>
                                                </div>
                                            </div>
                                            <div className="flex items-start gap-2 pt-1">
                                                <Calendar className="h-5 w-5 text-[#00a65a] dark:text-zinc-400" />
                                                <div className="text-right">
                                                    <p className="text-[13px] font-bold text-gray-700 dark:text-zinc-400">Upload Date</p>
                                                    <p className="text-[12px] text-gray-500 whitespace-nowrap dark:text-zinc-400">
                                                        {displayTime}
                                                    </p>
                                                </div>
                                            </div>
                                        </div>

                                        <div className="space-y-3 pt-2">
                                            <h4 className="text-[14px] font-bold text-gray-800 uppercase dark:text-zinc-100">Project Details :</h4>
                                            <div className="grid gap-2 pl-1">
                                                <DetailRow label="Product_detail_add" value={projectDetails?.id ? String(parseInt(projectDetails.id.split("-")[0], 16) % 100000) : "N/A"} />
                                                <DetailRow label="Company" value={projectDetails?.project?.companyName || selectedDoc?.rawRow?.company || "N/A"} />
                                                <DetailRow label="Sales Person" value={selectedDoc?.rawRow?.salesPerson || "N/A"} />
                                                {selectedDoc?.rawRow?.assigneeName && <DetailRow label="Assigned To" value={selectedDoc.rawRow.assigneeName} />}
                                                <DetailRow label="Package" value={projectDetails?.packageName || "N/A"} />
                                                <DetailRow label="Web_url" value={projectDetails?.minisiteUrl || "N/A"} />
                                                <DetailRow label="Phone" value={projectDetails?.phone || "N/A"} />
                                                <DetailRow label="Mobile" value={projectDetails?.mobile || "N/A"} />
                                                <DetailRow label="Address" value={projectDetails?.address || "N/A"} />
                                                <DetailRow label="Referance_web" value={projectDetails?.reference || "N/A"} />
                                                <DetailRow label="Categories" value={projectDetails?.categories || "N/A"} />
                                                <DetailRow label="Detail" value={projectDetails?.detailNotes || "N/A"} />
                                            </div>
                                        </div>

                                        <div className="flex items-center gap-4 pt-6 border-t border-gray-100 dark:border-zinc-800">
                                            {(!selectedDoc?.rawRow?.bucket || selectedDoc.rawRow.bucket === "pending") && (<>
                                            <Button 
                                                className="bg-[#00a65a] hover:bg-[#008d4c] text-white font-bold h-11 px-10 rounded shadow-md transition-all active:scale-95 text-[14px]"
                                                onClick={() => {
                                                    setConfirmAction("approve");
                                                    setConfirmSaveModalOpen(true);
                                                }}
                                                disabled={verifyDocMutation.isPending}
                                            >
                                                Approve
                                            </Button>
                                            <Button 
                                                className="bg-[#ef4444] hover:bg-[#d32f2f] text-white font-bold h-11 px-10 rounded shadow-md transition-all active:scale-95 text-[14px]"
                                                onClick={() => {
                                                    setRejectionReason("");
                                                    setConfirmAction("reject");
                                                    setConfirmSaveModalOpen(true);
                                                }}
                                                disabled={verifyDocMutation.isPending}
                                            >
                                                Reject
                                            </Button>
                                            </>)}
                                            <Button 
                                                variant="outline"
                                                className="h-11 px-10 rounded text-[14px]"
                                                onClick={() => setVerifyDocModalOpen(false)}
                                            >
                                                {(!selectedDoc?.rawRow?.bucket || selectedDoc.rawRow.bucket === "pending") ? "Cancel" : "Close"}
                                            </Button>
                                        </div>
                                    </div>

                                    {/* Right Side: Attached Files */}
                                    <div className="space-y-6 bg-gray-50/50 dark:bg-zinc-900 p-6 rounded-xl border border-gray-100 h-fit dark:border-zinc-800">
                                        <div className="flex items-center justify-between border-b pb-3">
                                            <h4 className="text-[14px] font-bold text-gray-700 uppercase tracking-wide dark:text-zinc-400">Attached Files</h4>
                                        </div>
                                        <div className="space-y-3">
                                            {(() => {
                                                const fileUrl = selectedDoc.documentUrl || projectDetails?.evidenceUrl || "";
                                                const hasFile = !!fileUrl && fileUrl !== "none" && fileUrl !== "#";
                                                // Files the sales person uploaded in the old DRM (names only; the files stay on the old server).
                                                const legacyFiles: any[] = projectDetails?.legacyFiles || [];
                                                if (!hasFile && legacyFiles.length) {
                                                    return legacyFiles.map((f: any, i: number) => (
                                                        <div key={`legacy-${i}`} className="flex items-center gap-3 p-3 bg-white rounded-xl border border-dashed border-amber-300 dark:bg-zinc-900">
                                                            <div className="w-10 h-10 bg-amber-50 text-amber-600 rounded-lg flex items-center justify-center shrink-0">
                                                                <FileText className="h-5 w-5" />
                                                            </div>
                                                            <div className="min-w-0">
                                                                <p className="text-[13px] font-bold text-gray-800 mb-0 dark:text-zinc-100 truncate max-w-[220px]" title={f.storedName}>{f.name}</p>
                                                                <p className="text-[11px] text-gray-500">Uploaded in old DRM{f.uploadedAt ? ` · ${String(f.uploadedAt).slice(0, 16)}` : ""}</p>
                                                            </div>
                                                        </div>
                                                    ));
                                                }
                                                if (!hasFile) {
                                                    return (
                                                        <div className="flex items-center justify-center p-6 text-[12px] text-gray-400 font-medium border border-dashed border-gray-200 rounded-xl dark:border-zinc-800">
                                                            No file attached
                                                        </div>
                                                    );
                                                }
                                                const fileName = fileUrl.split("/").pop()?.split("?")[0] || "Attached Document";
                                                return (
                                                    <a
                                                        href={fileUrl}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        className="flex items-center justify-between p-3 bg-white rounded-xl border border-gray-100 shadow-sm group hover:border-[#00a65a] transition-all cursor-pointer no-underline dark:bg-zinc-900 dark:border-zinc-800"
                                                    >
                                                        <div className="flex items-center gap-3">
                                                            <div className="w-10 h-10 bg-emerald-50 text-[#00a65a] rounded-lg flex items-center justify-center ring-4 ring-emerald-50/50 dark:bg-zinc-800 dark:text-emerald-400">
                                                                <FileText className="h-5 w-5" />
                                                            </div>
                                                            <div>
                                                                <p className="text-[13px] font-bold text-gray-800 mb-0 dark:text-zinc-100 truncate max-w-[220px]">{fileName}</p>
                                                            </div>
                                                        </div>
                                                        <Download className="h-4 w-4 text-gray-400 group-hover:text-[#00a65a] transition-colors" />
                                                    </a>
                                                );
                                            })()}
                                        </div>
                                        <div className="pt-2 border-t mt-4">
                                            <p className="text-[11px] text-gray-500 font-medium leading-relaxed dark:text-zinc-400">
                                                Please verify all requirements before approving for QA. Ensure the Main Image meets quality standards.
                                            </p>
                                        </div>
                                    </div>
                                </div>
                            );
                        })()}
                    </div>
                </DialogContent>
            </Dialog>

            {/* Step 3: Confirm Save Modal */}
            <Dialog open={confirmSaveModalOpen} onOpenChange={setConfirmSaveModalOpen}>
                <DialogContent className="max-w-[400px] p-0 overflow-hidden border-none bg-white rounded-xl shadow-2xl dark:bg-zinc-900">
                    <div className="p-8 text-center space-y-6">
                        <div className={cn(
                            "w-20 h-20 rounded-full flex items-center justify-center mx-auto ring-8",
                            confirmAction === "reject" 
                                ? "bg-rose-50 ring-rose-50/50" 
                                : "bg-emerald-50 ring-emerald-50/50"
                        )}>
                            {confirmAction === "reject" ? (
                                <AlertCircle className="w-10 h-10 text-[#ef4444] dark:text-zinc-400" />
                            ) : (
                                <CheckCircle2 className="w-10 h-10 text-[#00a65a] dark:text-zinc-400" />
                            )}
                        </div>
                        
                        <div className="space-y-2">
                            <h3 className="text-[20px] font-bold text-gray-800 dark:text-zinc-100">Are you sure?</h3>
                            <p className="text-[14px] text-gray-500 font-medium dark:text-zinc-400">
                                {confirmAction === "task" 
                                    ? "Do you want to save and assign this task to the selected executive?"
                                    : confirmAction === "reject"
                                        ? "Do you want to reject this project requirement? This will return it to pending."
                                        : "Do you want to verify and approve this project requirement? This action cannot be undone."}
                            </p>
                        </div>

                        {confirmAction === "reject" && (
                            <div className="space-y-2 text-left">
                                <label className="text-[12px] font-bold text-gray-700 dark:text-zinc-300">Rejection Reason</label>
                                <textarea
                                    className="w-full border border-gray-200 rounded-md p-3 text-[13px] min-h-[80px] outline-none focus:ring-1 focus:ring-rose-500 dark:border-zinc-800"
                                    placeholder="Explain why the project is being rejected..."
                                    value={rejectionReason}
                                    onChange={(e) => setRejectionReason(e.target.value)}
                                />
                            </div>
                        )}

                        <div className="flex items-center justify-center gap-4 pt-2">
                            <Button 
                                variant="ghost"
                                className="bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold h-11 px-8 rounded-xl text-[14px] flex-1 dark:bg-zinc-900 dark:text-zinc-400"
                                onClick={() => {
                                    setConfirmSaveModalOpen(false);
                                    if (confirmAction === "task") {
                                        setMoveTaskModalOpen(true);
                                    }
                                    setConfirmAction(null);
                                }}
                            >
                                No
                            </Button>
                            <Button 
                                className={cn(
                                    "text-white font-bold h-11 px-8 rounded-xl shadow-lg flex-1 text-[14px]",
                                    confirmAction === "reject"
                                        ? "bg-[#ef4444] hover:bg-[#d32f2f] shadow-rose-100"
                                        : "bg-[#00a65a] hover:bg-[#008d4c] shadow-emerald-100"
                                )}
                                onClick={() => {
                                    if (confirmAction === "task") {
                                        createTaskMutation.mutate({
                                            projectId: selectedProjectForMove.id,
                                            assigneeId: taskDetails.assigneeId,
                                            title: taskDetails.title,
                                            description: taskDetails.detail,
                                            links: taskDetails.links,
                                            dueDate: taskDetails.dueDate,
                                            assignedDurationMinutes: Number(taskDetails.duration) || 0,
                                        });
                                    } else if (confirmAction === "reject") {
                                        if (!rejectionReason.trim()) {
                                            toast({ title: "Please enter a rejection reason.", variant: "destructive" });
                                            return;
                                        }
                                        verifyDocMutation.mutate({ 
                                            id: selectedDoc.id, 
                                            action: 'REJECT', 
                                            reason: rejectionReason 
                                        });
                                    } else {
                                        verifyDocMutation.mutate({ 
                                            id: selectedDoc.id, 
                                            action: 'APPROVE', 
                                            reason: 'Approved' 
                                        });
                                    }
                                    setConfirmSaveModalOpen(false);
                                    setVerifyDocModalOpen(false);
                                    setConfirmAction(null);
                                }}
                                disabled={verifyDocMutation.isPending || createTaskMutation.isPending}
                            >
                                {verifyDocMutation.isPending || createTaskMutation.isPending ? "Processing..." : "Yes"}
                            </Button>
                        </div>
                    </div>
                </DialogContent>
            </Dialog>

            {/* Overtime Approval Modal */}
            <Dialog open={overtimeApprovalModalOpen} onOpenChange={setOvertimeApprovalModalOpen}>
                <DialogContent className="max-w-[420px] p-0 overflow-hidden border-none bg-white rounded-xl shadow-2xl dark:bg-zinc-900">
                    <div className="flex items-center justify-between px-6 py-4 border-b bg-gray-50/30">
                        <DialogTitle className="text-[16px] font-bold text-gray-700 flex items-center gap-2 dark:text-zinc-400">
                            <Clock className="w-4 h-4 text-amber-500" /> Approve Overtime
                        </DialogTitle>
                    </div>
                    <div className="p-6 space-y-4">
                        <div className="text-[13px] text-gray-600 dark:text-zinc-300 space-y-1">
                            <p><span className="font-semibold">Project:</span> {selectedOvertimeRow?.project || "N/A"}</p>
                            <p><span className="font-semibold">Company:</span> {selectedOvertimeRow?.company || "N/A"}</p>
                            <p><span className="font-semibold">Requested:</span> {selectedOvertimeRow?.overtimeRequestedMinutes || 0} minutes</p>
                            {selectedOvertimeRow?.overtimeReason && (
                                <p><span className="font-semibold">Reason:</span> {selectedOvertimeRow.overtimeReason}</p>
                            )}
                        </div>
                        <div className="space-y-1.5">
                            <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Approved Minutes</label>
                            <Input
                                type="number"
                                min="0"
                                value={approvedMinutesInput}
                                onChange={(e) => setApprovedMinutesInput(e.target.value)}
                                className="h-10 text-[13px]"
                            />
                        </div>
                        <div className="flex items-center justify-end gap-3 pt-2">
                            <Button
                                variant="ghost"
                                className="bg-[#f0f2f5] hover:bg-gray-200 text-gray-900 font-bold h-10 px-6 rounded-lg text-[13px] dark:bg-zinc-900 dark:text-zinc-100"
                                onClick={() => setOvertimeApprovalModalOpen(false)}
                            >
                                Cancel
                            </Button>
                            <Button
                                className="bg-amber-500 hover:bg-amber-600 text-white font-bold h-10 px-6 rounded-lg shadow-md active:scale-95 text-[13px]"
                                disabled={approveOvertimeMutation.isPending || !selectedOvertimeRow?.taskId}
                                onClick={() => {
                                    const minutes = Number(approvedMinutesInput);
                                    if (Number.isNaN(minutes) || minutes < 0) {
                                        alert("Please enter a valid number of minutes.");
                                        return;
                                    }
                                    approveOvertimeMutation.mutate({ taskId: selectedOvertimeRow.taskId, approvedMinutes: minutes });
                                }}
                            >
                                {approveOvertimeMutation.isPending ? "Saving..." : "Approve"}
                            </Button>
                        </div>
                    </div>
                </DialogContent>
            </Dialog>

            <div className="product-posting-dashboard wide-page p-4 sm:p-6 space-y-6">
                <Breadcrumb
                    items={
                        isExecutiveView
                            ? [{ label: "DASHBOARD" }, { label: "POSTING EXECUTIVE" }]
                            : [{ label: "DASHBOARD" }, { label: "PRODUCT POSTING MANAGER" }]
                    }
                />

                {isExecutiveView ? (
                    <ProductPostingExecutiveWidget />
                ) : (
                    /* Two-column layout (Original Design) */
                    <div className="grid gap-2 lg:grid-cols-[2fr,1fr] min-w-0" style={{ maxWidth: "100%" }}>
                        {/* ── LEFT COLUMN ── */}
                        <div className="space-y-3 min-w-0 overflow-hidden">
                            {/* Stat Cards - Top row */}
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                {isLoadingPmsStats ? (
                                    Array.from({ length: 4 }).map((_, i) => (
                                        <Card key={i} className="shadow-sm">
                                            <CardContent className="p-3">
                                                <Skeleton className="h-4 w-20 mb-3 mt-1" />
                                                <Skeleton className="h-5 w-12 mb-3" />
                                                <Skeleton className="h-3 w-16" />
                                            </CardContent>
                                        </Card>
                                    ))
                                ) : (
                                    dynamicStatCards.map((card) => (
                                        <Card key={card.label} className="shadow-sm hover:shadow-md transition-shadow">
                                        <CardContent className="p-3">
                                            <p style={{ fontSize: "12px", fontWeight: 500 }} className="text-muted-foreground uppercase tracking-wide">
                                                {card.label}
                                            </p>
                                            <div className="flex items-center justify-between mt-1">
                                                <p style={{ fontSize: "14px", fontWeight: 700 }} className="text-foreground leading-tight">
                                                    {card.value}
                                                </p>
                                                <div className="flex items-center gap-1">
                                                    <TrendingUp style={{ width: "14px", height: "14px", color: card.color }} />
                                                    <span style={{ fontSize: "11px", color: card.color, fontWeight: 600 }}>
                                                        {card.trend}
                                                    </span>
                                                </div>
                                            </div>
                                            <div className="flex items-center gap-1 mt-1">
                                                {card.label === "Verification" ? (
                                                    <>
                                                        <span style={{ fontSize: "11px" }} className="text-muted-foreground">🔒 {card.subValue}</span>
                                                        <span style={{ fontSize: "11px", color: card.color, marginLeft: "4px" }}>+{card.trend}</span>
                                                    </>
                                                ) : card.label === "Tasks" ? (
                                                    <>
                                                        <CheckCircle2 style={{ width: "12px", height: "12px", color: card.color }} />
                                                        <span style={{ fontSize: "11px" }} className="text-muted-foreground">{card.subValue}</span>
                                                        <span style={{ fontSize: "11px", color: card.color, marginLeft: "4px" }}>{card.trend}</span>
                                                    </>
                                                ) : (
                                                    <>
                                                        <CheckCircle2 style={{ width: "12px", height: "12px", color: "#999" }} />
                                                        <span style={{ fontSize: "11px" }} className="text-muted-foreground">{card.subValue}</span>
                                                    </>
                                                )}
                                            </div>
                                        </CardContent>
                                    </Card>
                                    ))
                                )}
                            </div>

                            {/* Verification & Assign Project */}
                            <Card>
                                <CardHeader className="flex flex-col items-start gap-3 p-3">
                                    <CardTitle style={{ fontSize: "14px", fontWeight: 600 }}>
                                        Verification &amp; Assign Project
                                    </CardTitle>
                                    <div className="flex flex-wrap items-center gap-2">
                                        {(["waiting", "approved"] as TabType[]).map(
                                            (tab) => (
                                                <Button
                                                    key={tab}
                                                    size="sm"
                                                    className={cn(
                                                        "h-7 px-3",
                                                        verifyPanel === "projects" && activeTab === tab
                                                            ? "bg-[#00a65a] text-white hover:bg-[#00a65a]/90"
                                                            : "bg-transparent border text-foreground hover:bg-muted"
                                                    )}
                                                    style={{ fontSize: "12px" }}
                                                    variant={verifyPanel === "projects" && activeTab === tab ? "default" : "outline"}
                                                    onClick={() => { setVerifyPanel("projects"); setActiveTab(tab); }}
                                                >
                                                    {VERIFICATION_TAB_LABELS[tab]} ({dynamicTableData[tab].length})
                                                </Button>
                                            )
                                        )}
                                        {([
                                            { key: "pending" as const, label: "Links for QA (Today)" },
                                            { key: "rejected" as const, label: "Rejected Links" },
                                            { key: "approved" as const, label: "Approved Links" },
                                        ]).map((t) => (
                                            <Button
                                                key={t.key}
                                                size="sm"
                                                className={cn(
                                                    "h-7 px-3",
                                                    verifyPanel === "links" && linkQaTab === t.key
                                                        ? "bg-[#00a65a] text-white hover:bg-[#00a65a]/90"
                                                        : "bg-transparent border text-foreground hover:bg-muted"
                                                )}
                                                style={{ fontSize: "12px" }}
                                                variant={verifyPanel === "links" && linkQaTab === t.key ? "default" : "outline"}
                                                onClick={() => { setVerifyPanel("links"); setLinkQaTab(t.key); }}
                                            >
                                                {t.label}{linkTabCounts[t.key] != null ? ` (${linkTabCounts[t.key]})` : ""}
                                            </Button>
                                        ))}
                                        {(["delay", "assigned"] as TabType[]).map(
                                            (tab) => (
                                                <Button
                                                    key={tab}
                                                    size="sm"
                                                    className={cn(
                                                        "h-7 px-3",
                                                        verifyPanel === "projects" && activeTab === tab
                                                            ? "bg-[#00a65a] text-white hover:bg-[#00a65a]/90"
                                                            : "bg-transparent border text-foreground hover:bg-muted"
                                                    )}
                                                    style={{ fontSize: "12px" }}
                                                    variant={verifyPanel === "projects" && activeTab === tab ? "default" : "outline"}
                                                    onClick={() => { setVerifyPanel("projects"); setActiveTab(tab); }}
                                                >
                                                    {VERIFICATION_TAB_LABELS[tab]} ({dynamicTableData[tab].length})
                                                </Button>
                                            )
                                        )}
                                        <Button
                                            size="sm"
                                            className={cn(
                                                "h-7 px-3",
                                                verifyPanel === "changing"
                                                    ? "bg-[#00a65a] text-white hover:bg-[#00a65a]/90"
                                                    : "bg-transparent border text-foreground hover:bg-muted"
                                            )}
                                            style={{ fontSize: "12px" }}
                                            variant={verifyPanel === "changing" ? "default" : "outline"}
                                            onClick={() => setVerifyPanel("changing")}
                                        >
                                            QA Changing ({qaChangingTotal})
                                        </Button>
                                    </div>
                                    <Input
                                        value={verifySearch}
                                        onChange={(e) => { setVerifySearch(e.target.value); setVerificationPage(1); setLinkQaPage(1); }}
                                        placeholder="Search company, project, tasker, invoice..."
                                        className="h-8 w-full max-w-[340px]"
                                        style={{ fontSize: "12px" }}
                                    />
                                </CardHeader>
                                {verifyPanel === "changing" ? (
                                <CardContent className="overflow-x-auto px-3 pb-3 pt-0">
                                    {isLoadingQaChanging ? (
                                        <div className="space-y-2 py-2">
                                            {Array.from({ length: 5 }).map((_, i) => (
                                                <Skeleton key={i} className="h-8 w-full" />
                                            ))}
                                        </div>
                                    ) : (
                                    <table className="w-full" style={{ fontSize: "12px" }}>
                                        <thead>
                                            <tr className="bg-muted/50">
                                                <th className="px-3 py-2 text-left font-semibold">Sr No</th>
                                                <th className="px-3 py-2 text-left font-semibold">Company</th>
                                                <th className="px-3 py-2 text-left font-semibold">Project</th>
                                                <th className="px-3 py-2 text-left font-semibold">Tasker</th>
                                                <th className="px-3 py-2 text-left font-semibold">Rejected</th>
                                                <th className="px-3 py-2 text-left font-semibold">QA Comment</th>
                                                <th className="px-3 py-2 text-left font-semibold">Image</th>
                                                <th className="px-3 py-2 text-left font-semibold">Status</th>
                                                <th className="px-3 py-2 text-left font-semibold">Date</th>
                                                <th className="px-3 py-2 text-left font-semibold">Action</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {qaChangingRows.length === 0 ? (
                                                <tr>
                                                    <td colSpan={10} className="px-3 py-6 text-center text-muted-foreground">
                                                        No QA changing projects.
                                                    </td>
                                                </tr>
                                            ) : (
                                                qaChangingRows.map((r: any, i: number) => {
                                                    const rejected: any[] = Array.isArray(r.rejectedLinks) ? r.rejectedLinks : [];
                                                    const comment = String(rejected[0]?.comment || "");
                                                    const image = rejected.find((x) => x?.imageUrl)?.imageUrl || null;
                                                    const withExec = !r.isLegacy && (r.taskStatus === "ToDo" || r.taskStatus === "InProgress");
                                                    return (
                                                    <tr key={r.taskId || i} className="border-b">
                                                        <td className="px-3 py-2">{i + 1}</td>
                                                        <td className="px-3 py-2 font-semibold">{r.companyName || "-"}</td>
                                                        <td className="px-3 py-2">{r.projectName || "-"}</td>
                                                        <td className="px-3 py-2">{r.assigneeName || "-"}</td>
                                                        <td className="px-3 py-2 font-semibold text-red-600 whitespace-nowrap">{r.isLegacy ? "—" : `${r.rejectedQty} / ${r.totalLinks}`}</td>
                                                        <td className="px-3 py-2">
                                                            {comment ? (
                                                                <button
                                                                    type="button"
                                                                    className="text-left text-red-600 underline decoration-dotted"
                                                                    title="View full comment"
                                                                    onClick={() => setQaChangingDetail(r)}
                                                                >
                                                                    {comment.length > 10 ? `${comment.slice(0, 10)}…` : comment}
                                                                </button>
                                                            ) : "-"}
                                                        </td>
                                                        <td className="px-3 py-2">
                                                            {image ? (
                                                                <button type="button" onClick={() => setQaChangingDetail(r)} title="View image">
                                                                    <img src={image} alt="QA proof" className="h-9 w-9 rounded border object-cover" />
                                                                </button>
                                                            ) : "-"}
                                                        </td>
                                                        <td className="px-3 py-2">
                                                            <span className={`rounded px-2 py-0.5 ${withExec ? "bg-blue-100 text-blue-700" : "bg-amber-100 text-amber-700"}`}>
                                                                {withExec ? "With Executive" : "QA Changing"}
                                                            </span>
                                                            {r.isLegacy ? <div className="mt-1 text-[10px] text-slate-500">Old DRM</div> : null}
                                                        </td>
                                                        <td className="px-3 py-2 whitespace-nowrap">
                                                            {r.changedAt ? new Date(r.changedAt).toLocaleDateString("en-GB") : "-"}
                                                        </td>
                                                        <td className="px-3 py-2">
                                                            {r.isLegacy ? (
                                                                <span className="text-[11px] text-slate-500" title="Old DRM project — view only">View only</span>
                                                            ) : (
                                                            <div className="flex flex-col gap-1">
                                                                <Button
                                                                    size="sm"
                                                                    variant="outline"
                                                                    className="h-7 px-2 text-[11px]"
                                                                    disabled={withExec || reassignExecMutation.isPending}
                                                                    onClick={() => reassignExecMutation.mutate(String(r.taskId))}
                                                                >
                                                                    Reassign to Executive
                                                                </Button>
                                                                <Button
                                                                    size="sm"
                                                                    className="h-7 px-2 text-[11px] bg-[#00a65a] text-white hover:bg-[#00a65a]/90"
                                                                    disabled={resubmitQaMutation.isPending}
                                                                    onClick={() => resubmitQaMutation.mutate(String(r.taskId))}
                                                                >
                                                                    Submit to QA
                                                                </Button>
                                                            </div>
                                                            )}
                                                        </td>
                                                    </tr>
                                                    );
                                                })
                                            )}
                                        </tbody>
                                    </table>
                                    )}
                                    <Dialog open={!!qaChangingDetail} onOpenChange={(o) => { if (!o) setQaChangingDetail(null); }}>
                                        <DialogContent className="sm:max-w-[720px] max-h-[85vh] overflow-y-auto">
                                            <DialogHeader>
                                                <DialogTitle>
                                                    QA Rejected Links — {qaChangingDetail?.companyName || ""}
                                                </DialogTitle>
                                            </DialogHeader>
                                            <div className="space-y-3 text-sm">
                                                {(Array.isArray(qaChangingDetail?.rejectedLinks) ? qaChangingDetail.rejectedLinks : []).map((l: any, idx: number) => (
                                                    <div key={l.id || idx} className="rounded border p-3 space-y-2">
                                                        <div className="text-xs text-muted-foreground">
                                                            {idx + 1}. {l.reviewedAt ? new Date(l.reviewedAt).toLocaleString("en-GB") : ""}
                                                        </div>
                                                        {l.link ? (
                                                            <a href={l.link} target="_blank" rel="noreferrer" className="block break-all text-blue-600 underline">
                                                                {l.link}
                                                            </a>
                                                        ) : null}
                                                        <div className="whitespace-pre-wrap text-red-600">
                                                            <span className="font-semibold text-foreground">QA Comment: </span>
                                                            {l.comment || "-"}
                                                        </div>
                                                        {l.imageUrl ? (
                                                            <a href={l.imageUrl} target="_blank" rel="noreferrer">
                                                                <img src={l.imageUrl} alt="QA proof" className="max-h-[360px] w-auto rounded border" />
                                                            </a>
                                                        ) : null}
                                                        {Array.isArray(l.history) && l.history.length > 0 ? (
                                                            <div className="mt-2 rounded bg-muted/40 p-2">
                                                                <div className="mb-1 text-xs font-semibold">QA History</div>
                                                                <div className="space-y-2">
                                                                    {l.history.map((h: any, hi: number) => (
                                                                        <div key={hi} className="border-l-2 border-slate-300 pl-2 text-xs">
                                                                            <div className="text-muted-foreground">
                                                                                <span className={
                                                                                    h.action === "rejected" ? "font-semibold text-red-600"
                                                                                        : h.action === "approved" ? "font-semibold text-emerald-600"
                                                                                            : "font-semibold text-blue-600"
                                                                                }>
                                                                                    {String(h.action || "").toUpperCase()}
                                                                                </span>
                                                                                {h.by ? ` · ${h.by}` : ""}
                                                                                {h.at ? ` · ${new Date(h.at).toLocaleString("en-GB")}` : ""}
                                                                            </div>
                                                                            {h.comment ? <div className="whitespace-pre-wrap">{h.comment}</div> : null}
                                                                            {h.imageUrl ? (
                                                                                <a href={h.imageUrl} target="_blank" rel="noreferrer">
                                                                                    <img src={h.imageUrl} alt="QA proof" className="mt-1 h-16 w-auto rounded border" />
                                                                                </a>
                                                                            ) : null}
                                                                        </div>
                                                                    ))}
                                                                </div>
                                                            </div>
                                                        ) : null}
                                                    </div>
                                                ))}
                                            </div>
                                        </DialogContent>
                                    </Dialog>
                                </CardContent>
                                ) : verifyPanel === "projects" ? (
                                <CardContent className="overflow-x-auto px-3 pb-3 pt-0">
                                    <table className="w-full" style={{ fontSize: "12px" }}>
                                        <thead>
                                            <tr className="bg-muted/50">
                                                <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Sr No</th>
                                                <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>No#</th>
                                                <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Company</th>
                                                <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Project</th>
                                                <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Created</th>
                                                <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Invoice #</th>
                                                <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Qty</th>
                                                {showAssigneeCols && <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Assigned To</th>}
                                                {showAssigneeCols && <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Due Date</th>}
                                                {showAssigneeCols && <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>QA Links</th>}
                                                <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Status</th>
                                                <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Action</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {isLoadingManagerQueue ? (
                                                Array.from({ length: 4 }).map((_, idx) => (
                                                    <tr key={`skel-${idx}`}>
                                                        <td className="px-3 py-3"><Skeleton className="h-4 w-6" /></td>
                                                        <td className="px-3 py-3"><Skeleton className="h-4 w-12" /></td>
                                                        <td className="px-3 py-3"><Skeleton className="h-4 w-32" /></td>
                                                        <td className="px-3 py-3"><Skeleton className="h-4 w-24" /></td>
                                                        <td className="px-3 py-3"><Skeleton className="h-4 w-16" /></td>
                                                        <td className="px-3 py-3"><Skeleton className="h-4 w-12" /></td>
                                                        <td className="px-3 py-3"><Skeleton className="h-4 w-8" /></td>
                                                        {showAssigneeCols && <td className="px-3 py-3"><Skeleton className="h-4 w-20" /></td>}
                                                        {showAssigneeCols && <td className="px-3 py-3"><Skeleton className="h-4 w-16" /></td>}
                                                        {showAssigneeCols && <td className="px-3 py-3"><Skeleton className="h-4 w-24" /></td>}
                                                        <td className="px-3 py-3"><Skeleton className="h-5 w-20" /></td>
                                                        <td className="px-3 py-3"><Skeleton className="h-6 w-6 rounded-full" /></td>
                                                    </tr>
                                                ))
                                            ) : currentTableRows.length === 0 ? (
                                                <tr>
                                                    <td
                                                        colSpan={showAssigneeCols ? 12 : 9}
                                                        className="px-3 py-4 text-center text-muted-foreground"
                                                        style={{ fontSize: "12px" }}
                                                    >
                                                        No records found.
                                                    </td>
                                                </tr>
                                            ) : (
                                                currentTableRows.map((row: any, rowIdx: number) => (
                                                    <tr
                                                        key={`${row.id}-${rowIdx}`}
                                                        className="last:border-0 hover:bg-muted/40 transition-colors"
                                                    >
                                                        <td className="px-3 py-2 font-semibold" style={{ fontSize: "12px" }}>
                                                            {(safeVerificationPage - 1) * VERIFICATION_PAGE_SIZE + rowIdx + 1}
                                                        </td>
                                                        <td className="px-3 py-2 text-muted-foreground" style={{ fontSize: "12px" }}>
                                                            {row.no}
                                                        </td>
                                                        <td className="px-3 py-2" style={{ fontSize: "12px" }}>
                                                            <div className="font-semibold">{row.company}</div>
                                                            {row.salesPerson && <div className="text-[11px] text-muted-foreground">Sales: {row.salesPerson}</div>}
                                                        </td>
                                                        <td className="px-3 py-2" style={{ fontSize: "12px" }}>{row.project}</td>
                                                        <td className="px-3 py-2 text-muted-foreground whitespace-nowrap" style={{ fontSize: "12px" }}>{row.createdAt ? new Date(row.createdAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : "—"}</td>
                                                        <td className="px-3 py-2 whitespace-nowrap" style={{ fontSize: "12px" }} title={row.invoiceDate ? `Invoice date: ${String(row.invoiceDate).slice(0, 10)}` : undefined}>{row.invoiceNumber ? `#${row.invoiceNumber}` : "—"}</td>
                                                        <td className="px-3 py-2 font-semibold" style={{ fontSize: "12px" }}>{row.productQty != null ? row.productQty : "—"}</td>
                                                        {showAssigneeCols && <td className="px-3 py-2" style={{ fontSize: "12px" }}>{row.assigneeName || "—"}</td>}
                                                        {showAssigneeCols && <td className={cn("px-3 py-2 whitespace-nowrap", row.status === "Overdue" ? "text-red-600 font-semibold" : row.status === "Due Soon" ? "text-amber-600 font-semibold" : "text-muted-foreground")} style={{ fontSize: "12px" }}>{row.dueAt ? new Date(row.dueAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : "—"}</td>}
                                                        {showAssigneeCols && (
                                                            <td className="px-3 py-2 whitespace-nowrap" style={{ fontSize: "11px" }}>
                                                                {row.linkStats ? (
                                                                    <div className="flex flex-col gap-0.5">
                                                                        <span className="text-slate-600 dark:text-zinc-400">Total: <b>{row.linkStats.total}</b></span>
                                                                        <span className="text-blue-600">Sent to QA: <b>{row.linkStats.sent}</b></span>
                                                                        <span className="text-emerald-600">Approved: <b>{row.linkStats.approved}</b></span>
                                                                        <span className="text-red-600">Rejected: <b>{row.linkStats.rejected}</b></span>
                                                                    </div>
                                                                ) : "—"}
                                                            </td>
                                                        )}
                                                        <td className="px-3 py-2">
                                                            <Badge 
                                                                className={cn(
                                                                    "font-semibold",
                                                                    row.status === "Overdue"
                                                                        ? "bg-red-100 text-red-700 border-red-200 hover:bg-red-100"
                                                                        : (row.status === "Documents Pending" || row.status === "Pending Approval" || row.status === "Due Soon" || row.status === "Returned to Sales")
                                                                        ? "bg-amber-100 text-amber-700 border-amber-200 hover:bg-amber-100"
                                                                        : row.status === "Assigned"
                                                                        ? "bg-blue-100 text-blue-700 border-blue-200 hover:bg-blue-100"
                                                                        : "bg-green-100 text-green-700 border-green-200 hover:bg-green-100"
                                                                )} 
                                                                style={{ fontSize: "11px" }}
                                                            >
                                                                {row.status}
                                                            </Badge>
                                                        </td>
                                                        <td className="px-3 py-2">
                                                            <Button
                                                                variant="ghost"
                                                                size="icon"
                                                                className="h-8 w-8 rounded-full hover:bg-green-50 p-0"
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    if (activeTab === "approved") {
                                                                        setSelectedProjectForMove({
                                                                            id: row.id,
                                                                            company: row.company,
                                                                            project: row.project
                                                                        });
                                                                        setTaskDetails({
                                                                            assigneeId: "",
                                                                            title: row.project,
                                                                            duration: "0",
                                                                            links: "",
                                                                            dueDate: "",
                                                                            detail: ""
                                                                        });
                                                                        setMoveTaskModalOpen(true);
                                                                    } else {
                                                                        {/* row.doc (when present) only carries {id, documentUrl} —
                                                                            the document's own id, not the project's — so it never
                                                                            had projectId at all, which silently disabled the
                                                                            project-details query below (enabled: !!selectedDoc?.projectId)
                                                                            and left every field in "Projects Overview & Verification"
                                                                            blank/N-A even when real project_details data existed. */}
                                                                        setSelectedDoc(row.doc ? { ...row.doc, projectId: row.id, rawRow: row } : {
                                                                            id: row.id,
                                                                            projectId: row.id,
                                                                            projectName: row.project,
                                                                            documentUrl: "",
                                                                            rawRow: row
                                                                        });
                                                                        setVerifyDocModalOpen(true);
                                                                    }
                                                                }}
                                            >
                                                                <CheckCircle2 className={cn(
                                                                    "w-5 h-5 transition-colors",
                                                                    (activeTab === "approved" || row.doc) ? "text-[#00a65a]" : "text-gray-500 dark:text-slate-400"
                                                                )} />
                                                            </Button>
                                                            {activeTab === "delay" && row.overtimeRequestedMinutes > (row.overtimeApprovedMinutes || 0) && (
                                                                <Button
                                                                    variant="ghost"
                                                                    size="icon"
                                                                    className="h-8 w-8 rounded-full hover:bg-amber-50 p-0"
                                                                    title={`Approve overtime (requested ${row.overtimeRequestedMinutes}m)`}
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        setSelectedOvertimeRow(row);
                                                                        setApprovedMinutesInput(String(row.overtimeRequestedMinutes));
                                                                        setOvertimeApprovalModalOpen(true);
                                                                    }}
                                                                >
                                                                    <Clock className="w-5 h-5 text-amber-500" />
                                                                </Button>
                                                            )}
                                                        </td>
                                                    </tr>
                                                ))
                                            )}
                                        </tbody>
                                    </table>
                                    <TableListPagination
                                        page={safeVerificationPage}
                                        pageSize={VERIFICATION_PAGE_SIZE}
                                        total={verificationRowsAll.length}
                                        onPageChange={setVerificationPage}
                                    />
                                </CardContent>
                                ) : (
                                <CardContent className="overflow-x-auto px-3 pb-3 pt-0">
                                    <table className="w-full" style={{ fontSize: "12px" }}>
                                        <thead>
                                            <tr className="bg-muted/50">
                                                <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Sr No</th>
                                                <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Company</th>
                                                <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Project</th>
                                                <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Tasker</th>
                                                {linkQaTab === "pending" ? (
                                                    <>
                                                        <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Pending Qty</th>
                                                        <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Status (Approved / Unsent)</th>
                                                    </>
                                                ) : linkQaTab === "approved" ? (
                                                    <>
                                                        <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Approved Qty</th>
                                                        <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Last Approved</th>
                                                    </>
                                                ) : (
                                                    <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Rejected Qty</th>
                                                )}
                                                <th className="px-3 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Action</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {isLoadingLinksSummary ? (
                                                Array.from({ length: 4 }).map((_, idx) => (
                                                    <tr key={`lskel-${idx}`}><td colSpan={7} className="px-3 py-2"><Skeleton className="h-5 w-full" /></td></tr>
                                                ))
                                            ) : linksSummary.length === 0 ? (
                                                <tr><td colSpan={7} className="px-3 py-4 text-center text-muted-foreground" style={{ fontSize: "12px" }}>
                                                    {linkQaTab === "pending" ? "No links waiting to be sent to QA." : linkQaTab === "approved" ? "No approved links." : "No rejected links."}
                                                </td></tr>
                                            ) : (
                                                pagedLinksSummary.map((row: any, linkIdx: number) => (
                                                    <tr key={row.taskId || `${row.companyName}-${row.taskerName}`} className="last:border-0 hover:bg-muted/40 transition-colors">
                                                        <td className="px-3 py-2 font-semibold" style={{ fontSize: "12px" }}>{(safeLinkQaPage - 1) * LINKS_QA_PAGE_SIZE + linkIdx + 1}</td>
                                                        <td className="px-3 py-2 font-semibold" style={{ fontSize: "12px" }}>{row.companyName}</td>
                                                        <td className="px-3 py-2" style={{ fontSize: "12px" }}>{row.projectName}</td>
                                                        <td className="px-3 py-2" style={{ fontSize: "12px" }}>{row.taskerName}</td>
                                                        {linkQaTab === "pending" ? (
                                                            <>
                                                                <td className="px-3 py-2" style={{ fontSize: "12px" }}>{row.requiredQty || "-"}</td>
                                                                <td className="px-3 py-2">
                                                                    <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100 mr-1.5" style={{ fontSize: "11px" }}>
                                                                        {row.approvedQty} Approved
                                                                    </Badge>
                                                                    <Badge className="bg-amber-100 text-amber-700 hover:bg-amber-100" style={{ fontSize: "11px" }}>
                                                                        {row.unsentQty} Unsent
                                                                    </Badge>
                                                                </td>
                                                            </>
                                                        ) : linkQaTab === "approved" ? (
                                                            <>
                                                                <td className="px-3 py-2 font-bold text-emerald-600" style={{ fontSize: "12px" }}>{row.approvedQty}</td>
                                                                <td className="px-3 py-2 whitespace-nowrap" style={{ fontSize: "12px" }}>{fmtLinkDate(row.lastApprovedAt)}</td>
                                                            </>
                                                        ) : (
                                                            <td className="px-3 py-2 font-bold text-rose-600" style={{ fontSize: "12px" }}>{row.rejectedQty}</td>
                                                        )}
                                                        <td className="px-3 py-2">
                                                            <Button
                                                                size="sm"
                                                                className="h-7 px-3 bg-[#00a65a] hover:bg-[#00a65a]/90 text-white"
                                                                style={{ fontSize: "11px" }}
                                                                onClick={() => openLinksModal(row, linkQaTab === "pending" ? "qa" : linkQaTab === "approved" ? "approved" : "reject")}
                                                            >
                                                                {linkQaTab === "pending" ? "View Links" : linkQaTab === "approved" ? "View Approved Links" : "View Rejected Links"}
                                                            </Button>
                                                        </td>
                                                    </tr>
                                                ))
                                            )}
                                        </tbody>
                                    </table>
                                    <TableListPagination
                                        page={safeLinkQaPage}
                                        pageSize={LINKS_QA_PAGE_SIZE}
                                        total={linksSummary.length}
                                        onPageChange={setLinkQaPage}
                                    />
                                </CardContent>
                                )}
                            </Card>

                            {/* Team Daily / Yesterday / Weekly / Live report (old DRM monthlyComFiilterddPP, dep 9) */}
                            <DdTeamDailyReport dep="9" periods={PP_TEAM_REPORT_PERIODS} />

                            {/* View Links / View Rejected Links modal — shows every submitted
                                link for the chosen (project, tasker), with a checkbox to select
                                unsent ones to send to QA (qa mode), or an editable field +
                                Resubmit per rejected link (reject mode). */}
                            <Dialog open={!!linksModalTask} onOpenChange={(o) => !o && setLinksModalTask(null)}>
                                <DialogContent className="max-w-2xl">
                                    <DialogHeader>
                                        <DialogTitle>Links — {linksModalTask?.companyName} / {linksModalTask?.projectName} / {linksModalTask?.taskerName}</DialogTitle>
                                    </DialogHeader>
                                    <div className="max-h-[60vh] overflow-y-auto">
                                        {linksModalTask?.mode === "qa" && selectedLinkIds.size > 0 && (
                                            <div className="flex justify-end pb-2">
                                                <Button
                                                    size="sm"
                                                    className="h-7 px-4 bg-[#00a65a] hover:bg-[#00a65a]/90 text-white"
                                                    style={{ fontSize: "12px" }}
                                                    disabled={sendToQaMutation.isPending}
                                                    onClick={() => sendToQaMutation.mutate(Array.from(selectedLinkIds))}
                                                >
                                                    Send Selected to QA ({selectedLinkIds.size})
                                                </Button>
                                            </div>
                                        )}
                                        <table className="w-full" style={{ fontSize: "12px" }}>
                                            <thead>
                                                <tr className="bg-muted/50">
                                                    {linksModalTask?.mode === "qa" && (
                                                        <th className="px-2 py-2 w-8" title="Select all unsent">
                                                            <Checkbox
                                                                checked={allUnsentSelected ? true : someUnsentSelected ? "indeterminate" : false}
                                                                disabled={unsentLinkIds.length === 0}
                                                                onCheckedChange={(checked) => toggleSelectAllUnsent(checked === true)}
                                                                aria-label="Select all unsent links"
                                                            />
                                                        </th>
                                                    )}
                                                    <th className="px-2 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Link</th>
                                                    <th className="px-2 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Status</th>
                                                    {linksModalTask?.mode === "approved" && <th className="px-2 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Approved On</th>}
                                                    {linksModalTask?.mode === "reject" && <th className="px-2 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>QA Comment</th>}
                                                    {linksModalTask?.mode === "reject" && <th className="px-2 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Proof</th>}
                                                    {linksModalTask?.mode === "reject" && <th className="px-2 py-2 text-left font-semibold" style={{ fontSize: "12px" }}>Action</th>}
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {isLoadingTaskLinks ? (
                                                    <tr><td colSpan={5} className="px-2 py-4 text-center text-muted-foreground" style={{ fontSize: "12px" }}>Loading...</td></tr>
                                                ) : modalLinkRows.length === 0 ? (
                                                    <tr><td colSpan={5} className="px-2 py-4 text-center text-muted-foreground" style={{ fontSize: "12px" }}>No links.</td></tr>
                                                ) : (
                                                    modalLinkRows.map((row: any) => (
                                                        <tr key={row.id} className="border-b last:border-0">
                                                            {linksModalTask?.mode === "qa" && (
                                                                <td className="px-2 py-2">
                                                                    {row.status === "unsent" && (
                                                                        <Checkbox
                                                                            checked={selectedLinkIds.has(row.id)}
                                                                            onCheckedChange={(checked) => toggleLinkSelected(row.id, !!checked)}
                                                                        />
                                                                    )}
                                                                </td>
                                                            )}
                                                            <td className="px-2 py-2 max-w-[240px]" style={{ fontSize: "12px" }}>
                                                                {linksModalTask?.mode === "reject" ? (
                                                                    <div className="flex items-center gap-1">
                                                                        <Input
                                                                            value={getResubmitValue(row)}
                                                                            onChange={(e) => setResubmitEdits((prev) => ({ ...prev, [row.id]: e.target.value }))}
                                                                            className="h-8 text-[12px]"
                                                                        />
                                                                        <a href={getResubmitValue(row)} target="_blank" rel="noopener noreferrer" title="Open link">
                                                                            <ExternalLink className="h-3.5 w-3.5 text-[#00a65a] shrink-0" />
                                                                        </a>
                                                                    </div>
                                                                ) : (
                                                                    <a href={row.link} target="_blank" rel="noopener noreferrer" className="text-[#00a65a] underline truncate block" title={row.link}>{row.link}</a>
                                                                )}
                                                            </td>
                                                            <td className="px-2 py-2">
                                                                <Badge className={cn(LINK_STATUS_BADGE[row.status], "hover:" + LINK_STATUS_BADGE[row.status])} style={{ fontSize: "11px" }}>
                                                                    {LINK_STATUS_LABEL[row.status]}
                                                                </Badge>
                                                            </td>
                                                            {linksModalTask?.mode === "approved" && (
                                                                <td className="px-2 py-2 whitespace-nowrap" style={{ fontSize: "12px" }}>{fmtLinkDate(row.qaReviewedAt)}</td>
                                                            )}
                                                            {linksModalTask?.mode === "reject" && (
                                                                <td className="px-2 py-2 max-w-[160px] truncate" style={{ fontSize: "12px" }} title={row.qaComment}>{row.qaComment}</td>
                                                            )}
                                                            {linksModalTask?.mode === "reject" && (
                                                                <td className="px-2 py-2">
                                                                    {row.qaRejectImageUrl && (
                                                                        <a href={row.qaRejectImageUrl} target="_blank" rel="noopener noreferrer" className="text-[#00a65a] underline" style={{ fontSize: "12px" }}>
                                                                            View Image
                                                                        </a>
                                                                    )}
                                                                </td>
                                                            )}
                                                            {linksModalTask?.mode === "reject" && (
                                                                <td className="px-2 py-2">
                                                                    <Button
                                                                        size="sm"
                                                                        className="h-7 px-3 bg-[#00a65a] hover:bg-[#00a65a]/90 text-white"
                                                                        style={{ fontSize: "11px" }}
                                                                        disabled={resubmitLinkMutation.isPending || !getResubmitValue(row).trim()}
                                                                        onClick={() => resubmitLinkMutation.mutate({ id: row.id, link: getResubmitValue(row) })}
                                                                    >
                                                                        Resubmit
                                                                    </Button>
                                                                </td>
                                                            )}
                                                        </tr>
                                                    ))
                                                )}
                                            </tbody>
                                        </table>
                                    </div>
                                </DialogContent>
                            </Dialog>

                            {/* Daily Report Section - matching screenshot design */}
                            <Card className="shadow-sm">
                                <CardHeader className="flex flex-row items-center justify-between gap-3 p-4 pb-3">
                                    <div className="flex items-center gap-2">
                                        <CheckSquare style={{ width: "18px", height: "18px", color: "#00a65a" }} />
                                        <CardTitle style={{ fontSize: "14px", fontWeight: 700 }}>Daily Report</CardTitle>
                                    </div>
                                    <Select value={dailyReportPeriod} onValueChange={setDailyReportPeriod}>
                                        <SelectTrigger className="w-40 h-8 rounded-full border-gray-300 dark:border-zinc-800" style={{ fontSize: "12px" }}>
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="yesterday" style={{ fontSize: "12px" }}>Yesterday Report</SelectItem>
                                            <SelectItem value="today" style={{ fontSize: "12px" }}>Daily Report</SelectItem>
                                            <SelectItem value="weekly" style={{ fontSize: "12px" }}>Weekly Report</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </CardHeader>
                                <CardContent className="px-4 pb-4 pt-0 space-y-3">
                                    {/* User profile + stat cards row */}
                                    <div className="flex items-center gap-3 rounded-xl bg-gradient-to-r from-white to-gray-50 dark:from-zinc-900 dark:to-zinc-900 p-3">
                                        {/* User avatar and info */}
                                        <div className="flex items-center gap-3 min-w-[200px]">
                                            <div className="w-11 h-11 rounded-full bg-gradient-to-br from-amber-200 to-amber-400 flex items-center justify-center text-white font-bold shrink-0 ring-2 ring-white shadow" style={{ fontSize: "14px" }}>
                                                {userData?.fullName?.split(" ").map((n: string) => n[0]).join("").slice(0, 2) || "??"}
                                            </div>
                                            <div>
                                                <p style={{ fontSize: "14px", fontWeight: 700 }} className="text-foreground">{userData?.fullName || "Loading..."}</p>
                                                <p style={{ fontSize: "11px" }} className="text-muted-foreground">Login Time: {new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>
                                            </div>
                                        </div>
                                        {/* Stat cards */}
                                        <div className="flex-1 grid grid-cols-3 gap-2">
                                            <div className="rounded-lg bg-gradient-to-br from-[#00a65a] to-[#2d8a4e] p-2.5 text-white">
                                                <p style={{ fontSize: "11px", fontWeight: 500 }} className="opacity-90">Total Projects</p>
                                                <p style={{ fontSize: "20px", fontWeight: 700, lineHeight: 1.2 }}>{ppProjectStats?.total ?? hodImportantStats?.data?.activities?.totalProjects ?? 0}</p>
                                            </div>
                                            <div className="rounded-lg bg-gradient-to-br from-[#00a65a] to-[#2d8a4e] p-2.5 text-white">
                                                <div className="flex items-center justify-between">
                                                    <p style={{ fontSize: "11px", fontWeight: 500 }} className="opacity-90">Total Tasks</p>
                                                    <CheckCircle2 style={{ width: "16px", height: "16px", opacity: 0.8 }} />
                                                </div>
                                                <p style={{ fontSize: "20px", fontWeight: 700, lineHeight: 1.2 }}>{ppProjectStats?.complete ?? hodImportantStats?.data?.activities?.complete ?? 0}</p>
                                            </div>
                                            <div className="rounded-lg bg-gradient-to-br from-[#00a65a] to-[#2d8a4e] p-2.5 text-white">
                                                <div className="flex items-center justify-between">
                                                    <p style={{ fontSize: "11px", fontWeight: 500 }} className="opacity-90">Total Free</p>
                                                    <Moon style={{ width: "16px", height: "16px", opacity: 0.8 }} />
                                                </div>
                                                <p style={{ fontSize: "14px", fontWeight: 700, lineHeight: 1.4 }}>{ppProjectStats?.free ?? hodImportantStats?.data?.activities?.free ?? 0}</p>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Progress bar */}
                                    <div className="h-2 w-full rounded-full bg-gray-100 overflow-hidden dark:bg-zinc-900">
                                        <div className="h-full rounded-full bg-[#00a65a]" style={{ width: "100%" }} />
                                    </div>

                                    {/* Summary row */}
                                    <div className="flex items-center gap-6" style={{ fontSize: "12px" }}>
                                        <div className="flex items-center gap-1.5">
                                            <Clock style={{ width: "13px", height: "13px", color: "#999" }} />
                                            <span className="font-semibold">Total Spent:</span>
                                            <span className="text-muted-foreground">{dynamicDailyReportRows.length} entries</span>
                                        </div>
                                        <div className="flex items-center gap-1.5">
                                            <Clock style={{ width: "13px", height: "13px", color: "#999" }} />
                                            <span className="font-semibold">Total Free:</span>
                                            <span className="text-muted-foreground">{ppProjectStats?.free ?? hodImportantStats?.data?.activities?.free ?? 0} tasks</span>
                                        </div>
                                    </div>

                                    {/* Scrollable table */}
                                    <div className="overflow-auto rounded-lg" style={{ maxHeight: "280px" }}>
                                        <table className="w-full" style={{ fontSize: "12px" }}>
                                            <thead className="sticky top-0 bg-white z-10 dark:bg-zinc-900">
                                                <tr className="bg-muted/30">
                                                    <th className="px-3 py-2.5 text-left font-semibold" style={{ fontSize: "12px" }}>
                                                        <div className="flex items-center gap-1">
                                                            <ClipboardList style={{ width: "13px", height: "13px", color: "#666" }} />
                                                            Company
                                                        </div>
                                                    </th>
                                                    <th className="px-3 py-2.5 text-left font-semibold" style={{ fontSize: "12px" }}>
                                                        <div className="flex items-center gap-1">
                                                            <FileText style={{ width: "13px", height: "13px", color: "#666" }} />
                                                            Project
                                                        </div>
                                                    </th>
                                                    <th className="px-3 py-2.5 text-left font-semibold" style={{ fontSize: "12px" }}>
                                                        <div className="flex items-center gap-1">
                                                            <Clock style={{ width: "13px", height: "13px", color: "#666" }} />
                                                            Status
                                                        </div>
                                                    </th>
                                                    <th className="px-3 py-2.5 text-left font-semibold" style={{ fontSize: "12px" }}>
                                                        <div className="flex items-center gap-1">
                                                            <Clock style={{ width: "13px", height: "13px", color: "#666" }} />
                                                            Free Time
                                                        </div>
                                                    </th>
                                                    <th className="px-3 py-2.5 text-left font-semibold" style={{ fontSize: "12px" }}>Total Spent</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {isLoadingDailyReport ? (
                                                    Array.from({ length: 5 }).map((_, idx) => (
                                                        <tr key={`skel-dr-${idx}`}>
                                                            <td className="px-3 py-3"><Skeleton className="h-4 w-32" /></td>
                                                            <td className="px-3 py-3"><Skeleton className="h-4 w-24" /></td>
                                                            <td className="px-3 py-3"><Skeleton className="h-5 w-20" /></td>
                                                            <td className="px-3 py-3"><Skeleton className="h-4 w-12" /></td>
                                                            <td className="px-3 py-3"><Skeleton className="h-4 w-16" /></td>
                                                        </tr>
                                                    ))
                                                ) : dynamicDailyReportRows.slice((dailyReportPage - 1) * 10, dailyReportPage * 10).map((proj: any, idx: number) => (
                                                    <tr key={idx} className="last:border-0 hover:bg-muted/30 transition-colors">
                                                        <td className="px-3 py-2.5" style={{ fontSize: "12px" }}>
                                                            <div className="flex items-center gap-2">
                                                                <span style={{ width: "7px", height: "7px", borderRadius: "50%", background: dotColor(proj.statusColor), display: "inline-block", flexShrink: 0 }} />
                                                                <span className="font-medium">{proj.company}</span>
                                                            </div>
                                                        </td>
                                                        <td className="px-3 py-2.5 text-muted-foreground" style={{ fontSize: "12px" }}>
                                                            <div className="flex items-center gap-1">
                                                                <FileText style={{ width: "12px", height: "12px", color: "#999", flexShrink: 0 }} />
                                                                {proj.project}
                                                            </div>
                                                        </td>
                                                        <td className="px-3 py-2.5">
                                                            <Badge
                                                                className={cn(
                                                                    "font-medium",
                                                                    proj.statusColor === "red" && "bg-red-100 text-red-700 border-red-200 hover:bg-red-100",
                                                                    proj.statusColor === "green" && "bg-green-100 text-green-700 border-green-200 hover:bg-green-100",
                                                                    proj.statusColor === "yellow" && "bg-yellow-100 text-yellow-700 border-yellow-200 hover:bg-yellow-100",
                                                                )}
                                                                style={{ fontSize: "10px" }}
                                                            >
                                                                {proj.status}
                                                            </Badge>
                                                        </td>
                                                        <td className="px-3 py-2.5" style={{ fontSize: "12px" }}>
                                                            <div>
                                                                <span className="text-muted-foreground">{proj.freeTime}</span>
                                                                {proj.freeTimeSub && (
                                                                    <div>
                                                                        <span className="px-1.5 py-0.5 rounded bg-green-50 text-green-700" style={{ fontSize: "10px" }}>{proj.freeTimeSub}</span>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </td>
                                                        <td className="px-3 py-2.5" style={{ fontSize: "12px" }}>
                                                            <div className="flex items-center gap-2">
                                                                <span className={cn(
                                                                    "px-2 py-0.5 rounded font-semibold",
                                                                    proj.statusColor === "red" ? "text-foreground" : "text-[#00a65a] bg-green-50"
                                                                )} style={{ fontSize: "11px" }}>
                                                                    {proj.totalSpent}
                                                                </span>
                                                                <Button
                                                                    variant="ghost"
                                                                    size="icon"
                                                                    className="h-6 w-6 rounded-full hover:bg-green-50 transition-colors cursor-pointer border shadow-sm border-gray-100 bg-white dark:bg-zinc-900 dark:border-zinc-800"
                                                                    onClick={(e) => {
                                                                        e.preventDefault();
                                                                        setSelectedProjectForMove({
                                                                            id: proj.projectId || proj.id || "",
                                                                            company: proj.company,
                                                                            project: proj.project
                                                                        });
                                                                        setTaskDetails({
                                                                            assigneeId: "",
                                                                            title: proj.project,
                                                                            duration: "0",
                                                                            links: "",
                                                                            dueDate: "",
                                                                            detail: ""
                                                                        });
                                                                        setMoveTaskModalOpen(true);
                                                                    }}
                                                                >
                                                                    <ArrowRight className="w-3.5 h-3.5 text-[#00a65a] dark:text-zinc-400" />
                                                                </Button>
                                                            </div>
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>

                                    {/* Pagination Controls */}
                                    {dynamicDailyReportRows.length > 10 && (
                                        <div className="flex items-center justify-between pt-4 px-2 text-sm text-slate-500">
                                            <p style={{ fontSize: "11px" }} className="text-muted-foreground">
                                                Showing {(dailyReportPage - 1) * 10 + 1} to {Math.min(dailyReportPage * 10, dynamicDailyReportRows.length)} of {dynamicDailyReportRows.length} entries
                                            </p>
                                            <div className="flex gap-2">
                                                <Button 
                                                    variant="outline" 
                                                    size="sm" 
                                                    onClick={() => setDailyReportPage(p => Math.max(1, p - 1))} 
                                                    disabled={dailyReportPage === 1}
                                                >
                                                    Prev
                                                </Button>
                                                <div className="flex items-center px-2 font-medium" style={{ fontSize: "11px" }}>
                                                    Page {dailyReportPage} of {Math.ceil(dynamicDailyReportRows.length / 10)}
                                                </div>
                                                <Button 
                                                    variant="outline" 
                                                    size="sm" 
                                                    onClick={() => setDailyReportPage(p => Math.min(Math.ceil(dynamicDailyReportRows.length / 10), p + 1))} 
                                                    disabled={dailyReportPage === Math.ceil(dynamicDailyReportRows.length / 10)}
                                                >
                                                    Next
                                                </Button>
                                            </div>
                                        </div>
                                    )}
                                </CardContent>
                            </Card>

                        </div>

                        {/* ── RIGHT COLUMN ── */}
                        <div className="space-y-2 min-w-0 overflow-hidden">
                            {/* Promotion Banner — real, dynamic (was a hardcoded static
                                /promo_banner.png with a non-functional button) */}
                            <PromotionBannerWidget />


                            {/* Team / Management Commission Share (MD-20) */}
                            <Card>
                                <CardHeader className="p-3 pb-2">
                                    <CardTitle style={{ fontSize: "14px", fontWeight: 600 }}>My Team Commission Share (This Month)</CardTitle>
                                </CardHeader>
                                <CardContent className="px-3 pb-3 pt-0 space-y-1.5" style={{ fontSize: "12px" }}>
                                    {teamShare?.eligible === false ? (
                                        <p className="text-muted-foreground">Not eligible for a team share.</p>
                                    ) : (
                                        <>
                                            <div className="flex justify-between"><span className="text-muted-foreground">Tier</span><span className="font-semibold">{teamShare?.tierLabel ?? "—"} ({teamShare?.percent ?? 0}%)</span></div>
                                            <div className="flex justify-between"><span className="text-muted-foreground">Direct Team Size</span><span className="font-semibold">{teamShare?.teamSize ?? 0}</span></div>
                                            <div className="flex justify-between"><span className="text-muted-foreground">Team Paid Commission</span><span className="font-semibold">${(teamShare?.teamBaseAmount ?? 0).toLocaleString()}</span></div>
                                            <div className="flex justify-between"><span className="text-muted-foreground">My Share</span><span className="font-bold text-[#1a7a4a]">${(teamShare?.shareAmount ?? 0).toLocaleString()}</span></div>
                                            {teamShare?.note && <p className="text-[11px] text-muted-foreground pt-1 border-t">{teamShare.note}</p>}
                                        </>
                                    )}
                                </CardContent>
                            </Card>

                            {/* Projects Overview */}
                            <Card>
                                <CardHeader className="p-3 pb-2">
                                    <CardTitle style={{ fontSize: "14px", fontWeight: 600 }}>Projects Overview</CardTitle>
                                </CardHeader>
                                <CardContent className="px-3 pb-3 pt-0">
                                    <div className="grid grid-cols-2 gap-x-4 gap-y-0">
                                        {renderLinkSection(0, 2)}
                                    </div>
                                    <div className="grid grid-cols-2 gap-x-4 gap-y-0">
                                        {renderLinkSection(2, 4)}
                                    </div>
                                    <div className="grid grid-cols-2 gap-x-4 gap-y-0">
                                        {renderLinkSection(4)}
                                    </div>
                                </CardContent>
                            </Card>

                            {/* Important Section */}
                            <div className="bg-white rounded-lg shadow-sm p-4 mb-2 dark:bg-zinc-900">
                                <h2 className="text-[14px] font-bold text-gray-800 mb-4 dark:text-zinc-100">Important</h2>
                                <div className="space-y-4">
                                    {dynamicImportantStats.map((stat, rowIndex) => (
                                        <div key={rowIndex} className="flex justify-between items-center py-1.5 last:border-0">
                                            <a href={stat.href || "#"} className="flex flex-1 justify-between text-[13px] hover:opacity-80 transition-opacity">
                                                <span className="text-gray-600 font-medium dark:text-zinc-300">{stat.label}</span>
                                                <span className="text-gray-900 font-bold dark:text-zinc-100">{stat.value}</span>
                                            </a>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            {/* Activities - Donut Chart */}
                            <Card>
                                <CardHeader className="flex flex-row items-center justify-between gap-2 p-3 pb-2">
                                    <CardTitle style={{ fontSize: "14px", fontWeight: 600 }}>Activities</CardTitle>
                                    <Select value={activityPeriod} onValueChange={setActivityPeriod}>
                                        <SelectTrigger className="w-24 h-7" style={{ fontSize: "12px" }}>
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="OverAll" style={{ fontSize: "12px" }}>OverAll</SelectItem>
                                            <SelectItem value="TD" style={{ fontSize: "12px" }}>TD</SelectItem>
                                            <SelectItem value="WC" style={{ fontSize: "12px" }}>WC</SelectItem>
                                            <SelectItem value="MONTH" style={{ fontSize: "12px" }}>Month</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </CardHeader>
                                <CardContent className="px-3 pb-3 pt-1">
                                    <DonutChart stats={donutChartStats} />
                                </CardContent>
                            </Card>

                            {/* Daily Activities Table */}
                            <Card className="flex flex-col h-[400px]">
                                <CardHeader className="flex flex-row items-center justify-between gap-2 p-4 pb-2 shrink-0">
                                    <CardTitle style={{ fontSize: "14px", fontWeight: 600 }}>Daily Activities</CardTitle>
                                    <Button variant="outline" size="icon" className="h-8 w-8 rounded-md border-gray-200 dark:border-zinc-800">
                                        <List className="h-4 w-4 text-gray-500 dark:text-zinc-400" />
                                    </Button>
                                </CardHeader>
                                <CardContent className="flex-1 overflow-y-auto px-4 pb-4 pt-2 custom-scrollbar">
                                    <table className="w-full border-collapse" style={{ fontSize: "12px" }}>
                                        <thead>
                                            <tr className="">
                                                <th className="pb-3 text-left font-medium text-gray-400 whitespace-nowrap" style={{ width: "28%" }}>Name</th>
                                                <th className="pb-3 text-left font-medium text-gray-400 whitespace-nowrap" style={{ width: "22%" }}>Method</th>
                                                <th className="pb-3 text-left font-medium text-gray-400 whitespace-nowrap" style={{ width: "35%" }}>Target</th>
                                                <th className="pb-3 text-left font-medium text-gray-400 text-right whitespace-nowrap" style={{ width: "15%" }}>Time</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-50">
                                            {dynamicDailyActivities.length === 0 ? (
                                                <tr>
                                                    <td colSpan={4} className="py-8 text-center text-gray-400" style={{ fontSize: "12px" }}>
                                                        No PP team activity for this period yet.
                                                    </td>
                                                </tr>
                                            ) : dynamicDailyActivities.map((row, idx) => {
                                                const pct = row.target > 0 ? Math.round((row.done / row.target) * 100) : 0;
                                                return (
                                                <tr key={`${row.name}-${row.method}-${idx}`} className="group hover:bg-gray-50/50 dark:hover:bg-zinc-800 transition-colors">
                                                    <td className="py-2.5">
                                                        <div className="flex items-center gap-2 pr-1">
                                                            <div className="w-8 h-8 rounded-full overflow-hidden shrink-0 border border-gray-100 bg-[#f0f2f5] flex items-center justify-center text-gray-400 font-semibold text-[10px] dark:border-zinc-800 dark:bg-zinc-900">
                                                                {row.name.split(" ").map((n: string) => n[0]).join("").slice(0, 2)}
                                                            </div>
                                                            <span className="font-medium text-gray-700 dark:text-zinc-400" style={{ fontSize: "11px" }}>{row.name}</span>
                                                        </div>
                                                    </td>
                                                    <td className="py-2.5">
                                                        <div className="bg-[#f0f2f5] px-2 py-0.5 rounded-md font-medium text-gray-600 dark:text-zinc-300 dark:bg-zinc-900" style={{ fontSize: "10px" }}>
                                                            {row.method}
                                                        </div>
                                                    </td>
                                                    <td className="py-2.5">
                                                        <span className="text-gray-600 dark:text-zinc-300" style={{ fontSize: "11px" }}>
                                                            {row.target} ({row.done}) {pct}%
                                                        </span>
                                                    </td>
                                                    <td className="py-2.5 text-right">
                                                        <div className="inline-block bg-[#f0f2f5] px-2 py-0.5 rounded-md font-bold text-gray-700 text-[10px] dark:bg-zinc-900 dark:text-zinc-400">
                                                            {row.time}
                                                        </div>
                                                    </td>
                                                </tr>
                                            );})}
                                        </tbody>
                                    </table>
                                </CardContent>
                            </Card>
                        </div>
                    </div>
                )}
            </div>

        </div>
    );
}
