import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import {
  Eye,
  Pencil,
  Trash2,
  Send,
  CheckCircle2,
  FilePlus2,
  Receipt,
  MessageSquareText,
} from "lucide-react";
import { TableRowsSkeleton } from "@/components/skeletons";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { QuotationDocumentDialog } from "@/components/invoice/QuotationDocumentDialog";
import { InvoiceDocumentDialog } from "@/components/invoice/InvoiceDocumentDialog";

type QuotationRow = {
  rowNumber: number;
  id: string;
  company: string;
  customerId: string | null;
  serviceDetails: string;
  date: string;
  statusComment: string;
  status?: string;
  hodComment?: string | null;
  isConfirmed: boolean;
  isRejected: boolean;
  isApproved?: boolean;
  downstreamKind?: "gm" | "invoice" | null;
  isGmConverted?: boolean;
  isConverted?: boolean;
  invoiceId?: string | null;
};

type SummaryResponse = {
  approved: { count: number; items: QuotationRow[] };
  pendingRejected: { count: number; items: QuotationRow[] };
  convertedInvoices: { count: number; items: QuotationRow[] };
};

function fmtDate(value: string) {
  const d = new Date(value);
  if (isNaN(d.getTime())) return "-";
  return d.toLocaleDateString();
}

/** Strip HTML and cap length — long quotation line items often contain <br/>. */
function formatServiceDetails(raw: string): string {
  const text = String(raw || "")
    .replace(/<br\s*\/?>/gi, ", ")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "—";
  const max = 120;
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

// Backed by GET /api/sales/quotations/my-summary — HOD-approved quotations
// can create a GM (package) or customer invoice (service) per downstreamKind.
function isServiceDeptRole(): boolean {
  const role = (sessionStorage.getItem("userRole") || "").toLowerCase().replace(/\s+/g, "_");
  return role === "service_executive" || role === "service_manager";
}

const COMMENT_PREVIEW_LEN = 10;

function IconBtn({
  title,
  onClick,
  disabled,
  className,
  children,
}: {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  className: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex h-8 w-8 items-center justify-center rounded-md text-white transition-all disabled:opacity-50 shrink-0 ${className}`}
    >
      {children}
    </button>
  );
}

function statusClass(item: QuotationRow): string {
  if (item.isRejected) return "bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300";
  if (item.isConverted || item.isGmConverted) return "bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300";
  if (item.isApproved) return "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300";
  if (item.isConfirmed) return "bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300";
  return "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300";
}

export function MyQuotationsWidget() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<"approved" | "pendingRejected" | "convertedInvoices">("pendingRejected");

  const { data, isLoading } = useQuery<SummaryResponse>({
    queryKey: ["/api/sales/quotations/my-summary"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/sales/quotations/my-summary");
      return res.json();
    },
    // A HOD rejection (dashboard or Quotation Report) should show up in the
    // Rejected tab without a manual reload.
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
    refetchInterval: 30000,
  });

  const confirmMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("POST", `/api/quotations/${id}/confirm`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.message || "Failed to confirm quotation");
      }
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Quotation confirmed — now visible to your HOD" });
      queryClient.invalidateQueries({ queryKey: ["/api/sales/quotations/my-summary"] });
    },
    onError: (err: any) => {
      toast({ title: "Failed to confirm", description: err.message, variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("DELETE", `/api/quotations/${id}`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.message || "Failed to delete quotation");
      }
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Quotation deleted" });
      queryClient.invalidateQueries({ queryKey: ["/api/sales/quotations/my-summary"] });
    },
    onError: (err: any) => {
      toast({ title: "Failed to delete", description: err.message, variant: "destructive" });
    },
  });

  const resubmitMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("POST", `/api/quotations/${id}/resubmit`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.message || "Failed to resubmit quotation");
      }
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Quotation resubmitted — back with your HOD" });
      queryClient.invalidateQueries({ queryKey: ["/api/sales/quotations/my-summary"] });
    },
    onError: (err: any) => {
      toast({ title: "Failed to resubmit", description: err.message, variant: "destructive" });
    },
  });

  const tabs = [
    { key: "approved" as const, label: "Approved Quotations", count: data?.approved?.count ?? 0, dot: "bg-emerald-500" },
    { key: "pendingRejected" as const, label: "Pending & Rejected Quotations", count: data?.pendingRejected?.count ?? 0, dot: "bg-amber-500" },
    { key: "convertedInvoices" as const, label: "Converted Invoices", count: data?.convertedInvoices?.count ?? 0, dot: "bg-blue-500" },
  ];

  const tabItems = data?.[activeTab]?.items;
  const allActiveItems = Array.isArray(tabItems) ? tabItems : [];
  const activeLabel = tabs.find((t) => t.key === activeTab)?.label ?? "";

  // Pagination: 10 rows per page, back to page 1 when the tab changes.
  const PAGE_SIZE = 10;
  const [page, setPage] = useState(1);
  const [viewQuotationId, setViewQuotationId] = useState<string | null>(null);
  const [viewInvoiceId, setViewInvoiceId] = useState<string | null>(null);
  const [commentView, setCommentView] = useState<{ company: string; comment: string } | null>(null);
  useEffect(() => setPage(1), [activeTab]);
  const totalPages = Math.max(1, Math.ceil(allActiveItems.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageStart = (currentPage - 1) * PAGE_SIZE;
  const activeItems = allActiveItems.slice(pageStart, pageStart + PAGE_SIZE);
  const pageButtons: (number | "gap")[] = [];
  for (let p = 1; p <= totalPages; p++) {
    if (p === 1 || p === totalPages || Math.abs(p - currentPage) <= 1) pageButtons.push(p);
    else if (pageButtons[pageButtons.length - 1] !== "gap") pageButtons.push("gap");
  }
  const pageBtn = "h-8 min-w-8 px-3 rounded-md border text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed";

  return (
    <div className="bg-white shadow-sm border border-slate-200 rounded-xl mt-8 dark:bg-zinc-900/50 dark:border-zinc-800/50 overflow-hidden">
      <div className="px-6 py-5 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 border-b border-slate-100 dark:border-zinc-800/50">
        <div className="flex flex-wrap gap-5">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`flex items-center gap-2 text-sm font-semibold pb-1 border-b-2 transition-colors ${
                activeTab === tab.key
                  ? "text-slate-900 border-emerald-500 dark:text-zinc-100"
                  : "text-slate-500 border-transparent hover:text-slate-700 dark:text-zinc-400"
              }`}
            >
              {tab.label}
              <span className={`inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-bold text-white ${tab.dot}`}>
                {tab.count}
              </span>
            </button>
          ))}
        </div>
        <div className="flex gap-2 shrink-0">
          <button
            onClick={() => setLocation("/customers/public-pool-followup")}
            className="bg-emerald-700 text-white text-sm px-4 h-9 rounded-md font-medium hover:bg-emerald-800 transition-all shadow-sm"
          >
            Add Follow-up
          </button>
          <button
            onClick={() => setLocation("/sales/global-quotation")}
            className="bg-emerald-500 text-white text-sm px-4 h-9 rounded-md font-medium hover:bg-emerald-600 transition-all shadow-sm"
          >
            Add Quotation
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm whitespace-nowrap">
          <thead>
            <tr className="bg-slate-50 dark:bg-zinc-800/50 text-left text-slate-500 dark:text-zinc-400">
              <th className="px-6 py-3 font-semibold">#</th>
              <th className="px-6 py-3 font-semibold">Company</th>
              <th className="px-6 py-3 font-semibold max-w-[280px]">Service Details</th>
              <th className="px-6 py-3 font-semibold">Date</th>
              <th className="px-6 py-3 font-semibold">Status</th>
              <th className="px-6 py-3 font-semibold">Comment</th>
              <th className="px-6 py-3 font-semibold">Action</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <TableRowsSkeleton rows={5} cols={7} />
            ) : activeItems.length === 0 ? (
              <tr>
                <td colSpan={7} className="text-center py-8 text-slate-400 dark:text-zinc-500">
                  No {activeLabel} Found
                </td>
              </tr>
            ) : (
              activeItems.map((item, idx) => {
                const comment = (item.hodComment ?? "").trim();
                const viewBtn = (
                  <IconBtn title="View Quotation" onClick={() => setViewQuotationId(item.id)} className="bg-slate-600 hover:bg-slate-700">
                    <Eye className="h-4 w-4" />
                  </IconBtn>
                );
                const editBtn = (
                  <IconBtn title="Edit Quotation" onClick={() => setLocation(`/sales/quotation?id=${item.id}`)} className="bg-amber-500 hover:bg-amber-600">
                    <Pencil className="h-4 w-4" />
                  </IconBtn>
                );
                const deleteBtn = (
                  <IconBtn
                    title="Delete Quotation"
                    disabled={deleteMutation.isPending}
                    onClick={() => {
                      const what = item.isRejected ? "the rejected quotation" : "the quotation";
                      if (window.confirm(`Delete ${what} for ${item.company}? This cannot be undone.`)) {
                        deleteMutation.mutate(item.id);
                      }
                    }}
                    className="bg-rose-600 hover:bg-rose-700"
                  >
                    <Trash2 className="h-4 w-4" />
                  </IconBtn>
                );
                return (
                <tr key={item.id} className="border-t border-slate-100 dark:border-zinc-800/50">
                  <td className="px-6 py-3 text-slate-500 dark:text-zinc-400">{pageStart + idx + 1}</td>
                  <td className="px-6 py-3 font-medium text-slate-700 dark:text-zinc-200">{item.company}</td>
                  <td
                    className="px-6 py-3 text-slate-600 dark:text-zinc-300 max-w-[320px] truncate"
                    title={formatServiceDetails(item.serviceDetails)}
                  >
                    {formatServiceDetails(item.serviceDetails)}
                  </td>
                  <td className="px-6 py-3 text-slate-500 dark:text-zinc-400">{fmtDate(item.date)}</td>
                  <td className="px-6 py-3">
                    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${statusClass(item)}`}>
                      {item.status ?? item.statusComment}
                    </span>
                  </td>
                  <td className="px-6 py-3 text-slate-600 dark:text-zinc-300">
                    {!comment ? (
                      <span className="text-slate-400 dark:text-zinc-500">-</span>
                    ) : comment.length <= COMMENT_PREVIEW_LEN ? (
                      <span>{comment}</span>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <span>{comment.slice(0, COMMENT_PREVIEW_LEN)}…</span>
                        <button
                          type="button"
                          title="View full comment"
                          aria-label="View full comment"
                          onClick={() => setCommentView({ company: item.company, comment })}
                          className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                        >
                          <Eye className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </td>
                  <td className="px-6 py-3">
                    <div className="flex items-center gap-1.5">
                      {activeTab === "pendingRejected" && item.isRejected ? (
                        <>
                          {viewBtn}
                          <IconBtn
                            title="Resubmit to HOD"
                            disabled={resubmitMutation.isPending}
                            onClick={() => resubmitMutation.mutate(item.id)}
                            className="bg-sky-600 hover:bg-sky-700"
                          >
                            <Send className="h-4 w-4" />
                          </IconBtn>
                          {editBtn}
                          {deleteBtn}
                        </>
                      ) : activeTab === "pendingRejected" && !item.isConfirmed ? (
                        <>
                          {viewBtn}
                          <IconBtn
                            title="Done - send to HOD"
                            disabled={confirmMutation.isPending}
                            onClick={() => confirmMutation.mutate(item.id)}
                            className="bg-emerald-600 hover:bg-emerald-700"
                          >
                            <CheckCircle2 className="h-4 w-4" />
                          </IconBtn>
                          {editBtn}
                          {deleteBtn}
                        </>
                      ) : activeTab === "approved" ? (
                        <>
                          {viewBtn}
                          {item.downstreamKind === "gm" && item.customerId && !item.isGmConverted && (
                            <IconBtn
                              title="Create GM"
                              onClick={() => {
                                const rc = isServiceDeptRole() ? "&renewalRc=1" : "";
                                setLocation(
                                  `/gm-pool/add-gm?quotationId=${encodeURIComponent(item.id)}&customerId=${encodeURIComponent(item.customerId!)}${rc}`,
                                );
                              }}
                              className="bg-sky-600 hover:bg-sky-700"
                            >
                              <FilePlus2 className="h-4 w-4" />
                            </IconBtn>
                          )}
                          {item.downstreamKind === "invoice" && item.customerId && !item.isConverted && (
                            <IconBtn
                              title="Create Invoice"
                              onClick={() => setLocation(`/sales/create-invoice/${item.customerId}?quotationId=${item.id}`)}
                              className="bg-indigo-600 hover:bg-indigo-700"
                            >
                              <Receipt className="h-4 w-4" />
                            </IconBtn>
                          )}
                        </>
                      ) : activeTab === "convertedInvoices" ? (
                        <>
                          {viewBtn}
                          {item.invoiceId && (
                            <IconBtn title="View Invoice" onClick={() => setViewInvoiceId(item.invoiceId!)} className="bg-emerald-600 hover:bg-emerald-700">
                              <Receipt className="h-4 w-4" />
                            </IconBtn>
                          )}
                        </>
                      ) : (
                        viewBtn
                      )}
                    </div>
                  </td>
                </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      {!isLoading && allActiveItems.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-6 py-3 border-t border-slate-100 dark:border-zinc-800/50 text-xs text-slate-500 dark:text-zinc-400">
          <div>
            Showing {pageStart + 1} to {pageStart + activeItems.length} of {allActiveItems.length} entries
          </div>
          {totalPages > 1 && (
            <div className="flex flex-wrap gap-1">
              <button className={`${pageBtn} border-slate-200 dark:border-zinc-700`} disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>
                Previous
              </button>
              {pageButtons.map((p, i) =>
                p === "gap" ? (
                  <span key={`gap-${i}`} className="h-8 px-2 flex items-center">…</span>
                ) : (
                  <button
                    key={p}
                    onClick={() => setPage(p)}
                    className={`${pageBtn} ${p === currentPage ? "bg-emerald-600 border-emerald-600 text-white" : "border-slate-200 dark:border-zinc-700"}`}
                  >
                    {p}
                  </button>
                ),
              )}
              <button className={`${pageBtn} border-slate-200 dark:border-zinc-700`} disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)}>
                Next
              </button>
            </div>
          )}
        </div>
      )}
      <QuotationDocumentDialog quotationId={viewQuotationId} onClose={() => setViewQuotationId(null)} />
      <InvoiceDocumentDialog invoiceId={viewInvoiceId} onClose={() => setViewInvoiceId(null)} />
      <Dialog open={!!commentView} onOpenChange={(open) => !open && setCommentView(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <MessageSquareText className="h-5 w-5 text-slate-500" />
              Comment
            </DialogTitle>
            <DialogDescription>{commentView?.company}</DialogDescription>
          </DialogHeader>
          <p className="whitespace-pre-wrap break-words text-sm text-slate-700 dark:text-zinc-200">{commentView?.comment}</p>
        </DialogContent>
      </Dialog>
    </div>
  );
}
