import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatCardsSkeleton, TableRowsSkeleton } from "@/components/skeletons";
import { ArrowUpDown, Download, Info } from "lucide-react";

const DEPARTMENT = "Customer Service - AB";

type Person = {
  attendanceId: string; name: string; department: string; location: string;
  grossSalary: number; months: number; salary: number; commission: number; vas: number;
  extraDiscountPkr: number; avgDiscount: number | null;
};
type Report = {
  range: { start: string; end: string; months: number };
  combineAdmin: number; headcount: number; perHeadShare: number;
  people: Person[];
  totals: {
    people: number; grossSalary: number; salary: number; commission: number;
    expensesShare: number; extraDiscountPkr: number; vas: number; avgDiscount: number | null;
  };
};

const fmt = (n: number | null | undefined) => (n == null ? "—" : Math.round(Number(n)).toLocaleString("en-US"));
const pct = (n: number | null | undefined) => (n == null ? "—" : `${(Number(n) * 100).toFixed(1)}%`);
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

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

type SortKey = "attendanceId" | "name" | "grossSalary" | "salary" | "commission" | "vas";

function summary(t: Report["totals"]) {
  const net = t.vas - t.extraDiscountPkr - t.expensesShare - t.commission - t.salary;
  return { net };
}

function downloadCsv(r: Report, rows: Person[]) {
  const t = r.totals;
  const out: (string | number)[][] = [];
  out.push([`AB - Service Dept. ${r.range.start} to ${r.range.end} (${r.range.months} months)`]);
  out.push(["Att ID", "Name", "Department", "Gross Salary", "Location", `Salary ${r.range.months} Months`, "Commission", "VAS"]);
  for (const p of rows) out.push([p.attendanceId, p.name, p.department, p.grossSalary, p.location, p.salary, p.commission, p.vas]);
  out.push(["", "Total", "", t.grossSalary, "", t.salary, t.commission, t.vas]);
  out.push([]);
  out.push(["Total Salaries Paid", t.salary]);
  out.push(["Total Commission Paid", t.commission]);
  out.push(["Office Expense Share", t.expensesShare]);
  out.push(["Extra Discount Used", t.extraDiscountPkr, t.avgDiscount == null ? "" : `${(t.avgDiscount * 100).toFixed(1)}% Avg.`]);
  out.push(["VAS Earned", t.vas]);
  out.push(["Net Inflow/Outflow", Math.round(summary(t).net)]);
  out.push(["Team Size", `${t.people} Members`]);
  const csv = out.map((x) => x.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = `ab-service-dept-${r.range.start}-to-${r.range.end}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

export default function AbServiceDeptReportPage() {
  const ps = presets();
  const def = ps.find((p) => p.label === "Jan–Jun")!;
  const [start, setStart] = useState(def.start);
  const [end, setEnd] = useState(def.end);
  const [applied, setApplied] = useState({ start: def.start, end: def.end });
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "attendanceId", dir: 1 });
  const [showFormula, setShowFormula] = useState(false);

  const { data, isLoading, error } = useQuery<Report>({
    queryKey: ["/api/audit-reports/sales-dept", applied.start, applied.end, DEPARTMENT],
    queryFn: async () => {
      const q = new URLSearchParams({ start: applied.start, end: applied.end, department: DEPARTMENT });
      return (await apiRequest("GET", `/api/audit-reports/sales-dept?${q.toString()}`)).json();
    },
  });

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = (data?.people || []).filter((p) => !q || p.name?.toLowerCase().includes(q) || p.attendanceId.includes(q) || p.location?.toLowerCase().includes(q));
    const { key, dir } = sort;
    return [...list].sort((a, b) => {
      if (key === "attendanceId") return (Number(a.attendanceId) - Number(b.attendanceId) || a.attendanceId.localeCompare(b.attendanceId)) * dir;
      if (key === "name") return String(a.name || "").localeCompare(String(b.name || "")) * dir;
      return ((Number(a[key]) || 0) - (Number(b[key]) || 0)) * dir;
    });
  }, [data, search, sort]);

  // Totals of the rows shown (search applied); the department summary stays on all people.
  const shown = useMemo(() => ({
    grossSalary: rows.reduce((s, p) => s + p.grossSalary, 0),
    salary: rows.reduce((s, p) => s + p.salary, 0),
    commission: rows.reduce((s, p) => s + p.commission, 0),
    vas: rows.reduce((s, p) => s + p.vas, 0),
  }), [rows]);

  const H = ({ k, children, right = true }: { k: SortKey; children: React.ReactNode; right?: boolean }) => (
    <TableHead className={right ? "text-right" : ""}>
      <button className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? (s.dir === 1 ? -1 : 1) : (k === "attendanceId" || k === "name" ? 1 : -1) }))}>
        {children}<ArrowUpDown className="w-3 h-3 opacity-50" />
      </button>
    </TableHead>
  );

  const t = data?.totals;
  const months = data?.range.months || 0;
  const net = t ? summary(t).net : 0;

  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-6 pb-24 space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-wider text-muted-foreground">Audit Reports</p>
          <h1 className="text-2xl font-bold">AB - Service Dept. Report</h1>
          <p className="text-sm text-muted-foreground">Cost, VAS earned and net inflow / outflow of the AB customer service team for the selected dates.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div><label className="text-xs text-muted-foreground">Start Date</label><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="w-[160px]" /></div>
          <div><label className="text-xs text-muted-foreground">End Date</label><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className="w-[160px]" /></div>
          <Button onClick={() => setApplied({ start, end })} disabled={!start || !end || start > end}>View</Button>
          <Button variant="outline" onClick={() => data && downloadCsv(data, rows)} disabled={!data}><Download className="w-4 h-4 mr-1" />Excel</Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {ps.map((p) => (
          <Button key={p.label} size="sm" variant={applied.start === p.start && applied.end === p.end ? "default" : "outline"}
            onClick={() => { setStart(p.start); setEnd(p.end); setApplied({ start: p.start, end: p.end }); }}>{p.label}</Button>
        ))}
      </div>

      {isLoading ? <StatCardsSkeleton count={4} /> : error ? (
        <div className="text-red-600 text-sm">{(error as any)?.message || "Failed to load the report"}</div>
      ) : data && t && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Card className="lg:col-span-2">
            <CardContent className="p-0">
              <Table>
                <TableBody>
                  {[
                    { label: "Total Salaries Paid", v: fmt(t.salary) },
                    { label: "Total Commission Paid", v: fmt(t.commission) },
                    { label: "Office Expense Share", v: fmt(t.expensesShare), note: `${fmt(data.perHeadShare)} × ${t.people}` },
                    { label: "Extra Discount Used", v: fmt(t.extraDiscountPkr), note: t.avgDiscount != null ? `${pct(t.avgDiscount)} Avg.` : "" },
                    { label: "VAS Earned", v: fmt(t.vas) },
                  ].map((r) => (
                    <TableRow key={r.label}>
                      <TableCell>{r.label}</TableCell>
                      <TableCell className="text-right font-semibold">{r.v}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{r.note || ""}</TableCell>
                    </TableRow>
                  ))}
                  <TableRow className="font-bold border-t-2">
                    <TableCell>Net Inflow/Outflow</TableCell>
                    <TableCell className={`text-right ${net < 0 ? "text-red-600" : "text-emerald-600"}`}>{fmt(net)}</TableCell>
                    <TableCell />
                  </TableRow>
                </TableBody>
              </Table>
            </CardContent>
          </Card>
          <div className="grid grid-cols-2 lg:grid-cols-1 gap-4">
            <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Team Size</p><p className="text-2xl font-bold mt-1">{t.people} Members</p></CardContent></Card>
            <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Gross Salary / Month</p><p className="text-2xl font-bold mt-1">{fmt(t.grossSalary)}</p></CardContent></Card>
          </div>
        </div>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2 flex-wrap">
          <CardTitle className="text-base">
            Team {data && <span className="text-sm font-normal text-muted-foreground">· {data.range.start} to {data.range.end} ({months} months)</span>}
          </CardTitle>
          <div className="flex items-center gap-2">
            <Input placeholder="Search name, att ID or location" value={search} onChange={(e) => setSearch(e.target.value)} className="w-[240px]" />
            <Button size="sm" variant="ghost" onClick={() => setShowFormula((v) => !v)}><Info className="w-4 h-4 mr-1" />How it is calculated</Button>
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {showFormula && data && (
            <div className="mb-4 rounded-md bg-muted p-3 text-xs space-y-1">
              <div><b>Team</b> = people whose department is "{DEPARTMENT}" (Dept Wise Performance → Settings).</div>
              <div><b>Salary</b> = Gross Salary × months in the dates (from the joining date if the person joined later).</div>
              <div><b>Commission</b> = commission paid for the months in the dates.</div>
              <div><b>Office Expense Share</b> = "Combine Admin Exp." of the Administrative Expenses Split ({fmt(data.combineAdmin)}) ÷ headcount ({data.headcount}) × team size.</div>
              <div><b>Extra Discount Used</b> = extra discount (PKR) on the team's GMs in the dates; Avg. = (Alibaba + extra discount $) ÷ package price $.</div>
              <div><b>VAS Earned</b> = the team's own paid invoices in the dates (PKR).</div>
              <div><b>Net Inflow/Outflow</b> = VAS Earned − Extra Discount Used − Office Expense Share − Commission − Salaries.</div>
            </div>
          )}
          <Table>
            <TableHeader>
              <TableRow>
                <H k="attendanceId" right={false}>Att ID</H>
                <H k="name" right={false}>Name</H>
                <TableHead>Department</TableHead>
                <H k="grossSalary">Gross Salary</H>
                <TableHead>Location</TableHead>
                <H k="salary">Salary {months ? `${months} Months` : ""}</H>
                <H k="commission">Commission</H>
                <H k="vas">VAS</H>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? <TableRowsSkeleton rows={10} cols={8} /> : rows.length === 0 ? (
                <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground py-8">No people found</TableCell></TableRow>
              ) : rows.map((p) => (
                <TableRow key={p.attendanceId} className="text-sm">
                  <TableCell>{p.attendanceId}</TableCell>
                  <TableCell className="whitespace-nowrap">{p.name}</TableCell>
                  <TableCell className="whitespace-nowrap">{p.department}</TableCell>
                  <TableCell className="text-right">{fmt(p.grossSalary)}</TableCell>
                  <TableCell>{p.location}</TableCell>
                  <TableCell className="text-right">{fmt(p.salary)}</TableCell>
                  <TableCell className="text-right">{fmt(p.commission)}</TableCell>
                  <TableCell className="text-right">{fmt(p.vas)}</TableCell>
                </TableRow>
              ))}
              {rows.length > 0 && (
                <TableRow className="font-bold border-t-2">
                  <TableCell colSpan={3}>Total{search.trim() ? " (shown)" : ""}</TableCell>
                  <TableCell className="text-right">{fmt(shown.grossSalary)}</TableCell>
                  <TableCell />
                  <TableCell className="text-right">{fmt(shown.salary)}</TableCell>
                  <TableCell className="text-right">{fmt(shown.commission)}</TableCell>
                  <TableCell className="text-right">{fmt(shown.vas)}</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
