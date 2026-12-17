import { Fragment, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatCardsSkeleton, TableRowsSkeleton } from "@/components/skeletons";
import { AlertTriangle, Check, ChevronDown, ChevronRight, Download, List, Pencil, X } from "lucide-react";

type Head = { headId: string; code: string; name: string; headDefault: string | null; amount: number; entries: number; overridden: number };
type TypeRow = { expType: string; amount: number; entries: number; heads: Head[] };
type Report = {
  range: { start: string; end: string; months: number };
  total: number; monthlyAverage: number; entries: number;
  types: TypeRow[]; typeNames: string[];
};
type Entry = {
  id: string; date: string; office: string | null; code: string; head_name: string; detail: string | null;
  voucher_number: string | null; amount: number; created_by: string | null;
  exp_type: string; overridden: boolean; head_default: string | null;
};

const UNASSIGNED = "Unassigned";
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

function downloadCsv(r: Report) {
  const rows: (string | number)[][] = [];
  rows.push([`Administrative Expenses Split ${r.range.start} to ${r.range.end} (${r.range.months} months)`]);
  rows.push(["Exp. Type", "SUM of Amount", "Monthly Average", "Entries"]);
  for (const t of r.types) rows.push([t.expType, t.amount, r.range.months ? Math.round(t.amount / r.range.months) : 0, t.entries]);
  rows.push(["Grand Total", r.total, r.monthlyAverage, r.entries]);
  rows.push([]);
  rows.push(["Exp. Type", "Head Code", "Head", "Amount", "Entries"]);
  for (const t of r.types) for (const h of t.heads) rows.push([t.expType, h.code, h.name, h.amount, h.entries]);
  const csv = rows.map((x) => x.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = `admin-expenses-split-${r.range.start}-to-${r.range.end}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function invalidate() {
  queryClient.invalidateQueries({ queryKey: ["/api/audit-reports/admin-expense-split"] });
  queryClient.invalidateQueries({ queryKey: ["/api/audit-reports/admin-expense-split/entries"] });
}

/** Inline Exp. Type editor; empty value = remove the setting. */
function TypeEditor({ value, names, onSave, saving, clearLabel }: {
  value: string; names: string[]; onSave: (v: string) => void; saving: boolean; clearLabel?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(value);
  const [listId] = useState(() => `exp-types-${Math.random().toString(36).slice(2)}`);
  if (!editing) {
    return (
      <button className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground" title="Change Exp. Type"
        onClick={(e) => { e.stopPropagation(); setV(value); setEditing(true); }}>
        <Pencil className="w-3 h-3" />
      </button>
    );
  }
  return (
    <span className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
      <Input list={listId} value={v} onChange={(e) => setV(e.target.value)} className="h-7 w-[170px] text-xs" autoFocus placeholder={clearLabel || "Exp. Type"} />
      <datalist id={listId}>{names.map((n) => <option key={n} value={n} />)}</datalist>
      <button title="Save" disabled={saving} onClick={() => { onSave(v.trim()); setEditing(false); }}><Check className="w-4 h-4 text-emerald-600" /></button>
      <button title="Cancel" onClick={() => setEditing(false)}><X className="w-4 h-4 text-muted-foreground" /></button>
    </span>
  );
}

function EntriesDialog({ open, onClose, range, expType, head, names }: {
  open: boolean; onClose: () => void; range: { start: string; end: string };
  expType: string; head: Head | null; names: string[];
}) {
  const { toast } = useToast();
  const { data, isLoading } = useQuery<{ entries: Entry[] }>({
    queryKey: ["/api/audit-reports/admin-expense-split/entries", range.start, range.end, expType, head?.headId || ""],
    queryFn: async () => {
      const q = new URLSearchParams({ start: range.start, end: range.end, expType });
      if (head) q.set("headId", head.headId);
      return (await apiRequest("GET", `/api/audit-reports/admin-expense-split/entries?${q.toString()}`)).json();
    },
    enabled: open,
  });
  const save = useMutation({
    mutationFn: async (b: { expenseId: string; expType: string }) =>
      (await apiRequest("PUT", "/api/audit-reports/settings/expense-type-entry", b)).json(),
    onSuccess: () => { invalidate(); toast({ title: "Exp. Type saved" }); },
    onError: (e: any) => toast({ title: "Failed to save", description: e?.message, variant: "destructive" }),
  });
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-6xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{expType}{head ? ` · ${head.code} - ${head.name}` : ""} <span className="text-sm font-normal text-muted-foreground">({range.start} to {range.end})</span></DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">Use the pencil to move one entry to another Exp. Type. Leave it empty to go back to the head's default.</p>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead><TableHead>Branch</TableHead><TableHead>Head</TableHead><TableHead>Detail</TableHead>
              <TableHead>Voucher</TableHead><TableHead>Created By</TableHead><TableHead className="text-right">Amount</TableHead><TableHead>Exp. Type</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? <TableRowsSkeleton rows={8} cols={8} /> : (data?.entries || []).length === 0 ? (
              <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground py-6">No entries</TableCell></TableRow>
            ) : data!.entries.map((e) => (
              <TableRow key={e.id} className="text-xs">
                <TableCell className="whitespace-nowrap">{e.date}</TableCell>
                <TableCell>{e.office || "—"}</TableCell>
                <TableCell>{e.code} - {e.head_name}</TableCell>
                <TableCell className="max-w-[320px]">{e.detail || "—"}</TableCell>
                <TableCell>{e.voucher_number || "—"}</TableCell>
                <TableCell>{e.created_by || "—"}</TableCell>
                <TableCell className="text-right">{fmt(e.amount)}</TableCell>
                <TableCell className="whitespace-nowrap">
                  <span className="inline-flex items-center gap-1">
                    {e.exp_type}
                    {e.overridden && <Badge variant="outline" className="text-[10px]">own</Badge>}
                    <TypeEditor value={e.overridden ? e.exp_type : ""} names={names} saving={save.isPending}
                      clearLabel={`Head default: ${e.head_default || UNASSIGNED}`}
                      onSave={(v) => save.mutate({ expenseId: e.id, expType: v })} />
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </DialogContent>
    </Dialog>
  );
}

export default function AdminExpenseSplitPage() {
  const { toast } = useToast();
  const ps = presets();
  const def = ps.find((p) => p.label === "Jan–Jun")!;
  const [start, setStart] = useState(def.start);
  const [end, setEnd] = useState(def.end);
  const [applied, setApplied] = useState({ start: def.start, end: def.end });
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [dialog, setDialog] = useState<{ expType: string; head: Head | null } | null>(null);

  const { data, isLoading, error } = useQuery<Report>({
    queryKey: ["/api/audit-reports/admin-expense-split", applied.start, applied.end],
    queryFn: async () => (await apiRequest("GET", `/api/audit-reports/admin-expense-split?start=${applied.start}&end=${applied.end}`)).json(),
  });

  const saveHead = useMutation({
    mutationFn: async (b: { headId: string; expType: string }) =>
      (await apiRequest("PUT", "/api/audit-reports/settings/expense-type-head", b)).json(),
    onSuccess: () => { invalidate(); toast({ title: "Head default saved" }); },
    onError: (e: any) => toast({ title: "Failed to save", description: e?.message, variant: "destructive" }),
  });

  const unassigned = data?.types.find((t) => t.expType === UNASSIGNED);
  const months = data?.range.months || 0;

  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-6 pb-24 space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-wider text-muted-foreground">Audit Reports</p>
          <h1 className="text-2xl font-bold">Administrative Expenses Split</h1>
          <p className="text-sm text-muted-foreground">Office expenses (3xxxx expense heads) for the selected dates, split by Exp. Type.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div><label className="text-xs text-muted-foreground">Start Date</label><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="w-[160px]" /></div>
          <div><label className="text-xs text-muted-foreground">End Date</label><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className="w-[160px]" /></div>
          <Button onClick={() => setApplied({ start, end })} disabled={!start || !end || start > end}>View</Button>
          <Button variant="outline" onClick={() => data && downloadCsv(data)} disabled={!data}><Download className="w-4 h-4 mr-1" />Excel</Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {ps.map((p) => (
          <Button key={p.label} size="sm" variant={applied.start === p.start && applied.end === p.end ? "default" : "outline"}
            onClick={() => { setStart(p.start); setEnd(p.end); setApplied({ start: p.start, end: p.end }); }}>{p.label}</Button>
        ))}
      </div>

      {unassigned && (
        <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-3 text-sm">
          <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5" />
          <div><b>{fmt(unassigned.amount)}</b> PKR ({unassigned.entries} entries) are on heads with no Exp. Type yet. Open "Unassigned" below and set a default for each head.</div>
        </div>
      )}

      {isLoading ? <StatCardsSkeleton count={3} /> : error ? (
        <div className="text-red-600 text-sm">{(error as any)?.message || "Failed to load the report"}</div>
      ) : data && (
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
          {[
            { label: "Grand Total", v: fmt(data.total) },
            { label: `Monthly Average (÷ ${months} months)`, v: fmt(data.monthlyAverage) },
            { label: "Entries", v: fmt(data.entries) },
          ].map((c) => (
            <Card key={c.label}><CardContent className="p-4"><p className="text-xs text-muted-foreground">{c.label}</p><p className="text-2xl font-bold mt-1">{c.v}</p></CardContent></Card>
          ))}
        </div>
      )}

      <Card>
        <CardHeader><CardTitle className="text-base">Exp. Type {data && <span className="text-sm font-normal text-muted-foreground">· {data.range.start} to {data.range.end}</span>}</CardTitle></CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Exp. Type / Head</TableHead>
                <TableHead className="text-right">SUM of Amount</TableHead>
                <TableHead className="text-right">Monthly Avg</TableHead>
                <TableHead className="text-right">% of Total</TableHead>
                <TableHead className="text-right">Entries</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? <TableRowsSkeleton rows={8} cols={6} /> : data && data.types.length === 0 ? (
                <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground py-8">No expenses in these dates</TableCell></TableRow>
              ) : data?.types.map((t) => {
                const isOpen = open[t.expType] ?? false;
                return (
                  <Fragment key={t.expType}>
                    <TableRow className={`font-semibold cursor-pointer ${t.expType === UNASSIGNED ? "bg-amber-50 dark:bg-amber-950/30" : "bg-muted/60"}`}
                      onClick={() => setOpen((s) => ({ ...s, [t.expType]: !isOpen }))}>
                      <TableCell><span className="inline-flex items-center gap-1">{isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}{t.expType}</span></TableCell>
                      <TableCell className="text-right">{fmt(t.amount)}</TableCell>
                      <TableCell className="text-right">{months ? fmt(t.amount / months) : "—"}</TableCell>
                      <TableCell className="text-right">{data.total ? `${((t.amount / data.total) * 100).toFixed(1)}%` : "—"}</TableCell>
                      <TableCell className="text-right">{fmt(t.entries)}</TableCell>
                      <TableCell className="text-right">
                        <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setDialog({ expType: t.expType, head: null }); }}><List className="w-4 h-4 mr-1" />Entries</Button>
                      </TableCell>
                    </TableRow>
                    {isOpen && t.heads.map((h) => (
                      <TableRow key={`${t.expType}|${h.headId}`} className="text-sm">
                        <TableCell className="pl-8">
                          <span className="inline-flex items-center gap-2 flex-wrap">
                            <span>{h.code} - {h.name}</span>
                            {h.overridden > 0 && <Badge variant="outline" className="text-[10px]">{h.overridden} moved by entry</Badge>}
                            <span className="text-xs text-muted-foreground">default: {h.headDefault || "not set"}</span>
                            <TypeEditor value={h.headDefault || ""} names={data.typeNames} saving={saveHead.isPending}
                              onSave={(v) => saveHead.mutate({ headId: h.headId, expType: v })} />
                          </span>
                        </TableCell>
                        <TableCell className="text-right">{fmt(h.amount)}</TableCell>
                        <TableCell className="text-right text-muted-foreground">{months ? fmt(h.amount / months) : "—"}</TableCell>
                        <TableCell className="text-right text-muted-foreground">{data.total ? `${((h.amount / data.total) * 100).toFixed(1)}%` : "—"}</TableCell>
                        <TableCell className="text-right">{fmt(h.entries)}</TableCell>
                        <TableCell className="text-right">
                          <Button size="sm" variant="ghost" onClick={() => setDialog({ expType: t.expType, head: h })}><List className="w-4 h-4" /></Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </Fragment>
                );
              })}
              {data && data.types.length > 0 && (
                <TableRow className="font-bold border-t-2">
                  <TableCell>Grand Total</TableCell>
                  <TableCell className="text-right">{fmt(data.total)}</TableCell>
                  <TableCell className="text-right">{fmt(data.monthlyAverage)}</TableCell>
                  <TableCell className="text-right">100%</TableCell>
                  <TableCell className="text-right">{fmt(data.entries)}</TableCell>
                  <TableCell />
                </TableRow>
              )}
            </TableBody>
          </Table>
          <p className="text-xs text-muted-foreground mt-3">
            Exp. Type of an entry = the type set on that entry, else its head's default type, else Unassigned.
            Monthly Average = total ÷ months in the dates (the sheet's "÷ 6" for Jan–Jun).
          </p>
        </CardContent>
      </Card>

      {dialog && data && (
        <EntriesDialog open={!!dialog} onClose={() => setDialog(null)} range={applied}
          expType={dialog.expType} head={dialog.head} names={data.typeNames} />
      )}
    </div>
  );
}
