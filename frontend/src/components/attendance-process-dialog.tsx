/**
 * Daily attendance processing (Raw Attendance page): machine punches + shifts + holidays + approved
 * leaves / remote / meetings / late-minute adjustments → each employee's daily attendance, the
 * Attendance Report and the month totals Salary Create reads. Preview first, then Process & Save.
 * Backend: /api/attendance-process/* (Admin / Account Manager).
 */
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequestJson } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableRowsSkeleton } from "@/components/skeletons";
import { useToast } from "@/hooks/use-toast";

type EngineDay = {
  attendanceId: string;
  name: string;
  date: string;
  shift: string;
  timeIn: string;
  timeOut: string;
  lateAbsent: string;
  status: string;
  lateMinutes: number;
  notes: string[];
  profiles: number;
  result: string;
};
type PreviewResponse = { days: EngineDay[]; summary: Record<string, number> };
type RunRow = {
  id: string;
  from: string;
  to: string;
  office: string;
  rowsWritten: number;
  monthsRecalculated: number;
  createdAt: string;
  undoneAt: string | null;
  actorName: string | null;
};

const OFFICES = ["Lahore", "Sialkot", "Gujranwala", "Wazirabad"];
type AutoSetting = {
  month: string;
  enabled: boolean;
  offices: string[];
  enabledByName: string | null;
  enabledAt: string | null;
  disabledReason: string | null;
  lastRunDay: string | null;
  lastRunAt: string | null;
  lastResult: Record<string, any> | null;
};
const fmtDT = (v: string | null) =>
  v ? new Date(v).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true }) : "";

/** Auto processing for the current month: the server processes every day and switches off when the month ends. */
function AutoProcessCard({ open }: { open: boolean }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const auto = useQuery<AutoSetting>({
    queryKey: ["/api/attendance-process/auto"],
    queryFn: () => apiRequestJson("GET", "/api/attendance-process/auto"),
    enabled: open,
    refetchInterval: open ? 30_000 : false,
  });
  const [offices, setOffices] = useState<string[] | null>(null);
  const chosen = offices ?? auto.data?.offices ?? ["Lahore", "Sialkot"];
  const save = useMutation({
    mutationFn: (enabled: boolean) => apiRequestJson<AutoSetting>("POST", "/api/attendance-process/auto", { enabled, offices: chosen }),
    onSuccess: (r) => {
      qc.setQueryData(["/api/attendance-process/auto"], r);
      setOffices(null);
      toast({
        title: r.enabled ? "Auto processing on" : "Auto processing off",
        description: r.enabled
          ? "This month is being processed now; after that every day after 1 AM, until the month ends."
          : "Days are no longer processed automatically.",
      });
      setTimeout(() => qc.invalidateQueries({ queryKey: ["/api/attendance-process/runs"] }), 15_000);
    },
    onError: (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" }),
  });
  if (auto.isLoading) return <Skeleton className="h-20 w-full" />;
  const a = auto.data;
  if (!a) return null;
  const monthLabel = new Date(`${a.month}T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  const officesChanged = a.enabled && offices != null && offices.slice().sort().join() !== a.offices.slice().sort().join();
  return (
    <div className={`rounded-md border p-3 space-y-2 ${a.enabled ? "border-emerald-300 bg-emerald-50/60" : "border-slate-200 bg-slate-50"}`}>
      <div className="flex flex-wrap items-center gap-3">
        <Switch checked={a.enabled} disabled={save.isPending} onCheckedChange={(v) => save.mutate(v)} />
        <div className="text-sm font-semibold">Auto process {monthLabel}</div>
        <Badge variant="outline" className={a.enabled ? "bg-emerald-100 text-emerald-800 border-emerald-300" : ""}>
          {a.enabled ? "ON" : "OFF"}
        </Badge>
        <div className="flex flex-wrap items-center gap-3 ml-2">
          {OFFICES.map((o) => (
            <label key={o} className="flex items-center gap-1.5 text-xs">
              <Checkbox
                checked={chosen.includes(o)}
                onCheckedChange={(v) => setOffices(v ? [...chosen, o] : chosen.filter((x) => x !== o))}
              />
              {o}
            </label>
          ))}
          {officesChanged && (
            <Button className="h-7 text-xs" variant="outline" disabled={save.isPending} onClick={() => save.mutate(true)}>Save offices</Button>
          )}
        </div>
      </div>
      <p className="text-xs text-slate-600">
        When ON, the server processes the chosen offices every day after 1 AM (up to yesterday, plus the two days
        before it again for late machine data) and switches itself off after the last day of {monthLabel}. Turn it on
        again for the next month.
        {a.enabled && a.enabledByName ? ` Switched on by ${a.enabledByName} ${fmtDT(a.enabledAt)}.` : ""}
        {!a.enabled && a.disabledReason === "month finished" ? " Switched off: month finished." : ""}
        {a.lastRunAt ? ` Last run ${fmtDT(a.lastRunAt)} (up to ${a.lastRunDay}).` : ""}
      </p>
      {a.lastResult && (
        <div className="flex flex-wrap gap-2 text-xs">
          {Object.entries(a.lastResult).filter(([k]) => OFFICES.includes(k)).map(([k, v]: [string, any]) => (
            <Badge key={k} variant="outline" className={v?.error ? "bg-red-50 text-red-700 border-red-200" : ""}>
              {k}: {v?.error ? `failed — ${v.error}` : `${v?.rows ?? 0} rows`}
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}
const pkDate = (offsetDays = 0) =>
  new Date(Date.now() + 5 * 3600_000 + offsetDays * 86400_000).toISOString().slice(0, 10);

const statusTone: Record<string, string> = {
  Present: "bg-emerald-50 text-emerald-700 border-emerald-200",
  Late: "bg-amber-50 text-amber-700 border-amber-200",
  Absent: "bg-red-50 text-red-700 border-red-200",
  Leave: "bg-sky-50 text-sky-700 border-sky-200",
};

export function AttendanceProcessDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const yesterday = pkDate(-1);
  const [from, setFrom] = useState(`${yesterday.slice(0, 7)}-01`);
  const [to, setTo] = useState(yesterday);
  const [office, setOffice] = useState("Lahore");
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [search, setSearch] = useState("");
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [show, setShow] = useState(100);

  const runs = useQuery<RunRow[]>({
    queryKey: ["/api/attendance-process/runs"],
    queryFn: () => apiRequestJson("GET", "/api/attendance-process/runs"),
    enabled: open,
  });

  const previewMut = useMutation({
    mutationFn: () => apiRequestJson<PreviewResponse>("POST", "/api/attendance-process/preview", { from, to, office }),
    onSuccess: (r) => {
      setPreview(r);
      setShow(100);
    },
    onError: (e: any) => toast({ title: "Preview failed", description: e?.message, variant: "destructive" }),
  });

  const runMut = useMutation({
    mutationFn: () =>
      apiRequestJson<{ runId: string; summary: Record<string, number>; monthsRecalculated: number }>(
        "POST", "/api/attendance-process/run", { from, to, office }),
    onSuccess: (r) => {
      toast({
        title: "Attendance processed",
        description: `${r.summary.rowsWritten ?? 0} day rows saved, ${r.monthsRecalculated} monthly totals updated.`,
      });
      setPreview(null);
      qc.invalidateQueries({ queryKey: ["/api/attendance-process/runs"] });
      qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0] ?? "").includes("attendance") });
    },
    onError: (e: any) => toast({ title: "Processing failed", description: e?.message, variant: "destructive" }),
  });

  const undoMut = useMutation({
    mutationFn: (id: string) => apiRequestJson<{ deleted: number; restored: number }>("POST", `/api/attendance-process/runs/${id}/undo`),
    onSuccess: (r) => {
      toast({ title: "Run undone", description: `${r.deleted} rows removed, ${r.restored} restored.` });
      qc.invalidateQueries({ queryKey: ["/api/attendance-process/runs"] });
      qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0] ?? "").includes("attendance") });
    },
    onError: (e: any) => toast({ title: "Undo failed", description: e?.message, variant: "destructive" }),
  });

  const filtered = useMemo(() => {
    const s = search.trim().toLowerCase();
    // Days edited by hand are left as they are and not listed in the preview (user 2026-12-29).
    return (preview?.days ?? []).filter(
      (d) =>
        d.result !== "kept (manual edit)" &&
        (!s || d.name.toLowerCase().includes(s) || d.attendanceId.includes(s) || d.date.includes(s)) &&
        (!onlyIssues || d.status !== "Present" || d.notes.length > 0),
    );
  }, [preview, search, onlyIssues]);

  const sum = preview?.summary ?? {};
  const busy = previewMut.isPending || runMut.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-6xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Process Attendance</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-slate-500 -mt-2">
          Builds each employee's daily attendance from machine punches, their shift, public holidays and approved
          leaves, remote work, meetings and late-minute adjustments. Saved days show in the Attendance Report, on each
          employee's own attendance, and in the monthly totals used by Salary. Days from old DRM, manual edits and
          salary-locked months are never changed. Today is not processed.
        </p>

        <AutoProcessCard open={open} />

        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <label className="text-xs font-semibold text-slate-500">From</label>
            <Input type="date" value={from} max={yesterday} onChange={(e) => { setFrom(e.target.value); setPreview(null); }} className="h-8 text-xs w-40" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold text-slate-500">To</label>
            <Input type="date" value={to} max={yesterday} onChange={(e) => { setTo(e.target.value); setPreview(null); }} className="h-8 text-xs w-40" />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold text-slate-500">Office</label>
            <Select value={office} onValueChange={(v) => { setOffice(v); setPreview(null); }}>
              <SelectTrigger className="h-8 text-xs w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                {OFFICES.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <Button className="h-8 text-xs" variant="outline" disabled={busy} onClick={() => previewMut.mutate()}>
            {previewMut.isPending ? "Checking…" : "Preview"}
          </Button>
          <Button
            className="h-8 text-xs bg-[#5c7cfa] hover:bg-[#4c6ef5] text-white"
            disabled={busy || !preview}
            onClick={() => {
              if (window.confirm(`Save attendance for ${office}, ${from} to ${to}? Earlier processed days in this range are replaced.`)) runMut.mutate();
            }}
          >
            {runMut.isPending ? "Processing…" : "Process & Save"}
          </Button>
        </div>
        {(office === "Gujranwala" || office === "Wazirabad") && (
          <p className="text-xs text-amber-700">No machine in this office: working days are marked present at shift times unless an approved full-day leave exists.</p>
        )}

        {previewMut.isPending && <table className="w-full"><tbody><TableRowsSkeleton rows={8} cols={8} /></tbody></table>}

        {preview && !previewMut.isPending && (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2 text-xs">
              <Badge variant="outline">Employees {sum.employees ?? 0}</Badge>
              <Badge variant="outline">Days {sum.days ?? 0}</Badge>
              {["Present", "Late", "Absent", "Leave"].map((k) => sum[k] ? <Badge key={k} variant="outline" className={statusTone[k]}>{k} {sum[k]}</Badge> : null)}
              {["kept (old DRM)", "locked (salary)"].map((k) => sum[k] ? <Badge key={k} variant="outline" className="bg-slate-50">{k} {sum[k]}</Badge> : null)}
            </div>
            <div className="flex items-center gap-3">
              <Input placeholder="Search name, machine ID or date" value={search} onChange={(e) => setSearch(e.target.value)} className="h-8 text-xs max-w-xs" />
              <label className="flex items-center gap-1 text-xs text-slate-600">
                <input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} /> Only late / absent / notes
              </label>
              <span className="text-xs text-slate-500">{filtered.length} rows</span>
            </div>
            <div className="border rounded-sm overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="text-xs">
                    <TableHead>Employee</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Shift</TableHead>
                    <TableHead>In</TableHead>
                    <TableHead>Out</TableHead>
                    <TableHead>Late / Absent</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Notes</TableHead>
                    <TableHead>Save</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.slice(0, show).map((d) => (
                    <TableRow key={`${d.attendanceId}|${d.date}`} className="text-xs">
                      <TableCell className="whitespace-nowrap">
                        {d.name} <span className="text-slate-400">#{d.attendanceId}{d.profiles > 1 ? ` · ${d.profiles} profiles` : ""}</span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{d.date}</TableCell>
                      <TableCell className="whitespace-nowrap text-slate-500">{d.shift}</TableCell>
                      <TableCell>{d.timeIn || "—"}</TableCell>
                      <TableCell>{d.timeOut || "—"}</TableCell>
                      <TableCell className="font-medium">{d.lateAbsent === "True" ? "Absent" : d.lateAbsent}</TableCell>
                      <TableCell><Badge variant="outline" className={statusTone[d.status] ?? ""}>{d.status}</Badge></TableCell>
                      <TableCell className="text-slate-500 max-w-[260px]">{d.notes.join(", ")}</TableCell>
                      <TableCell className="whitespace-nowrap text-slate-500">{d.result === "preview" ? "will save" : d.result}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {filtered.length > show && (
              <Button variant="outline" className="h-7 text-xs" onClick={() => setShow((n) => n + 200)}>Show more ({filtered.length - show} left)</Button>
            )}
          </div>
        )}

        <div className="pt-2 border-t">
          <div className="text-xs font-semibold text-slate-600 mb-1">Recent runs</div>
          {runs.isLoading ? (
            <table className="w-full"><tbody><TableRowsSkeleton rows={3} cols={6} /></tbody></table>
          ) : (runs.data ?? []).length === 0 ? (
            <div className="text-xs text-slate-400">No runs yet.</div>
          ) : (
            <Table>
              <TableBody>
                {(runs.data ?? []).slice(0, 10).map((r) => (
                  <TableRow key={r.id} className="text-xs">
                    <TableCell>#{r.id}</TableCell>
                    <TableCell>{r.office}</TableCell>
                    <TableCell className="whitespace-nowrap">{r.from} → {r.to}</TableCell>
                    <TableCell>{r.rowsWritten} rows · {r.monthsRecalculated} months</TableCell>
                    <TableCell className="whitespace-nowrap text-slate-500">{new Date(r.createdAt).toLocaleString()} {r.actorName ? `· ${r.actorName}` : ""}</TableCell>
                    <TableCell className="text-right">
                      {r.undoneAt ? (
                        <span className="text-slate-400">undone</span>
                      ) : (
                        <Button
                          variant="ghost"
                          className="h-6 text-xs text-red-600"
                          disabled={undoMut.isPending}
                          onClick={() => {
                            if (window.confirm(`Undo run #${r.id}? Its saved days are removed and monthly totals recalculated.`)) undoMut.mutate(r.id);
                          }}
                        >
                          Undo
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
