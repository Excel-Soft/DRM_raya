import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatCardsSkeleton, TableRowsSkeleton } from "@/components/skeletons";
import { Download } from "lucide-react";

type Entry = {
  id: string; date: string; office: string | null; code: string; head_path: string;
  detail: string | null; voucher_number: string | null; amount: number; created_by: string | null; exp_type: string;
};

const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const PAGE = 200;

function presets() {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  return [
    { label: "This Month", start: iso(new Date(y, m, 1)), end: iso(now) },
    { label: "Last Month", start: iso(new Date(y, m - 1, 1)), end: iso(new Date(y, m, 0)) },
    { label: "Last 3 Months", start: iso(new Date(y, m - 2, 1)), end: iso(now) },
    { label: "Jan–Jun", start: `${y}-01-01`, end: `${y}-06-30` },
    { label: "Jul–Dec", start: `${y}-07-01`, end: `${y}-12-31` },
    { label: "This Year", start: `${y}-01-01`, end: iso(now) },
  ];
}

function downloadCsv(rows: Entry[], start: string, end: string) {
  const out: (string | number)[][] = [["Date", "Branch", "Head", "Detail", "Voucher Number", "Amount", "Created By", "Exp. Type"]];
  for (const e of rows) out.push([e.date, e.office || "", e.head_path, e.detail || "", e.voucher_number || "", e.amount, e.created_by || "", e.exp_type]);
  out.push(["", "", "", "Total", "", rows.reduce((s, e) => s + e.amount, 0), "", ""]);
  const csv = out.map((x) => x.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv" }));
  a.download = `admin-expense-details-${start}-to-${end}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

export default function AdminExpenseDetailsPage() {
  const ps = presets();
  const def = ps.find((p) => p.label === "Jan–Jun")!;
  const [start, setStart] = useState(def.start);
  const [end, setEnd] = useState(def.end);
  const [applied, setApplied] = useState({ start: def.start, end: def.end });
  const [search, setSearch] = useState("");
  const [branch, setBranch] = useState("");
  const [expType, setExpType] = useState("");
  const [limit, setLimit] = useState(PAGE);

  const { data, isLoading, error } = useQuery<{ entries: Entry[] }>({
    queryKey: ["/api/audit-reports/admin-expense-split/entries", "all", applied.start, applied.end],
    queryFn: async () => {
      const q = new URLSearchParams({ start: applied.start, end: applied.end });
      return (await apiRequest("GET", `/api/audit-reports/admin-expense-split/entries?${q.toString()}`)).json();
    },
  });

  const all = data?.entries || [];
  const branches = useMemo(() => Array.from(new Set(all.map((e) => e.office || "—"))).sort(), [all]);
  const types = useMemo(() => Array.from(new Set(all.map((e) => e.exp_type))).sort(), [all]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return all.filter((e) =>
      (!branch || (e.office || "—") === branch) &&
      (!expType || e.exp_type === expType) &&
      (!q || [e.head_path, e.detail, e.voucher_number, e.created_by, e.office, e.exp_type].some((v) => String(v || "").toLowerCase().includes(q))));
  }, [all, search, branch, expType]);

  const total = useMemo(() => rows.reduce((s, e) => s + e.amount, 0), [rows]);
  const byType = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of rows) m.set(e.exp_type, (m.get(e.exp_type) || 0) + e.amount);
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
  }, [rows]);

  const resetPaging = () => setLimit(PAGE);

  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-6 pb-24 space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-wider text-muted-foreground">Audit Reports</p>
          <h1 className="text-2xl font-bold">Administrative Expenses Details</h1>
          <p className="text-sm text-muted-foreground">Every office expense entry (heads 3xxxx) with its branch, head, voucher and Exp. Type.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div><label className="text-xs text-muted-foreground">Start Date</label><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="w-[160px]" /></div>
          <div><label className="text-xs text-muted-foreground">End Date</label><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className="w-[160px]" /></div>
          <Button onClick={() => { setApplied({ start, end }); resetPaging(); }} disabled={!start || !end || start > end}>View</Button>
          <Button variant="outline" onClick={() => downloadCsv(rows, applied.start, applied.end)} disabled={!rows.length}><Download className="w-4 h-4 mr-1" />Excel</Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {ps.map((p) => (
          <Button key={p.label} size="sm" variant={applied.start === p.start && applied.end === p.end ? "default" : "outline"}
            onClick={() => { setStart(p.start); setEnd(p.end); setApplied({ start: p.start, end: p.end }); resetPaging(); }}>{p.label}</Button>
        ))}
      </div>

      {isLoading ? <StatCardsSkeleton count={4} /> : error ? (
        <div className="text-red-600 text-sm">{(error as any)?.message || "Failed to load the report"}</div>
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Total Amount</p><p className="text-2xl font-bold mt-1">{fmt(total)}</p></CardContent></Card>
          <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Entries</p><p className="text-2xl font-bold mt-1">{rows.length.toLocaleString("en-US")}</p></CardContent></Card>
          {byType.slice(0, 2).map(([t, v]) => (
            <Card key={t}><CardContent className="p-4"><p className="text-xs text-muted-foreground truncate">{t}</p><p className="text-2xl font-bold mt-1">{fmt(v)}</p></CardContent></Card>
          ))}
        </div>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2 flex-wrap">
          <CardTitle className="text-base">Entries <span className="text-sm font-normal text-muted-foreground">· {applied.start} to {applied.end}</span></CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <select className="h-9 rounded-md border bg-background px-2 text-sm" value={branch} onChange={(e) => { setBranch(e.target.value); resetPaging(); }}>
              <option value="">All Branches</option>
              {branches.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
            <select className="h-9 rounded-md border bg-background px-2 text-sm" value={expType} onChange={(e) => { setExpType(e.target.value); resetPaging(); }}>
              <option value="">All Exp. Types</option>
              {types.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <Input placeholder="Search head, detail, voucher, created by" value={search} onChange={(e) => { setSearch(e.target.value); resetPaging(); }} className="w-[280px]" />
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Branch</TableHead>
                <TableHead>Head</TableHead>
                <TableHead>Detail</TableHead>
                <TableHead>Voucher Number</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Created By</TableHead>
                <TableHead>Exp. Type</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? <TableRowsSkeleton rows={12} cols={8} /> : rows.length === 0 ? (
                <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground py-8">No entries found</TableCell></TableRow>
              ) : rows.slice(0, limit).map((e) => (
                <TableRow key={e.id} className="text-sm align-top">
                  <TableCell className="whitespace-nowrap">{e.date}</TableCell>
                  <TableCell className="whitespace-nowrap">{e.office || "—"}</TableCell>
                  <TableCell className="min-w-[280px]">{e.head_path}</TableCell>
                  <TableCell className="min-w-[240px]">{e.detail}</TableCell>
                  <TableCell className="whitespace-nowrap">{e.voucher_number}</TableCell>
                  <TableCell className="text-right whitespace-nowrap">{fmt(e.amount)}</TableCell>
                  <TableCell className="whitespace-nowrap">{e.created_by}</TableCell>
                  <TableCell className="whitespace-nowrap">{e.exp_type}</TableCell>
                </TableRow>
              ))}
              {rows.length > 0 && (
                <TableRow className="font-bold border-t-2">
                  <TableCell colSpan={5}>Total ({rows.length.toLocaleString("en-US")} entries)</TableCell>
                  <TableCell className="text-right">{fmt(total)}</TableCell>
                  <TableCell colSpan={2} />
                </TableRow>
              )}
            </TableBody>
          </Table>
          {rows.length > limit && (
            <div className="flex justify-center pt-4">
              <Button variant="outline" size="sm" onClick={() => setLimit((l) => l + PAGE * 5)}>
                Show more ({(rows.length - limit).toLocaleString("en-US")} remaining)
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
