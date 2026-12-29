import { useEffect, useState } from "react";
import { DashboardPromotionAside } from "@/components/dashboard-promotion-aside";
import { isSupportModuleEnabled } from "@/lib/feature-flags";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useLocation } from "wouter";
import { format } from "date-fns";
import {
    Users, RefreshCw, Tag, Target, ChevronRight,
    Search as SearchIcon, CheckCircle2, LayoutDashboard, Database,
    UserPlus, Clock, Calendar, MessageSquare, AlertTriangle, X,
    FileText, Download, Briefcase, Send
} from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem } from "@/components/ui/command";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { WorkflowTimeline } from "@/components/workflow-timeline";
import { TableRowsSkeleton } from "@/components/skeletons";
 
 interface ProjectRow {
     no: number;
     company: string;
     tasker: string;
     project: string;
     status: string;
     statusTag?: string;
     time: string;
     id?: number;
 }

// ── helpers ────────────────────────────────────────────────────────────────────
function extractProvidedLinks(task: any): string[] {
    try {
        if (task?.notes) {
            const parsed = JSON.parse(task.notes);
            if (parsed.links) {
                let candidates: string[] = [];
                if (Array.isArray(parsed.links)) {
                    candidates = parsed.links.map((l: string) => String(l).trim()).filter(Boolean);
                } else if (typeof parsed.links === "string" && parsed.links.trim()) {
                    candidates = parsed.links.split(",").map((l: string) => l.trim()).filter(Boolean);
                }
                return candidates.filter((l: string) => isNaN(Number(l)) && (l.includes(".") || l.includes("http")));
            }
        }
    } catch (e) { }
    return [];
}

function StatCard({ label, icon: Icon, value, colorClass = "bg-[#00a65a]" }: { label: string; icon: any; value: string | number; colorClass?: string }) {
    return (
        <div className="flex-1 p-4 bg-white rounded-lg border flex items-center justify-between gap-3 min-w-[200px] shadow-sm dark:bg-zinc-900">
            <div>
                <p className="text-[13px] text-gray-500 font-medium mb-1 dark:text-zinc-400">{label}</p>
                <p className="text-[24px] font-bold text-gray-800 dark:text-zinc-100">{value}</p>
            </div>
            <div className={`w-12 h-12 rounded-full ${colorClass} flex items-center justify-center shrink-0`}>
                <Icon className="h-6 w-6 text-white" />
            </div>
        </div>
    );
}

function SideLink({ label, href }: { label: string; href: string }) {
    const [, setLocation] = useLocation();
    return (
        <button
            onClick={() => setLocation(href)}
            className="flex items-center justify-between w-full px-3 py-2.5 text-[12px] font-medium text-gray-700 bg-gray-50 rounded border hover:bg-white hover:shadow-sm transition-all group dark:bg-zinc-900 dark:hover:bg-zinc-800 dark:text-zinc-400"
        >
            <span>{label}</span>
            <ChevronRight className="h-3.5 w-3.5 text-gray-400 group-hover:text-gray-600 transition-transform" />
        </button>
    );
}

const PK_TZ = "Asia/Karachi";

function calendarDayInPk(isoOrDate: string | Date | null | undefined): string {
    if (!isoOrDate) return "";
    const d = typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate;
    if (isNaN(d.getTime())) return "";
    return d.toLocaleDateString("en-CA", { timeZone: PK_TZ });
}

const isTodayProject = (row: any) => {
    const sentAt = row.raw?.executiveSubmittedAt || row.raw?.qaReviewedAt || row.raw?.updatedAt || row.raw?.createdAt;
    const taskDay = calendarDayInPk(sentAt);
    if (taskDay) {
        return taskDay === calendarDayInPk(new Date());
    }

    // 2. Check time string (yyyy-mm-dd only — do not treat clock times as "today")
    if (typeof row.time === "string") {
        const t = row.time.trim();
        if (t === "N/A") return false;
        
        const localTodayStr = calendarDayInPk(new Date());
        
        if (t === localTodayStr) {
            return true;
        }
        
        // If it contains a dash (and didn't match localTodayStr), it's a different date
        if (t.includes("-")) {
            return false;
        }
        
        // If it contains a month abbreviation, it's a past date
        const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        if (months.some(m => t.toLowerCase().includes(m.toLowerCase()))) {
            return false;
        }
        
    }
    
    return false;
};

// ── Main Component ─────────────────────────────────────────────────────────────
export function QAManagerWidget() {
    const [, setLocation] = useLocation();
    // Default "pending" — most QA work is tasks sent on earlier days still awaiting review;
    // "Today" only shows items sent to QA today (PK).
    const [projectTab, setProjectTab] = useState<"today" | "pending" | "complete" | "olddrm">("pending");
    // "Old DRM" tab: tasks ended in old DRM that QA never reviewed (/qa/legacy-queue).
    const [listSearch, setListSearch] = useState("");
    const [deptTab, setDeptTab] = useState<"all" | "PRODUCT_POSTING" | "DND" | "AI" | "SEO_SMM">("all");
    const [listPage, setListPage] = useState(0);
    const LIST_PAGE_SIZE = 20;
    useEffect(() => { setListPage(0); }, [projectTab, deptTab, listSearch]);
    const legacySearch = listSearch;
    const legacyDept = deptTab;
    const legacyPage = listPage;
    const LEGACY_PAGE_SIZE = LIST_PAGE_SIZE;
    const [sellingPeriod, setSellingPeriod] = useState("ALL");
    const [entriesCount, setEntriesCount] = useState("10");
    const [searchQuery, setSearchQuery] = useState("");
    // In-session only: rows hidden right after a QA action so the table stays
    // responsive until the backend queue query refetches. NOT persisted — the
    // backend queue (post-transition) is the source of truth. (Stage 3)
    const [hiddenProjectKeys, setHiddenProjectKeys] = useState<string[]>([]);
    const [isDetailDialogOpen, setIsDetailDialogOpen] = useState(false);
    const [detailProject, setDetailProject] = useState<any>(null);
    const [isLinksDialogOpen, setIsLinksDialogOpen] = useState(false);
    const [linksProject, setLinksProject] = useState<any>(null);
    const [isStatusDialogOpen, setIsStatusDialogOpen] = useState(false);
    const [selectedProject, setSelectedProject] = useState<any>(null);
    const [statusValue, setStatusValue] = useState("");
    const [levelValue, setLevelValue] = useState("");
    const [remarksValue, setRemarksValue] = useState("");
    const [isStatusOpen, setIsStatusOpen] = useState(false);
    const [isLevelOpen, setIsLevelOpen] = useState(false);

    // Per-Link Verification — additive on top of the existing whole-task QA
    // queue above (Project List / Today / Pending), doesn't touch it.
    // Grouped summary row per (project, tasker) with a "View Links" action,
    // matching qa_vfy_dash.php's own Per-Link Verification tab — not a flat
    // per-link list.
    const [linksModalGroup, setLinksModalGroup] = useState<any>(null);
    const [rejectLinkTarget, setRejectLinkTarget] = useState<any>(null);
    const [rejectComment, setRejectComment] = useState("");
    const [rejectImage, setRejectImage] = useState<File | null>(null);

    const openStatusDialog = (project: any) => {
        setSelectedProject(project);
        setIsStatusDialogOpen(true);
        setStatusValue("");
        setLevelValue("");
        setRemarksValue("");
    };

    const openDetailDialog = (project: any) => {
        setDetailProject(project);
        setIsDetailDialogOpen(true);
    };

    const openLinksDialog = (project: any) => {
        setLinksProject(project);
        setIsLinksDialogOpen(true);
    };

    const getProjectKey = (project: any) => {
        if (project?.id) return `id:${project.id}`;
        return `fallback:${project?.company || ""}|${project?.project || ""}|${project?.tasker || ""}`;
    };

    // Queries (Reusing existing endpoints where possible for dynamic feel)
    // pms-routes.ts's period convention spells "this week" as "WC", not the
    // "WK" this widget's own dropdown uses — remap so the real endpoint gets
    // a value it understands.
    const statsPeriod =
        sellingPeriod === "WK" ? "WC" : sellingPeriod === "ALL" ? "" : sellingPeriod;

    const { data: pmsStats } = useQuery({
        queryKey: ["/api/pms/stats", statsPeriod],
        queryFn: async () => {
            const res = await apiRequest("GET", `/api/pms/stats?period=${statsPeriod}`);
            return res.json();
        }
    });

    // "Complete Project" tab: tasks QA has already completed (loaded only when the tab is open).
    const { data: completedQaData, isLoading: isLoadingCompletedQa } = useQuery({
        queryKey: ["/api/product-posting/qa/queue", "completed"],
        enabled: projectTab === "complete",
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/product-posting/qa/queue?completed=true");
            return res.json();
        },
    });

    const { data: myTasksData } = useQuery({
        queryKey: ["/api/product-posting/qa/queue"],
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/product-posting/qa/queue");
            return res.json();
        }
    });

    // Distinct projects that have ever reached QA, pending, completed, and changing
    const { data: qaStatsData } = useQuery({
        queryKey: ["/api/product-posting/qa/dashboard-stats", statsPeriod],
        queryFn: async () => {
            const q = statsPeriod ? `?period=${encodeURIComponent(statsPeriod)}` : "";
            const res = await apiRequest("GET", `/api/product-posting/qa/dashboard-stats${q}`);
            return res.json();
        }
    });

    const changingLimit = Math.min(Math.max(parseInt(entriesCount, 10) || 10, 1), 200);
    const { data: changingProjectsRes, isLoading: isLoadingChanging } = useQuery({
        queryKey: ["/api/product-posting/qa/changing", changingLimit, searchQuery],
        queryFn: async () => {
            const params = new URLSearchParams({ limit: String(changingLimit) });
            if (searchQuery.trim()) params.set("search", searchQuery.trim());
            const res = await apiRequest("GET", `/api/product-posting/qa/changing?${params}`);
            return res.json();
        },
    });

    const { data: projectsData } = useQuery({
        queryKey: ["/api/pms/projects", { withStats: "true" }],
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/pms/projects?withStats=true");
            return res.json();
        }
    });

    // Real Project Details (packageName, phone, address, etc.) for the "Projects Overview" dialog
    const detailProjectId = detailProject?.raw?.projectId;
    const { data: detailsResponse } = useQuery({
        queryKey: ["project-details", detailProjectId],
        enabled: !!detailProjectId && isDetailDialogOpen,
        queryFn: async () => {
            const res = await apiRequest("GET", `/api/projects/${detailProjectId}/details`);
            return res.json();
        }
    });
    const projectDetails = detailsResponse?.data;

    // Real attached documents for the same dialog (replaces the dummy blob download)
    const { data: projectDocsResponse } = useQuery({
        queryKey: ["project-docs", detailProjectId],
        enabled: !!detailProjectId && isDetailDialogOpen,
        queryFn: async () => {
            const res = await apiRequest("GET", `/api/projects/${detailProjectId}/documents`);
            return res.json();
        }
    });
    const attachedDocuments = projectDocsResponse?.data || [];

    // Real submitted links for the "Links" dialog — the executive's actual
    // submissions (POST /api/tasks/:id/files from AddLinksModal on Task
    // System) were never wired up here; this dialog only ever checked
    // linksProject.raw.evidenceLinks / .links / .qaLinks, none of which any
    // real write path populates, so it always showed "No evidence links"
    // regardless of what was actually submitted.
    const { data: linksFilesResponse } = useQuery({
        queryKey: [`/api/tasks/${linksProject?.id}/files`],
        enabled: !!linksProject?.id && isLinksDialogOpen,
        queryFn: async () => {
            const res = await apiRequest("GET", `/api/tasks/${linksProject!.id}/files`);
            return res.json();
        }
    });
    const submittedTaskLinks = (linksFilesResponse?.data || []).filter((f: any) => !f.fileUrl && f.description);

    // Real "Important" sidebar counts
    const { data: hodImportantStats } = useQuery({
        queryKey: ["/api/hod/dashboard/important-stats"],
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/hod/dashboard/important-stats");
            return res.json();
        }
    });
    const { data: noticesData } = useQuery({
        queryKey: ["/api/notice-board"],
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/notice-board");
            return res.json();
        }
    });
    const { data: supportTicketsData } = useQuery({
        queryKey: ["/api/support/tickets"],
        enabled: isSupportModuleEnabled(),
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/support/tickets");
            return res.json();
        }
    });

    const { data: legacyQaRes, isLoading: isLoadingLegacyQa } = useQuery<{ success: boolean; data: any[]; total: number }>({
        queryKey: ["/api/product-posting/qa/legacy-queue", legacySearch, legacyDept, legacyPage],
        queryFn: async () => {
            const params = new URLSearchParams({
                search: legacySearch,
                department: legacyDept,
                limit: String(LEGACY_PAGE_SIZE),
                offset: String(legacyPage * LEGACY_PAGE_SIZE),
            });
            const res = await apiRequest("GET", `/api/product-posting/qa/legacy-queue?${params}`);
            return res.json();
        },
    });
    const legacyTotal = legacyQaRes?.total ?? 0;
    const legacyDeptCounts: Record<string, number> = (legacyQaRes as any)?.deptCounts || {};
    // Unfiltered Old DRM count for the tab label (independent of search / department).
    const { data: legacyAllRes } = useQuery<{ total: number }>({
        queryKey: ["/api/product-posting/qa/legacy-queue", "count"],
        queryFn: async () => (await apiRequest("GET", "/api/product-posting/qa/legacy-queue?limit=1")).json(),
    });
    const qaStatsLegacyAll = legacyAllRes?.total ?? 0;

    const legacyQaCompleteMutation = useMutation({
        mutationFn: async ({ taskId, remarks, level }: { taskId: string; remarks?: string; level?: string }) => {
            const res = await apiRequest("POST", `/api/product-posting/qa/legacy/${encodeURIComponent(taskId)}/complete`, { remarks, level });
            if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || "Failed to save QA review");
            return res.json();
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["/api/product-posting/qa/legacy-queue"] });
            queryClient.invalidateQueries({ queryKey: ["/api/product-posting/qa/queue"] });
            queryClient.invalidateQueries({ queryKey: ["/api/product-posting/qa/dashboard-stats"] });
            setIsStatusDialogOpen(false);
            setStatusValue("");
            setLevelValue("");
            setRemarksValue("");
        },
    });

    const qaReviewMutation = useMutation({
        mutationFn: async ({ taskId, action, remarks, level }: { taskId: string; action: "complete" | "return"; remarks?: string; level?: string }) =>
            apiRequest("POST", `/api/product-posting/tasks/${taskId}/qa-review`, { action, remarks, level }),
        onSuccess: () => {
            // Used to also hideProject(selectedProject) here unconditionally —
            // that was fine for "complete" (the task legitimately leaves this
            // queue once qa_reviewed_at is set, so the refetch below already
            // drops it) but wrong for "return": a returned task is supposed
            // to reappear in Changing Projects (returnCount > 0), and hiding
            // it client-side made it vanish from both tables instead. The
            // refetch below is the real source of truth for both outcomes —
            // no client-side hiding needed.
            queryClient.invalidateQueries({ queryKey: ["/api/product-posting/qa/queue"] });
            queryClient.invalidateQueries({ queryKey: ["/api/product-posting/qa/changing"] });
            queryClient.invalidateQueries({ queryKey: ["/api/product-posting/qa/dashboard-stats"] });
            queryClient.invalidateQueries({ queryKey: ["/api/product-posting/verification/queue"] });
            queryClient.invalidateQueries({ queryKey: ["/api/tasks/my-executions"] });
            setIsStatusDialogOpen(false);
            setStatusValue("");
            setLevelValue("");
            setRemarksValue("");
        }
    });

    const queueRows = myTasksData?.data || [];

    const parseComment = (noteStr: string | null) => {
        if (!noteStr) return "";
        try {
            const parsed = JSON.parse(noteStr);
            return parsed.reason || noteStr;
        } catch {
            return noteStr;
        }
    };

    // Blocked rows are currently back with the executive for rework (QA
    // returned them, sent_to_qa_at cleared) — they belong only in Changing
    // Projects below until resubmitted, not here too. Without this filter
    // every returned task showed in both tables simultaneously.
    const projectListData = queueRows.filter((p: any) => p.status !== 'Blocked').map((p: any, idx: number) => ({
        no: idx + 1,
        department: p.departmentType || "",
        company: p.companyName || "N/A",
        tasker: p.assignee?.name || "Posting Executive",
        project: p.name || p.title,
        status: p.phaseLabel || p.status,
        statusTag: p.returnCount ? `rework ${p.returnCount}` : 'awaiting qa',
        qty: p.qty != null && Number(p.qty) > 0 ? String(p.qty) : "-",
        invoiceNumber: p.invoiceNumber ? `#${p.invoiceNumber}` : "-",
        time: p.executiveSubmittedAt 
            ? new Date(p.executiveSubmittedAt).toLocaleTimeString('en-PK', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', hour12: true }) 
            : "N/A",
        vmComment: p.vmComment || "",
        id: p.taskId,
        links: extractProvidedLinks(p),
        raw: p,
    })).filter((p: any) => !hiddenProjectKeys.includes(getProjectKey(p))) || [];

    const changingProjectsData: (ProjectRow & { legacyReadOnly?: boolean })[] =
        ((changingProjectsRes as any)?.data || []).map((p: any, idx: number) => ({
            no: idx + 1,
            company: p.companyName || "N/A",
            tasker: p.assignee?.name || "Posting Executive",
            project: p.projectName || p.title || "N/A",
            qty: "-",
            invoiceNumber: "-",
            status: p.status === "Blocked" ? "Changing" : (p.status || "Changing"),
            time: p.changedAt
                ? new Date(p.changedAt).toLocaleString("en-PK", {
                    timeZone: "Asia/Karachi",
                    day: "2-digit",
                    month: "short",
                    year: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                    hour12: true,
                })
                : "N/A",
            vmComment: p.qaComment || "",
            id: p.taskId,
            links: [] as string[],
            legacyReadOnly: p.source === "legacy",
            raw: { ...p, projectId: p.projectId },
        }));

    const filteredChangingProjects = changingProjectsData;

    // Per-Link Verification data/actions — grouped summary + a "View Links"
    // modal fetching that task's full link list (shared with the manager's
    // own modal endpoint, which has no role restriction beyond auth).
    const { data: linksSummaryRes, isLoading: isLoadingLinksSummary } = useQuery<{ success: boolean; data: any[] }>({
        queryKey: ["/api/product-posting/qa/links/summary"],
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/product-posting/qa/links/summary");
            if (!res.ok) throw new Error("Failed to fetch links summary");
            return res.json();
        },
    });
    const linksSummaryForQa = linksSummaryRes?.data ?? [];

    const { data: qaTaskLinksRes, isLoading: isLoadingQaTaskLinks } = useQuery<{ success: boolean; data: any[] }>({
        queryKey: ["/api/product-posting/manager/links/by-task", linksModalGroup?.taskId],
        enabled: !!linksModalGroup,
        queryFn: async () => {
            const res = await apiRequest("GET", `/api/product-posting/manager/links/by-task/${linksModalGroup.taskId}`);
            if (!res.ok) throw new Error("Failed to fetch links");
            return res.json();
        },
    });
    const qaTaskLinks = (qaTaskLinksRes?.data ?? []).filter((l: any) => l.status === "pending_qa");

    function refreshQaLinks() {
        queryClient.invalidateQueries({ queryKey: ["/api/product-posting/qa/links/summary"] });
        if (linksModalGroup) {
            queryClient.invalidateQueries({ queryKey: ["/api/product-posting/manager/links/by-task", linksModalGroup.taskId] });
        }
    }

    const approveLinkMutation = useMutation({
        mutationFn: async (id: string) => {
            const res = await apiRequest("POST", `/api/product-posting/qa/links/${id}/approve`, {});
            if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || "Failed to approve link");
            return res.json();
        },
        onSuccess: () => refreshQaLinks(),
    });

    const rejectLinkMutation = useMutation({
        mutationFn: async ({ id, comment, image }: { id: string; comment: string; image: File }) => {
            const form = new FormData();
            form.append("comment", comment);
            form.append("image", image);
            const res = await apiRequest("POST", `/api/product-posting/qa/links/${id}/reject`, form);
            if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || "Failed to reject link");
            return res.json();
        },
        onSuccess: () => {
            refreshQaLinks();
            setRejectLinkTarget(null);
            setRejectComment("");
            setRejectImage(null);
        },
    });

    // Stage 3: removed localStorage 'qa-projects' poller and hardcoded
    // defaultPendingData. The QA queue is sourced exclusively from the backend
    // (/api/product-posting/qa/queue) so no mock/demo rows are shown.
    const allProjectsMapped = projectListData
        .filter((row: any) => !hiddenProjectKeys.includes(getProjectKey(row)))
        .map((row: any) => ({
            ...row,
            time: row.time || format(new Date(), "yyyy-MM-dd")
        }));

    const todayProjects = allProjectsMapped
        .filter(isTodayProject)
        .map((row: any, idx: number) => ({ ...row, no: idx + 1 }));

  const pendingProjects = allProjectsMapped
        .map((row: any, idx: number) => ({ ...row, no: idx + 1 }));

    const completedProjects = ((completedQaData as any)?.data || []).map((p: any, idx: number) => ({
        no: idx + 1,
        department: p.departmentType || "",
        company: p.companyName || "N/A",
        tasker: p.assignee?.name || "Posting Executive",
        project: p.name || p.title,
        status: "Complete",
        qty: p.qty != null && Number(p.qty) > 0 ? String(p.qty) : "-",
        invoiceNumber: p.invoiceNumber ? `#${p.invoiceNumber}` : "-",
        time: p.qaReviewedAt
            ? new Date(p.qaReviewedAt).toLocaleString("en-PK", { timeZone: "Asia/Karachi", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true })
            : "N/A",
        vmComment: p.vmComment || "",
        id: p.taskId,
        links: extractProvidedLinks(p),
        raw: p,
    }));

    const legacyProjects = (legacyQaRes?.data || []).map((p: any, idx: number) => ({
        no: legacyPage * LEGACY_PAGE_SIZE + idx + 1,
        company: p.companyName || "N/A",
        tasker: p.assignee?.name || "Unknown",
        department: p.departmentType || "",
        project: `${p.projectName && p.projectName !== p.title ? `${p.title} — ${p.projectName}` : p.title} (Old DRM #${p.legacyProId})`,
        status: p.managerApproved ? "End · Manager OK" : "End",
        qty: p.qty != null && Number(p.qty) > 0 ? String(p.qty) : "-",
        invoiceNumber: p.invoiceNumber ? `#${p.invoiceNumber}` : "-",
        time: p.executiveSubmittedAt
            ? new Date(p.executiveSubmittedAt).toLocaleString("en-PK", { timeZone: "Asia/Karachi", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true })
            : "N/A",
        vmComment: "",
        id: p.taskId,
        links: p.links || [],
        raw: p,
    }));

    // Today / Pending / Complete are loaded whole: search, department tab and paging
    // happen here. Old DRM is searched, filtered and paged by the server.
    const localRows: any[] =
        projectTab === "today" ? todayProjects
        : projectTab === "pending" ? pendingProjects
        : projectTab === "complete" ? completedProjects
        : [];
    const searchLc = listSearch.trim().toLowerCase();
    const localSearched = searchLc
        ? localRows.filter((r: any) =>
            [r.company, r.tasker, r.project, r.invoiceNumber, r.raw?.legacyProId]
                .some((v) => String(v ?? "").toLowerCase().includes(searchLc)))
        : localRows;
    const deptCounts: Record<string, number> = projectTab === "olddrm"
        ? legacyDeptCounts
        : localSearched.reduce((acc: Record<string, number>, r: any) => {
            acc.all = (acc.all || 0) + 1;
            if (r.department) acc[r.department] = (acc[r.department] || 0) + 1;
            return acc;
        }, { all: 0 } as Record<string, number>);
    const localFiltered = deptTab === "all" ? localSearched : localSearched.filter((r: any) => r.department === deptTab);
    const listTotal = projectTab === "olddrm" ? legacyTotal : localFiltered.length;
    const projectsToDisplay = projectTab === "olddrm"
        ? legacyProjects
        : localFiltered
            .slice(listPage * LIST_PAGE_SIZE, (listPage + 1) * LIST_PAGE_SIZE)
            .map((r: any, i: number) => ({ ...r, no: listPage * LIST_PAGE_SIZE + i + 1 }));
    const DEPT_TABS: { key: typeof deptTab; label: string }[] = [
        { key: "all", label: "All" },
        { key: "PRODUCT_POSTING", label: "PP" },
        { key: "DND", label: "DD" },
        { key: "AI", label: "AI" },
        { key: "SEO_SMM", label: "SEO/SMM" },
    ];
    const isLegacyRow = (row: any) => row?.raw?.source === "legacy";

    return (
        <div className="space-y-4 min-w-0">
            {/* Top Layout: Left 2fr, Right 1fr */}
            <div className="grid grid-cols-1 lg:grid-cols-[2fr,1fr] gap-4">

                {/* Left Column */}
                <div className="space-y-4">
                    {/* Top Selling */}
                    <div className="bg-white rounded-lg border shadow-sm p-4 dark:bg-zinc-900">
                        <div className="flex items-center justify-between mb-4">
                            <h2 className="text-[15px] font-bold text-gray-800 dark:text-zinc-100">Top Selling</h2>
                            <Select value={sellingPeriod} onValueChange={setSellingPeriod}>
                                <SelectTrigger className="w-16 h-7 text-[12px]">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="ALL">All</SelectItem>
                                    <SelectItem value="TD">TD</SelectItem>
                                    <SelectItem value="LD">LD</SelectItem>
                                    <SelectItem value="WK">WK</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="flex gap-4 flex-wrap">
                            <div className="flex-1 cursor-pointer hover:opacity-90 transition-opacity" onClick={() => setProjectTab("today")}>
                                <StatCard label="Total Project" icon={Users} value={qaStatsData?.total ?? 0} />
                            </div>
                            <div className="flex-1 cursor-pointer hover:opacity-90 transition-opacity" onClick={() => setProjectTab("pending")}>
                                <StatCard label="Pending" icon={RefreshCw} value={qaStatsData?.pending ?? 0} />
                            </div>
                            <div className="flex-1 cursor-pointer hover:opacity-90 transition-opacity" onClick={() => setLocation("/pms/status")}>
                                <StatCard label="Complete" icon={Tag} value={qaStatsData?.complete ?? 0} />
                            </div>
                            <div className="flex-1 cursor-pointer hover:opacity-90 transition-opacity" onClick={() => setLocation("/pms/status")}>
                                <StatCard label="Changing" icon={Target} value={qaStatsData?.changing ?? 0} />
                            </div>
                        </div>
                    </div>

                    {/* Project List */}
                    <div className="bg-white rounded-lg border shadow-sm overflow-hidden dark:bg-zinc-900">
                        <div className="flex items-center justify-between px-4 py-3 border-b">
                            <div className="flex items-center gap-2">
                                <h2 className="text-[15px] font-bold text-gray-800 dark:text-zinc-100">Project List</h2>
                                <LayoutDashboard className="h-4 w-4 text-[#00a65a] dark:text-zinc-400" />
                            </div>
                            <div className="flex bg-gray-100 p-1 rounded-lg dark:bg-zinc-900">
                                <button
                                    onClick={() => setProjectTab("today")}
                                    className={`px-6 py-1.5 text-[12px] font-bold rounded-md transition-all ${projectTab === "today" ? "bg-[#00a65a] text-white shadow-sm" : "text-gray-500 dark:text-slate-400 hover:text-gray-700 font-medium"}`}
                                >
                                    Today
                                </button>
                                <button
                                    onClick={() => setProjectTab("pending")}
                                    className={`px-6 py-1.5 text-[12px] font-bold rounded-md transition-all ${projectTab === "pending" ? "bg-[#00a65a] text-white shadow-sm" : "text-gray-500 dark:text-slate-400 hover:text-gray-700 font-medium"}`}
                                >
                                    Pending
                                </button>
                                <button
                                    onClick={() => setProjectTab("complete")}
                                    className={`px-6 py-1.5 text-[12px] font-bold rounded-md transition-all ${projectTab === "complete" ? "bg-[#00a65a] text-white shadow-sm" : "text-gray-500 dark:text-slate-400 hover:text-gray-700 font-medium"}`}
                                >
                                    Complete Project
                                </button>
                                <button
                                    onClick={() => setProjectTab("olddrm")}
                                    className={`px-6 py-1.5 text-[12px] font-bold rounded-md transition-all ${projectTab === "olddrm" ? "bg-[#00a65a] text-white shadow-sm" : "text-gray-500 dark:text-slate-400 hover:text-gray-700 font-medium"}`}
                                >
                                    Old DRM{qaStatsLegacyAll ? ` (${qaStatsLegacyAll})` : ""}
                                </button>
                            </div>
                        </div>
                        {projectTab === "olddrm" && (
                            <p className="px-4 pt-3 text-[12px] text-amber-800 dark:text-amber-300">
                                Tasks the executive ended in old DRM (since 1 Sep 2026) that QA never reviewed and the Verification Manager never closed.
                            </p>
                        )}
                        <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b">
                            <div className="flex bg-gray-100 p-1 rounded-lg dark:bg-zinc-800">
                                {DEPT_TABS.map((d) => (
                                    <button
                                        key={d.key}
                                        onClick={() => setDeptTab(d.key)}
                                        className={`px-3 py-1 text-[12px] font-bold rounded-md transition-all ${deptTab === d.key ? "bg-[#00a65a] text-white shadow-sm" : "text-gray-500 dark:text-slate-400 hover:text-gray-700"}`}
                                    >
                                        {d.label} ({deptCounts[d.key] || 0})
                                    </button>
                                ))}
                            </div>
                            <Input
                                value={listSearch}
                                onChange={(e) => setListSearch(e.target.value)}
                                placeholder="Search company, tasker, project, invoice #"
                                className="h-8 w-64 text-[12px] ml-auto"
                            />
                        </div>
                        <div className="overflow-x-auto">
                            <table className="w-full text-[13px] border-separate border-spacing-0">
                                <thead>
                                    <tr className="bg-[#f8f9fa] border-b dark:bg-zinc-900">
                                        <th className="px-4 py-4 text-left font-bold text-gray-700 w-16 dark:text-zinc-400">No#</th>
                                        <th className="px-4 py-4 text-left font-bold text-gray-700 dark:text-zinc-400 w-[350px]">Detail</th>
                                        <th className="px-4 py-4 text-left font-bold text-gray-700 dark:text-zinc-400">Status/Time</th>
                                        <th className="px-4 py-4 text-left font-bold text-gray-700 dark:text-zinc-400">VM Comment</th>
                                        <th className="px-4 py-4 text-center font-bold text-gray-700 dark:text-zinc-400">Action</th>
                                    </tr>
                                </thead>
                                <tbody className="bg-white dark:bg-zinc-900">
                                    {projectTab === "olddrm" && isLoadingLegacyQa ? (
                                        <TableRowsSkeleton rows={6} cols={5} />
                                    ) : projectsToDisplay.length > 0 ? (
                                        projectsToDisplay.map((row: any) => (
                                            <tr key={row.id || row.no}  className="border-b hover:bg-gray-50/50 dark:hover:bg-zinc-800 transition-colors group">
                                                <td className="px-4 py-6 text-gray-500 align-middle dark:text-zinc-400">
                                                    <div className="flex items-center gap-3">
                                                        <Checkbox className="rounded shadow-none border-gray-300 data-[state=checked]:bg-[#00a65a] data-[state=checked]:border-[#00a65a] dark:border-zinc-800" />
                                                        <span className="font-medium">{row.no}</span>
                                                    </div>
                                                </td>
                                                <td className="px-4 py-6 align-middle">
                                                    <div className="space-y-1">
                                                        <div className="flex gap-1.5"><span className="font-black text-gray-800 dark:text-zinc-100">Company:</span> <span className="text-gray-500 font-bold uppercase dark:text-zinc-400">{row.company}</span></div>
                                                        <div className="flex gap-1.5"><span className="font-black text-gray-800 dark:text-zinc-100">Tasker:</span> <span className="text-gray-500 font-bold dark:text-zinc-400">{row.tasker}</span></div>
                                                        <div className="flex gap-1.5"><span className="font-black text-gray-800 dark:text-zinc-100">Project:</span> <span className="text-gray-500 font-bold dark:text-zinc-400">{row.project}</span></div>
                                                        <div className="flex gap-1.5"><span className="font-black text-gray-800 dark:text-zinc-100">Qty:</span> <span className="text-gray-500 font-bold dark:text-zinc-400">{row.qty}</span></div>
                                                        <div className="flex gap-1.5"><span className="font-black text-gray-800 dark:text-zinc-100">Invoice:</span> <span className="text-gray-500 font-bold dark:text-zinc-400">{row.invoiceNumber}</span></div>
                                                    </div>
                                                </td>
                                                <td className="px-4 py-6 align-middle">
                                                    <div className="flex items-center gap-2">
                                                        <span className="px-4 py-1 rounded-full text-[12px] font-bold bg-gray-100 text-gray-500 border border-gray-200 dark:text-zinc-400 dark:border-zinc-800 dark:bg-zinc-900">
                                                            {row.status || "Complete"}
                                                        </span>
                                                        <span className="text-gray-400">/</span>
                                                        <span className="text-gray-500 font-bold dark:text-zinc-400">{row.time || format(new Date(), "yyyy-MM-dd")}</span>
                                                    </div>
                                                </td>
                                                <td className="px-4 py-6 align-middle">
                                                    <div className="text-[13px] text-red-500 font-bold whitespace-pre-wrap max-w-[200px]">
                                                        {row.vmComment || "-"}
                                                    </div>
                                                </td>
                                                <td className="px-4 py-6 align-middle">
                                                    <div className="flex items-center justify-center gap-4">
                                                        {!isLegacyRow(row) && (<>
                                                        <Database
                                                            className="h-5 w-5 text-[#00a65a] cursor-pointer hover:scale-110 transition-transform dark:text-zinc-400"
                                                            onClick={() => openDetailDialog(row)}
                                                        />
                                                        <Tag
                                                            className="h-5 w-5 text-[#00a65a] -rotate-45 cursor-pointer hover:scale-110 transition-transform dark:text-zinc-400"
                                                            onClick={() => openLinksDialog(row)}
                                                        />
                                                        </>)}
                                                        {isLegacyRow(row) && row.links?.length > 0 && (
                                                            <a href={row.links[0]} target="_blank" rel="noreferrer" title={row.links.join("\n")}>
                                                                <Tag className="h-5 w-5 text-[#00a65a] -rotate-45 hover:scale-110 transition-transform dark:text-zinc-400" />
                                                            </a>
                                                        )}
                                                        {projectTab !== "complete" && (<Send 
                                                            className="h-5 w-5 text-[#00a65a] cursor-pointer hover:scale-110 transition-transform dark:text-zinc-400" 
                                                            onClick={() => openStatusDialog(row)} 
                                                        />)}
                                                    </div>
                                                </td>
                                            </tr>
                                        ))
                                    ) : (
                                        <tr>
                                            <td colSpan={5} className="py-10 text-center text-gray-400 italic font-medium">
                                                {projectTab === "complete" && isLoadingCompletedQa ? "Loading..." : projectTab === "complete" ? "No completed projects yet" : projectTab === "olddrm" ? "No old DRM tasks waiting for QA" : "No projects found"}
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t text-[12px] text-gray-600 dark:text-zinc-400">
                            <span>
                                {listTotal === 0 ? "0" : `${listPage * LIST_PAGE_SIZE + 1}–${Math.min((listPage + 1) * LIST_PAGE_SIZE, listTotal)}`} of {listTotal}
                            </span>
                            <Button size="sm" variant="outline" className="h-7 px-2" disabled={listPage === 0} onClick={() => setListPage((p) => Math.max(0, p - 1))}>Prev</Button>
                            <Button size="sm" variant="outline" className="h-7 px-2" disabled={(listPage + 1) * LIST_PAGE_SIZE >= listTotal} onClick={() => setListPage((p) => p + 1)}>Next</Button>
                        </div>
                    </div>

                    {/* Per-Link Verification — additive, separate from the whole-task
                        queue above. Grouped summary row per (project, tasker) with a
                        "View Links" action opening the individual links, matching
                        qa_vfy_dash.php's own tab exactly. */}
                    <div className="bg-white rounded-lg border shadow-sm overflow-hidden dark:bg-zinc-900">
                        <div className="px-4 py-3 border-b">
                            <h2 className="text-[15px] font-bold text-gray-800 dark:text-zinc-100">Per-Link Verification</h2>
                        </div>
                        <div className="overflow-x-auto">
                            <table className="w-full text-[12px]">
                                <thead>
                                    <tr className="bg-gray-50 dark:bg-zinc-900">
                                        <th className="px-4 py-3 text-left font-bold text-gray-700 dark:text-zinc-400">Company</th>
                                        <th className="px-4 py-3 text-left font-bold text-gray-700 dark:text-zinc-400">Project</th>
                                        <th className="px-4 py-3 text-left font-bold text-gray-700 dark:text-zinc-400">Tasker</th>
                                        <th className="px-4 py-3 text-left font-bold text-gray-700 dark:text-zinc-400">Pending Qty</th>
                                        <th className="px-4 py-3 text-left font-bold text-gray-700 dark:text-zinc-400">QA</th>
                                        <th className="px-4 py-3 text-left font-bold text-gray-700 dark:text-zinc-400">Action</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {isLoadingLinksSummary ? (
                                        <tr><td colSpan={6} className="py-10 text-center text-gray-400 italic font-medium">Loading...</td></tr>
                                    ) : linksSummaryForQa.length === 0 ? (
                                        <tr><td colSpan={6} className="py-10 text-center text-gray-400 italic font-medium">No links waiting for review</td></tr>
                                    ) : (
                                        linksSummaryForQa.map((row: any) => (
                                            <tr key={row.taskId} className="border-b last:border-0 hover:bg-gray-50 dark:hover:bg-zinc-800/50">
                                                <td className="px-4 py-3 font-semibold">{row.companyName}</td>
                                                <td className="px-4 py-3">{row.projectName}</td>
                                                <td className="px-4 py-3">{row.taskerName}</td>
                                                <td className="px-4 py-3">
                                                    <span className="inline-block rounded-full bg-amber-100 text-amber-700 px-2.5 py-0.5 text-[11px] font-bold">
                                                        {row.pendingQty} Unsent
                                                    </span>
                                                </td>
                                                <td className="px-4 py-3 font-bold tabular-nums" style={{ fontSize: "13px" }}>
                                                    <span className="text-emerald-600">{Number(row.approvedQty) || 0}</span>
                                                    <span className="text-gray-400 mx-0.5">/</span>
                                                    <span className="text-red-600">{Number(row.totalQty) || 0}</span>
                                                </td>
                                                <td className="px-4 py-3">
                                                    <Button
                                                        size="sm"
                                                        className="h-7 px-3 bg-[#00a65a] hover:bg-[#00a65a]/90 text-white"
                                                        onClick={() => setLinksModalGroup(row)}
                                                    >
                                                        View Links
                                                    </Button>
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>

                {/* Right Column */}
                <div className="space-y-4">
                    <DashboardPromotionAside
                        title="Promotion Banners"
                        titleClassName="text-[14px] text-gray-800 dark:text-zinc-100 px-4 pt-3"
                        className="bg-white rounded-lg border shadow-sm overflow-hidden p-0 pb-3 dark:bg-zinc-900"
                    />

                    {/* Projects Overview */}
                    <div className="bg-white rounded-lg border shadow-sm dark:bg-zinc-900">
                        <div className="px-4 py-3 border-b">
                            <h2 className="text-[14px] font-bold text-gray-800 dark:text-zinc-100">Projects Overview</h2>
                        </div>
                        <div className="p-4 grid grid-cols-2 gap-2">
                            <SideLink label="Check Duplication" href="/sales/duplicate-checker" />
                            <SideLink label="Add Customer" href="/sales/add-customer" />
                            <SideLink label="Temporary" href="/customer/temporary-contact" />
                            <SideLink label="Over Time" href="/hr/overtime" />
                            <SideLink label="Leave Application" href="/hr/leave-request" />
                            <SideLink label="Remote Application" href="/hr/leave-request?tab=remote" />
                            <SideLink label="Late Minute Adjustment" href="/hr/overtime?tab=late" />
                            <SideLink label="Attendance" href="/hr/attendance" />
                            <SideLink label="Project List" href="/pms/tasks" />
                        </div>
                    </div>

                    {/* Important */}
                    <div className="bg-white rounded-lg border shadow-sm p-4 dark:bg-zinc-900">
                        <h2 className="text-[15px] font-bold text-gray-800 mb-4 dark:text-zinc-100">Important</h2>
                        <div className="space-y-2">
                            <button onClick={() => setLocation("/drm/delay-project")} className="w-full flex justify-between items-center py-1.5 border-b border-gray-100 last:border-0 hover:opacity-80 transition-opacity dark:border-zinc-800">
                                <span className="text-gray-600 font-medium text-[13px] dark:text-zinc-300">Delay Projects</span>
                                <span className="text-gray-900 font-bold text-[13px] dark:text-zinc-100">{hodImportantStats?.data?.delayProjects ?? 0}</span>
                            </button>
                            <button onClick={() => setLocation("/drm/online-form")} className="w-full flex justify-between items-center py-1.5 border-b border-gray-100 last:border-0 hover:opacity-80 transition-opacity dark:border-zinc-800">
                                <span className="text-gray-600 font-medium text-[13px] dark:text-zinc-300">Notice</span>
                                <span className="text-gray-900 font-bold text-[13px] dark:text-zinc-100">
                                    {Array.isArray(noticesData) ? noticesData.filter((n: any) => n.status === "Active").length : 0}
                                </span>
                            </button>
                            {isSupportModuleEnabled() && (
                            <button onClick={() => setLocation("/support/complaints")} className="w-full flex justify-between items-center py-1.5 border-b border-gray-100 last:border-0 hover:opacity-80 transition-opacity dark:border-zinc-800">
                                <span className="text-gray-600 font-medium text-[13px] dark:text-zinc-300">Complaints</span>
                                <span className="text-gray-900 font-bold text-[13px] dark:text-zinc-100">
                                    {Array.isArray(supportTicketsData) ? supportTicketsData.filter((t: any) => t.status === "Open" || t.status === "InProgress").length : 0}
                                </span>
                            </button>
                            )}
                            {/* NOTE: "Event" has no backing entity anywhere in the schema (no events table/endpoint exists in this codebase),
                                unlike Delay Projects/Notice/Complaints above which now read real data. Left as the pre-existing
                                placeholder pending a decision on what "Event" should actually count. */}
                            <button onClick={() => setLocation("/training")} className="w-full flex justify-between items-center py-1.5 border-b border-gray-100 last:border-0 hover:opacity-80 transition-opacity dark:border-zinc-800">
                                <span className="text-gray-600 font-medium text-[13px] dark:text-zinc-300">Event</span>
                                <span className="text-gray-900 font-bold text-[13px] dark:text-zinc-100">99</span>
                            </button>
                            <div className="flex justify-between items-center py-1.5 border-b border-gray-100 last:border-0 dark:border-zinc-800">
                                <span className="text-gray-600 font-medium text-[13px] dark:text-zinc-300">Login Time</span>
                                <span className="text-[#00a65a] font-bold text-[13px] dark:text-zinc-400">{new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {/* Bottom: Changing Projects */}
            <div className="bg-white rounded-lg border shadow-sm dark:bg-zinc-900">
                <div className="flex items-center justify-between px-4 py-4 border-b">
                    <h2 className="text-[16px] font-bold text-gray-800 dark:text-zinc-100">Changing Projects</h2>
                </div>
                <div className="p-4 space-y-4">
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2 text-[13px] text-gray-600 dark:text-zinc-300">
                            <span>Show</span>
                            <Select value={entriesCount} onValueChange={setEntriesCount}>
                                <SelectTrigger className="w-16 h-8 text-[12px]">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="10">10</SelectItem>
                                    <SelectItem value="25">25</SelectItem>
                                    <SelectItem value="50">50</SelectItem>
                                </SelectContent>
                            </Select>
                            <span>entries</span>
                        </div>
                        <div className="flex items-center gap-2">
                            <span className="text-[13px] text-gray-600 dark:text-zinc-300">Search:</span>
                            <div className="relative">
                                <SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
                                <input
                                    type="text"
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                    placeholder="Search company, project..."
                                    className="h-8 w-48 pl-8 pr-3 text-[12px] border rounded-md focus:outline-none focus:ring-1 focus:ring-[#00a65a]"
                                />
                            </div>
                        </div>
                    </div>

                    <div className="overflow-x-auto">
                        <table className="w-full text-[13px]">
                            <thead>
                                <tr className="bg-gray-50 border-b dark:bg-zinc-900">
                                    <th className="px-4 py-3 text-left font-semibold text-gray-600 border-x first:border-l-0 dark:text-zinc-300">No#</th>
                                    <th className="px-4 py-3 text-left font-semibold text-gray-600 border-x dark:text-zinc-300">Company</th>
                                    <th className="px-4 py-3 text-left font-semibold text-gray-600 border-x dark:text-zinc-300">Tasker</th>
                                    <th className="px-4 py-3 text-left font-semibold text-gray-600 border-x dark:text-zinc-300">Project</th>
                                    <th className="px-4 py-3 text-left font-semibold text-gray-600 border-x dark:text-zinc-300">Status</th>
                                    <th className="px-4 py-3 text-left font-semibold text-gray-600 border-x dark:text-zinc-300">Detail</th>
                                    <th className="px-4 py-3 text-left font-semibold text-gray-600 border-x dark:text-zinc-300">Time</th>
                                    <th className="px-4 py-3 text-left font-semibold text-gray-600 border-x last:border-r-0 text-center dark:text-zinc-300">Action</th>
                                </tr>
                            </thead>
                            <tbody>
                                {isLoadingChanging ? (
                                    <tr>
                                        <td colSpan={8} className="px-4 py-8 text-center text-gray-400">
                                            Loading changing projects…
                                        </td>
                                    </tr>
                                ) : filteredChangingProjects.length === 0 ? (
                                    <tr>
                                        <td colSpan={8} className="px-4 py-8 text-center text-gray-400">
                                            No matching records found.
                                        </td>
                                    </tr>
                                ) : (
                                    filteredChangingProjects.map((row: ProjectRow & { legacyReadOnly?: boolean }) => (
                                        <tr key={row.no} className="border-b hover:bg-gray-50 transition-colors dark:hover:bg-zinc-800">
                                            <td className="px-4 py-3 text-gray-500 dark:text-zinc-400">{row.no}</td>
                                            <td className="px-4 py-3 font-medium text-gray-800 uppercase dark:text-zinc-100">{row.company}</td>
                                            <td className="px-4 py-3 text-gray-600 dark:text-zinc-300">{row.tasker}</td>
                                            <td className="px-4 py-3 text-gray-600 dark:text-zinc-300">{row.project}</td>
                                            <td className="px-4 py-3">
                                                <span className="px-3 py-1 rounded-full text-[11px] font-medium bg-gray-100 text-gray-600 border border-gray-200 dark:text-zinc-300 dark:border-zinc-800 dark:bg-zinc-900">
                                                    {row.status}
                                                </span>
                                            </td>
                                            <td className="px-4 py-3">
                                                <Database className="h-4 w-4 text-[#00a65a] cursor-pointer dark:text-zinc-400" onClick={() => openDetailDialog(row)} />
                                            </td>
                                            <td className="px-4 py-3 text-gray-500 font-medium dark:text-zinc-400">{row.time}</td>
                                            <td className="px-4 py-3 text-center">
                                                {row.legacyReadOnly ? (
                                                    <span className="text-[11px] text-gray-400 font-medium">Legacy</span>
                                                ) : (
                                                    <button
                                                        onClick={() => openStatusDialog(row)}
                                                        className="text-[#00a65a] hover:bg-emerald-50 p-1 rounded-full transition-colors dark:text-zinc-400"
                                                    >
                                                        <ChevronRight className="h-5 w-5" />
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>

                {/* Project Status Dialog */}
                <Dialog open={isStatusDialogOpen} onOpenChange={setIsStatusDialogOpen}>
                    <DialogContent className="max-w-[550px] p-0 overflow-hidden border border-gray-100 shadow-xl bg-white rounded-lg dark:bg-zinc-900 dark:border-zinc-800">
                        <DialogHeader className="px-6 py-5 flex flex-row items-center justify-between border-b border-gray-100 dark:border-zinc-800">
                            <DialogTitle className="text-[18px] font-semibold text-gray-600 dark:text-zinc-300">Project Status</DialogTitle>
                            {/* Radix UI typically adds its own close button, but if you need a custom one here, we disable default using CSS or just rely on default. Assuming default X works per shadcn standard. */}
                        </DialogHeader>

                        <div className="px-6 py-4 bg-white space-y-4 dark:bg-zinc-900">
                            <div className="grid grid-cols-2 gap-4">
                                <div className="space-y-1.5">
                                    <Label className="text-[13px] font-semibold text-gray-600 dark:text-zinc-300">Company</Label>
                                    <Input
                                        readOnly
                                        value={selectedProject?.company || "ATTRACTIVE FASHION"}
                                        className="bg-[#f0f2f5]/50 border-gray-200 text-gray-600 h-10 text-[13px] dark:text-zinc-300 dark:border-zinc-800"
                                    />
                                </div>
                                <div className="space-y-1.5">
                                    <Label className="text-[13px] font-semibold text-gray-600 dark:text-zinc-300">Project</Label>
                                    <Input
                                        readOnly
                                        value={selectedProject?.project || "Alibaba Minisite"}
                                        className="bg-[#f0f2f5]/50 border-gray-200 text-gray-600 h-10 text-[13px] dark:text-zinc-300 dark:border-zinc-800"
                                    />
                                </div>
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                                <div className="space-y-1.5">
                                    <Label className="text-[13px] font-semibold text-gray-600 dark:text-zinc-300">Status</Label>
                                    <Popover open={isStatusOpen} onOpenChange={setIsStatusOpen}>
                                        <PopoverTrigger asChild>
                                            <Button
                                                variant="outline"
                                                role="combobox"
                                                aria-expanded={isStatusOpen}
                                                className="w-full justify-between h-10 border-gray-200 text-gray-500 font-normal px-3 bg-white text-[13px] dark:bg-zinc-900 dark:text-zinc-400 dark:border-zinc-800"
                                            >
                                                {statusValue || "Choose..."}
                                                <ChevronRight className={`ml-2 h-4 w-4 shrink-0 opacity-50 transition-transform ${isStatusOpen ? "rotate-90" : ""}`} />
                                            </Button>
                                        </PopoverTrigger>
                                        <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0 shadow-xl border-gray-100 dark:border-zinc-800" align="start">
                                            <Command className="rounded-lg">
                                                <div className="p-2 border-b bg-white dark:bg-zinc-900">
                                                    <CommandInput placeholder="" className="h-9 border border-gray-200 rounded px-2 text-[13px] bg-white outline-none dark:bg-zinc-900 dark:border-zinc-800" />
                                                </div>
                                                <CommandList>
                                                    <div className="px-3 py-2 text-[12px] font-bold text-gray-400">Person</div>
                                                    <CommandItem
                                                        value="Choose..."
                                                        onSelect={() => {
                                                            setStatusValue("Choose...");
                                                            setIsStatusOpen(false);
                                                        }}
                                                        className="px-3 py-2 text-[13px] text-gray-500 cursor-pointer hover:bg-gray-50 dark:hover:bg-zinc-800 dark:text-zinc-400"
                                                    >
                                                        Choose...
                                                    </CommandItem>
                                                    <CommandItem
                                                        value="Complete"
                                                        onSelect={() => {
                                                            setStatusValue("Complete");
                                                            setIsStatusOpen(false);
                                                        }}
                                                        className={`px-3 py-2 text-[13px] cursor-pointer ${statusValue === "Complete" ? "bg-[#00a65a] text-white font-semibold" : "text-gray-600 dark:text-slate-300 hover:bg-emerald-50"}`}
                                                    >
                                                        Complete
                                                    </CommandItem>
                                                    {!isLegacyRow(selectedProject) && <CommandItem
                                                        value="Changing"
                                                        onSelect={() => {
                                                            setStatusValue("Changing");
                                                            setIsStatusOpen(false);
                                                        }}
                                                        className={`px-3 py-2 text-[13px] cursor-pointer ${statusValue === "Changing" ? "bg-[#00a65a] text-white font-semibold" : "text-gray-600 dark:text-slate-300 hover:bg-emerald-50"}`}
                                                    >
                                                        Changing
                                                    </CommandItem>}
                                                </CommandList>
                                            </Command>
                                        </PopoverContent>
                                    </Popover>
                                </div>
                                <div className="space-y-1.5">
                                    <Label className="text-[13px] font-semibold text-gray-600 dark:text-zinc-300">Project Level</Label>
                                    <Popover open={isLevelOpen} onOpenChange={setIsLevelOpen}>
                                        <PopoverTrigger asChild>
                                            <Button
                                                variant="outline"
                                                role="combobox"
                                                aria-expanded={isLevelOpen}
                                                className="w-full justify-between h-10 border-gray-200 text-gray-500 font-normal px-3 bg-white text-[13px] dark:bg-zinc-900 dark:text-zinc-400 dark:border-zinc-800"
                                            >
                                                {levelValue || "Choose..."}
                                                <ChevronRight className={`ml-2 h-4 w-4 shrink-0 opacity-50 transition-transform ${isLevelOpen ? "rotate-90" : ""}`} />
                                            </Button>
                                        </PopoverTrigger>
                                        <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0 shadow-xl border-gray-100 dark:border-zinc-800" align="start">
                                            <Command className="rounded-lg">
                                                <div className="p-2 border-b bg-white dark:bg-zinc-900">
                                                    <CommandInput placeholder="" className="h-9 border border-gray-200 rounded px-2 text-[13px] bg-white outline-none dark:bg-zinc-900 dark:border-zinc-800" />
                                                </div>
                                                <CommandList className="max-h-[250px]">
                                                    <div className="px-3 py-2 text-[12px] font-bold text-gray-400">Person</div>
                                                    <CommandItem
                                                        value="Choose..."
                                                        onSelect={() => {
                                                            setLevelValue("Choose...");
                                                            setIsLevelOpen(false);
                                                        }}
                                                        className="px-3 py-2 text-[13px] text-gray-500 cursor-pointer hover:bg-gray-50 dark:hover:bg-zinc-800 dark:text-zinc-400"
                                                    >
                                                        Choose...
                                                    </CommandItem>
                                                    {["Excellent", "Very Good", "Good", "Normal", "Very Poor"].map((lvl) => (
                                                        <CommandItem
                                                            key={lvl}
                                                            value={lvl}
                                                            onSelect={() => {
                                                                setLevelValue(lvl);
                                                                setIsLevelOpen(false);
                                                            }}
                                                            className={`px-3 py-2 text-[13px] cursor-pointer ${levelValue === lvl ? "bg-[#00a65a] text-white font-semibold" : "text-gray-600 dark:text-slate-300 hover:bg-emerald-50"}`}
                                                        >
                                                            {lvl}
                                                        </CommandItem>
                                                    ))}
                                                </CommandList>
                                            </Command>
                                        </PopoverContent>
                                    </Popover>
                                </div>
                            </div>

                            <div className="space-y-1.5">
                                <Label className="text-[13px] font-semibold text-gray-600 dark:text-zinc-300">Comment</Label>
                                <Textarea
                                    value={remarksValue}
                                    onChange={(e) => setRemarksValue(e.target.value)}
                                    className="min-h-[100px] border-gray-200 focus:ring-[#00a65a] focus:border-[#00a65a] resize-none dark:border-zinc-800"
                                    placeholder="Enter your QA remarks or feedback here..."
                                />
                            </div>
                        </div>

                        <div className="bg-white px-6 py-4 flex justify-end gap-3 border-t border-gray-50 dark:bg-zinc-900 dark:border-zinc-800">
                            <Button
                                variant="secondary"
                                onClick={() => setIsStatusDialogOpen(false)}
                                className="bg-[#f0f2f5] hover:bg-gray-200 text-black px-6 font-medium shadow-none h-9 text-[14px] dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                            >
                                Close
                            </Button>
                            <Button
                                onClick={() => {
                                    // Stage 3: QA review is backend-driven only. The
                                    // qa-review endpoint transitions the workflow phase
                                    // (complete -> VERIFICATION_PENDING, return ->
                                    // RETURNED_FOR_CHANGE) and notifies downstream roles;
                                    // no localStorage handoff queues are written.
                                    if (selectedProject?.id && isLegacyRow(selectedProject)) {
                                        legacyQaCompleteMutation.mutate({ taskId: selectedProject.id, remarks: remarksValue, level: levelValue });
                                    } else if (selectedProject?.id) {
                                        qaReviewMutation.mutate({
                                            taskId: selectedProject?.id,
                                            action: statusValue === "Changing" ? "return" : "complete",
                                            remarks: remarksValue,
                                            level: levelValue,
                                        });
                                    } else {
                                        setIsStatusDialogOpen(false);
                                        setStatusValue("");
                                        setLevelValue("");
                                        setRemarksValue("");
                                    }
                                }}
                                disabled={!selectedProject || !statusValue || qaReviewMutation.isPending || legacyQaCompleteMutation.isPending}
                                className="bg-[#00a65a] hover:bg-[#008d4c] text-white px-6 font-medium shadow-none h-9 text-[14px]"
                            >
                                {qaReviewMutation.isPending || legacyQaCompleteMutation.isPending ? "Saving..." : "Save"}
                            </Button>
                        </div>
                    </DialogContent>
                </Dialog>

                {/* Projects Overview Dialog */}
                <Dialog open={isDetailDialogOpen} onOpenChange={setIsDetailDialogOpen}>
                    <DialogContent className="max-w-[1100px] p-0 overflow-hidden border border-gray-100 shadow-2xl bg-[#eff2f6] rounded-md dark:border-zinc-800 dark:bg-zinc-900">
                        <DialogHeader className="bg-white px-8 py-5 flex flex-row items-center justify-between shadow-sm dark:bg-zinc-900">
                            <DialogTitle className="text-[15px] font-bold text-gray-600 uppercase tracking-wide dark:text-zinc-300">Projects Overview</DialogTitle>
                        </DialogHeader>

                        <div className="p-6">
                            <div className="grid grid-cols-1 lg:grid-cols-[1fr,350px] gap-6">
                                {/* Left Side: Summary & Details */}
                                <div className="bg-white rounded-md shadow-sm p-8 max-h-[70vh] overflow-y-auto dark:bg-zinc-900">
                                    <div className="flex items-start justify-between">
                                        <div className="flex items-center gap-4">
                                            {/* Stylized Logo for Company */}
                                            <div className="w-14 h-14 bg-white rounded-md flex items-center justify-center dark:bg-zinc-900">
                                              <img src="https://images.crunchbase.com/image/upload/c_pad,h_256,w_256,f_auto,q_auto:eco,dpr_1/b3c7bd127fc1800de1a4" alt="logo" className="w-full h-full object-contain" />
                                            </div>
                                            <div>
                                                <h3 className="text-[17px] font-medium text-gray-800 uppercase tracking-wide dark:text-zinc-100">{projectDetails?.project?.companyName || detailProject?.company || "N/A"}</h3>
                                                <p className="text-[13px] text-gray-400 mt-1">{detailProject?.tasker || "N/A"}</p>
                                            </div>
                                        </div>
                                        <div className="flex items-start gap-2 pt-1 border-l pl-4 border-gray-100 dark:border-zinc-800">
                                            <Calendar className="h-[18px] w-[18px] text-[#00a65a] mt-[1px] dark:text-zinc-400" />
                                            <div>
                                                <p className="text-[14px] font-bold text-gray-600 dark:text-zinc-300">Upload Date</p>
                                                <p className="text-[12px] text-gray-400 font-medium whitespace-nowrap mt-1">
                                                    {(() => {
                                                        const rawDate = projectDetails?.createdAt || projectDetails?.project?.createdAt || detailProject?.raw?.createdAt;
                                                        if (!rawDate) return "N/A";
                                                        const d = new Date(rawDate);
                                                        return isNaN(d.getTime()) ? "N/A" : format(d, "dd MMM yyyy hh:mm a");
                                                    })()}
                                                </p>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="space-y-4 pt-10">
                                        <h4 className="text-[16px] font-bold text-gray-700 dark:text-zinc-400">Project Details :</h4>
                                        <div className="grid gap-3.5 pl-1">
                                            <DetailRow label="Product_detail_add" value={projectDetails?.project?.id ? projectDetails.project.id.slice(0, 8) : "N/A"} />
                                            <DetailRow label="Company" value={projectDetails?.project?.companyName || detailProject?.company || "N/A"} />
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
                                </div>

                                {/* Right Side: Attached Files */}
                                <div className="bg-white rounded-md shadow-sm p-6 max-h-[200px] overflow-y-auto dark:bg-zinc-900">
                                    <h4 className="text-[14px] font-bold text-gray-700 mb-6 dark:text-zinc-400">
                                        Attached Files
                                    </h4>
                                    <div className="space-y-4">
                                        {attachedDocuments.length > 0 ? (
                                            attachedDocuments.map((doc: any) => (
                                                <a
                                                    key={doc.id}
                                                    href={doc.documentUrl || projectDetails?.evidenceUrl || "#"}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    download
                                                    className="flex items-center justify-between p-3.5 bg-white rounded-md border shadow-sm group hover:border-[#00a65a] transition-all cursor-pointer no-underline dark:bg-zinc-900"
                                                >
                                                    <div className="flex items-center gap-3">
                                                        <div className="w-10 h-10 bg-blue-100 text-blue-500 rounded-full flex items-center justify-center">
                                                            <FileText className="h-5 w-5" />
                                                        </div>
                                                        <div>
                                                            <p className="text-[13px] font-semibold text-gray-800 dark:text-zinc-100">
                                                                {doc.documentUrl ? doc.documentUrl.split('/').pop() : "Document"}
                                                            </p>
                                                            <p className="text-[11px] text-gray-400 mt-0.5">Status: {doc.status || "N/A"}</p>
                                                        </div>
                                                    </div>
                                                    <div className="text-gray-400 group-hover:text-[#00a65a] transition-colors pr-2">
                                                        <Download className="h-4 w-4" />
                                                    </div>
                                                </a>
                                            ))
                                        ) : projectDetails?.evidenceUrl ? (
                                            <a
                                                href={projectDetails.evidenceUrl}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                download
                                                className="flex items-center justify-between p-3.5 bg-white rounded-md border shadow-sm group hover:border-[#00a65a] transition-all cursor-pointer no-underline dark:bg-zinc-900"
                                            >
                                                <div className="flex items-center gap-3">
                                                    <div className="w-10 h-10 bg-blue-100 text-blue-500 rounded-full flex items-center justify-center">
                                                        <FileText className="h-5 w-5" />
                                                    </div>
                                                    <p className="text-[13px] font-semibold text-gray-800 dark:text-zinc-100">Evidence File</p>
                                                </div>
                                                <div className="text-gray-400 group-hover:text-[#00a65a] transition-colors pr-2">
                                                    <Download className="h-4 w-4" />
                                                </div>
                                            </a>
                                        ) : (
                                            <div className="py-6 text-center text-gray-400 italic text-[13px]">
                                                No attached files uploaded yet.
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </DialogContent>
                </Dialog>

                {/* Links Dialog */}
                <Dialog open={isLinksDialogOpen} onOpenChange={setIsLinksDialogOpen}>
                    <DialogContent className="max-w-[800px] p-0 overflow-hidden border border-gray-100 shadow-xl bg-white rounded-lg dark:bg-zinc-900 dark:border-zinc-800">
                        <DialogHeader className="px-6 py-4 flex flex-row items-center justify-between border-b border-gray-100 dark:border-zinc-800">
                            <DialogTitle className="text-[20px] font-semibold text-[#545a6d] dark:text-zinc-400">Links</DialogTitle>
                        </DialogHeader>

                        <div className="p-8 max-h-[70vh] overflow-y-auto bg-white dark:bg-zinc-900">
                            <div className="space-y-4">
                                {(() => {
                                    const evidenceLinks = (() => {
                                        // Real submitted links first — this is what the executive
                                        // actually sent (see submittedTaskLinks above). The other
                                        // three checks below are legacy fields nothing writes to
                                        // anymore, kept only as a fallback for any old data shaped
                                        // that way.
                                        if (submittedTaskLinks.length > 0) {
                                            return submittedTaskLinks.map((f: any) => ({
                                                url: f.description,
                                                label: null
                                            }));
                                        }
                                        if (linksProject?.raw?.evidenceLinks && linksProject.raw.evidenceLinks.length > 0) {
                                            return linksProject.raw.evidenceLinks.map((link: any) => ({
                                                url: link.url,
                                                label: link.label || null
                                            }));
                                        }
                                        if (linksProject?.links && linksProject.links.length > 0) {
                                            return linksProject.links.map((url: string) => ({
                                                url,
                                                label: null
                                            }));
                                        }
                                        if (linksProject?.qaLinks) {
                                            const urlList = typeof linksProject.qaLinks === 'string'
                                                ? linksProject.qaLinks.split('\n').map((l: string) => l.trim()).filter(Boolean)
                                                : (Array.isArray(linksProject.qaLinks) ? linksProject.qaLinks : []);
                                            if (urlList.length > 0) {
                                                return urlList.map((url: string) => ({
                                                    url,
                                                    label: null
                                                }));
                                            }
                                        }
                                        return null;
                                    })();

                                    if (evidenceLinks && evidenceLinks.length > 0) {
                                        return evidenceLinks.map((link: any, idx: number) => (
                                            <div key={idx} className="flex items-start gap-1.5 text-[15px] font-medium leading-relaxed">
                                                <span className="text-gray-500 dark:text-zinc-400">{idx + 1}.</span>
                                                <div className="flex-1 min-w-0">
                                                    {link.label && (
                                                        <span className="text-gray-400 dark:text-zinc-500 mr-2 font-bold bg-gray-100 dark:bg-zinc-800 px-1.5 py-0.5 rounded text-[12px] uppercase">
                                                            {link.label}
                                                        </span>
                                                    )}
                                                    <a
                                                        href={link.url.startsWith('http') ? link.url : `https://${link.url}`}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        className="text-[#00a65a] hover:underline break-all dark:text-zinc-400 font-semibold"
                                                    >
                                                        {link.url}
                                                    </a>
                                                </div>
                                            </div>
                                        ));
                                    } else {
                                        return (
                                            <div className="py-6 text-center text-gray-400 dark:text-zinc-500 italic">
                                                No evidence links have been submitted for this task yet.
                                            </div>
                                        );
                                    }
                                })()}
                            </div>

                            {linksProject?.id && (
                                <div className="mt-6">
                                    <WorkflowTimeline taskId={linksProject.id} module="product-posting" />
                                </div>
                            )}
                        </div>
                    </DialogContent>
                </Dialog>

                <Dialog open={!!linksModalGroup} onOpenChange={(o) => !o && setLinksModalGroup(null)}>
                    <DialogContent className="max-w-2xl">
                        <DialogHeader>
                            <DialogTitle>
                                Links — {linksModalGroup?.companyName} / {linksModalGroup?.projectName} / {linksModalGroup?.taskerName}
                            </DialogTitle>
                        </DialogHeader>
                        <div className="max-h-[60vh] overflow-y-auto">
                            <table className="w-full text-[12px]">
                                <thead>
                                    <tr className="bg-gray-50 dark:bg-zinc-900">
                                        <th className="px-3 py-2 text-left font-bold text-gray-700 dark:text-zinc-400">Link</th>
                                        <th className="px-3 py-2 text-left font-bold text-gray-700 dark:text-zinc-400">Action</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {isLoadingQaTaskLinks ? (
                                        <tr><td colSpan={2} className="py-8 text-center text-gray-400 italic font-medium">Loading...</td></tr>
                                    ) : qaTaskLinks.length === 0 ? (
                                        <tr><td colSpan={2} className="py-8 text-center text-gray-400 italic font-medium">No links waiting for review</td></tr>
                                    ) : (
                                        qaTaskLinks.map((link: any) => (
                                            <tr key={link.id} className="border-b last:border-0 hover:bg-gray-50 dark:hover:bg-zinc-800/50">
                                                <td className="px-3 py-2 max-w-[320px] truncate">
                                                    <a href={link.link} target="_blank" rel="noopener noreferrer" className="text-[#00a65a] underline">{link.link}</a>
                                                </td>
                                                <td className="px-3 py-2">
                                                    <div className="flex items-center gap-2">
                                                        <Button
                                                            size="sm"
                                                            className="h-7 px-3 bg-[#00a65a] hover:bg-[#00a65a]/90 text-white"
                                                            disabled={approveLinkMutation.isPending}
                                                            onClick={() => approveLinkMutation.mutate(link.id)}
                                                        >
                                                            Approve
                                                        </Button>
                                                        <Button
                                                            size="sm"
                                                            variant="destructive"
                                                            className="h-7 px-3"
                                                            onClick={() => { setRejectLinkTarget(link); setRejectComment(""); setRejectImage(null); }}
                                                        >
                                                            Reject
                                                        </Button>
                                                    </div>
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </DialogContent>
                </Dialog>

                <Dialog open={!!rejectLinkTarget} onOpenChange={(o) => !o && setRejectLinkTarget(null)}>
                    <DialogContent>
                        <DialogHeader><DialogTitle>Reject Link</DialogTitle></DialogHeader>
                        <div className="space-y-3">
                            <div>
                                <p className="text-[13px] font-medium mb-1">Reason for rejection</p>
                                <Textarea
                                    rows={3}
                                    value={rejectComment}
                                    onChange={(e) => setRejectComment(e.target.value)}
                                    placeholder="Enter the reason for rejection"
                                />
                            </div>
                            <div>
                                <p className="text-[13px] font-medium mb-1">Proof image (required)</p>
                                <input
                                    type="file"
                                    accept="image/*"
                                    onChange={(e) => setRejectImage(e.target.files?.[0] ?? null)}
                                    className="text-[13px]"
                                />
                            </div>
                        </div>
                        <DialogFooter>
                            <Button
                                variant="destructive"
                                disabled={rejectLinkMutation.isPending || !rejectComment.trim() || !rejectImage}
                                onClick={() => {
                                    if (!rejectLinkTarget || !rejectImage || !rejectComment.trim()) return;
                                    rejectLinkMutation.mutate({ id: rejectLinkTarget.id, comment: rejectComment.trim(), image: rejectImage });
                                }}
                            >
                                {rejectLinkMutation.isPending ? "Rejecting..." : "Reject"}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            </div>
        </div>
    );
}

function DetailRow({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex items-center gap-3 text-[14px]">
            <span className="font-bold text-gray-600 min-w-[150px] dark:text-zinc-300">{label}</span>
            <span className="text-gray-400">&gt;</span>
            <span className="text-gray-700 font-medium dark:text-zinc-400">{value}</span>
        </div>
    );
}
