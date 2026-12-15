import { useState, useEffect, useRef, useMemo, type RefObject, type MutableRefObject } from "react";
import { useModuleData } from "@/hooks/use-module-data";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CalendarIcon, Play, ArrowUpCircle, Clock, PlayCircle, Eye, Plus, Briefcase, Download, FileText, TimerReset, Upload, Paperclip } from "lucide-react";
import { roleCanExecutePmsTasks, roleCanAssignPmsTasks } from "@/lib/pms-task-permissions";
import { PredefineTaskModal, PredefinedTaskTitleInput, templateDepartmentOf } from "@/components/predefined-tasks";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { apiRequestJson } from "@/lib/queryClient";
import { ProjectDocsButton } from "@/components/project-docs-button";
import { assertAllTaskLinksUnique, normalizeTaskLinkKey } from "@/lib/task-link-utils";

// Same "links inside task.notes" parsing already used inline in the Working
// Links table column — pulled out here so the Files modal's "Provided
// Files" panel can show the same data without duplicating the parse logic
// at both call sites from scratch.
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

// How many links the manager required for this task — task.notes.links (new
// tasks) or, for tasks assigned before that field existed, a numeric "Links:
// N" tail on task.description. Returns null when no clean count is
// available (e.g. legacy tasks where the manager pasted an actual URL into
// the Links field instead of a count) — callers should hide the raw
// description tail from the executive either way rather than show it.
const SHOW_OVERTIME_BUTTON = false;

function getRequiredLinksCount(task: any): number | null {
    // Backend-resolved total (also covers old-DRM tasks, whose total is the task name, e.g. "200 products").
    const resolved = Number(task?.requiredLinks);
    if (Number.isFinite(resolved) && resolved > 0) return resolved;
    try {
        if (task?.notes) {
            const n = Number(JSON.parse(task.notes)?.links);
            if (Number.isFinite(n) && n > 0) return n;
        }
    } catch (e) { }
    const match = /links:\s*(\S+)/i.exec(task?.description || "");
    if (match) {
        const n = Number(match[1]);
        if (Number.isFinite(n) && n > 0) return n;
    }
    return null;
}

// Strips a trailing "Links: <value>" tail off the task description — used so
// the Product Posting executive's own task list never surfaces the raw
// working-link URL the manager typed at assignment time (see
// getRequiredLinksCount above for why that value isn't always a clean count).
function stripLinksTail(description: string | null | undefined): string {
    if (!description) return "";
    return description.replace(/\n*\s*links:\s*\S+\s*$/i, "").trim();
}

// task.rejectionNotes is JSON ({"reason": "..."}) written by
// pms-transition.service.ts's changeTaskStatus() when a manager rejects a
// task back to the executive (GET /api/pms/project-tasks/:projectId reads it
// from task_status_history for the most recent -> Blocked transition).
function parseRejectionReason(task: any): string {
    if (!task?.rejectionNotes) return "No reason was provided by the manager.";
    try {
        const parsed = JSON.parse(task.rejectionNotes);
        return parsed?.reason || "No reason was provided by the manager.";
    } catch {
        return task.rejectionNotes;
    }
}

// Task Creation — replaced its old generic drag-and-drop Kanban board with
// the same company/project list + "view" action + timer-driven task modal
// design as Project Status (pms-status.tsx), on the user's explicit request
// to have the two pages match. Reuses the exact same real, working
// endpoints that page already proved out (department-status, project-tasks,
// timers/start|stop, complete, extensions, time-logs, tasks/meta) rather
// than the old board's own /api/pms/tasks/board.
interface ProjectStatus {
    id: string;
    company: string;
    assign: string;
    project: string;
    status: string;
    amount: string;
    invoiceStatus: string;
    date: string;
    totalTasks?: number;
    totalTime?: string;
    docUploaded?: boolean;
    depApproved?: boolean;
    workflowStage?: string;
}

export default function PmsTasks() {
    useModuleData("/pms/tasks");

    const [selectedProjectId, setSelectedProjectId] = useState<string | null>(() =>
        new URLSearchParams(window.location.search).get("projectId")
    );
    // Opened from a dashboard eye button with ?projectId=… → show that project's tasks directly.
    const [isDetailsModalOpen, setIsDetailsModalOpen] = useState<boolean>(() =>
        !!new URLSearchParams(window.location.search).get("projectId")
    );
    const [filesModalTask, setFilesModalTask] = useState<any>(null);
    const [finishingTaskId, setFinishingTaskId] = useState<string | null>(null);
    const [rejectionDetailTask, setRejectionDetailTask] = useState<any>(null);
    const [endTaskConfirmOpen, setEndTaskConfirmOpen] = useState(false);
    const [isOvertimeModalOpen, setIsOvertimeModalOpen] = useState(false);
    const [overtimeTaskId, setOvertimeTaskId] = useState<string | null>(null);
    const [overtimeForm, setOvertimeForm] = useState({ minutes: "60", reason: "" });

    const NEW_TASK_INITIAL_STATE = { title: "", description: "", assignedToUserId: "unassigned", priority: "Medium", dueDate: "", duration: "" };
    const [isAddTaskFormOpen, setIsAddTaskFormOpen] = useState(false);
    const [newTaskForm, setNewTaskForm] = useState(NEW_TASK_INITIAL_STATE);
    const [isPredefineModalOpen, setIsPredefineModalOpen] = useState(false);

    const [elapsedTimes, setElapsedTimes] = useState<Record<string, number>>({});
    const [tickerBaselines, setTickerBaselines] = useState<Record<string, { serverElapsed: number; capturedAtLocal: number }>>({});
    const [projectSearch, setProjectSearch] = useState("");
    const [pageSize, setPageSize] = useState(10);
    const [currentPage, setCurrentPage] = useState(1);
    const queryClient = useQueryClient();
    const { toast } = useToast();

    const { data: projects = [], isLoading, isError, error } = useQuery<ProjectStatus[]>({
        queryKey: ["/api/pms/department-status"],
        queryFn: async () => {
            const res = await fetch("/api/pms/department-status", { credentials: "include" });
            if (!res.ok) throw new Error("Failed to fetch project status");
            return res.json();
        },
    });

    const { data: projectTasks = [], isLoading: isLoadingTasks, isError: isTasksError, error: tasksError } = useQuery<any[]>({
        queryKey: ["project-tasks-direct", selectedProjectId],
        enabled: !!selectedProjectId && isDetailsModalOpen,
        queryFn: async () => {
            const data = await apiRequestJson<any[]>("GET", `/api/pms/project-tasks/${selectedProjectId}`);
            return Array.isArray(data) ? data : [];
        }
    });

    const { data: timeLogs = [], isLoading: isLoadingLogs } = useQuery<any[]>({
        queryKey: ["project-time-logs", selectedProjectId, projectTasks.map((t: any) => t.id).join(",")],
        enabled: !!selectedProjectId && isDetailsModalOpen && projectTasks.length > 0,
        queryFn: async () => {
            const all = await Promise.all(
                projectTasks.map(async (t: any) => {
                    try {
                        const logs = await apiRequestJson<any[]>("GET", `/api/pms/tasks/${t.id}/time-logs`);
                        return (Array.isArray(logs) ? logs : []).map((l: any) => ({ ...l, taskTitle: t.title || t.name }));
                    } catch {
                        return [];
                    }
                })
            );
            return all.flat().sort((a: any, b: any) => new Date(b.logDate).getTime() - new Date(a.logDate).getTime());
        }
    });

    const invalidateTaskData = () => {
        queryClient.invalidateQueries({ queryKey: ["project-tasks-direct", selectedProjectId] });
        queryClient.invalidateQueries({ queryKey: ["project-time-logs", selectedProjectId] });
        queryClient.invalidateQueries({ queryKey: ["/api/pms/department-status"] });
    };

    const { data: taskMeta } = useQuery<{ users: { id: string; name: string | null }[] }>({
        queryKey: ["/api/pms/tasks/meta"],
        // The Add Task form (Assign To) needs it too, not only the details modal.
        enabled: isDetailsModalOpen || isAddTaskFormOpen,
        queryFn: async () => apiRequestJson("GET", "/api/pms/tasks/meta"),
    });

    // Product Posting's required-links check on task submission (see
    // isProductPostingExecutive below): the manager assigns a required link
    // count in task.notes.links at task-assignment time (product-posting-
    // workflow-routes.ts's /assign-task), and the executive submits actual
    // links through AddLinksModal (POST /api/tasks/:id/files, one row per
    // link). This fetches that same submitted-files list for whichever task
    // is currently in the "Submit this task?" confirmation, so the count can
    // be checked before completeTaskMutation fires.
    const { data: finishingTaskFilesRes } = useQuery<{ success: boolean; data: TaskFileEntry[] }>({
        queryKey: [`/api/tasks/${finishingTaskId}/files`],
        enabled: !!finishingTaskId && endTaskConfirmOpen,
        queryFn: () => apiRequestJson("GET", `/api/tasks/${finishingTaskId}/files`),
    });

    const createTaskMutation = useMutation({
        mutationFn: async () => {
            return apiRequestJson("POST", "/api/pms/tasks", {
                projectId: selectedProjectId,
                title: newTaskForm.title.trim(),
                description: newTaskForm.description.trim() || undefined,
                assignedToUserId: newTaskForm.assignedToUserId !== "unassigned" ? newTaskForm.assignedToUserId : undefined,
                priority: newTaskForm.priority,
                dueDate: newTaskForm.dueDate ? new Date(newTaskForm.dueDate).toISOString() : undefined,
                notes: newTaskForm.duration ? JSON.stringify({ duration: newTaskForm.duration }) : undefined,
            });
        },
        onSuccess: () => {
            invalidateTaskData();
            setNewTaskForm(NEW_TASK_INITIAL_STATE);
            setIsAddTaskFormOpen(false);
            toast({ title: "Task created", description: "The task was added to this project." });
        },
        onError: (error: any) => {
            toast({ title: "Failed to create task", description: error?.message || "Please try again.", variant: "destructive" });
        },
    });

    // Mutations for timer
    const startTimerMutation = useMutation({
        mutationFn: async (taskId: string) => {
            return apiRequestJson("POST", `/api/tasks/${taskId}/timers/start`);
        },
        onSuccess: () => {
            invalidateTaskData();
            toast({ title: "Timer started" });
        },
        onError: (err: any) => toast({ title: "Timer Error", description: err.message, variant: "destructive" })
    });

    // Old-DRM task the executive never finished: move it once into the new flow (old links + time
    // carried over), then start its timer like any other task.
    const activateLegacyMutation = useMutation({
        mutationFn: async (legacyTaskId: string) => {
            return apiRequestJson<{ taskId: string }>("POST", `/api/pms/legacy-tasks/${legacyTaskId}/activate`, {});
        },
        onSuccess: (data: any, legacyTaskId: string) => {
            invalidateTaskData();
            const newId = data?.taskId;
            const running = displayTasks.find((t: any) => t.timerStartedAt && t.id !== legacyTaskId);
            if (newId && !running) {
                startTimerMutation.mutate(newId);
            } else {
                toast({ title: "Old task moved to the new system", description: "Ab is task ka timer, docs aur complete normal tareeqe se chalenge." });
            }
        },
        onError: (err: any) => toast({ title: "Could not start old task", description: err.message, variant: "destructive" })
    });

    const stopTimerMutation = useMutation({
        mutationFn: async (taskId: string) => {
            return apiRequestJson("POST", `/api/tasks/${taskId}/timers/stop`);
        },
        onSuccess: () => {
            invalidateTaskData();
            toast({ title: "Timer stopped" });
        },
        onError: (err: any) => toast({ title: "Timer Error", description: err.message, variant: "destructive" })
    });

    const completeTaskMutation = useMutation({
        mutationFn: async (taskId: string) => {
            return apiRequestJson("POST", `/api/tasks/${taskId}/complete`, {});
        },
        onSuccess: (_data, taskId) => {
            // Submitting moves the task to READY_FOR_QA — awaiting the
            // manager's review in PMS Task History, not finished yet.
            const updatedTasks = projectTasks.map((t: any) =>
                t.id === taskId ? { ...t, status: "READY_FOR_QA", timerStartedAt: null } : t
            );

            invalidateTaskData();

            // When every task is at least submitted, close the details modal.
            if (updatedTasks.every((t: any) => t.status === "READY_FOR_QA" || t.status === "Completed" || t.status === "Done")) {
                setTimeout(() => {
                    setIsDetailsModalOpen(false);
                }, 500);
            }

            toast({ title: "Task submitted for review", description: "Your manager will review it in Task History." });
        },
        onError: (err: any) => toast({ title: "Submission Error", description: err.message, variant: "destructive" })
    });

    const displayTasks = projectTasks;

    const requestOvertimeMutation = useMutation({
        mutationFn: async (data: { taskId: string, requestedMinutes: number, reason: string }) => {
            return apiRequestJson("POST", `/api/tasks/${data.taskId}/extensions`, {
                requestedTimeMinutes: data.requestedMinutes,
                reason: data.reason,
            });
        },
        onSuccess: () => {
            toast({ title: "Overtime requested successfully" });
            setIsOvertimeModalOpen(false);
            setOvertimeForm({ minutes: "60", reason: "" });
            invalidateTaskData();
        },
        onError: (err: any) => toast({ title: "Error", description: err.message, variant: "destructive" })
    });

    // Timer ticking: comparing Date.now() (browser) directly against
    // timerStartedAt (a Postgres timestamp) used to corrupt the live
    // countdown whenever the two clocks drifted — the dev backend/DB were
    // found to differ by ~110s. Instead, re-baseline from the server's own
    // elapsed-so-far (currentSessionElapsedSeconds, computed in Postgres —
    // see pms-routes.ts) every time fresh task data arrives, then tick that
    // baseline forward using only local clock deltas (Date.now() against
    // this same effect's own earlier Date.now() call) — never against a DB
    // timestamp — so a clock mismatch can no longer leak into the display.
    useEffect(() => {
        const now = Date.now();
        setTickerBaselines((prev) => {
            const next: Record<string, { serverElapsed: number; capturedAtLocal: number }> = {};
            displayTasks.forEach((task: any) => {
                if (task.timerStartedAt) {
                    next[task.id] = { serverElapsed: task.currentSessionElapsedSeconds || 0, capturedAtLocal: now };
                }
            });
            return next;
        });
    }, [displayTasks]);

    useEffect(() => {
        const interval = setInterval(() => {
            const newElapsed: Record<string, number> = {};
            Object.entries(tickerBaselines).forEach(([taskId, baseline]) => {
                newElapsed[taskId] = baseline.serverElapsed + Math.floor((Date.now() - baseline.capturedAtLocal) / 1000);
            });
            setElapsedTimes(newElapsed);
        }, 1000);
        return () => clearInterval(interval);
    }, [tickerBaselines]);

    const formatElapsed = (seconds: number) => {
        const h = Math.floor(seconds / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        const s = seconds % 60;
        return `${h}:${m}:${s}`;
    };

    // Time Log History's "Time Spent" — timeSpentSeconds gives second
    // precision (added because timeSpentMinutes alone rounds every short
    // session down to "0h 0m", indistinguishable from no time at all);
    // falls back to minutes*60 for log rows written before that field
    // existed.
    const formatSpentTime = (log: any) => {
        const totalSeconds = log.timeSpentSeconds != null ? log.timeSpentSeconds : (log.timeSpentMinutes || 0) * 60;
        const h = Math.floor(totalSeconds / 3600);
        const m = Math.floor((totalSeconds % 3600) / 60);
        const s = totalSeconds % 60;
        return `${h}h ${m}m ${s}s`;
    };

    const selectedProjectInfo = projects.find(p => p.id === selectedProjectId);
    // Department whose predefined tasks the Add Task title lists (PP projects may only carry the invoice flag).
    const selectedProjectTemplateDept = templateDepartmentOf(
        (selectedProjectInfo as any)?.departmentType || ((selectedProjectInfo as any)?.isProductPosting ? "PRODUCT_POSTING" : ""),
    );

    // Enforce one-active-timer-at-a-time on the client before hitting the backend
    const handleToggleTimer = (task: any) => {
        if (startTimerMutation.isPending || stopTimerMutation.isPending) return;
        if (task.timerStartedAt) {
            stopTimerMutation.mutate(task.id);
            return;
        }
        const activeTask = displayTasks.find((t: any) => t.timerStartedAt && t.id !== task.id);
        if (activeTask) {
            toast({
                title: "A timer is already running",
                description: `Stop the timer on "${activeTask.title || activeTask.name || 'another task'}" before starting a new one.`,
                variant: "destructive",
            });
            return;
        }
        startTimerMutation.mutate(task.id);
    };

    // "Add Task" is a manager/assigner action — an executive only works the
    // tasks already assigned to them, they don't create new ones for
    // themselves or others.
    const { data: userData } = useQuery({ queryKey: ["/api/auth/me"] });
    const userRoleName = (sessionStorage.getItem("userRole") || "").toLowerCase().replace(/\s+/g, "_");
    const currentRole = String(
      (userData as any)?.activeRoleId || (userData as any)?.role || userRoleName || "",
    ).toLowerCase();
    const canExecuteTasks = roleCanExecutePmsTasks(currentRole);
    const canAssignTasks = roleCanAssignPmsTasks(currentRole);
    // Product Posting Executive gets a lightweight links-only submission
    // form here instead of the Files modal (dropzone + rich-text detail) —
    // that modal is for IT/SEO-SMM/D&D executives only, per explicit
    // instruction; Product Posting's own flow is link-based.
    const isProductPostingExecutive = currentRole === "product_posting_executive" || currentRole === "posting_executive";

    // How many links the manager required for the task currently in the
    // "Submit this task?" dialog, vs. how many the executive has actually
    // sent via AddLinksModal — 0 required means no restriction (older tasks
    // assigned before this field existed, or a manager who left it blank).
    const finishingTask = displayTasks.find((t: any) => t.id === finishingTaskId);
    const requiredLinksCount = getRequiredLinksCount(finishingTask) ?? 0;
    const submittedLinksCountForFinishingTask = (finishingTaskFilesRes?.data || []).filter((f) => !f.fileUrl && f.description).length;
    const linksRequirementMet = !isProductPostingExecutive || requiredLinksCount === 0 || submittedLinksCountForFinishingTask >= requiredLinksCount;

    const filteredProjects = useMemo(() => {
        const q = projectSearch.trim().toLowerCase();
        const list = projects.filter((row) => {
            // Completed projects don't belong on the Task System: either marked
            // Completed, or every task (old webxl_task_assign + new tasks) is closed.
            // Projects with no tasks yet stay — they still need assignment.
            const completed =
                row.status === "Completed"
                || (Number(row.totalTasks) > 0 && row.workflowStage === "Closed");
            if (completed) return false;
            // Old Task System listed only manager-approved projects (mag_verify = 1).
            // Not approved and no task yet -> still on the Pending Project page.
            if (!row.depApproved && !(Number(row.totalTasks) > 0)) return false;
            if (!q) return true;
            return (
                row.company?.toLowerCase().includes(q) ||
                row.assign?.toLowerCase().includes(q) ||
                row.project?.toLowerCase().includes(q) ||
                row.status?.toLowerCase().includes(q)
            );
        });
        return [...list].sort((a, b) => {
            const tb = a.date ? new Date(a.date).getTime() : 0;
            const ta = b.date ? new Date(b.date).getTime() : 0;
            if (ta !== tb) return ta - tb;
            return String(a.company).localeCompare(String(b.company));
        });
    }, [projects, projectSearch]);

    const totalFiltered = filteredProjects.length;
    const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
    const safePage = Math.min(currentPage, totalPages);
    const pageStart = totalFiltered === 0 ? 0 : (safePage - 1) * pageSize + 1;
    const pageEnd = Math.min(safePage * pageSize, totalFiltered);
    const paginatedProjects = filteredProjects.slice(
        (safePage - 1) * pageSize,
        safePage * pageSize,
    );

    useEffect(() => {
        setCurrentPage(1);
    }, [projectSearch, pageSize]);

    useEffect(() => {
        if (currentPage > totalPages) {
            setCurrentPage(totalPages);
        }
    }, [currentPage, totalPages]);

    const projectListControls = (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between px-4 py-3 border-b border-gray-100 dark:border-zinc-800">
            <div className="flex items-center gap-2">
                <span className="text-[12px] text-[#495057] dark:text-zinc-400">Show</span>
                <Select value={String(pageSize)} onValueChange={(v) => setPageSize(Number(v))}>
                    <SelectTrigger className="h-8 w-[70px] text-[12px]">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="10">10</SelectItem>
                        <SelectItem value="25">25</SelectItem>
                        <SelectItem value="50">50</SelectItem>
                        <SelectItem value="100">100</SelectItem>
                    </SelectContent>
                </Select>
                <span className="text-[12px] text-[#495057] dark:text-zinc-400">entries</span>
            </div>
            <div className="flex items-center gap-2">
                <span className="text-[12px] text-[#495057] dark:text-zinc-400">Search:</span>
                <Input
                    type="search"
                    value={projectSearch}
                    onChange={(e) => setProjectSearch(e.target.value)}
                    className="h-8 w-[200px] text-[12px]"
                    placeholder="Company, person, project…"
                />
            </div>
        </div>
    );

    const projectListFooter = (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between px-4 py-3 border-t border-gray-100 text-[12px] text-[#495057] dark:border-zinc-800 dark:text-zinc-400">
            <div>
                Showing {pageStart} to {pageEnd} of {totalFiltered} entries
                {projectSearch ? ` (from ${projects.length})` : ""}
            </div>
            <div className="flex items-center gap-2">
                <span>Page {safePage} of {totalPages}</span>
                <div className="flex rounded-md overflow-hidden border border-gray-200 dark:border-zinc-800">
                    <button
                        type="button"
                        disabled={safePage <= 1}
                        onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                        className="px-3 py-1.5 border-r border-gray-200 dark:border-zinc-800 bg-white hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed dark:bg-zinc-900"
                    >
                        Previous
                    </button>
                    <button
                        type="button"
                        disabled={safePage >= totalPages}
                        onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                        className="px-3 py-1.5 bg-white hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed dark:bg-zinc-900"
                    >
                        Next
                    </button>
                </div>
            </div>
        </div>
    );

    return (
        <>
        <div className="p-4 md:p-6 bg-[#f8f9fc] h-[calc(100vh-64px)] font-sans flex flex-col overflow-hidden dark:bg-zinc-950">
            <h1 className="text-[17px] font-bold text-[#495057] tracking-wide uppercase mb-6 flex-shrink-0 dark:text-zinc-400">
                TASK SYSTEM
            </h1>

            <div className="flex flex-col lg:flex-row gap-6 flex-1 min-h-0 overflow-hidden">
                {/* Left: Project List / Sidebar widget */}
                <div className={`flex flex-col bg-white rounded border border-gray-100 shadow-sm dark:bg-zinc-900 dark:border-zinc-800 transition-all duration-300 min-h-0 overflow-hidden ${selectedProjectId ? 'lg:w-[min(380px,38vw)] flex-shrink-0' : 'w-full'}`}>
                    <div className="p-4 border-b border-gray-100 font-bold text-[15px] text-[#495057] dark:text-zinc-400 dark:border-zinc-800 flex items-center justify-between">
                        <span>Projects</span>
                        {selectedProjectId && (
                             <button onClick={() => { setSelectedProjectId(null); setIsDetailsModalOpen(false); }} className="text-[12px] text-gray-400 hover:text-gray-600 underline">View Full</button>
                        )}
                    </div>
                    {projectListControls}
                    <div className="flex-1 min-h-0 overflow-auto custom-scrollbar">
                        {!selectedProjectId ? (
                            <div className="p-2 lg:p-4">
                            <Table className="w-full border-collapse min-w-[900px]">
                                <TableHeader className="sticky top-0 z-20 shadow-sm">
                                    <TableRow className="bg-[#daf1e2] hover:bg-[#daf1e2] border-0 dark:bg-zinc-900 dark:hover:bg-zinc-800 [&_th]:bg-[#daf1e2] dark:[&_th]:bg-zinc-900">
                                        <TableHead className="text-[12.5px] font-bold text-[#212529] px-4 py-3 first:rounded-l w-[60px] dark:text-zinc-100">No#</TableHead>
                                        <TableHead className="text-[12.5px] font-bold text-[#212529] px-4 py-3 text-center dark:text-zinc-100">Company</TableHead>
                                        <TableHead className="text-[12.5px] font-bold text-[#212529] px-4 py-3 text-center dark:text-zinc-100">Person</TableHead>
                                        <TableHead className="text-[12.5px] font-bold text-[#212529] px-4 py-3 text-center dark:text-zinc-100">Project</TableHead>
                                        <TableHead className="text-[12.5px] font-bold text-[#212529] px-4 py-3 text-center dark:text-zinc-100">Status</TableHead>
                                        <TableHead className="text-[12.5px] font-bold text-[#212529] px-4 py-3 text-center dark:text-zinc-100">Doc Upload</TableHead>
                                        <TableHead className="text-[12.5px] font-bold text-[#212529] px-4 py-3 text-center dark:text-zinc-100">Dep Approved</TableHead>
                                        <TableHead className="text-[12.5px] font-bold text-[#212529] px-4 py-3 text-center last:rounded-r dark:text-zinc-100">Action</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                            {isLoading ? (
                                <TableRow>
                                    <TableCell colSpan={8} className="text-center py-10 text-gray-500 dark:text-zinc-400">
                                        Loading tasks...
                                    </TableCell>
                                </TableRow>
                            ) : isError ? (
                                <TableRow>
                                    <TableCell colSpan={8} className="text-center py-10 text-rose-500 dark:text-rose-400">
                                        Failed to load projects{error instanceof Error ? `: ${error.message}` : ""}.
                                        <button
                                            onClick={() => queryClient.invalidateQueries({ queryKey: ["/api/pms/department-status"] })}
                                            className="ml-2 underline font-bold hover:text-rose-600"
                                        >
                                            Retry
                                        </button>
                                    </TableCell>
                                </TableRow>
                            ) : totalFiltered === 0 ? (
                                <TableRow>
                                    <TableCell colSpan={8} className="text-center py-10 text-gray-500 dark:text-zinc-400">
                                        No projects found.
                                    </TableCell>
                                </TableRow>
                            ) : (
                                paginatedProjects.map((row, idx) => (
                                    <TableRow key={row.id} className="hover:bg-gray-50/50 dark:hover:bg-zinc-800 transition-colors border-b border-gray-50 text-[13px] dark:border-zinc-800">
                                        <TableCell className="px-4 py-4 font-bold text-gray-500 dark:text-zinc-400">{(safePage - 1) * pageSize + idx + 1}</TableCell>
                                        <TableCell className="px-4 py-4 font-bold text-[#495057] text-center dark:text-zinc-400">{row.company}</TableCell>
                                        <TableCell className="px-4 py-4 font-bold text-emerald-600 text-center">{row.assign || "Not Assigned"}</TableCell>
                                        <TableCell className="px-4 py-4 font-bold text-gray-600 text-center dark:text-zinc-300">{row.project}</TableCell>
                                        <TableCell className="px-4 py-4 text-center">
                                            <span className={`px-3 py-1 rounded-full text-[11px] font-black uppercase tracking-tight ${
                                                row.status === 'Completed' ? 'bg-emerald-100 text-emerald-700' :
                                                row.status === 'Active' ? 'bg-blue-100 text-blue-700' :
                                                'bg-amber-100 text-amber-700'
                                            }`}>
                                                {row.status}
                                            </span>
                                        </TableCell>
                                        <TableCell className="px-4 py-4 text-center">
                                            <span className={`px-3 py-1 rounded-full text-[11px] font-black uppercase tracking-tight ${row.docUploaded ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600 dark:text-zinc-300 dark:bg-zinc-900'}`}>
                                                {row.docUploaded ? 'Yes' : 'No'}
                                            </span>
                                        </TableCell>
                                        <TableCell className="px-4 py-4 text-center">
                                            <span className={`px-3 py-1 rounded-full text-[11px] font-black uppercase tracking-tight ${row.depApproved ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600 dark:text-zinc-300 dark:bg-zinc-900'}`}>
                                                {row.depApproved ? 'Yes' : 'No'}
                                            </span>
                                        </TableCell>
                                        <TableCell className="px-4 py-4 text-center">
                                            <div className="flex items-center justify-center gap-1">
                                            <ProjectDocsButton projectId={row.id} title={row.company} />
                                            <Button
                                                variant="ghost"
                                                className="h-8 w-8 p-0 hover:bg-slate-100 rounded-full dark:hover:bg-zinc-800"
                                                onClick={() => {
                                                    setSelectedProjectId(row.id);
                                                    setIsDetailsModalOpen(true);
                                                }}
                                            >
                                                <Eye className="h-4 w-4 text-emerald-500" />
                                            </Button>
                                            </div>
                                        </TableCell>
                                    </TableRow>
                                ))
                            )}
                        </TableBody>
                            </Table>
                            </div>
                        ) : (
                            <div className="flex flex-col gap-2 p-2 lg:p-4">
                                {paginatedProjects.map((row) => (
                                    <div 
                                        key={row.id} 
                                        onClick={() => { setSelectedProjectId(row.id); setIsDetailsModalOpen(true); }}
                                        className={`p-3 rounded-lg border cursor-pointer transition-all ${selectedProjectId === row.id ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-900/10' : 'border-gray-100 hover:border-gray-300 dark:border-zinc-800 dark:hover:border-zinc-700'}`}
                                    >
                                        <div className="flex justify-between items-start mb-1">
                                            <div className="font-bold text-[13px] text-[#495057] dark:text-zinc-300 line-clamp-1">{row.company}</div>
                                            <span className={`px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-tight ${row.status === 'Completed' ? 'bg-emerald-100 text-emerald-700' : row.status === 'Active' ? 'bg-blue-100 text-blue-700' : 'bg-amber-100 text-amber-700'}`}>
                                                {row.status}
                                            </span>
                                        </div>
                                        <div className="text-[11px] text-gray-500 dark:text-zinc-500 mb-1 line-clamp-1">{row.project}</div>
                                        <div className="flex justify-between items-center text-[10px] text-gray-400">
                                            <span className="font-medium text-emerald-600">{row.assign || "Not Assigned"}</span>
                                            <span className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                                                Docs: {row.docUploaded ? "Yes" : "No"}
                                                <ProjectDocsButton projectId={row.id} title={row.company} className="h-6 px-1.5 text-[10px] gap-1" />
                                            </span>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                    {projectListFooter}
                </div>

                {/* Project Details Panel (Right Side) */}
                {selectedProjectId && (
                    <div className="flex-1 flex flex-col bg-white rounded border border-gray-100 shadow-sm overflow-hidden dark:bg-zinc-900 dark:border-zinc-800 min-h-0">
                        <div className="p-4 bg-[#f8f9fc] border-b border-gray-100 dark:bg-zinc-900 dark:border-zinc-800 flex justify-between items-center shrink-0">
                            <h2 className="text-[15px] font-bold text-[#495057] uppercase tracking-wider flex items-center gap-3 dark:text-zinc-400">
                                {selectedProjectInfo?.company || "PROJECT"} - TASKS
                            </h2>
                            {canAssignTasks && (
                                <div className="flex items-center gap-2">
                                    <button
                                        onClick={() => setIsPredefineModalOpen(true)}
                                        className="flex items-center gap-1.5 border border-[#00a65a] text-[#00a65a] hover:bg-emerald-50 px-3 py-1.5 rounded text-[12px] font-bold dark:hover:bg-zinc-800"
                                        data-testid="button-predefine-task"
                                    >
                                        <Plus className="h-3 w-3" />
                                        Predefine Task
                                    </button>
                                    <button
                                        onClick={() => setIsAddTaskFormOpen((v) => !v)}
                                        className="flex items-center gap-1.5 bg-[#00a65a] hover:bg-[#008d4c] text-white px-3 py-1.5 rounded text-[12px] font-bold"
                                    >
                                        <Plus className="h-3 w-3" />
                                        Add Task
                                    </button>
                                </div>
                            )}
                            <PredefineTaskModal
                                open={isPredefineModalOpen}
                                onOpenChange={setIsPredefineModalOpen}
                                defaultDepartment={selectedProjectTemplateDept}
                            />
                        </div>

                        <div className="flex-1 overflow-y-auto p-4 md:p-6 custom-scrollbar">
                        {canAssignTasks && isAddTaskFormOpen && (
                            <div className="mb-6 bg-white rounded border border-gray-100 shadow-sm p-5 space-y-4 dark:bg-zinc-900 dark:border-zinc-800">
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    <div className="space-y-1.5 md:col-span-2">
                                        <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Task Title *</label>
                                        {/* Predefined tasks of this project's department fill time + detail; a custom title still works. */}
                                        <PredefinedTaskTitleInput
                                            value={newTaskForm.title}
                                            onChange={(v) => setNewTaskForm((f) => ({ ...f, title: v }))}
                                            onPick={(t) =>
                                                setNewTaskForm((f) => ({
                                                    ...f,
                                                    title: t.name,
                                                    duration: t.time ? String(t.time) : f.duration,
                                                    description: t.detail || f.description,
                                                }))
                                            }
                                            department={selectedProjectTemplateDept}
                                        />
                                    </div>
                                    <div className="space-y-1.5">
                                        <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Assign To</label>
                                        <Select value={newTaskForm.assignedToUserId} onValueChange={(v) => setNewTaskForm((f) => ({ ...f, assignedToUserId: v }))}>
                                            <SelectTrigger className="h-10 text-[13px] border-gray-200 dark:border-zinc-800">
                                                <SelectValue placeholder="Unassigned" />
                                            </SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="unassigned">Unassigned</SelectItem>
                                                {(taskMeta?.users || []).map((u) => (
                                                    <SelectItem key={u.id} value={u.id}>{u.name || u.id}</SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                    </div>
                                    <div className="space-y-1.5">
                                        <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Priority</label>
                                        <Select value={newTaskForm.priority} onValueChange={(v) => setNewTaskForm((f) => ({ ...f, priority: v }))}>
                                            <SelectTrigger className="h-10 text-[13px] border-gray-200 dark:border-zinc-800">
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="Low">Low</SelectItem>
                                                <SelectItem value="Medium">Medium</SelectItem>
                                                <SelectItem value="High">High</SelectItem>
                                            </SelectContent>
                                        </Select>
                                    </div>
                                    <div className="space-y-1.5">
                                        <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Due Date</label>
                                        <Input
                                            type="date"
                                            value={newTaskForm.dueDate}
                                            onChange={(e) => setNewTaskForm((f) => ({ ...f, dueDate: e.target.value }))}
                                            className="h-10 text-[13px] border-gray-200 dark:border-zinc-800"
                                            data-testid="input-new-task-due-date"
                                        />
                                    </div>
                                    <div className="space-y-1.5">
                                        <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Allocated Time (Minutes)</label>
                                        <Input
                                            type="number"
                                            min="0"
                                            value={newTaskForm.duration}
                                            onChange={(e) => setNewTaskForm((f) => ({ ...f, duration: e.target.value }))}
                                            placeholder="e.g., 60"
                                            className="h-10 text-[13px] border-gray-200 dark:border-zinc-800"
                                        />
                                    </div>
                                </div>
                                <div className="space-y-1.5">
                                    <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Description</label>
                                    <textarea
                                        value={newTaskForm.description}
                                        onChange={(e) => setNewTaskForm((f) => ({ ...f, description: e.target.value }))}
                                        placeholder="Add any details about this task..."
                                        className="w-full border border-gray-200 rounded min-h-[80px] p-3 text-[13px] outline-none focus:ring-1 focus:ring-emerald-500 dark:border-zinc-800"
                                    />
                                </div>
                                <div className="flex justify-end gap-3">
                                    <button
                                        onClick={() => { setIsAddTaskFormOpen(false); setNewTaskForm(NEW_TASK_INITIAL_STATE); }}
                                        className="px-4 py-2 rounded text-[13px] font-bold text-gray-500 hover:bg-gray-100 dark:hover:bg-zinc-800"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        onClick={() => createTaskMutation.mutate()}
                                        disabled={!newTaskForm.title.trim() || createTaskMutation.isPending}
                                        className="bg-[#00a65a] hover:bg-[#008d4c] disabled:opacity-50 text-white px-5 py-2 rounded text-[13px] font-bold"
                                        data-testid="button-submit-new-task"
                                    >
                                        {createTaskMutation.isPending ? "Saving..." : "Save Task"}
                                    </button>
                                </div>
                            </div>
                        )}

                        <div className="bg-white rounded border border-gray-100 shadow-sm overflow-auto max-h-[min(55vh,640px)] dark:bg-zinc-900 dark:border-zinc-800">
                            <Table className="min-w-[900px]">
                                <TableHeader className="sticky top-0 z-20 shadow-sm">
                                    <TableRow className="bg-[#e9ebf7] hover:bg-[#e9ebf7] border-0 dark:bg-zinc-900 dark:hover:bg-zinc-800 [&_th]:bg-[#e9ebf7] dark:[&_th]:bg-zinc-900">
                                        <TableHead className="text-[12px] font-bold text-[#212529] px-6 py-4 text-center dark:text-zinc-100">Task No</TableHead>
                                        <TableHead className="text-[12px] font-bold text-[#212529] px-6 py-4 text-center dark:text-zinc-100">Task</TableHead>
                                        <TableHead className="text-[12px] font-bold text-[#212529] px-6 py-4 text-center dark:text-zinc-100">Time</TableHead>
                                        <TableHead className="text-[12px] font-bold text-[#212529] px-6 py-4 text-center dark:text-zinc-100">Assign Time</TableHead>
                                        <TableHead className="text-[12px] font-bold text-[#212529] px-6 py-4 text-center dark:text-zinc-100">Upload Links / Files</TableHead>
                                        <TableHead className="text-[12px] font-bold text-[#212529] px-6 py-4 text-center dark:text-zinc-100">Status</TableHead>
                                        <TableHead className="text-[12px] font-bold text-[#212529] px-6 py-4 text-center last:rounded-r dark:text-zinc-100">Action</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {isLoadingTasks ? (
                                        <TableRow>
                                            <TableCell colSpan={7} className="text-center py-20 text-gray-400 font-medium">Fetching project tasks...</TableCell>
                                        </TableRow>
                                    ) : isTasksError ? (
                                        <TableRow>
                                            <TableCell colSpan={7} className="text-center py-16">
                                                <div className="flex flex-col items-center gap-2">
                                                    <div className="w-12 h-12 rounded-full bg-rose-50 flex items-center justify-center">
                                                        <span className="text-rose-400 text-2xl">!</span>
                                                    </div>
                                                    <p className="text-[14px] font-bold text-rose-500">Failed to load tasks</p>
                                                    <p className="text-[12px] text-gray-400">{tasksError instanceof Error ? tasksError.message : "Please try again."}</p>
                                                    <button
                                                        onClick={() => queryClient.invalidateQueries({ queryKey: ["project-tasks-direct", selectedProjectId] })}
                                                        className="mt-1 text-[12px] underline font-bold text-rose-500 hover:text-rose-600"
                                                    >
                                                        Retry
                                                    </button>
                                                </div>
                                            </TableCell>
                                        </TableRow>
                                    ) : displayTasks.length === 0 ? (
                                        <TableRow>
                                            <TableCell colSpan={7} className="text-center py-16">
                                                <div className="flex flex-col items-center gap-2">
                                                    <div className="w-12 h-12 rounded-full bg-amber-50 flex items-center justify-center">
                                                        <span className="text-amber-400 text-2xl">⚠</span>
                                                    </div>
                                                    <p className="text-[14px] font-bold text-gray-500">No Tasks Assigned</p>
                                                    <p className="text-[12px] text-gray-400">No tasks are assigned to this project yet. Use Add Task to create one.</p>
                                                </div>
                                            </TableCell>
                                        </TableRow>
                                    ) : displayTasks.map((task: any, idx: number) => {
                                            const isLegacyTask = !!task.legacyReadOnly;
                                            let assignedMins = 0;
                                            try {
                                                if (task.notes) {
                                                    assignedMins = parseInt(JSON.parse(task.notes)?.duration) || 0;
                                                }
                                            } catch (e) { }
                                            // Tasks assigned before notes.duration existed have no recorded
                                            // duration at all — fall back to the manager's due date (also
                                            // set at assignment time) minus the creation time, so "Time"
                                            // still reflects what was actually assigned instead of always
                                            // reading 0:0 for every legacy task.
                                            if (!assignedMins && task.dueDate && task.createdAt) {
                                                const diffMs = new Date(task.dueDate).getTime() - new Date(task.createdAt).getTime();
                                                if (diffMs > 0) assignedMins = Math.round(diffMs / 60000);
                                            }
                                            const durationText = assignedMins > 0 ? `${Math.floor(assignedMins / 60)}:${assignedMins % 60}` : "0:0";

                                            // Countdown, not a stopwatch: remaining = task.remainingSecondsStored
                                            // (second-precision, decremented by POST /timers/stop on every
                                            // pause — task_time_logs is minute-rounded for reporting only and
                                            // isn't precise enough to resume from exactly where this paused)
                                            // minus the current running session's live elapsed seconds.
                                            const baselineSeconds = task.remainingSecondsStored != null ? task.remainingSecondsStored : assignedMins * 60;
                                            const currentSessionSeconds = task.timerStartedAt ? (elapsedTimes[task.id] || 0) : 0;
                                            const remainingSeconds = Math.max(0, baselineSeconds - currentSessionSeconds);

                                            return (
                                                <TableRow key={task.id} className="hover:bg-gray-50/50 dark:hover:bg-zinc-800 transition-colors border-0 border-b border-gray-50/50 text-[13px] dark:border-zinc-800">
                                                    <TableCell className="px-6 py-5 text-center">
                                                        <div className="flex flex-col items-center gap-1.5">
                                                            <span className="font-bold text-gray-500 dark:text-zinc-400">#{idx + 1}</span>
                                                            <a href="#" className="text-[11px] font-bold text-rose-400 hover:text-rose-500 flex items-center gap-1">
                                                                Open URL
                                                            </a>
                                                        </div>
                                                    </TableCell>
                                                    <TableCell className="px-6 py-5 text-center">
                                                        <div className="flex flex-col gap-0.5">
                                                            <span className="font-bold text-gray-700 dark:text-zinc-300 uppercase text-[12px]">{task.title || task.name || "Task"}</span>
                                                            <div className="text-[11px] font-medium text-slate-400 flex flex-col">
                                                                <span>Type: <span className="text-slate-500 uppercase dark:text-zinc-400">{selectedProjectInfo?.project || task.project?.name || "—"}</span></span>
                                                                {isProductPostingExecutive ? (
                                                                    <>
                                                                        <span className="flex items-center gap-1">Detail: <span className="text-slate-500 tracking-tight normal-case line-clamp-1 max-w-[200px] inline-block dark:text-zinc-400">{stripLinksTail(task.description) || "—"}</span></span>
                                                                        {getRequiredLinksCount(task) !== null && (
                                                                            <span>Links: <span className="font-extrabold text-[13px] text-slate-700 dark:text-zinc-200">{task.submittedLinksCount ?? 0}/{getRequiredLinksCount(task)}</span></span>
                                                                        )}
                                                                    </>
                                                                ) : (
                                                                    <span className="flex items-center gap-1">Detail: <span className="text-slate-500 tracking-tight normal-case line-clamp-1 max-w-[200px] inline-block dark:text-zinc-400">{task.description || "—"}</span></span>
                                                                )}
                                                            </div>
                                                        </div>
                                                    </TableCell>
                                                    <TableCell className="px-6 py-5 text-center">
                                                        <span className="bg-gray-100 text-gray-500 px-3 py-1 rounded-full font-bold text-[11px] dark:text-zinc-400 dark:bg-zinc-900">{durationText}</span>
                                                    </TableCell>
                                                    <TableCell className="px-6 py-5 text-center text-gray-500 font-bold text-[12px] dark:text-zinc-400">
                                                        {new Date(task.createdAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true })}
                                                    </TableCell>
                                                    <TableCell className="px-6 py-5 text-center">
                                                        {isLegacyTask ? (
                                                            <span className="text-[10px] font-bold uppercase text-slate-400">Legacy</span>
                                                        ) : canExecuteTasks ? (
                                                            <button
                                                                onClick={() => setFilesModalTask(task)}
                                                                disabled={task.status === 'READY_FOR_QA' || task.status === 'Completed'}
                                                                title={task.status === 'READY_FOR_QA' || task.status === 'Completed' ? "Submitted — no more changes until your manager reviews it" : undefined}
                                                                className="w-9 h-9 bg-emerald-600 hover:bg-emerald-700 rounded-full flex items-center justify-center transition-all hover:scale-110 shadow-lg shadow-emerald-100 mx-auto disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:scale-100"
                                                            >
                                                                <ArrowUpCircle className="h-5 w-5 text-white" />
                                                            </button>
                                                        ) : (
                                                            <button
                                                                onClick={() => setFilesModalTask(task)}
                                                                className="w-9 h-9 bg-gray-200 hover:bg-gray-300 rounded-full flex items-center justify-center transition-all mx-auto dark:bg-zinc-800"
                                                                title="View Details"
                                                            >
                                                                <Eye className="h-4 w-4 text-gray-500" />
                                                            </button>
                                                        )}
                                                    </TableCell>
                                                    <TableCell className="px-6 py-5 text-center">
                                                        {task.status === 'Blocked' ? (
                                                            <button
                                                                onClick={() => setRejectionDetailTask(task)}
                                                                className="bg-rose-50 hover:bg-rose-100 text-rose-600 px-3 py-1 rounded-md font-bold text-[11px] border border-rose-100 transition-colors"
                                                            >
                                                                Rejected — needs rework
                                                            </button>
                                                        ) : task.status === 'READY_FOR_QA' ? (
                                                            <span className="bg-blue-50 text-blue-600 px-3 py-1 rounded-md font-bold text-[11px] border border-blue-100 italic">
                                                                Pending Review
                                                            </span>
                                                        ) : (
                                                            <span className="bg-amber-50 text-amber-500 px-3 py-1 rounded-md font-bold text-[11px] border border-amber-100 italic">
                                                                {task.status || 'Pending'}
                                                            </span>
                                                        )}
                                                    </TableCell>
                                                    {canExecuteTasks && (
                                                        <TableCell className="px-6 py-5 text-center">
                                                            {isLegacyTask ? (
                                                                task.status !== 'Completed' && task.status !== 'READY_FOR_QA'
                                                                    && String(task.assignedToUserId || '') === String((userData as any)?.id || '-') ? (
                                                                    <button
                                                                        onClick={() => activateLegacyMutation.mutate(task.id)}
                                                                        disabled={activateLegacyMutation.isPending || startTimerMutation.isPending}
                                                                        title="Start this old DRM task in the new system (old links and time are kept)"
                                                                        className="inline-flex items-center gap-1 bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded-full font-bold text-[11px] shadow-sm disabled:opacity-50"
                                                                    >
                                                                        <PlayCircle className="h-4 w-4" />
                                                                        {activateLegacyMutation.isPending && activateLegacyMutation.variables === task.id ? 'Starting…' : 'Start'}
                                                                    </button>
                                                                ) : (
                                                                    <span className="text-[10px] text-slate-400">Read-only</span>
                                                                )
                                                            ) : (
                                                            <div className="flex items-center justify-center gap-2 relative">
                                                                {task.status !== 'READY_FOR_QA' && task.status !== 'Completed' && (
                                                                    <>
                                                                        <div
                                                                            className={`absolute -top-5 left-1/2 -translate-x-1/2 whitespace-nowrap ${task.timerStartedAt ? 'bg-emerald-400 text-white animate-pulse' : 'bg-emerald-100 text-emerald-600'} text-[10px] px-2 py-0.5 rounded-full font-black border border-emerald-200/50 shadow-sm transition-colors`}
                                                                            title="Time remaining out of the manager's assigned budget"
                                                                        >
                                                                            {formatElapsed(remainingSeconds)}
                                                                        </div>
                                                                        <button
                                                                            className={`w-10 h-10 ${task.timerStartedAt ? 'bg-rose-600 hover:bg-rose-700 shadow-rose-100' : 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-100'} rounded-full flex items-center justify-center transition-all hover:scale-110 shadow-lg`}
                                                                            onClick={() => handleToggleTimer(task)}
                                                                            disabled={startTimerMutation.isPending || stopTimerMutation.isPending}
                                                                        >
                                                                            {task.timerStartedAt ? (
                                                                                <div className="w-3 h-3 bg-white rounded-sm shadow-inner dark:bg-zinc-900" />
                                                                            ) : (
                                                                                <PlayCircle className="h-6 w-6 text-white fill-white/10" />
                                                                            )}
                                                                        </button>
                                                                    </>
                                                                )}

                                                                {/* Done/Plus Button - only visible when timer has been run once (status is InProgress) and is currently stopped. Goes straight to the Yes/No submit confirmation — no intermediate form. */}
                                                                {!task.timerStartedAt && task.status === 'InProgress' && (
                                                                    <button
                                                                        onClick={() => {
                                                                            setFinishingTaskId(task.id);
                                                                            setEndTaskConfirmOpen(true);
                                                                        }}
                                                                        disabled={completeTaskMutation.isPending}
                                                                        className="w-10 h-10 bg-emerald-600 hover:bg-emerald-700 rounded-full flex items-center justify-center transition-all hover:scale-110 shadow-lg shadow-emerald-100"
                                                                    >
                                                                        <Plus className="h-6 w-6 text-white stroke-[3]" />
                                                                    </button>
                                                                )}

                                                                {/* Once submitted, the task is locked — no more buttons here until the manager decides. */}
                                                                {task.status === 'READY_FOR_QA' && (
                                                                    <span
                                                                        className="text-rose-600 font-bold text-[12px]"
                                                                        title="This task has been submitted for review — it cannot be worked on again until your manager reviews it."
                                                                    >
                                                                        Submitted
                                                                    </span>
                                                                )}

                                                                {/* Overtime Button — hidden for now (per instruction); flip SHOW_OVERTIME_BUTTON to bring it back. */}
                                                                {SHOW_OVERTIME_BUTTON && task.status !== 'Completed' && task.status !== 'READY_FOR_QA' && (
                                                                    <button
                                                                        onClick={() => {
                                                                            setOvertimeTaskId(task.id);
                                                                            setIsOvertimeModalOpen(true);
                                                                        }}
                                                                        className="w-10 h-10 bg-amber-500 hover:bg-amber-600 rounded-full flex items-center justify-center transition-all hover:scale-110 shadow-lg shadow-amber-100"
                                                                        title="Request Overtime"
                                                                    >
                                                                        <TimerReset className="h-5 w-5 text-white" />
                                                                    </button>
                                                                )}
                                                            </div>
                                                            )}
                                                        </TableCell>
                                                    )}
                                                    {!canExecuteTasks && (
                                                        <TableCell className="px-6 py-5 text-center text-[11px] text-gray-400 font-medium">
                                                            View Only
                                                        </TableCell>
                                                    )}
                                                </TableRow>
                                            );
                                        })
                                    }
                                </TableBody>
                            </Table>
                        </div>

                        {/* Time Log History */}
                        <div className="mt-6 bg-white rounded border border-gray-100 shadow-sm overflow-hidden dark:bg-zinc-900 dark:border-zinc-800">
                            <div className="px-6 py-4 border-b border-gray-100 font-bold text-[14px] text-[#495057] dark:text-zinc-400 dark:border-zinc-800 flex items-center gap-2">
                                <Clock className="h-4 w-4" /> Time Log History
                            </div>
                            <div className="max-h-[240px] overflow-auto custom-scrollbar">
                                <Table>
                                    <TableHeader>
                                        <TableRow className="bg-[#e9ebf7] hover:bg-[#e9ebf7] border-0 dark:bg-zinc-900 dark:hover:bg-zinc-800">
                                            <TableHead className="text-[12px] font-bold text-[#212529] px-6 py-3 text-center dark:text-zinc-100">Task</TableHead>
                                            <TableHead className="text-[12px] font-bold text-[#212529] px-6 py-3 text-center dark:text-zinc-100">User</TableHead>
                                            <TableHead className="text-[12px] font-bold text-[#212529] px-6 py-3 text-center dark:text-zinc-100">Time Spent</TableHead>
                                            <TableHead className="text-[12px] font-bold text-[#212529] px-6 py-3 text-center dark:text-zinc-100">Date</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {isLoadingLogs ? (
                                            <TableRow><TableCell colSpan={4} className="text-center py-8 text-gray-400 font-medium">Loading time logs...</TableCell></TableRow>
                                        ) : timeLogs.length === 0 ? (
                                            <TableRow><TableCell colSpan={4} className="text-center py-8 text-gray-400 font-medium">No time logs recorded yet.</TableCell></TableRow>
                                        ) : timeLogs.map((log: any) => (
                                            <TableRow key={log.id} className="hover:bg-gray-50/50 dark:hover:bg-zinc-800 transition-colors border-b border-gray-50/50 text-[13px] dark:border-zinc-800">
                                                <TableCell className="px-6 py-3 text-center font-bold text-gray-700 dark:text-zinc-300 uppercase text-[12px]">{log.taskTitle || "—"}</TableCell>
                                                <TableCell className="px-6 py-3 text-center text-gray-500 dark:text-zinc-400">{log.user?.name || "—"}</TableCell>
                                                <TableCell className="px-6 py-3 text-center">
                                                    <span className="bg-gray-100 text-gray-500 px-3 py-1 rounded-full font-bold text-[11px] dark:text-zinc-400 dark:bg-zinc-900">
                                                        {formatSpentTime(log)}
                                                    </span>
                                                </TableCell>
                                                <TableCell className="px-6 py-3 text-center text-gray-500 font-medium text-[12px] dark:text-zinc-400">
                                                    {log.logDate ? new Date(log.logDate).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }) : "—"}
                                                </TableCell>
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            </div>
                        </div>
                    </div>
                </div>
                )}
            </div>

            {/* Rejection reason — click-to-open instead of a hover title so the
                manager's comment is actually discoverable, not just a
                tooltip someone has to know to hover over. */}
            <Dialog open={!!rejectionDetailTask} onOpenChange={(open) => { if (!open) setRejectionDetailTask(null); }}>
                <DialogContent className="max-w-[500px]">
                    <DialogHeader>
                        <DialogTitle className="text-rose-600">Rejected by Manager</DialogTitle>
                    </DialogHeader>
                    <p className="text-[14px] text-gray-700 dark:text-zinc-300 whitespace-pre-wrap">
                        {rejectionDetailTask ? parseRejectionReason(rejectionDetailTask) : ""}
                    </p>
                    <div className="flex justify-end pt-2">
                        <Button variant="outline" onClick={() => setRejectionDetailTask(null)}>Close</Button>
                    </div>
                </DialogContent>
            </Dialog>

            {/* Submit confirmation — the "+" button opens this directly, no
                intermediate form. Once submitted, the task moves to
                READY_FOR_QA and locks (no timer/Start button) until the
                manager reviews it, so the executive needs to know upfront it
                can't be restarted. */}
            <AlertDialog open={endTaskConfirmOpen} onOpenChange={setEndTaskConfirmOpen}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Submit this task?</AlertDialogTitle>
                        <AlertDialogDescription>
                            {!linksRequirementMet
                                ? `This task requires ${requiredLinksCount} link(s) — you've only submitted ${submittedLinksCountForFinishingTask}. Add the remaining link(s) via Details before submitting.`
                                : "Once submitted, this task goes to your manager for review and you won't be able to start it again unless it's rejected back to you."}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>No</AlertDialogCancel>
                        <AlertDialogAction
                            disabled={!linksRequirementMet}
                            onClick={() => {
                                if (!linksRequirementMet) return;
                                if (finishingTaskId) {
                                    completeTaskMutation.mutate(finishingTaskId);
                                    setEndTaskConfirmOpen(false);
                                }
                            }}
                        >
                            Yes, Submit
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>

            {/* Overtime Modal */}
            <Dialog open={isOvertimeModalOpen} onOpenChange={setIsOvertimeModalOpen}>
                <DialogContent className="max-w-md p-0 overflow-hidden font-sans">
                    <div className="p-4 border-b bg-white dark:bg-zinc-900">
                        <h2 className="text-[18px] font-bold text-gray-700 dark:text-zinc-400">Request Overtime</h2>
                    </div>
                    <div className="p-6 space-y-6">
                        <div className="space-y-4">
                            <div className="space-y-1.5">
                                <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Additional Minutes:</label>
                                <Input
                                    type="number"
                                    value={overtimeForm.minutes}
                                    onChange={(e) => setOvertimeForm(prev => ({ ...prev, minutes: e.target.value }))}
                                    className="h-10 text-[13px] border-gray-200 dark:border-zinc-800"
                                    min="1"
                                />
                            </div>
                            <div className="space-y-1.5">
                                <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Reason for Overtime:</label>
                                <textarea
                                    value={overtimeForm.reason}
                                    onChange={(e) => setOvertimeForm(prev => ({ ...prev, reason: e.target.value }))}
                                    className="w-full border border-gray-200 rounded min-h-[100px] p-3 text-[13px] outline-none focus:ring-1 focus:ring-emerald-500 dark:border-zinc-800"
                                    placeholder="Please explain why more time is needed..."
                                />
                            </div>
                        </div>
                    </div>
                    <div className="p-4 border-t bg-slate-50 flex justify-end gap-3 dark:bg-zinc-900">
                        <button
                            onClick={() => setIsOvertimeModalOpen(false)}
                            className="px-6 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded text-[14px] font-bold transition-colors dark:bg-zinc-900 dark:text-zinc-400"
                        >
                            Cancel
                        </button>
                        <button
                            onClick={() => {
                                if (overtimeTaskId) requestOvertimeMutation.mutate({
                                    taskId: overtimeTaskId,
                                    requestedMinutes: parseInt(overtimeForm.minutes) || 0,
                                    reason: overtimeForm.reason
                                });
                            }}
                            disabled={requestOvertimeMutation.isPending || !overtimeForm.reason.trim()}
                            className="px-6 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded text-[14px] font-bold shadow-lg disabled:opacity-50 transition-all active:scale-95"
                        >
                            {requestOvertimeMutation.isPending ? "Submitting..." : "Submit Request"}
                        </button>
                    </div>
                </DialogContent>
            </Dialog>

            {/* The "Details" action button opens one of two modals depending on
                role: IT/SEO-SMM/D&D executives get the full Files modal
                (dropzone + rich-text detail); Product Posting Executive gets
                the simpler links-only form their workflow actually needs. */}
            {isProductPostingExecutive ? (
                <AddLinksModal task={filesModalTask} onClose={() => setFilesModalTask(null)} />
            ) : (
                <FilesModal task={filesModalTask} onClose={() => setFilesModalTask(null)} canUpload={canExecuteTasks} />
            )}
        </div>
        </>
    );
}

interface TaskFileEntry {
    id: string;
    fileUrl: string | null;
    fileName: string | null;
    description: string | null;
    createdAt: string;
    uploadedByName: string | null;
    qaStatus?: string | null;
    qaComment?: string | null;
}

function RichTextEditor({
    onChange,
    contentRef,
}: {
    onChange: (html: string) => void;
    contentRef?: RefObject<HTMLDivElement | null>;
}) {
    const localRef = useRef<HTMLDivElement>(null);
    const setEditorRef = (el: HTMLDivElement | null) => {
        (localRef as MutableRefObject<HTMLDivElement | null>).current = el;
        if (contentRef) (contentRef as MutableRefObject<HTMLDivElement | null>).current = el;
    };

    const handleCommand = (command: string, value: string = "") => {
        localRef.current?.focus();
        document.execCommand(command, false, value || undefined);
        onChange(localRef.current?.innerHTML || "");
    };

    return (
        <div className="rounded-[4px] border border-[#cfd7e3] dark:border-zinc-700">
            <div className="flex flex-wrap items-center gap-3 border-b border-[#cfd7e3] dark:border-zinc-700 bg-[#f8f9fa] dark:bg-zinc-800 px-3 py-2 text-[13px] text-[#44556d] dark:text-zinc-300">
                <select onMouseDown={(e) => e.preventDefault()} onChange={(e) => handleCommand('fontName', e.target.value)} className="bg-transparent outline-none cursor-pointer text-[#44556d] dark:text-zinc-300">
                    <option value="Arial">Sans Serif</option>
                    <option value="Times New Roman">Serif</option>
                    <option value="Courier New">Monospace</option>
                </select>
                <select onMouseDown={(e) => e.preventDefault()} onChange={(e) => handleCommand('fontSize', e.target.value)} className="bg-transparent outline-none cursor-pointer text-[#44556d] dark:text-zinc-300">
                    <option value="3">Normal</option>
                    <option value="1">Small</option>
                    <option value="5">Large</option>
                    <option value="7">Huge</option>
                </select>
                <button type="button" onMouseDown={(e) => { e.preventDefault(); handleCommand('bold'); }} className="font-bold hover:bg-gray-200 dark:hover:bg-zinc-700 px-1.5 py-0.5 rounded transition-colors select-none" title="Bold">B</button>
                <button type="button" onMouseDown={(e) => { e.preventDefault(); handleCommand('italic'); }} className="italic hover:bg-gray-200 dark:hover:bg-zinc-700 px-1.5 py-0.5 rounded transition-colors select-none" title="Italic">I</button>
                <button type="button" onMouseDown={(e) => { e.preventDefault(); handleCommand('underline'); }} className="underline hover:bg-gray-200 dark:hover:bg-zinc-700 px-1.5 py-0.5 rounded transition-colors select-none" title="Underline">U</button>
                <button type="button" onMouseDown={(e) => { e.preventDefault(); handleCommand('strikeThrough'); }} className="line-through hover:bg-gray-200 dark:hover:bg-zinc-700 px-1.5 py-0.5 rounded transition-colors select-none" title="Strikethrough">S</button>
                <div className="h-4 w-[1px] bg-gray-300 dark:bg-zinc-700"></div>
                <button type="button" onMouseDown={(e) => { e.preventDefault(); handleCommand('superscript'); }} className="hover:bg-gray-200 dark:hover:bg-zinc-700 px-1.5 py-0.5 rounded transition-colors select-none" title="Superscript">X²</button>
                <button type="button" onMouseDown={(e) => { e.preventDefault(); handleCommand('subscript'); }} className="hover:bg-gray-200 dark:hover:bg-zinc-700 px-1.5 py-0.5 rounded transition-colors select-none" title="Subscript">X₂</button>
                <div className="h-4 w-[1px] bg-gray-300 dark:bg-zinc-700"></div>
                <button type="button" onMouseDown={(e) => { e.preventDefault(); handleCommand('insertUnorderedList'); }} className="hover:bg-gray-200 dark:hover:bg-zinc-700 px-1.5 py-0.5 rounded transition-colors select-none" title="Bullet List">• List</button>
                <button type="button" onMouseDown={(e) => { e.preventDefault(); handleCommand('insertOrderedList'); }} className="hover:bg-gray-200 dark:hover:bg-zinc-700 px-1.5 py-0.5 rounded transition-colors select-none" title="Numbered List">1. List</button>
            </div>
            <div
                ref={setEditorRef}
                contentEditable
                suppressContentEditableWarning
                className="min-h-[140px] w-full resize-y p-4 text-[14px] outline-none focus:ring-0 overflow-auto bg-white dark:bg-zinc-900"
                style={{ cursor: "text" }}
                data-placeholder="Type description here..."
                onInput={(e) => onChange(e.currentTarget.innerHTML)}
            ></div>
        </div>
    );
}

// Product Posting Executive's "Details" form — deliberately not the Files
// modal below: their submissions are working links (posted listing URLs),
// not evidence files/a rich-text note. Submits through the same generic
// /api/tasks/:id/files endpoint (description-only, no file), which already
// works for any task regardless of department/workflow.
function AddLinksModal({ task, onClose }: { task: any; onClose: () => void }) {
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const [links, setLinks] = useState<string[]>([""]);
    const [editDrafts, setEditDrafts] = useState<Record<string, string>>({});
    const taskId = task?.id;

    const { data: uploadedRes } = useQuery<{ success: boolean; data: TaskFileEntry[] }>({
        queryKey: [`/api/tasks/${taskId}/files`],
        enabled: !!taskId,
        queryFn: () => apiRequestJson("GET", `/api/tasks/${taskId}/files`),
    });
    const submittedLinks = (uploadedRes?.data || []).filter((f) => !f.fileUrl && f.description);

    useEffect(() => {
        const next: Record<string, string> = {};
        for (const f of submittedLinks) {
            next[f.id] = f.description || "";
        }
        setEditDrafts(next);
        // Only re-seed when the server list identity changes (ids + descriptions).
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [uploadedRes?.data]);

    const submitMutation = useMutation({
        mutationFn: async () => {
            const validLinks = links.map((l) => l.trim()).filter(Boolean);
            const existingForCheck = submittedLinks.map((f) =>
                (editDrafts[f.id] ?? f.description ?? "").trim(),
            ).filter(Boolean);
            // A link that is already saved on this task (e.g. from an earlier attempt that
            // stopped half-way) is skipped quietly instead of blocking the whole batch —
            // before, one saved link made every re-send fail as a "duplicate".
            // Saved list is newest-first; Sr no of a saved link = its position oldest-first.
            const existingPos = new Map<string, number>();
            existingForCheck.forEach((l, i) => existingPos.set(normalizeTaskLinkKey(l), existingForCheck.length - i));
            const toSend = validLinks.filter((l) => !existingPos.has(normalizeTaskLinkKey(l)));
            const skippedInfo = validLinks
                .map((l, i) => ({ box: i + 1, pos: existingPos.get(normalizeTaskLinkKey(l)) }))
                .filter((x) => x.pos !== undefined)
                .map((x) => `box ${x.box} = saved link #${x.pos}`);
            const skipped = skippedInfo.length;
            // No browser-side "duplicate" blocking any more: the server is the single judge
            // (same rule, same task only) and its answer is shown per link below.
            // Send one by one and keep going; whatever fails stays in the boxes to re-send.
            const failed: string[] = [];
            let firstError = "";
            let saved = 0;
            for (const link of toSend) {
                try {
                    const form = new FormData();
                    form.append("description", link);
                    await apiRequestJson("POST", `/api/tasks/${taskId}/files`, form);
                    saved++;
                } catch (e: any) {
                    failed.push(link);
                    if (!firstError) firstError = `${e?.message || "Request failed"} → ${link.slice(0, 80)}`;
                }
            }
            return { saved, failed, skipped, skippedInfo, firstError };
        },
        onSuccess: ({ saved, failed, skipped, skippedInfo, firstError }) => {
            queryClient.invalidateQueries({ queryKey: [`/api/tasks/${taskId}/files`] });
            queryClient.invalidateQueries({ queryKey: ["project-tasks-direct"] });
            setLinks(failed.length ? failed : [""]);
            const extra = skipped
                ? ` ${skipped} link(s) were already saved on this task, so not added again (${skippedInfo.join(", ")}).`
                : "";
            if (failed.length) {
                toast({
                    title: `${saved} link(s) saved, ${failed.length} not saved`,
                    description: `${firstError}. The unsaved links are still in the boxes — press Send Links again.${extra}`,
                    variant: "destructive",
                });
            } else if (saved === 0 && skipped > 0) {
                toast({ title: "Already saved", description: extra.trim(), variant: "destructive" });
            } else {
                toast({ title: "Sent", description: `${saved} link(s) submitted.${extra}` });
            }
        },
        onError: (err: any) => {
            toast({ title: err?.message || "Failed to send links", variant: "destructive" });
        },
    });

    const updateMutation = useMutation({
        mutationFn: async () => {
            const changes = submittedLinks.filter((f) => {
                const draft = (editDrafts[f.id] || "").trim();
                return draft && draft !== (f.description || "").trim();
            });
            if (changes.length === 0) throw new Error("No link changes to save.");
            const allAfterEdit = submittedLinks.map((f) => (editDrafts[f.id] || f.description || "").trim()).filter(Boolean);
            const dupMsg = assertAllTaskLinksUnique(allAfterEdit);
            if (dupMsg) throw new Error(dupMsg);
            for (const f of changes) {
                await apiRequestJson("PATCH", `/api/tasks/${taskId}/files/${f.id}`, {
                    description: (editDrafts[f.id] || "").trim(),
                });
            }
            return changes.length;
        },
        onSuccess: (count) => {
            queryClient.invalidateQueries({ queryKey: [`/api/tasks/${taskId}/files`] });
            queryClient.invalidateQueries({ queryKey: ["project-tasks-direct"] });
            toast({
                title: "Links updated",
                description: `${count} link(s) saved. Re-submit the task when ready — updated links need QA approval again.`,
            });
        },
        onError: (err: any) => {
            toast({ title: err?.message || "Failed to update links", variant: "destructive" });
        },
    });

    if (!task) return null;
    const hasValidLink = links.some((l) => l.trim());
    // Once submitted for review (or fully done), the task is locked — same
    // rule as FilesModal and the "+" submit button elsewhere: no more work
    // until the manager reviews it. Blocked / ToDo / InProgress (rework after
    // Manager, QA, or VM rejection) stays editable so the executive can fix links.
    const isLocked = task.status === "READY_FOR_QA" || task.status === "Completed";
    // Rework = the task came back (manager/QA rejected it, or a link was rejected): then every
    // submitted link is shown for editing. Otherwise links already sent stay hidden — only the
    // counts show, and the executive just adds the next ones.
    const isRework = task.status === "Blocked" || submittedLinks.some((f) => f.qaStatus === "rejected");
    const canEditExisting = !isLocked && submittedLinks.length > 0 && isRework;
    const requiredCount = getRequiredLinksCount(task);
    const remainingCount = requiredCount !== null ? Math.max(0, requiredCount - submittedLinks.length) : null;
    const requirementMet = requiredCount !== null && submittedLinks.length >= requiredCount;
    const canAddMore = !isLocked && !requirementMet;
    const hasEditChanges = submittedLinks.some(
        (f) => (editDrafts[f.id] || "").trim() !== (f.description || "").trim(),
    );

    return (
        <Dialog open={!!task} onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-w-[95vw] w-[700px] max-h-[90vh] bg-white p-0 flex flex-col border-none overflow-hidden rounded-xl shadow-2xl dark:bg-zinc-900">
                <div className="p-6 border-b border-gray-100 dark:border-zinc-800 flex-shrink-0">
                    <h2 className="text-[20px] font-bold text-gray-700 dark:text-zinc-300">Links</h2>
                </div>

                <div className="p-8 space-y-6 bg-white overflow-y-auto dark:bg-zinc-900">
                    {requiredCount !== null && (
                        <div className="grid grid-cols-3 gap-3">
                            <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-center dark:border-zinc-700 dark:bg-zinc-800">
                                <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Total Links</div>
                                <div className="text-[22px] font-extrabold text-slate-800 dark:text-zinc-100">{requiredCount}</div>
                            </div>
                            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-center dark:border-emerald-900 dark:bg-emerald-950/30">
                                <div className="text-[11px] font-bold uppercase tracking-wide text-emerald-700">Submitted</div>
                                <div className="text-[22px] font-extrabold text-emerald-700">{submittedLinks.length}</div>
                            </div>
                            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-center dark:border-amber-900 dark:bg-amber-950/30">
                                <div className="text-[11px] font-bold uppercase tracking-wide text-amber-700">Remaining</div>
                                <div className="text-[22px] font-extrabold text-amber-700">{remainingCount}</div>
                            </div>
                        </div>
                    )}

                    <div className={requiredCount !== null ? "hidden" : undefined}>
                        <h3 className="text-[13px] font-bold text-gray-700 dark:text-zinc-300 mb-2">Required Links</h3>
                        {getRequiredLinksCount(task) === null ? (
                            <p className="text-[13px] text-gray-400">No link requirement set by the manager.</p>
                        ) : (
                            <p className="text-[13px] text-gray-700 dark:text-zinc-300">
                                <span className="font-extrabold text-[16px]">{getRequiredLinksCount(task)}</span> link{getRequiredLinksCount(task) === 1 ? "" : "s"} required.
                            </p>
                        )}
                    </div>

                    <div>
                        <h3 className="text-[13px] font-bold text-gray-700 dark:text-zinc-300 mb-2">Submitted Links</h3>
                        {submittedLinks.length === 0 ? (
                            <p className="text-[13px] text-gray-400">No links submitted yet.</p>
                        ) : (
                            <>
                                <p className="text-[13px] text-emerald-700 dark:text-emerald-500 mb-1.5">
                                    <span className="font-extrabold text-[16px]">{submittedLinks.length}</span> link{submittedLinks.length === 1 ? "" : "s"} submitted.
                                </p>
                                {canEditExisting ? (
                                    <div className="space-y-2">
                                        <p className="text-[12px] text-amber-700 dark:text-amber-400 font-medium">
                                            Task is back for rework — edit links below, then Update Links and re-submit the task.
                                        </p>
                                        {submittedLinks.map((f) => (
                                            <div key={f.id} className="space-y-1">
                                                <div className="flex items-center gap-2">
                                                    <Input
                                                        value={editDrafts[f.id] ?? f.description ?? ""}
                                                        onChange={(e) =>
                                                            setEditDrafts((prev) => ({ ...prev, [f.id]: e.target.value }))
                                                        }
                                                        className="h-10 text-[13px] border-gray-200 dark:border-zinc-800"
                                                        placeholder="https://..."
                                                    />
                                                    {f.qaStatus === "rejected" && (
                                                        <span className="shrink-0 rounded-full bg-rose-100 text-rose-700 px-2 py-0.5 text-[11px] font-bold">
                                                            Rejected
                                                        </span>
                                                    )}
                                                    {f.qaStatus === "approved" && (
                                                        <span className="shrink-0 rounded-full bg-emerald-100 text-emerald-700 px-2 py-0.5 text-[11px] font-bold">
                                                            Approved
                                                        </span>
                                                    )}
                                                </div>
                                                {f.qaStatus === "rejected" && f.qaComment && (
                                                    <p className="text-[11px] text-rose-600 px-1">QA: {f.qaComment}</p>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                ) : null}
                            </>
                        )}
                    </div>

                    {canAddMore ? (
                        <div className="space-y-2">
                            <label className="text-[13px] font-bold text-gray-600 dark:text-zinc-300">Add Link(s)</label>
                            <div className="space-y-2">
                                {links.map((link, idx) => (
                                    <div key={idx} className="flex items-center gap-2">
                                        <span className="w-8 shrink-0 text-right text-[13px] font-bold text-gray-500 dark:text-zinc-400">
                                            {idx + 1}.
                                        </span>
                                        <Input
                                            value={link}
                                            placeholder="https://..."
                                            onChange={(e) => {
                                                const next = [...links];
                                                next[idx] = e.target.value;
                                                setLinks(next);
                                            }}
                                            className="h-10 text-[13px] border-gray-200 dark:border-zinc-800"
                                        />
                                    </div>
                                ))}
                            </div>
                            <div className="flex gap-2">
                                <button
                                    onClick={() => setLinks((prev) => [...prev, ""])}
                                    disabled={requiredCount !== null && submittedLinks.length + links.length >= requiredCount}
                                    className="bg-[#00a65a] hover:bg-[#008d4c] text-white px-4 py-2 rounded text-[13px] font-bold disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    Add Link
                                </button>
                                {links.length > 1 && (
                                    <button
                                        onClick={() => setLinks((prev) => prev.slice(0, -1))}
                                        className="bg-gray-100 hover:bg-gray-200 text-gray-700 px-4 py-2 rounded text-[13px] font-bold dark:bg-zinc-800 dark:text-zinc-300"
                                    >
                                        Remove Link
                                    </button>
                                )}
                            </div>
                        </div>
                    ) : isLocked ? (
                        <div className="bg-slate-50 border border-slate-200 text-slate-500 text-[13px] font-semibold rounded-md px-4 py-3 dark:bg-zinc-800 dark:border-zinc-700 dark:text-zinc-400">
                            This task has been submitted for review — no more links can be sent until your manager reviews it.
                        </div>
                    ) : requirementMet && !canEditExisting ? (
                        <div className="bg-slate-50 border border-slate-200 text-slate-500 text-[13px] font-semibold rounded-md px-4 py-3 dark:bg-zinc-800 dark:border-zinc-700 dark:text-zinc-400">
                            The required number of links has already been submitted.
                        </div>
                    ) : null}
                </div>

                <div className="p-4 border-t bg-slate-50 flex justify-end gap-3 dark:bg-zinc-900 flex-shrink-0">
                    <button
                        onClick={onClose}
                        className="px-6 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded text-[14px] font-bold transition-colors dark:bg-zinc-900 dark:text-zinc-400"
                    >
                        Close
                    </button>
                    {canEditExisting && (
                        <button
                            onClick={() => updateMutation.mutate()}
                            disabled={updateMutation.isPending || !hasEditChanges}
                            className="px-6 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded text-[14px] font-bold shadow-lg disabled:opacity-50 transition-all active:scale-95"
                        >
                            {updateMutation.isPending ? "Updating..." : "Update Links"}
                        </button>
                    )}
                    {canAddMore && (
                        <button
                            onClick={() => submitMutation.mutate()}
                            disabled={submitMutation.isPending || !hasValidLink || (requiredCount !== null && submittedLinks.length + links.filter(l => l.trim()).length > requiredCount)}
                            className="px-6 py-2 bg-[#008d4c] hover:bg-[#00733e] text-white rounded text-[14px] font-bold shadow-lg disabled:opacity-50 transition-all active:scale-95"
                        >
                            {submitMutation.isPending ? "Sending..." : "Send Links"}
                        </button>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}

function FilesModal({ task, onClose, canUpload }: { task: any; onClose: () => void; canUpload: boolean }) {
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const [pendingFiles, setPendingFiles] = useState<File[]>([]);
    const [description, setDescription] = useState("");
    const fileInputRef = useRef<HTMLInputElement>(null);
    const editorRef = useRef<HTMLDivElement | null>(null);
    const submittingRef = useRef(false);
    const taskId = task?.id;

    const { data: uploadedRes } = useQuery<{ success: boolean; data: TaskFileEntry[] }>({
        queryKey: [`/api/tasks/${taskId}/files`],
        enabled: !!taskId,
        queryFn: () => apiRequestJson("GET", `/api/tasks/${taskId}/files`),
    });
    const uploadedFiles = uploadedRes?.data || [];

    const getPlainDescription = () => {
        const html = editorRef.current?.innerHTML ?? description;
        return html.replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim();
    };

    const clearEditor = () => {
        setDescription("");
        if (editorRef.current) editorRef.current.innerHTML = "";
    };

    const submitMutation = useMutation({
        mutationFn: async (payload: { files: File[]; plainText: string }) => {
            if (payload.files.length === 0 && !payload.plainText) {
                throw new Error("Attach at least one file or add a description.");
            }
            const form = new FormData();
            payload.files.forEach((f) => form.append("files", f));
            if (payload.plainText) form.append("description", payload.plainText);
            return apiRequestJson("POST", `/api/tasks/${taskId}/files`, form);
        },
        onSuccess: () => {
            submittingRef.current = false;
            queryClient.invalidateQueries({ queryKey: [`/api/tasks/${taskId}/files`] });
            setPendingFiles([]);
            clearEditor();
            if (fileInputRef.current) fileInputRef.current.value = "";
            toast({ title: "Sent", description: "Your files/detail were submitted." });
        },
        onError: (err: any) => {
            submittingRef.current = false;
            toast({ title: err?.message || "Failed to send files", variant: "destructive" });
        },
    });

    const isLocked = task?.status === "READY_FOR_QA" || task?.status === "Completed";

    const handleSubmit = (filesOverride?: File[]) => {
        if (!task || isLocked || submitMutation.isPending || submittingRef.current) return;
        const files = filesOverride ?? pendingFiles;
        const plainText = getPlainDescription();
        if (files.length === 0 && !plainText) {
            toast({
                title: "Attach at least one file or add a description.",
                variant: "destructive",
            });
            return;
        }
        submittingRef.current = true;
        submitMutation.mutate({ files, plainText });
    };

    const onFilesChosen = (files: File[]) => {
        if (!files.length || isLocked) return;
        setPendingFiles(files);
        // Selecting / dropping files submits immediately (one request only).
        handleSubmit(files);
    };

    if (!task) return null;
    const providedLinks = extractProvidedLinks(task);

    return (
        <Dialog open={!!task} onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-w-[95vw] w-[1100px] max-h-[90vh] bg-white p-0 flex flex-col border-none overflow-hidden rounded-xl shadow-2xl dark:bg-zinc-900">
                <div className="p-6 border-b border-gray-100 dark:border-zinc-800 flex-shrink-0">
                    <h2 className="text-[20px] font-bold text-gray-700 dark:text-zinc-300">Files</h2>
                </div>

                <div className={`p-8 grid grid-cols-1 ${canUpload ? 'lg:grid-cols-2' : ''} gap-10 bg-white overflow-y-auto dark:bg-zinc-900`}>
                    {canUpload && (
                    <div className="space-y-4">
                        {isLocked && (
                            <div className="bg-rose-50 border border-rose-200 text-rose-600 text-[13px] font-semibold rounded-md px-4 py-3">
                                This task has been submitted for review — files can no longer be sent until your manager reviews it.
                            </div>
                        )}
                        <div
                            role="button"
                            tabIndex={0}
                            onClick={() => { if (!isLocked && !submitMutation.isPending) fileInputRef.current?.click(); }}
                            onDragOver={(e) => { if (!isLocked) e.preventDefault(); }}
                            onDrop={(e) => {
                                e.preventDefault();
                                if (isLocked || submitMutation.isPending) return;
                                const files = Array.from(e.dataTransfer.files || []);
                                onFilesChosen(files);
                            }}
                            className={`border border-gray-300 dark:border-zinc-700 rounded-md h-[220px] flex flex-col items-center justify-center gap-3 transition-colors ${isLocked || submitMutation.isPending ? "opacity-50 cursor-not-allowed" : "cursor-pointer hover:border-emerald-400"}`}
                        >
                            <Upload className="w-8 h-8 text-slate-400" />
                            <p className="text-[14px] font-semibold text-gray-600 dark:text-zinc-300 text-center px-4">
                                {submitMutation.isPending
                                    ? "Uploading..."
                                    : pendingFiles.length > 0
                                      ? `${pendingFiles.length} file(s) selected`
                                      : "Drop files here or click to upload & send."}
                            </p>
                            <input
                                ref={fileInputRef}
                                type="file"
                                multiple
                                disabled={isLocked || submitMutation.isPending}
                                className="hidden"
                                onChange={(e) => {
                                    const files = Array.from(e.target.files || []);
                                    onFilesChosen(files);
                                    e.target.value = "";
                                }}
                            />
                        </div>

                        <label className="block text-[14px] font-bold text-gray-700 dark:text-zinc-300 pt-2">Detail</label>
                        <RichTextEditor onChange={setDescription} contentRef={editorRef} />
                        <Button
                            className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold h-11"
                            disabled={submitMutation.isPending || isLocked}
                            onClick={() => handleSubmit()}
                        >
                            {submitMutation.isPending ? "Sending..." : "Send Files"}
                        </Button>
                        <p className="text-xs text-slate-500 dark:text-zinc-400">
                            Choosing files uploads them automatically. Use Send Files for description-only updates.
                        </p>
                    </div>
                    )}

                    <div className="space-y-6">
                        <div>
                            <h4 className="text-[14px] font-bold text-gray-700 dark:text-zinc-300 mb-2">Uploaded Files</h4>
                            <div className="border-t border-gray-100 dark:border-zinc-800 pt-2 space-y-2">
                                {uploadedFiles.filter((f) => f.fileUrl).length === 0 ? (
                                    <p className="text-[13px] text-gray-400">No files uploaded yet.</p>
                                ) : uploadedFiles.filter((f) => f.fileUrl).map((f) => (
                                    <a key={f.id} href={f.fileUrl!} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-[13px] text-emerald-600 hover:underline">
                                        <Paperclip className="w-3.5 h-3.5" /> {f.fileName || "File"}
                                    </a>
                                ))}
                            </div>
                        </div>

                        <div>
                            <h4 className="text-[14px] font-bold text-gray-700 dark:text-zinc-300 mb-2">Uploaded Discription</h4>
                            <div className="border-t border-gray-100 dark:border-zinc-800 pt-2 space-y-2">
                                {uploadedFiles.filter((f) => f.description).length === 0 ? (
                                    <p className="text-[13px] text-gray-400">No description submitted yet.</p>
                                ) : uploadedFiles.filter((f) => f.description).map((f) => (
                                    <p key={f.id} className="text-[13px] text-gray-600 dark:text-zinc-400">{f.description}</p>
                                ))}
                            </div>
                        </div>

                        <div>
                            <h4 className="text-[14px] font-bold text-gray-700 dark:text-zinc-300 mb-2">Provided Files</h4>
                            <div className="border-t border-gray-100 dark:border-zinc-800 pt-2 space-y-2">
                                {providedLinks.length === 0 ? (
                                    <p className="text-[13px] text-gray-400">No files provided by the manager.</p>
                                ) : providedLinks.map((link, i) => (
                                    <a key={i} href={link.startsWith("http") ? link : `https://${link}`} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 text-[13px] text-indigo-500 hover:underline truncate">
                                        <Paperclip className="w-3.5 h-3.5 shrink-0" /> {link}
                                    </a>
                                ))}
                            </div>
                        </div>

                        <div>
                            <h4 className="text-[14px] font-bold text-gray-700 dark:text-zinc-300 mb-2">Provided Discription</h4>
                            <p className="text-[13px] text-gray-600 dark:text-zinc-400 border-t border-gray-100 dark:border-zinc-800 pt-2">
                                {task.description || "No description provided."}
                            </p>
                        </div>
                    </div>
                </div>

                <div className="p-4 border-t bg-slate-50 dark:bg-zinc-900 flex items-center justify-end gap-3 flex-shrink-0">
                    <Button variant="outline" className="h-10 px-6" onClick={onClose}>Close</Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
