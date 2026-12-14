import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Briefcase, Calendar, Download, FileText, Send } from "lucide-react";
import { apiRequestJson, queryClient } from "@/lib/queryClient";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { PmsProjectAssignSection } from "@/pages/drm/pms-project-assign-section";

const ADMIN_ROLES = ["admin", "super_admin", "administrator", "adm"];
// Old DRM showed the "Assign Task" action only to these roles (role ids 34, 35, 36, 39, 40, 63).
const ASSIGN_ROLES = [
    "seo_smm_manager", "product_posting_manager", "posting_manager", "posting_assistant_manager",
    "dd_manager", "dnd_manager", "dd_assistant_manager", "software_manager",
    "ai_manager", "ai_assistant_manager",
];
const PAGE_SIZE = 50;

type ActivityRow = {
    id: string; legacyProId: string; company: string; person: string; project: string;
    status: string; docUpload: string | null; depApproved: string | null; projectId: string | null;
};

const fmtDateTime = (v: string | null) =>
    v ? new Date(v).toLocaleString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true }) : "-";
const fmtDate = (v: string | null) =>
    v ? new Date(v).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" }) : "-";

/** Old DRM "Create New Task" (pms-setting.php arrow): assign a task on an approved project. */
const FAMILY_BY_ROLE: Record<string, { dept: string; execRoles: string[] }> = {
    product_posting_manager: { dept: "product_posting", execRoles: ["product_posting_executive", "posting_executive"] },
    posting_manager: { dept: "product_posting", execRoles: ["product_posting_executive", "posting_executive"] },
    posting_assistant_manager: { dept: "product_posting", execRoles: ["product_posting_executive", "posting_executive"] },
    dd_manager: { dept: "dnd", execRoles: ["dd_executive"] },
    dnd_manager: { dept: "dnd", execRoles: ["dd_executive"] },
    dd_assistant_manager: { dept: "dnd", execRoles: ["dd_executive"] },
    seo_smm_manager: { dept: "seo_smm", execRoles: ["seo_smm_executive"] },
    software_manager: { dept: "software", execRoles: ["software_executive"] },
    ai_manager: { dept: "ai", execRoles: ["ai_executive"] },
    ai_assistant_manager: { dept: "ai", execRoles: ["ai_executive"] },
};

type TaskTemplate = { id: string; name: string; time: number; detail?: string | null; groupName?: string | null };

const nowLabel = () => {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    let h = d.getHours();
    const ampm = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(h)}:${p(d.getMinutes())} ${ampm}`;
};

function AssignTaskModal({ row, role, onClose }: { row: ActivityRow | null; role: string; onClose: () => void }) {
    const { toast } = useToast();
    const family = FAMILY_BY_ROLE[role];
    const [assigneeId, setAssigneeId] = useState("");
    const [templateId, setTemplateId] = useState("");
    const [links, setLinks] = useState("");
    const [nextDay, setNextDay] = useState("");
    const [detail, setDetail] = useState("");
    const open = !!row;

    const { data: people = [], isLoading: loadingPeople } = useQuery<any[]>({
        queryKey: ["pms-setting-assignees", family?.execRoles.join(",")],
        enabled: open && !!family,
        staleTime: 300_000,
        queryFn: async () => {
            const lists = await Promise.all((family?.execRoles ?? []).map((r) =>
                apiRequestJson("GET", `/api/users?role=${encodeURIComponent(r)}`).catch(() => ({ users: [] }))));
            const seen = new Set<string>();
            const out: any[] = [];
            for (const l of lists) for (const u of (l?.users ?? [])) {
                if (!u?.id || seen.has(u.id) || u.isDeactive || u.isActive === false) continue;
                seen.add(u.id);
                out.push(u);
            }
            return out.sort((a, b) => String(a.fullName || "").localeCompare(String(b.fullName || "")));
        },
    });

    const { data: templates = [], isLoading: loadingTemplates } = useQuery<TaskTemplate[]>({
        queryKey: ["/api/pms/task-templates", family?.dept],
        enabled: open && !!family,
        staleTime: 300_000,
        queryFn: () => apiRequestJson("GET", `/api/pms/task-templates?department=${encodeURIComponent(family?.dept || "")}`),
    });

    const grouped = useMemo(() => {
        const m = new Map<string, TaskTemplate[]>();
        for (const t of templates) {
            const g = t.groupName || "Main";
            if (!m.has(g)) m.set(g, []);
            m.get(g)!.push(t);
        }
        return Array.from(m.entries());
    }, [templates]);
    const template = templates.find((t) => t.id === templateId);

    const reset = () => { setAssigneeId(""); setTemplateId(""); setLinks(""); setNextDay(""); setDetail(""); };

    const assign = useMutation({
        mutationFn: async () => apiRequestJson("POST", `/api/product-posting/projects/${row!.projectId}/assign-task`, {
            assigneeId,
            title: template!.name,
            description: detail.trim() || template?.detail || undefined,
            links: links.trim() || undefined,
            dueDate: nextDay ? new Date(nextDay).toISOString() : undefined,
            assignedDurationMinutes: Number(template?.time) || 0,
        }),
        onSuccess: () => {
            toast({ title: "Task assigned" });
            queryClient.invalidateQueries({ queryKey: ["/api/pms/setting/activity"] });
            queryClient.invalidateQueries({ queryKey: ["/api/product-posting/manager/queue"] });
            reset();
            onClose();
        },
        onError: (e: any) => toast({ title: "Assignment failed", description: e?.message || "Failed to assign task", variant: "destructive" }),
    });

    const submit = () => {
        if (!assigneeId) return toast({ title: "Choose the person", variant: "destructive" });
        if (!template) return toast({ title: "Choose the task", variant: "destructive" });
        assign.mutate();
    };

    const field = "h-10 w-full rounded-md border border-gray-300 bg-white px-3 text-[13px] dark:border-zinc-700 dark:bg-zinc-900";
    return (
        <Dialog open={open} onOpenChange={(o) => { if (!o) { reset(); onClose(); } }}>
            <DialogContent className="sm:max-w-[560px]">
                <DialogHeader>
                    <DialogTitle className="text-[20px] font-bold text-gray-700 dark:text-zinc-300">
                        Create New Task <span className="text-[14px] font-bold text-emerald-500">{open ? nowLabel() : ""}</span>
                    </DialogTitle>
                </DialogHeader>
                <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="mb-1 block text-[13px] font-semibold text-gray-600">Company</label>
                            <input readOnly value={row?.company || ""} className={`${field} bg-slate-100`} />
                        </div>
                        <div>
                            <label className="mb-1 block text-[13px] font-semibold text-gray-600">Project</label>
                            <input readOnly value={row?.project || ""} className={`${field} bg-slate-100`} />
                        </div>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="mb-1 block text-[13px] font-semibold text-gray-600">Person</label>
                            <select value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)} className={field}>
                                <option value="">{loadingPeople ? "Loading..." : "Choose..."}</option>
                                {people.map((u: any) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
                            </select>
                        </div>
                        <div>
                            <label className="mb-1 block text-[13px] font-semibold text-gray-600">Task</label>
                            <select value={templateId} onChange={(e) => setTemplateId(e.target.value)} className={field}>
                                <option value="">{loadingTemplates ? "Loading..." : "Choose..."}</option>
                                {grouped.map(([g, list]) => (
                                    <optgroup key={g} label={g}>
                                        {list.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                                    </optgroup>
                                ))}
                            </select>
                        </div>
                    </div>
                    <div className="grid grid-cols-3 gap-4">
                        <div>
                            <label className="mb-1 block text-[13px] font-semibold text-gray-600">Task Time</label>
                            <input readOnly value={template ? `${template.time} min` : ""} className={`${field} bg-slate-100`} />
                        </div>
                        <div>
                            <label className="mb-1 block text-[13px] font-semibold text-gray-600">Links</label>
                            <input value={links} onChange={(e) => setLinks(e.target.value)} placeholder="Working Links" className={field} />
                        </div>
                        <div>
                            <label className="mb-1 block text-[13px] font-semibold text-gray-600">Next Day</label>
                            <input type="datetime-local" value={nextDay} onChange={(e) => setNextDay(e.target.value)} className={field} />
                        </div>
                    </div>
                    <div>
                        <label className="mb-1 block text-[13px] font-semibold text-gray-600">Detail</label>
                        <textarea value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="Add detail"
                            className="min-h-[90px] w-full rounded-md border border-gray-300 p-3 text-[13px] dark:border-zinc-700 dark:bg-zinc-900" />
                    </div>
                </div>
                <DialogFooter>
                    <Button variant="secondary" onClick={() => { reset(); onClose(); }}>Close</Button>
                    <Button className="bg-emerald-600 hover:bg-emerald-700" disabled={assign.isPending} onClick={submit}>
                        {assign.isPending ? "Saving..." : "Save"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function OverviewRow({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex items-center gap-2 text-[14px]">
            <span className="min-w-[160px] font-bold text-gray-600 dark:text-zinc-300">{label}</span>
            <span className="font-bold text-gray-400">&gt;</span>
            <span className="break-all font-semibold text-gray-700 dark:text-zinc-400">{value || ""}</span>
        </div>
    );
}

/** Click on No#: same "Projects Overview & Verification" view as the PP manager dashboard (read only). */
function ProjectDocsModal({ row, onClose }: { row: ActivityRow | null; onClose: () => void }) {
    const pid = row?.projectId || "";
    const { data: details, isLoading: loadingDetails } = useQuery<any>({
        queryKey: ["/api/projects/details", pid],
        enabled: !!pid,
        queryFn: () => apiRequestJson("GET", `/api/projects/${pid}/details`).then((r: any) => r?.data ?? null).catch(() => null),
    });
    const { data: docs = [], isLoading: loadingDocs } = useQuery<any[]>({
        queryKey: ["/api/projects/documents", pid],
        enabled: !!pid,
        queryFn: () => apiRequestJson("GET", `/api/projects/${pid}/documents`).then((r: any) => r?.data ?? []).catch(() => []),
    });
    const files = [
        ...docs.filter((d: any) => d?.documentUrl && d.documentUrl !== "none" && d.documentUrl !== "#").map((d: any) => String(d.documentUrl)),
        ...(details?.evidenceUrl ? [String(details.evidenceUrl)] : []),
    ].filter((u, i, a) => a.indexOf(u) === i);
    const rawTime = row?.docUpload || docs[0]?.createdAt || details?.createdAt;
    const uploadTime = rawTime
        ? new Date(rawTime).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true }).replace(",", "")
        : "N/A";
    const company = details?.project?.companyName || row?.company || "N/A";
    const loading = !!pid && (loadingDetails || loadingDocs);

    return (
        <Dialog open={!!row} onOpenChange={(o) => { if (!o) onClose(); }}>
            <DialogContent className="flex max-h-[85vh] max-w-[1100px] flex-col overflow-hidden rounded-xl border-none bg-white p-0 shadow-2xl dark:bg-zinc-900">
                <div className="flex flex-shrink-0 items-center justify-between border-b bg-gray-50/30 px-6 py-4">
                    <DialogTitle className="text-[14px] font-bold uppercase tracking-[0.05em] text-gray-500 dark:text-zinc-400">Projects Overview &amp; Verification</DialogTitle>
                </div>
                <div className="overflow-y-auto p-8 pb-10">
                    {loading ? (
                        <div className="space-y-3">
                            {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-6 w-full" />)}
                        </div>
                    ) : (
                        <div className="grid grid-cols-1 gap-12 lg:grid-cols-[1.5fr,1fr]">
                            <div className="space-y-6">
                                <div className="flex items-start justify-between">
                                    <div className="flex items-center gap-5">
                                        <div className="flex h-14 w-14 items-center justify-center rounded-lg bg-gradient-to-br from-blue-400 to-blue-600 shadow-lg shadow-blue-100">
                                            <Briefcase className="h-7 w-7 text-white" />
                                        </div>
                                        <div>
                                            <h3 className="text-[22px] font-bold leading-tight tracking-tight text-gray-900 dark:text-zinc-100">{company}</h3>
                                            <p className="text-[15px] font-medium text-gray-500 dark:text-zinc-400">Sales Person: {row?.person || "N/A"}</p>
                                        </div>
                                    </div>
                                    <div className="flex items-start gap-2 pt-1">
                                        <Calendar className="h-5 w-5 text-[#00a65a]" />
                                        <div className="text-right">
                                            <p className="text-[13px] font-bold text-gray-700 dark:text-zinc-400">Upload Date</p>
                                            <p className="whitespace-nowrap text-[12px] text-gray-500 dark:text-zinc-400">{uploadTime}</p>
                                        </div>
                                    </div>
                                </div>
                                <div className="space-y-3 pt-2">
                                    <h4 className="text-[14px] font-bold uppercase text-gray-800 dark:text-zinc-100">Project Details :</h4>
                                    <div className="grid gap-2 pl-1">
                                        <OverviewRow label="Project No" value={row?.legacyProId ? `#${row.legacyProId}` : "N/A"} />
                                        <OverviewRow label="Company" value={company} />
                                        <OverviewRow label="Sales Person" value={row?.person || "N/A"} />
                                        <OverviewRow label="Project" value={row?.project || "N/A"} />
                                        <OverviewRow label="Package" value={details?.packageName || "N/A"} />
                                        <OverviewRow label="Web_url" value={details?.minisiteUrl || "N/A"} />
                                        <OverviewRow label="Phone" value={details?.phone || "N/A"} />
                                        <OverviewRow label="Mobile" value={details?.mobile || "N/A"} />
                                        <OverviewRow label="Address" value={details?.address || "N/A"} />
                                        <OverviewRow label="Referance_web" value={details?.reference || "N/A"} />
                                        <OverviewRow label="Categories" value={details?.categories || "N/A"} />
                                        <OverviewRow label="Detail" value={details?.detailNotes || "N/A"} />
                                    </div>
                                </div>
                                <div className="flex items-center gap-4 border-t border-gray-100 pt-6 dark:border-zinc-800">
                                    <Button variant="outline" className="h-11 rounded px-10 text-[14px]" onClick={onClose}>Close</Button>
                                </div>
                            </div>
                            <div className="h-fit space-y-6 rounded-xl border border-gray-100 bg-gray-50/50 p-6 dark:border-zinc-800 dark:bg-zinc-900">
                                <div className="flex items-center justify-between border-b pb-3">
                                    <h4 className="text-[14px] font-bold uppercase tracking-wide text-gray-700 dark:text-zinc-400">Attached Files</h4>
                                </div>
                                <div className="space-y-3">
                                    {files.length === 0 ? (
                                        <div className="flex items-center justify-center rounded-xl border border-dashed border-gray-200 p-6 text-[12px] font-medium text-gray-400 dark:border-zinc-800">
                                            {pid ? "No file attached" : "Old project not linked to the new system"}
                                        </div>
                                    ) : files.map((url) => (
                                        <a key={url} href={url} target="_blank" rel="noopener noreferrer"
                                            className="group flex items-center justify-between rounded-xl border border-gray-100 bg-white p-3 no-underline shadow-sm transition-all hover:border-[#00a65a] dark:border-zinc-800 dark:bg-zinc-900">
                                            <div className="flex items-center gap-3">
                                                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-50 text-[#00a65a] ring-4 ring-emerald-50/50 dark:bg-zinc-800">
                                                    <FileText className="h-5 w-5" />
                                                </div>
                                                <p className="mb-0 max-w-[220px] truncate text-[13px] font-bold text-gray-800 dark:text-zinc-100">
                                                    {url.split("/").pop()?.split("?")[0] || "Attached Document"}
                                                </p>
                                            </div>
                                            <Download className="h-4 w-4 text-gray-400 transition-colors group-hover:text-[#00a65a]" />
                                        </a>
                                    ))}
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}

/** Department managers: old DRM pms-setting.php "List of Project Activity". */
function ProjectActivityList({ role }: { role: string }) {
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(1);
    const { data, isLoading, isError } = useQuery<{ items: ActivityRow[] }>({
        queryKey: ["/api/pms/setting/activity", role],
        queryFn: () => apiRequestJson("GET", "/api/pms/setting/activity"),
    });
    const canAssign = ASSIGN_ROLES.includes(role);
    const [assignRow, setAssignRow] = useState<ActivityRow | null>(null);
    const [docsRow, setDocsRow] = useState<ActivityRow | null>(null);

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        const items = data?.items ?? [];
        if (!q) return items;
        return items.filter((r) =>
            [r.legacyProId, r.company, r.person, r.project, r.status].some((v) => String(v ?? "").toLowerCase().includes(q)));
    }, [data, search]);
    const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    const current = Math.min(page, pages);
    const rows = filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

    return (
        <div>
            <h1 className="mb-4 text-[16px] font-bold uppercase tracking-tight text-slate-600 dark:text-zinc-300">List of Project Activity</h1>
            <div className="rounded-md border border-slate-100 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
                <div className="mb-3 flex items-center justify-between gap-3">
                    <span className="text-xs text-slate-500">{filtered.length} projects</span>
                    <Input
                        value={search}
                        onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                        placeholder="Search..."
                        className="h-8 w-56 text-xs"
                    />
                </div>
                <div className="overflow-x-auto">
                    <table className="w-full text-left text-[13px]">
                        <thead className="bg-slate-50 text-slate-700 dark:bg-zinc-800 dark:text-zinc-200">
                            <tr>
                                <th className="px-3 py-2">No#</th>
                                <th className="px-3 py-2">Company</th>
                                <th className="px-3 py-2">Person</th>
                                <th className="px-3 py-2">Project</th>
                                <th className="px-3 py-2">Status</th>
                                <th className="px-3 py-2">Doc Upload</th>
                                <th className="px-3 py-2">Dep Approved</th>
                                {canAssign && <th className="px-3 py-2">Action</th>}
                            </tr>
                        </thead>
                        <tbody>
                            {isLoading && Array.from({ length: 8 }).map((_, i) => (
                                <tr key={`sk-${i}`}><td colSpan={8} className="px-3 py-2"><Skeleton className="h-6 w-full" /></td></tr>
                            ))}
                            {isError && <tr><td colSpan={8} className="px-3 py-6 text-center text-red-500">Failed to load projects.</td></tr>}
                            {!isLoading && !isError && rows.length === 0 && (
                                <tr><td colSpan={8} className="px-3 py-6 text-center text-slate-500">No records found.</td></tr>
                            )}
                            {rows.map((r) => (
                                <tr key={r.id} className="border-b border-slate-100 hover:bg-slate-50 dark:border-zinc-800 dark:hover:bg-zinc-800/50">
                                    <td className="px-3 py-2 font-bold">
                                        <button type="button" onClick={() => setDocsRow(r)} title="View documents"
                                            className="text-blue-600 hover:underline">
                                            {r.legacyProId ? `#${r.legacyProId}` : "-"}
                                        </button>
                                    </td>
                                    <td className="px-3 py-2 font-semibold">{r.company}</td>
                                    <td className="px-3 py-2">{r.person}</td>
                                    <td className="px-3 py-2">{r.project}</td>
                                    <td className="px-3 py-2">
                                        <span className={`rounded-full px-2 py-0.5 text-[11px] ${r.status === "Start Work" ? "bg-slate-100 text-slate-700" : "bg-amber-100 text-amber-700"}`}>
                                            {r.status}
                                        </span>
                                    </td>
                                    <td className="px-3 py-2 whitespace-nowrap">{fmtDateTime(r.docUpload)}</td>
                                    <td className="px-3 py-2 whitespace-nowrap">{fmtDate(r.depApproved)}</td>
                                    {canAssign && (
                                        <td className="px-3 py-2">
                                            {r.projectId ? (
                                                <button type="button" onClick={() => setAssignRow(r)} title="Assign Task" className="text-red-500 hover:text-red-600">
                                                    <Send className="h-4 w-4" />
                                                </button>
                                            ) : "-"}
                                        </td>
                                    )}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                {pages > 1 && (
                    <div className="mt-3 flex items-center justify-end gap-2 text-xs">
                        <Button size="sm" variant="outline" disabled={current <= 1} onClick={() => setPage(current - 1)}>Prev</Button>
                        <span>Page {current} of {pages}</span>
                        <Button size="sm" variant="outline" disabled={current >= pages} onClick={() => setPage(current + 1)}>Next</Button>
                    </div>
                )}
            </div>
            <AssignTaskModal row={assignRow} role={role} onClose={() => setAssignRow(null)} />
            <ProjectDocsModal row={docsRow} onClose={() => setDocsRow(null)} />
        </div>
    );
}

export default function PmsSettingPage() {
    const role = String(sessionStorage.getItem("userRole") || "").trim().toLowerCase().replace(/\s+/g, "_");
    return (
        <div className="p-6 bg-[#f8f9fa] min-h-[calc(100vh-60px)] dark:bg-zinc-950">
            {ADMIN_ROLES.includes(role) ? <PmsProjectAssignSection /> : <ProjectActivityList role={role} />}
        </div>
    );
}
