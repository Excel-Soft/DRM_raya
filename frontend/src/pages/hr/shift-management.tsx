/**
 * HR → Shift Management (2026-12-18). Admin and Account Manager.
 * Tabs: Shifts | People & Shifts | Teams | Public Holidays.
 * Backend: backend/src/server/routes/hr-shift-routes.ts
 */
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableRowsSkeleton } from "@/components/skeletons";
import { useToast } from "@/hooks/use-toast";
import { Moon, Pencil, Plus, Trash2 } from "lucide-react";

type Shift = {
  id: number; name: string; timeIn: string; timeOut: string; graceMinutes: number;
  countLate: boolean; countEarlyLeave: boolean; offDays: number[]; isActive: boolean;
  notes: string | null; overnight: boolean; people: number;
  breakStart: string | null; breakEnd: string | null; is24h: boolean;
};
type Person = {
  attendanceId: string; userId: string; name: string; branch: string | null; department: string | null;
  shiftId: number | null; shiftName: string | null; effectiveFrom: string | null; countLateOverride: boolean | null;
  nextShiftId: number | null; nextShiftName: string | null; nextFrom: string | null;
  managerId: string | null; managerName: string | null;
};
type Holiday = { id: number; date: string; name: string; tentative: boolean };

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const SELECT_CLS = "h-9 w-full rounded-md border border-input bg-background px-2 text-sm";
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const to12 = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

function useSave() {
  const { toast } = useToast();
  return useMutation({
    mutationFn: async (v: { method: string; url: string; body?: unknown; done?: string }) =>
      (await apiRequest(v.method, v.url, v.body)).json(),
    onSuccess: (_d, v) => {
      ["/api/hr/shifts", "/api/hr/shift-people", "/api/hr/holidays"].forEach((k) =>
        queryClient.invalidateQueries({ queryKey: [k] }));
      if (v.done) toast({ title: v.done });
    },
    onError: (e: any) => toast({ title: "Could not save", description: String(e?.message ?? e).replace(/^\d+:\s*/, ""), variant: "destructive" }),
  });
}

export default function ShiftManagementPage() {
  const shifts = useQuery<Shift[]>({ queryKey: ["/api/hr/shifts"] });
  const people = useQuery<Person[]>({ queryKey: ["/api/hr/shift-people"] });
  const holidays = useQuery<Holiday[]>({ queryKey: ["/api/hr/holidays"] });

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-semibold">Shift Management</h1>
        <p className="text-sm text-muted-foreground">
          Shifts (Pakistan time), who works which shift, team managers and public holidays.
          Attendance late and early-leave minutes will be worked out from these.
        </p>
      </div>
      {(shifts.error || people.error) && (
        <p className="text-sm text-destructive">{String(((shifts.error || people.error) as Error).message).replace(/^\d+:\s*/, "")}</p>
      )}
      <Tabs defaultValue="shifts">
        <TabsList>
          <TabsTrigger value="shifts">Shifts</TabsTrigger>
          <TabsTrigger value="people">People &amp; Shifts</TabsTrigger>
          <TabsTrigger value="teams">Teams</TabsTrigger>
          <TabsTrigger value="holidays">Public Holidays</TabsTrigger>
        </TabsList>
        <TabsContent value="shifts"><ShiftsTab rows={shifts.data} loading={shifts.isLoading} /></TabsContent>
        <TabsContent value="people"><PeopleTab rows={people.data} shifts={shifts.data ?? []} loading={people.isLoading} /></TabsContent>
        <TabsContent value="teams"><TeamsTab rows={people.data} loading={people.isLoading} /></TabsContent>
        <TabsContent value="holidays"><HolidaysTab rows={holidays.data} loading={holidays.isLoading} /></TabsContent>
      </Tabs>
    </div>
  );
}

// ── Shifts ──────────────────────────────────────────────────────────────────
const EMPTY_SHIFT = { name: "", timeIn: "09:00", timeOut: "18:00", graceMinutes: 10, countLate: true, countEarlyLeave: true, offDays: [0], isActive: true, notes: "", breakStart: "", breakEnd: "", is24h: false };

function ShiftsTab({ rows, loading }: { rows?: Shift[]; loading: boolean }) {
  const [edit, setEdit] = useState<(typeof EMPTY_SHIFT & { id?: number }) | null>(null);
  // Old (inactive) shifts stay for history but are hidden unless asked for.
  const [showInactive, setShowInactive] = useState(false);
  const inactiveCount = (rows ?? []).filter((s) => !s.isActive).length;
  const visible = (rows ?? []).filter((s) => showInactive || s.isActive);
  const save = useSave();
  const submit = () => {
    if (!edit) return;
    const { id, ...body } = edit;
    save.mutate(
      { method: id ? "PUT" : "POST", url: id ? `/api/hr/shifts/${id}` : "/api/hr/shifts", body, done: "Shift saved" },
      { onSuccess: () => setEdit(null) },
    );
  };
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base">Shifts</CardTitle>
        <div className="flex items-center gap-4">
          {inactiveCount > 0 && (
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              Show inactive ({inactiveCount})<Switch checked={showInactive} onCheckedChange={setShowInactive} />
            </label>
          )}
          <Button size="sm" onClick={() => setEdit({ ...EMPTY_SHIFT })}><Plus className="mr-1 h-4 w-4" />New shift</Button>
        </div>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead><TableHead>Time in</TableHead><TableHead>Time out</TableHead>
              <TableHead>Break</TableHead><TableHead>Grace</TableHead><TableHead>Late minutes</TableHead><TableHead>Early leave</TableHead>
              <TableHead>Off days</TableHead><TableHead className="text-right">People</TableHead><TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? <TableRowsSkeleton rows={6} cols={10} /> : visible.map((s) => (
              <TableRow key={s.id} className={s.isActive ? "" : "opacity-50"}>
                <TableCell className="font-medium">
                  {s.name} {s.overnight && <Moon className="ml-1 inline h-3.5 w-3.5 text-muted-foreground" aria-label="Night shift" />}
                  {!s.isActive && <Badge variant="outline" className="ml-2">Inactive</Badge>}
                </TableCell>
                {s.is24h ? (
                  <TableCell colSpan={2}><Badge variant="outline">24 hours</Badge></TableCell>
                ) : (
                  <>
                    <TableCell>{to12(s.timeIn)}</TableCell>
                    <TableCell>{to12(s.timeOut)}{s.overnight && <span className="text-xs text-muted-foreground"> (next day)</span>}</TableCell>
                  </>
                )}
                <TableCell className="text-xs">{s.breakStart && s.breakEnd ? `${to12(s.breakStart)} - ${to12(s.breakEnd)}` : "-"}</TableCell>
                <TableCell>{s.graceMinutes} min</TableCell>
                <TableCell>{s.countLate ? <Badge>Counted</Badge> : <Badge variant="secondary">Not counted</Badge>}</TableCell>
                <TableCell>{s.countEarlyLeave ? <Badge>Counted</Badge> : <Badge variant="secondary">Not counted</Badge>}</TableCell>
                <TableCell className="text-xs">{s.offDays.map((d) => DAYS[d]).join(", ") || "None"}</TableCell>
                <TableCell className="text-right">{s.people}</TableCell>
                <TableCell>
                  <Button size="icon" variant="ghost" aria-label="Edit shift"
                    onClick={() => setEdit({ ...s, notes: s.notes ?? "", breakStart: s.breakStart ?? "", breakEnd: s.breakEnd ?? "", is24h: !!s.is24h })}><Pencil className="h-4 w-4" /></Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{edit?.id ? "Edit shift" : "New shift"}</DialogTitle></DialogHeader>
          {edit && (
            <div className="grid gap-3">
              <div><Label>Name</Label><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="e.g. Morning 9 to 6" /></div>
              <label className="flex items-center justify-between gap-2 text-sm">24 hours (no fixed time in / out)<Switch checked={edit.is24h} onCheckedChange={(v) => setEdit({ ...edit, is24h: v, ...(v ? { countLate: false, countEarlyLeave: false } : {}) })} /></label>
              <div className={`grid grid-cols-3 gap-3 ${edit.is24h ? "hidden" : ""}`}>
                <div><Label>Time in (PKT)</Label><Input type="time" value={edit.timeIn} onChange={(e) => setEdit({ ...edit, timeIn: e.target.value })} /></div>
                <div><Label>Time out (PKT)</Label><Input type="time" value={edit.timeOut} onChange={(e) => setEdit({ ...edit, timeOut: e.target.value })} /></div>
                <div><Label>Grace (minutes)</Label><Input type="number" min={0} max={240} value={edit.graceMinutes} onChange={(e) => setEdit({ ...edit, graceMinutes: Number(e.target.value) })} /></div>
              </div>
              {!edit.is24h && edit.timeOut < edit.timeIn && <p className="text-xs text-muted-foreground">Night shift: time out is on the next day.</p>}
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Break start (optional)</Label><Input type="time" value={edit.breakStart} onChange={(e) => setEdit({ ...edit, breakStart: e.target.value })} /></div>
                <div><Label>Break end</Label><Input type="time" value={edit.breakEnd} onChange={(e) => setEdit({ ...edit, breakEnd: e.target.value })} /></div>
              </div>
              <label className="flex items-center justify-between gap-2 text-sm">Count late minutes<Switch checked={edit.countLate} onCheckedChange={(v) => setEdit({ ...edit, countLate: v })} /></label>
              <label className="flex items-center justify-between gap-2 text-sm">Count early leave minutes<Switch checked={edit.countEarlyLeave} onCheckedChange={(v) => setEdit({ ...edit, countEarlyLeave: v })} /></label>
              <div>
                <Label>Off days</Label>
                <div className="mt-1 flex flex-wrap gap-3">
                  {DAYS.map((d, i) => (
                    <label key={d} className="flex items-center gap-1 text-sm">
                      <Checkbox checked={edit.offDays.includes(i)} onCheckedChange={(v) => setEdit({
                        ...edit, offDays: v ? [...edit.offDays, i] : edit.offDays.filter((x) => x !== i),
                      })} />{d}
                    </label>
                  ))}
                </div>
              </div>
              <div><Label>Notes</Label><Input value={edit.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></div>
              {edit.id && <label className="flex items-center justify-between gap-2 text-sm">Active<Switch checked={edit.isActive} onCheckedChange={(v) => setEdit({ ...edit, isActive: v })} /></label>}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEdit(null)}>Cancel</Button>
            <Button onClick={submit} disabled={save.isPending}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// ── People & Shifts ─────────────────────────────────────────────────────────
function PeopleTab({ rows, shifts, loading }: { rows?: Person[]; shifts: Shift[]; loading: boolean }) {
  const [q, setQ] = useState("");
  const [shiftFilter, setShiftFilter] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [assign, setAssign] = useState<{ shiftId: string; from: string; late: string } | null>(null);
  const save = useSave();

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (rows ?? []).filter((p) =>
      (!shiftFilter || String(p.shiftId ?? "") === shiftFilter) &&
      (!s || `${p.name} ${p.attendanceId} ${p.branch ?? ""} ${p.department ?? ""}`.toLowerCase().includes(s)));
  }, [rows, q, shiftFilter]);
  const allPicked = list.length > 0 && list.every((p) => picked.has(p.attendanceId));
  const toggle = (id: string, v: boolean) => setPicked((old) => {
    const n = new Set(old); if (v) n.add(id); else n.delete(id); return n;
  });

  const submit = () => {
    if (!assign) return;
    save.mutate({
      method: "PUT", url: "/api/hr/shift-people", done: "Shift assigned",
      body: {
        attendanceIds: Array.from(picked), shiftId: Number(assign.shiftId), effectiveFrom: assign.from,
        countLateOverride: assign.late === "off" ? false : null,
      },
    }, { onSuccess: () => { setAssign(null); setPicked(new Set()); } });
  };

  return (
    <Card>
      <CardHeader className="space-y-3">
        <CardTitle className="text-base">People &amp; Shifts</CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          <Input className="w-64" placeholder="Search name, attendance ID, branch" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className={`${SELECT_CLS} w-56`} value={shiftFilter} onChange={(e) => setShiftFilter(e.target.value)} aria-label="Filter by shift">
            <option value="">All shifts</option>
            {shifts.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <Button size="sm" disabled={!picked.size}
            onClick={() => setAssign({ shiftId: "", from: today(), late: "shift" })}>
            Change shift ({picked.size})
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8"><Checkbox checked={allPicked} aria-label="Select all"
                onCheckedChange={(v) => setPicked(v ? new Set(list.map((p) => p.attendanceId)) : new Set())} /></TableHead>
              <TableHead>Name</TableHead><TableHead>Att. ID</TableHead><TableHead>Branch</TableHead>
              <TableHead>Shift</TableHead><TableHead>From</TableHead><TableHead>Late minutes</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? <TableRowsSkeleton rows={8} cols={7} /> : list.map((p) => {
              const shift = shifts.find((s) => s.id === p.shiftId);
              const lateOn = p.countLateOverride === false ? false : (shift?.countLate ?? true);
              return (
                <TableRow key={p.attendanceId}>
                  <TableCell><Checkbox checked={picked.has(p.attendanceId)} aria-label={`Select ${p.name}`}
                    onCheckedChange={(v) => toggle(p.attendanceId, !!v)} /></TableCell>
                  <TableCell className="font-medium">{p.name}</TableCell>
                  <TableCell>{p.attendanceId}</TableCell>
                  <TableCell>{p.branch ?? "-"}</TableCell>
                  <TableCell>
                    {p.shiftName ?? <span className="text-muted-foreground">No shift</span>}
                    {p.nextShiftName && <div className="text-xs text-muted-foreground">From {p.nextFrom}: {p.nextShiftName}</div>}
                  </TableCell>
                  <TableCell>{p.effectiveFrom ?? "-"}</TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <Switch checked={lateOn} disabled={!p.shiftId || (shift && !shift.countLate) || save.isPending}
                        aria-label={`Count late minutes for ${p.name}`}
                        onCheckedChange={(v) => save.mutate({
                          method: "PUT", url: `/api/hr/shift-people/${encodeURIComponent(p.attendanceId)}/late`,
                          body: { countLateOverride: v ? null : false }, done: v ? "Late minutes counted" : "Late minutes not counted",
                        })} />
                      <span className="text-xs text-muted-foreground">
                        {shift && !shift.countLate ? "Off for shift" : lateOn ? "Counted" : "Not counted"}
                      </span>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {!loading && !list.length && <p className="py-6 text-center text-sm text-muted-foreground">No people match.</p>}
      </CardContent>
      <Dialog open={!!assign} onOpenChange={(o) => !o && setAssign(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Change shift for {picked.size} {picked.size === 1 ? "person" : "people"}</DialogTitle></DialogHeader>
          {assign && (
            <div className="grid gap-3">
              <div>
                <Label>Shift</Label>
                <select className={SELECT_CLS} value={assign.shiftId} onChange={(e) => setAssign({ ...assign, shiftId: e.target.value })}>
                  <option value="">Select a shift</option>
                  {shifts.filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
              <div><Label>From date</Label><Input type="date" value={assign.from} onChange={(e) => setAssign({ ...assign, from: e.target.value })} /></div>
              <div>
                <Label>Late minutes</Label>
                <select className={SELECT_CLS} value={assign.late} onChange={(e) => setAssign({ ...assign, late: e.target.value })}>
                  <option value="shift">Same as the shift</option>
                  <option value="off">Do not count for these people</option>
                </select>
              </div>
              <p className="text-xs text-muted-foreground">Days before this date keep the old shift.</p>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setAssign(null)}>Cancel</Button>
            <Button onClick={submit} disabled={save.isPending || !assign?.shiftId}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// ── Teams ───────────────────────────────────────────────────────────────────
function TeamsTab({ rows, loading }: { rows?: Person[]; loading: boolean }) {
  const [q, setQ] = useState("");
  const [onlyNone, setOnlyNone] = useState(false);
  const save = useSave();
  const all = rows ?? [];
  const managers = useMemo(() => {
    const m = new Map<string, string>();
    all.forEach((p) => m.set(p.userId, p.name));
    all.forEach((p) => { if (p.managerId && !m.has(p.managerId)) m.set(p.managerId, p.managerName ?? "Unknown"); });
    return Array.from(m, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [all]);
  const teamSize = useMemo(() => {
    const c = new Map<string, number>();
    all.forEach((p) => p.managerId && c.set(p.managerId, (c.get(p.managerId) ?? 0) + 1));
    return c;
  }, [all]);
  const list = all.filter((p) => {
    const s = q.trim().toLowerCase();
    return (!onlyNone || !p.managerId) &&
      (!s || `${p.name} ${p.attendanceId} ${p.managerName ?? ""}`.toLowerCase().includes(s));
  });

  return (
    <Card>
      <CardHeader className="space-y-3">
        <CardTitle className="text-base">Teams</CardTitle>
        <p className="text-sm text-muted-foreground">
          Each person's manager. The manager approves their remote days and late-minute adjustments.
          Filled from the old DRM; change it here.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Input className="w-64" placeholder="Search person or manager" value={q} onChange={(e) => setQ(e.target.value)} />
          <label className="flex items-center gap-2 text-sm"><Switch checked={onlyNone} onCheckedChange={setOnlyNone} />Only people without a manager ({all.filter((p) => !p.managerId).length})</label>
        </div>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead><TableHead>Att. ID</TableHead><TableHead>Branch</TableHead>
              <TableHead>Team size</TableHead><TableHead className="w-72">Manager</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? <TableRowsSkeleton rows={8} cols={5} /> : list.map((p) => (
              <TableRow key={p.attendanceId}>
                <TableCell className="font-medium">{p.name}</TableCell>
                <TableCell>{p.attendanceId}</TableCell>
                <TableCell>{p.branch ?? "-"}</TableCell>
                <TableCell>{teamSize.get(p.userId) ?? "-"}</TableCell>
                <TableCell>
                  <select className={SELECT_CLS} value={p.managerId ?? ""} disabled={save.isPending}
                    aria-label={`Manager of ${p.name}`}
                    onChange={(e) => save.mutate({
                      method: "PUT", url: "/api/hr/teams/member", done: "Manager saved",
                      body: { memberId: p.userId, managerId: e.target.value || null },
                    })}>
                    <option value="">No manager</option>
                    {managers.filter((m) => m.id !== p.userId).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </select>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

// ── Public holidays ─────────────────────────────────────────────────────────
function HolidaysTab({ rows, loading }: { rows?: Holiday[]; loading: boolean }) {
  const [edit, setEdit] = useState<{ id?: number; date: string; name: string; tentative: boolean } | null>(null);
  const save = useSave();
  const submit = () => {
    if (!edit) return;
    const { id, ...body } = edit;
    save.mutate(
      { method: id ? "PUT" : "POST", url: id ? `/api/hr/holidays/${id}` : "/api/hr/holidays", body, done: "Holiday saved" },
      { onSuccess: () => setEdit(null) },
    );
  };
  const t = today();
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <div>
          <CardTitle className="text-base">Public Holidays (Pakistan)</CardTitle>
          <p className="text-sm text-muted-foreground">Holidays are not counted as absent. Moon-based dates are tentative until announced.</p>
        </div>
        <Button size="sm" onClick={() => setEdit({ date: t, name: "", tentative: false })}><Plus className="mr-1 h-4 w-4" />Add holiday</Button>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow><TableHead>Date</TableHead><TableHead>Day</TableHead><TableHead>Holiday</TableHead><TableHead>Status</TableHead><TableHead /></TableRow>
          </TableHeader>
          <TableBody>
            {loading ? <TableRowsSkeleton rows={6} cols={5} /> : (rows ?? []).map((h) => (
              <TableRow key={h.id} className={h.date < t ? "opacity-50" : ""}>
                <TableCell>{h.date}</TableCell>
                <TableCell>{DAYS[new Date(`${h.date}T00:00:00`).getDay()]}</TableCell>
                <TableCell className="font-medium">{h.name}</TableCell>
                <TableCell>{h.tentative ? <Badge variant="outline">Tentative</Badge> : <Badge>Confirmed</Badge>}</TableCell>
                <TableCell className="text-right">
                  <Button size="icon" variant="ghost" aria-label="Edit holiday" onClick={() => setEdit({ ...h })}><Pencil className="h-4 w-4" /></Button>
                  <Button size="icon" variant="ghost" aria-label="Delete holiday" disabled={save.isPending}
                    onClick={() => { if (confirm(`Delete ${h.name} (${h.date})?`)) save.mutate({ method: "DELETE", url: `/api/hr/holidays/${h.id}`, done: "Holiday deleted" }); }}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{edit?.id ? "Edit holiday" : "Add holiday"}</DialogTitle></DialogHeader>
          {edit && (
            <div className="grid gap-3">
              <div><Label>Date</Label><Input type="date" value={edit.date} onChange={(e) => setEdit({ ...edit, date: e.target.value })} /></div>
              <div><Label>Name</Label><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></div>
              <label className="flex items-center justify-between gap-2 text-sm">Tentative (date not yet announced)<Switch checked={edit.tentative} onCheckedChange={(v) => setEdit({ ...edit, tentative: v })} /></label>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEdit(null)}>Cancel</Button>
            <Button onClick={submit} disabled={save.isPending}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
