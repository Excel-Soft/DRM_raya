import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getAuthHeader, apiRequestJson, queryClient } from "@/lib/queryClient";
import { exportToExcel, type ExportColumn } from "@/lib/export-utils";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { SidePanelPageSkeleton, TableRowsSkeleton, TableSkeleton } from "@/components/skeletons";
import { Search, Wallet, ArrowUp, ChevronDown, Send, Eye, FileText, X, FileSpreadsheet, ArrowRight, Loader2, DollarSign, Info, Trash2, ArrowLeftRight, CheckSquare, Square, Pencil } from "lucide-react";
import { useState, useMemo, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { cn } from "@/lib/utils";
import { useSidebar } from "@/components/ui/sidebar";
import { useLocation } from "wouter";
import { useToast } from "@/hooks/use-toast";

// PHP columns: #, Drm id, Created Date, Company, Sale Person, Dollar, Cus Dollar,
//              Pkr, Dollar Rate, Ex-Disc, Ex-Disc Pkr, Package, [loan Amount,] Type,
//              Expire, Droupout, Status, Action
/** Standard table page size for Dollar System lists (UI-only paging). */
/** Match old webexcels.pk dollar-system tables (20 rows per page). */
const TABLE_PAGE_SIZE = 20;

function paginate<T>(arr: T[], page: number, pageSize = TABLE_PAGE_SIZE): T[] {
  const start = (page - 1) * pageSize;
  return arr.slice(start, start + pageSize);
}

function TablePagination({
  page,
  total,
  onPageChange,
  pageSize = TABLE_PAGE_SIZE,
}: {
  page: number;
  total: number;
  onPageChange: (p: number) => void;
  pageSize?: number;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) {
    return (
      <div className="text-[11px] text-gray-500 font-bold dark:text-zinc-400">
        Showing {total} of {total} entries
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="text-[11px] text-gray-500 font-bold dark:text-zinc-400">
        Showing {total === 0 ? 0 : (page - 1) * pageSize + 1} to {Math.min(page * pageSize, total)} of {total} entries
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(Math.max(1, page - 1))}
          className="px-3 py-1 text-[11px] font-bold border rounded disabled:opacity-40 hover:bg-gray-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
        >
          Previous
        </button>
        <span className="text-[11px] font-bold text-gray-600 dark:text-zinc-300">
          Page {page} of {totalPages}
        </span>
        <button
          type="button"
          disabled={page >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
          className="px-3 py-1 text-[11px] font-bold border rounded disabled:opacity-40 hover:bg-gray-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
        >
          Next
        </button>
      </div>
    </div>
  );
}

function safeDate(val: any, fmt = "yyyy-MM-dd", fallback = "-"): string {
  if (!val) return fallback;
  if (typeof val === "string" && !/^\d{4}/.test(val) && !/^\d{1,2}[\/-]\d{1,2}/.test(val)) {
    return val;
  }
  try {
    const d = new Date(val);
    if (isNaN(d.getTime())) return String(val);
    return format(d, fmt);
  } catch {
    return String(val);
  }
}

function PaymentTable({ items = [], isLoan = false, onView, onDollarModal, onAttach, onViewInstallments, rowOffset = 0 }: any) {
  const colCount = 17;
  const tw = isLoan ? "1900px" : "1800px";
  return (
    <div style={{display:"block",width:"100%",overflowX:"auto",overflowY:"visible",paddingBottom:"16px"}} className="custom-scrollbar">
      <table style={{width:tw,tableLayout:"fixed",minWidth:tw}} className="text-left text-[11px] whitespace-nowrap border-separate border-spacing-0">
        <thead className="bg-[#f39c12] text-white font-bold text-[11px] shadow-sm dark:bg-zinc-900 sticky top-0 z-10">
          <tr>
            <th className="py-2.5 px-2 border-r border-white/20 text-center w-[45px]">#</th>
            <th className="py-2.5 px-2 border-r border-white/20 w-[110px]">Drm id</th>
            <th className="py-2.5 px-2 border-r border-white/20 w-[110px]">{isLoan ? "Joining Date" : "Created Date"}</th>
            <th className="py-2.5 px-2 border-r border-white/20 w-[220px]">Company</th>
            <th className="py-2.5 px-2 border-r border-white/20 w-[140px]">Sale Person</th>
            <th className="py-2.5 px-2 border-r border-white/20 w-[90px]">Dollar</th>
            {!isLoan && <th className="py-2.5 px-2 border-r border-white/20 w-[90px]">Cus Dollar</th>}
            <th className="py-2.5 px-2 border-r border-white/20 w-[100px]">Pkr</th>
            <th className="py-2.5 px-2 border-r border-white/20 w-[90px]">Dollar Rate</th>
            <th className="py-2.5 px-2 border-r border-white/20 w-[80px]">Ex-Disc</th>
            <th className="py-2.5 px-2 border-r border-white/20 w-[90px]">Ex-Disc Pkr</th>
            {isLoan && <th className="py-2.5 px-2 border-r border-white/20 w-[100px]">loan Amount</th>}
            <th className="py-2.5 px-2 border-r border-white/20 w-[140px]">Package</th>
            <th className="py-2.5 px-2 border-r border-white/20 w-[80px]">Type</th>
            <th className="py-2.5 px-2 border-r border-white/20 w-[100px]">Expire</th>
            <th className="py-2.5 px-2 border-r border-white/20 w-[90px]">Droupout</th>
            <th className="py-2.5 px-2 border-r border-white/20 w-[90px]">Status</th>
            <th className="py-2.5 px-2 text-center w-[65px]">Action</th>
          </tr>
        </thead>
        <tbody className="bg-white font-bold dark:bg-zinc-900">
          {items.length > 0 ? items.map((item: any, i: number) => (
            <tr key={item.id} className="border-b hover:bg-gray-50/50 dark:hover:bg-zinc-800 transition-colors">
              <td className="p-2.5 border-r font-bold text-gray-400 text-center">{rowOffset + i + 1}</td>
              <td className="p-2.5 border-r font-black text-[#00a65a] italic uppercase dark:text-zinc-400 truncate" title={item.drmId}>
                {onViewInstallments ? (
                  <button type="button" onClick={() => onViewInstallments(item)} className="underline decoration-dotted hover:text-[#008d4c] cursor-pointer">
                    {item.drmId || "-"}
                  </button>
                ) : (item.drmId || "-")}
                {!!item.installmentsTotal && (
                  <span
                    title="Installments collected / scheduled"
                    className={cn("ml-1.5 not-italic font-bold normal-case text-[9px] px-1.5 py-0.5 rounded",
                      item.fullyPaid ? "bg-emerald-100 text-emerald-700" : "bg-gray-100 text-gray-500")}
                  >
                    {item.installmentsCollected || 0}/{item.installmentsTotal}
                  </span>
                )}
              </td>
              <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400 truncate">{safeDate(item.date, "yyyy-MM-dd")}</td>
              <td className="p-2.5 border-r font-black uppercase text-gray-700 dark:text-zinc-400 truncate" title={item.company}>{item.company || "-"}</td>
              <td className="p-2.5 border-r font-bold italic text-gray-500 dark:text-zinc-400 truncate">{item.salePerson || "-"}</td>
              <td className="p-2.5 border-r font-black text-gray-900 dark:text-zinc-100">$ {item.dollar || "0"}</td>
              {!isLoan && <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400">$ {item.customerDollar || item.dollar || "0"}</td>}
              <td className="p-2.5 border-r text-gray-600 dark:text-zinc-400">{Number(item.pkr || 0).toLocaleString()}</td>
              <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400">{item.rate || "-"}</td>
              <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400">{item.exDisc || "0"}</td>
              <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400">{item.exDiscPkr || "0"}</td>
              {isLoan && <td className="p-2.5 border-r font-black text-gray-900 dark:text-zinc-100">$ {item.loanAmount || item.dollar || "0"}</td>}
              <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400 truncate">{item.package || "-"}</td>
              <td className="p-2.5 border-r">
                {item.type ? (
                  <Badge className={cn("text-[9px] font-black px-1.5 py-0.5 border-none shadow-none uppercase",
                    item.type==="New" ? "bg-emerald-100 text-emerald-700" :
                    item.type==="Rc"  ? "bg-blue-100 text-blue-700" :
                    item.type==="Ec"  ? "bg-red-100 text-red-700" :
                    item.type==="Rc-Up" ? "bg-purple-100 text-purple-700" : "bg-gray-100 text-gray-600"
                  )}>{item.type}</Badge>
                ) : "-"}
              </td>
              <td className="p-2.5 border-r text-gray-400 dark:text-zinc-500 text-[10px]">{safeDate(item.expireDate, "yyyy-MM-dd")}</td>
              <td className="p-2.5 border-r text-gray-400 dark:text-zinc-500 text-[10px]">{safeDate(item.dropout, "yyyy-MM-dd", "None")}</td>
              <td className="p-2.5 border-r">
                <Badge className={cn("text-[9px] font-black px-1.5 py-0.5 border-none shadow-none uppercase",
                  item.status==="Approved" ? "bg-emerald-100 text-emerald-700" :
                  item.status==="Pending"  ? "bg-yellow-100 text-yellow-700" :
                  item.status==="Rejected" ? "bg-red-100 text-red-700" : "bg-gray-100 text-gray-600"
                )}>{item.status || "-"}</Badge>
              </td>
              <td className="p-2.5 text-center">
                <div className="flex gap-1.5 items-center justify-center">
                  <button 
                    type="button" 
                    onClick={() => onDollarModal ? onDollarModal(item, false) : (onAttach && onAttach(item))} 
                    title="Dollar Allocation / Pay Alibaba (Standard)"
                    className="w-5 h-5 rounded-full bg-[#00a65a] hover:bg-[#008d4c] text-white flex items-center justify-center shadow-sm transition-all cursor-pointer"
                  >
                    <DollarSign size={11} strokeWidth={2.8} />
                  </button>
                  <button 
                    type="button" 
                    onClick={() => onDollarModal ? onDollarModal(item, true) : (onView && onView(item))} 
                    title="Dollar Allocation / Pay Alibaba (Temp Payment)"
                    className="w-5 h-5 rounded-full bg-[#f39c12] hover:bg-[#d97706] text-white flex items-center justify-center shadow-sm transition-all cursor-pointer"
                  >
                    <Info size={11} strokeWidth={2.8} />
                  </button>
                </div>
              </td>
            </tr>
          )) : (
            <tr><td colSpan={colCount} className="p-5 text-center text-gray-500 font-medium italic dark:text-zinc-400">No data available in table</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

// Legacy "Partial Payment Received" header set: Drm Id, Member Id, Order Id, Company,
// Sale Person, Package, Type, Dollar, Dollar Rate, Pkr, Screenshort, Discount, Extra
// Discount, Extra Pkr Discount, Status, Create, Accountant, HOD, Alibaba, Pay Date.
// Drm Id opens the "Partial Payment Installment" modal (real gm_partial_receipts rows).
function PartialPaymentReceivedTable({ items = [], onViewInstallments, onAttach, rowOffset = 0 }: any) {
  const cols: [string, number][] = [
    ["#",45],["Drm Id",150],["Member Id",110],["Order Id",130],["Company",220],["Sale Person",120],
    ["Package",120],["Type",80],["Dollar",90],["Dollar Rate",90],["Pkr",100],["Expiry Date",100],
    ["Discount",90],["Extra Discount",100],["Extra Pkr Discount",110],["Status",110],["Create",100],
    ["Accountant",110],["HOD",90],["Alibaba",90],["Pay Date",100],
  ];
  const tableWidth = cols.reduce((s, [, w]) => s + w, 0);
  return (
    <div style={{display:"block",width:"100%",overflowX:"auto",overflowY:"visible",paddingBottom:"16px"}} className="custom-scrollbar">
      <table style={{width:tableWidth, tableLayout:"fixed", minWidth:tableWidth}} className="text-left text-[11px] whitespace-nowrap border-separate border-spacing-0">
        <thead className="bg-[#f39c12] text-white font-bold text-[11px] shadow-sm dark:bg-zinc-900 sticky top-0 z-10">
          <tr>{cols.map(([h,w]) => <th key={h} style={{width:w}} className="py-2.5 px-2 border-r border-white/20 last:border-0">{h}</th>)}</tr>
        </thead>
        <tbody className="bg-white font-bold dark:bg-zinc-900">
          {items.length > 0 ? items.map((item: any, i: number) => (
            <tr key={item.id} className="border-b hover:bg-gray-50/50 dark:hover:bg-zinc-800 transition-colors">
              <td className="p-2.5 border-r font-bold text-gray-400 text-center">{rowOffset + i + 1}</td>
              <td className="p-2.5 border-r whitespace-nowrap">
                <button type="button" onClick={() => onViewInstallments(item)}
                  className="font-black text-[#00a65a] italic uppercase underline decoration-dotted hover:text-[#008d4c] cursor-pointer">
                  {item.drmId || "-"}
                </button>
                {!!item.installmentsTotal && (
                  <span
                    title="Installments collected / scheduled"
                    className={cn("ml-1.5 not-italic font-bold normal-case text-[9px] px-1.5 py-0.5 rounded",
                      item.fullyPaid ? "bg-emerald-100 text-emerald-700" : "bg-gray-100 text-gray-500")}
                  >
                    {item.installmentsCollected || 0}/{item.installmentsTotal}
                  </span>
                )}
              </td>
              <td className="p-2.5 border-r text-gray-600 dark:text-zinc-400 truncate">{item.memberId || "-"}</td>
              <td className="p-2.5 border-r text-gray-600 dark:text-zinc-400 truncate">{item.orderId || "-"}</td>
              <td className="p-2.5 border-r font-black uppercase text-gray-700 dark:text-zinc-400 truncate" title={item.company}>{item.company || "-"}</td>
              <td className="p-2.5 border-r font-bold italic text-gray-500 dark:text-zinc-400 truncate">{item.salePerson || "-"}</td>
              <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400 truncate">{item.package || "-"}</td>
              <td className="p-2.5 border-r">
                {item.type ? (
                  <Badge className={cn("text-[9px] font-black px-1.5 py-0.5 border-none shadow-none uppercase",
                    item.type==="New" ? "bg-emerald-100 text-emerald-700" :
                    item.type==="Rc"  ? "bg-blue-100 text-blue-700" :
                    item.type==="Ec"  ? "bg-red-100 text-red-700" :
                    item.type==="Rc-Up" ? "bg-purple-100 text-purple-700" : "bg-gray-100 text-gray-600"
                  )}>{item.type}</Badge>
                ) : "-"}
              </td>
              <td className="p-2.5 border-r font-black text-gray-900 dark:text-zinc-100">$ {item.dollar || "0"}</td>
              <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400">{item.rate || "-"}</td>
              <td className="p-2.5 border-r text-gray-600 dark:text-zinc-400">{Number(item.pkr || 0).toLocaleString()}</td>
              <td className={cn("p-2.5 border-r text-[10px] whitespace-nowrap",
                (() => { const d = item.bvEndDate || item.expireDate; const t = d ? new Date(d).getTime() : NaN;
                  return Number.isFinite(t) && t < Date.now() ? "text-red-600 font-black" : "text-gray-600 dark:text-zinc-400"; })())}
                title="GM expiry (BV end date)">
                {safeDate(item.bvEndDate || item.expireDate, "yyyy-MM-dd")}
              </td>
              <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400">{item.discount || "0"}</td>
              <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400">{item.exDisc || "0"}</td>
              <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400">{item.exDiscPkr || "0"}</td>
              <td className="p-2.5 border-r">
                <Badge className="text-[9px] font-black px-1.5 py-0.5 border-none shadow-none uppercase bg-gray-100 text-gray-600">{item.paymentStatus || "-"}</Badge>
              </td>
              <td className="p-2.5 border-r text-gray-400 dark:text-zinc-500 text-[10px]">{safeDate(item.date, "yyyy-MM-dd")}</td>
              <td className="p-2.5 border-r">
                <Badge className={cn("text-[9px] font-black px-1.5 py-0.5 border-none shadow-none uppercase",
                  item.accountantStatus === "Done" ? "bg-emerald-100 text-emerald-700" : "bg-yellow-100 text-yellow-700"
                )}>{item.accountantStatus || "Pending"}</Badge>
              </td>
              <td className="p-2.5 border-r">
                <Badge className={cn("text-[9px] font-black px-1.5 py-0.5 border-none shadow-none uppercase",
                  item.hodStatus === "Approved" ? "bg-emerald-100 text-emerald-700" :
                  item.hodStatus === "Rejected" ? "bg-red-100 text-red-700" : "bg-yellow-100 text-yellow-700"
                )}>{item.hodStatus || "Pending"}</Badge>
              </td>
              <td className="p-2.5 border-r"><Badge className="text-[9px] font-black px-1.5 py-0.5 border-none shadow-none uppercase bg-gray-100 text-gray-600">Pending</Badge></td>
              <td className="p-2.5 text-gray-400 dark:text-zinc-500 text-[10px]">{safeDate(item.payDate, "yyyy-MM-dd", "-")}</td>
            </tr>
          )) : (
            <tr><td colSpan={21} className="p-5 text-center text-gray-500 font-medium italic dark:text-zinc-400">No data available in table</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function FilterBar({ searchTerm, onSearch, startDate, onStart, endDate, onEnd, onClear, onExcel, exporting }: any) {
  return (
    <div className="flex flex-wrap items-center gap-2 bg-gray-50/50 dark:bg-zinc-900 p-3 rounded-lg border border-gray-100 dark:border-zinc-800">
      <div className="relative w-60">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-300 w-4 h-4" />
        <Input placeholder="Search..." value={searchTerm} onChange={(e) => onSearch(e.target.value)} className="h-9 pl-10 rounded-md border-gray-200 shadow-sm text-sm dark:border-zinc-800" />
      </div>
      <Input type="date" value={startDate} onChange={(e) => onStart(e.target.value)} className="h-9 w-40 text-sm border-gray-200 dark:border-zinc-800" />
      <Input type="date" value={endDate} onChange={(e) => onEnd(e.target.value)} className="h-9 w-40 text-sm border-gray-200 dark:border-zinc-800" />
      <Button onClick={onClear} className="bg-[#6c757d] hover:bg-[#5a6268] text-white px-6 h-9 rounded-md font-bold text-xs uppercase">Clear Filter</Button>
      {onExcel && <Button onClick={onExcel} disabled={!!exporting} className="bg-[#00a65a] hover:bg-[#008d4c] text-white px-4 h-9 rounded-md font-bold text-xs uppercase flex items-center gap-1"><FileSpreadsheet size={14}/> {exporting ? "Exporting..." : "Export Excel"}</Button>}
    </div>
  );
}

export default function DollarSystem() {
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const { open: sidebarOpen, setOpen: setSidebarOpen } = useSidebar();
  useEffect(() => { const w = sidebarOpen; setSidebarOpen(false); return () => setSidebarOpen(w); }, []);

  const [quarterFilter, setQuarterFilter] = useState("CQ");
  const [fullSearch, setFullSearch] = useState(""); const [fullStart, setFullStart] = useState(""); const [fullEnd, setFullEnd] = useState("");
  const [partialSearch, setPartialSearch] = useState(""); const [partialStart, setPartialStart] = useState(""); const [partialEnd, setPartialEnd] = useState("");
  const [loanSearch, setLoanSearch] = useState(""); const [loanStart, setLoanStart] = useState(""); const [loanEnd, setLoanEnd] = useState("");
  const [pendSearch, setPendSearch] = useState(""); const [pendStart, setPendStart] = useState(""); const [pendEnd, setPendEnd] = useState("");
  const [paidAbSearch, setPaidAbSearch] = useState(""); const [paidAbStart, setPaidAbStart] = useState(""); const [paidAbEnd, setPaidAbEnd] = useState("");
  const [paidAbStatus, setPaidAbStatus] = useState("all");
  const [fullTypeFilter, setFullTypeFilter] = useState("all");
  const [loanTypeFilter, setLoanTypeFilter] = useState("all");
  const [activeTab, setActiveTab] = useState("full");
  const [activeTxTab, setActiveTxTab] = useState("balance");
  const [txPage, setTxPage] = useState(1);
  const [confirmingBuyId, setConfirmingBuyId] = useState<string | null>(null);
  const [confirmBuyError, setConfirmBuyError] = useState("");
  const [balanceStatusUpdatingId, setBalanceStatusUpdatingId] = useState<string | null>(null);
  const [txScreenshotItem, setTxScreenshotItem] = useState<any>(null);
  const [balanceStatusEditItem, setBalanceStatusEditItem] = useState<any>(null);
  const [balanceStatusDraft, setBalanceStatusDraft] = useState("Show");
  const [balanceStatusDateDraft, setBalanceStatusDateDraft] = useState("");
  const [viewItem, setViewItem] = useState<any>(null);
  const [attachItem, setAttachItem] = useState<any>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // Partial Payment Installment modal — real gm_partial_receipts rows for a clicked Drm Id
  const [installmentItem, setInstallmentItem] = useState<any>(null);
  const { data: installmentData, isLoading: installmentLoading } = useQuery({
    queryKey: ["/api/account/dollar-system/partial-payment", installmentItem?.id, "receipts"],
    queryFn: async () => {
      const res = await fetch(`/api/account/dollar-system/partial-payment/${installmentItem.id}/receipts`, { headers: getAuthHeader(), credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch installment receipts");
      return res.json();
    },
    enabled: !!installmentItem,
  });
  // "Customer Paid" installments were paid to Alibaba by the customer directly, so the company
  // has nothing to pay for them; only its own share (Extra Discount Paid, plus any cash / online
  // installments the company collected) needs a Pay Alibaba action here.
  const payableInstallments = useMemo(
    () => ((installmentData?.receipts || []) as any[]).filter(
      (r) => String(r.partialStatus || "").trim().toLowerCase() !== "customer paid",
    ),
    [installmentData],
  );

  // Loan Repayment Installment modal — the customer pays the company back over
  // time (separate from Pay Alibaba, which a Loan GM pays in full upfront).
  const [loanRepaymentItem, setLoanRepaymentItem] = useState<any>(null);
  const [loanRepayForm, setLoanRepayForm] = useState({ amountUsd: "", amountPkr: "", dollarRate: "", repayDate: "", method: "", notes: "" });
  const [loanRepaySubmitting, setLoanRepaySubmitting] = useState(false);
  const { data: loanRepayData, isLoading: loanRepayLoading, refetch: refetchLoanRepay } = useQuery({
    queryKey: ["/api/account/dollar-system/loan-payment", loanRepaymentItem?.id, "repayments"],
    queryFn: async () => {
      const res = await fetch(`/api/account/dollar-system/loan-payment/${loanRepaymentItem.id}/repayments`, { headers: getAuthHeader(), credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch loan repayments");
      return res.json();
    },
    enabled: !!loanRepaymentItem,
  });
  const submitLoanRepayment = async () => {
    if (!loanRepaymentItem) return;
    const amountUsd = parseFloat(loanRepayForm.amountUsd) || 0;
    if (amountUsd <= 0) { alert("Enter a repayment amount greater than 0."); return; }
    setLoanRepaySubmitting(true);
    try {
      const res = await fetch(`/api/account/dollar-system/loan-payment/${loanRepaymentItem.id}/repayments`, {
        method: "POST",
        headers: { ...getAuthHeader(), "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          amountUsd,
          amountPkr: loanRepayForm.amountPkr ? parseFloat(loanRepayForm.amountPkr) : undefined,
          dollarRate: loanRepayForm.dollarRate ? parseFloat(loanRepayForm.dollarRate) : undefined,
          repayDate: loanRepayForm.repayDate || undefined,
          method: loanRepayForm.method || undefined,
          notes: loanRepayForm.notes || undefined,
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        alert(d.error || "Failed to record repayment.");
        return;
      }
      setLoanRepayForm({ amountUsd: "", amountPkr: "", dollarRate: "", repayDate: "", method: "", notes: "" });
      refetchLoanRepay();
      queryClient.invalidateQueries({ queryKey: ["/api/account/dollar-system/list"] });
    } catch {
      alert("Failed to record repayment.");
    } finally {
      setLoanRepaySubmitting(false);
    }
  };

  // Paid Alibaba row modals: Order Details (buyer breakdown) + Payment Verify (status update)
  const [orderDetailItem, setOrderDetailItem] = useState<any>(null);
  const [verifyItem, setVerifyItem] = useState<any>(null);
  const [verifyForm, setVerifyForm] = useState<any>({ status: "", payDate: "", detail: "" });
  const [verifySubmitting, setVerifySubmitting] = useState(false);

  // "Company & BV Date Details" modal — the Paid Alibaba table's eye icon
  const [bvDetailItem, setBvDetailItem] = useState<any>(null);
  const [bvDetailDate, setBvDetailDate] = useState("");
  const [bvDetailSaving, setBvDetailSaving] = useState(false);
  // Old page: a row whose GM BV date is not in the current year shows a red date and
  // the "Company & BV Date Details" eye (isOldDate).
  const bvExpiring = (row: any) => {
    if (!row?.gmBvDate) return true;
    const d = new Date(row.gmBvDate);
    return isNaN(d.getTime()) || d.getFullYear() !== new Date().getFullYear();
  };
  const openBvDetail = (row: any) => {
    setBvDetailItem(row);
    setBvDetailDate(row.accountBvDate || row.gmBvDate?.slice(0, 10) || "");
  };
  const bvDetailEndDate = (() => {
    if (!bvDetailDate) return "";
    const d = new Date(bvDetailDate);
    if (isNaN(d.getTime())) return "";
    d.setFullYear(d.getFullYear() + 1);
    return d.toISOString().slice(0, 10);
  })();
  const saveBvDetail = async () => {
    const isLegacy = bvDetailItem?.source === "legacy";
    if ((!isLegacy && !bvDetailItem?.gmEntryId) || (isLegacy && !bvDetailItem?.gmBvId) || !bvDetailDate) return;
    setBvDetailSaving(true);
    try {
      const url = isLegacy
        ? `/api/account/dollar-system/legacy-gmaccount/${bvDetailItem.gmBvId}/bv-date`
        : `/api/account/gm-entries/${bvDetailItem.gmEntryId}/bv-date`;
      const res = await fetch(url, {
        method: "PATCH",
        headers: { ...getAuthHeader(), "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ bvDate: bvDetailDate }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        alert(d.error || "Failed to update BV date.");
        return;
      }
      queryClient.invalidateQueries({ queryKey: ["/api/account/dollar-system/paid-alibaba"] });
      setBvDetailItem(null);
    } catch {
      alert("Failed to update BV date.");
    } finally {
      setBvDetailSaving(false);
    }
  };

  // Dollar Allocation / Pay Alibaba Modal State
  const [dollarModalItem, setDollarModalItem] = useState<any>(null);
  const [dollarSlots, setDollarSlots] = useState<any[]>([]);
  const [dollarForm, setDollarForm] = useState<any>({
    memberId: "",
    orderId: "",
    sliderMin: 0,
    sliderMax: 100,
    removeUnselected: true,
    dollar: "0.00",
    dollarRate: "0.00",
    pkrAmount: "0.00",
    date: format(new Date(), "yyyy-MM-dd"),
    type: "",
    detail: "",
  });
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [allocError, setAllocError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // The slider's actual upper bound — starts as a guess from the order's own
  // target, then widens (see openDollarModal) once the real buyer balances are
  // known, so a single buy record bigger than that guess never goes invisible.
  const [sliderBound, setSliderBound] = useState(500);

  const sliderTrackRef = useRef<HTMLDivElement>(null);
  const dollarFormRef = useRef(dollarForm);
  dollarFormRef.current = dollarForm;
  const dollarSlotsRef = useRef(dollarSlots);
  dollarSlotsRef.current = dollarSlots;
  const [activeThumb, setActiveThumb] = useState<"min" | "max" | null>(null);

  // Mirrors the legacy PHP's addPriceRangeToRepeater: pick the smallest available
  // buys first until the order's dollar amount is fully covered.
  function allocateSmallestFirst(records: any[], orderAmount: number) {
    const sorted = [...records].sort((a, b) => Number(a.dollars) - Number(b.dollars));
    let remaining = orderAmount;
    const slots: any[] = [];
    for (const r of sorted) {
      const dollars = Number(r.dollars) || 0;
      const useDollar = Math.max(0, Math.min(dollars, remaining));
      remaining -= useDollar;
      slots.push({
        id: String(r.id),
        // Suggested, not auto-applied — the user must tick each slot
        // themselves before it counts toward the allocated total.
        checked: false,
        buyerName: r.name || "-",
        buyDate: r.buy_date ? safeDate(r.buy_date, "yyyy-MM-dd") : "-",
        email: r.buyer_reference_paypal_email || "",
        rate: Number(r.dollar_rate) || 0,
        totalShort: r.total_short_dollars ?? "-",
        dollars,
        useDollar: Number(useDollar.toFixed(2)),
      });
      if (remaining <= 0) break;
    }
    return { slots, shortfall: Math.max(0, remaining) };
  }

  // Mirrors the legacy PHP's addPriceRangeToRepeater_temp: prefer a single exact
  // match first, otherwise accumulate smaller buys (strictly less than what's left).
  function allocateExactMatchFirst(records: any[], orderAmount: number) {
    const exact = records.find((r: any) => Math.abs(Number(r.dollars) - orderAmount) < 0.005);
    if (exact) {
      return {
        slots: [{
          id: String(exact.id),
          checked: false,
          buyerName: exact.name || "-",
          buyDate: exact.buy_date ? safeDate(exact.buy_date, "yyyy-MM-dd") : "-",
          email: exact.buyer_reference_paypal_email || "",
          rate: Number(exact.dollar_rate) || 0,
          totalShort: exact.total_short_dollars ?? "-",
          dollars: Number(exact.dollars) || 0,
          useDollar: Number(exact.dollars) || 0,
        }],
        shortfall: 0,
      };
    }
    // No single exact match — fall back to smallest-first, same as the
    // Standard allocator, clamping the last slot's Use Dollar to whatever's
    // left. A strict "only strictly-smaller records" rule here used to skip
    // every record once the remaining target dropped below their size,
    // sometimes leaving nothing (or too little) to even offer the user.
    const sorted = [...records].sort((a, b) => Number(a.dollars) - Number(b.dollars));
    let remaining = orderAmount;
    const slots: any[] = [];
    for (const r of sorted) {
      const dollars = Number(r.dollars) || 0;
      const useDollar = Math.max(0, Math.min(dollars, remaining));
      remaining -= useDollar;
      slots.push({
        id: String(r.id),
        checked: false,
        buyerName: r.name || "-",
        buyDate: r.buy_date ? safeDate(r.buy_date, "yyyy-MM-dd") : "-",
        email: r.buyer_reference_paypal_email || "",
        rate: Number(r.dollar_rate) || 0,
        totalShort: r.total_short_dollars ?? "-",
        dollars,
        useDollar: Number(useDollar.toFixed(2)),
      });
      if (remaining <= 0) break;
    }
    return { slots, shortfall: Math.max(0, remaining) };
  }

  // A deliberately huge sentinel for the modal's first, unfiltered load — wide
  // enough that no real dollar_buying balance could ever exceed it — so the
  // discovery fetch below always sees every available buy regardless of size.
  function mapRecordToSlot(r: any, useDollar: number, checked: boolean) {
    const dollars = Number(r.dollars) || 0;
    return {
      id: String(r.id),
      checked,
      buyerName: r.name || "-",
      buyDate: r.buy_date ? safeDate(r.buy_date, "yyyy-MM-dd") : "-",
      email: r.buyer_reference_paypal_email || "",
      rate: Number(r.dollar_rate) || 0,
      totalShort: r.total_short_dollars ?? "-",
      dollars,
      useDollar: Number(useDollar.toFixed(2)),
    };
  }

  /** Legacy slider browse: list every short whose $ rate is in the slider range. */
  function listAllSlotsInRange(records: any[], targetDollar: number, previousSlots: any[]) {
    const prevById = new Map(previousSlots.map((s) => [s.id, s]));
    const sorted = [...records].sort(
      (a, b) => Number(a.dollar_rate) - Number(b.dollar_rate) || Number(a.dollars) - Number(b.dollars),
    );
    let remaining = targetDollar;
    return sorted.map((r) => {
      const dollars = Number(r.dollars) || 0;
      const prev = prevById.get(String(r.id));
      const suggested = Math.max(0, Math.min(dollars, remaining));
      remaining -= suggested;
      const useDollar = prev?.useDollar ?? suggested;
      return mapRecordToSlot(r, Number(useDollar) || 0, !!prev?.checked);
    });
  }

  const loadAndAllocate = async (
    min: number,
    max: number,
    targetDollar: number,
    isTemp: boolean,
    _rate: number,
    opts?: { listAllInRange?: boolean; previousSlots?: any[]; isTemp?: boolean },
  ) => {
    setSlotsLoading(true);
    try {
      const tempFlag = opts?.isTemp ?? isTemp;
      const tempQ = tempFlag ? "&temp=true" : "";
      const res = await apiRequestJson<{ records: any[] }>(
        "GET",
        `/api/account/dollar-system/buyer-dollar-short?min=${min}&max=${max}${tempQ}`,
      );
      const records = res?.records || [];
      const previousSlots = opts?.previousSlots ?? [];
      let slots: any[];
      let shortfall = 0;

      if (opts?.listAllInRange) {
        slots = listAllSlotsInRange(records, targetDollar, previousSlots);
        setAllocError("");
      } else if (isTemp) {
        ({ slots, shortfall } = allocateExactMatchFirst(records, targetDollar));
        setAllocError(shortfall > 0.01
          ? `Not enough dollar amounts available to cover the entire order amount (short by $${shortfall.toFixed(2)}).`
          : "");
      } else {
        ({ slots, shortfall } = allocateSmallestFirst(records, targetDollar));
        setAllocError(shortfall > 0.01
          ? `Not enough dollar amounts available to cover the entire order amount (short by $${shortfall.toFixed(2)}).`
          : "");
      }
      setDollarSlots(slots);
    } catch (err) {
      console.error("Failed to load buyer dollar short records:", err);
      setDollarSlots([]);
      setAllocError("Failed to load available buyer balances.");
    } finally {
      setSlotsLoading(false);
    }
  };

  // Slider 0–500 = dollar RATE range (legacy ionRangeSlider / func.php min–max).
  const SLIDER_MAX_BOUND = 500;

  const handleSliderChange = (type: "min" | "max", val: number) => {
    const bound = sliderBound;
    const cleanVal = Math.max(0, Math.min(bound, Math.round(val)));
    setDollarForm((prev: any) => {
      if (type === "min") {
        const newMin = Math.min(cleanVal, prev.sliderMax ?? bound);
        return { ...prev, sliderMin: newMin };
      } else {
        const newMax = Math.max(cleanVal, prev.sliderMin ?? 0);
        return { ...prev, sliderMax: newMax };
      }
    });
  };

  const startDragging = (thumb: "min" | "max", e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setActiveThumb(thumb);
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!activeThumb || !sliderTrackRef.current) return;
    const bound = sliderBound;
    const rect = sliderTrackRef.current.getBoundingClientRect();
    const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const val = Math.round(pos * bound);
    handleSliderChange(activeThumb, val);
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (activeThumb) {
      try {
        (e.target as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {}
      setActiveThumb(null);
      // Mirrors the PHP slider's onFinish: re-fetch the available buy pool for the
      // new range and re-run the same allocation the modal opened with.
      const form = dollarFormRef.current;
      const targetDollar = parseFloat(form.dollar) || 0;
      const rate = parseFloat(dollarModalItem?.rate || 0) || 0;
      setDollarForm((prev: any) => ({ ...prev, removeUnselected: true }));
      loadAndAllocate(
        form.sliderMin ?? 0,
        form.sliderMax ?? sliderBound,
        targetDollar,
        !!form.isTemp,
        rate,
        { listAllInRange: true, previousSlots: dollarSlotsRef.current, isTemp: !!form.isTemp },
      );
    }
  };

  const handleTrackPointerDown = (e: React.PointerEvent) => {
    if (!sliderTrackRef.current) return;
    const bound = sliderBound;
    const rect = sliderTrackRef.current.getBoundingClientRect();
    const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const val = Math.round(pos * bound);
    const distMin = Math.abs(val - (dollarForm.sliderMin ?? 0));
    const distMax = Math.abs(val - (dollarForm.sliderMax ?? bound));
    if (distMin < distMax) {
      handleSliderChange("min", val);
      startDragging("min", e);
    } else {
      handleSliderChange("max", val);
      startDragging("max", e);
    }
  };

  const openDollarModal = (item: any, isTemp: boolean = false) => {
    const targetDollar = parseFloat(item.dollar || item.customerDollar || 0) || 0;
    const rateVal = parseFloat(item.rate || 0) || 0;
    const pkrVal = item.pkr ? Number(item.pkr) : Math.round(targetDollar * rateVal);
    const dateVal = item.date ? safeDate(item.date, "yyyy-MM-dd") : format(new Date(), "yyyy-MM-dd");

    setSliderBound(SLIDER_MAX_BOUND);
    setDollarModalItem({ ...item, pkr: pkrVal, rate: rateVal });
    setDollarSlots([]);
    setAllocError("");
    setDollarForm({
      isTemp,
      gmEntryId: item.id,
      gmDrmId: item.drmId,
      partialReceiptId: item.partialReceiptId || null,
      memberId: item.memberId || "",
      orderId: item.orderId || "",
      sliderMin: 0,
      sliderMax: SLIDER_MAX_BOUND,
      removeUnselected: true,
      dollar: String(targetDollar.toFixed(2)),
      dollarRate: String(rateVal.toFixed(2)),
      pkrAmount: "0.00",
      date: dateVal,
      type: item.type || "New",
      detail: item.notes || item.detail || ""
    });
    loadAndAllocate(0, SLIDER_MAX_BOUND, targetDollar, isTemp, rateVal, {
      listAllInRange: true,
      previousSlots: [],
      isTemp,
    });
  };

  const handleUseDollarChange = (id: string, val: string) => {
    const numVal = parseFloat(val) || 0;
    setDollarSlots(prev => prev.map(s => {
      if (s.id === id) {
        const useDollar = numVal > s.dollars ? s.dollars : val;
        const used = parseFloat(String(useDollar)) || 0;
        return { ...s, useDollar, checked: used > 0 ? true : s.checked };
      }
      return s;
    }));
  };

  const handleSlotToggle = (id: string) => {
    setDollarSlots(prev => prev.map(s => s.id === id ? { ...s, checked: !s.checked } : s));
  };

  const handleSlotDelete = (id: string) => {
    setDollarSlots(prev => prev.filter(s => s.id !== id));
  };

  const handleRemoveUnselectedToggle = (checked: boolean) => {
    setDollarForm((prev: any) => ({ ...prev, removeUnselected: checked }));
    if (checked) {
      const form = dollarFormRef.current;
      const targetDollar = parseFloat(form.dollar) || 0;
      const rate = parseFloat(dollarModalItem?.rate || 0) || 0;
      loadAndAllocate(
        form.sliderMin ?? 0,
        form.sliderMax ?? sliderBound,
        targetDollar,
        !!form.isTemp,
        rate,
        { listAllInRange: true, previousSlots: dollarSlotsRef.current, isTemp: !!form.isTemp },
      );
    }
  };

  const {
    totalUsedDollars,
    totalUsedPkrs,
    customDollarRate,
    profitOrLoss,
    remainingDollars,
    shortSum,
    dollarPkr,
    isProfit
  } = useMemo(() => {
    if (!dollarModalItem) return { totalUsedDollars: 0, totalUsedPkrs: 0, customDollarRate: "0.00", profitOrLoss: "0.00", remainingDollars: "0.00", shortSum: "0.00", dollarPkr: "0", isProfit: false };

    // Only checked slots count toward the allocated total — a suggested slot
    // sits in the list with its own suggested Use Dollar amount, but doesn't
    // contribute anything until the user explicitly ticks it themselves.
    const checkedSlots = dollarSlots.filter(s => s.checked);
    const totalUsed = checkedSlots.reduce((acc, s) => acc + (parseFloat(s.useDollar) || 0), 0);
    const totalPkrs = checkedSlots.reduce((acc, s) => acc + ((parseFloat(s.useDollar) || 0) * (parseFloat(s.rate) || 0)), 0);

    const targetDollar = parseFloat(dollarForm.dollar) || 0;
    const cusRate = totalUsed > 0 ? (totalPkrs / totalUsed).toFixed(2) : "0.00";

    const customerPaidPkr = parseFloat(dollarModalItem.pkr) || (targetDollar * (parseFloat(dollarModalItem.rate) || 0));
    const cusDollarRatePkr = targetDollar * parseFloat(cusRate || "0");
    const pkrDiffer = customerPaidPkr - cusDollarRatePkr;
    const pftLoss = parseFloat(cusRate) > 0 ? (pkrDiffer / parseFloat(cusRate)).toFixed(2) : "0.00";
    const remain = Math.max(0, targetDollar - totalUsed).toFixed(2);
    const shortS = (totalUsed + 2991).toFixed(2);

    return {
      totalUsedDollars: totalUsed,
      totalUsedPkrs: totalPkrs,
      customDollarRate: cusRate,
      profitOrLoss: pftLoss,
      remainingDollars: remain,
      shortSum: shortS,
      dollarPkr: Math.round(totalPkrs).toLocaleString(),
      isProfit: pkrDiffer >= 0
    };
  }, [dollarModalItem, dollarSlots, dollarForm.dollar]);

  const canSubmitDollarForm = dollarSlots.some(s => s.checked)
    && Math.abs(totalUsedDollars - (parseFloat(dollarForm.dollar) || 0)) < 0.01;

  const handleConfirmBuy = async (id: string) => {
    if (confirmingBuyId) return;
    setConfirmingBuyId(id);
    setConfirmBuyError("");
    try {
      await apiRequestJson("POST", `/api/account/dollar-system/buying/${id}/confirm`, {});
      queryClient.invalidateQueries({ queryKey: ["/api/account/dollar-system/list"] });
    } catch (err: any) {
      setConfirmBuyError(err?.message || "Failed to confirm buy.");
    } finally {
      setConfirmingBuyId(null);
    }
  };

  function resolveMediaUrl(url: string | null | undefined): string | null {
    if (!url) return null;
    if (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("data:")) return url;
    if (url.startsWith("/")) return `${window.location.origin}${url}`;
    return url;
  }

  const handleBalanceStatusChange = async (id: string, status: string, statusDate?: string) => {
    if (balanceStatusUpdatingId) return;
    setBalanceStatusUpdatingId(id);
    setConfirmBuyError("");
    try {
      await apiRequestJson("PATCH", `/api/account/dollar-system/buying/${id}/balance-status`, { status, statusDate: statusDate || undefined });
      queryClient.invalidateQueries({ queryKey: ["/api/account/dollar-system/list"] });
    } catch (err: any) {
      setConfirmBuyError(err?.message || "Failed to update status.");
    } finally {
      setBalanceStatusUpdatingId(null);
    }
  };

  const handleDollarSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const orderUsd = parseFloat(dollarForm.dollar) || 0;
    if (!canSubmitDollarForm) {
      toast({
        title: "Cannot submit payment",
        description:
          totalUsedDollars < 0.01
            ? "Select at least one buyer short and enter the Use Dollar amount."
            : `Allocated $${totalUsedDollars.toFixed(2)} must match order amount $${orderUsd.toFixed(2)}.`,
        variant: "destructive",
      });
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    setAllocError("");
    const companyLabel = dollarModalItem?.company || "Company";
    try {
      await apiRequestJson("POST", "/api/account/dollar-system/allocate-payment", {
        gmEntryId: dollarForm.gmEntryId,
        gmDrmId: dollarForm.gmDrmId,
        partialReceiptId: dollarForm.partialReceiptId || null,
        companyName: companyLabel,
        memberId: dollarForm.memberId,
        orderId: dollarForm.orderId,
        targetDollar: orderUsd,
        customerPaidPkr: parseFloat(dollarModalItem?.pkr) || 0,
        customDollarRate,
        dollarRate: parseFloat(dollarForm.dollarRate) || null,
        profitOrLoss,
        type: dollarForm.type,
        detail: dollarForm.detail,
        allocations: dollarSlots.filter(s => s.checked).map(s => ({
          dollarBuyingId: s.id,
          useDollar: parseFloat(s.useDollar) || 0,
          rate: s.rate,
        })),
      });
      queryClient.invalidateQueries({ queryKey: ["/api/account/dollar-system/list"] });
      queryClient.invalidateQueries({ queryKey: ["/api/account/dollar-system/partial-payment"] });
      queryClient.invalidateQueries({ queryKey: ["/api/account/dollar-system/paid-alibaba"] });
      setDollarModalItem(null);
      toast({
        title: "Paid to Alibaba — recorded",
        description: `${companyLabel}: $${orderUsd.toFixed(2)} allocated${dollarForm.orderId ? ` (Order ${dollarForm.orderId})` : ""}. Payment is processing; verify under Paid Alibaba when complete.`,
      });
    } catch (err: any) {
      const msg = err?.message || "Failed to submit payment.";
      setAllocError(msg);
      toast({
        title: "Payment not saved",
        description: msg,
        variant: "destructive",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifyItem || !verifyForm.status || verifySubmitting) return;
    setVerifySubmitting(true);
    try {
      if (verifyItem.source === "legacy") {
        // Old-DRM row: same form as the old page, saved as an app override.
        await apiRequestJson("PATCH", `/api/account/dollar-system/legacy-dollar-pay/${encodeURIComponent(String(verifyItem.id))}/status`, {
          status: verifyForm.status,
          payDate: verifyForm.payDate || undefined,
          detail: verifyForm.detail || undefined,
        });
      } else {
        await apiRequestJson("PATCH", `/api/account/ab-payments/${verifyItem.id}/status`, {
          status: verifyForm.status,
          paidDate: verifyForm.payDate || undefined,
          notes: verifyForm.detail || undefined,
          reason: "Updated via Paid Alibaba Payment Verify form",
        });
      }
      queryClient.invalidateQueries({ queryKey: ["/api/account/dollar-system/paid-alibaba"] });
      queryClient.invalidateQueries({ queryKey: ["/api/account/dollar-system/list"] });
      setVerifyItem(null);
      toast({
        title: "Payment status updated",
        description: `${verifyItem?.company || "Company"} marked as ${verifyForm.status}.`,
      });
    } catch (err: any) {
      toast({
        title: "Failed to update payment",
        description: err?.message || "Could not update payment status.",
        variant: "destructive",
      });
    } finally {
      setVerifySubmitting(false);
    }
  };

  const { data, isLoading } = useQuery({
    queryKey: ["/api/account/dollar-system/list", quarterFilter],
    queryFn: () =>
      apiRequestJson("GET", `/api/account/dollar-system/list?quarter=${encodeURIComponent(quarterFilter)}`),
  });

  const paidAbParams = new URLSearchParams();
  if (paidAbSearch) paidAbParams.set("search", paidAbSearch);
  if (paidAbStart) paidAbParams.set("fromDate", paidAbStart);
  if (paidAbEnd) paidAbParams.set("toDate", paidAbEnd);
  if (paidAbStatus !== "all") paidAbParams.set("status", paidAbStatus);
  const { data: paidAbData } = useQuery({
    queryKey: ["/api/account/dollar-system/paid-alibaba", paidAbSearch, paidAbStart, paidAbEnd, paidAbStatus],
    queryFn: () => apiRequestJson("GET", `/api/account/dollar-system/paid-alibaba?${paidAbParams.toString()}`),
  });
  const paidAlibabaRows = paidAbData?.records || [];
  const paidAbCounts = paidAbData?.counts || { processing: 0, paid: 0, all: 0 };
  const paidAbTotals = paidAbData?.totals || { totalDollar: 0, totalExDisc: 0, cusProfit: 0, cusLoss: 0, currentProfit: 0, currentLoss: 0 };
  const paidAbQuarter = paidAbData?.quarterChips || null;

  const { data: buyerDetailData, isLoading: buyerDetailLoading } = useQuery({
    queryKey: ["/api/account/dollar-system/paid-alibaba/buyer-detail", orderDetailItem?.id],
    queryFn: () => apiRequestJson("GET", `/api/account/dollar-system/paid-alibaba/${orderDetailItem.id}/buyer-detail`),
    enabled: !!orderDetailItem,
  });
  const buyerDetailRows = buyerDetailData?.records || [];

  const ws = data?.walletStats || {};
  const fullPayments = data?.fullPayments || [];
  const partialPayments = data?.partialPayments || [];
  const loans = data?.loans || [];
  const pendingApprovals = data?.pendingApprovals || [];
  const abLiabilities = data?.abLiabilities || {};
  const partRecvTotals = data?.partialPaymentReceivedTotals || null;
  const dts = data?.dailyTxSummary || {
    balance:{count:0,sum:0,items:[]}, buy:{count:0,sum:0,items:[]},
    sell:{count:0,sum:0,items:[]}, martini:{count:0,sum:0,items:[]}, notUsed:{count:0,sum:0,items:[]}
  };
  const counts = data?.counts || { full:0, partial:0, pending:0, temp:0 };

  const flt = (arr: any[], search: string, s?: string, e?: string) => arr.filter((item: any) => {
    if (search) {
      const t = search.toLowerCase();
      if (!Object.values(item).some(v => String(v||"").toLowerCase().includes(t))) return false;
    }
    const d = item.date || item.abDate || item.createdAt;
    if (d) {
      try {
        const ds = safeDate(d, "yyyy-MM-dd", "");
        if (s && ds < s) return false;
        if (e && ds > e) return false;
      } catch { return true; }
    } else if (s || e) return false;
    return true;
  });

  // FULL tab: paged on the server, 20 per page (old + new GMs are ~4k rows); search, dates,
  // NC/RC/EC filter and the Cash Received totals are computed over all rows there.
  const FULL_PAGE_SIZE = TABLE_PAGE_SIZE;
  const [fullPage, setFullPage] = useState(1);
  const [partialPage, setPartialPage] = useState(1);
  const [partialPendingPage, setPartialPendingPage] = useState(1);
  const [loanPage, setLoanPage] = useState(1);
  const [pendPage, setPendPage] = useState(1);
  const [paidAbPage, setPaidAbPage] = useState(1);
  const [fullSearchDebounced, setFullSearchDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setFullSearchDebounced(fullSearch.trim()), 350);
    return () => clearTimeout(t);
  }, [fullSearch]);
  useEffect(() => { setFullPage(1); }, [fullSearchDebounced, fullStart, fullEnd, fullTypeFilter]);
  const [partialSearchDebounced, setPartialSearchDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setPartialSearchDebounced(partialSearch.trim()), 350);
    return () => clearTimeout(t);
  }, [partialSearch]);
  useEffect(() => { setPartialPage(1); }, [partialSearchDebounced, partialStart, partialEnd]);
  useEffect(() => { setPartialPendingPage(1); }, [partialSearch, partialStart, partialEnd]);
  useEffect(() => { setLoanPage(1); }, [loanSearch, loanStart, loanEnd, loanTypeFilter]);
  useEffect(() => { setPendPage(1); }, [pendSearch, pendStart, pendEnd]);
  useEffect(() => { setPaidAbPage(1); }, [paidAbSearch, paidAbStart, paidAbEnd, paidAbStatus]);
  const { data: fullPaged, isFetching: fullFetching } = useQuery<any>({
    queryKey: ["/api/account/dollar-system/full-payments", fullPage, fullSearchDebounced, fullStart, fullEnd, fullTypeFilter],
    queryFn: () => {
      const q = new URLSearchParams({ page: String(fullPage), pageSize: String(FULL_PAGE_SIZE), type: fullTypeFilter });
      if (fullSearchDebounced) q.set("search", fullSearchDebounced);
      if (fullStart) q.set("start", fullStart);
      if (fullEnd) q.set("end", fullEnd);
      return apiRequestJson("GET", `/api/account/dollar-system/full-payments?${q.toString()}`);
    },
    placeholderData: (prev: any) => prev,
  });
  const fFull: any[] = fullPaged?.data || [];
  const fullTotal = Number(fullPaged?.total || 0);
  const fullTotalPages = Math.max(1, Math.ceil(fullTotal / FULL_PAGE_SIZE));
  const fullAllCount = Number(fullPaged?.counts?.all || 0);
  const ncFullCount = Number(fullPaged?.counts?.nc || 0);
  const rcFullCount = Number(fullPaged?.counts?.rc || 0);
  const ecFullCount = Number(fullPaged?.counts?.ec || 0);

  const { data: partialClearedPaged, isFetching: partialClearedFetching } = useQuery<any>({
    queryKey: ["/api/account/dollar-system/partial-payments", "cleared", partialPage, partialSearchDebounced, partialStart, partialEnd],
    queryFn: () => {
      const q = new URLSearchParams({ page: String(partialPage), pageSize: String(TABLE_PAGE_SIZE), mode: "cleared" });
      if (partialSearchDebounced) q.set("search", partialSearchDebounced);
      if (partialStart) q.set("start", partialStart);
      if (partialEnd) q.set("end", partialEnd);
      return apiRequestJson("GET", `/api/account/dollar-system/partial-payments?${q.toString()}`);
    },
    placeholderData: (prev: any) => prev,
  });
  const partialClearedTotal = Number(partialClearedPaged?.total ?? counts.partial ?? 0);
  const fPartial: any[] =
    partialClearedPaged?.data != null
      ? partialClearedPaged.data
      : (() => {
          const cleared = partialPayments.filter((p: any) => p.fullyPaid);
          return flt(cleared, partialSearch, partialStart, partialEnd);
        })();
  const partialPending = useMemo(() => partialPayments.filter((p: any) => !p.fullyPaid), [partialPayments]);
  const fPartialPending = useMemo(() => flt(partialPending, partialSearch, partialStart, partialEnd), [partialPending, partialSearch, partialStart, partialEnd]);

  const ncLoanCount = useMemo(() => flt(loans, loanSearch, loanStart, loanEnd).filter((p: any)=>p.type==="New").length, [loans, loanSearch, loanStart, loanEnd]);
  const rcLoanCount = useMemo(() => flt(loans, loanSearch, loanStart, loanEnd).filter((p: any)=>p.type==="Rc"||p.type==="Rc-Up").length, [loans, loanSearch, loanStart, loanEnd]);
  const ecLoanCount = useMemo(() => flt(loans, loanSearch, loanStart, loanEnd).filter((p: any)=>p.type==="Ec").length, [loans, loanSearch, loanStart, loanEnd]);

  const fLoan = useMemo(() => {
    const base = flt(loans, loanSearch, loanStart, loanEnd);
    if (loanTypeFilter === "all") return base;
    if (loanTypeFilter === "Rc") return base.filter((p: any) => p.type === "Rc" || p.type === "Rc-Up");
    return base.filter((p: any) => p.type === loanTypeFilter);
  }, [loans, loanSearch, loanStart, loanEnd, loanTypeFilter]);
  const fPend    = useMemo(() => flt(pendingApprovals,pendSearch,    pendStart,    pendEnd),    [pendingApprovals,pendSearch,    pendStart,    pendEnd]);

  const fullUsd  = Number(fullPaged?.totals?.usd || 0);
  const fullPkr  = Number(fullPaged?.totals?.pkr || 0);
  const partUsd  = Number(partialClearedPaged?.totals?.usd ?? fPartial.reduce((a: number, r: any) => a + Number(r.dollar||0), 0));
  const partPkr  = Number(partialClearedPaged?.totals?.pkr ?? fPartial.reduce((a: number, r: any) => a + Number(r.pkr||0), 0));
  const partRecvCashUsd = partRecvTotals
    ? Number(partRecvTotals.cashReceivedUsd || 0) + Number(partRecvTotals.extraDiscountUsd || 0)
    : fPartialPending.reduce((a: number, r: any) => a + Number(r.dollar || 0), 0);
  const partRecvCashPkr = partRecvTotals
    ? Number(partRecvTotals.cashReceivedPkr || 0) + Number(partRecvTotals.extraDiscountPkr || 0)
    : fPartialPending.reduce((a: number, r: any) => a + Number(r.pkr || 0), 0);
  const partRecvOnlineUsd = partRecvTotals ? Number(partRecvTotals.onlinePaidUsd || 0) : Number(abLiabilities.partialOnlinePaidUsd || 0);
  const partRecvOnlinePkr = partRecvTotals ? Number(partRecvTotals.onlinePaidPkr || 0) : Number(abLiabilities.partialOnlinePaidPkr || 0);
  const partRecvCustUsd = partRecvTotals ? Number(partRecvTotals.customerPaidUsd || 0) : partRecvCashUsd;
  const partRecvCustPkr = partRecvTotals ? Number(partRecvTotals.customerPaidPkr || 0) : partRecvCashPkr;
  const txItems  = useMemo(() => {
    const m: Record<string, any[]> = { balance: dts.balance?.items||[], buy: dts.buy?.items||[], sell: dts.sell?.items||[], martini: dts.martini?.items||[], notUsed: dts.notUsed?.items||[] };
    return m[activeTxTab] || [];
  }, [activeTxTab, dts]);
  const TX_PAGE_SIZE = TABLE_PAGE_SIZE;
  const txTotalPages = Math.max(1, Math.ceil(txItems.length / TX_PAGE_SIZE));
  const txPagedItems = useMemo(() => paginate(txItems, txPage, TX_PAGE_SIZE), [txItems, txPage]);

  // ── Excel export (all rows matching the current filters, not just the visible page) ──
  const [exporting, setExporting] = useState(false);
  const d10 = (v: any) => (v ? String(v).slice(0, 10) : "");
  const FULL_EXPORT_COLS: ExportColumn[] = [
    { key: "drmId", header: "Drm id" },
    { key: "date", header: "Created Date", format: d10 },
    { key: "company", header: "Company" },
    { key: "salePerson", header: "Sale Person" },
    { key: "dollar", header: "Dollar" },
    { key: "customerDollar", header: "Cus Dollar" },
    { key: "pkr", header: "Pkr" },
    { key: "rate", header: "Dollar Rate" },
    { key: "exDisc", header: "Ex-Disc" },
    { key: "exDiscPkr", header: "Ex-Disc Pkr" },
    { key: "package", header: "Package" },
    { key: "type", header: "Type" },
    { key: "expireDate", header: "Expire", format: d10 },
    { key: "dropout", header: "Droupout" },
    { key: "status", header: "Status" },
  ];
  const PARTIAL_EXPORT_COLS: ExportColumn[] = [
    { key: "drmId", header: "Drm Id" },
    { key: "memberId", header: "Member Id" },
    { key: "orderId", header: "Order Id" },
    { key: "company", header: "Company" },
    { key: "salePerson", header: "Sale Person" },
    { key: "package", header: "Package" },
    { key: "type", header: "Type" },
    { key: "dollar", header: "Dollar" },
    { key: "rate", header: "Dollar Rate" },
    { key: "pkr", header: "Pkr" },
    { key: "expireDate", header: "Expiry Date", format: (_v: any, r: any) => d10(r.bvEndDate || r.expireDate) },
    { key: "discount", header: "Discount" },
    { key: "exDisc", header: "Extra Discount" },
    { key: "exDiscPkr", header: "Extra Pkr Discount" },
    { key: "paymentStatus", header: "Status" },
    { key: "date", header: "Create", format: d10 },
    { key: "accountantStatus", header: "Accountant", format: (v: any) => v || "Pending" },
    { key: "hodStatus", header: "HOD", format: (v: any) => v || "Pending" },
    { key: "installments", header: "Installments", format: (_v: any, r: any) => (r.installmentsTotal ? `${r.installmentsCollected || 0}/${r.installmentsTotal}` : "") },
    { key: "payDate", header: "Pay Date", format: d10 },
  ];
  const fetchAllPages = async (url: string, params: Record<string, string>) => {
    const rows: any[] = [];
    for (let page = 1; page <= 200; page++) {
      const q = new URLSearchParams({ ...params, page: String(page), pageSize: "100" });
      const res: any = await apiRequestJson("GET", `${url}?${q.toString()}`);
      const data: any[] = res?.data || [];
      rows.push(...data);
      if (data.length < 100 || rows.length >= Number(res?.total || 0)) break;
    }
    return rows;
  };
  const runExport = async (name: string, load: () => Promise<any[]> | any[], cols: ExportColumn[]) => {
    if (exporting) return;
    setExporting(true);
    try {
      const rows = await load();
      if (!rows.length) {
        toast({ title: "Nothing to export", description: "No rows match the current filters." });
        return;
      }
      exportToExcel(rows, cols, name);
    } catch (e: any) {
      toast({ title: "Export failed", description: e?.message || "Please try again", variant: "destructive" });
    } finally {
      setExporting(false);
    }
  };
  const exportFull = () => runExport("dollar_system_full", () => {
    const p: Record<string, string> = { type: fullTypeFilter };
    if (fullSearchDebounced) p.search = fullSearchDebounced;
    if (fullStart) p.start = fullStart;
    if (fullEnd) p.end = fullEnd;
    return fetchAllPages("/api/account/dollar-system/full-payments", p);
  }, FULL_EXPORT_COLS);
  const exportPartialCleared = () => runExport("dollar_system_partial", () => {
    if (partialClearedPaged?.data == null) return fPartial;
    const p: Record<string, string> = { mode: "cleared" };
    if (partialSearchDebounced) p.search = partialSearchDebounced;
    if (partialStart) p.start = partialStart;
    if (partialEnd) p.end = partialEnd;
    return fetchAllPages("/api/account/dollar-system/partial-payments", p);
  }, PARTIAL_EXPORT_COLS);
  const exportPartialPending = () => runExport("dollar_system_partial_pending", () => fPartialPending, PARTIAL_EXPORT_COLS);

  const fPartialPagedClient = useMemo(() => paginate(fPartial, partialPage), [fPartial, partialPage]);
  const fPartialPaged = partialClearedPaged?.data != null ? fPartial : fPartialPagedClient;
  const fPartialPendingPaged = useMemo(() => paginate(fPartialPending, partialPendingPage), [fPartialPending, partialPendingPage]);
  const fLoanPaged = useMemo(() => paginate(fLoan, loanPage), [fLoan, loanPage]);
  const fPendPaged = useMemo(() => paginate(fPend, pendPage), [fPend, pendPage]);
  const paidAlibabaPaged = useMemo(() => paginate(paidAlibabaRows, paidAbPage), [paidAlibabaRows, paidAbPage]);

  const fmt2 = (v: any) => Number(v||0).toFixed(2);
  const fmtN = (v: any) => Number(v||0).toLocaleString();
  const fmtU = (v: any, d=2) => Number(v||0).toLocaleString(undefined, {minimumFractionDigits: d});

  if (isLoading) return <SidePanelPageSkeleton />;

  return (
    <>
      {viewItem && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50" style={{backdropFilter:"blur(4px)"}} onClick={()=>setViewItem(null)}>
          <div className="bg-white dark:bg-zinc-900 rounded-xl shadow-2xl w-full max-w-lg mx-4 overflow-hidden" onClick={e=>e.stopPropagation()}>
            <div className="bg-[#f39c12] px-6 py-4 flex items-center justify-between">
              <div className="text-white font-[1000] text-lg uppercase">Record Details</div>
              <button onClick={()=>setViewItem(null)} className="text-white hover:text-white/70"><X size={20}/></button>
            </div>
            <div className="p-6 space-y-3">
              {[["DRM ID",viewItem.drmId],["Company",viewItem.company],["Sale Person",viewItem.salePerson],["Member ID",viewItem.memberId],["Date",safeDate(viewItem.date, "dd MMM yyyy")],["Product",viewItem.package],["Order Type",viewItem.type],["Contract No",viewItem.orderId],["Dollar",viewItem.dollar?"$ "+viewItem.dollar:"-"],["Cus Dollar",viewItem.customerDollar?"$ "+viewItem.customerDollar:"-"],["PKR",viewItem.pkr?"PKR "+Number(viewItem.pkr).toLocaleString():"-"],["Dollar Rate",viewItem.rate?"PKR "+viewItem.rate:"-"],["Ex-Disc",viewItem.exDisc?"$ "+viewItem.exDisc:"-"],["Ex-Disc Pkr",viewItem.exDiscPkr?"PKR "+viewItem.exDiscPkr:"-"],["Status",viewItem.status]].map(([l,v])=>(
                <div key={l} className="flex items-start gap-2 text-[12px]"><span className="w-36 font-black text-gray-500 uppercase shrink-0 dark:text-zinc-400">{l}</span><span className="font-bold text-gray-800 dark:text-zinc-200">{v||"-"}</span></div>
              ))}
              {viewItem.proofUrl && <div className="pt-3 border-t border-gray-100"><a href={viewItem.proofUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 bg-[#00a65a] text-white px-4 py-2 rounded-md text-[11px] font-black uppercase hover:bg-[#008d4c]"><Eye size={14}/> View File</a></div>}
            </div>
          </div>
        </div>, document.body
      )}

      {txScreenshotItem && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 p-4" style={{ backdropFilter: "blur(4px)" }} onClick={() => setTxScreenshotItem(null)}>
          <div className="bg-white dark:bg-zinc-900 rounded-xl shadow-2xl w-full max-w-lg max-h-[90vh] overflow-hidden flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="px-4 py-3 flex items-center justify-between border-b border-gray-100 dark:border-zinc-800">
              <div className="text-sm font-black text-gray-900 dark:text-zinc-100 truncate">{txScreenshotItem.name || "Screenshot"}</div>
              <button type="button" onClick={() => setTxScreenshotItem(null)} className="text-gray-400 hover:text-gray-600 dark:hover:text-zinc-200"><X size={20} /></button>
            </div>
            <div className="p-4 overflow-auto flex-1 flex items-center justify-center bg-gray-50 dark:bg-zinc-950">
              {resolveMediaUrl(txScreenshotItem.screenshotUrl) ? (
                <img
                  src={resolveMediaUrl(txScreenshotItem.screenshotUrl)!}
                  alt="Payment screenshot"
                  className="max-w-full max-h-[70vh] rounded-md border border-gray-200 dark:border-zinc-800 object-contain"
                />
              ) : (
                <p className="text-sm text-gray-500 dark:text-zinc-400">No screenshot attached for this transaction.</p>
              )}
            </div>
            {resolveMediaUrl(txScreenshotItem.screenshotUrl) && (
              <div className="p-3 border-t border-gray-100 dark:border-zinc-800">
                <a
                  href={resolveMediaUrl(txScreenshotItem.screenshotUrl)!}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[11px] font-bold text-[#00a65a] hover:underline"
                >
                  Open full size
                </a>
              </div>
            )}
          </div>
        </div>, document.body
      )}

      {balanceStatusEditItem && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50" style={{backdropFilter:"blur(4px)"}} onClick={()=>setBalanceStatusEditItem(null)}>
          <div className="bg-white dark:bg-zinc-900 rounded-xl shadow-2xl w-full max-w-md mx-4 overflow-hidden" onClick={e=>e.stopPropagation()}>
            <div className="px-6 py-5 flex items-center justify-between border-b border-gray-100 dark:border-zinc-800">
              <div className="text-xl font-[1000] text-gray-900 dark:text-zinc-100">{balanceStatusEditItem.name || "Buyer"}</div>
              <button onClick={()=>setBalanceStatusEditItem(null)} className="text-gray-400 hover:text-gray-600 dark:hover:text-zinc-200"><X size={20}/></button>
            </div>
            <form onSubmit={async (e) => {
              e.preventDefault();
              if (balanceStatusDraft === "Move to Buy") {
                await handleConfirmBuy(balanceStatusEditItem.id);
              } else {
                await handleBalanceStatusChange(balanceStatusEditItem.id, balanceStatusDraft, balanceStatusDateDraft);
              }
              setBalanceStatusEditItem(null);
            }} className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block font-bold text-gray-700 dark:text-zinc-300 mb-1">Paypal Email</label>
                  <Input value={balanceStatusEditItem.email || ""} readOnly className="h-9 bg-gray-100 dark:bg-zinc-800 text-gray-700 dark:text-zinc-300"/>
                </div>
                <div>
                  <label className="block font-bold text-gray-700 dark:text-zinc-300 mb-1">Ab Payment Status</label>
                  <select
                    value={balanceStatusDraft}
                    onChange={e => setBalanceStatusDraft(e.target.value)}
                    className="h-9 w-full border border-gray-300 rounded-md px-2 bg-white dark:bg-zinc-900 dark:border-zinc-700 text-gray-800 dark:text-zinc-200 focus:outline-none"
                  >
                    <option value="">Choose...</option>
                    <option value="Show">Show</option>
                    <option value="Not Show">Not Show</option>
                    <option value="Refund">Refund</option>
                    <option value="Not Used">Not Used</option>
                    {activeTxTab === "martini" && <option value="Move to Buy">Move to Buy</option>}
                    <option value="Canceled">Canceled</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-gray-700 dark:text-zinc-300 mb-1">Date</label>
                  <Input type="date" value={balanceStatusDateDraft} onChange={e => setBalanceStatusDateDraft(e.target.value)} className="h-9 border-gray-300 dark:border-zinc-700"/>
                </div>
              </div>
              <Button type="submit" disabled={!balanceStatusDraft || balanceStatusUpdatingId === balanceStatusEditItem.id} className="w-full h-10 bg-[#00a65a] hover:bg-[#008d4c] disabled:opacity-50 text-white font-bold text-sm uppercase rounded-md flex items-center justify-center gap-2">
                {balanceStatusUpdatingId === balanceStatusEditItem.id && <Loader2 size={14} className="animate-spin"/>} Submit
              </Button>
            </form>
          </div>
        </div>, document.body
      )}

      {bvDetailItem && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50" style={{backdropFilter:"blur(4px)"}} onClick={()=>setBvDetailItem(null)}>
          <div className="bg-white dark:bg-zinc-900 rounded-xl shadow-2xl w-full max-w-md mx-4 overflow-hidden max-h-[90vh] flex flex-col" onClick={e=>e.stopPropagation()}>
            <div className="px-6 py-5 flex items-center justify-between border-b border-gray-100 dark:border-zinc-800 shrink-0">
              <div className="text-xl font-[1000] text-gray-900 dark:text-zinc-100">Company &amp; BV Date Details</div>
              <button onClick={()=>setBvDetailItem(null)} className="text-gray-400 hover:text-gray-600 dark:hover:text-zinc-200"><X size={20}/></button>
            </div>
            <div className="p-6 space-y-4 overflow-y-auto custom-scrollbar text-[13px]">
              <div className="flex flex-col gap-1.5">
                <label className="font-bold text-gray-600 dark:text-zinc-400">DRM ID</label>
                <input readOnly value={bvDetailItem.drmId || "-"} className="w-full border border-gray-200 bg-gray-100 rounded-md px-3 py-2.5 text-gray-600 cursor-not-allowed dark:bg-zinc-800 dark:border-zinc-700 dark:text-zinc-400"/>
              </div>
              {bvDetailItem.source === "legacy" && (<>
                <div className="space-y-1.5">
                  <label className="font-bold text-gray-600 dark:text-zinc-400">table id</label>
                  <input readOnly value={bvDetailItem.gmBvId || "-"} className="w-full border border-gray-200 bg-gray-100 rounded-md px-3 py-2.5 text-gray-600 cursor-not-allowed dark:bg-zinc-800 dark:border-zinc-700 dark:text-zinc-400"/>
                </div>
                <div className="space-y-1.5">
                  <label className="font-bold text-gray-600 dark:text-zinc-400">GMID</label>
                  <input readOnly value={bvDetailItem.legacyGmId || "-"} className="w-full border border-gray-200 bg-gray-100 rounded-md px-3 py-2.5 text-gray-600 cursor-not-allowed dark:bg-zinc-800 dark:border-zinc-700 dark:text-zinc-400"/>
                </div>
              </>)}
              <div className="flex flex-col gap-1.5">
                <label className="font-bold text-gray-600 dark:text-zinc-400">Company Name</label>
                <input readOnly value={bvDetailItem.company || "-"} className="w-full border border-gray-200 bg-gray-100 rounded-md px-3 py-2.5 text-gray-600 cursor-not-allowed dark:bg-zinc-800 dark:border-zinc-700 dark:text-zinc-400"/>
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="font-bold text-gray-600 dark:text-zinc-400">Member ID</label>
                <input readOnly value={bvDetailItem.memberId || "-"} className="w-full border border-gray-200 bg-gray-100 rounded-md px-3 py-2.5 text-gray-600 cursor-not-allowed dark:bg-zinc-800 dark:border-zinc-700 dark:text-zinc-400"/>
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="font-bold text-gray-600 dark:text-zinc-400">GM BV Date</label>
                <input type="date" value={bvDetailDate} onChange={(e)=>setBvDetailDate(e.target.value)}
                  disabled={!!bvDetailItem.accountBvDate}
                  className="w-full border border-gray-300 rounded-md px-3 py-2.5 text-gray-800 dark:bg-zinc-900 dark:border-zinc-700 dark:text-zinc-200 disabled:opacity-60 disabled:cursor-not-allowed"/>
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="font-bold text-gray-600 dark:text-zinc-400">User BV Date</label>
                <input readOnly value={bvDetailItem.userBvDate ? safeDate(bvDetailItem.userBvDate, "MM/dd/yyyy") : ""} placeholder="mm/dd/yyyy"
                  className="w-full border border-gray-200 bg-gray-100 rounded-md px-3 py-2.5 text-gray-600 cursor-not-allowed dark:bg-zinc-800 dark:border-zinc-700 dark:text-zinc-400"/>
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="font-bold text-gray-600 dark:text-zinc-400">New BV Date</label>
                <input readOnly value={bvDetailDate ? safeDate(bvDetailDate, "MM/dd/yyyy") : ""} className="w-full border border-gray-200 bg-gray-100 rounded-md px-3 py-2.5 text-gray-600 cursor-not-allowed dark:bg-zinc-800 dark:border-zinc-700 dark:text-zinc-400"/>
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="font-bold text-gray-600 dark:text-zinc-400">End Date</label>
                <input readOnly value={bvDetailEndDate ? safeDate(bvDetailEndDate, "MM/dd/yyyy") : ""} className="w-full border border-gray-200 bg-gray-100 rounded-md px-3 py-2.5 text-gray-600 cursor-not-allowed dark:bg-zinc-800 dark:border-zinc-700 dark:text-zinc-400"/>
              </div>
            </div>
            <div className="flex justify-end gap-3 px-6 py-4 border-t border-gray-100 dark:border-zinc-800 shrink-0">
              <button onClick={()=>setBvDetailItem(null)} className="px-6 py-2.5 bg-gray-500 hover:bg-gray-600 text-white rounded-md text-[13px] font-bold">Close</button>
              <button onClick={saveBvDetail} disabled={bvDetailSaving || !bvDetailDate || !!bvDetailItem.accountBvDate} className="px-6 py-2.5 bg-[#00a65a] hover:bg-[#008d4c] text-white rounded-md text-[13px] font-bold disabled:opacity-50 disabled:cursor-not-allowed">
                {bvDetailSaving ? "Updating..." : bvDetailItem.accountBvDate ? "Saved" : "Update"}
              </button>
            </div>
          </div>
        </div>, document.body
      )}

      {orderDetailItem && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50" style={{backdropFilter:"blur(4px)"}} onClick={()=>setOrderDetailItem(null)}>
          <div className="bg-white dark:bg-zinc-900 rounded-xl shadow-2xl w-full max-w-xl mx-4 overflow-hidden" onClick={e=>e.stopPropagation()}>
            <div className="px-6 py-5 flex items-center justify-between border-b border-gray-100 dark:border-zinc-800">
              <div className="text-xl font-[1000] text-gray-900 dark:text-zinc-100">Order Details</div>
              <button onClick={()=>setOrderDetailItem(null)} className="text-gray-400 hover:text-gray-600 dark:hover:text-zinc-200"><X size={20}/></button>
            </div>
            <div className="p-6 space-y-4 text-[13px]">
              <div className="flex flex-wrap justify-between gap-y-2">
                <div><span className="font-bold text-gray-500 dark:text-zinc-400">Member id: </span><span className="text-[#00a65a] font-bold">{orderDetailItem.memberId || "-"}</span></div>
                <div><span className="font-bold text-gray-500 dark:text-zinc-400">Order id: </span><span className="text-[#00a65a] font-bold">{orderDetailItem.orderId || "-"}</span></div>
                <div><span className="font-bold text-gray-500 dark:text-zinc-400">Company Name: </span><span className="text-[#00a65a] font-bold">{orderDetailItem.company || "-"}</span></div>
                <div><span className="font-bold text-gray-500 dark:text-zinc-400">Order Amount: </span><span className="text-[#00a65a] font-bold">$ {fmt2(orderDetailItem.dollar)}</span></div>
              </div>

              <div className="border border-gray-100 rounded-md overflow-hidden dark:border-zinc-800">
                <table className="w-full text-left text-[12px] border-separate border-spacing-0">
                  <thead className="bg-gray-50 dark:bg-zinc-800">
                    <tr>
                      {["#","Buyer","Use","Balance"].map(h=><th key={h} className="p-2.5 font-black text-gray-600 dark:text-zinc-300 border-b border-gray-100 dark:border-zinc-700">{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {buyerDetailLoading ? (
                      <TableRowsSkeleton rows={3} cols={4} />
                    ) : buyerDetailRows.length > 0 ? buyerDetailRows.map((b: any, i: number) => (
                      <tr key={i} className="border-b border-gray-50 dark:border-zinc-800 last:border-0">
                        <td className="p-2.5 align-top text-gray-500">{i+1}</td>
                        <td className="p-2.5 align-top">
                          <div className="font-bold text-gray-800 dark:text-zinc-100">{b.buyerName || "-"}</div>
                          <div className="text-[11px] text-gray-500 dark:text-zinc-400">{b.email || "-"}</div>
                          <div className="text-[11px] text-gray-400">Total: $ {fmt2(b.totalShort)} Rate: {b.rate ?? "-"}</div>
                        </td>
                        <td className="p-2.5 align-top font-bold text-gray-800 dark:text-zinc-100">$ {fmt2(b.use)}</td>
                        <td className="p-2.5 align-top font-bold text-gray-800 dark:text-zinc-100">$ {fmt2(b.balance)}</td>
                      </tr>
                    )) : (
                      <tr><td colSpan={4} className="p-4 text-center text-gray-400 italic">No buyer allocation on record</td></tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-between border-b border-gray-100 dark:border-zinc-800 py-2">
                <span className="font-bold text-gray-600 dark:text-zinc-400">Dollar Rate:</span>
                <span className="font-bold text-gray-900 dark:text-zinc-100">{orderDetailItem.tdRate ?? "-"}</span>
              </div>
              <div className="flex items-center justify-between py-2">
                <span className="font-bold text-gray-600 dark:text-zinc-400">{Number(orderDetailItem.reportProfitLoss||0) >= 0 ? "Profit" : "Loss"}:</span>
                <span className={cn("font-bold", Number(orderDetailItem.reportProfitLoss||0) >= 0 ? "text-[#00a65a]" : "text-red-500")}>$ {fmt2(orderDetailItem.reportProfitLoss)}</span>
              </div>
            </div>
          </div>
        </div>, document.body
      )}

      {verifyItem && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50" style={{backdropFilter:"blur(4px)"}} onClick={()=>setVerifyItem(null)}>
          <div className="bg-white dark:bg-zinc-900 rounded-xl shadow-2xl w-full max-w-md mx-4 overflow-hidden" onClick={e=>e.stopPropagation()}>
            <div className="px-6 py-5 flex items-center justify-between border-b border-gray-100 dark:border-zinc-800">
              <div className="text-xl font-[1000] text-gray-900 dark:text-zinc-100">{verifyItem.company || "Payment Verify"}</div>
              <button onClick={()=>setVerifyItem(null)} className="text-gray-400 hover:text-gray-600 dark:hover:text-zinc-200"><X size={20}/></button>
            </div>
            <form onSubmit={handleVerifySubmit} className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block font-bold text-gray-700 dark:text-zinc-300 mb-1">Member Id</label>
                  <Input value={verifyItem.memberId || ""} readOnly className="h-9 bg-gray-100 dark:bg-zinc-800 text-gray-700 dark:text-zinc-300"/>
                </div>
                <div>
                  <label className="block font-bold text-gray-700 dark:text-zinc-300 mb-1">Order Id</label>
                  <Input value={verifyItem.orderId || ""} readOnly className="h-9 bg-gray-100 dark:bg-zinc-800 text-gray-700 dark:text-zinc-300"/>
                </div>
                <div>
                  <label className="block font-bold text-gray-700 dark:text-zinc-300 mb-1">Ab Payment Status</label>
                  <select value={verifyForm.status} onChange={e=>setVerifyForm({...verifyForm, status: e.target.value})}
                    className="h-9 w-full border border-gray-300 rounded-md px-2 bg-white dark:bg-zinc-900 dark:border-zinc-700 text-gray-800 dark:text-zinc-200 focus:outline-none">
                    <option value="">Choose...</option>
                    <option value="paid">Paid</option>
                    <option value="refund">Refund</option>
                    <option value="processing">Processing</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-gray-700 dark:text-zinc-300 mb-1">Ab Pay Date</label>
                  <Input type="date" value={verifyForm.payDate} onChange={e=>setVerifyForm({...verifyForm, payDate: e.target.value})} className="h-9 border-gray-300 dark:border-zinc-700"/>
                </div>
              </div>
              <div>
                <label className="block font-bold text-gray-700 dark:text-zinc-300 mb-1">Detail</label>
                <textarea value={verifyForm.detail} onChange={e=>setVerifyForm({...verifyForm, detail: e.target.value})} placeholder="add detail" rows={2}
                  className="w-full border border-gray-300 rounded-md p-2 bg-white dark:bg-zinc-900 dark:border-zinc-700 text-gray-800 dark:text-zinc-200 focus:outline-none resize-y"/>
              </div>
              <Button type="submit" disabled={!verifyForm.status || verifySubmitting} className="w-full h-10 bg-[#00a65a] hover:bg-[#008d4c] disabled:opacity-50 text-white font-bold text-sm uppercase rounded-md flex items-center justify-center gap-2">
                {verifySubmitting && <Loader2 size={14} className="animate-spin"/>} Submit
              </Button>
            </form>
          </div>
        </div>, document.body
      )}

      {attachItem && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50" style={{backdropFilter:"blur(4px)"}} onClick={()=>setAttachItem(null)}>
          <div className="bg-white dark:bg-zinc-900 rounded-xl shadow-2xl w-full max-w-md mx-4 overflow-hidden" onClick={e=>e.stopPropagation()}>
            <div className="bg-[#f39c12] px-6 py-4 flex items-center justify-between">
              <div className="text-white font-[1000] text-lg uppercase">Attach File</div>
              <button onClick={()=>setAttachItem(null)} className="text-white hover:text-white/70"><X size={20}/></button>
            </div>
            <div className="p-6 space-y-4">
              <div className="text-[11px] text-gray-500 font-bold">Record: <span className="text-gray-800">{attachItem.company||attachItem.drmId}</span></div>
              {attachItem.proofUrl ? (
                <div className="space-y-3">
                  <div className="flex items-center gap-2 bg-emerald-50 border border-emerald-200 rounded-lg p-3"><FileText size={16} className="text-[#00a65a]"/><span className="text-[11px] font-bold text-[#00a65a]">File already attached</span></div>
                  <a href={attachItem.proofUrl} target="_blank" rel="noreferrer" className="w-full flex items-center justify-center gap-2 bg-[#00a65a] text-white px-4 py-2.5 rounded-md text-[11px] font-black uppercase hover:bg-[#008d4c]"><Eye size={14}/> View Current File</a>
                  <button onClick={()=>fileRef.current?.click()} className="w-full flex items-center justify-center gap-2 border border-gray-300 text-gray-600 px-4 py-2.5 rounded-md text-[11px] font-black uppercase hover:bg-gray-50">Replace File</button>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="border-2 border-dashed border-gray-200 rounded-lg p-8 text-center"><FileText size={32} className="text-gray-300 mx-auto mb-2"/><div className="text-[11px] text-gray-400 font-bold">No file attached yet</div></div>
                  <button onClick={()=>fileRef.current?.click()} className="w-full flex items-center justify-center gap-2 bg-[#f39c12] text-white px-4 py-2.5 rounded-md text-[11px] font-black uppercase hover:bg-[#d97706]">
                    {uploading?<Loader2 size={14} className="animate-spin"/>:<FileText size={14}/>} {uploading?"Uploading...":"Choose & Upload File"}
                  </button>
                </div>
              )}
              <input ref={fileRef} type="file" accept="image/*,application/pdf" className="hidden" onChange={async(e)=>{
                const f=e.target.files?.[0]; if(!f)return; setUploading(true);
                try {
                  const fd=new FormData(); fd.append("file",f); fd.append("entryId",String(attachItem.id));
                  const r=await fetch("/api/account/dollar-system/attach",{method:"POST",headers:getAuthHeader(),credentials:"include",body:fd});
                  if(r.ok){const d=await r.json();setAttachItem((p: any)=>({...p,proofUrl:d.proofUrl}))} else alert("Upload failed.");
                } catch{alert("Upload failed.");} finally{setUploading(false);if(fileRef.current)fileRef.current.value="";}
              }}/>
            </div>
          </div>
        </div>, document.body
      )}

      {installmentItem && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-4" style={{backdropFilter:"blur(4px)"}} onClick={()=>setInstallmentItem(null)}>
          <div className="bg-white dark:bg-zinc-900 rounded-xl shadow-2xl w-full max-w-6xl mx-4 overflow-hidden max-h-[90vh] flex flex-col" onClick={e=>e.stopPropagation()}>
            <div className="px-6 py-5 flex items-center justify-between border-b border-gray-100 dark:border-zinc-800 shrink-0">
              <div className="text-xl font-[1000] text-gray-900 dark:text-zinc-100">Partial Payment Installment</div>
              <button onClick={()=>setInstallmentItem(null)} className="text-gray-400 hover:text-gray-600 dark:hover:text-zinc-200"><X size={20}/></button>
            </div>
            <div className="p-4 overflow-auto custom-scrollbar">
              <div style={{display:"block",width:"100%",overflowX:"auto"}} className="custom-scrollbar">
                <table style={{width:"1900px",tableLayout:"fixed",minWidth:"1900px"}} className="text-left text-[11px] whitespace-nowrap border-separate border-spacing-0">
                  <thead className="bg-gray-100 dark:bg-zinc-800 text-gray-700 dark:text-zinc-200 font-bold text-[11px]">
                    <tr>
                      {["#","Drm id","Partial Date","Company","Sale Person","Dollar","Pkr","Dollar Rate","Partial Dollar","Partial Dollar Rate","Partial Pkr","Partial Status","Package","Type","Droupout","Status","Action"].map(h =>
                        <th key={h} className="py-2.5 px-2.5 border-r border-b border-gray-200 dark:border-zinc-700 last:border-r-0">{h}</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="bg-white dark:bg-zinc-900 font-bold">
                    {installmentLoading ? (
                      <TableRowsSkeleton rows={4} cols={17} />
                    ) : (payableInstallments.length > 0) ? payableInstallments.map((r: any, i: number) => (
                      <tr key={r.id} className="border-b border-gray-50 dark:border-zinc-800 hover:bg-gray-50/50 dark:hover:bg-zinc-800">
                        <td className="p-2.5 border-r text-gray-400 text-center">{i + 1}</td>
                        <td className="p-2.5 border-r font-black text-[#00a65a] italic uppercase">{installmentItem.drmId || "-"}</td>
                        <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400">{safeDate(r.partialDate, "yyyy-MM-dd")}</td>
                        <td className="p-2.5 border-r font-black uppercase text-gray-700 dark:text-zinc-400 truncate" title={installmentItem.company}>{installmentItem.company || "-"}</td>
                        <td className="p-2.5 border-r italic text-gray-500 dark:text-zinc-400 truncate">{installmentItem.salePerson || "-"}</td>
                        <td className="p-2.5 border-r text-gray-900 dark:text-zinc-100">{installmentItem.dollar || "0"}</td>
                        <td className="p-2.5 border-r text-gray-600 dark:text-zinc-400">{Number(installmentItem.pkr || 0).toLocaleString()}</td>
                        <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400">{installmentItem.rate || "-"}</td>
                        <td className="p-2.5 border-r text-gray-900 dark:text-zinc-100">{Number(r.partialDollar || 0).toFixed(2)}</td>
                        <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400">{r.partialDollarRate ?? "-"}</td>
                        <td className="p-2.5 border-r text-gray-600 dark:text-zinc-400">{Number(r.partialPkr || 0).toLocaleString()}</td>
                        <td className="p-2.5 border-r"><Badge className="text-[9px] font-black px-1.5 py-0.5 border-none shadow-none uppercase bg-gray-100 text-gray-600">{r.partialStatus || "-"}</Badge></td>
                        <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400 truncate">{installmentItem.package || "-"}</td>
                        <td className="p-2.5 border-r">
                          {installmentItem.type ? (
                            <Badge className={cn("text-[9px] font-black px-1.5 py-0.5 border-none shadow-none uppercase",
                              installmentItem.type==="New" ? "bg-emerald-100 text-emerald-700" :
                              installmentItem.type==="Rc"  ? "bg-blue-100 text-blue-700" :
                              installmentItem.type==="Ec"  ? "bg-red-100 text-red-700" :
                              installmentItem.type==="Rc-Up" ? "bg-purple-100 text-purple-700" : "bg-gray-100 text-gray-600"
                            )}>{installmentItem.type}</Badge>
                          ) : "-"}
                        </td>
                        <td className="p-2.5 border-r text-gray-400 dark:text-zinc-500 text-[10px]">{safeDate(installmentItem.dropout, "yyyy-MM-dd", "None")}</td>
                        <td className="p-2.5 border-r">
                          <Badge className="text-[9px] font-black px-1.5 py-0.5 border-none shadow-none uppercase bg-gray-100 text-gray-600">{installmentItem.paymentStatus || "-"}</Badge>
                        </td>
                        <td className="p-2.5">
                          <div className="flex gap-1.5 items-center justify-center">
                            {(() => {
                              // Each receipt is paid to Alibaba as its own separate
                              // allocation — once one's been submitted for THIS row,
                              // show that instead of the action buttons so it's clear
                              // which rows are already done vs. still need action.
                              // A rejected/cancelled/voided allocation can be retried.
                              const abStatus: string | null = r.abPaymentStatus || null;
                              const canPay = !abStatus || ["rejected", "cancelled", "voided"].includes(abStatus);
                              if (!canPay) {
                                return (
                                  <Badge className={cn("text-[9px] font-black px-1.5 py-0.5 border-none shadow-none uppercase",
                                    abStatus === "paid" ? "bg-emerald-100 text-emerald-700" :
                                    abStatus === "refund" ? "bg-amber-100 text-amber-700" :
                                    "bg-red-100 text-red-700"
                                  )}>
                                    {abStatus === "paid" ? "Paid To Alibaba" : "Alibaba: Processing"}
                                  </Badge>
                                );
                              }
                              // Partial/Loan GMs pay Alibaba per-installment, not as one lump
                              // sum for the whole order — target THIS receipt's own amount.
                              const perInstallmentItem = {
                                ...installmentItem,
                                dollar: r.partialDollar,
                                customerDollar: r.partialDollar,
                                rate: r.partialDollarRate || installmentItem.rate,
                                pkr: r.partialPkr,
                                date: r.partialDate,
                                partialReceiptId: r.id,
                              };
                              return (
                                <>
                                  <button type="button" onClick={() => { setInstallmentItem(null); openDollarModal(perInstallmentItem, false); }} title="Dollar Allocation / Pay Alibaba (Standard) — for this installment only"
                                    className="w-5 h-5 rounded-full bg-[#00a65a] hover:bg-[#008d4c] text-white flex items-center justify-center shadow-sm transition-all cursor-pointer">
                                    <DollarSign size={11} strokeWidth={2.8} />
                                  </button>
                                  <button type="button" onClick={() => { setInstallmentItem(null); openDollarModal(perInstallmentItem, true); }} title="Dollar Allocation / Pay Alibaba (Temp Payment) — for this installment only"
                                    className="w-5 h-5 rounded-full bg-[#f39c12] hover:bg-[#d97706] text-white flex items-center justify-center shadow-sm transition-all cursor-pointer">
                                    <Info size={11} strokeWidth={2.8} />
                                  </button>
                                </>
                              );
                            })()}
                          </div>
                        </td>
                      </tr>
                    )) : (
                      <tr><td colSpan={17} className="p-5 text-center text-gray-500 font-medium italic dark:text-zinc-400">{(installmentData?.receipts?.length > 0) ? "Nothing to pay Alibaba — the customer paid these installments directly" : "No partial payments recorded yet"}</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>, document.body
      )}

      {loanRepaymentItem && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-4" style={{backdropFilter:"blur(4px)"}} onClick={()=>setLoanRepaymentItem(null)}>
          <div className="bg-white dark:bg-zinc-900 rounded-xl shadow-2xl w-full max-w-5xl mx-4 overflow-hidden max-h-[90vh] flex flex-col" onClick={e=>e.stopPropagation()}>
            <div className="px-6 py-5 flex items-center justify-between border-b border-gray-100 dark:border-zinc-800 shrink-0">
              <div>
                <div className="text-xl font-[1000] text-gray-900 dark:text-zinc-100">Loan Repayment Installment</div>
                <div className="text-[11px] text-gray-500 dark:text-zinc-400 mt-0.5">{loanRepaymentItem.drmId} &bull; {loanRepaymentItem.company}</div>
              </div>
              <button onClick={()=>setLoanRepaymentItem(null)} className="text-gray-400 hover:text-gray-600 dark:hover:text-zinc-200"><X size={20}/></button>
            </div>
            <div className="p-4 overflow-auto custom-scrollbar space-y-4">
              {loanRepayData?.gm && (
                <div className="flex flex-wrap gap-4 bg-gray-50 dark:bg-zinc-800 rounded-md p-3 text-[11px] font-bold">
                  <div><span className="text-gray-400">Loan Amount: </span><span className="text-gray-800 dark:text-zinc-100">$ {Number(loanRepayData.gm.loanAmount || loanRepaymentItem.dollar || 0).toFixed(2)}</span></div>
                  <div><span className="text-gray-400">Returned: </span><span className="text-[#00a65a]">$ {Number(loanRepayData.gm.amountReturned || 0).toFixed(2)}</span></div>
                  <div><span className="text-gray-400">Outstanding: </span><span className="text-red-500">$ {Number(loanRepayData.gm.outstandingAmount ?? loanRepaymentItem.dollar ?? 0).toFixed(2)}</span></div>
                  <div><span className="text-gray-400">Status: </span><span className="text-gray-800 dark:text-zinc-100">{loanRepayData.gm.loanStatus || "OUTSTANDING"}</span></div>
                </div>
              )}

              <div style={{display:"block",width:"100%",overflowX:"auto"}} className="custom-scrollbar">
                <table style={{width:"1100px",tableLayout:"fixed",minWidth:"1100px"}} className="text-left text-[11px] whitespace-nowrap border-separate border-spacing-0">
                  <thead className="bg-gray-100 dark:bg-zinc-800 text-gray-700 dark:text-zinc-200 font-bold text-[11px]">
                    <tr>
                      {["#","Repay Date","Amount $","Dollar Rate","Amount Pkr","Method"].map(h =>
                        <th key={h} className="py-2.5 px-2.5 border-r border-b border-gray-200 dark:border-zinc-700 last:border-r-0">{h}</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="bg-white dark:bg-zinc-900 font-bold">
                    {loanRepayLoading ? (
                      <TableRowsSkeleton rows={4} cols={6} />
                    ) : (loanRepayData?.repayments?.length > 0) ? loanRepayData.repayments.map((r: any, i: number) => (
                      <tr key={r.id} className="border-b border-gray-50 dark:border-zinc-800 hover:bg-gray-50/50 dark:hover:bg-zinc-800">
                        <td className="p-2.5 border-r text-gray-400 text-center">{i + 1}</td>
                        <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400">{safeDate(r.repayDate, "yyyy-MM-dd")}</td>
                        <td className="p-2.5 border-r text-gray-900 dark:text-zinc-100">$ {Number(r.repayDollar || 0).toFixed(2)}</td>
                        <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400">{r.repayDollarRate ?? "-"}</td>
                        <td className="p-2.5 border-r text-gray-600 dark:text-zinc-400">{r.repayPkr ? Number(r.repayPkr).toLocaleString() : "-"}</td>
                        <td className="p-2.5"><Badge className="text-[9px] font-black px-1.5 py-0.5 border-none shadow-none uppercase bg-gray-100 text-gray-600">{r.repayStatus || "-"}</Badge></td>
                      </tr>
                    )) : (
                      <tr><td colSpan={6} className="p-5 text-center text-gray-500 font-medium italic dark:text-zinc-400">No repayments recorded yet</td></tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="border-t border-gray-100 dark:border-zinc-800 pt-4">
                <div className="text-[12px] font-black text-gray-700 dark:text-zinc-300 uppercase mb-2">Record New Repayment</div>
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                  <Input type="number" placeholder="Amount $" value={loanRepayForm.amountUsd} onChange={e=>setLoanRepayForm({...loanRepayForm, amountUsd: e.target.value})} className="h-9 text-xs"/>
                  <Input type="number" placeholder="Dollar Rate" value={loanRepayForm.dollarRate} onChange={e=>setLoanRepayForm({...loanRepayForm, dollarRate: e.target.value})} className="h-9 text-xs"/>
                  <Input type="number" placeholder="Amount Pkr" value={loanRepayForm.amountPkr} onChange={e=>setLoanRepayForm({...loanRepayForm, amountPkr: e.target.value})} className="h-9 text-xs"/>
                  <Input type="date" value={loanRepayForm.repayDate} onChange={e=>setLoanRepayForm({...loanRepayForm, repayDate: e.target.value})} className="h-9 text-xs"/>
                  <Input placeholder="Method (e.g. Cash Received)" value={loanRepayForm.method} onChange={e=>setLoanRepayForm({...loanRepayForm, method: e.target.value})} className="h-9 text-xs"/>
                  <Input placeholder="Note" value={loanRepayForm.notes} onChange={e=>setLoanRepayForm({...loanRepayForm, notes: e.target.value})} className="h-9 text-xs"/>
                </div>
                <Button onClick={submitLoanRepayment} disabled={loanRepaySubmitting} className="mt-3 h-9 bg-[#00a65a] hover:bg-[#008d4c] text-white font-bold text-xs uppercase px-6">
                  {loanRepaySubmitting ? <Loader2 size={14} className="animate-spin"/> : "Add Repayment"}
                </Button>
              </div>
            </div>
          </div>
        </div>, document.body
      )}

      {dollarModalItem && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 p-4" style={{backdropFilter:"blur(4px)"}} onClick={()=>setDollarModalItem(null)}>
          <div className="bg-white dark:bg-zinc-900 rounded-xl shadow-2xl w-full max-w-4xl overflow-hidden max-h-[95vh] flex flex-col border border-gray-200 dark:border-zinc-800" onClick={e=>e.stopPropagation()}>
            
            {/* Modal Header */}
            <div className={cn("px-6 py-4 flex items-center justify-between sticky top-0 z-10 transition-colors",
              dollarForm.isTemp 
                ? "bg-[#f59e0b] text-gray-900 border-b border-amber-600/30" 
                : "bg-white dark:bg-zinc-900 text-gray-800 dark:text-zinc-100 border-b border-gray-100 dark:border-zinc-800"
            )}>
              <div className="flex flex-wrap items-center gap-x-8 gap-y-1 text-base font-bold uppercase tracking-tight">
                <span className={dollarForm.isTemp ? "text-gray-900" : "text-gray-800 dark:text-zinc-100"}>
                  {dollarModalItem.company || "-"} PKR: <span className="text-[#e74c3c] font-black">{dollarModalItem.pkr ? Number(dollarModalItem.pkr).toLocaleString() : "0"}</span>
                </span>
                <span className={dollarForm.isTemp ? "text-gray-900" : "text-gray-800 dark:text-zinc-100"}>
                  Dollar Rate: <span className="text-[#e74c3c] font-black">{dollarModalItem.rate || "0.00"}</span>
                </span>
              </div>
              <button 
                onClick={()=>setDollarModalItem(null)} 
                className={cn("transition-colors p-1",
                  dollarForm.isTemp ? "text-gray-900 hover:text-black" : "text-gray-400 hover:text-gray-600 dark:hover:text-zinc-200"
                )} 
                title="Close"
              >
                <X size={20}/>
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto custom-scrollbar flex-1 space-y-4 text-xs">
              <form onSubmit={handleDollarSubmit} className="space-y-4">
                
                {/* Top Inputs: Member Id and Order Id */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-gray-700 dark:text-zinc-300 mb-1">Member Id</label>
                    <Input 
                      value={dollarForm.memberId} 
                      onChange={e=>setDollarForm({...dollarForm, memberId: e.target.value})} 
                      placeholder="Enter member id" 
                      className="h-9 text-xs border-gray-300 rounded-md dark:border-zinc-700 text-gray-800 dark:text-zinc-200" 
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-gray-700 dark:text-zinc-300 mb-1">Order Id</label>
                    <Input 
                      value={dollarForm.orderId} 
                      onChange={e=>setDollarForm({...dollarForm, orderId: e.target.value})} 
                      placeholder="Enter order id" 
                      className="h-9 text-xs border-gray-300 rounded-md dark:border-zinc-700 text-gray-800 dark:text-zinc-200" 
                    />
                  </div>
                </div>

                {/* Range Slider Section */}
                {(() => {
                  const bound = sliderBound;
                  const minP = Math.min(100, Math.max(0, ((dollarForm.sliderMin ?? 0) / bound) * 100));
                  const maxP = Math.min(100, Math.max(0, ((dollarForm.sliderMax ?? bound) / bound) * 100));
                  return (
                    <div 
                      className="pt-2 pb-2 select-none"
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerUp}
                    >
                      <div className="relative pt-7 pb-2">
                        {/* Floating Min Badge */}
                        <div 
                          className="absolute top-0 transition-all pointer-events-none"
                          style={{ left: `${minP}%`, transform: "translateX(-50%)" }}
                        >
                          <span className="bg-[#00a65a] text-white text-[11px] font-bold px-2 py-0.5 rounded shadow-sm whitespace-nowrap">
                            {dollarForm.sliderMin ?? 0}
                          </span>
                        </div>

                        {/* Floating Max Badge */}
                        <div 
                          className="absolute top-0 transition-all pointer-events-none"
                          style={{ left: `${maxP}%`, transform: "translateX(-50%)" }}
                        >
                          <span className="bg-[#00a65a] text-white text-[11px] font-bold px-2 py-0.5 rounded shadow-sm whitespace-nowrap">
                            {dollarForm.sliderMax ?? bound}
                          </span>
                        </div>

                        {/* End Limit Badge — only shown once the max thumb has
                            actually been dragged below the full bound; otherwise
                            it duplicates (and visually overlaps) the Floating Max
                            Badge above, which already reads the same value. */}
                        {(dollarForm.sliderMax ?? bound) < bound && (
                          <div className="absolute top-0 right-0 pointer-events-none">
                            <span className="bg-[#e9ecef] text-gray-700 text-[11px] font-bold px-2 py-0.5 rounded shadow-sm dark:bg-zinc-800 dark:text-zinc-300">
                              {bound}
                            </span>
                          </div>
                        )}

                        {/* Slider Track */}
                        <div 
                          ref={sliderTrackRef}
                          onPointerDown={handleTrackPointerDown}
                          className="h-2 bg-gray-200 dark:bg-zinc-700 rounded-full relative my-3 cursor-pointer group"
                        >
                          {/* Active Highlight Bar */}
                          <div 
                            className="bg-[#00a65a] h-full rounded-full pointer-events-none absolute"
                            style={{ 
                              left: `${minP}%`, 
                              width: `${Math.max(0, maxP - minP)}%` 
                            }} 
                          />

                          {/* Left Diamond Handle */}
                          <div 
                            onPointerDown={(e) => startDragging("min", e)}
                            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 bg-white border-2 border-black rotate-45 shadow hover:scale-125 active:scale-125 transition-transform cursor-grab active:cursor-grabbing z-20"
                            style={{ left: `${minP}%` }}
                            title={`Min: ${dollarForm.sliderMin ?? 0}`}
                          />

                          {/* Right Diamond Handle */}
                          <div 
                            onPointerDown={(e) => startDragging("max", e)}
                            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 bg-white border-2 border-black rotate-45 shadow hover:scale-125 active:scale-125 transition-transform cursor-grab active:cursor-grabbing z-20"
                            style={{ left: `${maxP}%` }}
                            title={`Max: ${dollarForm.sliderMax ?? bound}`}
                          />
                        </div>

                        {/* Scale Numbers & Ticks — dollar rate (PKR/$) range */}
                        <div className="flex justify-between text-[10px] text-gray-400 font-semibold pt-1">
                          <span>0</span>
                          <span>{Math.round(bound * 0.25)}</span>
                          <span>{Math.round(bound * 0.5)}</span>
                          <span>{Math.round(bound * 0.75)}</span>
                          <span>{bound}</span>
                        </div>
                      </div>

                      {/* Remove Unselected Slot Checkbox */}
                      <label className="flex items-center gap-2 text-xs font-semibold text-gray-700 dark:text-zinc-300 cursor-pointer select-none mt-2">
                        <input 
                          type="checkbox" 
                          checked={dollarForm.removeUnselected} 
                          onChange={e => handleRemoveUnselectedToggle(e.target.checked)} 
                          className="rounded border-gray-300 text-[#00a65a] focus:ring-[#00a65a] w-4 h-4 cursor-pointer" 
                        />
                        <span>Uncheck The Box For Remove The Unselected Slot</span>
                      </label>
                    </div>
                  );
                })()}

                {allocError && (
                  <div className="text-[11px] font-bold text-red-600 bg-red-50 border border-red-200 rounded-md px-3 py-2 dark:bg-red-950/30 dark:border-red-900 dark:text-red-400">
                    {allocError}
                  </div>
                )}

                {/* Buyer Slots Repeater List */}
                <div className="space-y-3 pt-1">
                  {slotsLoading && (
                    <div className="space-y-3" aria-label="Loading available buyer balances">
                      {[0, 1].map((k) => (
                        <div key={k} className="flex items-center gap-3 rounded-md border border-gray-100 p-3 dark:border-zinc-800">
                          <Skeleton className="h-5 w-5" />
                          <Skeleton className="h-9 flex-1" />
                          <Skeleton className="h-9 flex-1" />
                          <Skeleton className="h-9 w-20" />
                          <Skeleton className="h-9 w-24" />
                          <Skeleton className="h-9 w-24" />
                        </div>
                      ))}
                    </div>
                  )}
                  {!slotsLoading && dollarSlots.length === 0 && (
                    <div className="text-center py-6 text-gray-400 text-xs font-bold">
                      No buyer dollar balances available in this range.
                    </div>
                  )}
                  {(dollarForm.removeUnselected ? dollarSlots : dollarSlots.filter((s) => s.checked)).map((slot, slotIndex) => (
                    <div key={slot.id} className="flex flex-wrap md:flex-nowrap items-center gap-2.5 bg-gray-50/70 dark:bg-zinc-800/50 p-2.5 rounded-lg border border-gray-100 dark:border-zinc-800">
                      <div className="flex items-center gap-1 shrink-0 pt-4">
                        <input
                          type="checkbox"
                          checked={slot.checked}
                          onChange={() => handleSlotToggle(slot.id)}
                          className="rounded border-red-400 text-red-600 focus:ring-red-400 w-4 h-4 cursor-pointer"
                        />
                        <span className="text-xs font-bold text-gray-700 dark:text-zinc-300">{slotIndex}</span>
                      </div>
                      <div className="flex-1 min-w-[150px]">
                        <div className="flex justify-between items-center mb-1">
                          <label className="text-[11px] font-bold text-gray-700 dark:text-zinc-300">Buyer Name</label>
                          <span className="text-[10px] text-red-500 font-semibold">{slot.buyDate}</span>
                        </div>
                        <Input 
                          value={slot.buyerName} 
                          readOnly 
                          className="h-8 text-xs font-medium text-gray-800 bg-white border-gray-200 dark:bg-zinc-900 dark:border-zinc-700 dark:text-zinc-200" 
                        />
                      </div>
                      <div className="flex-1 min-w-[160px]">
                        <label className="block text-[11px] font-bold text-gray-700 dark:text-zinc-300 mb-1">Paypal Email</label>
                        <Input 
                          value={slot.email} 
                          readOnly 
                          className="h-8 text-xs font-medium text-gray-800 bg-white border-gray-200 dark:bg-zinc-900 dark:border-zinc-700 dark:text-zinc-200" 
                        />
                      </div>
                      <div className="w-16 shrink-0">
                        <label className="block text-[11px] font-bold text-gray-700 dark:text-zinc-300 mb-1">$ Rate</label>
                        <div className="h-8 flex items-center justify-center bg-[#fee2e2] text-[#ef4444] rounded text-xs font-bold px-1.5">
                          {slot.rate}
                        </div>
                      </div>
                      <div className="w-24 shrink-0">
                        <div className="flex justify-between items-center mb-1">
                          <label className="text-[11px] font-bold text-gray-700 dark:text-zinc-300">Dollars</label>
                          <span className="text-[10px] text-red-500 font-bold">{slot.totalShort}</span>
                        </div>
                        <Input 
                          value={slot.dollars} 
                          readOnly 
                          className="h-8 text-xs font-bold text-gray-700 bg-gray-100 border-gray-200 dark:bg-zinc-800 dark:border-zinc-700 dark:text-zinc-300 text-center" 
                        />
                      </div>
                      <div className="w-24 shrink-0">
                        <label className="block text-[11px] font-bold text-gray-700 dark:text-zinc-300 mb-1">Use Dollar</label>
                        <Input 
                          type="number" 
                          step="any" 
                          value={slot.useDollar} 
                          onChange={e => handleUseDollarChange(slot.id, e.target.value)} 
                          className="h-8 text-xs font-bold text-gray-900 bg-white border-gray-300 dark:bg-zinc-900 dark:border-zinc-700 dark:text-zinc-100 text-center" 
                        />
                      </div>
                      <div className="shrink-0 pt-4">
                        <button 
                          type="button" 
                          onClick={() => handleSlotDelete(slot.id)} 
                          className="text-red-500 hover:text-red-700 p-1 transition-colors cursor-pointer" 
                          title="Delete Slot"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Summary Stats Badges */}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs font-semibold text-gray-700 dark:text-zinc-300 py-2 border-t border-b border-gray-100 dark:border-zinc-800">
                  <div className="flex items-center gap-1.5">
                    <span>Remaining Dollars</span> 
                    <span className="bg-[#d4edda] text-[#155724] px-2 py-0.5 rounded text-xs font-bold">{remainingDollars}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span>Custom Dollar Rate</span> 
                    <span className="bg-[#f8d7da] text-[#721c24] px-2 py-0.5 rounded text-xs font-bold">{customDollarRate}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[#28a745] font-bold">Profit</span> or <span className="text-[#dc3545] font-bold">Loss</span> 
                    <span className={cn("px-2 py-0.5 rounded text-xs font-bold", isProfit ? "bg-[#d4edda] text-[#155724]" : "bg-[#f8d7da] text-[#721c24]")}>{profitOrLoss}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span>Dollar Pkr</span> 
                    <span className="bg-[#f8d7da] text-[#721c24] px-2 py-0.5 rounded text-xs font-bold">{dollarPkr}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span>Short Sum</span> 
                    <span className="bg-[#f8d7da] text-[#721c24] px-2 py-0.5 rounded text-xs font-bold">{shortSum}</span>
                  </div>
                </div>

                {/* Currency Exchange Row */}
                <div className="flex items-center gap-3">
                  <div className="flex-1 flex rounded-md shadow-sm">
                    <span className="inline-flex items-center px-3 rounded-l-md border border-r-0 border-gray-300 bg-gray-50 text-gray-600 text-xs font-semibold dark:bg-zinc-800 dark:border-zinc-700 dark:text-zinc-300">Dollar</span>
                    <Input 
                      value={dollarForm.dollar} 
                      onChange={e=>setDollarForm({...dollarForm, dollar: e.target.value})} 
                      className="rounded-none rounded-r-md h-9 text-xs font-bold text-gray-800 border-gray-300 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100" 
                    />
                  </div>
                  <button 
                    type="button" 
                    onClick={() => {}} 
                    className="w-9 h-9 rounded-full bg-[#00a65a] hover:bg-[#008d4c] text-white flex items-center justify-center shadow-sm shrink-0 transition-transform active:scale-95 cursor-pointer"
                  >
                    <ArrowLeftRight size={15} />
                  </button>
                  <div className="flex-1 flex rounded-md shadow-sm">
                    <Input 
                      value={dollarForm.dollarRate} 
                      onChange={e=>setDollarForm({...dollarForm, dollarRate: e.target.value})} 
                      className="rounded-none rounded-l-md h-9 text-xs font-bold text-gray-800 border-gray-300 text-right dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100" 
                    />
                    <span className="inline-flex items-center px-3 rounded-r-md border border-l-0 border-gray-300 bg-gray-50 text-gray-600 text-xs font-semibold dark:bg-zinc-800 dark:border-zinc-700 dark:text-zinc-300">Dollar Rate</span>
                  </div>
                </div>

                {/* Bottom Inputs: Pkr Amount, Date, Type, Detail */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-gray-700 dark:text-zinc-300 mb-1">Pkr Amount</label>
                    <Input
                      value={((parseFloat(dollarForm.dollar) || 0) * (parseFloat(dollarForm.dollarRate) || 0)).toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}
                      readOnly
                      className="h-9 text-xs bg-gray-100 border-gray-300 rounded-md dark:bg-zinc-800 dark:border-zinc-700 text-gray-700 dark:text-zinc-300" 
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-gray-700 dark:text-zinc-300 mb-1">Date</label>
                    <Input
                      type="date"
                      value={dollarForm.date}
                      onChange={e=>setDollarForm({...dollarForm, date: e.target.value})}
                      className="h-9 text-xs border-gray-300 rounded-md dark:border-zinc-700 text-gray-800 dark:text-zinc-200"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-gray-700 dark:text-zinc-300 mb-1">Type</label>
                    <select 
                      value={dollarForm.type} 
                      onChange={e=>setDollarForm({...dollarForm, type: e.target.value})} 
                      className="h-9 w-full text-xs border border-gray-300 rounded-md px-3 bg-white dark:bg-zinc-900 dark:border-zinc-700 text-gray-800 dark:text-zinc-200 focus:outline-none"
                    >
                      <option value="">Choose...</option>
                      <option value="New">New</option>
                      <option value="Renewal">Renewal</option>
                      <option value="Expire">Expire</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-gray-700 dark:text-zinc-300 mb-1">Detail</label>
                    <textarea 
                      value={dollarForm.detail} 
                      onChange={e=>setDollarForm({...dollarForm, detail: e.target.value})} 
                      placeholder="add detail" 
                      rows={1} 
                      className="w-full text-xs border border-gray-300 rounded-md p-2 bg-white dark:bg-zinc-900 dark:border-zinc-700 text-gray-800 dark:text-zinc-200 focus:outline-none min-h-[36px] resize-y" 
                    />
                  </div>
                </div>

                {/* Submit Button */}
                {!canSubmitDollarForm && !slotsLoading && (
                  <div className="text-[11px] font-bold text-amber-600 dark:text-amber-400 text-center">
                    Allocated amount (${totalUsedDollars.toFixed(2)}) must equal the order amount (${dollarForm.dollar}) before you can submit.
                  </div>
                )}
                <Button
                  type="submit"
                  disabled={!canSubmitDollarForm || submitting}
                  className="w-full h-10 bg-[#00a65a] hover:bg-[#008d4c] disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-sm uppercase rounded-md shadow-sm transition-all mt-2 flex items-center justify-center gap-2"
                >
                  {submitting && <Loader2 size={14} className="animate-spin" />} Submit
                </Button>
              </form>
            </div>
          </div>
        </div>, document.body
      )}

      <div className="flex flex-col min-h-screen bg-[#f4f6f9] font-sans text-gray-700 dark:bg-zinc-950 dark:text-zinc-400">
        <div className="max-w-[1920px] mx-auto p-4 space-y-4">
          <div className="flex flex-col xl:flex-row gap-4 items-start">

            {/* LEFT COLUMN (col-xl-4) */}
            <div className="w-full xl:w-[380px] shrink-0 space-y-4">

              {/* WALLETS CARD */}
              <div className="bg-white border border-gray-200 rounded-lg shadow-sm overflow-hidden dark:bg-zinc-900 dark:border-zinc-800">
                <div className="p-4 font-bold text-gray-800 text-sm border-b uppercase dark:text-zinc-100 dark:border-zinc-800 flex items-center gap-2">
                  Wallets
                  {data?.legacyDollarTx ? (
                    <span className="text-[9px] font-normal normal-case text-slate-500">(buying from legacy archive)</span>
                  ) : null}
                </div>
                <div className="p-4 space-y-4">
                  <div className="flex justify-between items-center gap-2">
                    <div>
                      <span className="text-[10px] text-blue-400 font-bold block">Available Balance</span>
                      {ws.periodStart && ws.periodEnd ? (
                        <span className="text-[9px] text-blue-400/80 font-bold">{ws.periodStart} – {ws.periodEnd}</span>
                      ) : null}
                    </div>
                    <div className="relative">
                      <select id="AccountdashHead" value={quarterFilter} onChange={e=>setQuarterFilter(e.target.value)} className="appearance-none border border-gray-200 rounded px-2 pr-6 py-0.5 text-[10px] font-bold text-gray-600 bg-white cursor-pointer dark:bg-zinc-900 dark:border-zinc-700 dark:text-zinc-400 focus:outline-none">
                        <option value="CQ">Current Q</option>
                        <option value="LQ">Last Q</option>
                        <option value="LS">Last S</option>
                        <option value="LY">Last Y</option>
                      </select>
                      <ChevronDown size={10} className="absolute right-1.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none"/>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-0.5">
                      <div className="text-xl font-[1000] text-gray-900 border-b-2 border-emerald-500 inline-block dark:text-zinc-100">C $ {fmt2(ws.availableCash)}</div>
                      <div className="text-[11px] text-gray-500 font-bold pb-1 dark:text-zinc-400">PKR {fmt2(ws.availableCashPkr)}</div>
                      <div className="text-lg font-[1000] text-gray-900 dark:text-zinc-100">L $ {fmt2(ws.availableLoan)}</div>
                      <div className="text-[11px] text-gray-400 font-bold">PKR {fmt2(ws.availableLoanPkr)}</div>
                    </div>
                    <div className="text-right space-y-2">
                      <div>
                        <div className="text-[10px] text-gray-400 font-bold uppercase">Dollars Recovery</div>
                        <a href="/account/recovery-payments" target="_blank" className="text-base font-[1000] text-gray-900 border-b-2 border-red-500 inline-block hover:text-red-500 dark:text-zinc-100">$ {fmt2(ws.recoveryDollarsPending ?? ws.dollarRecovered)}</a>
                      </div>
                      <div>
                        <div className="text-[10px] text-gray-400 font-bold uppercase">Cash Recovery</div>
                        <a href="/account/recovery-payments" target="_blank" className="text-base font-[1000] text-gray-900 hover:text-red-500 dark:text-zinc-100 block">PKR {fmt2(ws.recoveryCashPending ?? ws.cashRecovered)}</a>
                      </div>
                      <div>
                        <div className="text-[10px] text-gray-400 font-bold uppercase">Partial Dollars Recovery</div>
                        <a href="/account/recovery-payments" target="_blank" className="text-base font-[1000] text-gray-900 hover:text-blue-500 dark:text-zinc-100 block">$ {fmt2(ws.partialDollarsRecovery)}</a>
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3 pt-2 border-t border-gray-50 dark:border-zinc-800">
                    <div><div className="text-[11px] text-gray-500 font-black uppercase dark:text-zinc-400">Required Balance To Pay</div><div className="text-lg font-[1000] text-gray-900 dark:text-zinc-100">$ {fmt2(ws.requiredToPay)}</div></div>
                    <div><div className="text-[11px] text-gray-500 font-black uppercase dark:text-zinc-400">Cash In Hand</div><div className="text-lg font-[1000] text-gray-900 dark:text-zinc-100">PKR {fmtN(ws.cashInHand)}</div></div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-gray-50 dark:border-zinc-800">
                    <div><div className="text-[11px] text-[#00a65a] font-black uppercase">Cash Recovered</div><div className="text-base font-[1000] text-gray-900 dark:text-zinc-100">PKR {fmt2(ws.cashRecovered)}</div></div>
                    <div className="text-right"><div className="text-[11px] text-[#00a65a] font-black uppercase">Dollar Recovered</div><div className="text-base font-[1000] text-gray-900 dark:text-zinc-100">$ {fmt2(ws.dollarRecovered)}</div></div>
                  </div>
                </div>
                <div className="p-4 border-t dark:border-zinc-800">
                  <div className="text-[10px] text-gray-400 font-bold uppercase mb-4 tracking-wider">In this month usage</div>
                  <div className="grid grid-cols-4 gap-2 text-center items-start pb-4 border-b border-gray-50 mb-3 dark:border-zinc-800">
                    <div><ArrowUp className="w-5 h-5 text-[#00a65a] mx-auto mb-1"/><div className="text-[8px] text-gray-400 font-black uppercase leading-tight">Dollar<br/>Buying</div><div className="text-[10px] font-black">$ {fmt2(data?.monthlySummary?.buyingUsd)}</div></div>
                    <div><Send className="w-5 h-5 text-[#00a65a] mx-auto mb-1 rotate-45"/><div className="text-[8px] text-gray-400 font-black uppercase leading-tight">Dollar<br/>Paid</div><div className="text-[10px] font-black">$ {fmt2(data?.monthlySummary?.paidUsd)}</div></div>
                    <div><Wallet className="w-5 h-5 text-[#00a65a] mx-auto mb-1"/><div className="text-[8px] text-gray-400 font-black uppercase leading-tight">Dollar<br/>Balance</div><div className="text-[10px] font-black">$ {fmt2(data?.monthlySummary?.balanceUsd)}</div></div>
                    <div><div className="w-5 h-5 flex items-center justify-center mx-auto mb-1 border-2 border-[#00a65a] text-[#00a65a] font-black text-[9px]">A</div><div className="text-[8px] text-gray-400 font-black uppercase leading-tight">Advance<br/>Pay</div><div className="text-[10px] font-black">PKR {fmtN(data?.monthlySummary?.advancePkr)}</div></div>
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    {[["Receive", "/account/dollar-buying"],["Send","/account/dollar-pay"],["Balance",null],["Advance Pay","/account/dollar-advance-payment"]].map(([b,a]) => (
                      <button key={b} onClick={a?()=>setLocation(a):undefined} className="bg-[#00a65a] text-white text-[8px] font-bold py-1.5 rounded-sm shadow-sm uppercase tracking-tight">{b}</button>
                    ))}
                  </div>
                </div>
              </div>

              {/* CURRENT DAY TRANSACTIONS — Martini (pending) -> Buy (confirmed) -> Sell (spent), plus Balance as a running overview */}
              <div className="bg-white border border-gray-200 rounded-lg shadow-sm overflow-hidden dark:bg-zinc-900 dark:border-zinc-800">
                <div className="p-4 font-bold text-gray-800 text-sm border-b uppercase dark:text-zinc-100 dark:border-zinc-800">Current Day Transactions</div>
                <div className="p-3">
                  <div className="flex flex-wrap gap-1 bg-gray-50 rounded-md p-1 mb-3 dark:bg-zinc-800">
                    {[
                      {id:"balance",label:"Balance",c:"bg-gray-500"},
                      {id:"buy",    label:"Buy",    c:"bg-[#00a65a]"},
                      {id:"sell",   label:"Sell",   c:"bg-red-500"},
                      {id:"martini",label:"Martini",c:"bg-blue-400"},
                      {id:"notUsed",label:"Not Used",c:"bg-blue-400"},
                    ].map(tab => (
                      <button key={tab.id} onClick={()=>{setActiveTxTab(tab.id); setTxPage(1);}}
                        className={cn("flex-1 min-w-0 text-[8px] font-black py-1.5 px-1 rounded text-white transition-all flex items-center justify-between gap-0.5",
                          activeTxTab===tab.id ? tab.c : "bg-gray-200 text-gray-500 dark:bg-zinc-700 dark:text-zinc-400"
                        )}>
                        <span className="truncate">{tab.label}</span>
                        <span className="text-[8px] opacity-90 shrink-0">{dts[tab.id]?.count||0}({Number(dts[tab.id]?.sum||0).toFixed(0)})</span>
                      </button>
                    ))}
                  </div>
                  {confirmBuyError && <div className="text-[10px] text-red-500 font-bold mb-2">{confirmBuyError}</div>}
                  <div className="space-y-3">
                    {txPagedItems.length > 0 ? txPagedItems.map((tx, i) => (
                      <div key={i} className="flex gap-2 pb-3 border-b border-gray-50 last:border-0 last:pb-0 items-start dark:border-zinc-800">
                        <div className={cn("w-7 h-7 rounded-full flex items-center justify-center shrink-0 text-white",
                          activeTxTab==="buy"?"bg-[#00a65a]":activeTxTab==="sell"?"bg-red-400":activeTxTab==="martini"||activeTxTab==="notUsed"?"bg-yellow-400":"bg-gray-400"
                        )}>
                          <ArrowRight size={12} className={activeTxTab==="sell"?"rotate-180":"rotate-[-45deg]"}/>
                        </div>
                        <div className="flex-1 min-w-0 flex justify-between items-start">
                          <div>
                            <div className="text-[10px] font-black text-gray-800 uppercase truncate w-28 dark:text-zinc-100">{tx.name||"-"}</div>
                            <div className="text-[9px] text-gray-400 font-bold uppercase">{safeDate(tx.date, "dd MMM yyyy")}</div>
                            <div className="text-[9px] text-blue-400 font-medium italic truncate w-28">{tx.email||"-"}</div>
                            {tx.source === "legacy" && (
                              <span className="inline-block mt-1 mr-1 text-[8px] font-black uppercase px-1.5 py-0.5 rounded bg-amber-100 text-amber-700">Old DRM</span>
                            )}
                            {(activeTxTab==="balance"||activeTxTab==="martini"||activeTxTab==="notUsed") && tx.balanceStatus && tx.balanceStatus !== "Show" && (
                              <span className={cn("inline-block mt-1 text-[8px] font-black uppercase px-1.5 py-0.5 rounded",
                                tx.balanceStatus==="Not Show" ? "bg-gray-400 text-white" : "bg-red-500 text-white"
                              )}>{tx.balanceStatus}</span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <div className="text-right">
                              <div className="text-[10px] font-black text-gray-800 dark:text-zinc-100">{tx.rate||"-"}</div>
                              <div className="text-[10px] font-black text-gray-800 dark:text-zinc-100">$ {tx.amount||"0"}</div>
                            </div>
                            {(activeTxTab==="balance"||activeTxTab==="martini"||activeTxTab==="notUsed") && tx.source !== "legacy" && (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  title="View screenshot"
                                  onClick={() => setTxScreenshotItem(tx)}
                                  className="h-7 w-7 rounded-full border border-gray-200 dark:border-zinc-700 flex items-center justify-center text-gray-500 hover:bg-gray-50 dark:text-zinc-400 dark:hover:bg-zinc-800 shrink-0"
                                >
                                  <Eye size={13} />
                                </button>
                                {activeTxTab !== "balance" && (
                                <button
                                  type="button"
                                  title="Edit status (date)"
                                  disabled={balanceStatusUpdatingId===tx.id}
                                  onClick={() => { setBalanceStatusEditItem(tx); setBalanceStatusDraft(tx.balanceStatus || "Show"); setBalanceStatusDateDraft(tx.balanceStatusDate || format(new Date(), "yyyy-MM-dd")); }}
                                  className="h-7 w-7 rounded-full bg-[#00a65a] hover:bg-[#008d4c] text-white flex items-center justify-center disabled:opacity-50 shrink-0"
                                >
                                  <Pencil size={12} />
                                </button>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    )) : <div className="text-[10px] text-gray-400 text-center py-4 italic">No transactions for today</div>}
                  </div>
                  {txItems.length > TX_PAGE_SIZE && (
                    <div className="flex items-center justify-between pt-3 mt-1 border-t border-gray-50 dark:border-zinc-800">
                      <button
                        type="button"
                        disabled={txPage <= 1}
                        onClick={() => setTxPage(p => Math.max(1, p - 1))}
                        className="text-[10px] font-bold text-gray-500 hover:text-gray-800 dark:text-zinc-400 dark:hover:text-zinc-100 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        Previous
                      </button>
                      <span className="text-[10px] text-gray-400">Page {txPage} of {txTotalPages}</span>
                      <button
                        type="button"
                        disabled={txPage >= txTotalPages}
                        onClick={() => setTxPage(p => Math.min(txTotalPages, p + 1))}
                        className="text-[10px] font-bold text-gray-500 hover:text-gray-800 dark:text-zinc-400 dark:hover:text-zinc-100 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        Next
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* RIGHT COLUMN (col-xl-8) */}
            <div className="flex-1 min-w-0 space-y-4">

              {/* TOP TABS: Full / Partial / Tem Payment / AB Liabilities */}
              <div className="bg-white border border-gray-200 rounded-lg shadow-sm dark:bg-zinc-900 dark:border-zinc-800">
                <div className="p-4 border-b dark:border-zinc-800">
                  <div className="flex flex-wrap items-center gap-1">
                    {[
                      {id:"full",          label:"Full "+(fullPaged ? fullAllCount : (counts.full||0))},
                      {id:"partial",       label:"Partial "+partialClearedTotal},
                      {id:"term",          label:"Tem Payment "+(counts.temp||0)},
                      {id:"ab_liabilities",label:"AB Liabilities "+(Number(abLiabilities.fullOnlinePaidCount||0)+Number(abLiabilities.fullCashReceivedCount||0)+Number(abLiabilities.partialOnlinePaidCount||0)+Number(abLiabilities.partialCashReceivedCount||0)+Number(abLiabilities.uncompletedPartialsCount||0)+Number(abLiabilities.vendorOutstandingCount||0))},
                    ].map(t => (
                      <Badge key={t.id} className={cn("px-4 py-2 text-[12px] font-black uppercase rounded-md shadow-none cursor-pointer transition-all border-none whitespace-nowrap",
                        activeTab===t.id?"bg-[#00a65a] text-white hover:bg-[#008d4c]":"bg-transparent text-gray-500 dark:text-slate-400 hover:bg-gray-100"
                      )} onClick={()=>setActiveTab(t.id)}>{t.label}</Badge>
                    ))}
                  </div>
                </div>
                <div className="p-4">

                  {/* FULL TAB */}
                  {activeTab==="full" && (
                  <div className="space-y-4 animate-in fade-in duration-300">
                    <div className="flex flex-wrap items-center justify-between gap-y-3">
                      <div>
                        <div className="text-xl font-[1000] text-gray-900 uppercase tracking-tighter flex items-center gap-3 dark:text-zinc-100">
                          Full Payment Received <span className="text-red-500">{fullTotal}</span>
                        </div>
                        <div className="flex items-center gap-1.5 text-[12px] font-[1000] tracking-tighter uppercase mt-1">
                          <button
                            type="button"
                            onClick={() => setFullTypeFilter("all")}
                            className={cn("px-2 py-0.5 rounded text-[11px] font-black transition-all cursor-pointer",
                              fullTypeFilter === "all" ? "bg-gray-900 text-white dark:bg-zinc-100 dark:text-zinc-900 shadow-sm" : "text-gray-500 hover:text-gray-900 dark:text-zinc-400"
                            )}
                          >
                            All ({fullAllCount})
                          </button>
                          <button
                            type="button"
                            onClick={() => setFullTypeFilter(prev => prev === "New" ? "all" : "New")}
                            className={cn("px-2 py-0.5 rounded text-[11px] font-black transition-all cursor-pointer flex items-center gap-0.5",
                              fullTypeFilter === "New" ? "bg-[#00a65a] text-white shadow-sm" : "hover:bg-emerald-50 dark:hover:bg-zinc-800"
                            )}
                          >
                            <span>NC</span>
                            <span className={fullTypeFilter === "New" ? "text-white" : "text-[#00a65a]"}>({ncFullCount})</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setFullTypeFilter(prev => prev === "Rc" ? "all" : "Rc")}
                            className={cn("px-2 py-0.5 rounded text-[11px] font-black transition-all cursor-pointer flex items-center gap-0.5",
                              fullTypeFilter === "Rc" ? "bg-blue-600 text-white shadow-sm" : "hover:bg-blue-50 dark:hover:bg-zinc-800"
                            )}
                          >
                            <span>RC</span>
                            <span className={fullTypeFilter === "Rc" ? "text-white" : "text-blue-500"}>({rcFullCount})</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setFullTypeFilter(prev => prev === "Ec" ? "all" : "Ec")}
                            className={cn("px-2 py-0.5 rounded text-[11px] font-black transition-all cursor-pointer flex items-center gap-0.5",
                              fullTypeFilter === "Ec" ? "bg-red-600 text-white shadow-sm" : "hover:bg-red-50 dark:hover:bg-zinc-800"
                            )}
                          >
                            <span>EC</span>
                            <span className={fullTypeFilter === "Ec" ? "text-white" : "text-red-500"}>({ecFullCount})</span>
                          </button>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-3">
                        {[
                          {l:"Cash Received",   u:fullUsd, p:fullPkr},
                          {l:"Online Paid",     u:Number(abLiabilities.fullOnlinePaidUsd||0), p:Number(abLiabilities.fullOnlinePaidPkr||0)},
                          {l:"Customer Paid",   u:fullUsd, p:fullPkr},
                        ].map((b,bi) => (
                          <div key={bi} className={cn("flex flex-col items-start font-[1000] uppercase text-[10px] gap-0.5", bi<2&&"border-r border-gray-200 pr-4 dark:border-zinc-800")}>
                            <span className="text-gray-400">{b.l}</span>
                            <div className="flex gap-1">
                              <Badge className="bg-emerald-50 text-[#00a65a] border-none px-1.5 py-0.5 shadow-none font-black text-[10px]">$ {fmtU(b.u)}</Badge>
                              <Badge className="bg-rose-50 text-red-400 border-none px-1.5 py-0.5 shadow-none font-black italic text-[10px]">Pkr {fmtN(b.p)}</Badge>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                    <FilterBar searchTerm={fullSearch} onSearch={setFullSearch} startDate={fullStart} onStart={setFullStart} endDate={fullEnd} onEnd={setFullEnd} onClear={()=>{setFullSearch("");setFullStart("");setFullEnd("");setFullTypeFilter("all");}} onExcel={exportFull} exporting={exporting}/>
                    {fullFetching && !fullPaged ? <TableSkeleton rows={10} cols={14} /> : <div className={cn("border border-gray-100 rounded-sm shadow-sm dark:border-zinc-800", fullFetching && "opacity-60")}><PaymentTable items={fFull} rowOffset={(fullPage - 1) * FULL_PAGE_SIZE} onView={setViewItem} onAttach={setAttachItem} onDollarModal={openDollarModal}/></div>}
                    <TablePagination page={fullPage} total={fullTotal} onPageChange={setFullPage} pageSize={FULL_PAGE_SIZE} />
                  </div>
                  )}

                  {/* PARTIAL TAB */}
                  {activeTab==="partial" && (
                  <div className="space-y-4 animate-in fade-in duration-300">
                    <div className="flex flex-wrap items-center justify-between gap-y-3">
                      <div className="text-xl font-[1000] text-gray-900 uppercase tracking-tighter dark:text-zinc-100">Partial Full Payment Received <span className="text-red-500">{partialClearedTotal}</span></div>
                      <div className="flex flex-wrap gap-2">
                        {[
                          {l:"Cash Received",       u:partUsd, p:partPkr},
                          {l:"Extra Discount",      u:0,       p:0},
                          {l:"Online Paid",         u:Number(abLiabilities.partialOnlinePaidUsd||0), p:Number(abLiabilities.partialOnlinePaidPkr||0)},
                          {l:"Customer Paid",       u:partUsd, p:partPkr},
                        ].map((b,bi) => (
                          <div key={bi} className={cn("flex flex-col items-start font-[1000] uppercase text-[10px] gap-0.5", bi<3&&"border-r border-gray-200 pr-3 dark:border-zinc-800")}>
                            <span className="text-gray-400">{b.l}</span>
                            <div className="flex gap-1">
                              <Badge className="bg-emerald-50 text-[#00a65a] border-none px-1.5 py-0.5 shadow-none font-black text-[10px]">$ {fmtU(b.u)}</Badge>
                              <Badge className="bg-rose-50 text-red-400 border-none px-1.5 py-0.5 shadow-none font-black italic text-[10px]">Pkr {fmtN(b.p)}</Badge>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                    <FilterBar searchTerm={partialSearch} onSearch={setPartialSearch} startDate={partialStart} onStart={setPartialStart} endDate={partialEnd} onEnd={setPartialEnd} onClear={()=>{setPartialSearch("");setPartialStart("");setPartialEnd("");}} onExcel={exportPartialCleared} exporting={exporting}/>
                    {partialClearedFetching && !partialClearedPaged ? <TableSkeleton rows={10} cols={12} /> : <div className={cn("border border-gray-100 rounded-sm shadow-sm dark:border-zinc-800", partialClearedFetching && "opacity-60")}><PartialPaymentReceivedTable items={fPartialPaged} rowOffset={(partialPage - 1) * TABLE_PAGE_SIZE} onViewInstallments={setInstallmentItem} onAttach={setAttachItem}/></div>}
                    <TablePagination page={partialPage} total={partialClearedTotal} onPageChange={setPartialPage} pageSize={TABLE_PAGE_SIZE} />
                  </div>
                  )}

                  {/* TEM PAYMENT TAB */}
                  {activeTab==="term" && (
                  <div className="space-y-4 animate-in fade-in duration-300">
                    <div className="text-xl font-[1000] text-gray-900 border-b border-gray-100 pb-2 dark:border-zinc-800 dark:text-zinc-100">Tem Payment <span className="text-[#00a65a]">0</span></div>
                    <Button className="bg-[#f06464] hover:bg-[#d9534f] text-white w-fit h-9 px-4 font-black uppercase text-[11px] rounded-md">Generate Email</Button>
                    <div className="flex items-center justify-between">
                      <div className="flex gap-px">{["Copy","Excel","CSV","PDF"].map(b=><button key={b} className="bg-[#6c757d] hover:bg-[#5a6268] text-white text-[10px] font-black uppercase px-5 py-2 first:rounded-l-sm last:rounded-r-sm">{b}</button>)}</div>
                      <div className="flex items-center gap-2"><span className="text-[12px] font-bold text-gray-700 dark:text-zinc-400">Search:</span><Input className="h-9 w-56 border-gray-300 rounded-sm dark:border-zinc-800"/></div>
                    </div>
                    <div className="border border-gray-100 rounded-sm overflow-hidden dark:border-zinc-800">
                      <div className="overflow-x-auto custom-scrollbar pb-1">
                        <table className="w-full text-left text-[11px] whitespace-nowrap min-w-[1400px] border-separate border-spacing-0">
                          <thead className="bg-[#f39c12] text-white font-bold text-[11px] shadow-sm dark:bg-zinc-900"><tr>{["No","Date","Channel Partner","Member Id","Company Name","Product Purchased","Order Type","Contract No","Contract Amount","PayPal Account","PayPal Amount","Attach","Action"].map(h=><th key={h} className="py-2.5 px-2.5 border-r border-white/20 last:border-0">{h}</th>)}</tr></thead>
                          <tbody className="bg-white dark:bg-zinc-900"><tr><td colSpan={13} className="p-5 text-center text-gray-500 font-medium italic dark:text-zinc-400">No data available in table</td></tr></tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                  )}

                  {/* AB LIABILITIES TAB */}
                  {activeTab==="ab_liabilities" && (
                  <div className="space-y-4 animate-in fade-in duration-300">
                    <div className="text-xl font-[1000] text-gray-900 border-b border-gray-100 pb-2 uppercase tracking-tighter dark:border-zinc-800 dark:text-zinc-100">AB Liabilities</div>
                    <div className="max-w-2xl border border-gray-200 rounded-sm overflow-hidden shadow-sm dark:border-zinc-800">
                      <Table className="text-[12px]">
                        <TableHeader className="bg-[#f8f9fa] dark:bg-zinc-900">
                          <TableRow className="border-b border-gray-200 dark:border-zinc-800">
                            {["Payment Type","Mode","USD","PKR"].map(h=><TableHead key={h} className="p-4 font-black text-gray-800 uppercase border-r last:border-0 dark:text-zinc-100">{h}</TableHead>)}
                          </TableRow>
                        </TableHeader>
                        <TableBody className="bg-white font-bold dark:bg-zinc-900">
                          {[
                            {t:"Full Payment",
                              c:Number(abLiabilities.fullOnlinePaidCount||0)+Number(abLiabilities.fullCashReceivedCount||0),
                              rows:[
                                {m:"Online Paid",    u:Number(abLiabilities.fullOnlinePaidUsd||0),   p:Number(abLiabilities.fullOnlinePaidPkr||0)},
                                {m:"Cash Received",  u:Number(abLiabilities.fullCashReceivedUsd||0), p:Number(abLiabilities.fullCashReceivedPkr||0)},
                                {m:"Extra Discount", u:Number(abLiabilities.fullExtraDiscountUsd||0), p:Number(abLiabilities.fullExtraDiscountPkr||0)},
                              ]},
                            {t:"Partial Payment",
                              c:Number(abLiabilities.partialOnlinePaidCount||0)+Number(abLiabilities.partialCashReceivedCount||0),
                              rows:[
                                {m:"Online Paid",                u:Number(abLiabilities.partialOnlinePaidUsd||0),   p:Number(abLiabilities.partialOnlinePaidPkr||0)},
                                {m:"Cash Received",              u:Number(abLiabilities.partialCashReceivedUsd||0), p:Number(abLiabilities.partialCashReceivedPkr||0)},
                                {m:"Installment Extra Discount", u:Number(abLiabilities.partialInstallmentExtraDiscountUsd||0), p:Number(abLiabilities.partialInstallmentExtraDiscountPkr||0)},
                              ]},
                            {t:"Uncompleted GM Partials",
                              c:Number(abLiabilities.uncompletedPartialsCount||0),
                              rows:[
                                {m:"Online Paid",    u:Number(abLiabilities.uncompletedOnlinePaidUsd||0),   p:Number(abLiabilities.uncompletedOnlinePaidPkr||0)},
                                {m:"Cash Received",  u:Number(abLiabilities.uncompletedCashReceivedUsd||0), p:Number(abLiabilities.uncompletedCashReceivedPkr||0)},
                                {m:"Extra Discount", u:Number(abLiabilities.uncompletedExtraDiscountUsd||0), p:Number(abLiabilities.uncompletedExtraDiscountPkr||0)},
                              ]},
                          ].map(s => s.rows.map((r,ri) => (
                            <TableRow key={s.t+ri} className="border-b border-gray-100 dark:border-zinc-800">
                              {ri===0 && <TableCell rowSpan={s.rows.length} className="p-4 border-r text-gray-600 font-black dark:text-zinc-300">
                                {s.t}<span className="text-red-500 font-black ml-1">({s.c})</span>
                              </TableCell>}
                              <TableCell className="p-4 border-r text-gray-500 font-bold dark:text-zinc-400">{r.m}</TableCell>
                              <TableCell className="p-4 border-r text-emerald-600 font-[1000]">$ {fmtU(r.u)}</TableCell>
                              <TableCell className="p-4 text-red-500 font-[1000]">Pkr {fmtU(r.p)}</TableCell>
                            </TableRow>
                          )))}
                          <TableRow className="border-b border-gray-100 dark:border-zinc-800">
                            <TableCell className="p-4 border-r text-gray-600 font-black dark:text-zinc-300">Dollar Vendor Outstanding</TableCell>
                            <TableCell className="p-4 border-r text-gray-500 font-bold dark:text-zinc-400">-</TableCell>
                            <TableCell className="p-4 border-r text-emerald-600 font-[1000]">$ {fmtU(Number(abLiabilities.vendorOutstandingUsd||0))}</TableCell>
                            <TableCell className="p-4 text-red-500 font-[1000]">Pkr {fmtU(Number(abLiabilities.vendorOutstandingPkr||0))}</TableCell>
                          </TableRow>
                          <TableRow className="bg-gray-50/50 dark:bg-zinc-900">
                            <TableCell className="p-4 border-r text-gray-700 font-black uppercase dark:text-zinc-400">Total</TableCell>
                            <TableCell className="p-4 border-r text-gray-500 font-black italic dark:text-zinc-400">All Payments</TableCell>
                            <TableCell className="p-4 border-r text-[#3c8dbc] text-lg font-[1000] dark:text-zinc-100">
                              $ {fmtU(Number(abLiabilities.fullOnlinePaidUsd||0)+Number(abLiabilities.fullCashReceivedUsd||0)+Number(abLiabilities.fullExtraDiscountUsd||0)+Number(abLiabilities.partialOnlinePaidUsd||0)+Number(abLiabilities.partialCashReceivedUsd||0)+Number(abLiabilities.partialInstallmentExtraDiscountUsd||0)+Number(abLiabilities.uncompletedOnlinePaidUsd||0)+Number(abLiabilities.uncompletedCashReceivedUsd||0)+Number(abLiabilities.uncompletedExtraDiscountUsd||0)+Number(abLiabilities.vendorOutstandingUsd||0))}
                            </TableCell>
                            <TableCell className="p-4 text-red-500 text-lg font-[1000]">
                              Pkr {fmtU(Number(abLiabilities.fullOnlinePaidPkr||0)+Number(abLiabilities.fullCashReceivedPkr||0)+Number(abLiabilities.fullExtraDiscountPkr||0)+Number(abLiabilities.partialOnlinePaidPkr||0)+Number(abLiabilities.partialCashReceivedPkr||0)+Number(abLiabilities.partialInstallmentExtraDiscountPkr||0)+Number(abLiabilities.uncompletedOnlinePaidPkr||0)+Number(abLiabilities.uncompletedCashReceivedPkr||0)+Number(abLiabilities.uncompletedExtraDiscountPkr||0)+Number(abLiabilities.vendorOutstandingPkr||0))}
                            </TableCell>
                          </TableRow>
                        </TableBody>
                      </Table>
                    </div>
                  </div>
                  )}

                </div>
              </div>

            </div>
          </div>

          {/* LOAN PAYMENT RECEIVED — full page width, not confined to the right column */}
          <div className="bg-white border border-gray-200 rounded-lg shadow-sm p-4 space-y-4 dark:bg-zinc-900 dark:border-zinc-800">
            <div className="flex flex-wrap items-center justify-between gap-y-2">
              <div className="text-[18px] font-[1000] text-gray-900 uppercase tracking-tighter dark:text-zinc-100 flex items-center gap-3">
                <span>Loan Payment Received</span>
                <div className="flex items-center gap-1.5 text-[12px] font-[1000] tracking-tighter uppercase">
                  <button
                    type="button"
                    onClick={() => setLoanTypeFilter("all")}
                    className={cn("px-2 py-0.5 rounded text-[11px] font-black transition-all cursor-pointer",
                      loanTypeFilter === "all" ? "bg-gray-900 text-white dark:bg-zinc-100 dark:text-zinc-900 shadow-sm" : "text-gray-500 hover:text-gray-900 dark:text-zinc-400"
                    )}
                  >
                    All ({flt(loans, loanSearch, loanStart, loanEnd).length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setLoanTypeFilter(prev => prev === "New" ? "all" : "New")}
                    className={cn("px-2 py-0.5 rounded text-[11px] font-black transition-all cursor-pointer flex items-center gap-0.5",
                      loanTypeFilter === "New" ? "bg-[#00a65a] text-white shadow-sm" : "hover:bg-emerald-50 dark:hover:bg-zinc-800"
                    )}
                  >
                    <span>NC</span>
                    <span className={loanTypeFilter === "New" ? "text-white" : "text-[#00a65a]"}>({ncLoanCount})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setLoanTypeFilter(prev => prev === "Rc" ? "all" : "Rc")}
                    className={cn("px-2 py-0.5 rounded text-[11px] font-black transition-all cursor-pointer flex items-center gap-0.5",
                      loanTypeFilter === "Rc" ? "bg-blue-600 text-white shadow-sm" : "hover:bg-blue-50 dark:hover:bg-zinc-800"
                    )}
                  >
                    <span>RC</span>
                    <span className={loanTypeFilter === "Rc" ? "text-white" : "text-blue-500"}>({rcLoanCount})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setLoanTypeFilter(prev => prev === "Ec" ? "all" : "Ec")}
                    className={cn("px-2 py-0.5 rounded text-[11px] font-black transition-all cursor-pointer flex items-center gap-0.5",
                      loanTypeFilter === "Ec" ? "bg-red-600 text-white shadow-sm" : "hover:bg-red-50 dark:hover:bg-zinc-800"
                    )}
                  >
                    <span>EC</span>
                    <span className={loanTypeFilter === "Ec" ? "text-white" : "text-red-500"}>({ecLoanCount})</span>
                  </button>
                </div>
              </div>
            </div>
            <FilterBar searchTerm={loanSearch} onSearch={setLoanSearch} startDate={loanStart} onStart={setLoanStart} endDate={loanEnd} onEnd={setLoanEnd} onClear={()=>{setLoanSearch("");setLoanStart("");setLoanEnd("");}}/>
            <div className="border border-gray-100 rounded-sm shadow-sm dark:border-zinc-800"><PaymentTable items={fLoanPaged} rowOffset={(loanPage - 1) * TABLE_PAGE_SIZE} isLoan onView={setViewItem} onAttach={setAttachItem} onDollarModal={openDollarModal} onViewInstallments={setLoanRepaymentItem}/></div>
            <TablePagination page={loanPage} total={fLoan.length} onPageChange={setLoanPage} />
          </div>

          {/* PARTIAL PAYMENT RECEIVED SECTION — full page width, not confined to the right column */}
          <div className="bg-white border border-gray-200 rounded-lg shadow-sm p-4 space-y-4 dark:bg-zinc-900 dark:border-zinc-800">
            <div className="flex flex-wrap items-center justify-between gap-y-2">
              <div className="text-[18px] font-[1000] text-blue-500 uppercase tracking-tighter">Partial Payment Received <span className="text-red-500">{fPartialPending.length}</span></div>
              <div className="flex flex-wrap gap-2">
                {[
                  {l:"Cash Received",  u:partRecvCashUsd, p:partRecvCashPkr},
                  {l:"Online Paid",    u:partRecvOnlineUsd, p:partRecvOnlinePkr},
                  {l:"Customer Paid",  u:partRecvCustUsd, p:partRecvCustPkr},
                ].map((b,bi) => (
                  <div key={bi} className={cn("flex flex-col items-start font-[1000] uppercase text-[10px] gap-0.5", bi<2&&"border-r border-gray-200 pr-3 dark:border-zinc-800")}>
                    <span className="text-gray-400">{b.l}</span>
                    <div className="flex gap-1">
                      <Badge className="bg-emerald-50 text-[#00a65a] border-none px-1.5 py-0.5 shadow-none font-black text-[10px]">$ {fmtU(b.u)}</Badge>
                      <Badge className="bg-rose-50 text-red-400 border-none px-1.5 py-0.5 shadow-none font-black italic text-[10px]">Pkr {fmtN(b.p)}</Badge>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <FilterBar searchTerm={partialSearch} onSearch={setPartialSearch} startDate={partialStart} onStart={setPartialStart} endDate={partialEnd} onEnd={setPartialEnd} onClear={()=>{setPartialSearch("");setPartialStart("");setPartialEnd("");}} onExcel={exportPartialPending} exporting={exporting}/>
            </div>
            <div className="border border-gray-100 rounded-sm shadow-sm dark:border-zinc-800"><PartialPaymentReceivedTable items={fPartialPendingPaged} rowOffset={(partialPendingPage - 1) * TABLE_PAGE_SIZE} onViewInstallments={setInstallmentItem} onAttach={setAttachItem}/></div>
            <TablePagination page={partialPendingPage} total={fPartialPending.length} onPageChange={setPartialPendingPage} />
          </div>

          {/* PENDING APPROVALS — full page width, not confined to the right column */}
          <div className="bg-white border border-gray-200 rounded-lg shadow-sm p-4 space-y-4 dark:bg-zinc-900 dark:border-zinc-800">
            <div className="text-[18px] font-[1000] text-rose-500 uppercase tracking-tighter">Pending Approvals <span className="text-red-500 font-black">{fPend.length}</span></div>
            <FilterBar searchTerm={pendSearch} onSearch={setPendSearch} startDate={pendStart} onStart={setPendStart} endDate={pendEnd} onEnd={setPendEnd} onClear={()=>{setPendSearch("");setPendStart("");setPendEnd("");}}/>
            <div className="flex gap-1">{["Copy","Excel","CSV","PDF"].map(b=><button key={b} className="bg-slate-100 hover:bg-slate-200 text-slate-600 text-[10px] font-black uppercase px-4 py-1.5 rounded-sm dark:bg-zinc-800 dark:text-zinc-400">{b}</button>)}</div>
            <div className="border border-gray-100 rounded-sm overflow-hidden shadow-sm dark:border-zinc-800">
              <div className="overflow-x-auto custom-scrollbar">
                <Table className="w-full text-left text-[11px] whitespace-nowrap min-w-[1400px] border-separate border-spacing-0">
                  <TableHeader className="bg-[#f8f9fa] text-gray-800 font-bold text-xs uppercase dark:bg-zinc-900 dark:text-zinc-100">
                    <TableRow>{["#","Drm id","Company","Sale Person","Dollar","Pkr","Dollar Rate","Ab Disc","Extra Disc","Package","Type","Droupout","Status","Accountant","HOD","Action"].map(h=><TableHead key={h} className="p-3 px-3 border-r last:border-0">{h}</TableHead>)}</TableRow>
                  </TableHeader>
                  <TableBody className="bg-white dark:bg-zinc-900">
                    {fPendPaged.length > 0 ? fPendPaged.map((tx,i) => (
                      <TableRow key={tx.id ?? i} className="hover:bg-rose-50/10 transition-colors">
                        <TableCell className="p-3 border-r border-b font-bold text-gray-400">{(pendPage - 1) * TABLE_PAGE_SIZE + i + 1}</TableCell>
                        <TableCell className="p-3 border-r border-b font-[1000] text-[#00a65a] italic uppercase dark:text-zinc-400">{tx.drmId}</TableCell>
                        <TableCell className="p-3 border-r border-b font-black uppercase text-gray-700 dark:text-zinc-400">{tx.company}</TableCell>
                        <TableCell className="p-3 border-r border-b font-bold italic text-gray-500 dark:text-zinc-400">{tx.salePerson}</TableCell>
                        <TableCell className="p-3 border-r border-b font-black text-gray-900 dark:text-zinc-100">$ {tx.dollar}</TableCell>
                        <TableCell className="p-3 border-r border-b font-bold">{tx.pkr}</TableCell>
                        <TableCell className="p-3 border-r border-b">{tx.rate}</TableCell>
                        <TableCell className="p-3 border-r border-b">{tx.abDisc||"0"}</TableCell>
                        <TableCell className="p-3 border-r border-b">{tx.exDisc||"0"}</TableCell>
                        <TableCell className="p-3 border-r border-b">{tx.package||"-"}</TableCell>
                        <TableCell className="p-3 border-r border-b">{tx.type||"-"}</TableCell>
                        <TableCell className="p-3 border-r border-b">{tx.dropout||"None"}</TableCell>
                        <TableCell className="p-3 border-r border-b font-black text-[#00a65a] uppercase italic dark:text-zinc-400">{tx.paymentStatus||tx.status}</TableCell>
                        <TableCell className="p-3 border-r border-b">
                          <Badge className={cn("text-[9px] font-black px-1.5 py-0.5 border-none shadow-none uppercase",
                            tx.accountantStatus === "Done" ? "bg-emerald-100 text-emerald-700" : "bg-yellow-100 text-yellow-700"
                          )}>{tx.accountantStatus||"Pending"}</Badge>
                        </TableCell>
                        <TableCell className="p-3 border-r border-b">
                          <Badge className={cn("text-[9px] font-black px-1.5 py-0.5 border-none shadow-none uppercase",
                            tx.hodStatus === "Approved" ? "bg-emerald-100 text-emerald-700" :
                            tx.hodStatus === "Rejected" ? "bg-red-100 text-red-700" : "bg-yellow-100 text-yellow-700"
                          )}>{tx.hodStatus||"Pending"}</Badge>
                        </TableCell>
                        <TableCell className="p-3 border-b text-center">
                          <button
                            type="button"
                            onClick={() => setViewItem(tx)}
                            title="View Details"
                            className="w-5 h-5 rounded-full bg-[#f39c12] hover:bg-[#d97706] text-white inline-flex items-center justify-center shadow-sm transition-all cursor-pointer"
                          >
                            <Eye size={11} strokeWidth={2.8} />
                          </button>
                        </TableCell>
                      </TableRow>
                    )) : <TableRow><TableCell colSpan={16} className="p-5 text-center text-gray-500 font-medium italic dark:text-zinc-400">No pending approvals</TableCell></TableRow>}
                  </TableBody>
                </Table>
              </div>
            </div>
            <TablePagination page={pendPage} total={fPend.length} onPageChange={setPendPage} />
          </div>

          {/* PAID ALIBABA — full page width, not confined to the right column */}
          <div className="bg-[#fbfcfd] border border-gray-200 rounded-lg shadow-sm p-4 space-y-4 pb-10 dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-center gap-3 border-b border-gray-100 pb-3 dark:border-zinc-800">
              <h2 className="text-[18px] font-[1000] text-gray-800 tracking-tighter uppercase whitespace-nowrap dark:text-zinc-100">Paid Alibaba</h2><a href="/account/dollar-pay" target="_blank" rel="noopener noreferrer" title="Open Dollar Pay" className="flex items-center gap-2 hover:opacity-80 cursor-pointer">
              <span className="text-[24px] font-black text-green-500 leading-none">..</span>
              <h2 className="text-[18px] font-[1000] text-[#00a65a] tracking-tighter uppercase leading-none dark:text-zinc-400">Partial Payments Paid To Alibaba</h2></a>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-y-3">
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={()=>setPaidAbStatus(prev=>prev==="processing"?"all":"processing")}
                  className={cn("px-3 py-1.5 rounded-md text-[11px] font-black uppercase shadow-none transition-all",
                    paidAbStatus==="processing" ? "bg-red-600 text-white" : "bg-red-50 text-red-600 hover:bg-red-100")}>
                  In Processing {paidAbCounts.processing}
                </button>
                <button type="button" onClick={()=>setPaidAbStatus(prev=>prev==="paid"?"all":"paid")}
                  className={cn("px-3 py-1.5 rounded-md text-[11px] font-black uppercase shadow-none transition-all",
                    paidAbStatus==="paid" ? "bg-[#00a65a] text-white" : "bg-emerald-50 text-[#00a65a] hover:bg-emerald-100")}>
                  Paid {paidAbCounts.paid}
                </button>
              </div>
            </div>
            {/* Old Paid Alibaba header: quarter figures (pay_date in current quarter) + table totals */}
            <div className="flex flex-col gap-2 mb-3">
              <div className="flex flex-wrap gap-2 text-[11px] font-black">
                <span className="px-3 py-1.5 rounded-full bg-red-500 text-white" title={paidAbQuarter ? `${paidAbQuarter.start} – ${paidAbQuarter.end}` : ""}>$ In Processing {fmt2(paidAbQuarter?.processing)}</span>
                <span className="px-3 py-1.5 rounded-full bg-amber-400 text-white" title={paidAbQuarter ? `${paidAbQuarter.start} – ${paidAbQuarter.end}` : ""}>$ Extra Disc {fmt2(paidAbQuarter?.extraDisc)}</span>
                <span className="px-3 py-1.5 rounded-full bg-emerald-500 text-white" title={paidAbQuarter ? `${paidAbQuarter.start} – ${paidAbQuarter.end}` : ""}>$ Paid {fmt2(paidAbQuarter?.paid)}</span>
              </div>
              <div className="flex flex-wrap gap-2 text-[11px] font-black">
                <span className="px-3 py-1.5 rounded-full bg-emerald-500 text-white">$ Current Profit {fmt2(paidAbTotals.currentProfit)}</span>
                <span className="px-3 py-1.5 rounded-full bg-red-500 text-white">$ Current Loss {fmt2(paidAbTotals.currentLoss)}</span>
                <span className="px-3 py-1.5 rounded-full bg-emerald-500 text-white">$ Custom Profit {fmt2(paidAbTotals.cusProfit)}</span>
                <span className="px-3 py-1.5 rounded-full bg-red-500 text-white">$ Custom Loss {fmt2(paidAbTotals.cusLoss)}</span>
                <span className="px-3 py-1.5 rounded-full bg-amber-400 text-white">$ Extra Discount {fmt2(paidAbTotals.totalExDisc)}</span>
              </div>
            </div>
            <FilterBar searchTerm={paidAbSearch} onSearch={setPaidAbSearch} startDate={paidAbStart} onStart={setPaidAbStart} endDate={paidAbEnd} onEnd={setPaidAbEnd} onClear={()=>{setPaidAbSearch("");setPaidAbStart("");setPaidAbEnd("");setPaidAbStatus("all");}}/>
            <div className="border border-gray-100 rounded-sm shadow-sm dark:border-zinc-800">
              <div style={{display:"block",width:"100%",overflowX:"auto"}} className="custom-scrollbar">
                <table style={{width:"1930px",tableLayout:"fixed",minWidth:"1930px"}} className="text-left text-[11px] whitespace-nowrap border-separate border-spacing-0">
                  <thead className="bg-[#f39c12] text-white font-bold text-[11px] shadow-sm dark:bg-zinc-900">
                    <tr>
                      {[["Ab Date",100],["Bv Date",100],["Drm Id",90],["Ab Id",110],["Order Id",130],["Company",220],["Person",110],["T-Dollar",90],["TD Rate",80],["Package",100],["Type",70],["Ex-Disc",80],["Pay Status",90],["Report",140],["Cus $ Rate",90],["Cus $ Profit",140],["View",110],["Action",80]].map(([h,w])=>
                        <th key={h as string} style={{width: w}} className="py-2.5 px-2.5 border-r border-white/20 last:border-0 overflow-hidden text-ellipsis">{h}</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="bg-white font-bold dark:bg-zinc-900">
                    {paidAlibabaPaged.length > 0 ? paidAlibabaPaged.map((row: any) => {
                      const cusProfit = Number(row.cusProfit || 0);
                      const reportProfitLoss = Number(row.reportProfitLoss || 0);
                      return (
                        <tr key={row.id} className="border-b hover:bg-gray-50/50 dark:hover:bg-zinc-800 transition-colors">
                          <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400 overflow-hidden text-ellipsis">{safeDate(row.payDate, "MM/dd/yyyy")}</td>
                          <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400 overflow-hidden text-ellipsis">
                            {row.source === "legacy" && bvExpiring(row)
                              ? <span className="px-1.5 py-0.5 rounded bg-red-500 text-white">{safeDate(row.gmBvDate, "MM/dd/yyyy")}</span>
                              : safeDate(row.gmBvDate, "MM/dd/yyyy")}
                          </td>
                          <td className="p-2.5 border-r font-black text-[#00a65a] italic uppercase dark:text-zinc-400 overflow-hidden text-ellipsis">{row.drmId || "-"}</td>
                          <td className="p-2.5 border-r text-gray-600 dark:text-zinc-400 overflow-hidden text-ellipsis">{row.memberId || "-"}</td>
                          <td className="p-2.5 border-r text-gray-600 dark:text-zinc-400 overflow-hidden text-ellipsis">{row.orderId || "-"}</td>
                          <td className="p-2.5 border-r font-black uppercase text-gray-700 dark:text-zinc-400 overflow-hidden text-ellipsis" title={row.company}>{row.company || "-"}</td>
                          <td className="p-2.5 border-r italic text-gray-500 dark:text-zinc-400 overflow-hidden text-ellipsis">{row.person || "-"}</td>
                          <td className="p-2.5 border-r font-black text-gray-900 dark:text-zinc-100 overflow-hidden text-ellipsis">$ {fmt2(row.dollar)}</td>
                          <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400 overflow-hidden text-ellipsis">{row.tdRate ?? "-"}</td>
                          <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400 overflow-hidden text-ellipsis">{row.package || "-"}</td>
                          <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400 overflow-hidden text-ellipsis">{row.type || "-"}</td>
                          <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400 overflow-hidden text-ellipsis">{fmt2(row.exDisc)}</td>
                          <td className="p-2.5 border-r">
                            <Badge className={cn("text-[9px] font-black px-1.5 py-0.5 border-none shadow-none uppercase",
                              row.payStatus==="paid" ? "bg-emerald-100 text-emerald-700" :
                              row.payStatus==="refund" ? "bg-amber-100 text-amber-700" :
                              row.payStatus==="processing" ? "bg-red-100 text-red-700" : "bg-gray-100 text-gray-600"
                            )}>{row.payStatus || "-"}</Badge>
                          </td>
                          <td className="p-2.5 border-r">
                            <span className={cn("px-2 py-0.5 rounded text-[10px] font-black",
                              reportProfitLoss > 0 ? "bg-[#d4edda] text-[#155724]" : reportProfitLoss < 0 ? "bg-[#f8d7da] text-[#721c24]" : "bg-[#fff3cd] text-[#856404]")}>
                              {reportProfitLoss > 0 ? "Profit" : reportProfitLoss < 0 ? "Loss" : "Equal"}: $ {fmt2(reportProfitLoss)}
                            </span>
                          </td>
                          <td className="p-2.5 border-r text-gray-500 dark:text-zinc-400">{row.cusRate ?? "-"}</td>
                          <td className="p-2.5 border-r">
                            <span className={cn("px-2 py-0.5 rounded text-[10px] font-black",
                              cusProfit >= 0 ? "bg-[#d4edda] text-[#155724]" : "bg-[#f8d7da] text-[#721c24]")}>
                              {cusProfit >= 0 ? "Profit" : "Loss"}: $ {fmt2(cusProfit)}
                            </span>
                          </td>
                          <td className="p-2.5 border-r text-center">
                            <button type="button" onClick={()=>setOrderDetailItem(row)} className="inline-flex items-center gap-1.5 bg-[#00a65a] hover:bg-[#008d4c] text-white px-4 py-1.5 rounded-full text-[10px] font-black uppercase shadow-sm transition-all cursor-pointer">
                              View Details
                            </button>
                          </td>
                          <td className="p-2.5 text-center">
                            <div className="flex items-center justify-center gap-1.5">
                              {row.source === "legacy" ? (<>
                                {/* Old page: Payment Verify (status + Ab Pay Date) while not paid */}
                                {row.payStatus !== "paid" && (
                                  <button type="button" title="Payment Verify" onClick={()=>{
                                    setVerifyItem(row);
                                    setVerifyForm({ status: row.payStatus === "processing" || row.payStatus === "refund" ? row.payStatus : "", payDate: row.abPayDate || "", detail: "" });
                                  }} className="w-6 h-6 rounded-full bg-[#00a65a] hover:bg-[#008d4c] text-white flex items-center justify-center shadow-sm transition-all cursor-pointer">
                                    <Pencil size={12} strokeWidth={2.8} />
                                  </button>
                                )}
                                {bvExpiring(row) && row.gmBvId ? (
                                  <button type="button" title="Company & BV Date Details" onClick={()=>openBvDetail(row)} className="w-6 h-6 rounded-full bg-[#f39c12] hover:bg-[#d97706] text-white flex items-center justify-center shadow-sm transition-all cursor-pointer">
                                    <Eye size={12} strokeWidth={2.8} />
                                  </button>
                                ) : row.payStatus === "paid" ? <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-amber-100 text-amber-700">Old DRM</span> : null}
                              </>) : (<>
                              {row.payStatus !== "paid" && (
                                <button type="button" title="Payment Verify" onClick={()=>{
                                  setVerifyItem(row);
                                  setVerifyForm({ status: row.payStatus === "pending" ? "" : row.payStatus, payDate: "", detail: "" });
                                }} className="w-6 h-6 rounded-full bg-[#00a65a] hover:bg-[#008d4c] text-white flex items-center justify-center shadow-sm transition-all cursor-pointer">
                                  <Pencil size={12} strokeWidth={2.8} />
                                </button>
                              )}
                              <button type="button" title="Company & BV Date Details" onClick={()=>openBvDetail(row)} className="w-6 h-6 rounded-full bg-[#f39c12] hover:bg-[#d97706] text-white flex items-center justify-center shadow-sm transition-all cursor-pointer">
                                <Eye size={12} strokeWidth={2.8} />
                              </button>
                              </>)}
                            </div>
                          </td>
                        </tr>
                      );
                    }) : (
                      <tr><td colSpan={18} className="p-5 text-center text-gray-500 font-medium italic dark:text-zinc-400">No data available in table</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
            <TablePagination page={paidAbPage} total={paidAlibabaRows.length} onPageChange={setPaidAbPage} />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs font-semibold text-gray-700 dark:text-zinc-300 py-2 border-t border-gray-100 dark:border-zinc-800">
              <div className="flex items-center gap-1.5"><span>Total T-Dollar</span><Badge className="bg-gray-100 text-gray-700 px-2 py-0.5 rounded text-xs font-bold">$ {fmt2(paidAbTotals.totalDollar)}</Badge></div>
              <div className="flex items-center gap-1.5"><span>Extra Disc</span><Badge className="bg-[#f6e8cc] text-[#a9730a] px-2 py-0.5 rounded text-xs font-bold">$ {fmt2(paidAbTotals.totalExDisc)}</Badge></div>
              <div className="flex items-center gap-1.5"><span>Cus Profit</span><Badge className="bg-[#d4edda] text-[#155724] px-2 py-0.5 rounded text-xs font-bold">$ {fmt2(paidAbTotals.cusProfit)}</Badge></div>
              <div className="flex items-center gap-1.5"><span>Cus Loss</span><Badge className="bg-[#f8d7da] text-[#721c24] px-2 py-0.5 rounded text-xs font-bold">$ {fmt2(paidAbTotals.cusLoss)}</Badge></div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
