// DRM Setting -> Scheduled Jobs: the old DRM cron jobs, managed by admins.
// Jobs (type + schedule + template + recipients + on/off + active-from), Email Templates
// (by audience format, with the job type's variables), and Run History.
// API: backend/src/server/routes/scheduled-jobs-routes.ts
import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { RoleGroupedUserSelect } from "@/components/role-grouped-user-select";
import { TableRowsSkeleton } from "@/components/skeletons";
import { AlertTriangle, CalendarClock, Eye, FileText, Globe, History, Mail, Paperclip, Pencil, Play, Plus, Search, Send, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";

const API = "/api/scheduled-jobs";
const TPL = "/api/email-templates";

type JobOption = { key: string; label: string; type: "select" | "number" | "text"; choices?: string[]; default?: any };
type JobTypeMeta = {
  key: string; label: string; description: string; audience: string; replaces?: string; defaultCron: string; defaultName: string; ready: boolean;
  options?: JobOption[]; variables: { name: string; description: string }[];
  defaultTemplate: { name: string; subject: string; body: string };
};
type Meta = { smtpConfigured: boolean; audiences: string[]; jobTypes: JobTypeMeta[] };
type Recipients = { emails?: string[]; cc?: string[]; bcc?: string[]; userIds?: string[] };
type Job = {
  id: string; job_type: string; job_label: string; name: string; description: string | null; cron: string; is_active: boolean;
  active_from: string | null; template_id: string | null; template_name: string | null; recipients: Recipients; options: Record<string, any>;
  last_run_at: string | null; last_status: string | null; next_run: string | null;
};
type Template = { id: string; name: string; audience: string; job_type: string | null; subject: string; body_html: string; is_active: boolean; used_by: number; updated_at: string };
type Run = {
  id: number; job_id: string; job_name: string | null; trigger: string; status: string; emails_sent: number; emails_failed: number;
  summary: string | null; error: string | null; started_at: string; finished_at: string | null; triggered_by_name: string | null;
};
type Preview = { to: string[]; cc: string[]; subject: string; html: string; missing: string[]; attachments?: string[] };
type RunResult = { runId: number; status: string; summary: string; sent: number; failed: number; notSent: number; previews: Preview[]; error?: string };
type UserOption = { id: string; fullName: string; email?: string; isDeactive?: boolean };

const AUDIENCE_LABEL: Record<string, string> = { employee: "Employee", management: "Management", customer: "Customer", user: "User" };
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

async function readError(res: Response, fallback: string) {
  try { return (await res.json())?.error || fallback; } catch { return fallback; }
}
async function api<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await apiRequest(method, url, body);
  if (!res.ok) throw new Error(await readError(res, "Request failed"));
  return res.json();
}

function pkt(iso: string | null | undefined, withTime = true) {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Karachi", day: "2-digit", month: "short", year: "numeric",
    ...(withTime ? { hour: "numeric", minute: "2-digit", hour12: true } : {}),
  }).format(new Date(iso));
}

// ─── Schedule builder (stores a cron string, Pakistan time) ─────
type Freq = "daily" | "monsat" | "weekly" | "monthly" | "quarterly" | "hourly" | "custom";
type Sched = { freq: Freq; time: string; dow: number; dom: number; minute: number; custom: string };

function toCron(s: Sched): string {
  const [h, m] = s.time.split(":").map((x) => Number(x) || 0);
  switch (s.freq) {
    case "daily": return `${m} ${h} * * *`;
    case "monsat": return `${m} ${h} * * 1-6`;
    case "weekly": return `${m} ${h} * * ${s.dow}`;
    case "monthly": return `${m} ${h} ${s.dom} * *`;
    case "quarterly": return `${m} ${h} 1 1,4,7,10 *`;
    case "hourly": return `${s.minute} * * * *`;
    default: return s.custom.trim();
  }
}
function fromCron(c: string): Sched {
  const base: Sched = { freq: "custom", time: "17:00", dow: 1, dom: 1, minute: 0, custom: c };
  const f = c.trim().split(/\s+/);
  if (f.length !== 5) return base;
  const [mi, h, dom, mon, dow] = f;
  const num = (x: string) => /^\d+$/.test(x);
  const time = num(mi) && num(h) ? `${h.padStart(2, "0")}:${mi.padStart(2, "0")}` : base.time;
  if (num(mi) && h === "*" && dom === "*" && mon === "*" && dow === "*") return { ...base, freq: "hourly", minute: Number(mi) };
  if (!(num(mi) && num(h))) return base;
  if (dom === "*" && mon === "*" && dow === "*") return { ...base, freq: "daily", time };
  if (dom === "*" && mon === "*" && dow === "1-6") return { ...base, freq: "monsat", time };
  if (dom === "*" && mon === "*" && num(dow)) return { ...base, freq: "weekly", time, dow: Number(dow) % 7 };
  if (num(dom) && mon === "*" && dow === "*") return { ...base, freq: "monthly", time, dom: Number(dom) };
  if (dom === "1" && mon === "1,4,7,10" && dow === "*") return { ...base, freq: "quarterly", time };
  return base;
}
function describeCron(c: string): string {
  const s = fromCron(c);
  const t = (() => { const [h, m] = s.time.split(":").map(Number); const d = new Date(2000, 0, 1, h, m); return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }); })();
  switch (s.freq) {
    case "daily": return `Every day at ${t}`;
    case "monsat": return `Mon–Sat at ${t}`;
    case "weekly": return `Every ${DAYS[s.dow]} at ${t}`;
    case "monthly": return `Monthly on day ${s.dom} at ${t}`;
    case "quarterly": return `1st day of each quarter at ${t}`;
    case "hourly": return `Every hour at :${String(s.minute).padStart(2, "0")}`;
    default: return `Custom: ${c}`;
  }
}

/** datetime-local (Pakistan time) <-> ISO */
function pktInputToIso(v: string): string | null { return v ? new Date(`${v}:00+05:00`).toISOString() : null; }
function isoToPktInput(iso: string | null): string {
  if (!iso) return "";
  return new Date(new Date(iso).getTime() + 5 * 3600_000).toISOString().slice(0, 16);
}

function StatusBadge({ status, label }: { status: string | null; label?: string }) {
  if (!status) return <span className="text-slate-400">—</span>;
  const cls: Record<string, string> = {
    success: "bg-emerald-50 text-emerald-700", partial: "bg-amber-50 text-amber-700", failed: "bg-rose-50 text-rose-700",
    skipped: "bg-slate-100 text-slate-600", running: "bg-sky-50 text-sky-700",
  };
  return <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium capitalize", cls[status] || "bg-slate-100")}>{label ?? status}</span>;
}

function EmailFrame({ html, className }: { html: string; className?: string }) {
  return <iframe title="Email preview" sandbox="" srcDoc={html} className={cn("w-full rounded border border-slate-200 bg-white", className)} />;
}

function EmailList({ label, value, onChange, placeholder }: { label: string; value: string[]; onChange: (v: string[]) => void; placeholder: string }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const items = draft.split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter((x) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(x));
    if (items.length) onChange(Array.from(new Set([...value, ...items])));
    setDraft("");
  };
  return (
    <div className="space-y-1.5">
      <Label className="text-[13px]">{label}</Label>
      <div className="flex flex-wrap gap-1.5">
        {value.map((e) => (
          <span key={e} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[12px] dark:bg-zinc-800">
            {e}<button type="button" onClick={() => onChange(value.filter((x) => x !== e))}><X className="h-3 w-3" /></button>
          </span>
        ))}
      </div>
      <div className="flex gap-2">
        <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={placeholder} className="h-9 text-[13px]"
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} onBlur={add} />
        <Button type="button" variant="outline" className="h-9" onClick={add}><Plus className="h-4 w-4" /></Button>
      </div>
    </div>
  );
}

// ─── Run result dialog (dry run / test / run now) ──────────────
function RunResultDialog({ result, onClose }: { result: RunResult | null; onClose: () => void }) {
  const [i, setI] = useState(0);
  if (!result) return null;
  const p = result.previews[Math.min(i, result.previews.length - 1)];
  return (
    <Dialog open onOpenChange={(o) => { if (!o) { setI(0); onClose(); } }}>
      <DialogContent className="max-w-4xl">
        <DialogHeader><DialogTitle className="flex items-center gap-2">Result <StatusBadge status={result.status} /></DialogTitle></DialogHeader>
        <div className="space-y-3 text-[13px]">
          <div>{result.summary}</div>
          {result.error && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">{result.error}</div>}
          {p ? (
            <>
              {result.previews.length > 1 && (
                <div className="flex flex-wrap gap-1">
                  {result.previews.map((_, k) => (
                    <Button key={k} size="sm" variant={k === i ? "default" : "outline"} className="h-7" onClick={() => setI(k)}>Email {k + 1}</Button>
                  ))}
                </div>
              )}
              <div className="grid gap-1 rounded border border-slate-200 p-2 text-[12px] dark:border-zinc-800">
                <div><span className="text-slate-500">To:</span> {p.to.length ? p.to.join(", ") : <span className="text-rose-600">no recipient</span>}</div>
                {p.cc.length > 0 && <div><span className="text-slate-500">CC:</span> {p.cc.join(", ")}</div>}
                <div><span className="text-slate-500">Subject:</span> <b>{p.subject}</b></div>
                {p.attachments?.length ? (
                  <div><span className="text-slate-500">Attachment:</span> <Paperclip className="mx-1 inline h-3.5 w-3.5" />{p.attachments.join(", ")}</div>
                ) : null}
                {p.missing.length > 0 && (
                  <div className="text-amber-700"><AlertTriangle className="mr-1 inline h-3.5 w-3.5" />Unknown variables (shown empty): {p.missing.join(", ")}</div>
                )}
              </div>
              <EmailFrame html={p.html} className="h-[55vh]" />
            </>
          ) : <div className="text-slate-500">No email was prepared.</div>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── Jobs tab ──────────────────────────────────────────────────
type JobForm = {
  job_type: string; name: string; description: string; sched: Sched; template_id: string; options: Record<string, any>;
  recipients: Required<Recipients>; active_from: string;
};

function JobsTab({ meta, templates, users }: { meta: Meta; templates: Template[]; users: UserOption[] }) {
  const { toast } = useToast();
  const [editing, setEditing] = useState<Job | "new" | null>(null);
  const [form, setForm] = useState<JobForm | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  const [confirm, setConfirm] = useState<{ job: Job; action: "now" | "delete" | "activate" } | null>(null);
  const [testFor, setTestFor] = useState<Job | null>(null);
  const [testTo, setTestTo] = useState("");

  const jobsQ = useQuery<Job[]>({ queryKey: [API], queryFn: () => api("GET", API) });
  const typeOf = (k: string) => meta.jobTypes.find((t) => t.key === k);
  const userName = useMemo(() => new Map(users.map((u) => [u.id, u.fullName])), [users]);
  const refresh = () => { queryClient.invalidateQueries({ queryKey: [API] }); queryClient.invalidateQueries({ queryKey: [TPL] }); queryClient.invalidateQueries({ queryKey: [API, "runs"] }); };

  const openNew = () => {
    const t = meta.jobTypes.find((x) => x.ready) || meta.jobTypes[0];
    setEditing("new");
    setForm({
      job_type: t?.key || "", name: t?.defaultName || "", description: "", sched: fromCron(t?.defaultCron || "0 17 * * 1-6"),
      template_id: "", options: Object.fromEntries((t?.options || []).map((o) => [o.key, o.default])),
      recipients: { emails: [], cc: [], bcc: [], userIds: [] }, active_from: "",
    });
  };
  const openEdit = (j: Job) => {
    setEditing(j);
    setForm({
      job_type: j.job_type, name: j.name, description: j.description || "", sched: fromCron(j.cron), template_id: j.template_id || "",
      options: { ...j.options },
      recipients: { emails: j.recipients?.emails || [], cc: j.recipients?.cc || [], bcc: j.recipients?.bcc || [], userIds: j.recipients?.userIds || [] },
      active_from: isoToPktInput(j.active_from),
    });
  };

  const save = useMutation({
    mutationFn: async () => {
      if (!form) return;
      const body = {
        job_type: form.job_type, name: form.name, description: form.description, cron: toCron(form.sched),
        template_id: form.template_id || null, options: form.options, recipients: form.recipients, active_from: pktInputToIso(form.active_from),
      };
      return editing === "new" ? api("POST", API, body) : api("PATCH", `${API}/${(editing as Job).id}`, body);
    },
    onSuccess: () => { toast({ title: editing === "new" ? "Job created (Inactive)" : "Job saved" }); setEditing(null); refresh(); },
    onError: (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" }),
  });
  const toggle = useMutation({
    mutationFn: (v: { job: Job; on: boolean }) => api("PATCH", `${API}/${v.job.id}`, { is_active: v.on }),
    onSuccess: (_d, v) => { toast({ title: v.on ? "Job activated" : "Job deactivated" }); refresh(); },
    onError: (e: any) => toast({ title: "Could not update", description: e?.message, variant: "destructive" }),
  });
  const remove = useMutation({
    mutationFn: (j: Job) => api("DELETE", `${API}/${j.id}`),
    onSuccess: () => { toast({ title: "Job deleted" }); refresh(); },
    onError: (e: any) => toast({ title: "Could not delete", description: e?.message, variant: "destructive" }),
  });
  const run = useMutation({
    mutationFn: (v: { job: Job; mode: "dry" | "test" | "now"; testTo?: string }) =>
      api<RunResult>("POST", `${API}/${v.job.id}/run`, { mode: v.mode, testTo: v.testTo }),
    onSuccess: (r) => { setResult(r); refresh(); },
    onError: (e: any) => toast({ title: "Run failed", description: e?.message, variant: "destructive" }),
  });

  const type = form ? typeOf(form.job_type) : undefined;
  const tplChoices = templates.filter((t) => !type || t.audience === type.audience);
  const cronPreview = form ? toCron(form.sched) : "";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12px] text-slate-500">
          Times are Pakistan time. New jobs start <b>Inactive</b>. Use <b>Dry run</b> to see the email without sending, <b>Test</b> to send it only to yourself.
        </p>
        <Button onClick={openNew} className="h-9 bg-emerald-600 text-[13px] hover:bg-emerald-700"><Plus className="mr-1 h-4 w-4" />Add job</Button>
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-100 dark:border-zinc-800">
        <Table>
          <TableHeader className="bg-[#f1f5f9] dark:bg-zinc-800">
            <TableRow className="hover:bg-transparent">
              {["Job", "Schedule", "Template", "Recipients", "Active from", "Next run", "Last run", "Active", ""].map((h) => (
                <TableHead key={h} className="text-[12px] font-bold">{h}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {jobsQ.isLoading ? <TableRowsSkeleton rows={4} cols={9} /> : jobsQ.isError ? (
              <TableRow><TableCell colSpan={9} className="py-8 text-center text-[13px] text-rose-500">{(jobsQ.error as Error).message}</TableCell></TableRow>
            ) : !jobsQ.data?.length ? (
              <TableRow><TableCell colSpan={9} className="py-8 text-center text-[13px] text-slate-500">No jobs yet. Click "Add job".</TableCell></TableRow>
            ) : jobsQ.data.map((j) => {
              const rc = (j.recipients?.emails?.length || 0) + (j.recipients?.userIds?.length || 0);
              const waiting = j.is_active && j.active_from && new Date(j.active_from) > new Date();
              return (
                <TableRow key={j.id} className="text-[13px]">
                  <TableCell>
                    <div className="font-medium">{j.name}</div>
                    <div className="text-[11px] text-slate-500">{j.job_label}</div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{describeCron(j.cron)}</TableCell>
                  <TableCell>{j.template_name || <span className="text-rose-600">none</span>}</TableCell>
                  <TableCell>{rc ? `${rc} recipient${rc > 1 ? "s" : ""}` : <span className="text-rose-600">none</span>}{j.recipients?.cc?.length ? ` + ${j.recipients.cc.length} CC` : ""}</TableCell>
                  <TableCell className="whitespace-nowrap">{j.active_from ? pkt(j.active_from) : "Immediately"}</TableCell>
                  <TableCell className="whitespace-nowrap">{j.is_active ? (waiting ? <span className="text-amber-700">after {pkt(j.active_from)}</span> : pkt(j.next_run)) : <span className="text-slate-400">off</span>}</TableCell>
                  <TableCell className="whitespace-nowrap">{j.last_run_at ? <><div>{pkt(j.last_run_at)}</div><StatusBadge status={j.last_status} /></> : "—"}</TableCell>
                  <TableCell>
                    <Switch checked={j.is_active} disabled={toggle.isPending}
                      onCheckedChange={(on) => (on ? setConfirm({ job: j, action: "activate" }) : toggle.mutate({ job: j, on: false }))} />
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="outline" className="h-8 text-[12px]" disabled={run.isPending} onClick={() => run.mutate({ job: j, mode: "dry" })}>
                        <Eye className="mr-1 h-3.5 w-3.5" />Dry run
                      </Button>
                      <Button size="sm" variant="outline" className="h-8 text-[12px]" disabled={run.isPending} onClick={() => { setTestFor(j); setTestTo(""); }}>
                        <Send className="mr-1 h-3.5 w-3.5" />Test
                      </Button>
                      <Button size="sm" variant="outline" className="h-8" title="Run now (sends to recipients)" disabled={run.isPending} onClick={() => setConfirm({ job: j, action: "now" })}>
                        <Play className="h-3.5 w-3.5" />
                      </Button>
                      <Button size="sm" variant="outline" className="h-8" onClick={() => openEdit(j)}><Pencil className="h-3.5 w-3.5" /></Button>
                      <Button size="sm" variant="outline" className="h-8 text-red-600" onClick={() => setConfirm({ job: j, action: "delete" })}><Trash2 className="h-3.5 w-3.5" /></Button>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      {run.isPending && <div className="text-[12px] text-slate-500">Running… collecting data, this can take a few seconds.</div>}

      {/* add / edit */}
      <Dialog open={!!editing && !!form} onOpenChange={(o) => { if (!o) setEditing(null); }}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader><DialogTitle>{editing === "new" ? "Add scheduled job" : "Edit scheduled job"}</DialogTitle></DialogHeader>
          {form && (
            <div className="space-y-4 py-1 text-[13px]">
              <div className="space-y-1.5">
                <Label className="text-[13px]">Job type</Label>
                <Select value={form.job_type} disabled={editing !== "new"} onValueChange={(v) => {
                  const t = typeOf(v);
                  setForm({ ...form, job_type: v, name: t?.defaultName || form.name, sched: fromCron(t?.defaultCron || toCron(form.sched)), template_id: "",
                    options: Object.fromEntries((t?.options || []).map((o) => [o.key, o.default])) });
                }}>
                  <SelectTrigger className="h-9"><SelectValue placeholder="Choose…" /></SelectTrigger>
                  <SelectContent>{meta.jobTypes.map((t) => (
                    <SelectItem key={t.key} value={t.key} disabled={!t.ready}>{t.label}{t.ready ? "" : " (coming soon)"}</SelectItem>
                  ))}</SelectContent>
                </Select>
                {type && (
                  <p className="text-[11px] text-slate-500">
                    {type.description} Format: <b>{AUDIENCE_LABEL[type.audience]}</b>.{type.replaces ? ` Replaces old DRM: ${type.replaces}.` : ""}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label className="text-[13px]">Name</Label>
                <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="h-9" />
              </div>
              {(type?.options || []).length > 0 && (
                <div className="grid grid-cols-2 gap-3">
                  {type!.options!.map((o) => (
                    <div key={o.key} className="space-y-1.5">
                      <Label className="text-[13px]">{o.label}</Label>
                      {o.type === "select" ? (
                        <Select value={String(form.options[o.key] ?? o.default)} onValueChange={(v) => setForm({ ...form, options: { ...form.options, [o.key]: v } })}>
                          <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                          <SelectContent>{o.choices!.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
                        </Select>
                      ) : (
                        <Input type={o.type === "number" ? "number" : "text"} className="h-9" value={form.options[o.key] ?? ""}
                          onChange={(e) => setForm({ ...form, options: { ...form.options, [o.key]: e.target.value } })} />
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* schedule */}
              <div className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-zinc-800">
                <Label className="flex items-center gap-1.5 text-[13px]"><CalendarClock className="h-4 w-4" />When (Pakistan time)</Label>
                <div className="flex flex-wrap items-center gap-2">
                  <Select value={form.sched.freq} onValueChange={(v) => setForm({ ...form, sched: { ...form.sched, freq: v as Freq, custom: toCron(form.sched) } })}>
                    <SelectTrigger className="h-9 w-48"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="daily">Every day</SelectItem>
                      <SelectItem value="monsat">Monday – Saturday</SelectItem>
                      <SelectItem value="weekly">Once a week</SelectItem>
                      <SelectItem value="monthly">Once a month</SelectItem>
                      <SelectItem value="quarterly">Start of each quarter</SelectItem>
                      <SelectItem value="hourly">Every hour</SelectItem>
                      <SelectItem value="custom">Custom (cron)</SelectItem>
                    </SelectContent>
                  </Select>
                  {form.sched.freq === "weekly" && (
                    <Select value={String(form.sched.dow)} onValueChange={(v) => setForm({ ...form, sched: { ...form.sched, dow: Number(v) } })}>
                      <SelectTrigger className="h-9 w-28"><SelectValue /></SelectTrigger>
                      <SelectContent>{DAYS.map((d, i) => <SelectItem key={d} value={String(i)}>{d}</SelectItem>)}</SelectContent>
                    </Select>
                  )}
                  {form.sched.freq === "monthly" && (
                    <Input type="number" min={1} max={31} className="h-9 w-24" value={form.sched.dom}
                      onChange={(e) => setForm({ ...form, sched: { ...form.sched, dom: Math.min(31, Math.max(1, Number(e.target.value) || 1)) } })} />
                  )}
                  {form.sched.freq === "hourly" ? (
                    <span className="flex items-center gap-1">at minute
                      <Input type="number" min={0} max={59} className="h-9 w-20" value={form.sched.minute}
                        onChange={(e) => setForm({ ...form, sched: { ...form.sched, minute: Math.min(59, Math.max(0, Number(e.target.value) || 0)) } })} />
                    </span>
                  ) : form.sched.freq === "custom" ? (
                    <Input className="h-9 w-48 font-mono" value={form.sched.custom} placeholder="7 17 * * 1-6"
                      onChange={(e) => setForm({ ...form, sched: { ...form.sched, custom: e.target.value } })} />
                  ) : (
                    <Input type="time" className="h-9 w-32" value={form.sched.time} onChange={(e) => setForm({ ...form, sched: { ...form.sched, time: e.target.value } })} />
                  )}
                </div>
                <p className="text-[11px] text-slate-500">{describeCron(cronPreview)} <span className="font-mono">({cronPreview})</span></p>
              </div>

              <div className="space-y-1.5">
                <Label className="text-[13px]">Start sending from (optional)</Label>
                <Input type="datetime-local" className="h-9 w-64" value={form.active_from} onChange={(e) => setForm({ ...form, active_from: e.target.value })} />
                <p className="text-[11px] text-slate-500">
                  Switch-over day: even when the job is Active it sends nothing before this time. Turn the same cron off on the old server for that day.
                </p>
              </div>

              <div className="space-y-1.5">
                <Label className="text-[13px]">Email template</Label>
                <Select value={form.template_id || "default"} onValueChange={(v) => setForm({ ...form, template_id: v === "default" ? "" : v })}>
                  <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {editing === "new" && <SelectItem value="default">Create the default template for this job</SelectItem>}
                    {tplChoices.map((t) => <SelectItem key={t.id} value={t.id}>{t.name} ({AUDIENCE_LABEL[t.audience]})</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>

              {/* recipients */}
              <div className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-zinc-800">
                <Label className="flex items-center gap-1.5 text-[13px]"><Mail className="h-4 w-4" />Recipients</Label>
                {type && (type.audience === "employee" || type.audience === "customer") && (
                  <p className="text-[11px] text-slate-500">Each {type.audience} gets their own email; the people below get a copy (CC).</p>
                )}
                <div className="space-y-1.5">
                  <Label className="text-[13px]">DRM users</Label>
                  <div className="flex flex-wrap gap-1.5">
                    {form.recipients.userIds.map((id) => (
                      <span key={id} className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[12px] text-emerald-800">
                        {userName.get(id) || id}
                        <button type="button" onClick={() => setForm({ ...form, recipients: { ...form.recipients, userIds: form.recipients.userIds.filter((x) => x !== id) } })}><X className="h-3 w-3" /></button>
                      </span>
                    ))}
                  </div>
                  <RoleGroupedUserSelect
                    grouped={false}
                    users={users.filter((u) => !u.isDeactive && !form.recipients.userIds.includes(u.id))}
                    value="none"
                    getLabel={(u: any) => `${u.fullName}${u.email ? ` (${u.email})` : ""}`}
                    extraOptions={[{ value: "none", label: "Add a user…" }]}
                    placeholder="Add a user…"
                    className="h-9 text-[13px]"
                    onChange={(v: string) => { if (v && v !== "none") setForm({ ...form, recipients: { ...form.recipients, userIds: [...form.recipients.userIds, v] } }); }}
                  />
                </div>
                <EmailList label="Other email addresses" value={form.recipients.emails} placeholder="name@webexcels.com, press Enter"
                  onChange={(v) => setForm({ ...form, recipients: { ...form.recipients, emails: v } })} />
                <div className="grid gap-3 sm:grid-cols-2">
                  <EmailList label="CC" value={form.recipients.cc} placeholder="optional" onChange={(v) => setForm({ ...form, recipients: { ...form.recipients, cc: v } })} />
                  <EmailList label="BCC" value={form.recipients.bcc} placeholder="optional" onChange={(v) => setForm({ ...form, recipients: { ...form.recipients, bcc: v } })} />
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
            <Button disabled={save.isPending || !form?.job_type || !form?.name.trim()} onClick={() => save.mutate()} className="bg-emerald-600 hover:bg-emerald-700">
              {save.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* test send */}
      <Dialog open={!!testFor} onOpenChange={(o) => { if (!o) setTestFor(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Test send: {testFor?.name}</DialogTitle></DialogHeader>
          <div className="space-y-2 text-[13px]">
            <p className="text-slate-500">Sends the real email (with today's data) only to this address, with [TEST] in the subject. Leave empty to use your own DRM email.</p>
            <Input value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="your@email.com" className="h-9" />
            {!meta.smtpConfigured && <p className="text-amber-700">SMTP is not configured yet, so the test will show the email but not deliver it.</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTestFor(null)}>Cancel</Button>
            <Button disabled={run.isPending} onClick={() => { const j = testFor!; setTestFor(null); run.mutate({ job: j, mode: "test", testTo }); }}>
              <Send className="mr-1 h-4 w-4" />Send test
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!confirm} onOpenChange={(o) => { if (!o) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.action === "delete" ? "Delete job?" : confirm?.action === "now" ? "Run now and send?" : "Activate job?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.action === "delete" && `"${confirm.job.name}" and its run history will be deleted. Its template stays.`}
              {confirm?.action === "now" && `"${confirm.job.name}" will run now and email its real recipients.`}
              {confirm?.action === "activate" && (
                <>“{confirm.job.name}” will send automatically: {describeCron(confirm.job.cron)}
                  {confirm.job.active_from ? `, starting ${pkt(confirm.job.active_from)}` : ", starting now"}.
                  {" "}Make sure the same cron is switched off on the old DRM server, or people will get two emails.</>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={confirm?.action === "delete" ? "bg-red-600 hover:bg-red-700" : ""}
              onClick={() => {
                if (!confirm) return;
                if (confirm.action === "delete") remove.mutate(confirm.job);
                else if (confirm.action === "now") run.mutate({ job: confirm.job, mode: "now" });
                else toggle.mutate({ job: confirm.job, on: true });
                setConfirm(null);
              }}
            >
              {confirm?.action === "delete" ? "Delete" : confirm?.action === "now" ? "Run and send" : "Activate"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <RunResultDialog result={result} onClose={() => setResult(null)} />
    </div>
  );
}

// ─── Templates tab ─────────────────────────────────────────────
type TplForm = { id?: string; name: string; audience: string; job_type: string; subject: string; body_html: string; is_active: boolean };

function TemplatesTab({ meta }: { meta: Meta }) {
  const { toast } = useToast();
  const [form, setForm] = useState<TplForm | null>(null);
  const [preview, setPreview] = useState<{ subject: string; html: string; missing: string[] } | null>(null);
  const [del, setDel] = useState<Template | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const tplQ = useQuery<Template[]>({ queryKey: [TPL], queryFn: () => api("GET", TPL) });
  const type = form ? meta.jobTypes.find((t) => t.key === form.job_type) : undefined;

  const save = useMutation({
    mutationFn: () => form!.id ? api("PATCH", `${TPL}/${form!.id}`, form) : api("POST", TPL, form),
    onSuccess: () => { toast({ title: "Template saved" }); setForm(null); queryClient.invalidateQueries({ queryKey: [TPL] }); queryClient.invalidateQueries({ queryKey: [API] }); },
    onError: (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" }),
  });
  const remove = useMutation({
    mutationFn: (t: Template) => api("DELETE", `${TPL}/${t.id}`),
    onSuccess: () => { toast({ title: "Template deleted" }); queryClient.invalidateQueries({ queryKey: [TPL] }); },
    onError: (e: any) => toast({ title: "Could not delete", description: e?.message, variant: "destructive" }),
  });
  const doPreview = useMutation({
    mutationFn: () => api<{ subject: string; html: string; missing: string[] }>("POST", `${TPL}/preview`, form),
    onSuccess: setPreview,
    onError: (e: any) => toast({ title: "Preview failed", description: e?.message, variant: "destructive" }),
  });

  const insertVar = (name: string) => {
    if (!form) return;
    const tag = `{{${name}}}`;
    const el = bodyRef.current;
    if (!el) { setForm({ ...form, body_html: form.body_html + tag }); return; }
    const s = el.selectionStart ?? form.body_html.length, e = el.selectionEnd ?? s;
    setForm({ ...form, body_html: form.body_html.slice(0, s) + tag + form.body_html.slice(e) });
    requestAnimationFrame(() => { el.focus(); el.selectionStart = el.selectionEnd = s + tag.length; });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12px] text-slate-500">
          Write normal text with <span className="font-mono">{"{{variables}}"}</span>. Lists use <span className="font-mono">{"{{#each rows}} … {{/each}}"}</span>. Each job type lists the variables it fills.
        </p>
        <Button className="h-9 bg-emerald-600 text-[13px] hover:bg-emerald-700"
          onClick={() => setForm({ name: "", audience: "management", job_type: meta.jobTypes[0]?.key || "", subject: "", body_html: "", is_active: true })}>
          <Plus className="mr-1 h-4 w-4" />Add template
        </Button>
      </div>
      <div className="overflow-x-auto rounded-lg border border-slate-100 dark:border-zinc-800">
        <Table>
          <TableHeader className="bg-[#f1f5f9] dark:bg-zinc-800">
            <TableRow className="hover:bg-transparent">
              {["Template", "Format", "For job type", "Subject", "Used by", "Updated", ""].map((h) => <TableHead key={h} className="text-[12px] font-bold">{h}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {tplQ.isLoading ? <TableRowsSkeleton rows={3} cols={7} /> : !tplQ.data?.length ? (
              <TableRow><TableCell colSpan={7} className="py-8 text-center text-[13px] text-slate-500">No templates yet. Adding a job creates its default template.</TableCell></TableRow>
            ) : tplQ.data.map((t) => (
              <TableRow key={t.id} className="text-[13px]">
                <TableCell className="font-medium">{t.name}</TableCell>
                <TableCell><span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] dark:bg-zinc-800">{AUDIENCE_LABEL[t.audience]}</span></TableCell>
                <TableCell className="text-[12px]">
                  {meta.jobTypes.find((j) => j.key === t.job_type)?.label || "—"}
                  {t.job_type && meta.jobTypes.find((j) => j.key === t.job_type)?.ready === false && (
                    <span className="ml-1.5 rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">data coming soon</span>
                  )}
                </TableCell>
                <TableCell className="max-w-[280px] truncate" title={t.subject}>{t.subject}</TableCell>
                <TableCell>{t.used_by} job{t.used_by === 1 ? "" : "s"}</TableCell>
                <TableCell className="whitespace-nowrap">{pkt(t.updated_at)}</TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1">
                    <Button size="sm" variant="outline" className="h-8"
                      onClick={() => setForm({ id: t.id, name: t.name, audience: t.audience, job_type: t.job_type || "", subject: t.subject, body_html: t.body_html, is_active: t.is_active })}>
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button size="sm" variant="outline" className="h-8 text-red-600" onClick={() => setDel(t)}><Trash2 className="h-3.5 w-3.5" /></Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <Dialog open={!!form} onOpenChange={(o) => { if (!o) setForm(null); }}>
        <DialogContent className="max-h-[92vh] max-w-5xl overflow-y-auto">
          <DialogHeader><DialogTitle>{form?.id ? "Edit template" : "Add template"}</DialogTitle></DialogHeader>
          {form && (
            <div className="grid gap-4 lg:grid-cols-[1fr_260px]">
              <div className="space-y-3 text-[13px]">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1.5 sm:col-span-3">
                    <Label className="text-[13px]">Name</Label>
                    <Input className="h-9" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-[13px]">Format</Label>
                    <Select value={form.audience} onValueChange={(v) => setForm({ ...form, audience: v })}>
                      <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                      <SelectContent>{meta.audiences.map((a) => <SelectItem key={a} value={a}>{AUDIENCE_LABEL[a]}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label className="text-[13px]">Data comes from job type</Label>
                    <Select value={form.job_type || "none"} onValueChange={(v) => {
                      const t = meta.jobTypes.find((x) => x.key === v);
                      setForm({ ...form, job_type: v === "none" ? "" : v, audience: t?.audience || form.audience });
                    }}>
                      <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">— none —</SelectItem>
                        {meta.jobTypes.map((t) => <SelectItem key={t.key} value={t.key}>{t.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label className="text-[13px]">Subject</Label>
                  <Input className="h-9" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label className="text-[13px]">Body (HTML)</Label>
                    {type && !form.id && (
                      <Button type="button" variant="ghost" className="h-auto p-0 text-[12px] text-emerald-700 underline-offset-2 hover:underline"
                        onClick={() => setForm({ ...form, subject: form.subject || type.defaultTemplate.subject, body_html: type.defaultTemplate.body })}>
                        Start from the default layout
                      </Button>
                    )}
                  </div>
                  <Textarea ref={bodyRef} rows={16} className="font-mono text-[12px]" value={form.body_html} onChange={(e) => setForm({ ...form, body_html: e.target.value })} />
                </div>
                <div className="flex items-center gap-2">
                  <Switch checked={form.is_active} onCheckedChange={(v) => setForm({ ...form, is_active: v })} />
                  <span>Active</span>
                </div>
              </div>
              <div className="space-y-2">
                <div className="text-[12px] font-semibold">Variables {type ? `(${type.label})` : ""}</div>
                {!type ? <p className="text-[11px] text-slate-500">Choose a job type to see its variables.</p> : (
                  <div className="max-h-[55vh] space-y-1.5 overflow-y-auto pr-1">
                    {type.variables.map((v) => (
                      <button key={v.name} type="button" onClick={() => insertVar(v.name)}
                        className="block w-full rounded border border-slate-200 px-2 py-1 text-left hover:bg-emerald-50 dark:border-zinc-800 dark:hover:bg-zinc-800">
                        <div className="font-mono text-[11px] text-emerald-700">{`{{${v.name}}}`}</div>
                        <div className="text-[11px] text-slate-500">{v.description}</div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={doPreview.isPending || !form?.body_html} onClick={() => doPreview.mutate()}><Eye className="mr-1 h-4 w-4" />Preview</Button>
            <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
            <Button disabled={save.isPending} onClick={() => save.mutate()} className="bg-emerald-600 hover:bg-emerald-700">{save.isPending ? "Saving…" : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!preview} onOpenChange={(o) => { if (!o) setPreview(null); }}>
        <DialogContent className="max-w-4xl">
          <DialogHeader><DialogTitle>Preview (sample data)</DialogTitle></DialogHeader>
          {preview && (
            <div className="space-y-2 text-[13px]">
              <div><span className="text-slate-500">Subject:</span> <b>{preview.subject}</b></div>
              {preview.missing.length > 0 && <div className="text-amber-700"><AlertTriangle className="mr-1 inline h-3.5 w-3.5" />Unknown variables (shown empty): {preview.missing.join(", ")}</div>}
              <EmailFrame html={preview.html} className="h-[60vh]" />
            </div>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!del} onOpenChange={(o) => { if (!o) setDel(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete template?</AlertDialogTitle>
            <AlertDialogDescription>"{del?.name}" will be deleted. Templates used by a job cannot be deleted.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-red-600 hover:bg-red-700" onClick={() => { if (del) remove.mutate(del); setDel(null); }}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ─── Run history tab ───────────────────────────────────────────
function HistoryTab() {
  const [openRun, setOpenRun] = useState<number | null>(null);
  const runsQ = useQuery<Run[]>({ queryKey: [API, "runs"], queryFn: () => api("GET", `${API}/runs?limit=200`), refetchInterval: 30_000 });
  const detailQ = useQuery<any>({ queryKey: [API, "runs", openRun], queryFn: () => api("GET", `${API}/runs/${openRun}`), enabled: openRun != null });
  const TRIGGER: Record<string, string> = { schedule: "Scheduled", manual: "Run now", dry_run: "Dry run", test: "Test" };
  const preview = detailQ.data?.preview?.[0];

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-lg border border-slate-100 dark:border-zinc-800">
        <Table>
          <TableHeader className="bg-[#f1f5f9] dark:bg-zinc-800">
            <TableRow className="hover:bg-transparent">
              {["Started", "Job", "Trigger", "Status", "Emails", "Summary", "By"].map((h) => <TableHead key={h} className="text-[12px] font-bold">{h}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {runsQ.isLoading ? <TableRowsSkeleton rows={6} cols={7} /> : !runsQ.data?.length ? (
              <TableRow><TableCell colSpan={7} className="py-8 text-center text-[13px] text-slate-500">No runs yet.</TableCell></TableRow>
            ) : runsQ.data.map((r) => (
              <TableRow key={r.id} className="cursor-pointer text-[13px]" onClick={() => setOpenRun(r.id)}>
                <TableCell className="whitespace-nowrap">{pkt(r.started_at)}</TableCell>
                <TableCell>{r.job_name || "(deleted job)"}</TableCell>
                <TableCell>{TRIGGER[r.trigger] || r.trigger}</TableCell>
                <TableCell><StatusBadge status={r.status} /></TableCell>
                <TableCell>{r.emails_sent} sent{r.emails_failed ? <span className="text-rose-600"> · {r.emails_failed} not sent</span> : ""}</TableCell>
                <TableCell className="max-w-[380px] truncate" title={r.error || r.summary || ""}>{r.error ? <span className="text-rose-600">{r.error}</span> : r.summary}</TableCell>
                <TableCell>{r.triggered_by_name || (r.trigger === "schedule" ? "System" : "—")}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <Dialog open={openRun != null} onOpenChange={(o) => { if (!o) setOpenRun(null); }}>
        <DialogContent className="max-h-[92vh] max-w-4xl overflow-y-auto">
          <DialogHeader><DialogTitle className="flex items-center gap-2"><History className="h-4 w-4" />Run #{openRun} {detailQ.data && <StatusBadge status={detailQ.data.status} />}</DialogTitle></DialogHeader>
          {detailQ.isLoading ? <div className="space-y-2"><div className="h-4 w-2/3 animate-pulse rounded bg-slate-100" /><div className="h-40 animate-pulse rounded bg-slate-100" /></div> : detailQ.data && (
            <div className="space-y-3 text-[13px]">
              <div>{detailQ.data.summary}</div>
              {detailQ.data.error && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">{detailQ.data.error}</div>}
              {detailQ.data.emails?.length > 0 && (
                <Table>
                  <TableHeader><TableRow>{["To", "Subject", "Status", "Error"].map((h) => <TableHead key={h} className="text-[12px]">{h}</TableHead>)}</TableRow></TableHeader>
                  <TableBody>
                    {detailQ.data.emails.map((e: any) => (
                      <TableRow key={e.id} className="text-[12px]">
                        <TableCell className="max-w-[240px] truncate" title={e.to_email}>{e.to_email}{e.cc ? <div className="text-slate-400">CC {e.cc}</div> : null}</TableCell>
                        <TableCell className="max-w-[240px] truncate" title={e.subject}>
                          {e.subject}
                          {e.attachments ? <div className="truncate text-slate-400"><Paperclip className="mr-1 inline h-3 w-3" />{e.attachments}</div> : null}
                        </TableCell>
                        <TableCell><StatusBadge status={e.status === "sent" ? "success" : e.status === "failed" ? "failed" : "skipped"} /></TableCell>
                        <TableCell className="text-rose-600">{e.error || ""}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              {preview && (
                <>
                  <div className="text-[12px]"><span className="text-slate-500">Subject:</span> <b>{preview.subject}</b></div>
                  {preview.attachments?.length ? (
                    <div className="text-[12px]"><span className="text-slate-500">Attachment:</span> <Paperclip className="mx-1 inline h-3.5 w-3.5" />{preview.attachments.join(", ")}</div>
                  ) : null}
                  <EmailFrame html={preview.html} className="h-[50vh]" />
                </>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─── Renewal sent log tab ──────────────────────────────────────
type RenewalLogRow = {
  id: number; run_id: number | null; job_name: string | null; company: string | null; domain: string; product_type: string;
  end_date: string; days_before: number; email_to: string | null; cc: string | null; invoice_id: string | null;
  invoice_number: string | null; status: "sent" | "failed" | "not_sent"; error: string | null; sent_at: string;
};
type RenewalLog = {
  rows: RenewalLogRow[];
  totals: { products: number; emails: number; sent: number; failed: number; not_sent: number; with_invoice: number };
};

async function openInvoicePdf(invoiceId: string) {
  const res = await apiRequest("GET", `${API}/invoice-pdf/${encodeURIComponent(invoiceId)}?prefix=renewal`);
  if (!res.ok) throw new Error(await readError(res, "Could not open the invoice"));
  const url = URL.createObjectURL(await res.blob());
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function RenewalLogTab() {
  const { toast } = useToast();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [status, setStatus] = useState("all");
  const [q, setQ] = useState("");
  const [opening, setOpening] = useState<string | null>(null);
  const qs = new URLSearchParams();
  if (from) qs.set("from", from);
  if (to) qs.set("to", to);
  if (status !== "all") qs.set("status", status);
  if (q.trim()) qs.set("q", q.trim());
  const logQ = useQuery<RenewalLog>({
    queryKey: [API, "renewal-log", qs.toString()],
    queryFn: () => api("GET", `${API}/renewal-log?${qs.toString()}`),
  });
  const t = logQ.data?.totals;
  const TYPE: Record<string, string> = { domain: "Domain", hosting: "Hosting", ssl: "SSL" };
  const STATUS: Record<string, string> = { sent: "success", failed: "failed", not_sent: "skipped" };
  const ddmmyyyy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

  const viewInvoice = async (id: string) => {
    setOpening(id);
    try { await openInvoicePdf(id); } catch (e) {
      toast({ title: "Invoice", description: (e as Error).message, variant: "destructive" });
    } finally { setOpening(null); }
  };

  return (
    <div className="space-y-3">
      <p className="text-[12px] text-slate-500">
        Every domain / hosting / SSL renewal reminder sent to customers (one row per product). A product is not reminded twice
        for the same expiry date and interval. Test and dry runs are not logged here.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1"><Label className="text-[12px]">From</Label><Input type="date" className="h-8 w-[150px]" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div className="grid gap-1"><Label className="text-[12px]">To</Label><Input type="date" className="h-8 w-[150px]" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <div className="grid gap-1">
          <Label className="text-[12px]">Status</Label>
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger className="h-8 w-[130px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              <SelectItem value="sent">Sent</SelectItem>
              <SelectItem value="failed">Failed</SelectItem>
              <SelectItem value="not_sent">Not sent</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1">
          <Label className="text-[12px]">Search</Label>
          <div className="relative">
            <Search className="absolute left-2 top-2 h-4 w-4 text-slate-400" />
            <Input className="h-8 w-[240px] pl-7" placeholder="Domain, company, email, invoice" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
        {(from || to || status !== "all" || q) && (
          <Button size="sm" variant="ghost" className="h-8" onClick={() => { setFrom(""); setTo(""); setStatus("all"); setQ(""); }}><X className="mr-1 h-3.5 w-3.5" />Clear</Button>
        )}
      </div>
      {t && (
        <div className="flex flex-wrap gap-2 text-[12px]">
          {[
            ["Emails", t.emails], ["Products", t.products], ["Sent", t.sent], ["Failed", t.failed], ["Not sent", t.not_sent], ["With invoice PDF", t.with_invoice],
          ].map(([label, v]) => (
            <div key={label as string} className="rounded-md border border-slate-200 px-3 py-1.5 dark:border-zinc-800">
              <span className="text-slate-500">{label}</span> <b>{v as number}</b>
            </div>
          ))}
        </div>
      )}
      <div className="overflow-x-auto rounded-lg border border-slate-100 dark:border-zinc-800">
        <Table>
          <TableHeader className="bg-[#f1f5f9] dark:bg-zinc-800">
            <TableRow className="hover:bg-transparent">
              {["Sent at", "Company", "Domain", "Type", "Expiry", "Reminder", "To", "Invoice", "Status"].map((h) => <TableHead key={h} className="text-[12px] font-bold">{h}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {logQ.isLoading ? <TableRowsSkeleton rows={6} cols={9} /> : logQ.isError ? (
              <TableRow><TableCell colSpan={9} className="py-6 text-center text-[13px] text-rose-600">{(logQ.error as Error).message}</TableCell></TableRow>
            ) : !logQ.data?.rows.length ? (
              <TableRow><TableCell colSpan={9} className="py-8 text-center text-[13px] text-slate-500">No renewal reminders sent yet.</TableCell></TableRow>
            ) : logQ.data.rows.map((r) => (
              <TableRow key={r.id} className="text-[12px]">
                <TableCell className="whitespace-nowrap">{pkt(r.sent_at)}</TableCell>
                <TableCell className="max-w-[200px] truncate" title={r.company || ""}>{r.company || "—"}</TableCell>
                <TableCell className="font-medium">{r.domain}</TableCell>
                <TableCell>{TYPE[r.product_type] || r.product_type}</TableCell>
                <TableCell className="whitespace-nowrap">{ddmmyyyy(r.end_date)}</TableCell>
                <TableCell className="whitespace-nowrap">{r.days_before} day{r.days_before === 1 ? "" : "s"} before</TableCell>
                <TableCell className="max-w-[220px] truncate" title={[r.email_to, r.cc && `CC ${r.cc}`].filter(Boolean).join(" · ")}>{r.email_to || "—"}</TableCell>
                <TableCell>
                  {r.invoice_id ? (
                    <Button size="sm" variant="ghost" className="h-7 px-2 text-[12px]" disabled={opening === r.invoice_id} onClick={() => viewInvoice(r.invoice_id!)}>
                      <Paperclip className="mr-1 h-3.5 w-3.5" />{r.invoice_number}
                    </Button>
                  ) : <span className="text-slate-400">No invoice</span>}
                </TableCell>
                <TableCell title={r.error || ""}>
                  <StatusBadge status={STATUS[r.status] || r.status} label={r.status.replace("_", " ")} />
                  {r.error && <div className="max-w-[200px] truncate text-[11px] text-rose-600">{r.error}</div>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

export default function ScheduledJobsPage() {
  const metaQ = useQuery<Meta>({ queryKey: [API, "meta"], queryFn: () => api("GET", `${API}/meta`) });
  const tplQ = useQuery<Template[]>({ queryKey: [TPL], queryFn: () => api("GET", TPL) });
  const usersQ = useQuery<UserOption[]>({
    queryKey: ["/api/users", "scheduled-jobs-picklist"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/users");
      const body = await res.json();
      const rows = body.users ?? body;
      return (Array.isArray(rows) ? rows : []).map((u: any) => ({
        id: String(u.id), fullName: String(u.fullName || u.name || u.email || u.id), email: u.email, isDeactive: !!u.isDeactive,
      }));
    },
  });

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div>
        <h1 className="flex items-center gap-2 text-lg font-bold"><CalendarClock className="h-5 w-5" />Scheduled Jobs</h1>
        <p className="text-[13px] text-slate-500">Automatic reports and emails that the old DRM sent with cron jobs.</p>
      </div>
      {metaQ.data && !metaQ.data.smtpConfigured && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>Email sending is <b>not set up yet</b> (SMTP password missing on the server). Jobs and dry runs work; emails are logged as "not sent" until it is added.</span>
        </div>
      )}
      {metaQ.isLoading ? <TableRowsSkeleton rows={4} cols={6} /> : metaQ.isError || !metaQ.data ? (
        <div className="rounded border border-rose-200 bg-rose-50 p-3 text-[13px] text-rose-700">{(metaQ.error as Error)?.message || "Failed to load"}</div>
      ) : (
        <Tabs defaultValue="jobs" className="space-y-4">
          <TabsList>
            <TabsTrigger value="jobs"><CalendarClock className="mr-1.5 h-4 w-4" />Jobs</TabsTrigger>
            <TabsTrigger value="templates"><FileText className="mr-1.5 h-4 w-4" />Email Templates</TabsTrigger>
            <TabsTrigger value="history"><History className="mr-1.5 h-4 w-4" />Run History</TabsTrigger>
            <TabsTrigger value="renewal-log"><Globe className="mr-1.5 h-4 w-4" />Renewal Sent Log</TabsTrigger>
          </TabsList>
          <TabsContent value="jobs"><JobsTab meta={metaQ.data} templates={tplQ.data ?? []} users={usersQ.data ?? []} /></TabsContent>
          <TabsContent value="templates"><TemplatesTab meta={metaQ.data} /></TabsContent>
          <TabsContent value="history"><HistoryTab /></TabsContent>
          <TabsContent value="renewal-log"><RenewalLogTab /></TabsContent>
        </Tabs>
      )}
    </div>
  );
}
