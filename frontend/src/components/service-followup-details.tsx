import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { TableRowsSkeleton } from "@/components/skeletons";
import { apiRequest } from "@/lib/queryClient";

// Service Manager "Follow Up Details" (old DRM serv_dash section): the team's
// service review follow-ups, server-side paginated so large date ranges stay fast.

type FollowupRow = {
    no: number;
    id: string;
    company: string;
    user: string;
    serviceFor: string;
    report: string;
    startRating: string;
    upSelling: string;
    rfq: string;
    products: string;
    followRate: string;
    sample: string;
    order: string;
    revenue: string;
    happyAlibaba: string;
    happyWebxl: string;
    createdDate: string | null;
    managerComment: string;
    smName: string;
    smComment: string;
};

type FollowupResponse = {
    rows: FollowupRow[];
    total: number;
    page: number;
    limit: number;
    counts: { membership: number; services: number };
    users: { id: string; name: string }[];
    from: string;
    to: string;
};

const COLUMNS: { key: keyof FollowupRow; label: string }[] = [
    { key: "no", label: "#" },
    { key: "company", label: "Company" },
    { key: "user", label: "User" },
    { key: "serviceFor", label: "Service For" },
    { key: "report", label: "Report" },
    { key: "startRating", label: "Start Rating" },
    { key: "upSelling", label: "Up Selling" },
    { key: "rfq", label: "RFQ" },
    { key: "products", label: "Products" },
    { key: "followRate", label: "Follow Rate" },
    { key: "sample", label: "Sample" },
    { key: "order", label: "Order" },
    { key: "revenue", label: "Revenue" },
    { key: "happyAlibaba", label: "Happy Alibaba" },
    { key: "happyWebxl", label: "Happy Webxl" },
    { key: "createdDate", label: "Created Date" },
    { key: "managerComment", label: "Manager Comment" },
    { key: "smName", label: "SM Name" },
    { key: "smComment", label: "SM Comment" },
];

// "2026-11-03" -> "03-11-2026" (no Date parsing, so no timezone shift).
function formatDay(value: string | undefined): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? "");
    return m ? `${m[3]}-${m[2]}-${m[1]}` : "-";
}

export function ServiceFollowupDetails() {
    // Draft filter values; applied on "Filter" like the old page.
    const [fromDraft, setFromDraft] = useState("");
    const [toDraft, setToDraft] = useState("");
    const [userDraft, setUserDraft] = useState("all");
    const [applied, setApplied] = useState({ from: "", to: "", userId: "all" });
    const [serviceId, setServiceId] = useState<"" | "316" | "317">("");
    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(20);
    const [searchDraft, setSearchDraft] = useState("");
    const [search, setSearch] = useState("");

    // Debounce the search box.
    useEffect(() => {
        const t = window.setTimeout(() => { setSearch(searchDraft.trim()); setPage(1); }, 400);
        return () => window.clearTimeout(t);
    }, [searchDraft]);

    const params = new URLSearchParams({ page: String(page), limit: String(limit) });
    if (applied.from) params.set("from", applied.from);
    if (applied.to) params.set("to", applied.to);
    if (applied.userId !== "all") params.set("userId", applied.userId);
    if (serviceId) params.set("serviceId", serviceId);
    if (search) params.set("search", search);
    const url = `/api/service/manager/followup-details?${params.toString()}`;

    const emptyResponse: FollowupResponse = {
        rows: [],
        total: 0,
        page: 1,
        limit: 20,
        counts: { membership: 0, services: 0 },
        users: [],
        from: "",
        to: "",
    };

    const { data, isLoading, isFetching, isError } = useQuery<FollowupResponse>({
        queryKey: [url],
        queryFn: async () => {
            const res = await apiRequest("GET", url);
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(body?.error || body?.message || "Failed to load follow ups");
            }
            return {
                ...emptyResponse,
                ...body,
                rows: Array.isArray(body?.rows) ? body.rows : [],
                users: Array.isArray(body?.users) ? body.users : [],
                counts: {
                    membership: Number(body?.counts?.membership ?? 0),
                    services: Number(body?.counts?.services ?? 0),
                },
            };
        },
        placeholderData: keepPreviousData,
    });

    const rows = data?.rows ?? [];
    const total = data?.total ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const startNo = total === 0 ? 0 : (page - 1) * limit + 1;
    const endNo = Math.min(total, page * limit);

    const applyFilter = () => {
        setApplied({ from: fromDraft, to: toDraft, userId: userDraft });
        setServiceId("");
        setPage(1);
    };
    const toggleService = (id: "316" | "317") => {
        setServiceId((cur) => (cur === id ? "" : id));
        setPage(1);
    };

    return (
        <div className="bg-white backdrop-blur-xl rounded-2xl border border-white/60 shadow-[0_4px_24px_rgba(0,0,0,0.03)] p-6 dark:bg-zinc-900">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between mb-4">
                <div>
                    <h3 className="text-[15px] font-bold text-[#475569] dark:text-zinc-400">Follow Up Details</h3>
                    {data && (
                        <p className="text-[11px] text-slate-400 mt-0.5">
                            {formatDay(data.from)} – {formatDay(data.to)}
                        </p>
                    )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <Input type="date" value={fromDraft} onChange={(e) => setFromDraft(e.target.value)} className="h-8 w-[150px] text-[12px]" aria-label="From date" />
                    <Input type="date" value={toDraft} onChange={(e) => setToDraft(e.target.value)} className="h-8 w-[150px] text-[12px]" aria-label="To date" />
                    <Select value={userDraft} onValueChange={setUserDraft}>
                        <SelectTrigger className="h-8 w-[180px] text-[12px]"><SelectValue /></SelectTrigger>
                        <SelectContent>
                            <SelectItem value="all">All Users</SelectItem>
                            {(data?.users ?? []).map((u) => (
                                <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <Button size="sm" className="h-8 bg-[#059669] hover:bg-[#047857] text-white" onClick={applyFilter}>Filter</Button>
                </div>
            </div>

            <div className="grid grid-cols-2 overflow-hidden rounded-md mb-4 text-[12px] font-semibold text-white">
                <button
                    type="button"
                    onClick={() => toggleService("316")}
                    className={`py-1.5 bg-emerald-500 hover:bg-emerald-600 transition-colors ${serviceId === "316" ? "ring-2 ring-inset ring-white/80" : serviceId ? "opacity-60" : ""}`}
                >
                    Alibaba Membership {data?.counts?.membership ?? 0}
                </button>
                <button
                    type="button"
                    onClick={() => toggleService("317")}
                    className={`py-1.5 bg-red-500 hover:bg-red-600 transition-colors ${serviceId === "317" ? "ring-2 ring-inset ring-white/80" : serviceId ? "opacity-60" : ""}`}
                >
                    Alibaba Services {data?.counts?.services ?? 0}
                </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 mb-3 text-[12px] text-slate-600 dark:text-zinc-400">
                <div className="flex items-center gap-2">
                    Show
                    <Select value={String(limit)} onValueChange={(v) => { setLimit(Number(v)); setPage(1); }}>
                        <SelectTrigger className="h-8 w-[72px] text-[12px]"><SelectValue /></SelectTrigger>
                        <SelectContent>
                            {[10, 20, 50, 100].map((n) => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}
                        </SelectContent>
                    </Select>
                    entries
                </div>
                <div className="flex items-center gap-2">
                    Search:
                    <Input value={searchDraft} onChange={(e) => setSearchDraft(e.target.value)} placeholder="Company or user" className="h-8 w-[200px] text-[12px]" />
                </div>
            </div>

            <div className={`overflow-x-auto rounded border border-[#059669]/20 dark:border-zinc-800 transition-opacity ${isFetching && !isLoading ? "opacity-60" : ""}`}>
                <Table>
                    <TableHeader className="bg-[#059669]/10">
                        <TableRow className="border-none hover:bg-transparent">
                            {COLUMNS.map((c) => (
                                <TableHead key={c.key} className="text-[11px] font-bold text-emerald-700 p-2 whitespace-nowrap dark:text-emerald-400">{c.label}</TableHead>
                            ))}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {isLoading ? (
                            <TableRowsSkeleton rows={6} cols={COLUMNS.length} />
                        ) : isError ? (
                            <TableRow><TableCell colSpan={COLUMNS.length} className="text-center py-6 text-[13px] text-red-500">Could not load follow ups.</TableCell></TableRow>
                        ) : rows.length === 0 ? (
                            <TableRow><TableCell colSpan={COLUMNS.length} className="text-center py-6 text-[13px] text-slate-500 dark:text-zinc-400">No data available in table</TableCell></TableRow>
                        ) : (
                            rows.map((r) => (
                                <TableRow key={r.id} className="hover:bg-slate-50/50 dark:hover:bg-zinc-800 border-slate-100 dark:border-zinc-800">
                                    {COLUMNS.map((c) => (
                                        <TableCell key={c.key} className={`p-2 text-[11px] text-slate-600 dark:text-zinc-300 ${c.key === "company" ? "font-semibold text-slate-700 min-w-[180px]" : "whitespace-nowrap"}`}>
                                            {String(r[c.key] ?? "-")}
                                        </TableCell>
                                    ))}
                                </TableRow>
                            ))
                        )}
                    </TableBody>
                </Table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 mt-3 text-[12px] text-slate-600 dark:text-zinc-400">
                <span>Showing {startNo} to {endNo} of {total.toLocaleString()} entries</span>
                <div className="flex items-center gap-1">
                    <Button variant="outline" size="sm" className="h-8 px-2" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} aria-label="Previous page">
                        <ChevronLeft className="h-4 w-4" />
                    </Button>
                    <span className="px-2 tabular-nums">Page {page} of {totalPages}</span>
                    <Button variant="outline" size="sm" className="h-8 px-2" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))} aria-label="Next page">
                        <ChevronRight className="h-4 w-4" />
                    </Button>
                </div>
            </div>
        </div>
    );
}
