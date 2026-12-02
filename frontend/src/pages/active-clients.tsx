import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { BookOpen, Building2, ChevronLeft, ChevronRight, List, ShieldAlert, User, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { TableRowsSkeleton } from "@/components/skeletons";

// Old DRM "Active Clients" page: the logged-in sale / service user's assigned
// companies (from November 2024 onwards), with clickable summary cards.

type Company = {
    id: string;
    company_id: string;
    company_name: string | null;
    person_name: string | null;
    email: string | null;
    company_phone: string | null;
    create_date: string | null;
};

type ActiveClientsResponse = {
    status: boolean;
    accessDenied?: boolean;
    message?: string;
    department?: string;
    filter?: string;
    user?: { user_id: string; user_name: string; email: string | null; role_name: string } | null;
    total_records?: number;
    total_pages?: number;
    current_page?: number;
    count?: number;
    limit?: number;
    data?: Company[];
};

type CardType = "companies" | "user" | "current_page" | "pages";

class HttpError extends Error {
    constructor(public status: number, public body: any) {
        super(body?.message || `Request failed (${status})`);
    }
}

async function fetchActiveClients(url: string): Promise<ActiveClientsResponse> {
    const token = sessionStorage.getItem("token");
    const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, credentials: "include" });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new HttpError(res.status, body);
    return body;
}

const dash = (v: unknown) => (v === null || v === undefined || v === "" ? "-" : String(v));

export default function ActiveClientsPage() {
    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(50);
    const [card, setCard] = useState<CardType | null>("companies");
    const [selected, setSelected] = useState<Company | null>(null);
    const [searchDraft, setSearchDraft] = useState("");
    const [search, setSearch] = useState("");
    const [lastUpdated, setLastUpdated] = useState<string>("-");

    useEffect(() => {
        const t = window.setTimeout(() => { setSearch(searchDraft.trim()); setPage(1); }, 400);
        return () => window.clearTimeout(t);
    }, [searchDraft]);

    const params = new URLSearchParams({ page: String(page), limit: String(limit) });
    if (search) params.set("search", search);
    const url = `/api/active-clients?${params.toString()}`;

    const { data, isLoading, isFetching, error, dataUpdatedAt } = useQuery<ActiveClientsResponse, HttpError>({
        queryKey: [url],
        queryFn: () => fetchActiveClients(url),
        placeholderData: keepPreviousData,
        retry: (count, err) => err?.status !== 403 && count < 2,
    });

    useEffect(() => {
        if (dataUpdatedAt) setLastUpdated(new Date(dataUpdatedAt).toLocaleString());
    }, [dataUpdatedAt]);

    // Close the detail box when the page of records changes.
    useEffect(() => { setSelected(null); }, [page, limit, search]);

    if (error?.status === 403) {
        return (
            <div className="flex min-h-[60vh] items-center justify-center p-6">
                <div className="w-full max-w-md rounded-xl border border-red-200 bg-white p-8 text-center shadow-sm dark:border-red-900/50 dark:bg-zinc-900">
                    <ShieldAlert className="mx-auto mb-3 h-10 w-10 text-red-500" />
                    <h2 className="mb-2 text-xl font-bold text-red-600">Access Denied</h2>
                    <p className="text-sm text-slate-600 dark:text-zinc-400">
                        {error.body?.message || "You are not allowed to use this page."}
                    </p>
                    <p className="mt-2 text-xs text-slate-400">Only Sale and Service roles can use Active Clients.</p>
                </div>
            </div>
        );
    }

    const companies = data?.data ?? [];
    const totalRecords = data?.total_records ?? 0;
    const totalPages = data?.total_pages ?? 0;
    const currentPage = data?.current_page ?? page;
    const count = data?.count ?? 0;
    const department = data?.department ?? "";
    const startNo = totalRecords === 0 ? 0 : (currentPage - 1) * limit + 1;
    const endNo = (currentPage - 1) * limit + count;

    const cards: { key: CardType; label: string; value: number | string; hint: string; icon: typeof Building2; color: string }[] = [
        { key: "companies", label: "Assigned Companies", value: totalRecords, hint: "Click to view companies", icon: Building2, color: "bg-emerald-500" },
        { key: "user", label: department === "Sale" ? "Sale User" : department === "Service" ? "Service User" : "User", value: data?.user ? 1 : 0, hint: "Click to view user", icon: User, color: "bg-blue-500" },
        { key: "current_page", label: "Current Page Records", value: count, hint: "Click to view page records", icon: List, color: "bg-cyan-500" },
        { key: "pages", label: "Total Pages", value: totalPages, hint: "Click to view pagination", icon: BookOpen, color: "bg-amber-500" },
    ];

    const tableTitle = card === "user" ? "User Record"
        : card === "pages" ? "Pagination Info"
        : card === "current_page" ? "Current Page Records"
        : "Assigned Companies";

    // Compact page list: 1 … p-2 p-1 p p+1 p+2 … N
    const pageNumbers: (number | "...")[] = [];
    if (totalPages > 1) {
        const start = Math.max(1, currentPage - 2);
        const end = Math.min(totalPages, currentPage + 2);
        if (start > 1) { pageNumbers.push(1); if (start > 2) pageNumbers.push("..."); }
        for (let i = start; i <= end; i++) pageNumbers.push(i);
        if (end < totalPages) { if (end < totalPages - 1) pageNumbers.push("..."); pageNumbers.push(totalPages); }
    }

    return (
        <div className="space-y-5 p-4 md:p-6">
            <h1 className="text-lg font-bold uppercase tracking-tight text-slate-800 dark:text-zinc-100">
                {department ? `${department} Active Clients` : "Active Clients"}
            </h1>

            {error && error.status !== 403 && (
                <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400">
                    {error.message}
                </div>
            )}

            {/* Summary cards */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                {cards.map((c) => (
                    <button
                        key={c.key}
                        type="button"
                        onClick={() => setCard(c.key)}
                        className={`rounded-xl border bg-white p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md dark:bg-zinc-900 ${card === c.key ? "border-2 border-indigo-500" : "border-slate-200 dark:border-zinc-800"}`}
                    >
                        <div className="flex items-center justify-between">
                            <div>
                                <p className="mb-1 text-[13px] font-medium text-slate-500 dark:text-zinc-400">{c.label}</p>
                                {isLoading ? <Skeleton className="h-6 w-16" /> : (
                                    <p className="text-xl font-bold tabular-nums text-slate-800 dark:text-zinc-100">{c.value}</p>
                                )}
                            </div>
                            <span className={`flex h-11 w-11 items-center justify-center rounded-full text-white ${c.color}`}>
                                <c.icon className="h-5 w-5" />
                            </span>
                        </div>
                        <p className="mt-2 text-[11px] text-slate-400">{c.hint}</p>
                    </button>
                ))}
            </div>

            {/* Summary box */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
                <h2 className="mb-3 text-[15px] font-bold text-slate-700 dark:text-zinc-300">Active Clients Summary</h2>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    {[
                        ["Department", department || "-"],
                        ["Filter", data?.filter || "Companies from November 2024 onwards"],
                        ["Result", isLoading ? "Loading..." : (data?.message || "-")],
                        ["Last Updated", lastUpdated],
                    ].map(([label, value]) => (
                        <div key={label}>
                            <p className="mb-1 text-[12px] text-slate-500 dark:text-zinc-400">{label}</p>
                            <p className="text-[13px] font-semibold text-slate-800 dark:text-zinc-200">{value}</p>
                        </div>
                    ))}
                </div>
                <div className="mt-4 flex flex-wrap items-end gap-4">
                    <div>
                        <label className="mb-1 block text-[12px] text-slate-500 dark:text-zinc-400">Records Per Page</label>
                        <Select value={String(limit)} onValueChange={(v) => { setLimit(Number(v)); setPage(1); }}>
                            <SelectTrigger className="h-9 w-[110px]"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                {[10, 25, 50, 100].map((n) => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}
                            </SelectContent>
                        </Select>
                    </div>
                    <div>
                        <label className="mb-1 block text-[12px] text-slate-500 dark:text-zinc-400">Search</label>
                        <Input value={searchDraft} onChange={(e) => setSearchDraft(e.target.value)} placeholder="Company, person, email, phone" className="h-9 w-[260px]" />
                    </div>
                    <p className="max-w-xl text-[12px] text-slate-400">
                        Click a summary card to show its records in the table below.
                    </p>
                </div>
            </div>

            {/* Records */}
            {card && (
                <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
                    <div className="mb-3 flex items-center justify-between">
                        <h2 className="text-[15px] font-bold text-slate-700 dark:text-zinc-300">{tableTitle}</h2>
                        <Button variant="secondary" size="sm" onClick={() => { setCard(null); setSelected(null); }}>Hide</Button>
                    </div>

                    {selected && (card === "companies" || card === "current_page") && (
                        <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-4 dark:border-zinc-800 dark:bg-zinc-800/40">
                            <div className="mb-2 flex items-center justify-between">
                                <h3 className="text-[14px] font-bold text-slate-700 dark:text-zinc-200">Company Details</h3>
                                <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => setSelected(null)} aria-label="Close details">
                                    <X className="h-4 w-4" />
                                </Button>
                            </div>
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                                {[
                                    ["Company ID", selected.company_id],
                                    ["Company Name", selected.company_name],
                                    ["Person Name", selected.person_name],
                                    ["Phone", selected.company_phone],
                                    ["Email", selected.email],
                                    ["Create Date", selected.create_date],
                                ].map(([label, value]) => (
                                    <div key={label}>
                                        <p className="text-[11px] text-slate-500 dark:text-zinc-400">{label}</p>
                                        <p className="break-words text-[13px] font-semibold text-slate-800 dark:text-zinc-200">{dash(value)}</p>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    <div className={`overflow-x-auto rounded border border-slate-200 transition-opacity dark:border-zinc-800 ${isFetching && !isLoading ? "opacity-60" : ""}`}>
                        {card === "user" ? (
                            <Table>
                                <TableHeader className="bg-slate-100 dark:bg-zinc-800">
                                    <TableRow>
                                        {["#", "User ID", "Name", "Email", "Role"].map((h) => <TableHead key={h} className="text-[12px] font-bold">{h}</TableHead>)}
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {isLoading ? <TableRowsSkeleton rows={1} cols={5} /> : data?.user ? (
                                        <TableRow>
                                            <TableCell className="text-[12px]">1</TableCell>
                                            <TableCell className="text-[12px] font-mono">{data.user.user_id}</TableCell>
                                            <TableCell className="text-[12px]">{dash(data.user.user_name)}</TableCell>
                                            <TableCell className="text-[12px]">{dash(data.user.email)}</TableCell>
                                            <TableCell className="text-[12px]">{dash(data.user.role_name)}</TableCell>
                                        </TableRow>
                                    ) : (
                                        <TableRow><TableCell colSpan={5} className="py-6 text-center text-[13px] text-slate-500">No user found.</TableCell></TableRow>
                                    )}
                                </TableBody>
                            </Table>
                        ) : card === "pages" ? (
                            <Table>
                                <TableHeader className="bg-slate-100 dark:bg-zinc-800">
                                    <TableRow>
                                        {["Current Page", "Total Pages", "Current Records", "Total Assigned Companies", "Limit", "Filter"].map((h) => <TableHead key={h} className="text-[12px] font-bold">{h}</TableHead>)}
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {isLoading ? <TableRowsSkeleton rows={1} cols={6} /> : (
                                        <TableRow>
                                            <TableCell className="text-[12px]">{currentPage}</TableCell>
                                            <TableCell className="text-[12px]">{totalPages}</TableCell>
                                            <TableCell className="text-[12px]">{count}</TableCell>
                                            <TableCell className="text-[12px]">{totalRecords}</TableCell>
                                            <TableCell className="text-[12px]">{limit}</TableCell>
                                            <TableCell className="text-[12px]">{dash(data?.filter)}</TableCell>
                                        </TableRow>
                                    )}
                                </TableBody>
                            </Table>
                        ) : (
                            <Table>
                                <TableHeader className="bg-slate-100 dark:bg-zinc-800">
                                    <TableRow>
                                        {["#", "Company ID", "Company Name", "Person Name", "Email", "Phone", "Create Date"].map((h) => <TableHead key={h} className="whitespace-nowrap text-[12px] font-bold">{h}</TableHead>)}
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {isLoading ? <TableRowsSkeleton rows={8} cols={7} /> : companies.length === 0 ? (
                                        <TableRow><TableCell colSpan={7} className="py-6 text-center text-[13px] text-slate-500">No assigned companies found.</TableCell></TableRow>
                                    ) : companies.map((co, i) => (
                                        <TableRow
                                            key={co.id}
                                            onClick={() => setSelected(co)}
                                            className={`cursor-pointer hover:bg-slate-50 dark:hover:bg-zinc-800 ${selected?.id === co.id ? "bg-indigo-50/60 dark:bg-indigo-950/30" : ""}`}
                                        >
                                            <TableCell className="text-[12px]">{(currentPage - 1) * limit + i + 1}</TableCell>
                                            <TableCell className="whitespace-nowrap text-[12px] font-medium text-emerald-700 dark:text-emerald-400">{dash(co.company_id)}</TableCell>
                                            <TableCell className="min-w-[180px] text-[12px] font-semibold">{dash(co.company_name)}</TableCell>
                                            <TableCell className="text-[12px]">{dash(co.person_name)}</TableCell>
                                            <TableCell className="text-[12px]">{dash(co.email)}</TableCell>
                                            <TableCell className="whitespace-nowrap text-[12px]">{dash(co.company_phone)}</TableCell>
                                            <TableCell className="whitespace-nowrap text-[12px]">{dash(co.create_date)}</TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        )}
                    </div>

                    {(card === "companies" || card === "current_page") && totalPages > 1 && (
                        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                            <p className="text-[12px] text-slate-500 dark:text-zinc-400">
                                Showing {startNo} to {endNo} of {totalRecords} assigned companies
                            </p>
                            <div className="flex flex-wrap items-center gap-1">
                                <Button variant="outline" size="sm" className="h-8 px-2" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)} aria-label="Previous page">
                                    <ChevronLeft className="h-4 w-4" />
                                </Button>
                                {pageNumbers.map((p, idx) => p === "..." ? (
                                    <span key={`e${idx}`} className="px-1 text-slate-400">…</span>
                                ) : (
                                    <Button
                                        key={p}
                                        variant={p === currentPage ? "default" : "outline"}
                                        size="sm"
                                        className="h-8 min-w-8 px-2 tabular-nums"
                                        onClick={() => setPage(p)}
                                    >
                                        {p}
                                    </Button>
                                ))}
                                <Button variant="outline" size="sm" className="h-8 px-2" disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)} aria-label="Next page">
                                    <ChevronRight className="h-4 w-4" />
                                </Button>
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
