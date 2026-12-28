import { Fragment, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatCardsSkeleton, TableRowsSkeleton } from "@/components/skeletons";
import { ArrowDownLeft, ArrowUpRight, ChevronRight, Download, Scale } from "lucide-react";

// Audit Reports → Expense Report. Backend: routes/expense-report-routes.ts.

type Row = { dir: "in" | "out" | "info"; group: string; key: string; label: string; entries: number; pkr: number; usd: number | null;
  /** VAS department: its services are the rows with the same sub. */
  sub?: string | null };
type TabData = { rows: Row[]; inboundPkr: number; outboundPkr: number; inboundUsd: number; outboundUsd: number; balancePkr: number };
type OfficeRow = { office: string; webexcelsIn: number; webexcelsOut: number; alibabaIn: number; alibabaOut: number };
type Report = { start: string; end: string; office: string; tabs: Record<"webexcels" | "alibaba", TabData>; offices: OfficeRow[] };
type Entry = {
  date: string | null; label: string; office: string; office_raw: string | null; pkr: number; usd: number | null;
  ref: string | null; party: string | null; detail: string | null; by_user: string | null;
  /** Domain / Hosting / SSL payments only: Renewal (customer invoiced for it before) or New. */
  tag?: "Renewal" | "New" | null;
  /** VAS: the invoice item names sold (this line's share of the payment). */
  items?: string | null;
};
type DetailTarget = { title: string; key?: string; group?: string; tab?: string; sub?: string };

const OFFICES = ["Sialkot", "Lahore", "Gujranwala", "Wazirabad", "Karachi", "Main (old)", "Company"];
const fmt = (n: number | null | undefined) => (n == null ? "" : Math.round(n).toLocaleString("en-US"));
const fmtUsd = (n: number | null | undefined) => (n == null || n === 0 ? "" : `$${Math.round(n).toLocaleString("en-US")}`);
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Fiscal year Jul–Jun: FY 2026-27 Q1 = Jul–Sep 2026 … Q4 = Apr–Jun 2027. */
function fyQuarter(fyStart: number, q: number) {
  const startMonth = [6, 9, 0, 3][q - 1];
  const year = q <= 2 ? fyStart : fyStart + 1;
  return { start: iso(new Date(year, startMonth, 1)), end: iso(new Date(year, startMonth + 3, 0)) };
}
function currentFy() {
  const now = new Date();
  const fy = now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;
  const m = now.getMonth();
  const q = m >= 6 && m <= 8 ? 1 : m >= 9 ? 2 : m <= 2 ? 3 : 4;
  return { fy, q };
}
const QUARTER_MONTHS = ["Jul–Sep", "Oct–Dec", "Jan–Mar", "Apr–Jun"];

function downloadCsv(name: string, rows: Entry[], showUsd: boolean) {
  const head = ["Date", "Item", "Type", "Service", "Office", "Branch", "Party", "Reference", "Detail", "By", "PKR", ...(showUsd ? ["USD"] : [])];
  const out: (string | number)[][] = [head];
  for (const e of rows) {
    out.push([e.date || "", e.label, e.tag || "", e.items || "", e.office, e.office_raw || "", e.party || "", e.ref || "", e.detail || "", e.by_user || "", Math.round(e.pkr || 0), ...(showUsd ? [e.usd == null ? "" : Math.round(e.usd * 100) / 100] : [])]);
  }
  const csv = out.map((x) => x.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv" }));
  a.download = `${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function StatCard({ title, pkr, usd, tone, icon: Icon }: { title: string; pkr: number; usd?: number; tone: string; icon: any }) {
  return (
    <Card>
      <CardContent className="p-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs text-muted-foreground">{title}</div>
          <div className={`text-2xl font-semibold ${tone}`}>Rs {fmt(pkr)}</div>
          {usd ? <div className="text-xs text-muted-foreground">{fmtUsd(usd)}</div> : null}
        </div>
        <Icon className={`h-5 w-5 shrink-0 ${tone}`} />
      </CardContent>
    </Card>
  );
}

/** One side (inbound / outbound / not counted) grouped by group, each group and line clickable. */
function SideTable({ title, rows, tab, showUsd, onOpen, total, tone }: {
  title: string; rows: Row[]; tab: string; showUsd: boolean; total?: number; tone: string;
  onOpen: (t: DetailTarget) => void;
}) {
  const groups = useMemo(() => {
    const m = new Map<string, Row[]>();
    for (const r of rows) m.set(r.group, [...(m.get(r.group) ?? []), r]);
    return Array.from(m.entries())
      .map(([g, items]) => ({ g, items, pkr: items.reduce((s, r) => s + r.pkr, 0), usd: items.reduce((s, r) => s + (r.usd || 0), 0) }))
      .sort((a, b) => b.pkr - a.pkr);
  }, [rows]);
  // VAS Payments: department rows (click to show its services), services under them.
  const [openDepts, setOpenDepts] = useState<Set<string>>(new Set());
  const toggleDept = (k: string) => setOpenDepts((prev) => {
    const next = new Set(prev);
    if (next.has(k)) next.delete(k); else next.add(k);
    return next;
  });
  const deptsOf = (items: Row[]) => {
    const m = new Map<string, Row[]>();
    for (const r of items) m.set(r.sub as string, [...(m.get(r.sub as string) ?? []), r]);
    return Array.from(m.entries())
      .map(([d, svcs]) => ({ d, svcs: svcs.sort((a, b) => b.pkr - a.pkr), pkr: svcs.reduce((s, r) => s + r.pkr, 0),
        usd: svcs.reduce((s, r) => s + (r.usd || 0), 0), entries: svcs.reduce((s, r) => s + r.entries, 0) }))
      .sort((a, b) => b.pkr - a.pkr);
  };
  return (
    <Card>
      <CardHeader className="py-3">
        <CardTitle className={`text-base flex items-center justify-between ${tone}`}>
          <span>{title}</span>
          {total != null ? <span>Rs {fmt(total)}</span> : null}
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Head</TableHead>
              <TableHead className="text-right">Entries</TableHead>
              <TableHead className="text-right">PKR</TableHead>
              {showUsd ? <TableHead className="text-right">USD</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups.length === 0 ? (
              <TableRow><TableCell colSpan={showUsd ? 4 : 3} className="text-center text-muted-foreground py-6">Nothing in this period</TableCell></TableRow>
            ) : groups.map(({ g, items, pkr, usd }) => {
              const single = items.length === 1 && items[0].label === g;
              return (
                <Fragment key={`g:${g}`}>
                  <TableRow className="bg-muted/40 cursor-pointer hover:bg-muted" onClick={() => onOpen(single ? { title: g, key: items[0].key } : { title: g, group: g, tab })}>
                    <TableCell className="font-semibold">{g}</TableCell>
                    <TableCell className="text-right">{items.reduce((s, r) => s + r.entries, 0).toLocaleString("en-US")}</TableCell>
                    <TableCell className="text-right font-semibold">{fmt(pkr)}</TableCell>
                    {showUsd ? <TableCell className="text-right">{fmtUsd(usd)}</TableCell> : null}
                  </TableRow>
                  {!single && items.every((r) => r.sub) ? deptsOf(items).map(({ d, svcs, pkr: dp, usd: du, entries }) => {
                    const open = openDepts.has(`${g}|${d}`);
                    return (
                      <Fragment key={`d:${g}|${d}`}>
                        <TableRow className="cursor-pointer hover:bg-muted/60" onClick={() => toggleDept(`${g}|${d}`)}>
                          <TableCell className="pl-6 text-sm font-medium">
                            <span className="inline-flex items-center gap-1.5">
                              <ChevronRight className={cn("h-4 w-4 transition-transform", open && "rotate-90")} />
                              {d}
                              <button type="button" className="ml-2 text-xs font-normal text-sky-700 hover:underline dark:text-sky-400"
                                onClick={(e) => { e.stopPropagation(); onOpen({ title: `${g} › ${d}`, group: g, tab, sub: d }); }}>
                                entries
                              </button>
                            </span>
                          </TableCell>
                          <TableCell className="text-right text-sm">{entries.toLocaleString("en-US")}</TableCell>
                          <TableCell className="text-right text-sm font-medium">{fmt(dp)}</TableCell>
                          {showUsd ? <TableCell className="text-right text-sm">{fmtUsd(du)}</TableCell> : null}
                        </TableRow>
                        {open ? svcs.map((r) => (
                          <TableRow key={r.key} className="cursor-pointer hover:bg-muted/60" onClick={() => onOpen({ title: `${d} › ${r.label}`, key: r.key })}>
                            <TableCell className="pl-14 text-sm text-muted-foreground">{r.label}</TableCell>
                            <TableCell className="text-right text-sm text-muted-foreground">{r.entries.toLocaleString("en-US")}</TableCell>
                            <TableCell className="text-right text-sm text-muted-foreground">{fmt(r.pkr)}</TableCell>
                            {showUsd ? <TableCell className="text-right text-sm text-muted-foreground">{fmtUsd(r.usd)}</TableCell> : null}
                          </TableRow>
                        )) : null}
                      </Fragment>
                    );
                  }) : single ? null : items.map((r) => (
                    <TableRow key={r.key} className="cursor-pointer hover:bg-muted/60" onClick={() => onOpen({ title: `${g} › ${r.label}`, key: r.key })}>
                      <TableCell className="pl-8 text-sm">{r.label}</TableCell>
                      <TableCell className="text-right text-sm">{r.entries.toLocaleString("en-US")}</TableCell>
                      <TableCell className="text-right text-sm">{fmt(r.pkr)}</TableCell>
                      {showUsd ? <TableCell className="text-right text-sm">{fmtUsd(r.usd)}</TableCell> : null}
                    </TableRow>
                  ))}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function DetailDialog({ target, params, showUsd, onClose }: {
  target: DetailTarget | null; params: { start: string; end: string; office: string }; showUsd: boolean; onClose: () => void;
}) {
  const { data, isLoading, error } = useQuery<{ rows: Entry[]; truncated: boolean }>({
    queryKey: ["/api/audit-reports/expense-report/detail", target?.key, target?.group, target?.tab, target?.sub, params.start, params.end, params.office],
    enabled: !!target,
    queryFn: async () => {
      const q = new URLSearchParams({ start: params.start, end: params.end, office: params.office });
      if (target?.key) q.set("key", target.key);
      else { q.set("group", target?.group || ""); q.set("tab", target?.tab || ""); if (target?.sub) q.set("sub", target.sub); }
      const res = await apiRequest("GET", `/api/audit-reports/expense-report/detail?${q}`);
      return res.json();
    },
  });
  const [tagFilter, setTagFilter] = useState<"All" | "Renewal" | "New">("All");
  useEffect(() => setTagFilter("All"), [target?.key, target?.group, target?.sub]);
  const allRows = data?.rows ?? [];
  const tagStats = useMemo(() => {
    const st = { Renewal: { n: 0, pkr: 0 }, New: { n: 0, pkr: 0 } };
    for (const r of allRows) if (r.tag === "Renewal" || r.tag === "New") { st[r.tag].n++; st[r.tag].pkr += r.pkr || 0; }
    return st;
  }, [allRows]);
  const hasTags = tagStats.Renewal.n + tagStats.New.n > 0;
  const rows = tagFilter === "All" ? allRows : allRows.filter((r) => r.tag === tagFilter);
  const totalPkr = rows.reduce((s, r) => s + (r.pkr || 0), 0);
  const totalUsd = rows.reduce((s, r) => s + (r.usd || 0), 0);
  const showLabel = !target?.key;
  const showItems = allRows.some((r) => r.items);
  const cols = 7 + (showLabel ? 1 : 0) + (showItems ? 1 : 0) + (showUsd ? 1 : 0);
  return (
    <Dialog open={!!target} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-[95vw] w-[1200px] max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center justify-between gap-2 pr-8">
            <span>{target?.title}</span>
            <span className="text-sm font-normal text-muted-foreground">
              {params.start} → {params.end} · {params.office || "All offices"} · {rows.length.toLocaleString("en-US")} entries · Rs {fmt(totalPkr)}{showUsd && totalUsd ? ` · ${fmtUsd(totalUsd)}` : ""}
            </span>
          </DialogTitle>
        </DialogHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {hasTags ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {(["All", "Renewal", "New"] as const).map((t) => (
                <Button key={t} size="sm" variant={tagFilter === t ? "default" : "outline"} onClick={() => setTagFilter(t)}
                  className={tagFilter === t && t === "Renewal" ? "bg-violet-600 hover:bg-violet-700 text-white" : undefined}>
                  {t === "All" ? `All (${allRows.length})` : `${t} (${tagStats[t].n}) · Rs ${fmt(tagStats[t].pkr)}`}
                </Button>
              ))}
              <span className="text-xs text-muted-foreground">Renewal = this customer was invoiced for the same service 30+ days earlier.</span>
            </div>
          ) : <span />}
          <Button variant="outline" size="sm" disabled={!rows.length} onClick={() => downloadCsv(`${target?.title}-${params.start}-${params.end}`, rows, showUsd)}>
            <Download className="h-4 w-4 mr-1" /> CSV
          </Button>
        </div>
        <div className="overflow-auto flex-1 border rounded">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                {showLabel ? <TableHead>Item</TableHead> : null}
                <TableHead>Office</TableHead>
                <TableHead>Party / Paid from</TableHead>
                <TableHead>Reference</TableHead>
                {showItems ? <TableHead>Service</TableHead> : null}
                <TableHead>Detail</TableHead>
                <TableHead>By</TableHead>
                <TableHead className="text-right">PKR</TableHead>
                {showUsd ? <TableHead className="text-right">USD</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRowsSkeleton rows={8} cols={cols} />
              ) : error ? (
                <TableRow><TableCell colSpan={cols} className="text-center text-red-600 py-6">Could not load the entries</TableCell></TableRow>
              ) : rows.length === 0 ? (
                <TableRow><TableCell colSpan={cols} className="text-center text-muted-foreground py-6">No entries</TableCell></TableRow>
              ) : rows.map((r, i) => (
                <TableRow key={i} className={r.tag === "Renewal" ? "bg-violet-50 hover:bg-violet-100 dark:bg-violet-950/30 dark:hover:bg-violet-950/50" : undefined}>
                  <TableCell className="whitespace-nowrap">{r.date}</TableCell>
                  {showLabel ? <TableCell className="text-sm">{r.label}</TableCell> : null}
                  <TableCell className="text-sm whitespace-nowrap" title={r.office_raw || ""}>{r.office_raw || r.office}</TableCell>
                  <TableCell className="text-sm">{r.party}</TableCell>
                  <TableCell className="text-sm">{r.ref}</TableCell>
                  {showItems ? <TableCell className="text-sm font-medium max-w-[240px] break-words">{r.items || "-"}</TableCell> : null}
                  <TableCell className="text-sm max-w-[320px] break-words">
                    {r.tag ? (
                      <span className={cn("mr-1.5 inline-block rounded-full px-2 py-0.5 text-[11px] font-bold",
                        r.tag === "Renewal" ? "bg-violet-600 text-white" : "bg-sky-100 text-sky-700 dark:bg-sky-950/40 dark:text-sky-400")}>
                        {r.tag}
                      </span>
                    ) : null}
                    {r.detail}
                  </TableCell>
                  <TableCell className="text-sm whitespace-nowrap">{r.by_user}</TableCell>
                  <TableCell className="text-right whitespace-nowrap">{fmt(r.pkr)}</TableCell>
                  {showUsd ? <TableCell className="text-right whitespace-nowrap">{fmtUsd(r.usd)}</TableCell> : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        {data?.truncated ? <div className="text-xs text-amber-700">Showing the first 5,000 entries — narrow the dates or download per head.</div> : null}
      </DialogContent>
    </Dialog>
  );
}

const TAB_NAMES = { webexcels: "Webexcels Expense", alibaba: "Alibaba Expense" } as const;
const DIR_NAMES = { in: "Inbound", out: "Outbound", info: "Info (not counted)" } as const;

/** The whole report as sheets: one per tab (summary rows + totals) and By office. */
function reportSheets(data: Report): { name: string; rows: (string | number)[][] }[] {
  const sheets: { name: string; rows: (string | number)[][] }[] = [];
  for (const key of ["webexcels", "alibaba"] as const) {
    const t = data.tabs?.[key];
    if (!t) continue;
    const usd = key === "alibaba";
    const rows: (string | number)[][] = [
      [TAB_NAMES[key], `${data.start} to ${data.end}`, data.office || "All offices"],
      [],
      ["Direction", "Group", "Department", "Head", "Entries", "PKR", ...(usd ? ["USD"] : [])],
    ];
    for (const dir of ["in", "out", "info"] as const) {
      const list = t.rows.filter((x) => x.dir === dir).sort((a, b) => a.group.localeCompare(b.group) || String(a.sub || "").localeCompare(String(b.sub || "")) || b.pkr - a.pkr);
      for (const x of list) rows.push([DIR_NAMES[dir], x.group, x.sub || "", x.label, x.entries, Math.round(x.pkr), ...(usd ? [x.usd == null ? "" : Math.round(x.usd * 100) / 100] : [])]);
    }
    rows.push([]);
    rows.push(["Total Inbound", "", "", "", "", Math.round(t.inboundPkr), ...(usd ? [Math.round(t.inboundUsd * 100) / 100] : [])]);
    rows.push(["Total Outbound", "", "", "", "", Math.round(t.outboundPkr), ...(usd ? [Math.round(t.outboundUsd * 100) / 100] : [])]);
    rows.push(["Balance (In - Out)", "", "", "", "", Math.round(t.balancePkr)]);
    sheets.push({ name: TAB_NAMES[key], rows });
  }
  const off: (string | number)[][] = [["Office", "Webexcels In", "Webexcels Out", "Alibaba In", "Alibaba Out", "Total Out"]];
  for (const o of data.offices ?? []) {
    if (!(o.webexcelsIn || o.webexcelsOut || o.alibabaIn || o.alibabaOut)) continue;
    off.push([o.office, Math.round(o.webexcelsIn), Math.round(o.webexcelsOut), Math.round(o.alibabaIn), Math.round(o.alibabaOut), Math.round(o.webexcelsOut + o.alibabaOut)]);
  }
  sheets.push({ name: "By office", rows: off });
  return sheets;
}

function saveBlob(blob: Blob, file: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = file;
  a.click();
  URL.revokeObjectURL(a.href);
}

function exportReport(data: Report, kind: "csv" | "xlsx") {
  const base = `expense-report-${data.start}-${data.end}${data.office ? `-${data.office}` : ""}`.replace(/[^a-z0-9-]+/gi, "-").toLowerCase();
  const sheets = reportSheets(data);
  if (kind === "csv") {
    // One CSV: the sheets one after another.
    const all: (string | number)[][] = [];
    sheets.forEach((sh, i) => { if (i) all.push([], [sh.name]); all.push(...sh.rows); });
    const csv = all.map((x) => x.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    saveBlob(new Blob(["\uFEFF" + csv], { type: "text/csv" }), `${base}.csv`);
    return;
  }
  import("xlsx").then((XLSX) => {
    const wb = XLSX.utils.book_new();
    for (const sh of sheets) {
      const ws = XLSX.utils.aoa_to_sheet(sh.rows);
      ws["!cols"] = sh.rows[2]?.length ? [{ wch: 18 }, { wch: 22 }, { wch: 24 }, { wch: 40 }, { wch: 9 }, { wch: 14 }, { wch: 12 }] : [{ wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }];
      XLSX.utils.book_append_sheet(wb, ws, sh.name.slice(0, 31));
    }
    const out = XLSX.write(wb, { bookType: "xlsx", type: "array" });
    saveBlob(new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `${base}.xlsx`);
  });
}

export default function ExpenseReportPage() {
  const cur = currentFy();
  const [mode, setMode] = useState<"quarter" | "custom">("quarter");
  const [fy, setFy] = useState(cur.fy);
  const [q, setQ] = useState(cur.q);
  const [office, setOffice] = useState("");
  const qr = fyQuarter(cur.fy, cur.q);
  const [start, setStart] = useState(qr.start);
  const [end, setEnd] = useState(qr.end);
  const [applied, setApplied] = useState({ start: qr.start, end: qr.end, office: "" });
  const [tab, setTab] = useState<"webexcels" | "alibaba">("webexcels");
  const [detail, setDetail] = useState<DetailTarget | null>(null);

  const fyOptions = useMemo(() => {
    const out: number[] = [];
    for (let y = cur.fy; y >= 2020; y--) out.push(y);
    return out;
  }, [cur.fy]);

  const apply = (o?: { start: string; end: string; office?: string }) => {
    if (o) setApplied({ start: o.start, end: o.end, office: o.office ?? office });
    else if (mode === "quarter") setApplied({ ...fyQuarter(fy, q), office });
    else if (start && end && start <= end) setApplied({ start, end, office });
  };

  const { data, isLoading, error } = useQuery<Report>({
    queryKey: ["/api/audit-reports/expense-report", applied.start, applied.end, applied.office],
    queryFn: async () => {
      const p = new URLSearchParams(applied);
      const res = await apiRequest("GET", `/api/audit-reports/expense-report?${p}`);
      return res.json();
    },
  });

  const renderTab = (key: "webexcels" | "alibaba") => {
    const t = data?.tabs?.[key];
    const showUsd = key === "alibaba";
    if (isLoading || !t) {
      return (
        <div className="space-y-4">
          <StatCardsSkeleton count={3} />
          <div className="grid gap-4 lg:grid-cols-2">
            <Card><CardContent className="p-0"><Table><TableBody><TableRowsSkeleton rows={8} cols={4} /></TableBody></Table></CardContent></Card>
            <Card><CardContent className="p-0"><Table><TableBody><TableRowsSkeleton rows={8} cols={4} /></TableBody></Table></CardContent></Card>
          </div>
        </div>
      );
    }
    const inRows = t.rows.filter((r) => r.dir === "in");
    const outRows = t.rows.filter((r) => r.dir === "out");
    const infoRows = t.rows.filter((r) => r.dir === "info");
    return (
      <div className="space-y-4">
        <div className="grid gap-4 md:grid-cols-3">
          <StatCard title="Inbound" pkr={t.inboundPkr} usd={showUsd ? t.inboundUsd : undefined} tone="text-emerald-700" icon={ArrowDownLeft} />
          <StatCard title="Outbound" pkr={t.outboundPkr} usd={showUsd ? t.outboundUsd : undefined} tone="text-red-700" icon={ArrowUpRight} />
          <StatCard title="Balance (In − Out)" pkr={t.balancePkr} tone={t.balancePkr >= 0 ? "text-emerald-700" : "text-red-700"} icon={Scale} />
        </div>
        <div className="grid gap-4 lg:grid-cols-2 items-start">
          <SideTable title="Inbound" rows={inRows} tab={key} showUsd={showUsd} total={t.inboundPkr} tone="text-emerald-700" onOpen={setDetail} />
          <SideTable title="Outbound" rows={outRows} tab={key} showUsd={showUsd} total={t.outboundPkr} tone="text-red-700" onOpen={setDetail} />
        </div>
        {infoRows.length ? (
          <SideTable title="Shown for information — not counted in the totals" rows={infoRows} tab={key} showUsd={showUsd} tone="text-muted-foreground" onOpen={setDetail} />
        ) : null}
        <p className="text-xs text-muted-foreground">
          {key === "webexcels"
            ? "Inbound: staff (employee) loan repayments (Loan Received; customer loans are in the Alibaba tab), VAS invoice payments by department (as the Balance Report) — click a department for its services; a payment for several services is split by item amounts, the method is in Detail — and AB Received (Balance Report). Outbound: office expenses by expense head (all paid-from sources) and donations. Expense cheques are not counted. AB Received has no office (Company)."
            : "Inbound: GMs paid Cash Received / Online Paid (customer cheques are entered as Cash Received), Partial GM installments and Loan GM installments returned. Outbound: Loan GMs (full amount), Extra Discount of every GM including Customer Paid ones, and Cheque System “For Dollar” cheques (Company). GMs by creation date, installments by receipt date."}
        </p>
      </div>
    );
  };

  const officeRows = data?.offices ?? [];

  return (
    <div className="p-4 md:p-6 space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">Expense Report</h1>
        <p className="text-sm text-muted-foreground">Money in and out per office — click any total to see every entry.</p>
      </div>

      <Card>
        <CardContent className="p-4 flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <div className="text-xs text-muted-foreground">Period</div>
            <Select value={mode} onValueChange={(v) => setMode(v as any)}>
              <SelectTrigger className="w-[150px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="quarter">Quarter (FY)</SelectItem>
                <SelectItem value="custom">Date range</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {mode === "quarter" ? (
            <>
              <div className="space-y-1">
                <div className="text-xs text-muted-foreground">Fiscal year</div>
                <Select value={String(fy)} onValueChange={(v) => setFy(Number(v))}>
                  <SelectTrigger className="w-[130px]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {fyOptions.map((y) => <SelectItem key={y} value={String(y)}>FY {y}-{String(y + 1).slice(2)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <div className="text-xs text-muted-foreground">Quarter</div>
                <Select value={String(q)} onValueChange={(v) => setQ(Number(v))}>
                  <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {[1, 2, 3, 4].map((n) => <SelectItem key={n} value={String(n)}>Q{n} ({QUARTER_MONTHS[n - 1]})</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </>
          ) : (
            <>
              <div className="space-y-1">
                <div className="text-xs text-muted-foreground">Start</div>
                <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="w-[160px]" />
              </div>
              <div className="space-y-1">
                <div className="text-xs text-muted-foreground">End</div>
                <Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className="w-[160px]" />
              </div>
            </>
          )}
          <div className="space-y-1">
            <div className="text-xs text-muted-foreground">Office</div>
            <Select value={office || "__all"} onValueChange={(v) => setOffice(v === "__all" ? "" : v)}>
              <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__all">All offices</SelectItem>
                {OFFICES.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <Button className="bg-emerald-600 hover:bg-emerald-700" onClick={() => apply()}>View</Button>
          <Button variant="outline" disabled={!data} onClick={() => data && exportReport(data, "xlsx")}><Download className="w-4 h-4 mr-1" />Excel</Button>
          <Button variant="outline" disabled={!data} onClick={() => data && exportReport(data, "csv")}><Download className="w-4 h-4 mr-1" />CSV</Button>
          <div className="text-sm text-muted-foreground ml-auto">
            {applied.start} → {applied.end} · {applied.office || "All offices"}
          </div>
        </CardContent>
      </Card>

      {error ? <div className="text-red-600 text-sm">Could not load the report.</div> : null}

      <Tabs value={tab} onValueChange={(v) => setTab(v as any)}>
        <TabsList>
          <TabsTrigger value="webexcels">Webexcels Expense</TabsTrigger>
          <TabsTrigger value="alibaba">Alibaba Expense</TabsTrigger>
        </TabsList>
        <TabsContent value="webexcels" className="mt-4">{renderTab("webexcels")}</TabsContent>
        <TabsContent value="alibaba" className="mt-4">{renderTab("alibaba")}</TabsContent>
      </Tabs>

      <Card>
        <CardHeader className="py-3"><CardTitle className="text-base">By office (counted amounts, PKR)</CardTitle></CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Office</TableHead>
                <TableHead className="text-right">Webexcels In</TableHead>
                <TableHead className="text-right">Webexcels Out</TableHead>
                <TableHead className="text-right">Alibaba In</TableHead>
                <TableHead className="text-right">Alibaba Out</TableHead>
                <TableHead className="text-right">Total Out</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? <TableRowsSkeleton rows={5} cols={6} /> : officeRows
                .filter((o) => o.webexcelsIn || o.webexcelsOut || o.alibabaIn || o.alibabaOut)
                .sort((a, b) => (b.webexcelsOut + b.alibabaOut) - (a.webexcelsOut + a.alibabaOut))
                .map((o) => (
                  <TableRow key={o.office} className="cursor-pointer hover:bg-muted/60" title="Show this office only"
                    onClick={() => { setOffice(o.office); apply({ start: applied.start, end: applied.end, office: o.office }); }}>
                    <TableCell className="font-medium">{o.office}{applied.office === o.office ? " (selected)" : ""}</TableCell>
                    <TableCell className="text-right">{fmt(o.webexcelsIn)}</TableCell>
                    <TableCell className="text-right">{fmt(o.webexcelsOut)}</TableCell>
                    <TableCell className="text-right">{fmt(o.alibabaIn)}</TableCell>
                    <TableCell className="text-right">{fmt(o.alibabaOut)}</TableCell>
                    <TableCell className="text-right font-semibold">{fmt(o.webexcelsOut + o.alibabaOut)}</TableCell>
                  </TableRow>
                ))}
            </TableBody>
          </Table>
          <p className="text-xs text-muted-foreground px-4 py-2">Office = expense office, else the seller’s / invoice maker’s branch. “Company” = AB Received and dollar cheques (no office). Click an office to filter. This table always covers all offices for the dates.</p>
        </CardContent>
      </Card>

      <DetailDialog target={detail} params={applied} showUsd={tab === "alibaba"} onClose={() => setDetail(null)} />
    </div>
  );
}
