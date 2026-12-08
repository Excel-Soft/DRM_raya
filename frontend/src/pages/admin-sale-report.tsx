import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";

// Old DRM admin "Sale Report / Add Webexcels Target" (admin-sale-report.php).

type MonthCell = { name: string; target: number; done: number; remain: number; percent: number | null; revenue: number };
type Row = {
    type: string; target: number; targetNote?: string; done: number; paid: number; lastQ: number;
    months: MonthCell[]; remain: number; percent: number | null; revenue: number;
};
type Report = {
    success: boolean;
    message?: string;
    period: { start: string; end: string; label: string; custom: boolean; months: string[] };
    webexcels: Row[];
    alibaba: Row[];
    newPackages: Record<string, number>;
    renewPackages: Record<string, number>;
};

const MONTH_TONES = [
    "bg-sky-100 dark:bg-sky-950/40",
    "bg-rose-100 dark:bg-rose-950/40",
    "bg-amber-100 dark:bg-amber-950/40",
];
const pctText = (p: number | null) => (p == null ? "-" : `${p}%`);
const dollar = (n: number) => `D ${Math.round(n || 0)}`;

function MonthTable({ cell, showHead }: { cell: MonthCell; showHead: boolean }) {
    return (
        <table className="w-full border-collapse text-center text-[11px]">
            {showHead && (
                <thead>
                    <tr className="text-slate-600 dark:text-zinc-400">
                        {["Target", "Done", "Remain", "Percentage", "Revenue"].map((h) => (
                            <th key={h} className="border border-slate-200 px-1.5 py-1 font-semibold dark:border-zinc-700">{h}</th>
                        ))}
                    </tr>
                </thead>
            )}
            <tbody>
                <tr>
                    <td className="border border-slate-200 px-1.5 py-1 dark:border-zinc-700">{cell.target}</td>
                    <td className="border border-slate-200 px-1.5 py-1 dark:border-zinc-700">{cell.done}</td>
                    <td className="border border-slate-200 px-1.5 py-1 dark:border-zinc-700">{cell.remain}</td>
                    <td className="border border-slate-200 px-1.5 py-1 dark:border-zinc-700">{pctText(cell.percent)}</td>
                    <td className="whitespace-nowrap border border-slate-200 px-1.5 py-1 dark:border-zinc-700">{dollar(cell.revenue)}</td>
                </tr>
            </tbody>
        </table>
    );
}

function TargetTable({ rows, label, months }: { rows: Row[]; label: string; months: string[] }) {
    const th = "border border-slate-200 bg-emerald-50 px-2 py-2 text-left text-[11px] font-bold text-slate-700 dark:border-zinc-700 dark:bg-emerald-950/30 dark:text-zinc-200";
    const td = "border border-slate-200 px-2 py-2 align-middle text-[11px] text-slate-700 dark:border-zinc-700 dark:text-zinc-300";
    return (
        <div className="overflow-x-auto">
            <table className="w-full min-w-[1100px] border-collapse">
                <thead>
                    <tr>
                        {["Date", "Type", "Target", "Done", "Paid", "Last Q"].map((h) => <th key={h} className={th}>{h}</th>)}
                        <th className={`${th} text-center`}>Month</th>
                        {["Remain", "Percent", "Revenue"].map((h) => <th key={h} className={th}>{h}</th>)}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((r, idx) => (
                        <tr key={r.type}>
                            <td className={td}>{label}</td>
                            <td className={td}>{r.type}</td>
                            <td className={td} title={r.targetNote}>
                                {r.target}
                                {r.targetNote && <span className="ml-1 text-[10px] text-slate-400">{r.targetNote}</span>}
                            </td>
                            <td className={td}>{r.done}</td>
                            <td className={td}>{r.paid}</td>
                            <td className={td}>{r.lastQ}</td>
                            <td className="border border-slate-200 p-0 dark:border-zinc-700">
                                <table className="w-full border-collapse">
                                    {idx === 0 && (
                                        <thead>
                                            <tr>
                                                {months.map((m, i) => (
                                                    <th key={m} className={`border border-slate-200 px-1 py-1 text-center text-[11px] font-bold dark:border-zinc-700 ${MONTH_TONES[i]}`}>{m}</th>
                                                ))}
                                            </tr>
                                        </thead>
                                    )}
                                    <tbody>
                                        <tr>
                                            {r.months.map((m) => (
                                                <td key={m.name} className="border border-slate-200 p-1 align-top dark:border-zinc-700">
                                                    <MonthTable cell={m} showHead={idx === 0} />
                                                </td>
                                            ))}
                                        </tr>
                                    </tbody>
                                </table>
                            </td>
                            <td className={td}>{r.remain}</td>
                            <td className={td}>{pctText(r.percent)}</td>
                            <td className={`${td} whitespace-nowrap`}>{dollar(r.revenue)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function KeyValueCard({ title, rows, tone }: { title: string; rows: [string, string | number][]; tone: string }) {
    return (
        <div className={`overflow-hidden rounded-md border border-slate-200 dark:border-zinc-700 ${tone}`}>
            <div className="border-b border-slate-200 px-3 py-1.5 text-center text-[12px] font-bold text-slate-700 dark:border-zinc-700 dark:text-zinc-200">{title}</div>
            <table className="w-full text-[12px]">
                <tbody>
                    {rows.map(([k, v]) => (
                        <tr key={k} className="border-t border-slate-200/70 first:border-t-0 dark:border-zinc-700/70">
                            <th className="px-3 py-1 text-left font-semibold text-slate-600 dark:text-zinc-400">{k}</th>
                            <td className="px-3 py-1 text-center tabular-nums text-slate-800 dark:text-zinc-200">{v}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function SaleSummary({ title, row, months, packages }: { title: string; row: Row; months: string[]; packages: Record<string, number> }) {
    return (
        <div>
            <h4 className="mb-3 text-center text-[15px] font-bold text-slate-700 dark:text-zinc-200">{title}</h4>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
                <div className="lg:col-span-2">
                    <KeyValueCard
                        title={`Q ${title}`}
                        tone="bg-emerald-50 dark:bg-emerald-950/20"
                        rows={[
                            ["Target", row.targetNote ?? row.target],
                            ["Achieved", row.done],
                            ["Remaining", row.remain],
                            ["Percentage", pctText(row.percent)],
                            ["Revenue", dollar(row.revenue)],
                        ]}
                    />
                </div>
                {row.months.map((m, i) => (
                    <KeyValueCard
                        key={m.name}
                        title={months[i] ?? m.name}
                        tone="bg-rose-50 dark:bg-rose-950/20"
                        rows={[["Target", m.target], ["Done", m.done], ["Remain", m.remain], ["Percentage", pctText(m.percent)], ["Revenue", dollar(m.revenue)]]}
                    />
                ))}
                <KeyValueCard title="Packages" tone="bg-sky-50 dark:bg-sky-950/20" rows={Object.entries(packages)} />
            </div>
        </div>
    );
}

function AddTargetForm({ onDone }: { onDone: () => void }) {
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const [form, setForm] = useState({ targetType: "", baseTarget: "0", jumpTarget: "0", dreamTarget: "0", targetRevenue: "", detail: "" });
    const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
    const [y, m] = today.split("-").map(Number);
    const q = Math.floor((m - 1) / 3);
    const qStart = new Date(Date.UTC(y, q * 3, 1)).toISOString().slice(0, 10);
    const qEnd = new Date(Date.UTC(y, q * 3 + 3, 0)).toISOString().slice(0, 10);

    const save = useMutation({
        mutationFn: async () => {
            const res = await apiRequest("POST", "/api/reports/admin-sale-report/targets", { ...form, startDate: qStart, endDate: qEnd });
            return res.json();
        },
        onSuccess: () => {
            toast({ title: "Target created successfully" });
            queryClient.invalidateQueries({ queryKey: ["/api/reports/admin-sale-report"] });
            setForm({ targetType: "", baseTarget: "0", jumpTarget: "0", dreamTarget: "0", targetRevenue: "", detail: "" });
            onDone();
        },
        onError: (err: Error) => toast({ title: "Could not create target", description: err.message, variant: "destructive" }),
    });

    return (
        <form
            className="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:grid-cols-2 lg:grid-cols-4 dark:border-zinc-800 dark:bg-zinc-900"
            onSubmit={(e) => {
                e.preventDefault();
                if (!form.targetType) return toast({ title: "Choose a target type", variant: "destructive" });
                if (!form.targetRevenue.trim()) return toast({ title: "Target revenue is required", variant: "destructive" });
                if (window.confirm("Are you sure to create Target?")) save.mutate();
            }}
        >
            <div className="space-y-1.5">
                <Label>Target Type</Label>
                <Select value={form.targetType} onValueChange={(v) => setForm((f) => ({ ...f, targetType: v }))}>
                    <SelectTrigger><SelectValue placeholder="Choose..." /></SelectTrigger>
                    <SelectContent>
                        {["New", "Renewal", "Expire", "Kwa"].map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
                    </SelectContent>
                </Select>
            </div>
            <div className="space-y-1.5"><Label>Base Target</Label><Input type="number" min={0} value={form.baseTarget} onChange={set("baseTarget")} /></div>
            <div className="space-y-1.5"><Label>Jump Target</Label><Input type="number" min={0} value={form.jumpTarget} onChange={set("jumpTarget")} /></div>
            <div className="space-y-1.5"><Label>Dream Target</Label><Input type="number" min={0} value={form.dreamTarget} onChange={set("dreamTarget")} /></div>
            <div className="space-y-1.5"><Label>Target Revenue</Label><Input value={form.targetRevenue} onChange={set("targetRevenue")} placeholder="alibaba target revenue" /></div>
            <div className="space-y-1.5"><Label>Start Date</Label><Input type="date" value={qStart} readOnly /></div>
            <div className="space-y-1.5"><Label>End Date</Label><Input type="date" value={qEnd} readOnly /></div>
            <div className="space-y-1.5"><Label>Detail</Label><Textarea rows={1} value={form.detail} onChange={set("detail")} placeholder="add detail" /></div>
            <div className="sm:col-span-2 lg:col-span-4">
                <Button type="submit" disabled={save.isPending} className="bg-[#059669] text-white hover:bg-[#047857]">
                    {save.isPending ? "Saving..." : "Submit"}
                </Button>
            </div>
        </form>
    );
}

export default function AdminSaleReportPage() {
    const [showForm, setShowForm] = useState(false);
    const [tab, setTab] = useState<"webexcels" | "alibaba">("webexcels");
    const [startDraft, setStartDraft] = useState("");
    const [endDraft, setEndDraft] = useState("");
    const [applied, setApplied] = useState<{ start: string; end: string } | null>(null);

    const url = applied ? `/api/reports/admin-sale-report?startDate=${applied.start}&endDate=${applied.end}` : "/api/reports/admin-sale-report";
    const { data, isLoading, isFetching, error } = useQuery<Report>({
        queryKey: ["/api/reports/admin-sale-report", applied?.start ?? "", applied?.end ?? ""],
        queryFn: async () => (await apiRequest("GET", url)).json(),
    });

    const months = data?.period.months ?? [];
    const label = data?.period.label ?? "";

    return (
        <div className="space-y-4 p-4 md:p-6">
            <h1 className="text-lg font-bold uppercase tracking-tight text-slate-800 dark:text-zinc-100">
                Sale Report /{" "}
                <button type="button" onClick={() => setShowForm((v) => !v)} className="text-emerald-700 hover:underline dark:text-emerald-400">
                    Add Webexcels Target
                </button>
            </h1>

            {showForm && <AddTargetForm onDone={() => setShowForm(false)} />}

            <form
                className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
                onSubmit={(e) => {
                    e.preventDefault();
                    if (startDraft && endDraft && startDraft <= endDraft) setApplied({ start: startDraft, end: endDraft });
                }}
            >
                <div className="min-w-[180px] flex-1 space-y-1.5"><Label>Start Date</Label><Input type="date" value={startDraft} onChange={(e) => setStartDraft(e.target.value)} /></div>
                <div className="min-w-[180px] flex-1 space-y-1.5"><Label>End Date</Label><Input type="date" value={endDraft} onChange={(e) => setEndDraft(e.target.value)} /></div>
                <Button type="submit" className="bg-[#059669] px-8 text-white hover:bg-[#047857]">View</Button>
                {applied && (
                    <Button type="button" variant="outline" onClick={() => { setApplied(null); setStartDraft(""); setEndDraft(""); }}>
                        Current Quarter
                    </Button>
                )}
            </form>

            <div className={`rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition-opacity dark:border-zinc-800 dark:bg-zinc-900 ${isFetching && !isLoading ? "opacity-60" : ""}`}>
                <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                    <h2 className="text-[15px] font-bold text-slate-700 dark:text-zinc-200">Balance View</h2>
                    {data && <p className="text-[12px] text-slate-500">{data.period.start} → {data.period.end}{data.period.custom ? "" : " (current quarter)"}</p>}
                </div>
                <div className="mb-4 grid grid-cols-2 gap-2">
                    {([["webexcels", "Webexcels Target"], ["alibaba", "Webexcels Alibaba Target"]] as const).map(([k, l]) => (
                        <button
                            key={k}
                            type="button"
                            onClick={() => setTab(k)}
                            className={`rounded-md py-2 text-[13px] font-semibold transition-colors ${tab === k ? "bg-[#059669] text-white" : "text-slate-700 hover:bg-slate-100 dark:text-zinc-300 dark:hover:bg-zinc-800"}`}
                        >
                            {l}
                        </button>
                    ))}
                </div>

                {error ? (
                    <p className="py-6 text-center text-sm text-red-600">{(error as Error).message || "Failed to load the sale report"}</p>
                ) : isLoading || !data ? (
                    <div className="space-y-2">
                        <Skeleton className="h-10 w-full" />
                        <Skeleton className="h-24 w-full" />
                        <Skeleton className="h-24 w-full" />
                    </div>
                ) : (
                    <>
                        <TargetTable rows={tab === "webexcels" ? data.webexcels : data.alibaba} label={label} months={months} />
                        {tab === "webexcels" && (
                            <div className="mt-6 space-y-6">
                                <SaleSummary title="New Sale" row={data.webexcels[0]} months={months} packages={data.newPackages} />
                                <SaleSummary title="Renew Sale" row={data.webexcels[1]} months={months} packages={data.renewPackages} />
                            </div>
                        )}
                    </>
                )}
            </div>
        </div>
    );
}
