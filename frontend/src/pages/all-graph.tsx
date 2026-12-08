import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequest } from "@/lib/queryClient";

// "All Department Graph": each department's own monthly figures (the old page drew
// one service series under seven titles). Done vs. target where the department has
// a target on record; done only where it does not.

type Point = { month: string; done: number; target: number | null; percent: number | null };
type Department = {
    key: string; name: string; description: string;
    doneLabel: string; targetLabel: string | null; data: Point[];
};

// Validated categorical slots 1–2 (light / dark), set as CSS vars on the page root.
const DONE = "var(--series-done)";
const TARGET = "var(--series-target)";

function ChartTooltip({ active, payload, label, dep }: any) {
    if (!active || !payload?.length) return null;
    const p: Point = payload[0].payload;
    return (
        <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-[12px] shadow-md dark:border-zinc-700 dark:bg-zinc-900">
            <p className="mb-1 font-semibold text-slate-800 dark:text-zinc-100">{label}</p>
            <p className="flex items-center gap-2 text-slate-700 dark:text-zinc-300">
                <span className="h-2 w-2 rounded-sm" style={{ background: DONE }} />{dep.doneLabel}<b className="ml-auto pl-3 tabular-nums">{p.done}</b>
            </p>
            {dep.targetLabel && (
                <>
                    <p className="flex items-center gap-2 text-slate-700 dark:text-zinc-300">
                        <span className="h-2 w-2 rounded-sm" style={{ background: TARGET }} />{dep.targetLabel}<b className="ml-auto pl-3 tabular-nums">{p.target ?? 0}</b>
                    </p>
                    <p className="mt-1 border-t border-slate-100 pt-1 text-slate-600 dark:border-zinc-800 dark:text-zinc-400">
                        Achieved <b className="tabular-nums">{p.percent == null ? "-" : `${p.percent}%`}</b>
                    </p>
                </>
            )}
        </div>
    );
}

function DepartmentCard({ dep }: { dep: Department }) {
    const hasTarget = !!dep.targetLabel;
    const total = dep.data.reduce((s, p) => s + p.done, 0);
    return (
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-[16px] font-bold text-slate-800 dark:text-zinc-100">{dep.name}</h2>
                <p className="text-[12px] text-slate-500 dark:text-zinc-400">{dep.doneLabel}: <b className="tabular-nums text-slate-700 dark:text-zinc-200">{total.toLocaleString()}</b> in range</p>
            </div>
            <p className="mb-4 text-[12px] text-slate-500 dark:text-zinc-400">{dep.description}</p>

            {total === 0 && !hasTarget ? (
                <p className="rounded-md bg-slate-50 py-10 text-center text-[13px] text-slate-500 dark:bg-zinc-800/50 dark:text-zinc-400">No records in this date range.</p>
            ) : (
                <div className="h-[280px] w-full">
                    <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={dep.data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barGap={2} barCategoryGap="22%">
                            <CartesianGrid vertical={false} stroke="currentColor" className="text-slate-200 dark:text-zinc-800" />
                            <XAxis dataKey="month" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "currentColor" }} className="text-slate-500 dark:text-zinc-400" />
                            <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={44} tick={{ fontSize: 11, fill: "currentColor" }} className="text-slate-500 dark:text-zinc-400" />
                            <Tooltip content={<ChartTooltip dep={dep} />} cursor={{ fill: "rgba(148,163,184,0.12)" }} />
                            {hasTarget && <Legend iconType="square" iconSize={10} wrapperStyle={{ fontSize: 12 }} />}
                            <Bar dataKey="done" name={dep.doneLabel} fill={DONE} radius={[4, 4, 0, 0]} maxBarSize={26} />
                            {hasTarget && <Bar dataKey="target" name={dep.targetLabel!} fill={TARGET} radius={[4, 4, 0, 0]} maxBarSize={26} />}
                        </BarChart>
                    </ResponsiveContainer>
                </div>
            )}

            {/* Table view: exact numbers, readable without color. */}
            <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse text-[12px]">
                    <thead>
                        <tr className="text-slate-500 dark:text-zinc-400">
                            <th className="px-2 py-1.5 text-left font-semibold">Month</th>
                            {dep.data.map((p) => <th key={p.month} className="whitespace-nowrap px-2 py-1.5 text-center font-semibold">{p.month}</th>)}
                        </tr>
                    </thead>
                    <tbody className="text-slate-700 dark:text-zinc-300">
                        <tr className="border-t border-slate-100 dark:border-zinc-800">
                            <th className="whitespace-nowrap px-2 py-1.5 text-left font-semibold">
                                <span className="mr-1.5 inline-block h-2 w-2 rounded-sm align-middle" style={{ background: DONE }} />{dep.doneLabel}
                            </th>
                            {dep.data.map((p) => <td key={p.month} className="px-2 py-1.5 text-center tabular-nums">{p.done}</td>)}
                        </tr>
                        {hasTarget && (
                            <>
                                <tr className="border-t border-slate-100 dark:border-zinc-800">
                                    <th className="whitespace-nowrap px-2 py-1.5 text-left font-semibold">
                                        <span className="mr-1.5 inline-block h-2 w-2 rounded-sm align-middle" style={{ background: TARGET }} />{dep.targetLabel}
                                    </th>
                                    {dep.data.map((p) => <td key={p.month} className="px-2 py-1.5 text-center tabular-nums">{p.target ?? 0}</td>)}
                                </tr>
                                <tr className="border-t border-slate-100 font-semibold dark:border-zinc-800">
                                    <th className="px-2 py-1.5 text-left">Achieved</th>
                                    {dep.data.map((p) => <td key={p.month} className="px-2 py-1.5 text-center tabular-nums">{p.percent == null ? "-" : `${p.percent}%`}</td>)}
                                </tr>
                            </>
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );
}

export default function AllGraphPage() {
    const [start, setStart] = useState("");
    const [end, setEnd] = useState("");
    const [applied, setApplied] = useState<{ start: string; end: string } | null>(null);
    const url = applied ? `/api/reports/all-graph?startDate=${applied.start}&endDate=${applied.end}` : "/api/reports/all-graph";
    const { data, isLoading, isFetching, error } = useQuery<{ success: boolean; departments: Department[] }>({
        queryKey: ["/api/reports/all-graph", url],
        queryFn: async () => (await apiRequest("GET", url)).json(),
        placeholderData: keepPreviousData,
    });

    return (
        <div className="space-y-4 p-4 md:p-6 [--series-done:#257de0] [--series-target:#f47230] dark:[--series-done:#338ced] dark:[--series-target:#e76624]">
            <h1 className="text-lg font-bold text-slate-800 dark:text-zinc-100">All Department Graph</h1>

            <form
                className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
                onSubmit={(e) => { e.preventDefault(); if (start && end && start <= end) setApplied({ start, end }); }}
            >
                <div className="min-w-[170px] flex-1 space-y-1.5"><Label>Start</Label><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></div>
                <div className="min-w-[170px] flex-1 space-y-1.5"><Label>End</Label><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></div>
                <Button type="submit" className="bg-[#059669] text-white hover:bg-[#047857]">View</Button>
                {applied && <Button type="button" variant="outline" onClick={() => { setApplied(null); setStart(""); setEnd(""); }}>Apr – Mar</Button>}
            </form>

            {error ? (
                <p className="rounded-xl border border-red-200 bg-red-50 p-6 text-center text-sm text-red-600">{(error as Error).message || "Failed to load the graph"}</p>
            ) : isLoading || !data ? (
                <div className="space-y-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-[420px] w-full rounded-xl" />)}</div>
            ) : (
                <div className={`space-y-4 transition-opacity ${isFetching ? "opacity-60" : ""}`}>
                    {data.departments.map((dep) => <DepartmentCard key={dep.key} dep={dep} />)}
                </div>
            )}
        </div>
    );
}
