import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiRequestJson } from "@/lib/queryClient";
import { QuotationDocumentDialog } from "@/components/invoice/QuotationDocumentDialog";
import { TableRowsSkeleton } from "@/components/skeletons";
import { cn } from "@/lib/utils";
import { utils, writeFile } from "xlsx";
import { Download } from "lucide-react";

/**
 * IT Quotation Report — quotations made by the IT team (IT executives / IT managers):
 * domain, hosting and other service renewals, with their HOD status (Approved / Pending /
 * Rejected). Opens on today; date range + status + person filters. Backend
 * (GET /api/reports/it-quotation-report) allows only IT Manager, HOD and Admin.
 */

type Row = {
  id: string;
  date: string;
  company: string;
  services: string;
  quotationType: string | null;
  createdBy: string;
  amountUsd: number;
  amountPkr: number | null;
  status: "Approved" | "Pending" | "Rejected";
  submitted: boolean;
  hodComment: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  converted: "Invoice" | "GM" | null;
};

type Resp = {
  summary: { total: number; Approved: number; Pending: number; Rejected: number };
  team: { id: string; name: string }[];
  rows: Row[];
};

const STATUSES = ["All", "Pending", "Approved", "Rejected"] as const;

/** Detailed status filter (dropdown). `base` is what the server filters on; `match` narrows client-side. */
const STATUS_OPTIONS: { value: string; label: string; base: (typeof STATUSES)[number]; match?: (r: Row) => boolean }[] = [
  { value: "All", label: "All Statuses", base: "All" },
  { value: "Pending", label: "Pending (all)", base: "Pending" },
  { value: "PendingNotSubmitted", label: "Pending (not submitted)", base: "Pending", match: (r) => !r.submitted },
  { value: "PendingSubmitted", label: "Pending (submitted to HOD)", base: "Pending", match: (r) => r.submitted },
  { value: "Approved", label: "Approved (all)", base: "Approved" },
  { value: "ApprovedInvoice", label: "Approved - Invoice made", base: "Approved", match: (r) => r.converted === "Invoice" },
  { value: "ApprovedGM", label: "Approved - GM made", base: "Approved", match: (r) => r.converted === "GM" },
  { value: "ApprovedNotConverted", label: "Approved - not converted", base: "Approved", match: (r) => !r.converted },
  { value: "Rejected", label: "Rejected", base: "Rejected" },
];

const statusLabel = (r: Row) =>
  (r.status === "Pending" && !r.submitted ? "Pending (not submitted)" : r.status) + (r.converted ? ` - ${r.converted}` : "");

const statusClass: Record<string, string> = {
  Approved: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400",
  Pending: "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400",
  Rejected: "bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400",
};

export default function ItQuotationReport() {
  const today = format(new Date(), "yyyy-MM-dd");
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [applied, setApplied] = useState({ startDate: today, endDate: today });
  const [statusOpt, setStatusOpt] = useState("All");
  const statusDef = STATUS_OPTIONS.find((o) => o.value === statusOpt) ?? STATUS_OPTIONS[0];
  const status = statusDef.base;
  const [createdBy, setCreatedBy] = useState("");
  const [qType, setQType] = useState<"All" | "New" | "Renewal">("All");
  const [search, setSearch] = useState("");
  const [viewId, setViewId] = useState<string | null>(null);

  const { data, isLoading, isFetching, error } = useQuery<Resp>({
    queryKey: ["/api/reports/it-quotation-report", applied, status, createdBy, qType],
    queryFn: () => {
      const p = new URLSearchParams({ startDate: applied.startDate, endDate: applied.endDate, status });
      if (createdBy) p.set("createdBy", createdBy);
      if (qType !== "All") p.set("type", qType);
      return apiRequestJson("GET", `/api/reports/it-quotation-report?${p.toString()}`);
    },
    placeholderData: (prev) => prev,
  });

  const rows = useMemo(() => {
    let all = data?.rows ?? [];
    if (statusDef.match) all = all.filter(statusDef.match);
    const q = search.trim().toLowerCase();
    if (!q) return all;
    return all.filter((r) =>
      [r.company, r.services, r.createdBy].some((v) => String(v || "").toLowerCase().includes(q)),
    );
  }, [data, search, statusDef]);

  const totals = useMemo(
    () => rows.reduce((a, r) => ({ usd: a.usd + (r.amountUsd || 0), pkr: a.pkr + (r.amountPkr || 0) }), { usd: 0, pkr: 0 }),
    [rows],
  );

  const s = data?.summary;
  const forbidden = (error as any)?.message?.includes("403") || (error as any)?.status === 403;

  const exportXls = () => {
    const sheet = rows.map((r, i) => ({
      "#": i + 1,
      Date: format(new Date(r.date), "dd MMM yyyy, hh:mm a"),
      Company: r.company,
      Services: r.services,
      Type: r.quotationType || "New",
      "Created By": r.createdBy,
      "Amount $": Number(r.amountUsd || 0),
      "Amount PKR": r.amountPkr != null ? Math.round(r.amountPkr) : "",
      Status: statusLabel(r),
      "HOD Comment": r.hodComment || "",
      "Reviewed By": r.reviewedBy || "",
      "Reviewed At": r.reviewedAt ? format(new Date(r.reviewedAt), "dd MMM yyyy, hh:mm a") : "",
    }));
    sheet.push({
      "#": "" as any, Date: "", Company: "TOTAL", Services: "", Type: "", "Created By": "",
      "Amount $": Math.round(totals.usd * 100) / 100, "Amount PKR": Math.round(totals.pkr),
      Status: "", "HOD Comment": "", "Reviewed By": "", "Reviewed At": "",
    });
    const ws = utils.json_to_sheet(sheet);
    ws["!cols"] = [5, 20, 30, 45, 10, 24, 12, 12, 26, 35, 20, 20].map((wch) => ({ wch }));
    const wb = utils.book_new();
    utils.book_append_sheet(wb, ws, "IT Quotations");
    writeFile(wb, `it_quotation_report_${applied.startDate}_to_${applied.endDate}.xlsx`);
  };

  const quick = (days: number) => {
    const end = new Date();
    const start = new Date();
    start.setDate(end.getDate() - days);
    const v = { startDate: format(start, "yyyy-MM-dd"), endDate: format(end, "yyyy-MM-dd") };
    setStartDate(v.startDate);
    setEndDate(v.endDate);
    setApplied(v);
  };

  return (
    <div className="p-6 space-y-6">
      <Card>
        <CardContent className="p-4 space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h4 className="text-xl font-bold text-[#495057] dark:text-zinc-300">IT Quotation Report</h4>
              <p className="text-xs text-gray-500 dark:text-zinc-400">
                Domain, hosting & other service renewal quotations made by IT executives / IT managers.
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <div className="space-y-1.5">
                <Label className="text-xs text-gray-500">From</Label>
                <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-gray-500">To</Label>
                <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
              </div>
              <Button
                onClick={() => setApplied({ startDate, endDate: endDate < startDate ? startDate : endDate })}
                disabled={!startDate || !endDate}
                className="bg-[#00a65a] hover:bg-[#008d4c] text-white"
              >
                Apply
              </Button>
              <Button variant="outline" onClick={() => quick(0)}>Today</Button>
              <Button variant="outline" onClick={() => quick(6)}>7 Days</Button>
              <Button variant="outline" onClick={() => quick(29)}>30 Days</Button>
            </div>
          </div>

          {/* Status summary — also acts as the status filter */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {STATUSES.map((st) => {
              const count = st === "All" ? s?.total : s?.[st];
              return (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusOpt(st)}
                  className={cn(
                    "rounded-lg border p-3 text-left transition-colors dark:border-zinc-800",
                    statusOpt === st ? "border-[#00a65a] bg-emerald-50 dark:bg-emerald-950/20" : "hover:bg-gray-50 dark:hover:bg-zinc-800",
                  )}
                >
                  <div className="text-[11px] font-bold uppercase text-gray-500 dark:text-zinc-400">{st === "All" ? "Total" : st}</div>
                  <div className="text-2xl font-black text-gray-800 dark:text-zinc-100">{count ?? 0}</div>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs text-gray-500">Created By</Label>
              <select
                value={createdBy}
                onChange={(e) => setCreatedBy(e.target.value)}
                className="h-10 min-w-[220px] rounded-md border border-input bg-background px-3 text-sm dark:bg-zinc-900 dark:border-zinc-800"
              >
                <option value="">All IT Team</option>
                {(data?.team ?? []).map((u) => (
                  <option key={u.id} value={u.id}>{u.name}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-gray-500">Type</Label>
              <select
                value={qType}
                onChange={(e) => setQType(e.target.value as "All" | "New" | "Renewal")}
                className="h-10 min-w-[140px] rounded-md border border-input bg-background px-3 text-sm dark:bg-zinc-900 dark:border-zinc-800"
              >
                <option value="All">New & Renewal</option>
                <option value="New">New</option>
                <option value="Renewal">Renewal</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-gray-500">Status</Label>
              <select
                value={statusOpt}
                onChange={(e) => setStatusOpt(e.target.value)}
                className="h-10 min-w-[200px] rounded-md border border-input bg-background px-3 text-sm dark:bg-zinc-900 dark:border-zinc-800"
              >
                {STATUS_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5 flex-1 min-w-[220px]">
              <Label className="text-xs text-gray-500">Search</Label>
              <Input placeholder="Company, service or person..." value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <div className="text-xs text-gray-500 dark:text-zinc-400 pb-2">
              {rows.length} quotation{rows.length === 1 ? "" : "s"} · ${totals.usd.toLocaleString(undefined, { maximumFractionDigits: 2 })} · Rs. {Math.round(totals.pkr).toLocaleString()}
            </div>
            <Button variant="outline" onClick={exportXls} disabled={isLoading || rows.length === 0} className="gap-1.5">
              <Download className="h-4 w-4" /> Export XLS
            </Button>
          </div>

          <div className={cn("border rounded-md overflow-x-auto dark:border-zinc-800", isFetching && !isLoading && "opacity-60")}>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>#</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Company</TableHead>
                  <TableHead>Services</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Created By</TableHead>
                  <TableHead className="text-right">Amount $</TableHead>
                  <TableHead className="text-right">Amount PKR</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>HOD Comment</TableHead>
                  <TableHead>Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableRowsSkeleton rows={6} cols={11} />
                ) : forbidden ? (
                  <TableRow><TableCell colSpan={11} className="text-center py-8 text-red-500">Only IT Manager, HOD or Admin can view this report.</TableCell></TableRow>
                ) : error ? (
                  <TableRow><TableCell colSpan={11} className="text-center py-8 text-red-500">Failed to load the report.</TableCell></TableRow>
                ) : rows.length === 0 ? (
                  <TableRow><TableCell colSpan={11} className="text-center py-8 text-gray-500">No IT quotations in this period.</TableCell></TableRow>
                ) : (
                  rows.map((r, i) => (
                    <TableRow key={r.id}>
                      <TableCell>{i + 1}</TableCell>
                      <TableCell className="whitespace-nowrap">{format(new Date(r.date), "dd MMM yyyy, hh:mm a")}</TableCell>
                      <TableCell className="font-semibold">{r.company}</TableCell>
                      <TableCell className="max-w-[280px] truncate" title={r.services}>{r.services}</TableCell>
                      <TableCell>
                        <span className={cn("inline-block rounded-full px-2 py-0.5 text-[11px] font-bold",
                          r.quotationType === "Renewal"
                            ? "bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-400"
                            : "bg-sky-100 text-sky-700 dark:bg-sky-950/40 dark:text-sky-400")}>
                          {r.quotationType || "New"}
                        </span>
                      </TableCell>
                      <TableCell>{r.createdBy}</TableCell>
                      <TableCell className="text-right">${Number(r.amountUsd || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}</TableCell>
                      <TableCell className="text-right">{r.amountPkr != null ? `Rs. ${Math.round(r.amountPkr).toLocaleString()}` : "-"}</TableCell>
                      <TableCell>
                        <span className={cn("inline-block rounded-full px-2 py-0.5 text-[11px] font-bold", statusClass[r.status])}>
                          {r.status === "Pending" && !r.submitted ? "Pending (not submitted)" : r.status}
                        </span>
                        {r.converted && (
                          <span className="ml-1 inline-block rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-bold text-blue-700 dark:bg-blue-950/40 dark:text-blue-400">
                            {r.converted}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="max-w-[220px] truncate" title={r.hodComment || ""}>
                        {r.hodComment || "-"}
                        {r.reviewedBy && <div className="text-[10px] text-gray-400">by {r.reviewedBy}</div>}
                      </TableCell>
                      <TableCell>
                        <Button size="sm" variant="outline" onClick={() => setViewId(r.id)}>View</Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
      <QuotationDocumentDialog quotationId={viewId} onClose={() => setViewId(null)} />
    </div>
  );
}
