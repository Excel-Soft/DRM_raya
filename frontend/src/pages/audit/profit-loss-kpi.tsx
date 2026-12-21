import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatCardsSkeleton, TableRowsSkeleton } from "@/components/skeletons";
import { useToast } from "@/hooks/use-toast";
import { AlertTriangle, Download, Settings } from "lucide-react";
import { PlCharts } from "./profit-loss-kpi-charts";

export type Person = {
  attendanceId: string; name: string; accounts: number; branch: string | null; location: string;
  primaryRole: string; primaryRoleLabel: string; roleSource: "admin" | "auto";
  department: string; departmentAuto: boolean; kind: "sales" | "vats" | "production" | "support";
  months: number; grossSalary: number;
  cost: { salary: number; commission: number; reward?: number; expensesShare: number; deptExpenses: number; extraDiscount: number; total: number;
    heads?: { group: string; name: string; amount: number }[] };
  business?: { gmPkr: number; gmUsd: number; vasPkr: number; total: number; accounts: number; difference?: number };
  deals?: Deal[];
  rcDetail?: { rc: number; rcUp: number; ec: number; kwa: number; due: number; renewed: number; dropout: number; pending: number;
    list: { company: string; package: string; dueDate: string; renewedOn: string | null; status: "Renewed" | "Dropout" | "Due" }[] };
  output?: { tasks?: { assigned: number; done: number; assignedDoneHours: number; spentDoneHours: number; spentHours: number; efficiency: number | null; salaryPerDone: number | null };
    links: number; workDays: number; perDay: number; targetPerDay: number | null; target: number | null; achievement: number | null;
    costPerLink: number | null; salaryPerLink: number | null; incomePerLink: number | null } | null;
  income: { rebate: number; vas: number; vasSold: number; work: number; total: number };
  sales: { nc: number; vm: number; rc: number; topUps: number; avgDiscount: number | null };
  workHours: number; workShare: number;
  targets: { nc: number; ncSource: string | null; ncSheet: number | null; vm: number; vas: number; rc: number; team: string | null };
  achievement: { nc: number | null; vm: number | null; vas: number | null; rc: number | null };
  profit: number; roi: number | null; verdict: "Profit" | "Break-even" | "Loss" | "Cost centre"; review: string[];
  accountNames: string | null;
  prediction: { passed: number; projectedIncome: number; projectedProfit: number; projectedVerdict: Person["verdict"]; withImprovements: number; note: string };
  improvements: { action: string; detail: string; impact: number }[];
};
type Deal = {
  date: string; company: string; orderId: string | null; type: string; package: string; customerUsd: number; packageUsd: number;
  alibabaDiscountUsd: number; extraDiscountUsd: number; extraDiscountPkr: number; rate: number | null; amountPkr: number;
  rebatePkr: number | null; payment: string;
};
type Summary = { people: number; cost: number; income: number; profit: number; profitCount: number; lossCount: number };
type Report = {
  range: { start: string; end: string; months: number };
  combineAdmin: number; headcount: number; perHeadShare: number;
  rebates: { package_pattern: string; pct: number | null }[]; vasSellerPct: number; salesWithoutRebate: number;
  unmatchedTargets: { excelName: string; kind: string; team: string | null }[];
  totals: Summary; departments: (Summary & { name: string })[]; people: Person[];
};
type SettingsData = {
  rebates: { package_pattern: string; rebate_pct: number | null }[]; vasSellerPct: number;
  targets: { period_start: string; excel_name: string; kind: string; team: string | null; attendance_id: string | null }[];
  roles: { key: string; label: string }[];
};

const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
const pct = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const KIND_LABEL: Record<Person["kind"], string> = { sales: "Sales / Service", vats: "VATs", production: "Production", support: "Support" };

/** Fiscal quarters (Q1 = Apr–Jun ... Q4 = Jan–Mar) of the fiscal year containing today, plus months. */
function presets() {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const fy = m >= 3 ? y : y - 1;
  const q = (label: string, ys: number, ms: number) => ({ label, start: iso(new Date(ys, ms, 1)), end: iso(new Date(ys, ms + 3, 0)) });
  return [
    q(`Q1 ${fy}-${String(fy + 1).slice(2)} (Apr–Jun)`, fy, 3),
    q(`Q2 (Jul–Sep)`, fy, 6),
    q(`Q3 (Oct–Dec)`, fy, 9),
    q(`Q4 (Jan–Mar)`, fy + 1, 0),
    { label: "This Month", start: iso(new Date(y, m, 1)), end: iso(now) },
    { label: "Last Month", start: iso(new Date(y, m - 1, 1)), end: iso(new Date(y, m, 0)) },
  ];
}

function verdictClass(v: Person["verdict"]) {
  if (v === "Profit") return "bg-emerald-100 text-emerald-700 border-emerald-200";
  if (v === "Break-even") return "bg-amber-100 text-amber-700 border-amber-200";
  if (v === "Loss") return "bg-red-100 text-red-700 border-red-200";
  return "bg-slate-100 text-slate-600 border-slate-200";
}
const money = (n: number) => <span className={n < 0 ? "text-red-600" : n > 0 ? "text-emerald-700" : ""}>{fmt(n)}</span>;

function downloadCsv(rows: Person[], start: string, end: string) {
  const out: (string | number)[][] = [[
    "Att. ID", "Name", "Office", "Primary Role", "Department", "Type", "Salary", "Commission", "Expenses Share", "Dept. Expenses",
    "Extra Discount", "Reward", "Total Cost", "AB Rebate", "VAS Share", "Work Share", "Total Income", "Profit / Loss", "Return per Rs 1",
    "NC Target", "NC Achieved", "NC %", "VM Target", "VM Achieved", "RC Target", "RC Done", "VAS Target", "VAS Sold", "VAS %", "Money Brought In (PKR)", "Accounts Sold", "Customer USD",
    "Renewals Due", "Renewed", "Dropout", "Links", "Links / Day", "Target / Day", "Verdict", "System Review",
  ]];
  for (const p of rows) out.push([
    p.attendanceId, p.name, p.location, p.primaryRoleLabel, p.department, KIND_LABEL[p.kind], p.cost.salary, p.cost.commission, p.cost.expensesShare,
    p.cost.deptExpenses, p.cost.extraDiscount, p.cost.reward ?? 0, p.cost.total, p.income.rebate, p.income.vas, p.income.work, p.income.total, p.profit,
    p.roi ?? "", p.targets.nc, p.sales.nc, pct(p.achievement.nc), p.targets.vm, p.sales.vm, p.targets.rc, p.sales.rc,
    p.targets.vas, p.income.vasSold, pct(p.achievement.vas), p.business?.total ?? 0, p.business?.accounts ?? 0, p.business?.gmUsd ?? 0,
    p.rcDetail?.due ?? 0, p.rcDetail?.renewed ?? 0, p.rcDetail?.dropout ?? 0, p.output?.links ?? "", p.output?.perDay ?? "", p.output?.targetPerDay ?? "",
    p.verdict, p.review.join(" | "),
  ]);
  const csv = out.map((x) => x.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv" }));
  a.download = `profit-loss-kpi-${start}-to-${end}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function Bar({ value }: { value: number | null }) {
  if (value == null) return null;
  const w = Math.max(0, Math.min(100, value * 100));
  const c = value >= 1 ? "bg-emerald-500" : value >= 0.6 ? "bg-amber-500" : "bg-red-500";
  return <div className="h-1.5 w-full rounded bg-muted mt-1"><div className={`h-1.5 rounded ${c}`} style={{ width: `${w}%` }} /></div>;
}

export default function ProfitLossKpiPage() {
  const { toast } = useToast();
  const ps = presets();
  const def = ps.find((p) => p.label.startsWith("Q3"))!;
  const [start, setStart] = useState(def.start);
  const [end, setEnd] = useState(def.end);
  const [applied, setApplied] = useState({ start: def.start, end: def.end });
  const [dept, setDept] = useState("");
  const [office, setOffice] = useState("");
  const [verdict, setVerdict] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Person | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const key = ["/api/audit-reports/pl-kpi", applied.start, applied.end];
  const { data, isLoading, error } = useQuery<Report>({
    queryKey: key,
    queryFn: async () => {
      const q = new URLSearchParams({ start: applied.start, end: applied.end });
      return (await apiRequest("GET", `/api/audit-reports/pl-kpi?${q.toString()}`)).json();
    },
  });

  const offices = useMemo(() => {
    const count = new Map<string, number>();
    for (const p of data?.people || []) count.set(p.location, (count.get(p.location) || 0) + 1);
    return Array.from(count, ([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n);
  }, [data]);
  // People of the selected office / city; every card, chart and table below starts from these.
  const officePeople = useMemo(
    () => (data?.people || []).filter((p) => !office || p.location === office),
    [data, office],
  );
  // By Department table for the selected office (the server's list covers every office).
  const departments = useMemo(() => {
    if (!data) return [];
    if (!office) return data.departments;
    const by = new Map<string, Person[]>();
    for (const p of officePeople) by.set(p.department, [...(by.get(p.department) || []), p]);
    return Array.from(by, ([name, list]) => ({
      name,
      people: list.length,
      cost: list.reduce((t, x) => t + x.cost.total, 0),
      income: list.reduce((t, x) => t + x.income.total, 0),
      profit: list.reduce((t, x) => t + x.profit, 0),
      profitCount: list.filter((x) => x.verdict === "Profit").length,
      lossCount: list.filter((x) => x.verdict === "Loss").length,
    })).sort((a, b) => b.profit - a.profit);
  }, [data, office, officePeople]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return officePeople.filter((p) =>
      (!dept || p.department === dept) && (!verdict || p.verdict === verdict) &&
      (!q || [p.name, p.attendanceId, p.primaryRoleLabel, p.department].some((v) => String(v || "").toLowerCase().includes(q))));
  }, [officePeople, dept, verdict, search]);
  const sum = useMemo(() => ({
    cost: rows.reduce((s, p) => s + p.cost.total, 0),
    adminExp: rows.reduce((s, p) => s + p.cost.expensesShare, 0),
    deptExp: rows.reduce((s, p) => s + p.cost.deptExpenses, 0),
    income: rows.reduce((s, p) => s + p.income.total, 0),
    profit: rows.reduce((s, p) => s + p.profit, 0),
  }), [rows]);


  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-6 pb-24 space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-wider text-muted-foreground">Audit Reports</p>
          <h1 className="text-2xl font-bold">Profit &amp; Loss KPI Report</h1>
          <p className="text-sm text-muted-foreground">Every person once, under the main account (child accounts' salary added; deactivated role-54 users left out): cost, income, targets, verdict and prediction.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div><label className="text-xs text-muted-foreground">Start Date</label><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="w-[160px]" /></div>
          <div><label className="text-xs text-muted-foreground">End Date</label><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className="w-[160px]" /></div>
          <Button onClick={() => setApplied({ start, end })} disabled={!start || !end || start > end}>View</Button>
          <Button variant="outline" onClick={() => setSettingsOpen(true)}><Settings className="w-4 h-4 mr-1" />Settings</Button>
          <Button variant="outline" onClick={() => downloadCsv(rows, applied.start, applied.end)} disabled={!rows.length}><Download className="w-4 h-4 mr-1" />Excel</Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {ps.map((p) => (
          <Button key={p.label} size="sm" variant={applied.start === p.start && applied.end === p.end ? "default" : "outline"}
            onClick={() => { setStart(p.start); setEnd(p.end); setApplied({ start: p.start, end: p.end }); }}>{p.label}</Button>
        ))}
        <select className="h-9 rounded-md border bg-background px-2 text-sm ml-auto" value={office}
          onChange={(e) => { setOffice(e.target.value); setDept(""); }} aria-label="Office / City">
          <option value="">All Offices / Cities</option>
          {offices.map((o) => <option key={o.name} value={o.name}>{o.name} ({o.n})</option>)}
        </select>
      </div>

      {data && (data.salesWithoutRebate > 0 || data.unmatchedTargets.length > 0) && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 flex gap-2">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <div className="space-y-1">
            {data.salesWithoutRebate > 0 && <p><b>{data.salesWithoutRebate} AB sale(s)</b> have no Alibaba rebate % yet, so sales income shows as 0. Set the rebate % per package in Settings.</p>}
            {data.unmatchedTargets.length > 0 && <p><b>{data.unmatchedTargets.length} target row(s)</b> from the quarter sheet are not linked to a person: {data.unmatchedTargets.map((t) => t.excelName).join(", ")}. Link them in Settings.</p>}
          </div>
        </div>
      )}

      {isLoading ? <StatCardsSkeleton count={6} /> : error ? (
        <div className="text-red-600 text-sm">{(error as any)?.message || "Failed to load the report"}</div>
      ) : data && (
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
          <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">People</p><p className="text-2xl font-bold mt-1">{rows.length}</p></CardContent></Card>
          <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Total Cost</p><p className="text-2xl font-bold mt-1">{fmt(sum.cost)}</p></CardContent></Card>
          <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Expenses (in cost)</p>
            <p className="text-2xl font-bold mt-1">{fmt(sum.adminExp + sum.deptExp)}</p>
            <p className="text-xs text-muted-foreground mt-1">Admin share {fmt(sum.adminExp)} · Dept {fmt(sum.deptExp)}</p></CardContent></Card>
          <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Total Income</p><p className="text-2xl font-bold mt-1">{fmt(sum.income)}</p></CardContent></Card>
          <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Net Profit / Loss</p><p className="text-2xl font-bold mt-1">{money(sum.profit)}</p></CardContent></Card>
          <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Profit / Break-even / Loss</p>
            <p className="text-2xl font-bold mt-1">
              <span className="text-emerald-700">{rows.filter((p) => p.verdict === "Profit").length}</span>
              {" / "}<span className="text-amber-600">{rows.filter((p) => p.verdict === "Break-even").length}</span>
              {" / "}<span className="text-red-600">{rows.filter((p) => p.verdict === "Loss").length}</span>
            </p></CardContent></Card>
        </div>
      )}

      {isLoading ? <StatCardsSkeleton count={4} /> : data && <PlCharts rows={rows} />}

      {data && (
        <Card>
          <CardHeader><CardTitle className="text-base">By Department{office && <> · {office}</>} <span className="text-sm font-normal text-muted-foreground">· {data.range.start} to {data.range.end} · expenses share {fmt(data.perHeadShare)} per head</span></CardTitle></CardHeader>
          <CardContent className="overflow-x-auto">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Department</TableHead><TableHead className="text-right">People</TableHead><TableHead className="text-right">Cost</TableHead>
                <TableHead className="text-right">Income</TableHead><TableHead className="text-right">Profit / Loss</TableHead><TableHead className="text-right">Profit · Loss</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {departments.map((d) => (
                  <TableRow key={d.name} className={`text-sm cursor-pointer ${dept === d.name ? "bg-muted" : ""}`} onClick={() => setDept(dept === d.name ? "" : d.name)}>
                    <TableCell className="font-medium">{d.name}</TableCell>
                    <TableCell className="text-right">{d.people}</TableCell>
                    <TableCell className="text-right">{fmt(d.cost)}</TableCell>
                    <TableCell className="text-right">{fmt(d.income)}</TableCell>
                    <TableCell className="text-right font-semibold">{money(d.profit)}</TableCell>
                    <TableCell className="text-right"><span className="text-emerald-700">{d.profitCount}</span> · <span className="text-red-600">{d.lossCount}</span></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2 flex-wrap">
          <CardTitle className="text-base">People {dept && <span className="text-sm font-normal text-muted-foreground">· {dept}</span>}</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <select className="h-9 rounded-md border bg-background px-2 text-sm" value={dept} onChange={(e) => setDept(e.target.value)}>
              <option value="">All Departments</option>
              {departments.map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}
            </select>
            <select className="h-9 rounded-md border bg-background px-2 text-sm" value={verdict} onChange={(e) => setVerdict(e.target.value)}>
              <option value="">All Verdicts</option>
              {["Profit", "Break-even", "Loss", "Cost centre"].map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
            <Input placeholder="Search name, att. ID, role" value={search} onChange={(e) => setSearch(e.target.value)} className="w-[240px]" />
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Person</TableHead><TableHead>Department</TableHead>
              <TableHead className="text-right">Cost</TableHead><TableHead className="text-right">Brought In</TableHead>
              <TableHead className="text-right">Difference</TableHead><TableHead className="text-right">Income</TableHead>
              <TableHead className="text-right">Profit / Loss</TableHead><TableHead className="text-right">Return</TableHead>
              <TableHead className="min-w-[110px]">NC</TableHead><TableHead className="min-w-[130px]">VAS</TableHead><TableHead>Verdict</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {isLoading ? <TableRowsSkeleton rows={12} cols={11} /> : rows.length === 0 ? (
                <TableRow><TableCell colSpan={11} className="text-center text-muted-foreground py-8">No people found</TableCell></TableRow>
              ) : rows.map((p) => (
                <TableRow key={p.attendanceId} className="text-sm cursor-pointer align-top" onClick={() => setSelected(p)}>
                  <TableCell className="min-w-[200px]">
                    <div className="font-medium">{p.name}</div>
                    <div className="text-xs text-muted-foreground">#{p.attendanceId} · {p.location} · {p.primaryRoleLabel}{p.accounts > 1 ? ` · ${p.accounts} accounts` : ""}</div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{p.department}<div className="text-xs text-muted-foreground">{KIND_LABEL[p.kind]}</div></TableCell>
                  <TableCell className="text-right whitespace-nowrap">{fmt(p.cost.total)}</TableCell>
                  <TableCell className="text-right whitespace-nowrap">{p.business && p.business.total > 0 ? fmt(p.business.total) : "—"}</TableCell>
                  <TableCell className="text-right whitespace-nowrap">{p.business && p.business.total > 0 ? money(p.business.difference ?? p.business.total - p.cost.total) : "—"}</TableCell>
                  <TableCell className="text-right whitespace-nowrap">{fmt(p.income.total)}</TableCell>
                  <TableCell className="text-right whitespace-nowrap font-semibold">{money(p.profit)}</TableCell>
                  <TableCell className="text-right">{p.roi == null ? "—" : p.roi.toFixed(2)}</TableCell>
                  <TableCell>{p.targets.nc > 0 || p.sales.nc > 0 ? <>{p.sales.nc} / {fmt(p.targets.nc)} <span className="text-xs text-muted-foreground">{pct(p.achievement.nc)}</span><Bar value={p.achievement.nc} /></> : "—"}</TableCell>
                  <TableCell>{p.targets.vas > 0 || p.income.vasSold > 0 ? <>{fmt(p.income.vasSold)} <span className="text-xs text-muted-foreground">{pct(p.achievement.vas)}</span><Bar value={p.achievement.vas} /></> : "—"}</TableCell>
                  <TableCell><Badge variant="outline" className={verdictClass(p.verdict)}>{p.verdict}</Badge></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">How it is calculated</CardTitle></CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-1">
          <p><b>Cost</b> = salary for the dates (all accounts of the person) + commission (commission sheet: AB, VAS, service, PP link, department) + reward + expenses share (heads set to Admin Expense ÷ headcount; commission heads left out so commission is not counted twice) + own department expenses ÷ team + extra discount given on AB sales. Same numbers as Dept. Wise Performance.</p>
          <p><b>Brought In</b> = what customers paid on the person's GMs + the person's paid VAS invoices; <b>Difference</b> = Brought In − Cost.</p>
          <p><b>Income (sales / AB service)</b> = Alibaba rebate % × (package price − Alibaba discount) × dollar rate, KWA top-ups not counted, + {data?.vasSellerPct ?? 30}% of the person's paid VAS invoices.</p>
          <p><b>Income (production: P&amp;P, D&amp;D, Software, AI, Marketing, IT, WELC)</b> = the department's paid invoices ({100 - (data?.vasSellerPct ?? 30)}% after the seller's share), split by each person's share of the work: links for Posting, time actually spent on tasks for the rest. Efficiency = time given for finished tasks ÷ time they took.</p>
          <p><b>Targets</b>: NC from the DRM Target System (else the quarter sheet); VM, VAS and RC from the quarter sheet; pro rata to the dates. <b>Verdict</b>: income ≥ 110% of cost = Profit, 90–110% = Break-even, below = Loss; support roles are cost centres.</p>
        </CardContent>
      </Card>

      <PlPersonDialog selected={selected} onClose={() => setSelected(null)} />

      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} people={data?.people || []} />
    </div>
  );
}

/** Cost of one person by expense head, grouped (pay, shared office expenses, department expenses, sales). */
export function CostHeads({ heads, total }: { heads: { group: string; name: string; amount: number }[]; total: number }) {
  const [open, setOpen] = useState(false);
  const groups = Array.from(new Set(heads.map((h) => h.group)));
  return (
    <div className="rounded-md border p-3 text-sm mt-2">
      <button type="button" className="font-semibold w-full flex justify-between" onClick={() => setOpen((v) => !v)}>
        <span>Cost by expense head ({heads.length})</span><span className="text-xs text-muted-foreground">{open ? "Hide" : "Show"}</span>
      </button>
      {open && (
        <div className="mt-2 space-y-2">
          {groups.map((g) => {
            const list = heads.filter((h) => h.group === g);
            const sub = list.reduce((t, h) => t + h.amount, 0);
            return (
              <div key={g}>
                <div className="flex justify-between text-xs font-semibold text-muted-foreground uppercase"><span>{g}</span><span>{fmt(sub)}</span></div>
                {list.map((h) => (
                  <div key={h.name} className="flex justify-between pl-3"><span>{h.name}</span><span>{fmt(h.amount)}</span></div>
                ))}
              </div>
            );
          })}
          <div className="flex justify-between font-bold border-t pt-1"><span>Total</span><span>{fmt(total)}</span></div>
          <p className="text-xs text-muted-foreground">Shared office expenses = each admin head ÷ all people with a department; department expenses = each head of the department ÷ its team.</p>
        </div>
      )}
    </div>
  );
}

/** Person detail (P&L KPI): also opened from the Dept. Wise Performance report. */
export function PlPersonDialog({ selected, onClose }: { selected: Person | null; onClose: () => void }) {
  const { toast } = useToast();
  const setSelected = (_: null) => onClose();
  const roleMut = useMutation({
    mutationFn: async (v: { attendanceId: string; role: string }) => (await apiRequest("PUT", "/api/audit-reports/pl-kpi/primary-role", v)).json(),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/audit-reports/pl-kpi"] }); queryClient.invalidateQueries({ queryKey: ["/api/audit-reports/dept-wise"] }); setSelected(null); toast({ title: "Primary role saved" }); },
    onError: (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" }),
  });
  return (
    <Dialog open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
      <DialogContent className="w-[96vw] max-w-[1400px] max-h-[94vh] overflow-y-auto overflow-x-hidden">
        {selected && (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 flex-wrap">
                {selected.name} <span className="text-sm font-normal text-muted-foreground">#{selected.attendanceId}</span>
                <Badge variant="outline" className={verdictClass(selected.verdict)}>{selected.verdict}</Badge>
              </DialogTitle>
            </DialogHeader>
            <div className="text-sm text-muted-foreground">
              {selected.department} · {KIND_LABEL[selected.kind]} · {selected.location} · gross {fmt(selected.grossSalary)}/month × {selected.months} month(s)
            </div>
            {selected.accounts > 1 && (
              <div className="text-xs text-muted-foreground">Salary of {selected.accounts} accounts: {selected.accountNames}</div>
            )}
            <div className="grid md:grid-cols-2 gap-4 mt-2">
              <div className="rounded-md border p-3 text-sm space-y-1">
                <p className="font-semibold mb-1">Cost</p>
                {([["Salary", selected.cost.salary], ["Commission", selected.cost.commission], ["Reward", selected.cost.reward ?? 0], ["Expenses share", selected.cost.expensesShare],
                  ["Department expenses", selected.cost.deptExpenses], ["Extra discount given", selected.cost.extraDiscount]] as [string, number][]).map(([k, v]) => (
                  <div key={k} className="flex justify-between"><span>{k}</span><span>{fmt(v)}</span></div>
                ))}
                <div className="flex justify-between font-bold border-t pt-1"><span>Total</span><span>{fmt(selected.cost.total)}</span></div>
              </div>
              <div className="rounded-md border p-3 text-sm space-y-1">
                <p className="font-semibold mb-1">Income</p>
                {([["AB rebate", selected.income.rebate], [`VAS share (of ${fmt(selected.income.vasSold)})`, selected.income.vas], ["Share of department income", selected.income.work]] as [string, number][]).map(([k, v]) => (
                  <div key={k} className="flex justify-between"><span>{k}</span><span>{fmt(v)}</span></div>
                ))}
                <div className="flex justify-between font-bold border-t pt-1"><span>Total</span><span>{fmt(selected.income.total)}</span></div>
                <div className="flex justify-between font-bold"><span>Profit / Loss</span><span>{money(selected.profit)}</span></div>
              </div>
            </div>
            {selected.cost.heads && selected.cost.heads.length > 0 && <CostHeads heads={selected.cost.heads} total={selected.cost.total} />}
            {selected.business && (selected.kind === "sales" || selected.business.total > 0) && (
              <div className="rounded-md border border-emerald-200 bg-emerald-50/50 p-3 text-sm mt-2">
                <p className="font-semibold mb-2">Money brought in vs cost</p>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div><div className="text-xs text-muted-foreground">Customers paid on GMs</div><div className="font-semibold">Rs {fmt(selected.business.gmPkr)}</div>
                    <div className="text-xs text-muted-foreground">${fmt(selected.business.gmUsd)} · {selected.business.accounts} account(s)</div></div>
                  <div><div className="text-xs text-muted-foreground">VAS paid invoices</div><div className="font-semibold">Rs {fmt(selected.business.vasPkr)}</div></div>
                  <div><div className="text-xs text-muted-foreground">Total brought in</div><div className="font-semibold text-emerald-700">Rs {fmt(selected.business.total)}</div></div>
                  <div><div className="text-xs text-muted-foreground">Our cost on this person</div><div className="font-semibold text-red-600">Rs {fmt(selected.cost.total)}</div>
                    <div className="text-xs text-muted-foreground">{selected.cost.total > 0 ? `Rs ${(selected.business.total / selected.cost.total).toFixed(2)} brought per Rs 1 cost` : ""}</div></div>
                </div>
                <div className="flex justify-between items-center border-t mt-2 pt-2 font-semibold">
                  <span>Difference (brought in − cost)</span>
                  <span>{money(selected.business.difference ?? selected.business.total - selected.cost.total)}</span>
                </div>
                <p className="text-xs text-muted-foreground mt-1">Money brought in is what customers paid (most of the GM amount goes to Alibaba, and the Alibaba rebate is not in the system yet); the company's own income is under Income above.</p>
              </div>
            )}
            {(selected.kind === "sales" || selected.targets.vas > 0) && (
              <div className="rounded-md border p-3 text-sm mt-2">
                <p className="font-semibold mb-2">Targets {selected.targets.team && <span className="font-normal text-muted-foreground">· team {selected.targets.team}</span>}</p>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div>NC (incl. VM): {selected.sales.nc} / {fmt(selected.targets.nc)} ({pct(selected.achievement.nc)})<Bar value={selected.achievement.nc} />
                    <div className="text-xs text-muted-foreground">{selected.targets.ncSource || "no target"}{selected.targets.ncSheet != null && selected.targets.ncSource === "Target System" && Math.round(selected.targets.ncSheet) !== Math.round(selected.targets.nc) ? ` · sheet ${fmt(selected.targets.ncSheet)}` : ""}</div></div>
                  <div>VM (part of NC): {selected.sales.vm} / {fmt(selected.targets.vm)}<Bar value={selected.achievement.vm} /></div>
                  <div>RC: {selected.sales.rc}{selected.targets.rc > 0 ? ` / ${fmt(selected.targets.rc)}` : ""}<Bar value={selected.achievement.rc} /></div>
                  <div>VAS: {fmt(selected.income.vasSold)} / {fmt(selected.targets.vas)}<Bar value={selected.achievement.vas} /></div>
                </div>
                <div className="text-xs text-muted-foreground mt-2">KWA top-ups: {selected.sales.topUps} · average discount {selected.sales.avgDiscount == null ? "—" : `${Math.round(selected.sales.avgDiscount * 100)}%`}</div>
              </div>
            )}
            {selected.rcDetail && (selected.rcDetail.due > 0 || selected.rcDetail.rc + selected.rcDetail.rcUp + selected.rcDetail.ec > 0) && (
              <div className="rounded-md border p-3 text-sm mt-2">
                <p className="font-semibold mb-2">Renewals</p>
                <div className="grid grid-cols-3 md:grid-cols-7 gap-2 text-center">
                  {([["RC", selected.rcDetail.rc], ["Rc-Up", selected.rcDetail.rcUp], ["Ec", selected.rcDetail.ec], ["Due", selected.rcDetail.due],
                    ["Renewed", selected.rcDetail.renewed], ["Dropout", selected.rcDetail.dropout], ["Still due", selected.rcDetail.pending]] as [string, number][]).map(([k, v]) => (
                    <div key={k} className="rounded border p-1.5"><div className="text-xs text-muted-foreground">{k}</div>
                      <div className={`font-semibold ${k === "Dropout" && v > 0 ? "text-red-600" : k === "Renewed" && v > 0 ? "text-emerald-700" : ""}`}>{v}</div></div>
                  ))}
                </div>
                {selected.targets.rc > 0 && (
                  <div className="text-xs text-muted-foreground mt-2">RC target {fmt(selected.targets.rc)}: done {selected.rcDetail.rc + selected.rcDetail.rcUp + selected.rcDetail.ec} (RC {selected.rcDetail.rc} + Up {selected.rcDetail.rcUp} + Ec {selected.rcDetail.ec}), dropout {selected.rcDetail.dropout}.</div>
                )}
                {selected.rcDetail.list.length > 0 && (
                  <div className="mt-2 max-h-80 overflow-auto">
                    <Table>
                      <TableHeader><TableRow><TableHead>Client (service pool)</TableHead><TableHead>Package</TableHead><TableHead>Due</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
                      <TableBody>
                        {selected.rcDetail.list.map((x, i) => (
                          <TableRow key={i}>
                            <TableCell>{x.company}</TableCell><TableCell>{x.package}</TableCell><TableCell>{x.dueDate}</TableCell>
                            <TableCell><Badge variant="outline" className={x.status === "Renewed" ? "bg-emerald-100 text-emerald-700 border-emerald-200" : x.status === "Dropout" ? "bg-red-100 text-red-700 border-red-200" : "bg-amber-100 text-amber-700 border-amber-200"}>
                              {x.status}{x.renewedOn ? ` ${x.renewedOn}` : ""}</Badge></TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                    <p className="text-xs text-muted-foreground mt-1">Due = package GM date + 1 year inside these dates. Dropout = due date passed and no newer package GM.</p>
                  </div>
                )}
              </div>
            )}
            {selected.deals && selected.deals.length > 0 && (
              <div className="rounded-md border p-3 text-sm mt-2">
                <p className="font-semibold mb-2">Accounts sold ({selected.deals.length})</p>
                <div className="max-h-[28rem] overflow-auto">
                  <Table>
                    <TableHeader><TableRow>
                      <TableHead>Date</TableHead><TableHead>Company</TableHead><TableHead>Type</TableHead><TableHead>Package</TableHead>
                      <TableHead className="text-right">Customer $</TableHead><TableHead className="text-right">Alibaba disc. $</TableHead>
                      <TableHead className="text-right">Extra disc. $ (Rs)</TableHead><TableHead className="text-right">Paid Rs</TableHead><TableHead>Payment</TableHead>
                    </TableRow></TableHeader>
                    <TableBody>
                      {selected.deals.map((d, i) => (
                        <TableRow key={i}>
                          <TableCell className="whitespace-nowrap">{d.date}</TableCell>
                          <TableCell>{d.company}<div className="text-xs text-muted-foreground">{d.orderId}</div></TableCell>
                          <TableCell><Badge variant="outline">{d.type}</Badge></TableCell>
                          <TableCell>{d.package}</TableCell>
                          <TableCell className="text-right">{fmt(d.customerUsd)}</TableCell>
                          <TableCell className="text-right">{fmt(d.alibabaDiscountUsd)}</TableCell>
                          <TableCell className="text-right">{fmt(d.extraDiscountUsd)} <span className="text-xs text-muted-foreground">({fmt(d.extraDiscountPkr)})</span></TableCell>
                          <TableCell className="text-right">{fmt(d.amountPkr)}</TableCell>
                          <TableCell>{d.payment}</TableCell>
                        </TableRow>
                      ))}
                      <TableRow className="font-semibold">
                        <TableCell colSpan={4}>Total</TableCell>
                        <TableCell className="text-right">{fmt(selected.deals.reduce((t, d) => t + d.customerUsd, 0))}</TableCell>
                        <TableCell className="text-right">{fmt(selected.deals.reduce((t, d) => t + d.alibabaDiscountUsd, 0))}</TableCell>
                        <TableCell className="text-right">{fmt(selected.deals.reduce((t, d) => t + d.extraDiscountUsd, 0))} <span className="text-xs">({fmt(selected.deals.reduce((t, d) => t + d.extraDiscountPkr, 0))})</span></TableCell>
                        <TableCell className="text-right">{fmt(selected.deals.reduce((t, d) => t + d.amountPkr, 0))}</TableCell>
                        <TableCell />
                      </TableRow>
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
            {selected.output && (
              <div className="rounded-md border p-3 text-sm mt-2">
                <p className="font-semibold mb-2">Work output</p>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div><div className="text-xs text-muted-foreground">Links / products posted</div><div className="font-semibold">{fmt(selected.output.links)}</div>
                    <div className="text-xs text-muted-foreground">{selected.output.workDays} working day(s)</div></div>
                  <div><div className="text-xs text-muted-foreground">Per day</div><div className="font-semibold">{selected.output.perDay}{selected.output.targetPerDay ? ` / ${selected.output.targetPerDay}` : ""}</div>
                    {selected.output.achievement != null && <Bar value={selected.output.achievement} />}</div>
                  <div><div className="text-xs text-muted-foreground">Salary per link</div><div className="font-semibold">{selected.output.salaryPerLink == null ? "—" : `Rs ${selected.output.salaryPerLink}`}</div>
                    <div className="text-xs text-muted-foreground">Total cost {selected.output.costPerLink == null ? "—" : `Rs ${selected.output.costPerLink}`}/link</div></div>
                  <div><div className="text-xs text-muted-foreground">Income per link</div><div className="font-semibold">{selected.output.incomePerLink == null ? "—" : `Rs ${selected.output.incomePerLink}`}</div></div>
                </div>
                {selected.output.tasks && selected.output.tasks.assigned > 0 && (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-3 pt-3 border-t">
                    <div><div className="text-xs text-muted-foreground">Tasks done</div><div className="font-semibold">{selected.output.tasks.done} / {selected.output.tasks.assigned}</div></div>
                    <div><div className="text-xs text-muted-foreground">Time given → taken (done tasks)</div>
                      <div className="font-semibold">{fmt(selected.output.tasks.assignedDoneHours)} h → {fmt(selected.output.tasks.spentDoneHours)} h</div></div>
                    <div><div className="text-xs text-muted-foreground">Efficiency</div>
                      <div className={`font-semibold ${selected.output.tasks.efficiency == null ? "" : selected.output.tasks.efficiency >= 1 ? "text-emerald-700" : "text-red-600"}`}>
                        {selected.output.tasks.efficiency == null ? "—" : `${Math.round(selected.output.tasks.efficiency * 100)}%`}</div>
                      <div className="text-xs text-muted-foreground">above 100% = faster than the time given</div></div>
                    <div><div className="text-xs text-muted-foreground">Salary per task done</div><div className="font-semibold">{selected.output.tasks.salaryPerDone == null ? "—" : `Rs ${fmt(selected.output.tasks.salaryPerDone)}`}</div></div>
                  </div>
                )}
                <div className="text-xs text-muted-foreground mt-2">
                  Time spent: {fmt(selected.workHours)} h · share of the department's work {Math.round(selected.workShare * 100)}% ({/posting/i.test(selected.department) ? "by links" : "by time spent"}).
                  {selected.output.targetPerDay ? ` Daily target from the old DRM (Posting Executive).` : " No daily target set for this department."}
                </div>
              </div>
            )}
            <div className="rounded-md border border-blue-200 bg-blue-50/60 p-3 text-sm mt-2">
              <p className="font-semibold mb-1">Prediction &amp; how to improve</p>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-2 mb-2">
                <div><div className="text-xs text-muted-foreground">Projected income</div><div className="font-semibold">{fmt(selected.prediction.projectedIncome)}</div></div>
                <div><div className="text-xs text-muted-foreground">Projected profit / loss</div><div className="font-semibold">{money(selected.prediction.projectedProfit)} <Badge variant="outline" className={verdictClass(selected.prediction.projectedVerdict)}>{selected.prediction.projectedVerdict}</Badge></div></div>
                <div><div className="text-xs text-muted-foreground">With the steps below</div><div className="font-semibold">{money(selected.prediction.withImprovements)}</div></div>
              </div>
              <p className="text-xs text-muted-foreground mb-2">{selected.prediction.note}</p>
              {selected.improvements.length === 0 ? <p className="text-muted-foreground">No improvement step found from the data.</p> : (
                <ol className="list-decimal pl-5 space-y-1">
                  {selected.improvements.map((x, i) => (
                    <li key={i}>
                      <span className="font-medium">{x.action}</span>
                      {x.impact > 0 && <span className="text-emerald-700"> · +{fmt(x.impact)}</span>}
                      <div className="text-xs text-muted-foreground">{x.detail}</div>
                    </li>
                  ))}
                </ol>
              )}
              {selected.kind === "sales" && selected.income.rebate === 0 && (
                <p className="text-xs text-amber-700 mt-2">Sales gains show once the Alibaba rebate % is set in Settings.</p>
              )}
            </div>
            <div className="rounded-md border p-3 text-sm mt-2 bg-muted/40">
              <p className="font-semibold mb-1">System review</p>
              <ul className="list-disc pl-5 space-y-0.5">{selected.review.map((r, i) => <li key={i}>{r}</li>)}</ul>
            </div>
            <div className="flex flex-wrap items-end gap-2 mt-2 text-sm">
              <div>
                <label className="text-xs text-muted-foreground">Primary role ({selected.roleSource === "admin" ? "set by admin" : "auto"})</label>
                <select id="pl-role" className="h-9 rounded-md border bg-background px-2 text-sm block" defaultValue={selected.roleSource === "admin" ? selected.primaryRole : ""}>
                  <option value="">Auto ({selected.roleSource === "auto" ? selected.primaryRoleLabel : "from old DRM"})</option>
                  <RoleOptions />
                </select>
              </div>
              <Button size="sm" disabled={roleMut.isPending} onClick={() => {
                const v = (document.getElementById("pl-role") as HTMLSelectElement)?.value || "";
                roleMut.mutate({ attendanceId: selected.attendanceId, role: v });
              }}>Save role</Button>
              <span className="text-xs text-muted-foreground">Setting a role moves the person to that role's department.</span>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function useSettings(enabled: boolean) {
  return useQuery<SettingsData>({
    queryKey: ["/api/audit-reports/pl-kpi/settings"],
    enabled,
    queryFn: async () => (await apiRequest("GET", "/api/audit-reports/pl-kpi/settings")).json(),
  });
}

function RoleOptions() {
  const { data } = useSettings(true);
  return <>{(data?.roles || []).map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</>;
}

function SettingsDialog({ open, onClose, people }: { open: boolean; onClose: () => void; people: Person[] }) {
  const { toast } = useToast();
  const { data, isLoading } = useSettings(open);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [newPkg, setNewPkg] = useState("");
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/audit-reports/pl-kpi/settings"] });
    queryClient.invalidateQueries({ queryKey: ["/api/audit-reports/pl-kpi"] });
  };
  const rebateMut = useMutation({
    mutationFn: async (v: { pattern: string; pct: string }) => (await apiRequest("PUT", "/api/audit-reports/pl-kpi/rebate", v)).json(),
    onSuccess: () => { refresh(); toast({ title: "Saved" }); },
    onError: (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" }),
  });
  const mapMut = useMutation({
    mutationFn: async (v: { periodStart: string; excelName: string; kind: string; attendanceId: string }) =>
      (await apiRequest("PUT", "/api/audit-reports/pl-kpi/target-person", v)).json(),
    onSuccess: () => { refresh(); toast({ title: "Linked" }); },
    onError: (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" }),
  });
  const sortedPeople = useMemo(() => [...people].sort((a, b) => a.name.localeCompare(b.name)), [people]);
  const val = (k: string, v: number | null) => (draft[k] ?? (v == null ? "" : String(v)));

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Profit &amp; Loss KPI — Settings</DialogTitle></DialogHeader>
        {isLoading || !data ? <TableRowsSkeleton rows={6} cols={3} /> : (
          <div className="space-y-5 text-sm">
            <div>
              <p className="font-semibold">Alibaba rebate % per package</p>
              <p className="text-xs text-muted-foreground mb-2">Company share of an AB sale: % of (package price − Alibaba discount). "*" applies to every package without its own row. Empty = not set.</p>
              <div className="space-y-2">
                {data.rebates.map((r) => (
                  <div key={r.package_pattern} className="flex items-center gap-2">
                    <span className="w-56">{r.package_pattern === "*" ? "* (all other packages)" : r.package_pattern}</span>
                    <Input type="number" min={0} max={100} step="0.1" className="w-28" value={val(r.package_pattern, r.rebate_pct)}
                      onChange={(e) => setDraft((d) => ({ ...d, [r.package_pattern]: e.target.value }))} />
                    <span>%</span>
                    <Button size="sm" variant="outline" disabled={rebateMut.isPending}
                      onClick={() => rebateMut.mutate({ pattern: r.package_pattern, pct: val(r.package_pattern, r.rebate_pct) })}>Save</Button>
                  </div>
                ))}
                <div className="flex items-center gap-2">
                  <Input placeholder="Add package (exact name)" className="w-56" value={newPkg} onChange={(e) => setNewPkg(e.target.value)} />
                  <Button size="sm" variant="outline" disabled={!newPkg.trim()} onClick={() => { rebateMut.mutate({ pattern: newPkg.trim(), pct: "" }); setNewPkg(""); }}>Add</Button>
                </div>
              </div>
            </div>
            <div>
              <p className="font-semibold">VAS seller share</p>
              <p className="text-xs text-muted-foreground mb-2">Part of a paid VAS invoice credited to the person who sold it; the delivering department keeps the rest, so an invoice is never counted twice.</p>
              <div className="flex items-center gap-2">
                <Input type="number" min={0} max={100} step="1" className="w-28" value={val("#vas_seller_share", data.vasSellerPct)}
                  onChange={(e) => setDraft((d) => ({ ...d, "#vas_seller_share": e.target.value }))} />
                <span>%</span>
                <Button size="sm" variant="outline" disabled={rebateMut.isPending}
                  onClick={() => rebateMut.mutate({ pattern: "#vas_seller_share", pct: val("#vas_seller_share", data.vasSellerPct) })}>Save</Button>
              </div>
            </div>
            <div>
              <p className="font-semibold">Quarter sheet targets → person</p>
              <p className="text-xs text-muted-foreground mb-2">Targets from "Q3_AB_Performance_Master_Sheet". Rows without a person are not used.</p>
              <div className="space-y-1 max-h-[300px] overflow-y-auto">
                {data.targets.map((t) => (
                  <div key={`${t.period_start}-${t.kind}-${t.excel_name}`} className="flex items-center gap-2">
                    <span className="w-48 truncate" title={t.excel_name}>{t.excel_name}</span>
                    <span className="w-20 text-xs text-muted-foreground">{t.kind} · {String(t.period_start).slice(0, 7)}</span>
                    <select className={`h-8 rounded-md border bg-background px-2 text-sm flex-1 ${t.attendance_id ? "" : "border-amber-400"}`}
                      value={t.attendance_id || ""}
                      onChange={(e) => mapMut.mutate({ periodStart: String(t.period_start).slice(0, 10), excelName: t.excel_name, kind: t.kind, attendanceId: e.target.value })}>
                      <option value="">— not linked —</option>
                      {t.attendance_id && !sortedPeople.some((p) => p.attendanceId === t.attendance_id) && <option value={t.attendance_id}>#{t.attendance_id} (inactive)</option>}
                      {sortedPeople.map((p) => <option key={p.attendanceId} value={p.attendanceId}>{p.name} #{p.attendanceId}</option>)}
                    </select>
                  </div>
                ))}
              </div>
            </div>
            <p className="text-xs text-muted-foreground">Departments of people are set in Audit Reports → Dept Wise Performance settings; the primary role can be set on each person.</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
