import { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ArrowUpDown, CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableRowsSkeleton } from "@/components/skeletons";
import { apiRequest } from "@/lib/queryClient";

// Old DRM "Annual Leave Report" (func.php fetch_users_data): per employee, the
// current annual cycle from the joining anniversary, 24 allowed leaves, and the
// absent days consumed in the cycle (max 2 counted per month).

type Row = {
    id: string;
    userId: string | null;
    name: string;
    isActive: boolean;
    joinDate: string | null;
    currentAnnualCycle: string;
    allowedLeaves: number;
    consumedLeaves: number;
    balancedLeaves: number;
};

type Response = {
    success: boolean; mode: "cycle" | "range"; asOf: string; from: string | null; to: string | null;
    today: string; allowedLeaves: number; count: number; data: Row[]; message?: string;
};

const pkTodayIso = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
const yearBefore = (iso: string) => { const [y, m, d] = iso.split("-"); return `${Number(y) - 1}-${m}-${d}`; };

type SortKey = "sr" | "userId" | "name" | "joinDate" | "currentAnnualCycle" | "allowedLeaves" | "consumedLeaves" | "balancedLeaves";

function consumedBadge(n: number) {
    // Same thresholds as the old page: 0-9 green, 10-23 yellow, 24+ red.
    const cls = n >= 24
        ? "bg-red-600 text-white"
        : n >= 10
            ? "bg-amber-400 text-slate-900"
            : "bg-emerald-600 text-white";
    return <span className={`inline-block min-w-[28px] rounded-full px-2 py-0.5 text-center text-[11px] font-bold shadow-sm ${cls}`}>{n}</span>;
}

function fmtDate(iso: string | null) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
    return m ? `${m[3]}-${m[2]}-${m[1]}` : "N/A";
}

function fmtCycle(text: string) {
    return text.replace(/(\d{4})-(\d{2})-(\d{2})/g, "$3-$2-$1");
}

export default function AnnualLeaveReportPage() {
    const [search, setSearch] = useState("");
    const [pageSize, setPageSize] = useState<number>(30); // 0 = All
    const [page, setPage] = useState(1);
    const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "sr", dir: "asc" });

    // Filter: annual cycle "as of" a date (default today), or a custom from–to range.
    const [mode, setMode] = useState<"cycle" | "range">("cycle");
    const [asOfDraft, setAsOfDraft] = useState(pkTodayIso());
    const [fromDraft, setFromDraft] = useState("");
    const [toDraft, setToDraft] = useState("");
    const [query, setQuery] = useState("");
    const apply = () => {
        if (mode === "range") {
            if (!fromDraft || !toDraft || fromDraft > toDraft) return;
            setQuery(`from=${fromDraft}&to=${toDraft}`);
        } else {
            setQuery(asOfDraft && asOfDraft !== pkTodayIso() ? `asOf=${asOfDraft}` : "");
        }
        setPage(1);
    };
    const url = `/api/reports/annual-leaves${query ? `?${query}` : ""}`;
    const { data, isLoading, isFetching, error } = useQuery<Response>({
        queryKey: ["/api/reports/annual-leaves", query],
        queryFn: async () => (await apiRequest("GET", url)).json(),
        placeholderData: keepPreviousData,
    });
    const isRange = data?.mode === "range";

    // Sr No follows the report's own order (old: user id ascending).
    const withSr = useMemo(() => (data?.data ?? []).map((r, i) => ({ ...r, sr: i + 1 })), [data]);

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        const list = q
            ? withSr.filter((r) => [r.userId, r.name, r.joinDate, r.currentAnnualCycle].some((v) => String(v ?? "").toLowerCase().includes(q)))
            : withSr;
        const dir = sort.dir === "asc" ? 1 : -1;
        return [...list].sort((a, b) => {
            const av: any = a[sort.key];
            const bv: any = b[sort.key];
            if (sort.key === "userId") return (Number(av ?? Infinity) - Number(bv ?? Infinity)) * dir;
            if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
            return String(av ?? "").localeCompare(String(bv ?? "")) * dir;
        });
    }, [withSr, search, sort]);

    const total = filtered.length;
    const size = pageSize === 0 ? Math.max(total, 1) : pageSize;
    const totalPages = Math.max(1, Math.ceil(total / size));
    const current = Math.min(page, totalPages);
    const rows = filtered.slice((current - 1) * size, current * size);
    const start = total === 0 ? 0 : (current - 1) * size + 1;
    const end = Math.min(total, current * size);

    const toggleSort = (key: SortKey) => {
        setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
        setPage(1);
    };

    const today = data?.today ?? new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi" }).format(new Date()).replace(/\//g, "-");
    const columns: { key: SortKey; label: string; title?: string }[] = [
        { key: "sr", label: "Sr No" },
        { key: "userId", label: "User ID" },
        { key: "name", label: "Name" },
        { key: "joinDate", label: "Joining Date" },
        { key: "currentAnnualCycle", label: isRange ? "Annual Cycle (at end date)" : data?.asOf && data.asOf !== pkTodayIso() ? `Annual Cycle on ${today}` : "Current Annual Cycle" },
        { key: "allowedLeaves", label: "Allowed Leaves" },
        { key: "consumedLeaves", label: isRange && data?.from && data?.to ? `Consumed Leaves ${fmtDate(data.from)} to ${fmtDate(data.to)}` : `Consumed Leaves Till ${today}` },
        { key: "balancedLeaves", label: "Balanced Leaves", title: "(Total Allowed leaves - Total Consumed Leaves)" },
    ];

    return (
        <div className="p-4 md:p-6">
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
                <h1 className="mb-6 flex items-center justify-center gap-2 text-xl font-bold text-slate-800 dark:text-zinc-100">
                    <CalendarDays className="h-5 w-5" /> Annual Leave Report
                </h1>

                <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md bg-slate-50 px-3 py-2.5 text-[12px] text-slate-600 dark:bg-zinc-800/50 dark:text-zinc-400">
                    <strong className="text-slate-700 dark:text-zinc-300">Badge Colors:</strong>
                    <span className="flex items-center gap-1.5">{consumedBadge(0)}<span>0–9 Green (Good)</span></span>
                    <span className="flex items-center gap-1.5">{consumedBadge(10)}<span>10–19 Yellow (Warning)</span></span>
                    <span className="flex items-center gap-1.5">{consumedBadge(20)}<span>20–23 Yellow (High)</span></span>
                    <span className="flex items-center gap-1.5">{consumedBadge(24)}<span>24+ Red (Critical)</span></span>
                </div>

                <form
                    className="mb-4 flex flex-wrap items-end gap-3 rounded-md border border-slate-200 p-3 dark:border-zinc-800"
                    onSubmit={(e) => { e.preventDefault(); apply(); }}
                >
                    <div className="flex overflow-hidden rounded-md border border-slate-200 text-[12px] font-semibold dark:border-zinc-700">
                        {([["cycle", "Annual cycle as of"], ["range", "Date range"]] as const).map(([k, l]) => (
                            <button key={k} type="button" onClick={() => setMode(k)}
                                className={`px-3 py-2 transition-colors ${mode === k ? "bg-[#059669] text-white" : "text-slate-600 hover:bg-slate-100 dark:text-zinc-300 dark:hover:bg-zinc-800"}`}>
                                {l}
                            </button>
                        ))}
                    </div>
                    {mode === "cycle" ? (
                        <div className="space-y-1">
                            <label className="block text-[11px] text-slate-500 dark:text-zinc-400">As of date</label>
                            <Input type="date" value={asOfDraft} onChange={(e) => setAsOfDraft(e.target.value)} className="h-9 w-[170px] text-[12px]" />
                        </div>
                    ) : (
                        <>
                            <div className="space-y-1">
                                <label className="block text-[11px] text-slate-500 dark:text-zinc-400">From</label>
                                <Input type="date" value={fromDraft} onChange={(e) => setFromDraft(e.target.value)} className="h-9 w-[170px] text-[12px]" />
                            </div>
                            <div className="space-y-1">
                                <label className="block text-[11px] text-slate-500 dark:text-zinc-400">To</label>
                                <Input type="date" value={toDraft} onChange={(e) => setToDraft(e.target.value)} className="h-9 w-[170px] text-[12px]" />
                            </div>
                        </>
                    )}
                    <Button type="submit" className="h-9 bg-[#059669] text-white hover:bg-[#047857]"
                        disabled={mode === "range" ? !fromDraft || !toDraft || fromDraft > toDraft : !asOfDraft}>
                        View
                    </Button>
                    {mode === "cycle" && (
                        <Button type="button" variant="outline" className="h-9"
                            onClick={() => { const d = yearBefore(asOfDraft || pkTodayIso()); setAsOfDraft(d); setQuery(`asOf=${d}`); setPage(1); }}>
                            Previous year
                        </Button>
                    )}
                    {query && (
                        <Button type="button" variant="ghost" className="h-9"
                            onClick={() => { setMode("cycle"); setAsOfDraft(pkTodayIso()); setFromDraft(""); setToDraft(""); setQuery(""); setPage(1); }}>
                            Reset to today
                        </Button>
                    )}
                </form>

                <div className="mb-3 flex flex-wrap items-center justify-between gap-3 text-[12px] text-slate-600 dark:text-zinc-400">
                    <div className="flex items-center gap-2">
                        Show
                        <Select value={String(pageSize)} onValueChange={(v) => { setPageSize(Number(v)); setPage(1); }}>
                            <SelectTrigger className="h-8 w-[80px] text-[12px]"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="30">30</SelectItem>
                                <SelectItem value="50">50</SelectItem>
                                <SelectItem value="100">100</SelectItem>
                                <SelectItem value="0">All</SelectItem>
                            </SelectContent>
                        </Select>
                        employees per page
                    </div>
                    <div className="flex items-center gap-2">
                        Search employees:
                        <Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} className="h-8 w-[220px] text-[12px]" placeholder="Name, user id, date" />
                    </div>
                </div>

                {error && (
                    <p className="py-6 text-center text-sm text-red-600">{(error as Error).message || "Failed to load user data. Please try again."}</p>
                )}

                {!error && (
                    <div className={`overflow-x-auto rounded border border-slate-200 transition-opacity dark:border-zinc-800 ${isFetching && !isLoading ? "opacity-60" : ""}`}>
                        <Table>
                            <TableHeader className="bg-slate-100 dark:bg-zinc-800">
                                <TableRow>
                                    {columns.map((c) => (
                                        <TableHead key={c.key} title={c.title} className="whitespace-nowrap p-0 text-[12px] font-bold">
                                            <button type="button" onClick={() => toggleSort(c.key)} className="flex w-full items-center gap-1 px-3 py-2.5 text-left">
                                                {c.label}
                                                {sort.key === c.key
                                                    ? (sort.dir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)
                                                    : <ArrowUpDown className="h-3 w-3 opacity-30" />}
                                            </button>
                                        </TableHead>
                                    ))}
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {isLoading ? <TableRowsSkeleton rows={10} cols={8} /> : rows.length === 0 ? (
                                    <TableRow><TableCell colSpan={8} className="py-6 text-center text-[13px] text-slate-500">No employees found.</TableCell></TableRow>
                                ) : rows.map((r, i) => (
                                    <TableRow key={r.id} className={i % 2 ? "bg-slate-50/60 dark:bg-zinc-800/30" : ""}>
                                        <TableCell className="whitespace-nowrap px-3 py-2 text-[12px]">{r.sr}</TableCell>
                                        <TableCell className="whitespace-nowrap px-3 py-2 text-[12px]">{r.userId ?? "N/A"}</TableCell>
                                        <TableCell className="whitespace-nowrap px-3 py-2 text-[12px] font-semibold">{r.name || "N/A"}</TableCell>
                                        <TableCell className="whitespace-nowrap px-3 py-2 text-[12px]">{fmtDate(r.joinDate)}</TableCell>
                                        <TableCell className="whitespace-nowrap px-3 py-2 text-[12px]">{fmtCycle(r.currentAnnualCycle || "N/A")}</TableCell>
                                        <TableCell className="whitespace-nowrap px-3 py-2 text-[12px]">{r.allowedLeaves}</TableCell>
                                        <TableCell className="whitespace-nowrap px-3 py-2 text-[12px]">{consumedBadge(r.consumedLeaves)}</TableCell>
                                        <TableCell className="whitespace-nowrap px-3 py-2 text-[12px]">
                                            <span className="inline-block min-w-[28px] rounded-full bg-cyan-600 px-2 py-0.5 text-center text-[11px] font-bold text-white shadow-sm">{r.balancedLeaves}</span>
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </div>
                )}

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-slate-600 dark:text-zinc-400">
                    <span>Showing {start} to {end} of {total} employees</span>
                    {totalPages > 1 && (
                        <div className="flex items-center gap-1">
                            <Button variant="outline" size="sm" className="h-8 px-2" disabled={current <= 1} onClick={() => setPage(1)}>First</Button>
                            <Button variant="outline" size="sm" className="h-8 px-2" disabled={current <= 1} onClick={() => setPage(current - 1)} aria-label="Previous page"><ChevronLeft className="h-4 w-4" /></Button>
                            <span className="px-2 tabular-nums">Page {current} of {totalPages}</span>
                            <Button variant="outline" size="sm" className="h-8 px-2" disabled={current >= totalPages} onClick={() => setPage(current + 1)} aria-label="Next page"><ChevronRight className="h-4 w-4" /></Button>
                            <Button variant="outline" size="sm" className="h-8 px-2" disabled={current >= totalPages} onClick={() => setPage(totalPages)}>Last</Button>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
