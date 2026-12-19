import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatCardsSkeleton, TableRowsSkeleton } from "@/components/skeletons";
import { ArrowUpDown, Download, Info } from "lucide-react";

export type DeptStaffReportProps = {
  department: string;
  title: string;
  subtitle: string;
  fileName: string;
  ownExpenseLabel?: string;
};

type Person = {
  attendanceId: string; name: string; department: string; location: string;
  grossSalary: number; months: number; salary: number; commission: number;
};
type Report = {
  range: { start: string; end: string; months: number };
  combineAdmin: number; headcount: number; perHeadShare: number;
  officeShareApplies: boolean; ownExpenses: number; invoiceEarned: number;
  people: Person[];
  totals: { people: number; grossSalary: number; salary: number; commission: number; expensesShare: number };
};

const fmt = (n: number | null | undefined) => (n == null ? "—" : Math.round(Number(n)).toLocaleString("en-US"));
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

type SortKey = "attendanceId" | "name" | "grossSalary" | "salary";

function lines(r: Report, ownExpenseLabel: string) {
  const t = r.totals;
  const net = r.invoiceEarned - t.salary - t.commission - r.ownExpenses - t.expensesShare;
  return [
    { label: "Total Salaries Paid", v: t.salary },
    { label: "Total Commission Paid", v: t.commission },
    { label: ownExpenseLabel, v: r.ownExpenses },
    { label: "Office Expense Share", v: t.expensesShare },
    { label: `Invoice Earned (${r.range.start} to ${r.range.end})`, v: r.invoiceEarned },
    { label: "Net Inflow/Outflow", v: net, net: true },
  ];
}

function downloadCsv(r: Report, rows: Person[], p: DeptStaffReportProps & { ownExpenseLabel: string }) {
  const out: (string | number)[][] = [];
  out.push([`${p.title} ${r.range.start} to ${r.range.end} (${r.range.months} months)`]);
  out.push(["Att ID", "Name", "Department", "Gross Salary", "Location", `Salary ${r.range.months} Months`]);
  for (const x of rows) out.push([x.attendanceId, x.name, x.department, x.grossSalary, x.location, x.salary]);
  out.push(["", "Total", "", r.totals.grossSalary, "", r.totals.salary]);
  out.push([]);
  for (const l of lines(r, p.ownExpenseLabel)) out.push([l.label, Math.round(l.v)]);
  out.push(["Team Size", `${r.totals.people} Members`]);
  const csv = out.map((x) => x.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = `${p.fileName}-${r.range.start}-to-${r.range.end}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

export function DeptStaffReport(props: DeptStaffReportProps) {
  const DEPARTMENT = props.department;
  const ownExpenseLabel = props.ownExpenseLabel || "Software Subscription Buy";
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

  const shown = useMemo(() => ({
    grossSalary: rows.reduce((s, p) => s + p.grossSalary, 0),
    salary: rows.reduce((s, p) => s + p.salary, 0),
    commission: rows.reduce((s, p) => s + (Number(p.commission) || 0), 0),
  }), [rows]);
  const hasComm = (data?.totals.commission || 0) > 0;

  const H = ({ k, children, right = true }: { k: SortKey; children: React.ReactNode; right?: boolean }) => (
    <TableHead className={right ? "text-right" : ""}>
      <button className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? (s.dir === 1 ? -1 : 1) : (k === "attendanceId" || k === "name" ? 1 : -1) }))}>
        {children}<ArrowUpDown className="w-3 h-3 opacity-50" />
      </button>
    </TableHead>
  );

  const months = data?.range.months || 0;

  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-6 pb-24 space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-wider text-muted-foreground">Audit Reports</p>
          <h1 className="text-2xl font-bold">{props.title}</h1>
          <p className="text-sm text-muted-foreground">{props.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div><label className="text-xs text-muted-foreground">Start Date</label><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="w-[160px]" /></div>
          <div><label className="text-xs text-muted-foreground">End Date</label><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className="w-[160px]" /></div>
          <Button onClick={() => setApplied({ start, end })} disabled={!start || !end || start > end}>View</Button>
          <Button variant="outline" onClick={() => data && downloadCsv(data, rows, { ...props, ownExpenseLabel })} disabled={!data}><Download className="w-4 h-4 mr-1" />Excel</Button>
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
      ) : data && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Card className="lg:col-span-2">
            <CardContent className="p-0">
              <Table>
                <TableBody>
                  {lines(data, ownExpenseLabel).map((l) => (
                    <TableRow key={l.label} className={l.net ? "font-bold border-t-2" : ""}>
                      <TableCell>{l.label}</TableCell>
                      <TableCell className={`text-right ${l.net ? (l.v < 0 ? "text-red-600" : "text-emerald-600") : "font-semibold"}`}>{fmt(l.v)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
          <div className="grid grid-cols-2 lg:grid-cols-1 gap-4">
            <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Team Size</p><p className="text-2xl font-bold mt-1">{data.totals.people} Members</p></CardContent></Card>
            <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Gross Salary / Month</p><p className="text-2xl font-bold mt-1">{fmt(data.totals.grossSalary)}</p></CardContent></Card>
          </div>
        </div>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2 flex-wrap">
          <CardTitle className="text-base">
            Staff {data && <span className="text-sm font-normal text-muted-foreground">· {data.range.start} to {data.range.end} ({months} months)</span>}
          </CardTitle>
          <div className="flex items-center gap-2">
            <Input placeholder="Search name, att ID or location" value={search} onChange={(e) => setSearch(e.target.value)} className="w-[240px]" />
            <Button size="sm" variant="ghost" onClick={() => setShowFormula((v) => !v)}><Info className="w-4 h-4 mr-1" />How it is calculated</Button>
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {showFormula && (
            <div className="mb-4 rounded-md bg-muted p-3 text-xs space-y-1">
              <div><b>Staff</b> = people whose department is "{DEPARTMENT}" (Dept Wise Performance → Settings). People without an attendance ID in DRM are not listed.</div>
              <div><b>Salary</b> = Gross Salary × months in the dates (from the joining date if the person joined later).</div>
              <div><b>{ownExpenseLabel}</b> = office expenses on heads assigned to the {DEPARTMENT} department (Dept Wise Performance → Settings → expense heads).</div>
              {data?.officeShareApplies === false ? (
                <div><b>Office Expense Share</b> = 0: the {DEPARTMENT} department is not charged office share.</div>
              ) : (
                <div><b>Office Expense Share</b> = Combine Admin Exp. ({fmt(data?.combineAdmin)}) ÷ company headcount ({data?.headcount ?? "—"}) = {fmt(data?.perHeadShare)} per person × team size.</div>
              )}
              <div><b>Net Inflow/Outflow</b> = Invoice Earned − Salaries − Commission − {ownExpenseLabel} − Office Expense Share.</div>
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
                {hasComm && <TableHead className="text-right">Commission</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? <TableRowsSkeleton rows={10} cols={6} /> : rows.length === 0 ? (
                <TableRow><TableCell colSpan={hasComm ? 7 : 6} className="text-center text-muted-foreground py-8">No staff found</TableCell></TableRow>
              ) : rows.map((p) => (
                <TableRow key={p.attendanceId} className="text-sm">
                  <TableCell>{p.attendanceId}</TableCell>
                  <TableCell className="whitespace-nowrap">{p.name}</TableCell>
                  <TableCell>{p.department}</TableCell>
                  <TableCell className="text-right">{fmt(p.grossSalary)}</TableCell>
                  <TableCell>{p.location}</TableCell>
                  <TableCell className="text-right">{fmt(p.salary)}</TableCell>
                  {hasComm && <TableCell className="text-right">{fmt(p.commission)}</TableCell>}
                </TableRow>
              ))}
              {rows.length > 0 && (
                <TableRow className="font-bold border-t-2">
                  <TableCell colSpan={3}>Total{search.trim() ? " (shown)" : ""}</TableCell>
                  <TableCell className="text-right">{fmt(shown.grossSalary)}</TableCell>
                  <TableCell />
                  <TableCell className="text-right">{fmt(shown.salary)}</TableCell>
                  {hasComm && <TableCell className="text-right">{fmt(shown.commission)}</TableCell>}
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
