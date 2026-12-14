import { useState } from "react";
import { useLocation } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiRequest, apiRequestJson } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { QuotationDocumentDialog } from "@/components/invoice/QuotationDocumentDialog";
import { TableRowsSkeleton } from "@/components/skeletons";

/**
 * Rebuild of a legacy PHP admin report (quotation_report.php, gated
 * role_id===48/HOD only there). Unlike the HOD dashboard's "Pending
 * Quotation" tab (GET /api/sales/quotations/hod-pending — an actionable
 * queue that drops a row the moment it's decided), this is a browsable
 * date-ranged history of every quotation regardless of status.
 *
 * Like the legacy page, the HOD sets Pending / Approved / Rejected from a
 * dropdown (POST /api/reports/quotation-report/:id/status). It is locked
 * ("isLocked") once the quotation is used for an active Invoice/GM. Approve
 * re-runs the follow-up eligibility check; Rejected asks for a reason.
 */

const STATUS_OPTIONS = ["Pending", "Approved", "Rejected"];

// Local YYYY-MM-DD (toISOString() is UTC and showed the 1st of the month as the 30th/31st).
function ymdLocal(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
// Old DRM default: current month, first to last day.
function firstDayOfMonth(): string {
  const d = new Date();
  return ymdLocal(new Date(d.getFullYear(), d.getMonth(), 1));
}
function lastDayOfMonth(): string {
  const d = new Date();
  return ymdLocal(new Date(d.getFullYear(), d.getMonth() + 1, 0));
}
function fmtDate(v: string | null): string {
  if (!v) return "-";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "-" : d.toLocaleDateString();
}
function fmtMoney(n: number): string {
  return `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

interface QuotationReportRow {
  no: number;
  id: string;
  displayId?: string;
  date: string;
  companyName: string;
  services: string;
  grandTotal: number;
  hodStatus: "approved" | "rejected" | null;
  hodComment: string | null;
  confirmed: boolean;
  isLocked: boolean;
}

export default function QuotationReport() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();
  const [startDate, setStartDate] = useState(firstDayOfMonth());
  const [endDate, setEndDate] = useState(lastDayOfMonth());
  const [status, setStatus] = useState<string>("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [rejectRow, setRejectRow] = useState<QuotationReportRow | null>(null);
  const [viewQuotationId, setViewQuotationId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [actingId, setActingId] = useState<string | null>(null);
  const limit = 20;

  const applied = startDate && endDate ? { startDate, endDate, status } : null;

  const { data, isLoading, isError } = useQuery<{ rows: QuotationReportRow[]; total: number }>({
    queryKey: ["/api/reports/quotation-report", applied, search, page],
    enabled: !!applied,
    queryFn: () => {
      const p = new URLSearchParams({ startDate, endDate, page: String(page), limit: String(limit) });
      if (status) p.set("status", status);
      if (search.trim()) p.set("search", search.trim());
      return apiRequestJson("GET", `/api/reports/quotation-report?${p.toString()}`);
    },
  });

  const rows = data?.rows ?? [];
  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / limit));

  function refresh() {
    queryClient.invalidateQueries({ queryKey: ["/api/reports/quotation-report"] });
    // Keep the HOD queue and the sales "My Quotations" widget in sync with the report.
    queryClient.invalidateQueries({ queryKey: ["hod-pending-quotations"] });
    queryClient.invalidateQueries({ queryKey: ["/api/sales/quotations/my-summary"] });
  }

  async function postStatus(row: QuotationReportRow, status: "Pending" | "Approved" | "Rejected", reason?: string) {
    const res = await apiRequest("POST", `/api/reports/quotation-report/${row.id}/status`, { status, reason });
    if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.message || "Failed to update status");
  }

  function currentStatus(row: QuotationReportRow): "Pending" | "Approved" | "Rejected" {
    if (row.hodStatus === "approved") return "Approved";
    if (row.hodStatus === "rejected") return "Rejected";
    return "Pending";
  }

  // Old DRM status dropdown: any of Pending / Approved / Rejected until the quotation is
  // used for an invoice / GM. Rejected asks for a reason (dialog below).
  async function changeStatus(row: QuotationReportRow, next: "Pending" | "Approved" | "Rejected") {
    // Pending on a submitted (awaiting HOD) quotation still acts: it goes back to the user.
    if (next === currentStatus(row) && (next !== "Pending" || !row.confirmed)) return;
    if (next === "Rejected") { setRejectRow(row); setRejectReason(""); return; }
    const ask = next === "Pending"
      ? `Send quotation for ${row.companyName} back to the sales user as Pending? It will leave the HOD queue until they resubmit it.`
      : `Set quotation for ${row.companyName} to ${next}?`;
    if (!window.confirm(ask)) return;
    setActingId(row.id);
    try {
      await postStatus(row, next);
      toast({ title: `Quotation set to ${next}` });
      refresh();
    } catch (e: any) {
      toast({ title: "Error", description: e.message, variant: "destructive" });
    } finally {
      setActingId(null);
    }
  }

  async function submitReject() {
    if (!rejectRow || !rejectReason.trim()) {
      toast({ title: "Error", description: "Please enter a rejection reason", variant: "destructive" });
      return;
    }
    setActingId(rejectRow.id);
    try {
      await postStatus(rejectRow, "Rejected", rejectReason.trim());
      toast({ title: "Quotation rejected", variant: "destructive" });
      setRejectRow(null);
      setRejectReason("");
      refresh();
    } catch (e: any) {
      toast({ title: "Error", description: e.message, variant: "destructive" });
    } finally {
      setActingId(null);
    }
  }

  return (
    <div className="p-6 space-y-6">
      <Card>
        <CardContent className="p-4">
          <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
            <h4 className="card-title text-xl font-bold text-[#495057] dark:text-zinc-300">Quotation Report</h4>
            <div className="flex items-end gap-2">
              <div className="space-y-1.5">
                <Label className="text-xs text-gray-500">From</Label>
                <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-gray-500">To</Label>
                <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-gray-500">Status</Label>
                <Select value={status || "ALL"} onValueChange={(v) => { setStatus(v === "ALL" ? "" : v); setPage(1); }}>
                  <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All Status</SelectItem>
                    {STATUS_OPTIONS.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <Button onClick={() => setPage(1)}>Filter</Button>
            </div>
          </div>

          <div className="mb-3 max-w-[260px]">
            <Input placeholder="Search company or Quotation ID (6578, LEG-006578, QUO-00012)..." value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          </div>

          <div className="overflow-x-auto">
            <Table className="text-[12px]">
              <TableHeader>
                <TableRow>
                  <TableHead>Quotation ID</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Company Name</TableHead>
                  <TableHead>Services</TableHead>
                  <TableHead>Grand Total</TableHead>
                  <TableHead>HOD Status</TableHead>
                  <TableHead>Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!applied ? (
                  <TableRow><TableCell colSpan={7} className="text-center py-8 text-gray-500">Please select filter to see the data</TableCell></TableRow>
                ) : isLoading ? (
                  <TableRowsSkeleton rows={8} cols={7} />
                ) : isError ? (
                  <TableRow><TableCell colSpan={7} className="text-center py-8 text-rose-600">Failed to load report.</TableCell></TableRow>
                ) : rows.length === 0 ? (
                  <TableRow><TableCell colSpan={7} className="text-center py-8 text-gray-500">No quotations found</TableCell></TableRow>
                ) : (
                  rows.map((r) => {
                    const busy = actingId === r.id;
                    return (
                      <TableRow key={r.id}>
                        <TableCell className="font-mono text-xs whitespace-nowrap" title={r.id}>{r.displayId || r.id.slice(0, 8)}</TableCell>
                        <TableCell className="whitespace-nowrap">{fmtDate(r.date)}</TableCell>
                        <TableCell className="font-medium">{r.companyName}</TableCell>
                        <TableCell className="max-w-[220px] truncate" title={r.services}>{r.services}</TableCell>
                        <TableCell className="whitespace-nowrap">{fmtMoney(r.grandTotal)}</TableCell>
                        <TableCell>
                          <select
                            className="h-8 rounded-md border border-slate-200 bg-white dark:bg-zinc-900 dark:border-zinc-700 px-2 text-[12px] font-semibold disabled:opacity-60 disabled:cursor-not-allowed"
                            value={currentStatus(r)}
                            disabled={r.isLocked || busy}
                            title={r.isLocked ? "Cannot update status. Quotation is already converted to an active Invoice or GM." : undefined}
                            onChange={(e) => changeStatus(r, e.target.value as "Pending" | "Approved" | "Rejected")}
                          >
                            {STATUS_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
                          </select>
                          {!r.confirmed && !r.hodStatus && <div className="mt-1 text-[11px] text-gray-400">Awaiting Confirmation</div>}
                          {r.hodStatus === "rejected" && r.hodComment && (
                            <div className="text-[11px] text-rose-500 max-w-[200px] truncate" title={r.hodComment}>{r.hodComment}</div>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setViewQuotationId(r.id)}
                            >
                              View
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>

          {applied && rows.length > 0 && (
            <div className="flex items-center justify-between mt-3 text-[12px] text-gray-500">
              <span>Page {page} of {totalPages}</span>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
                <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
              </div>
            </div>
          )}
        </CardContent>

        <Dialog open={!!rejectRow} onOpenChange={(o) => !o && setRejectRow(null)}>
          <DialogContent>
            <DialogHeader><DialogTitle>Reject Quotation</DialogTitle></DialogHeader>
            <Textarea rows={4} placeholder="Enter rejection reason" value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} />
            <DialogFooter>
              <Button variant="destructive" onClick={submitReject} disabled={actingId === rejectRow?.id}>
                {actingId === rejectRow?.id ? "Saving..." : "Submit"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </Card>
      <QuotationDocumentDialog quotationId={viewQuotationId} onClose={() => setViewQuotationId(null)} />
    </div>
  );
}
