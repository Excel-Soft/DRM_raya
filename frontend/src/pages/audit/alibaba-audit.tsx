import { Fragment, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest, apiRequestJson } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatCardsSkeleton, TableRowsSkeleton } from "@/components/skeletons";
import { AlertTriangle, CheckCircle2, Download, Info, Lightbulb, Pencil, Trash2, Upload, XCircle } from "lucide-react";

// Audit Reports → Alibaba Audit Report. Backend: routes/alibaba-audit-routes.ts.
// Upload Alibaba's commission statement (month / quarter / year, all offices or one office),
// then compare it with DRM: contracts, sales persons, office P/L and suggestions.

type Upload = {
  id: string; period_type: string; period_start: string; period_end: string; period_label: string; office: string;
  file_name: string; dollar_rate: number; row_count: number; uploaded_at: string; uploaded_by: string | null;
  commission: number; summary: Record<string, unknown> | null;
};
type Flag = "not_in_drm" | "sales_mismatch" | "receipt_gap" | "partial" | "multi_year" | "refund" | "clawback";
type Contract = {
  contract: string; subContracts: string[]; member: string | null; company: string | null; item: string; renewType: string | null;
  yearType: string | null; aliSales: string | null; firstPayment: string | null; receipt: number; refunds: number; commission: number;
  clawback: number; byCategory: Record<string, number>; periods: string[];
  gm: null | { drmId: string; orderId: string; company: string; package: string; status: string; created: string; packageUsd: number; abDisc: number; amountUsd: number; extraUsd: number };
  person: string; office: string; ourSales: string | null; netPrice: number | null; expected: number | null; receiptGap: number | null;
  impliedAbDisc: number | null; salesMismatch: boolean; flags: Flag[];
};
type Office = {
  office: string; commissionUsd: number; commissionPkr: number; vasIncome: number; salesTeam: number; salesCost: number;
  officeStaff: number; officeCost: number; profit: number; margin: number | null; verdict: string; contracts: number;
  avgNewContractPkr: number; breakEvenNewSales: number;
};
type Report = {
  from: string; to: string; office: string; officeList: string[];
  uploads: { id: string; period: string; office: string; rate: number }[];
  totals: {
    commissionUsd: number; commissionPkr: number; avgRate: number; contracts: number; matched: number; notInDrm: number;
    salesMismatch: number; receiptGaps: number; refunds: number; notPaid: number; salesCost: number; vasIncome: number; profit: number;
  };
  categories: { key: string; label: string; rows: number; commission: number }[];
  statements: {
    id: string; period: string; office: string; file: string; rate: number; rows: number; commission: number;
    summaryTotal: number | null; difference: number | null;
    categories: { key: string; label: string; commission: number; summary: number | null; ok: boolean | null }[];
  }[];
  trend: { period: string; office: string; usd: number; pkr: number; byCategory: Record<string, number> }[];
  offices: Office[];
  people: { key: string; person: string; office: string; mapped: boolean; commission: number; pkr: number; byCategory: Record<string, number>; contracts: number; newCount: number; renewCount: number; mismatches: number; refunds: number }[];
  contracts: Contract[];
  notPaid: { drmId: string; orderId: string; company: string; package: string; created: string; packageUsd: number; abDisc: number; expectedReceipt: number | null; salesPerson: string; office: string; ageDays: number }[];
  rates: { item: string; renewType: string; receipt: number; commission: number; count: number; pct: number | null }[];
  adjustments: { category: string; label: string; event: string | null; amount: number; rows: number }[];
  suggestions: { level: "high" | "medium" | "info"; title: string; detail: string; impactPkr?: number }[];
  plError: string | null;
};

const OFFICES = ["Sialkot", "DHA Raya", "Lahore Gulberg", "Wazirabad", "Gujranwala"];
const CAT_SHORT: Record<string, string> = {
  ggs_common: "GGS Common", ggs_grading: "Grading", kwa_consumption: "KWA P4P", kwa_topup: "KWA Top-up",
  special_incentive: "Incentive", fy24: "FY24", ice: "ICE", bonus_new_renew: "Bonus", quarterly_achievement: "Quarterly",
};
const FLAG_LABEL: Record<Flag, string> = {
  not_in_drm: "Not in DRM", sales_mismatch: "Sales mismatch", receipt_gap: "Receipt gap", partial: "Partial payment",
  multi_year: "Multi-year", refund: "Refund", clawback: "Claw-back",
};
const FLAG_CLS: Record<Flag, string> = {
  not_in_drm: "bg-rose-100 text-rose-700", sales_mismatch: "bg-amber-100 text-amber-800", receipt_gap: "bg-orange-100 text-orange-700",
  partial: "bg-slate-100 text-slate-600", multi_year: "bg-sky-100 text-sky-700", refund: "bg-red-100 text-red-700", clawback: "bg-fuchsia-100 text-fuchsia-700",
};

const usd = (n: number | null | undefined, dp = 0) =>
  n == null ? "—" : `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
const pkr = (n: number | null | undefined) => (n == null ? "—" : `${n < 0 ? "-" : ""}Rs ${Math.round(Math.abs(n)).toLocaleString("en-US")}`);
const pad = (n: number) => String(n).padStart(2, "0");
const ym = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const addM = (s: string, n: number) => { const [y, m] = s.split("-").map(Number); return ym(new Date(y, m - 1 + n, 1)); };
const neg = (n: number) => (n < 0 ? "text-rose-600" : "");

function downloadCsv(name: string, head: string[], rows: (string | number | null)[][]) {
  const csv = [head, ...rows].map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "good" | "bad" }) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</div>
        <div className={cn("mt-1 text-xl font-bold", tone === "good" && "text-emerald-600", tone === "bad" && "text-rose-600")}>{value}</div>
        {sub ? <div className="mt-0.5 text-xs text-slate-500">{sub}</div> : null}
      </CardContent>
    </Card>
  );
}

function UploadPanel({ uploads, onDone }: { uploads: Upload[] | undefined; onDone: () => void }) {
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [periodType, setPeriodType] = useState("month");
  const [periodStart, setPeriodStart] = useState("");
  const [office, setOffice] = useState("All");
  const [rate, setRate] = useState("");
  const [busy, setBusy] = useState(false);

  const send = async (replace: boolean) => {
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    fd.append("periodType", periodType);
    if (periodStart) fd.append("periodStart", periodStart);
    fd.append("office", office);
    if (rate) fd.append("dollarRate", rate);
    if (replace) fd.append("replace", "true");
    setBusy(true);
    try {
      const res = await apiRequest("POST", "/api/audit-reports/alibaba/upload", fd);
      const body = await res.json().catch(() => ({}));
      if (res.status === 409 && body?.code === "DUPLICATE") {
        setBusy(false);
        if (window.confirm(body.error)) return send(true);
        return;
      }
      if (!res.ok) throw new Error(body?.error || "Upload failed");
      toast({
        title: `Uploaded ${body.period} (${body.office === "All" ? "all offices" : body.office})`,
        description: `${body.rows} rows, ${usd(body.commission, 2)} commission${body.matchesSummary === false ? ` — does NOT match the file's Summary (${usd(body.summaryTotal, 2)})` : body.matchesSummary ? " — matches the file's Summary" : ""}. Dollar rate ${body.dollarRate}.`,
        variant: body.matchesSummary === false ? "destructive" : undefined,
      });
      setFile(null);
      if (fileRef.current) fileRef.current.value = "";
      onDone();
    } catch (e: any) {
      toast({ title: "Upload failed", description: e?.message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (u: Upload) => {
    if (!window.confirm(`Delete the ${u.period_label} statement (${u.office === "All" ? "all offices" : u.office})?`)) return;
    const res = await apiRequest("DELETE", `/api/audit-reports/alibaba/uploads/${u.id}`);
    if (!res.ok) return toast({ title: "Delete failed", variant: "destructive" });
    toast({ title: "Statement deleted" });
    onDone();
  };
  const editRate = async (u: Upload) => {
    const v = window.prompt(`Dollar rate for ${u.period_label}`, String(u.dollar_rate ?? ""));
    if (!v) return;
    const res = await apiRequest("PATCH", `/api/audit-reports/alibaba/uploads/${u.id}`, { dollarRate: Number(v) });
    if (!res.ok) return toast({ title: "Could not save the rate", variant: "destructive" });
    onDone();
  };

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Upload Alibaba commission statement</CardTitle>
        <p className="text-xs text-slate-500">
          The .xlsx Alibaba sends (Summary commission + GGS / KWA / bonus / quarterly sheets). Month is read from the file when left empty.
          Choose an office only if the file is for that office; a channel file ("All offices") is split by each sales person's office.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-6 md:items-end">
          <div className="md:col-span-2">
            <label className="text-xs font-medium text-slate-600">File</label>
            <Input ref={fileRef} type="file" accept=".xlsx,.xls" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600">Period</label>
            <Select value={periodType} onValueChange={setPeriodType}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="month">Month</SelectItem>
                <SelectItem value="quarter">Quarter (3 months)</SelectItem>
                <SelectItem value="year">Year (12 months)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600">{periodType === "month" ? "Month" : "First month"}</label>
            <Input type="month" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} placeholder="From file" />
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600">Office</label>
            <Select value={office} onValueChange={setOffice}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="All">All offices (channel file)</SelectItem>
                {OFFICES.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="flex gap-2">
            <div className="flex-1">
              <label className="text-xs font-medium text-slate-600">Dollar rate</label>
              <Input type="number" step="0.01" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="Auto" />
            </div>
            <Button className="self-end" disabled={!file || busy} onClick={() => send(false)}>
              <Upload className="mr-1 h-4 w-4" /> {busy ? "Reading…" : "Upload"}
            </Button>
          </div>
        </div>

        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Period</TableHead><TableHead>Office</TableHead><TableHead>File</TableHead>
                <TableHead className="text-right">Rows</TableHead><TableHead className="text-right">Commission</TableHead>
                <TableHead>File Summary</TableHead><TableHead className="text-right">Dollar rate</TableHead>
                <TableHead>Uploaded</TableHead><TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {!uploads ? <TableRowsSkeleton rows={3} cols={9} /> : uploads.length === 0 ? (
                <TableRow><TableCell colSpan={9} className="py-6 text-center text-sm text-slate-500">No statement uploaded yet.</TableCell></TableRow>
              ) : uploads.map((u) => {
                const total = Number((u.summary as any)?.["Total commission"]);
                const ok = Number.isFinite(total) ? Math.abs(total - u.commission) < 1 : null;
                return (
                  <TableRow key={u.id}>
                    <TableCell className="font-medium">{u.period_label} <span className="text-xs capitalize text-slate-400">{u.period_type}</span></TableCell>
                    <TableCell>{u.office === "All" ? "All offices" : u.office}</TableCell>
                    <TableCell className="max-w-[220px] truncate text-xs text-slate-500" title={u.file_name}>{u.file_name}</TableCell>
                    <TableCell className="text-right">{u.row_count?.toLocaleString()}</TableCell>
                    <TableCell className={cn("text-right font-semibold", neg(u.commission))}>{usd(u.commission, 2)}</TableCell>
                    <TableCell>
                      {ok == null ? <span className="text-xs text-slate-400">—</span> : ok
                        ? <span className="inline-flex items-center gap-1 text-xs text-emerald-600"><CheckCircle2 className="h-3.5 w-3.5" /> matches</span>
                        : <span className="inline-flex items-center gap-1 text-xs text-rose-600"><XCircle className="h-3.5 w-3.5" /> file says {usd(total, 2)}</span>}
                    </TableCell>
                    <TableCell className="text-right">
                      <button className="inline-flex items-center gap-1 text-slate-700 hover:text-emerald-700" onClick={() => editRate(u)} title="Change the dollar rate">
                        {u.dollar_rate} <Pencil className="h-3 w-3" />
                      </button>
                    </TableCell>
                    <TableCell className="text-xs text-slate-500">{new Date(u.uploaded_at).toLocaleDateString()} {u.uploaded_by ? `· ${u.uploaded_by}` : ""}</TableCell>
                    <TableCell>
                      <button className="rounded p-1 text-rose-600 hover:bg-rose-50" onClick={() => remove(u)} title="Delete"><Trash2 className="h-4 w-4" /></button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

export default function AlibabaAuditPage() {
  const qc = useQueryClient();
  const uploadsQ = useQuery<{ uploads: Upload[] }>({
    queryKey: ["/api/audit-reports/alibaba/uploads"],
    queryFn: () => apiRequestJson("GET", "/api/audit-reports/alibaba/uploads"),
    refetchInterval: false,
  });
  const uploads = uploadsQ.data?.uploads;
  // Default range: the months the uploads cover (else the last 3 months).
  const defaults = useMemo(() => {
    if (uploads?.length) {
      const s = uploads.map((u) => u.period_start.slice(0, 7)).sort();
      const e = uploads.map((u) => u.period_end.slice(0, 7)).sort();
      return { from: s[0], to: e[e.length - 1] };
    }
    const now = ym(new Date());
    return { from: addM(now, -3), to: addM(now, -1) };
  }, [uploads]);
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [office, setOffice] = useState("All");
  const f = from ?? defaults.from, t = to ?? defaults.to;

  const reportQ = useQuery<Report>({
    queryKey: ["/api/audit-reports/alibaba/report", f, t, office],
    queryFn: () => apiRequestJson("GET", `/api/audit-reports/alibaba/report?from=${f}&to=${t}&office=${encodeURIComponent(office)}`),
    enabled: !!uploads && f <= t,
    refetchInterval: false,
    staleTime: 5 * 60 * 1000,
  });
  const r = reportQ.data;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["/api/audit-reports/alibaba/uploads"] });
    qc.invalidateQueries({ queryKey: ["/api/audit-reports/alibaba/report"] });
  };

  const [flag, setFlag] = useState<Flag | "all">("all");
  const [search, setSearch] = useState("");
  const contracts = useMemo(() => {
    let list = r?.contracts ?? [];
    if (flag !== "all") list = list.filter((c) => c.flags.includes(flag));
    const q = search.trim().toLowerCase();
    if (q) list = list.filter((c) => [c.contract, c.company, c.member, c.person, c.aliSales, c.ourSales, c.gm?.drmId].some((v) => String(v ?? "").toLowerCase().includes(q)));
    return list;
  }, [r, flag, search]);
  const flagCounts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const c of r?.contracts ?? []) for (const x of c.flags) m[x] = (m[x] || 0) + 1;
    return m;
  }, [r]);

  const cats = (r?.categories ?? []).filter((c) => c.rows > 0 || c.commission !== 0);

  return (
    <div className="space-y-4 p-4">
      <div>
        <h1 className="text-2xl font-bold">Alibaba Audit Report</h1>
        <p className="text-sm text-slate-500">Alibaba's commission statements compared with DRM: contracts, sales persons, office profit &amp; loss and what to do next.</p>
      </div>

      <UploadPanel uploads={uploads} onDone={refresh} />

      <Card>
        <CardContent className="flex flex-wrap items-end gap-3 p-4">
          <div>
            <label className="text-xs font-medium text-slate-600">From month</label>
            <Input type="month" value={f} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600">To month</label>
            <Input type="month" value={t} onChange={(e) => setTo(e.target.value)} />
          </div>
          <div className="w-48">
            <label className="text-xs font-medium text-slate-600">Office</label>
            <Select value={office} onValueChange={setOffice}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="All">All offices</SelectItem>
                {OFFICES.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="text-xs text-slate-500">
            {r ? `${r.uploads.length} statement(s) in these months · avg dollar rate ${r.totals.avgRate}` : ""}
          </div>
        </CardContent>
      </Card>

      {reportQ.isError ? (
        <Card><CardContent className="p-6 text-sm text-rose-600">{(reportQ.error as any)?.message || "Failed to load the report"}</CardContent></Card>
      ) : !r ? (
        <StatCardsSkeleton count={8} />
      ) : r.uploads.length === 0 ? (
        <Card><CardContent className="p-6 text-sm text-slate-500">No Alibaba statement is uploaded for {f} – {t}. Upload one above.</CardContent></Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Alibaba commission" value={usd(r.totals.commissionUsd)} sub={pkr(r.totals.commissionPkr)} tone={r.totals.commissionUsd < 0 ? "bad" : undefined} />
            <Stat label="Sales team cost (P&L KPI)" value={pkr(r.totals.salesCost)} sub={`+ VAS income ${pkr(r.totals.vasIncome)}`} />
            <Stat label="Profit / Loss" value={pkr(r.totals.profit)} tone={r.totals.profit >= 0 ? "good" : "bad"} sub="commission + VAS − sales cost" />
            <Stat label="Contracts matched" value={`${r.totals.matched} / ${r.totals.contracts}`} sub={`${r.totals.notInDrm} not in DRM`} tone={r.totals.notInDrm ? "bad" : "good"} />
            <Stat label="Sales mismatch" value={String(r.totals.salesMismatch)} sub="Alibaba credits another person" tone={r.totals.salesMismatch ? "bad" : undefined} />
            <Stat label="Receipt gaps" value={String(r.totals.receiptGaps)} sub="GM price / discount does not fit" />
            <Stat label="Refunds" value={String(r.totals.refunds)} sub="negative receipts" />
            <Stat label="Not paid yet" value={String(r.totals.notPaid)} sub="our GMs, no commission yet" tone={r.totals.notPaid ? "bad" : undefined} />
          </div>
          {r.plError ? <div className="rounded-md bg-amber-50 p-3 text-sm text-amber-800">{r.plError}</div> : null}

          <Tabs defaultValue="suggestions">
            <TabsList className="flex h-auto flex-wrap justify-start">
              <TabsTrigger value="suggestions">Suggestions ({r.suggestions.length})</TabsTrigger>
              <TabsTrigger value="offices">Office P/L</TabsTrigger>
              <TabsTrigger value="types">Commission by type</TabsTrigger>
              <TabsTrigger value="people">Sales persons</TabsTrigger>
              <TabsTrigger value="contracts">Contracts ({r.contracts.length})</TabsTrigger>
              <TabsTrigger value="notpaid">Not paid yet ({r.notPaid.length})</TabsTrigger>
              <TabsTrigger value="rates">Commission rates</TabsTrigger>
              <TabsTrigger value="adjustments">Deductions ({r.adjustments.length})</TabsTrigger>
            </TabsList>

            <TabsContent value="suggestions" className="space-y-2">
              {r.suggestions.map((s, i) => (
                <Card key={i} className={cn("border-l-4", s.level === "high" ? "border-l-rose-500" : s.level === "medium" ? "border-l-amber-500" : "border-l-sky-500")}>
                  <CardContent className="flex gap-3 p-4">
                    {s.level === "high" ? <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-500" /> : s.level === "medium" ? <Lightbulb className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" /> : <Info className="mt-0.5 h-5 w-5 shrink-0 text-sky-500" />}
                    <div className="flex-1">
                      <div className="font-semibold">{s.title}</div>
                      <div className="text-sm text-slate-600">{s.detail}</div>
                    </div>
                    {s.impactPkr ? <div className="whitespace-nowrap text-sm font-semibold text-slate-700">{pkr(s.impactPkr)}</div> : null}
                  </CardContent>
                </Card>
              ))}
            </TabsContent>

            <TabsContent value="offices">
              <Card>
                <CardContent className="overflow-x-auto p-0">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Office</TableHead>
                        <TableHead className="text-right">Alibaba $</TableHead><TableHead className="text-right">Alibaba PKR</TableHead>
                        <TableHead className="text-right">VAS income</TableHead><TableHead className="text-right">Sales staff</TableHead>
                        <TableHead className="text-right">Sales cost</TableHead><TableHead className="text-right">Profit / Loss</TableHead>
                        <TableHead className="text-right">Income ÷ cost</TableHead><TableHead className="text-right">Contracts</TableHead>
                        <TableHead className="text-right">Avg new sale</TableHead><TableHead>Result</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {r.offices.map((o) => (
                        <TableRow key={o.office}>
                          <TableCell className="font-medium">{o.office}</TableCell>
                          <TableCell className={cn("text-right", neg(o.commissionUsd))}>{usd(o.commissionUsd)}</TableCell>
                          <TableCell className={cn("text-right", neg(o.commissionPkr))}>{pkr(o.commissionPkr)}</TableCell>
                          <TableCell className="text-right">{pkr(o.vasIncome)}</TableCell>
                          <TableCell className="text-right">{o.salesTeam}</TableCell>
                          <TableCell className="text-right">{pkr(o.salesCost)}</TableCell>
                          <TableCell className={cn("text-right font-semibold", o.profit >= 0 ? "text-emerald-600" : "text-rose-600")}>{pkr(o.profit)}</TableCell>
                          <TableCell className="text-right">{o.margin == null ? "—" : `${o.margin}x`}</TableCell>
                          <TableCell className="text-right">{o.contracts}</TableCell>
                          <TableCell className="text-right">{o.avgNewContractPkr ? pkr(o.avgNewContractPkr) : "—"}</TableCell>
                          <TableCell>
                            <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", o.verdict === "Profit" ? "bg-emerald-100 text-emerald-700" : o.verdict === "Loss" ? "bg-rose-100 text-rose-700" : "bg-slate-100 text-slate-600")}>{o.verdict}</span>
                            {o.breakEvenNewSales ? <div className="mt-1 text-[11px] text-slate-500">≈ {o.breakEvenNewSales} more new sales to break even</div> : null}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  <p className="p-3 text-xs text-slate-500">
                    Sales cost = salary, commission, expense share, department expenses and extra discount of the office's sales staff for the same months
                    (as the Profit and Loss KPI Report). "Channel-level" is Alibaba's company incentive, not credited to any office.
                  </p>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="types" className="space-y-4">
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">Commission by type</CardTitle></CardHeader>
                <CardContent className="overflow-x-auto p-0">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Period</TableHead>
                        {cats.map((c) => <TableHead key={c.key} className="text-right">{CAT_SHORT[c.key] || c.label}</TableHead>)}
                        <TableHead className="text-right">Total $</TableHead><TableHead className="text-right">Total PKR</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {r.trend.map((m, i) => (
                        <TableRow key={i}>
                          <TableCell className="font-medium">{m.period}{m.office !== "All" ? ` · ${m.office}` : ""}</TableCell>
                          {cats.map((c) => <TableCell key={c.key} className={cn("text-right", neg(m.byCategory[c.key] || 0))}>{usd(m.byCategory[c.key] || 0)}</TableCell>)}
                          <TableCell className={cn("text-right font-semibold", neg(m.usd))}>{usd(m.usd)}</TableCell>
                          <TableCell className={cn("text-right", neg(m.pkr))}>{pkr(m.pkr)}</TableCell>
                        </TableRow>
                      ))}
                      <TableRow className="bg-slate-50 font-semibold">
                        <TableCell>Total</TableCell>
                        {cats.map((c) => <TableCell key={c.key} className={cn("text-right", neg(c.commission))}>{usd(c.commission)}</TableCell>)}
                        <TableCell className={cn("text-right", neg(r.totals.commissionUsd))}>{usd(r.totals.commissionUsd)}</TableCell>
                        <TableCell className="text-right">{pkr(r.totals.commissionPkr)}</TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">Statement check (rows vs the file's own Summary sheet)</CardTitle></CardHeader>
                <CardContent className="overflow-x-auto p-0">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Period</TableHead><TableHead>Office</TableHead><TableHead className="text-right">Rows</TableHead>
                        <TableHead className="text-right">Rows total</TableHead><TableHead className="text-right">Summary total</TableHead><TableHead>Check</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {r.statements.map((s) => {
                        const bad = s.categories.filter((c) => c.ok === false);
                        return (
                          <TableRow key={s.id}>
                            <TableCell className="font-medium">{s.period}</TableCell>
                            <TableCell>{s.office === "All" ? "All offices" : s.office}</TableCell>
                            <TableCell className="text-right">{s.rows.toLocaleString()}</TableCell>
                            <TableCell className="text-right">{usd(s.commission, 2)}</TableCell>
                            <TableCell className="text-right">{usd(s.summaryTotal, 2)}</TableCell>
                            <TableCell>
                              {s.difference == null ? "—" : Math.abs(s.difference) < 1 && !bad.length
                                ? <span className="inline-flex items-center gap-1 text-emerald-600"><CheckCircle2 className="h-4 w-4" /> Every type matches</span>
                                : <span className="text-rose-600">Off by {usd(s.difference, 2)}{bad.length ? ` (${bad.map((b) => b.label).join(", ")})` : ""}</span>}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="people">
              <Card>
                <CardContent className="overflow-x-auto p-0">
                  <div className="flex justify-end p-2">
                    <Button variant="outline" size="sm" onClick={() => downloadCsv(`alibaba-sales-persons-${f}-${t}.csv`,
                      ["Person", "Office", "Commission USD", "Commission PKR", "Contracts", "New", "Renew", "Sales mismatch", "Refund/claw-back"],
                      r.people.map((p) => [p.person, p.office, p.commission, p.pkr, p.contracts, p.newCount, p.renewCount, p.mismatches, p.refunds]))}>
                      <Download className="mr-1 h-4 w-4" /> CSV
                    </Button>
                  </div>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Sales person</TableHead><TableHead>Office</TableHead>
                        <TableHead className="text-right">Commission $</TableHead><TableHead className="text-right">PKR</TableHead>
                        <TableHead className="text-right">Contracts</TableHead><TableHead className="text-right">New</TableHead><TableHead className="text-right">Renew</TableHead>
                        <TableHead className="text-right">Sales mismatch</TableHead><TableHead className="text-right">Refund / claw-back</TableHead><TableHead>By type</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {r.people.map((p) => (
                        <TableRow key={p.key}>
                          <TableCell className="font-medium">{p.person}{!p.mapped ? <span className="ml-1 text-[10px] text-amber-600">not matched to a DRM user</span> : null}</TableCell>
                          <TableCell>{p.office}</TableCell>
                          <TableCell className={cn("text-right font-semibold", neg(p.commission))}>{usd(p.commission)}</TableCell>
                          <TableCell className={cn("text-right", neg(p.pkr))}>{pkr(p.pkr)}</TableCell>
                          <TableCell className="text-right">{p.contracts}</TableCell>
                          <TableCell className="text-right">{p.newCount}</TableCell>
                          <TableCell className="text-right">{p.renewCount}</TableCell>
                          <TableCell className={cn("text-right", p.mismatches ? "text-amber-700" : "")}>{p.mismatches}</TableCell>
                          <TableCell className="text-right">{p.refunds}</TableCell>
                          <TableCell className="text-[11px] text-slate-500">
                            {Object.entries(p.byCategory).filter(([, v]) => v !== 0).map(([k, v]) => `${CAT_SHORT[k] || k} ${usd(v)}`).join(" · ")}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  <p className="p-3 text-xs text-slate-500">A contract is credited to the person who made its GM in DRM; without a GM, to the DRM user matching Alibaba's Sales_name.</p>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="contracts">
              <Card>
                <CardContent className="space-y-3 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    {(["all", "not_in_drm", "sales_mismatch", "receipt_gap", "refund", "clawback", "partial", "multi_year"] as const).map((k) => (
                      <button key={k} onClick={() => setFlag(k)}
                        className={cn("rounded-full border px-3 py-1 text-xs font-medium", flag === k ? "border-emerald-600 bg-emerald-600 text-white" : "border-slate-200 text-slate-600 hover:bg-slate-50")}>
                        {k === "all" ? `All (${r.contracts.length})` : `${FLAG_LABEL[k]} (${flagCounts[k] || 0})`}
                      </button>
                    ))}
                    <Input className="ml-auto w-64" placeholder="Search order, company, person…" value={search} onChange={(e) => setSearch(e.target.value)} />
                    <Button variant="outline" size="sm" onClick={() => downloadCsv(`alibaba-contracts-${f}-${t}.csv`,
                      ["Order", "Sub contracts", "Company", "Member", "Item", "Type", "Periods", "Alibaba receipt", "Expected (95% of price - AB disc)", "Gap", "Implied AB discount", "Commission", "Claw-back", "Alibaba sales", "DRM sales", "Office", "DRM GM", "GM package", "GM price", "GM AB discount", "Flags"],
                      contracts.map((c) => [c.contract, c.subContracts.join(" "), c.company, c.member, c.item, c.renewType, c.periods.join(" "), c.receipt, c.expected, c.receiptGap, c.impliedAbDisc, c.commission, c.clawback, c.aliSales, c.ourSales, c.office, c.gm?.drmId ?? "", c.gm?.package ?? "", c.gm?.packageUsd ?? "", c.gm?.abDisc ?? "", c.flags.map((x) => FLAG_LABEL[x]).join(", ")]))}>
                      <Download className="mr-1 h-4 w-4" /> CSV
                    </Button>
                  </div>
                  <div className="overflow-x-auto rounded-md border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Order / Company</TableHead><TableHead>Item</TableHead><TableHead>Periods</TableHead>
                          <TableHead className="text-right">Alibaba receipt</TableHead><TableHead className="text-right">Expected</TableHead><TableHead className="text-right">Gap</TableHead>
                          <TableHead className="text-right">Commission</TableHead><TableHead>Alibaba sales → DRM sales</TableHead><TableHead>DRM GM</TableHead><TableHead>Flags</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {contracts.slice(0, 500).map((c) => (
                          <TableRow key={c.contract}>
                            <TableCell>
                              <div className="font-mono text-xs">{c.contract}</div>
                              <div className="text-xs text-slate-600">{c.company}</div>
                            </TableCell>
                            <TableCell className="max-w-[200px] text-xs">{c.item}<div className="text-slate-400">{c.renewType}{c.yearType ? ` · ${c.yearType}` : ""}</div></TableCell>
                            <TableCell className="text-xs">{c.periods.join(", ")}</TableCell>
                            <TableCell className="text-right">{usd(c.receipt, 2)}{c.refunds ? <div className="text-xs text-rose-600">{usd(c.refunds, 2)}</div> : null}</TableCell>
                            <TableCell className="text-right">{usd(c.expected, 2)}</TableCell>
                            <TableCell className={cn("text-right", c.flags.includes("receipt_gap") ? "font-semibold text-orange-600" : "text-slate-500")}>
                              {c.receiptGap == null ? "—" : usd(c.receiptGap, 2)}
                              {c.impliedAbDisc != null ? <div className="text-[10px] font-normal text-slate-500">AB disc ≈ {usd(c.impliedAbDisc)}</div> : null}
                            </TableCell>
                            <TableCell className={cn("text-right font-semibold", neg(c.commission))}>
                              {usd(c.commission, 2)}{c.clawback ? <div className="text-[10px] font-normal text-fuchsia-600">claw-back {usd(c.clawback, 2)}</div> : null}
                            </TableCell>
                            <TableCell className="text-xs">
                              <span className={c.salesMismatch ? "font-semibold text-amber-700" : ""}>{c.aliSales || "—"}</span>
                              {" → "}{c.ourSales || <span className="text-slate-400">no GM</span>}
                              <div className="text-slate-400">{c.office}</div>
                            </TableCell>
                            <TableCell className="text-xs">
                              {c.gm ? <><div className="font-medium">{c.gm.drmId}</div><div className="text-slate-500">{c.gm.package} · ${c.gm.packageUsd} − ${c.gm.abDisc}</div></> : <span className="text-rose-600">Not in DRM</span>}
                            </TableCell>
                            <TableCell>
                              <div className="flex flex-wrap gap-1">
                                {c.flags.map((x) => <span key={x} className={cn("rounded px-1.5 py-0.5 text-[10px] font-semibold", FLAG_CLS[x])}>{FLAG_LABEL[x]}</span>)}
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  {contracts.length > 500 ? <p className="text-xs text-slate-500">Showing 500 of {contracts.length}; the CSV has all.</p> : null}
                  <p className="text-xs text-slate-500">
                    One row per order (Gold packages come as _1 membership + _2 verification). Alibaba receives 95% of (package price − Alibaba discount);
                    the gap is judged only when the main payment is in the uploaded statements. Partial = only a small top-up piece is in these statements.
                  </p>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="notpaid">
              <Card>
                <CardContent className="overflow-x-auto p-0">
                  <div className="flex items-center justify-between p-3">
                    <p className="text-xs text-slate-500">Approved GMs made in these months whose order is in no uploaded statement (any month). Alibaba pays after BV, so recent ones may still come.</p>
                    <Button variant="outline" size="sm" onClick={() => downloadCsv(`alibaba-not-paid-${f}-${t}.csv`,
                      ["GM", "Order", "Company", "Package", "Created", "Price", "AB discount", "Expected receipt", "Sales person", "Office", "Age days"],
                      r.notPaid.map((g) => [g.drmId, g.orderId, g.company, g.package, g.created, g.packageUsd, g.abDisc, g.expectedReceipt, g.salesPerson, g.office, g.ageDays]))}>
                      <Download className="mr-1 h-4 w-4" /> CSV
                    </Button>
                  </div>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>GM</TableHead><TableHead>Order</TableHead><TableHead>Company</TableHead><TableHead>Package</TableHead>
                        <TableHead>Created</TableHead><TableHead className="text-right">Expected receipt</TableHead><TableHead>Sales person</TableHead>
                        <TableHead>Office</TableHead><TableHead className="text-right">Age</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {r.notPaid.map((g) => (
                        <TableRow key={g.orderId + g.drmId}>
                          <TableCell className="font-medium">{g.drmId}</TableCell>
                          <TableCell className="font-mono text-xs">{g.orderId}</TableCell>
                          <TableCell>{g.company}</TableCell>
                          <TableCell className="text-xs">{g.package}</TableCell>
                          <TableCell className="text-xs">{g.created}</TableCell>
                          <TableCell className="text-right">{usd(g.expectedReceipt, 2)}</TableCell>
                          <TableCell>{g.salesPerson}</TableCell>
                          <TableCell>{g.office}</TableCell>
                          <TableCell className={cn("text-right", g.ageDays > 45 ? "font-semibold text-rose-600" : "")}>{g.ageDays} d</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="rates">
              <Card>
                <CardContent className="overflow-x-auto p-0">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Alibaba product</TableHead><TableHead>Type</TableHead><TableHead className="text-right">Payments</TableHead>
                        <TableHead className="text-right">Receipts</TableHead><TableHead className="text-right">Commission</TableHead><TableHead className="text-right">Rate</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {r.rates.map((x, i) => (
                        <TableRow key={i}>
                          <TableCell>{x.item}</TableCell><TableCell>{x.renewType}</TableCell>
                          <TableCell className="text-right">{x.count}</TableCell>
                          <TableCell className="text-right">{usd(x.receipt)}</TableCell>
                          <TableCell className="text-right">{usd(x.commission)}</TableCell>
                          <TableCell className="text-right font-semibold">{x.pct == null ? "—" : `${x.pct}%`}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  <p className="p-3 text-xs text-slate-500">GGS common commission only (the base rate). These are the real rates to use as rebate % in the Profit and Loss KPI settings.</p>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="adjustments">
              <Card>
                <CardContent className="overflow-x-auto p-0">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Type</TableHead><TableHead>Alibaba's reason</TableHead>
                        <TableHead className="text-right">Rows</TableHead><TableHead className="text-right">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {r.adjustments.map((a, i) => (
                        <Fragment key={i}>
                          <TableRow>
                            <TableCell>{a.label}</TableCell>
                            <TableCell className="text-sm">{a.event || "—"}</TableCell>
                            <TableCell className="text-right">{a.rows}</TableCell>
                            <TableCell className="text-right font-semibold text-rose-600">{usd(a.amount, 2)}</TableCell>
                          </TableRow>
                        </Fragment>
                      ))}
                    </TableBody>
                  </Table>
                  <p className="p-3 text-xs text-slate-500">Every negative line Alibaba took back (claw-backs, charge-backs, retroactive corrections).</p>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}
