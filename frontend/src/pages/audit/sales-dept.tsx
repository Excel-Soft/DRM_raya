import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatCardsSkeleton, TableRowsSkeleton } from "@/components/skeletons";
import { ArrowUpDown, Download, Info, Trophy } from "lucide-react";

type Person = {
  attendanceId: string; name: string; department: string; location: string; joinDate: string | null;
  grossSalary: number; months: number; salary: number; commission: number; nc: number; gms: number;
  avgDiscount: number | null; expensesShare: number; extraDiscountPkr: number; perHeadCost: number; vas: number;
};
type Report = {
  range: { start: string; end: string; months: number };
  department: string; salesDepartments: string[];
  combineAdmin: number; headcount: number; perHeadShare: number;
  people: Person[];
  totals: {
    people: number; grossSalary: number; salary: number; commission: number; nc: number;
    expensesShare: number; extraDiscountPkr: number; perHeadCost: number; vas: number; avgDiscount: number | null;
  };
  top3: Array<{ name: string; attendanceId: string; nc: number; avgDiscount: number | null }>;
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

type SortKey = keyof Pick<Person, "attendanceId" | "name" | "grossSalary" | "salary" | "commission" | "nc" | "avgDiscount" | "extraDiscountPkr" | "perHeadCost" | "vas">;

function downloadCsv(r: Report, rows: Person[]) {
  const out: (string | number)[][] = [];
  out.push([`${r.department} ${r.range.start} to ${r.range.end} (${r.range.months} months)`]);
  out.push(["Att ID", "Name", "Department", "Gross Salary", "Location", `Salary ${r.range.months} Months`, "Commission", "NC Ach.", "Avg. Extra Disc", "Expenses Share", "Extra Disc Used PKR", "Per Head Cost", "VAS"]);
  for (const p of rows) {
    out.push([p.attendanceId, p.name, p.department, p.grossSalary, p.location, p.salary, p.commission, p.nc, p.avgDiscount == null ? "" : p.avgDiscount, p.expensesShare, p.extraDiscountPkr, p.perHeadCost, p.vas]);
  }
  const t = r.totals;
  out.push(["", "Total", "", t.grossSalary, "", t.salary, t.commission, t.nc, t.avgDiscount ?? "", t.expensesShare, t.extraDiscountPkr, t.perHeadCost, t.vas]);
  out.push([]);
  out.push(["Total Salaries Paid", t.salary]);
  out.push(["Total Commission Paid", t.commission]);
  out.push(["Office Expense Share", t.expensesShare]);
  out.push(["Extra Disc used", t.extraDiscountPkr]);
  out.push(["VAS Earned", t.vas]);
  out.push([]);
  out.push(["Top 3 sales Person", "NC Ach", "Extra Discount Given"]);
  for (const p of r.top3) out.push([p.name, p.nc, p.avgDiscount ?? ""]);
  const csv = out.map((x) => x.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = `${r.department.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${r.range.start}-to-${r.range.end}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

export default function SalesDeptReportPage() {
  const ps = presets();
  const def = ps.find((p) => p.label === "Jan–Jun")!;
  const [start, setStart] = useState(def.start);
  const [end, setEnd] = useState(def.end);
  const [applied, setApplied] = useState({ start: def.start, end: def.end });
  const [department, setDepartment] = useState("Sales Dept.");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "attendanceId", dir: 1 });
  const [showFormula, setShowFormula] = useState(false);

  const { data, isLoading, error } = useQuery<Report>({
    queryKey: ["/api/audit-reports/sales-dept", applied.start, applied.end, department],
    queryFn: async () => {
      const q = new URLSearchParams({ start: applied.start, end: applied.end, department });
      return (await apiRequest("GET", `/api/audit-reports/sales-dept?${q.toString()}`)).json();
    },
  });

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = (data?.people || []).filter((p) => !q || p.name?.toLowerCase().includes(q) || p.attendanceId.includes(q) || p.location?.toLowerCase().includes(q));
    const { key, dir } = sort;
    return [...list].sort((a, b) => {
      const av = a[key] as any;
      const bv = b[key] as any;
      if (key === "attendanceId") return (Number(av) - Number(bv) || String(av).localeCompare(String(bv))) * dir;
      if (key === "name") return String(av || "").localeCompare(String(bv || "")) * dir;
      return ((Number(av) || 0) - (Number(bv) || 0)) * dir;
    });
  }, [data, search, sort]);

  const H = ({ k, children, right = true }: { k: SortKey; children: React.ReactNode; right?: boolean }) => (
    <TableHead className={right ? "text-right" : ""}>
      <button className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? (s.dir === 1 ? -1 : 1) : (k === "attendanceId" || k === "name" ? 1 : -1) }))}>
        {children}<ArrowUpDown className="w-3 h-3 opacity-50" />
      </button>
    </TableHead>
  );

  const t = data?.totals;
  const months = data?.range.months || 0;

  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-6 pb-24 space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-wider text-muted-foreground">Audit Reports</p>
          <h1 className="text-2xl font-bold">Sales Dept. Report</h1>
          <p className="text-sm text-muted-foreground">Cost and results of every sales person for the selected dates.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label className="text-xs text-muted-foreground">Department</label>
            <Select value={department} onValueChange={setDepartment}>
              <SelectTrigger className="w-[210px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                {(data?.salesDepartments?.length ? data.salesDepartments : ["Sales Dept."]).map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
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

      {isLoading ? <StatCardsSkeleton count={5} /> : error ? (
        <div className="text-red-600 text-sm">{(error as any)?.message || "Failed to load the report"}</div>
      ) : data && t && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          {[
            { label: "Total Salaries Paid", v: fmt(t.salary) },
            { label: "Total Commission Paid", v: fmt(t.commission) },
            { label: "Office Expense Share", v: fmt(t.expensesShare) },
            { label: "Extra Disc Used", v: fmt(t.extraDiscountPkr) },
            { label: "VAS Earned", v: fmt(t.vas) },
          ].map((c) => (
            <Card key={c.label}><CardContent className="p-4"><p className="text-xs text-muted-foreground">{c.label}</p><p className="text-2xl font-bold mt-1">{c.v}</p></CardContent></Card>
          ))}
        </div>
      )}

      {data && data.top3.length > 0 && (
        <Card>
          <CardHeader className="py-3"><CardTitle className="text-sm flex items-center gap-2"><Trophy className="w-4 h-4 text-amber-500" />Top 3 Sales Persons (by NC)</CardTitle></CardHeader>
          <CardContent className="pt-0">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {data.top3.map((p, i) => (
                <div key={p.attendanceId} className="rounded-md border p-3">
                  <div className="text-xs text-muted-foreground">#{i + 1} · Att {p.attendanceId}</div>
                  <div className="font-semibold">{p.name}</div>
                  <div className="text-sm">NC Ach: <b>{p.nc}</b> · Avg Extra Disc: <b>{pct(p.avgDiscount)}</b></div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2 flex-wrap">
          <CardTitle className="text-base">
            {data?.department || department} {data && <span className="text-sm font-normal text-muted-foreground">· {data.range.start} to {data.range.end} ({months} months) · {data.people.length} people</span>}
          </CardTitle>
          <div className="flex items-center gap-2">
            <Input placeholder="Search name, att ID or location" value={search} onChange={(e) => setSearch(e.target.value)} className="w-[240px]" />
            <Button size="sm" variant="ghost" onClick={() => setShowFormula((v) => !v)}><Info className="w-4 h-4 mr-1" />How it is calculated</Button>
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {showFormula && data && (
            <div className="mb-4 rounded-md bg-muted p-3 text-xs space-y-1">
              <div><b>Salary</b> = Gross Salary × months in the dates (from the joining date if the person joined later).</div>
              <div><b>Commission</b> = commission paid for the months in the dates.</div>
              <div><b>NC Ach.</b> = new GMs (Approved / Completed) created in the dates. <b>Avg. Extra Disc</b> = (Alibaba + extra discount $) ÷ package price $ of all the person's GMs.</div>
              <div><b>Expenses Share</b> = "Combine Admin Exp." of the Administrative Expenses Split ({fmt(data.combineAdmin)}) ÷ headcount ({data.headcount}) = {fmt(data.perHeadShare)} per person.</div>
              <div><b>Extra Disc Used PKR</b> = extra discount (PKR) on the person's GMs in the dates.</div>
              <div><b>Per Head Cost</b> = Salary + Commission + Expenses Share + Extra Disc Used.</div>
              <div><b>VAS</b> = the person's own paid invoices in the dates (PKR).</div>
            </div>
          )}
          <Table>
            <TableHeader>
              <TableRow>
                <H k="attendanceId" right={false}>Att ID</H>
                <H k="name" right={false}>Name</H>
                <TableHead>Location</TableHead>
                <H k="grossSalary">Gross Salary</H>
                <H k="salary">Salary {months ? `${months} Months` : ""}</H>
                <H k="commission">Commission</H>
                <H k="nc">NC Ach.</H>
                <H k="avgDiscount">Avg. Extra Disc</H>
                <TableHead className="text-right bg-yellow-100 dark:bg-yellow-900/30">Expenses Share</TableHead>
                <H k="extraDiscountPkr">Extra Disc Used PKR</H>
                <H k="perHeadCost">Per Head Cost</H>
                <H k="vas">VAS</H>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? <TableRowsSkeleton rows={10} cols={12} /> : rows.length === 0 ? (
                <TableRow><TableCell colSpan={12} className="text-center text-muted-foreground py-8">No people found</TableCell></TableRow>
              ) : rows.map((p) => (
                <TableRow key={p.attendanceId} className="text-sm">
                  <TableCell>{p.attendanceId}</TableCell>
                  <TableCell className="whitespace-nowrap">{p.name}</TableCell>
                  <TableCell>{p.location}</TableCell>
                  <TableCell className="text-right">{fmt(p.grossSalary)}</TableCell>
                  <TableCell className="text-right">{fmt(p.salary)}</TableCell>
                  <TableCell className="text-right">{fmt(p.commission)}</TableCell>
                  <TableCell className="text-right">{p.nc}</TableCell>
                  <TableCell className="text-right">{pct(p.avgDiscount)}</TableCell>
                  <TableCell className="text-right bg-yellow-50 dark:bg-yellow-900/20">{fmt(p.expensesShare)}</TableCell>
                  <TableCell className="text-right">{fmt(p.extraDiscountPkr)}</TableCell>
                  <TableCell className="text-right font-semibold">{fmt(p.perHeadCost)}</TableCell>
                  <TableCell className="text-right">{fmt(p.vas)}</TableCell>
                </TableRow>
              ))}
              {data && t && rows.length > 0 && (
                <TableRow className="font-bold border-t-2">
                  <TableCell colSpan={3}>Total</TableCell>
                  <TableCell className="text-right">{fmt(t.grossSalary)}</TableCell>
                  <TableCell className="text-right">{fmt(t.salary)}</TableCell>
                  <TableCell className="text-right">{fmt(t.commission)}</TableCell>
                  <TableCell className="text-right">{t.nc}</TableCell>
                  <TableCell className="text-right">{pct(t.avgDiscount)}</TableCell>
                  <TableCell className="text-right">{fmt(t.expensesShare)}</TableCell>
                  <TableCell className="text-right">{fmt(t.extraDiscountPkr)}</TableCell>
                  <TableCell className="text-right">{fmt(t.perHeadCost)}</TableCell>
                  <TableCell className="text-right">{fmt(t.vas)}</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
