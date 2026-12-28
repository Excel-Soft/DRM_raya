import { Fragment, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatCardsSkeleton, TableSkeleton, TableRowsSkeleton } from "@/components/skeletons";
import { AlertTriangle, ChevronDown, ChevronRight, Download, Info, Settings } from "lucide-react";
import { PlPersonDialog, type Person as PlPerson } from "./profit-loss-kpi";

type Person = {
  attendanceId: string; name: string; department: string; branch: string | null; joinDate: string | null;
  accounts: number; grossSalary: number; months: number; salary: number; commission: number; vas: number;
  nc?: number; gms?: number; extraDiscountPkr?: number; avgDiscount?: number | null;
  reward?: number; gmPkr?: number; costTotal?: number; broughtIn?: number; difference?: number;
  costHeads?: { group: string; name: string; amount: number }[];
};
type Dept = {
  name: string; officeShareApplies: boolean; vasRevenue: boolean; salesMetrics: boolean; projectDepartments: string[];
  teamSize: number; grossMonthly: number; salaries: number; commission: number; ownExpenses: number; officeShare: number;
  invoiceEarned: number; vasEarned: number; extraDiscount: number; nc: number; avgDiscount: number | null;
  revenue: number; cost: number; net: number; team: Person[]; reward?: number; broughtIn?: number;
};
type Report = {
  range: { start: string; end: string; months: number };
  office?: string | null; offices?: string[];
  adminExpenses: number; notSetExpenses: number; headcount: number; perHeadOfficeShare: number;
  totals: Record<string, number>; departments: Dept[];
  expenseHeads: Array<{ headId: string; code: string; name: string; category: string | null; autoExcluded?: boolean; amount: number; entries: number }>;
};
type SettingsData = {
  departments: string[];
  people: Array<{ attendanceId: string; name: string; accountNames: string; department: string | null }>;
  expenseHeads: Array<{ id: string; code: string; name: string; category: string | null; entries: number }>;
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

function NetCell({ v }: { v: number }) {
  return <span className={v < 0 ? "text-red-600 font-semibold" : "text-emerald-600 font-semibold"}>{fmt(v)}</span>;
}

function downloadCsv(report: Report) {
  const rows: (string | number)[][] = [];
  rows.push([`Dept. Wise Performance ${report.range.start} to ${report.range.end}`]);
  rows.push(["Department", "Team", "Gross / Month", "Salaries", "Commission", "Reward", "Own Expenses", "Office Share", "Extra Disc. Used", "Invoice Earned", "VAS Earned", "Revenue", "Cost", "Net Inflow/Outflow", "Brought In"]);
  for (const d of report.departments) {
    rows.push([d.name, d.teamSize, d.grossMonthly, d.salaries, d.commission, d.reward ?? 0, d.ownExpenses, d.officeShare, d.extraDiscount, d.invoiceEarned, d.vasEarned, d.revenue, d.cost, d.net, d.broughtIn ?? 0]);
  }
  const t = report.totals;
  rows.push(["Total", t.teamSize, t.grossMonthly, t.salaries, t.commission, t.reward ?? 0, t.ownExpenses, t.officeShare, t.extraDiscount, t.invoiceEarned, t.vasEarned, t.revenue, t.cost, t.net, t.broughtIn ?? 0]);
  rows.push([]);
  rows.push(["Department", "Att ID", "Name", "Location", "Gross Salary", "Months", "Salary", "Commission", "Reward", "NC", "Avg Disc", "Extra Disc PKR", "VAS", "Total Cost", "Brought In", "Difference"]);
  for (const d of report.departments) {
    for (const p of d.team) {
      rows.push([d.name, p.attendanceId, p.name, p.branch || "", p.grossSalary, p.months, p.salary, p.commission, p.reward ?? 0, p.nc ?? "", p.avgDiscount ?? "", p.extraDiscountPkr ?? "", p.vas, p.costTotal ?? "", p.broughtIn ?? "", p.difference ?? ""]);
    }
  }
  rows.push([]);
  rows.push(["Department", "Att ID", "Name", "Cost Group", "Expense Head", "Amount"]);
  for (const d of report.departments) {
    for (const p of d.team) for (const h of p.costHeads || []) rows.push([d.name, p.attendanceId, p.name, h.group, h.name, h.amount]);
  }
  const csv = rows.map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = `dept-wise-performance-${report.range.start}-to-${report.range.end}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { toast } = useToast();
  const [q, setQ] = useState("");
  const { data, isLoading } = useQuery<SettingsData>({
    queryKey: ["/api/audit-reports/settings"],
    queryFn: async () => (await apiRequest("GET", "/api/audit-reports/settings")).json(),
    enabled: open,
  });
  const after = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/audit-reports/settings"] });
    queryClient.invalidateQueries({ queryKey: ["/api/audit-reports/dept-wise"] });
  };
  const saveEmp = useMutation({
    mutationFn: async (b: { attendanceId: string; department: string }) => (await apiRequest("PUT", "/api/audit-reports/settings/employee", b)).json(),
    onSuccess: () => { toast({ title: "Department saved" }); after(); },
    onError: (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" }),
  });
  const saveHead = useMutation({
    mutationFn: async (b: { headId: string; category: string }) => (await apiRequest("PUT", "/api/audit-reports/settings/expense-head", b)).json(),
    onSuccess: () => { toast({ title: "Expense head saved" }); after(); },
    onError: (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" }),
  });
  const s = q.trim().toLowerCase();
  const people = (data?.people || []).filter((p) => !s || `${p.attendanceId} ${p.name} ${p.accountNames} ${p.department || ""}`.toLowerCase().includes(s));
  const heads = (data?.expenseHeads || []).filter((h) => !s || `${h.code} ${h.name} ${h.category || ""}`.toLowerCase().includes(s));
  const unassigned = (data?.people || []).filter((p) => !p.department).length;
  const notSet = (data?.expenseHeads || []).filter((h) => !h.category && /^3/.test(h.code || "")).length;

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-4xl max-h-[88vh] flex flex-col">
        <DialogHeader><DialogTitle>Report Settings</DialogTitle></DialogHeader>
        <Input placeholder="Search name, Att ID, head..." value={q} onChange={(e) => setQ(e.target.value)} />
        <Tabs defaultValue="people" className="flex-1 min-h-0 flex flex-col">
          <TabsList>
            <TabsTrigger value="people">Employees {unassigned > 0 && <Badge variant="destructive" className="ml-2">{unassigned} unassigned</Badge>}</TabsTrigger>
            <TabsTrigger value="heads">Expense Heads {notSet > 0 && <Badge variant="destructive" className="ml-2">{notSet} not set</Badge>}</TabsTrigger>
          </TabsList>
          <TabsContent value="people" className="flex-1 min-h-0 overflow-auto">
            <p className="text-xs text-muted-foreground mb-2">One person = all active accounts with the same Attendance ID. Choose the department the person works in.</p>
            <Table>
              <TableHeader><TableRow><TableHead>Att ID</TableHead><TableHead>Name</TableHead><TableHead>Accounts</TableHead><TableHead className="w-[260px]">Department</TableHead></TableRow></TableHeader>
              <TableBody>
                {isLoading ? <TableRowsSkeleton rows={8} cols={4} /> : people.map((p) => (
                  <TableRow key={p.attendanceId}>
                    <TableCell>{p.attendanceId}</TableCell>
                    <TableCell className="font-medium">{p.name}</TableCell>
                    <TableCell className="text-xs text-muted-foreground max-w-[260px] truncate" title={p.accountNames}>{p.accountNames}</TableCell>
                    <TableCell>
                      <Select value={p.department || ""} onValueChange={(v) => saveEmp.mutate({ attendanceId: p.attendanceId, department: v })}>
                        <SelectTrigger className={!p.department ? "border-red-400" : ""}><SelectValue placeholder="Unassigned" /></SelectTrigger>
                        <SelectContent>{(data?.departments || []).map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}</SelectContent>
                      </Select>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TabsContent>
          <TabsContent value="heads" className="flex-1 min-h-0 overflow-auto">
            <p className="text-xs text-muted-foreground mb-2">
              Admin Expense = shared by all departments (Office Expense Share). A department = that department's own cost. Exclude = not in this report (salaries, business development, owner accounts...).
            </p>
            <Table>
              <TableHeader><TableRow><TableHead>Code</TableHead><TableHead>Head</TableHead><TableHead>Entries</TableHead><TableHead className="w-[260px]">Counts as</TableHead></TableRow></TableHeader>
              <TableBody>
                {isLoading ? <TableRowsSkeleton rows={8} cols={4} /> : heads.map((h) => (
                  <TableRow key={h.id}>
                    <TableCell>{h.code}</TableCell>
                    <TableCell className="font-medium">{h.name}</TableCell>
                    <TableCell>{h.entries}</TableCell>
                    <TableCell>
                      <Select value={h.category || ""} onValueChange={(v) => saveHead.mutate({ headId: h.id, category: v })}>
                        <SelectTrigger className={!h.category && /^3/.test(h.code || "") ? "border-red-400" : ""}>
                          <SelectValue placeholder={/^3/.test(h.code || "") ? "Not set" : "Exclude (auto)"} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="ADMIN">Admin Expense (shared)</SelectItem>
                          <SelectItem value="EXCLUDE">Exclude</SelectItem>
                          {(data?.departments || []).map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

export default function DeptWisePerformancePage() {
  const ps = presets();
  const [start, setStart] = useState(ps[0].start);
  const [end, setEnd] = useState(ps[0].end);
  const [applied, setApplied] = useState({ start: ps[0].start, end: ps[0].end });
  const [office, setOffice] = useState("all");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showFormula, setShowFormula] = useState(false);
  const [selAtt, setSelAtt] = useState<string | null>(null);
  // Person detail = the Profit & Loss KPI person for the same dates (one source for both reports).
  const pl = useQuery<{ people: PlPerson[] }>({
    queryKey: ["/api/audit-reports/pl-kpi", applied.start, applied.end],
    enabled: !!selAtt,
    queryFn: async () => (await apiRequest("GET", `/api/audit-reports/pl-kpi?start=${applied.start}&end=${applied.end}`)).json(),
  });
  const selPerson = selAtt ? pl.data?.people.find((x) => x.attendanceId === selAtt) || null : null;

  const { data, isLoading, error } = useQuery<Report>({
    queryKey: ["/api/audit-reports/dept-wise", applied.start, applied.end, office],
    placeholderData: (prev) => prev,
    queryFn: async () => {
      const off = office === "all" ? "" : `&office=${encodeURIComponent(office)}`;
      const res = await apiRequest("GET", `/api/audit-reports/dept-wise?start=${applied.start}&end=${applied.end}${off}`);
      return res.json();
    },
  });

  const unassigned = useMemo(() => data?.departments.find((d) => d.name === "Unassigned")?.teamSize || 0, [data]);
  const t = data?.totals || {};

  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-6 pb-24 space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-wider text-muted-foreground">Audit Reports</p>
          <h1 className="text-2xl font-bold">Dept. Wise Performance</h1>
          <p className="text-sm text-muted-foreground">Cost and earnings of every department for the selected dates.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div><label className="text-xs text-muted-foreground">Start Date</label><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="w-[160px]" /></div>
          <div><label className="text-xs text-muted-foreground">End Date</label><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className="w-[160px]" /></div>
          <div><label className="text-xs text-muted-foreground">Office</label>
            <Select value={office} onValueChange={setOffice}>
              <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Offices</SelectItem>
                {(data?.offices || ["Lahore", "Sialkot", "Gujranwala", "Wazirabad"]).map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <Button onClick={() => setApplied({ start, end })} disabled={!start || !end || start > end}>View</Button>
          <Button variant="outline" onClick={() => data && downloadCsv(data)} disabled={!data}><Download className="w-4 h-4 mr-1" />Excel</Button>
          <Button variant="outline" onClick={() => setSettingsOpen(true)}><Settings className="w-4 h-4 mr-1" />Settings</Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {ps.map((p) => (
          <Button key={p.label} size="sm" variant={applied.start === p.start && applied.end === p.end ? "default" : "outline"}
            onClick={() => { setStart(p.start); setEnd(p.end); setApplied({ start: p.start, end: p.end }); }}>{p.label}</Button>
        ))}
      </div>

      {data && (unassigned > 0 || data.notSetExpenses > 0) && (
        <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-3 text-sm">
          <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5" />
          <div>
            {unassigned > 0 && <div><b>{unassigned}</b> active people have no department (shown under Unassigned, not charged office share).</div>}
            {data.notSetExpenses > 0 && <div><b>{fmt(data.notSetExpenses)}</b> PKR of expenses are on heads not set yet (not counted anywhere).</div>}
            <button className="underline text-amber-700" onClick={() => setSettingsOpen(true)}>Open Settings</button>
          </div>
        </div>
      )}

      {isLoading ? <StatCardsSkeleton count={4} /> : error ? (
        <div className="text-red-600 text-sm">{(error as any)?.message || "Failed to load the report"}</div>
      ) : data && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            { label: "Revenue (Invoice + VAS)", v: t.revenue },
            { label: "Total Cost", v: t.cost },
            { label: "Net Inflow / Outflow", v: t.net, net: true },
            { label: `Admin Expenses (${fmt(data.perHeadOfficeShare)} / head, ${data.headcount} people)`, v: data.adminExpenses },
          ].map((c) => (
            <Card key={c.label}><CardContent className="p-4">
              <p className="text-xs text-muted-foreground">{c.label}</p>
              <p className="text-2xl font-bold mt-1">{c.net ? <NetCell v={c.v || 0} /> : fmt(c.v)}</p>
            </CardContent></Card>
          ))}
        </div>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="text-base">
            Departments {data && <span className="text-sm font-normal text-muted-foreground">· {data.office ? `${data.office} · ` : ""}{data.range.start} to {data.range.end} ({data.range.months} months)</span>}
          </CardTitle>
          <Button size="sm" variant="ghost" onClick={() => setShowFormula((v) => !v)}><Info className="w-4 h-4 mr-1" />How it is calculated</Button>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {showFormula && (
            <div className="mb-4 rounded-md bg-muted p-3 text-xs space-y-1">
              <div><b>Salaries</b> = gross salary × months worked in the dates (from joining date). Gross = basic + all allowances of every account with the same Attendance ID.</div>
              <div><b>Comm. + Reward</b> = commission final pay of the months in the dates + rewards on the salary sheet.</div>
              <div><b>Brought In</b> = what customers paid on the team's GMs (PKR) + the team's paid VAS invoices. Click a person to see the full detail (cost by expense head, accounts sold, targets).</div>
              <div><b>Own Expenses</b> = office expenses on heads set to this department (e.g. Software Subscription → Software Development).</div>
              <div><b>Office Share</b> = Admin expenses ÷ people with a department × team size (Home staff not charged).</div>
              <div><b>Office filter</b> = only that office's people (by branch); expenses by the office they were entered for; Invoice Earned by the invoice maker's branch. Lahore = Raya + Gulberg.</div>
              <div><b>Extra Disc. Used</b> = extra discount (PKR) of the team's approved GMs (Sales / AB).</div>
              <div><b>Invoice Earned</b> = paid invoices for the department's services (Posting: Alibaba Product Posting, D&D: design/web, IT: hosting/domain, Marketing: SEO/SMM, Software: AI, WELC: training).</div>
              <div><b>VAS Earned</b> = paid invoices made by the team (Sales / AB).</div>
              <div><b>Net</b> = Revenue − Salaries − Commission − Own Expenses − Office Share − Extra Disc. Used.</div>
            </div>
          )}
          {isLoading ? <TableSkeleton rows={10} cols={12} /> : data && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Department</TableHead>
                  <TableHead className="text-right">Team</TableHead>
                  <TableHead className="text-right">Gross / Month</TableHead>
                  <TableHead className="text-right">Salaries</TableHead>
                  <TableHead className="text-right" title="Commission + reward">Comm. + Reward</TableHead>
                  <TableHead className="text-right">Own Exp.</TableHead>
                  <TableHead className="text-right">Office Share</TableHead>
                  <TableHead className="text-right">Extra Disc.</TableHead>
                  <TableHead className="text-right">Invoice Earned</TableHead>
                  <TableHead className="text-right">VAS Earned</TableHead>
                  <TableHead className="text-right">Net</TableHead>
                  <TableHead className="text-right" title="What customers paid on the team's GMs + their paid VAS invoices">Brought In</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.departments.map((d) => (
                  <Fragment key={d.name}>
                    <TableRow className="cursor-pointer hover:bg-muted/50" onClick={() => setOpen((o) => ({ ...o, [d.name]: !o[d.name] }))}>
                      <TableCell className="font-semibold whitespace-nowrap">
                        {open[d.name] ? <ChevronDown className="inline w-4 h-4 mr-1" /> : <ChevronRight className="inline w-4 h-4 mr-1" />}
                        {d.name}
                      </TableCell>
                      <TableCell className="text-right">{d.teamSize}</TableCell>
                      <TableCell className="text-right">{fmt(d.grossMonthly)}</TableCell>
                      <TableCell className="text-right">{fmt(d.salaries)}</TableCell>
                      <TableCell className="text-right">{fmt(d.commission + (d.reward || 0))}</TableCell>
                      <TableCell className="text-right">{fmt(d.ownExpenses)}</TableCell>
                      <TableCell className="text-right">{d.officeShareApplies ? fmt(d.officeShare) : "—"}</TableCell>
                      <TableCell className="text-right">{d.salesMetrics ? fmt(d.extraDiscount) : "—"}</TableCell>
                      <TableCell className="text-right">{d.projectDepartments.length ? fmt(d.invoiceEarned) : "—"}</TableCell>
                      <TableCell className="text-right">{d.vasRevenue ? fmt(d.vasEarned) : "—"}</TableCell>
                      <TableCell className="text-right"><NetCell v={d.net} /></TableCell>
                      <TableCell className="text-right">{d.broughtIn ? fmt(d.broughtIn) : "—"}</TableCell>
                    </TableRow>
                    {open[d.name] && (
                      <TableRow>
                        <TableCell colSpan={12} className="bg-muted/30 p-3">
                          {d.salesMetrics && (
                            <div className="text-xs mb-2 flex gap-4">
                              <span>NC Ach.: <b>{d.nc}</b></span>
                              <span>Avg. Discount: <b>{pct(d.avgDiscount)}</b></span>
                            </div>
                          )}
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>Att ID</TableHead><TableHead>Name</TableHead><TableHead>Location</TableHead>
                                <TableHead className="text-right">Gross Salary</TableHead><TableHead className="text-right">Months</TableHead>
                                <TableHead className="text-right">Salary</TableHead><TableHead className="text-right">Commission</TableHead>
                                {d.salesMetrics && <><TableHead className="text-right">NC</TableHead><TableHead className="text-right">Avg Disc.</TableHead><TableHead className="text-right">Extra Disc. PKR</TableHead></>}
                                <TableHead className="text-right">VAS</TableHead>
                                <TableHead className="text-right">Total Cost</TableHead><TableHead className="text-right">Brought In</TableHead>
                                <TableHead className="text-right">Difference</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {d.team.map((p) => (
                                <TableRow key={p.attendanceId} className="cursor-pointer hover:bg-muted/60" title="Open details" onClick={() => setSelAtt(p.attendanceId)}>
                                  <TableCell>{p.attendanceId}</TableCell>
                                  <TableCell className="font-medium">{p.name}{p.accounts > 1 && <span className="text-xs text-muted-foreground"> ({p.accounts} accounts)</span>}</TableCell>
                                  <TableCell>{p.branch || "—"}</TableCell>
                                  <TableCell className="text-right">{fmt(p.grossSalary)}</TableCell>
                                  <TableCell className="text-right">{p.months}</TableCell>
                                  <TableCell className="text-right">{fmt(p.salary)}</TableCell>
                                  <TableCell className="text-right">{fmt(p.commission + (p.reward || 0))}</TableCell>
                                  {d.salesMetrics && <><TableCell className="text-right">{p.nc}</TableCell><TableCell className="text-right">{pct(p.avgDiscount)}</TableCell><TableCell className="text-right">{fmt(p.extraDiscountPkr)}</TableCell></>}
                                  <TableCell className="text-right">{fmt(p.vas)}</TableCell>
                                  <TableCell className="text-right">{fmt(p.costTotal)}</TableCell>
                                  <TableCell className="text-right">{p.broughtIn ? fmt(p.broughtIn) : "—"}</TableCell>
                                  <TableCell className="text-right">{p.broughtIn ? <NetCell v={p.difference || 0} /> : "—"}</TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                ))}
                <TableRow className="bg-muted font-bold">
                  <TableCell>Total</TableCell>
                  <TableCell className="text-right">{t.teamSize}</TableCell>
                  <TableCell className="text-right">{fmt(t.grossMonthly)}</TableCell>
                  <TableCell className="text-right">{fmt(t.salaries)}</TableCell>
                  <TableCell className="text-right">{fmt((t.commission || 0) + (t.reward || 0))}</TableCell>
                  <TableCell className="text-right">{fmt(t.ownExpenses)}</TableCell>
                  <TableCell className="text-right">{fmt(t.officeShare)}</TableCell>
                  <TableCell className="text-right">{fmt(t.extraDiscount)}</TableCell>
                  <TableCell className="text-right">{fmt(t.invoiceEarned)}</TableCell>
                  <TableCell className="text-right">{fmt(t.vasEarned)}</TableCell>
                  <TableCell className="text-right"><NetCell v={t.net || 0} /></TableCell>
                  <TableCell className="text-right">{fmt(t.broughtIn)}</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      {selAtt && !selPerson && (
        <Dialog open onOpenChange={(o) => !o && setSelAtt(null)}>
          <DialogContent className="w-[96vw] max-w-[1400px]">
            <DialogHeader><DialogTitle>Loading person detail…</DialogTitle></DialogHeader>
            {pl.isError ? <p className="text-sm text-red-600">Could not load the detail.</p>
              : pl.data ? <p className="text-sm text-muted-foreground">This person is not in the Profit &amp; Loss KPI report for these dates.</p>
              : <StatCardsSkeleton count={4} />}
          </DialogContent>
        </Dialog>
      )}
      <PlPersonDialog selected={selPerson} onClose={() => setSelAtt(null)} />
    </div>
  );
}
