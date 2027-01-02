import { Fragment, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatCardsSkeleton, TableRowsSkeleton } from "@/components/skeletons";
import { AlertTriangle, ChevronDown, ChevronRight, Download, Pencil, Check, X } from "lucide-react";

type Person = {
  attendanceId: string; name: string; department: string; departmentOverride?: boolean; location: string;
  locationFromBranch: boolean; branch: string | null; grossSalary: number;
};
type DeptRow = { department: string; employees: number; grossSalary: number; team: Person[] };
type LocRow = { location: string; employees: number; grossSalary: number; departments: DeptRow[] };
type Report = {
  locations: LocRow[];
  departments: Array<{ department: string; employees: number; grossSalary: number }>;
  totals: { employees: number; grossSalary: number; fromBranch: number; unassignedDept: number };
  knownLocations: string[];
  departmentNames: string[];
  asOf: string | null;
  joinedAfter: number;
};

type CmpPerson = {
  attendanceId: string; name: string; department: string; location: string; gross: number;
  joinDate?: string | null; profiles?: number; lastLogin?: string | null;
};
type Compare = {
  period: string; cutoff: string;
  totals: { xlEmp: number; xlGross: number; sysEmp: number; sysGross: number; multiProfile: number };
  locations: Array<{
    location: string; xlEmp: number; xlGross: number; sysEmp: number; sysGross: number;
    departments: Array<{ department: string; xlEmp: number; xlGross: number; sysEmp: number; sysGross: number }>;
  }>;
  leftDrm: CmpPerson[]; notInDrm: CmpPerson[]; systemOnly: CmpPerson[]; joinedAfter: CmpPerson[];
};

const fmt = (n: number | null | undefined) => (n == null ? "—" : Math.round(Number(n)).toLocaleString("en-US"));

function downloadCsv(locations: LocRow[], totals: { employees: number; grossSalary: number }) {
  const rows: (string | number)[][] = [];
  rows.push(["Dept. Size & Budget"]);
  rows.push(["Location", "Department", "Employees", "Gross Salary"]);
  for (const l of locations) {
    for (const d of l.departments) rows.push([l.location, d.department, d.employees, d.grossSalary]);
    rows.push([`${l.location} Total`, "", l.employees, l.grossSalary]);
  }
  rows.push(["Grand Total", "", totals.employees, totals.grossSalary]);
  rows.push([]);
  rows.push(["Location", "Department", "Att ID", "Name", "Gross Salary"]);
  for (const l of locations) for (const d of l.departments) for (const p of d.team) {
    rows.push([l.location, d.department, p.attendanceId, p.name, p.grossSalary]);
  }
  const csv = rows.map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = `dept-size-budget-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function LocationEditor({ person, known }: { person: Person; known: string[] }) {
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(person.location);
  const save = useMutation({
    mutationFn: async (location: string) =>
      (await apiRequest("PUT", "/api/audit-reports/settings/employee-location", { attendanceId: person.attendanceId, location })).json(),
    onSuccess: () => {
      setEditing(false);
      queryClient.invalidateQueries({ queryKey: ["/api/audit-reports/dept-size"] });
      toast({ title: "Location saved" });
    },
    onError: (e: any) => toast({ title: "Failed to save", description: e?.message, variant: "destructive" }),
  });
  if (!editing) {
    return (
      <span className="inline-flex items-center gap-1">
        {person.location}
        {person.locationFromBranch && <Badge variant="outline" className="text-[10px] text-amber-700 border-amber-300">from branch</Badge>}
        <button className="text-muted-foreground hover:text-foreground" title="Change location" onClick={() => { setValue(person.location); setEditing(true); }}>
          <Pencil className="w-3 h-3" />
        </button>
      </span>
    );
  }
  const listId = `loc-${person.attendanceId}`;
  return (
    <span className="inline-flex items-center gap-1">
      <Input list={listId} value={value} onChange={(e) => setValue(e.target.value)} className="h-7 w-[150px] text-xs" autoFocus />
      <datalist id={listId}>{known.map((l) => <option key={l} value={l} />)}</datalist>
      <button title="Save" disabled={save.isPending || !value.trim()} onClick={() => save.mutate(value.trim())}><Check className="w-4 h-4 text-emerald-600" /></button>
      <button title="Cancel" onClick={() => setEditing(false)}><X className="w-4 h-4 text-muted-foreground" /></button>
    </span>
  );
}

/** Which department the person is shown under in this report only (Dept. Size & Budget). */
function DepartmentEditor({ person, departments }: { person: Person; departments: string[] }) {
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(person.department);
  const save = useMutation({
    mutationFn: async (department: string) =>
      (await apiRequest("PUT", "/api/audit-reports/settings/dept-size-department", { attendanceId: person.attendanceId, department })).json(),
    onSuccess: () => {
      setEditing(false);
      queryClient.invalidateQueries({ queryKey: ["/api/audit-reports/dept-size"] });
      toast({ title: "Department saved" });
    },
    onError: (e: any) => toast({ title: "Failed to save", description: e?.message, variant: "destructive" }),
  });
  if (!editing) {
    return (
      <span className="inline-flex items-center gap-1">
        {person.department}
        {person.departmentOverride && <Badge variant="outline" className="text-[10px] text-sky-700 border-sky-300">this report</Badge>}
        <button className="text-muted-foreground hover:text-foreground" title="Show in another department (this report only)" onClick={() => { setValue(departments.includes(person.department) ? person.department : ""); setEditing(true); }}>
          <Pencil className="w-3 h-3" />
        </button>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1">
      <select value={value} onChange={(e) => setValue(e.target.value)} className="h-7 w-[170px] rounded-md border border-input bg-background px-2 text-xs" autoFocus>
        <option value="" disabled>Select department</option>
        {departments.map((d) => <option key={d} value={d}>{d}</option>)}
      </select>
      <button title="Save" disabled={save.isPending || !value} onClick={() => save.mutate(value)}><Check className="w-4 h-4 text-emerald-600" /></button>
      {person.departmentOverride && (
        <button title="Remove override (use the normal department)" disabled={save.isPending} onClick={() => save.mutate("")} className="text-[10px] text-muted-foreground underline">reset</button>
      )}
      <button title="Cancel" onClick={() => setEditing(false)}><X className="w-4 h-4 text-muted-foreground" /></button>
    </span>
  );
}

function Diff({ a, b }: { a: number; b: number }) {
  const d = Math.round(b - a);
  if (!d) return <span className="text-muted-foreground">0</span>;
  return <span className={d > 0 ? "text-emerald-600" : "text-red-600"}>{d > 0 ? "+" : ""}{d.toLocaleString("en-US")}</span>;
}

function PeopleList({ title, hint, people, showJoin }: { title: string; hint: string; people: CmpPerson[]; showJoin?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Card>
      <CardHeader className="cursor-pointer py-3" onClick={() => setOpen((v) => !v)}>
        <CardTitle className="text-sm flex items-center gap-2">
          {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
          {title} <Badge variant="secondary">{people.length}</Badge>
          <span className="font-normal text-xs text-muted-foreground">{hint}</span>
        </CardTitle>
      </CardHeader>
      {open && (
        <CardContent className="overflow-x-auto pt-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Att ID</TableHead><TableHead>Name</TableHead><TableHead>Department</TableHead><TableHead>Location</TableHead>
                {showJoin && <TableHead>Join Date</TableHead>}
                {showJoin && <TableHead>Profiles</TableHead>}
                {showJoin && <TableHead>Last Login</TableHead>}
                <TableHead className="text-right">Gross</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {people.map((p, i) => (
                <TableRow key={`${p.attendanceId}-${i}`} className="text-xs">
                  <TableCell>{p.attendanceId || "—"}</TableCell><TableCell>{p.name}</TableCell>
                  <TableCell>{p.department}</TableCell><TableCell>{p.location}</TableCell>
                  {showJoin && <TableCell>{p.joinDate || "—"}</TableCell>}
                  {showJoin && <TableCell>{p.profiles ?? "—"}</TableCell>}
                  {showJoin && <TableCell>{p.lastLogin ? String(p.lastLogin).slice(0, 10) : "Never"}</TableCell>}
                  <TableCell className="text-right">{fmt(p.gross)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      )}
    </Card>
  );
}

function CompareView() {
  const [openLoc, setOpenLoc] = useState<Record<string, boolean>>({});
  const { data, isLoading, error } = useQuery<Compare>({
    queryKey: ["/api/audit-reports/dept-size/compare", "2026-H1"],
    queryFn: async () => (await apiRequest("GET", "/api/audit-reports/dept-size/compare?period=2026-H1")).json(),
  });
  if (isLoading) return <div className="space-y-4"><StatCardsSkeleton count={4} /><Card><CardContent className="p-4"><Table><TableBody><TableRowsSkeleton rows={8} cols={7} /></TableBody></Table></CardContent></Card></div>;
  if (error || !data) return <div className="text-red-600 text-sm">{(error as any)?.message || "Failed to load the comparison"}</div>;
  const t = data.totals;
  const neverLogged = data.systemOnly.filter((p) => !p.lastLogin).length;
  return (
    <div className="space-y-4">
      <div className="rounded-md bg-muted p-3 text-xs space-y-1">
        <div><b>Excel</b> = Emp. List of "Dept. Wise Performance - Jan-Jun 2026.xlsx".</div>
        <div><b>System</b> = people active in DRM who joined on or before {data.cutoff}. Many profiles with the same Att ID count as one person ({t.multiProfile} such people).</div>
        <div>DRM has no leaving date, so people who left are inactive now and cannot be counted "as of June" — they are listed below instead. Lahore / Lahore Gulberg / DHA Raya are shown together as Lahore.</div>
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: "Excel Employees", v: fmt(t.xlEmp) },
          { label: "System Employees", v: fmt(t.sysEmp) },
          { label: "Excel Gross / Month", v: fmt(t.xlGross) },
          { label: "System Gross / Month", v: fmt(t.sysGross) },
        ].map((c) => (
          <Card key={c.label}><CardContent className="p-4"><p className="text-xs text-muted-foreground">{c.label}</p><p className="text-2xl font-bold mt-1">{c.v}</p></CardContent></Card>
        ))}
      </div>
      <Card>
        <CardHeader><CardTitle className="text-base">Location → Department (Excel vs System)</CardTitle></CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Location / Department</TableHead>
                <TableHead className="text-right">Excel Emp.</TableHead><TableHead className="text-right">System Emp.</TableHead><TableHead className="text-right">Diff</TableHead>
                <TableHead className="text-right">Excel Gross</TableHead><TableHead className="text-right">System Gross</TableHead><TableHead className="text-right">Diff</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.locations.map((l) => {
                const open = openLoc[l.location] ?? false;
                return (
                  <Fragment key={l.location}>
                    <TableRow className="bg-muted/60 font-semibold cursor-pointer" onClick={() => setOpenLoc((s) => ({ ...s, [l.location]: !open }))}>
                      <TableCell><span className="inline-flex items-center gap-1">{open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}{l.location}</span></TableCell>
                      <TableCell className="text-right">{fmt(l.xlEmp)}</TableCell><TableCell className="text-right">{fmt(l.sysEmp)}</TableCell><TableCell className="text-right"><Diff a={l.xlEmp} b={l.sysEmp} /></TableCell>
                      <TableCell className="text-right">{fmt(l.xlGross)}</TableCell><TableCell className="text-right">{fmt(l.sysGross)}</TableCell><TableCell className="text-right"><Diff a={l.xlGross} b={l.sysGross} /></TableCell>
                    </TableRow>
                    {open && l.departments.map((d) => (
                      <TableRow key={`${l.location}|${d.department}`}>
                        <TableCell className="pl-8">{d.department}</TableCell>
                        <TableCell className="text-right">{fmt(d.xlEmp)}</TableCell><TableCell className="text-right">{fmt(d.sysEmp)}</TableCell><TableCell className="text-right"><Diff a={d.xlEmp} b={d.sysEmp} /></TableCell>
                        <TableCell className="text-right">{fmt(d.xlGross)}</TableCell><TableCell className="text-right">{fmt(d.sysGross)}</TableCell><TableCell className="text-right"><Diff a={d.xlGross} b={d.sysGross} /></TableCell>
                      </TableRow>
                    ))}
                  </Fragment>
                );
              })}
              <TableRow className="font-bold border-t-2">
                <TableCell>Grand Total</TableCell>
                <TableCell className="text-right">{fmt(t.xlEmp)}</TableCell><TableCell className="text-right">{fmt(t.sysEmp)}</TableCell><TableCell className="text-right"><Diff a={t.xlEmp} b={t.sysEmp} /></TableCell>
                <TableCell className="text-right">{fmt(t.xlGross)}</TableCell><TableCell className="text-right">{fmt(t.sysGross)}</TableCell><TableCell className="text-right"><Diff a={t.xlGross} b={t.sysGross} /></TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <PeopleList title="In Excel, left in DRM" hint="all their DRM profiles are inactive now" people={data.leftDrm} />
      <PeopleList title="In Excel, not in DRM" hint="no / unknown Att ID in the sheet" people={data.notInDrm} />
      <PeopleList title="Active in DRM, not in Excel" hint={`joined by ${data.cutoff}; ${neverLogged} never logged in to the new app — likely old profiles still active`} people={data.systemOnly} showJoin />
      <PeopleList title="Joined after the period" hint={`joined after ${data.cutoff}, e.g. new Wazirabad staff — not part of this comparison`} people={data.joinedAfter} showJoin />
    </div>
  );
}

export default function DeptSizeBudgetPage() {
  const [mode, setMode] = useState<"current" | "compare">("current");
  const [location, setLocation] = useState("all");
  const [search, setSearch] = useState("");
  const [openLoc, setOpenLoc] = useState<Record<string, boolean>>({});
  const [openDept, setOpenDept] = useState<Record<string, boolean>>({});
  const [asOfInput, setAsOfInput] = useState("");
  const [asOf, setAsOf] = useState("");

  const { data, isLoading, error } = useQuery<Report>({
    queryKey: ["/api/audit-reports/dept-size", asOf],
    queryFn: async () => (await apiRequest("GET", `/api/audit-reports/dept-size${asOf ? `?asOf=${asOf}` : ""}`)).json(),
  });

  // Location tab + search (by name, att ID or department) applied to the pivot.
  const view = useMemo(() => {
    if (!data) return null;
    const q = search.trim().toLowerCase();
    const locations = data.locations
      .filter((l) => location === "all" || l.location === location)
      .map((l) => {
        const departments = l.departments
          .map((d) => {
            const team = !q || d.department.toLowerCase().includes(q)
              ? d.team
              : d.team.filter((p) => p.name?.toLowerCase().includes(q) || p.attendanceId.includes(q));
            return { ...d, team, employees: team.length, grossSalary: team.reduce((s, p) => s + p.grossSalary, 0) };
          })
          .filter((d) => d.employees > 0);
        return {
          ...l, departments,
          employees: departments.reduce((s, d) => s + d.employees, 0),
          grossSalary: departments.reduce((s, d) => s + d.grossSalary, 0),
        };
      })
      .filter((l) => l.employees > 0);
    const totals = {
      employees: locations.reduce((s, l) => s + l.employees, 0),
      grossSalary: locations.reduce((s, l) => s + l.grossSalary, 0),
    };
    return { locations, totals, filtered: !!q };
  }, [data, location, search]);

  const isOpenLoc = (l: string) => openLoc[l] ?? true;

  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-6 pb-24 space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-wider text-muted-foreground">Audit Reports</p>
          <h1 className="text-2xl font-bold">Dept. Size & Budget</h1>
          <p className="text-sm text-muted-foreground">Employees and monthly gross salary of every department, location wise {asOf ? ` (as of ${asOf})` : " (current active staff)"}.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          {mode === "current" && <>
            <div><label className="text-xs text-muted-foreground">As of Date</label><Input type="date" value={asOfInput} onChange={(e) => setAsOfInput(e.target.value)} className="w-[160px]" /></div>
            <Button onClick={() => setAsOf(asOfInput)} disabled={asOfInput === asOf}>View</Button>
          </>}
          <Input placeholder="Search name, att ID or department" value={search} onChange={(e) => setSearch(e.target.value)} className="w-[260px]" />
          <Button variant="outline" onClick={() => view && downloadCsv(view.locations, view.totals)} disabled={!view}>
            <Download className="w-4 h-4 mr-1" />Excel
          </Button>
        </div>
      </div>

      <Tabs value={mode} onValueChange={(v) => setMode(v as "current" | "compare")}>
        <TabsList>
          <TabsTrigger value="current">Current Staff</TabsTrigger>
          <TabsTrigger value="compare">Compare with Excel (Jan–Jun 2026)</TabsTrigger>
        </TabsList>
      </Tabs>

      {mode === "compare" ? <CompareView /> : <>
      <div className="flex flex-wrap gap-2">
        {(() => {
          const d = new Date();
          const iso = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
          return [
            { label: "Today", v: "" },
            { label: "End of Last Month", v: iso(new Date(d.getFullYear(), d.getMonth(), 0)) },
            { label: "30 Jun 2026", v: "2026-06-30" },
            { label: "31 Dec 2025", v: "2025-12-31" },
          ];
        })().map((p) => (
          <Button key={p.label} size="sm" variant={asOf === p.v ? "default" : "outline"} onClick={() => { setAsOf(p.v); setAsOfInput(p.v); }}>{p.label}</Button>
        ))}
      </div>
      {data?.asOf && (
        <div className="text-xs text-muted-foreground">
          Showing people who had joined by <b>{data.asOf}</b> and are still active in DRM ({data.joinedAfter} who joined later are left out).
          People who left before this date are not counted, because DRM keeps no leaving date.
        </div>
      )}
      {data && (
        <Tabs value={location} onValueChange={setLocation}>
          <TabsList className="flex-wrap h-auto">
            <TabsTrigger value="all">All ({data.totals.employees})</TabsTrigger>
            {data.locations.map((l) => (
              <TabsTrigger key={l.location} value={l.location}>{l.location} ({l.employees})</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      )}

      {data && (data.totals.fromBranch > 0 || data.totals.unassignedDept > 0) && (
        <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-3 text-sm">
          <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5" />
          <div>
            {data.totals.fromBranch > 0 && <div><b>{data.totals.fromBranch}</b> people have no location set; their DRM branch is used (marked "from branch" — click the pencil to set it).</div>}
            {data.totals.unassignedDept > 0 && <div><b>{data.totals.unassignedDept}</b> people have no department (set it in Dept Wise Performance → Settings).</div>}
          </div>
        </div>
      )}

      {isLoading ? <StatCardsSkeleton count={3} /> : error ? (
        <div className="text-red-600 text-sm">{(error as any)?.message || "Failed to load the report"}</div>
      ) : view && (
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
          {[
            { label: "Employees", v: fmt(view.totals.employees) },
            { label: "Gross Salary / Month", v: fmt(view.totals.grossSalary) },
            { label: "Avg Gross / Employee", v: view.totals.employees ? fmt(view.totals.grossSalary / view.totals.employees) : "—" },
          ].map((c) => (
            <Card key={c.label}><CardContent className="p-4">
              <p className="text-xs text-muted-foreground">{c.label}</p>
              <p className="text-2xl font-bold mt-1">{c.v}</p>
            </CardContent></Card>
          ))}
        </div>
      )}

      <Card>
        <CardHeader><CardTitle className="text-base">Location → Department</CardTitle></CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Location / Department</TableHead>
                <TableHead className="text-right">Employees</TableHead>
                <TableHead className="text-right">Gross Salary</TableHead>
                <TableHead className="text-right">% of Budget</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? <TableRowsSkeleton rows={8} cols={4} /> : view && view.locations.length === 0 ? (
                <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground py-8">No employees found</TableCell></TableRow>
              ) : view?.locations.map((l) => (
                <Fragment key={l.location}>
                  <TableRow className="bg-muted/60 font-semibold cursor-pointer" onClick={() => setOpenLoc((s) => ({ ...s, [l.location]: !isOpenLoc(l.location) }))}>
                    <TableCell>
                      <span className="inline-flex items-center gap-1">
                        {isOpenLoc(l.location) ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                        {l.location}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">{fmt(l.employees)}</TableCell>
                    <TableCell className="text-right">{fmt(l.grossSalary)}</TableCell>
                    <TableCell className="text-right">{view.totals.grossSalary ? `${((l.grossSalary / view.totals.grossSalary) * 100).toFixed(1)}%` : "—"}</TableCell>
                  </TableRow>
                  {isOpenLoc(l.location) && l.departments.map((d) => {
                    const key = `${l.location}|${d.department}`;
                    const open = openDept[key] ?? view.filtered;
                    return (
                      <Fragment key={key}>
                        <TableRow className="cursor-pointer" onClick={() => setOpenDept((s) => ({ ...s, [key]: !open }))}>
                          <TableCell className="pl-8">
                            <span className="inline-flex items-center gap-1">
                              {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                              {d.department}
                            </span>
                          </TableCell>
                          <TableCell className="text-right">{fmt(d.employees)}</TableCell>
                          <TableCell className="text-right">{fmt(d.grossSalary)}</TableCell>
                          <TableCell className="text-right text-muted-foreground">{view.totals.grossSalary ? `${((d.grossSalary / view.totals.grossSalary) * 100).toFixed(1)}%` : "—"}</TableCell>
                        </TableRow>
                        {open && d.team.map((p) => (
                          <TableRow key={`${key}|${p.attendanceId}`} className="text-xs bg-background">
                            <TableCell className="pl-16">
                              <span className="text-muted-foreground mr-2">#{p.attendanceId}</span>{p.name}
                              <span className="ml-3 text-muted-foreground"><LocationEditor person={p} known={data?.knownLocations || []} /></span>
                              <span className="ml-3 text-muted-foreground"><DepartmentEditor person={p} departments={data?.departmentNames || []} /></span>
                            </TableCell>
                            <TableCell />
                            <TableCell className="text-right">{fmt(p.grossSalary)}</TableCell>
                            <TableCell />
                          </TableRow>
                        ))}
                      </Fragment>
                    );
                  })}
                </Fragment>
              ))}
              {view && view.locations.length > 0 && (
                <TableRow className="font-bold border-t-2">
                  <TableCell>Grand Total</TableCell>
                  <TableCell className="text-right">{fmt(view.totals.employees)}</TableCell>
                  <TableCell className="text-right">{fmt(view.totals.grossSalary)}</TableCell>
                  <TableCell className="text-right">100%</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {data && location === "all" && !search && (
        <Card>
          <CardHeader><CardTitle className="text-base">Department Totals (all locations)</CardTitle></CardHeader>
          <CardContent className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Department</TableHead>
                  <TableHead className="text-right">Employees</TableHead>
                  <TableHead className="text-right">Gross Salary</TableHead>
                  <TableHead className="text-right">Avg / Employee</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.departments.map((d) => (
                  <TableRow key={d.department}>
                    <TableCell>{d.department}</TableCell>
                    <TableCell className="text-right">{fmt(d.employees)}</TableCell>
                    <TableCell className="text-right">{fmt(d.grossSalary)}</TableCell>
                    <TableCell className="text-right">{d.employees ? fmt(d.grossSalary / d.employees) : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
      </>}
    </div>
  );
}
