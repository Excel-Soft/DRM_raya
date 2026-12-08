import { useEffect, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, PlusCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableRowsSkeleton } from "@/components/skeletons";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";

// Old DRM "Sale Meeting Report" (sale_meeting_report.php): meetings table + the
// Sales Manager → agents activity matrix with meeting time and comments.

type MeetingRow = {
    no: number; id: string; createDate: string | null; salePerson: string; manager: string; type: string;
    detail: string; durationSeconds: number | null; status: string; start: string | null; end: string | null;
    deptComment: string | null; hodComment: string | null;
};
type MeetingsResponse = {
    success: boolean; title: string; canDeptComment: boolean; canHodComment: boolean;
    total: number; page: number; limit: number; rows: MeetingRow[];
};
type Cell = { method: string; achieved: number; percent: number; defaultMinutes: number };
type ActivityRow = {
    sn: number; legacyId: string; name: string; isManager: boolean; cells: Cell[];
    aMinus: { n: number; percent: number }; bPlus: { n: number; percent: number };
    ttMinutes: number; dMinutes: number; spentMinutes: number; freeMinutes: number; meetMinutes: number;
    mComment: string | null; deptComment: string | null; hodComment: string | null; meetingId: string | null;
};
type ActivitiesResponse = {
    success: boolean; canHodComment: boolean; columns: { method: string; target: number }[]; rows: ActivityRow[];
    totals: {
        methods: { method: string; achieved: number; target: number; percent: number }[];
        aMinus: { n: number; target: number; percent: number }; bPlus: { n: number; target: number; percent: number };
        ttMinutes: number; dMinutes: number; spentMinutes: number; freeMinutes: number; meetMinutes: number;
    };
};

const pkToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());

function formatDuration(sec: number | null) {
    if (sec == null || sec < 0) return "-";
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const p = (n: number) => String(n).padStart(2, "0");
    return h > 0 ? `${p(h)}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

function ShortText({ text, max, onOpen }: { text: string | null; max: number; onOpen: (t: string) => void }) {
    const t = String(text ?? "").trim();
    if (!t) return <span className="text-slate-400">—</span>;
    if (t.length <= max) return <span>{t}</span>;
    return (
        <span>
            {t.slice(0, max)}…{" "}
            <button type="button" className="text-[11px] font-semibold text-emerald-600 hover:underline" onClick={() => onOpen(t)}>See more</button>
        </span>
    );
}

function CommentDialog({ state, onClose }: {
    state: { kind: "dept" | "hod"; meetingId: string; refresh: string[] } | null;
    onClose: () => void;
}) {
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const [text, setText] = useState("");
    useEffect(() => { setText(""); }, [state]);
    const save = useMutation({
        mutationFn: async () => {
            if (!state) return;
            const endpoint = state.kind === "hod" ? "hod-comment" : "dept-comment";
            await apiRequest("POST", `/api/reports/hod-meeting/${encodeURIComponent(state.meetingId)}/${endpoint}`, { comment: text.trim() });
        },
        onSuccess: () => {
            toast({ title: state?.kind === "hod" ? "HOD comment added" : "Department comment added" });
            state?.refresh.forEach((k) => queryClient.invalidateQueries({ queryKey: [k] }));
            onClose();
        },
        onError: (err: Error) => toast({ title: "Could not save comment", description: err.message, variant: "destructive" }),
    });
    return (
        <Dialog open={!!state} onOpenChange={(o) => { if (!o) onClose(); }}>
            <DialogContent className="max-w-md">
                <DialogHeader><DialogTitle>{state?.kind === "hod" ? "Add HOD Comment" : "Add Department Comment"}</DialogTitle></DialogHeader>
                <Textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={state?.kind === "hod" ? "Enter HOD comment" : "Enter department comment"} />
                <DialogFooter>
                    <Button disabled={!text.trim() || save.isPending} onClick={() => save.mutate()} className="bg-[#059669] text-white hover:bg-[#047857]">
                        {save.isPending ? "Saving..." : "Submit"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function MeetingsSection({ openText, openComment }: {
    openText: (title: string, t: string) => void;
    openComment: (kind: "dept" | "hod", meetingId: string) => void;
}) {
    const [start, setStart] = useState(pkToday());
    const [end, setEnd] = useState(pkToday());
    const [applied, setApplied] = useState<{ start: string; end: string } | null>(null);
    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(20);
    const [searchDraft, setSearchDraft] = useState("");
    const [search, setSearch] = useState("");
    useEffect(() => { const t = window.setTimeout(() => { setSearch(searchDraft.trim()); setPage(1); }, 400); return () => window.clearTimeout(t); }, [searchDraft]);

    const url = applied
        ? `/api/reports/hod-meeting/meetings?${new URLSearchParams({ startDate: applied.start, endDate: applied.end, page: String(page), limit: String(limit), ...(search ? { search } : {}) })}`
        : null;
    const { data, isLoading, isFetching } = useQuery<MeetingsResponse>({
        queryKey: ["/api/reports/hod-meeting/meetings", url],
        queryFn: async () => (await apiRequest("GET", url!)).json(),
        enabled: !!url,
        placeholderData: keepPreviousData,
    });
    const total = data?.total ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const startNo = total ? (page - 1) * limit + 1 : 0;
    const endNo = Math.min(total, page * limit);

    return (
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-[15px] font-bold text-slate-700 dark:text-zinc-200">{data?.title ?? "Meetings Report"}</h2>
                <div className="flex flex-wrap items-center gap-2">
                    <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="h-8 w-[150px] text-[12px]" />
                    <Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className="h-8 w-[150px] text-[12px]" />
                    <Button size="sm" className="h-8 bg-[#059669] text-white hover:bg-[#047857]" disabled={!start || !end || start > end}
                        onClick={() => { setApplied({ start, end }); setPage(1); }}>
                        View Meetings
                    </Button>
                </div>
            </div>

            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-slate-600 dark:text-zinc-400">
                <div className="flex items-center gap-2">
                    Show
                    <Select value={String(limit)} onValueChange={(v) => { setLimit(Number(v)); setPage(1); }}>
                        <SelectTrigger className="h-8 w-[72px] text-[12px]"><SelectValue /></SelectTrigger>
                        <SelectContent>{[10, 20, 50, 100].map((n) => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}</SelectContent>
                    </Select>
                    entries
                </div>
                <div className="flex items-center gap-2">Search:<Input value={searchDraft} onChange={(e) => setSearchDraft(e.target.value)} className="h-8 w-[200px] text-[12px]" /></div>
            </div>

            <div className={`max-h-[560px] overflow-auto rounded border border-slate-200 transition-opacity dark:border-zinc-800 ${isFetching && !isLoading ? "opacity-60" : ""}`}>
                <Table>
                    <TableHeader className="sticky top-0 z-10 bg-slate-100 dark:bg-zinc-800">
                        <TableRow>
                            {["#", "Create Date", "Sale Person", "Manager", "Type", "Detail", "Duration", "Status", "Start", "End", "Dep.Comment", "HOD Comment"].map((h) => (
                                <TableHead key={h} className="whitespace-nowrap text-[12px] font-bold">{h}</TableHead>
                            ))}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {!applied ? (
                            <TableRow><TableCell colSpan={12} className="py-8 text-center text-[13px] text-slate-500">Select date range and click View</TableCell></TableRow>
                        ) : isLoading ? (
                            <TableRowsSkeleton rows={6} cols={12} />
                        ) : !data?.rows.length ? (
                            <TableRow><TableCell colSpan={12} className="py-8 text-center text-[13px] text-slate-500">No meetings found</TableCell></TableRow>
                        ) : data.rows.map((r) => (
                            <TableRow key={r.id} className="text-[12px]">
                                <TableCell>{r.no}</TableCell>
                                <TableCell className="whitespace-nowrap">{r.createDate ?? "-"}</TableCell>
                                <TableCell className="whitespace-nowrap font-medium">{r.salePerson}</TableCell>
                                <TableCell className="whitespace-nowrap">{r.manager}</TableCell>
                                <TableCell className="whitespace-nowrap">{r.type}</TableCell>
                                <TableCell className="min-w-[160px]"><ShortText text={r.detail} max={15} onOpen={(t) => openText("Meeting Detail", t)} /></TableCell>
                                <TableCell className="whitespace-nowrap tabular-nums">{formatDuration(r.durationSeconds)}</TableCell>
                                <TableCell>
                                    {r.status === "Complete"
                                        ? <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">Complete</Badge>
                                        : <Badge className="bg-amber-400 text-slate-900 hover:bg-amber-400">In Progress</Badge>}
                                </TableCell>
                                <TableCell className="whitespace-nowrap">{r.start ?? "-"}</TableCell>
                                <TableCell className="whitespace-nowrap">{r.end ?? "-"}</TableCell>
                                <TableCell className="min-w-[120px]">
                                    {r.deptComment ? <ShortText text={r.deptComment} max={30} onOpen={(t) => openText("Department Comment", t)} />
                                        : data.canDeptComment ? (
                                            <button type="button" title="Add department comment" onClick={() => openComment("dept", r.id)} className="text-emerald-600 hover:text-emerald-700"><PlusCircle className="h-5 w-5" /></button>
                                        ) : "-"}
                                </TableCell>
                                <TableCell className="min-w-[120px]">
                                    {r.hodComment ? <ShortText text={r.hodComment} max={30} onOpen={(t) => openText("HOD Comment", t)} />
                                        : data.canHodComment ? (
                                            <button type="button" title="Add HOD comment" onClick={() => openComment("hod", r.id)} className="text-emerald-600 hover:text-emerald-700"><PlusCircle className="h-5 w-5" /></button>
                                        ) : "-"}
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </div>

            {applied && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-slate-600 dark:text-zinc-400">
                    <span>Showing {startNo} to {endNo} of {total} entries</span>
                    <div className="flex items-center gap-1">
                        <Button variant="outline" size="sm" className="h-8 px-2" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page"><ChevronLeft className="h-4 w-4" /></Button>
                        <span className="px-2 tabular-nums">Page {page} of {totalPages}</span>
                        <Button variant="outline" size="sm" className="h-8 px-2" disabled={page >= totalPages} onClick={() => setPage(page + 1)} aria-label="Next page"><ChevronRight className="h-4 w-4" /></Button>
                    </div>
                </div>
            )}
        </div>
    );
}

function ActivitiesSection({ openText, openComment }: {
    openText: (title: string, t: string) => void;
    openComment: (kind: "dept" | "hod", meetingId: string) => void;
}) {
    const [start, setStart] = useState(pkToday());
    const [end, setEnd] = useState(pkToday());
    const [applied, setApplied] = useState({ start: pkToday(), end: pkToday() });
    const url = `/api/reports/hod-meeting/activities?startDate=${applied.start}&endDate=${applied.end}`;
    const { data, isLoading, isFetching, error } = useQuery<ActivitiesResponse>({
        queryKey: ["/api/reports/hod-meeting/activities", url],
        queryFn: async () => (await apiRequest("GET", url)).json(),
        placeholderData: keepPreviousData,
    });
    const cols = data?.columns ?? [];
    const colCount = 2 + cols.length + 10;
    const td = "whitespace-nowrap px-2 py-1.5 text-center text-[11px]";
    const comment = (t: string | null, title: string) => <ShortText text={t} max={5} onOpen={(x) => openText(title, x)} />;

    return (
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-[15px] font-bold text-slate-700 dark:text-zinc-200">Activities</h2>
                <div className="flex flex-wrap items-center gap-2">
                    <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="h-8 w-[150px] text-[12px]" />
                    <Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className="h-8 w-[150px] text-[12px]" />
                    <Button size="sm" className="h-8 bg-[#059669] text-white hover:bg-[#047857]" disabled={!start || !end || start > end}
                        onClick={() => setApplied({ start, end })}>
                        View Activities
                    </Button>
                </div>
            </div>
            {error ? (
                <p className="py-6 text-center text-sm text-red-600">{(error as Error).message}</p>
            ) : (
                <div className={`max-h-[560px] overflow-auto rounded border border-slate-200 transition-opacity dark:border-zinc-800 ${isFetching && !isLoading ? "opacity-60" : ""}`}>
                    <table className="w-full border-collapse">
                        <thead className="sticky top-0 z-10 bg-emerald-50 dark:bg-emerald-950/60">
                            <tr className="text-[10px] font-bold text-slate-700 dark:text-zinc-200">
                                <th className="px-2 py-2 text-left">S.No</th>
                                <th className="px-2 py-2 text-left">Name</th>
                                {cols.map((c) => <th key={c.method} className="px-2 py-2 text-center">{c.method}<br />({c.target})</th>)}
                                <th className="px-2 py-2 text-center">A-<br />(6)</th>
                                <th className="px-2 py-2 text-center">B+<br />(13)</th>
                                {["TT-Time", "D-Time", "Spent", "Free", "M-Time", "M-Comment", "Dept-Comment", "HOD-Comment"].map((h) => (
                                    <th key={h} className="whitespace-nowrap px-2 py-2 text-center">{h}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {isLoading || !data ? (
                                <TableRowsSkeleton rows={8} cols={colCount} />
                            ) : (
                                <>
                                    {data.rows.map((r) => (
                                        <tr key={`${r.legacyId}-${r.isManager ? "m" : "a"}`} className={`border-t border-slate-100 dark:border-zinc-800 ${r.isManager ? "bg-slate-50 font-bold dark:bg-zinc-800/60" : ""}`}>
                                            <td className="px-2 py-1.5 text-[11px]">{r.sn}</td>
                                            <td className={`whitespace-nowrap px-2 py-1.5 text-[11px] ${r.isManager ? "" : "pl-5"}`}>{r.name}</td>
                                            {r.cells.map((c) => <td key={c.method} className={td}>({c.achieved}) {c.percent}% {c.defaultMinutes}</td>)}
                                            <td className={td}>({r.aMinus.n}) {r.aMinus.percent}%</td>
                                            <td className={td}>({r.bPlus.n}) {r.bPlus.percent}%</td>
                                            <td className={td}>{r.ttMinutes} M</td>
                                            <td className={td}>{r.dMinutes} M</td>
                                            <td className={td}>{r.spentMinutes} M</td>
                                            <td className={td}>{r.freeMinutes} M</td>
                                            <td className={td}>{r.meetMinutes} M</td>
                                            <td className={td}>{comment(r.mComment, "Meeting Comment")}</td>
                                            <td className={td}>{comment(r.deptComment, "Department Comment")}</td>
                                            <td className={td}>
                                                {r.hodComment ? comment(r.hodComment, "HOD Comment")
                                                    : data.canHodComment && r.meetingId ? (
                                                        <button type="button" title="Add HOD comment" onClick={() => openComment("hod", r.meetingId!)} className="text-emerald-600 hover:text-emerald-700"><PlusCircle className="mx-auto h-4 w-4" /></button>
                                                    ) : "—"}
                                            </td>
                                        </tr>
                                    ))}
                                    <tr className="border-t-2 border-slate-300 bg-slate-100 font-bold dark:border-zinc-600 dark:bg-zinc-800">
                                        <td colSpan={2} className="px-2 py-2 text-[11px]">Total</td>
                                        {data.totals.methods.map((m) => <td key={m.method} className={td}>{m.achieved}/{m.target} = {m.percent}%</td>)}
                                        <td className={td}>{data.totals.aMinus.n}/{data.totals.aMinus.target} = {data.totals.aMinus.percent}%</td>
                                        <td className={td}>{data.totals.bPlus.n}/{data.totals.bPlus.target} = {data.totals.bPlus.percent}%</td>
                                        <td className={td}>{data.totals.ttMinutes} M</td>
                                        <td className={td}>{data.totals.dMinutes} M</td>
                                        <td className={td}>{data.totals.spentMinutes} M</td>
                                        <td className={td}>{data.totals.freeMinutes} M</td>
                                        <td className={td}>{data.totals.meetMinutes} M</td>
                                        <td className={td}>—</td><td className={td}>—</td><td className={td}>—</td>
                                    </tr>
                                </>
                            )}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}

export default function HodMeetingReport() {
    const [textModal, setTextModal] = useState<{ title: string; text: string } | null>(null);
    const [commentState, setCommentState] = useState<{ kind: "dept" | "hod"; meetingId: string; refresh: string[] } | null>(null);
    const openText = (title: string, text: string) => setTextModal({ title, text });
    const openComment = (kind: "dept" | "hod", meetingId: string) =>
        setCommentState({ kind, meetingId, refresh: ["/api/reports/hod-meeting/meetings", "/api/reports/hod-meeting/activities"] });

    return (
        <div className="space-y-5 p-4 md:p-6">
            <MeetingsSection openText={openText} openComment={openComment} />
            <ActivitiesSection openText={openText} openComment={openComment} />

            <Dialog open={!!textModal} onOpenChange={(o) => { if (!o) setTextModal(null); }}>
                <DialogContent className="max-w-md">
                    <DialogHeader><DialogTitle>{textModal?.title}</DialogTitle></DialogHeader>
                    <div className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words text-[13px] text-slate-700 dark:text-zinc-200">{textModal?.text}</div>
                    <DialogFooter><Button variant="outline" size="sm" onClick={() => setTextModal(null)}>Close</Button></DialogFooter>
                </DialogContent>
            </Dialog>
            <CommentDialog state={commentState} onClose={() => setCommentState(null)} />
        </div>
    );
}
