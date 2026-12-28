/**
 * IT → Domain / Hosting / SSL Invoices (2026-12-19).
 * All Domain Hosting service invoice lines (old DRM + new app) in a date range, New and Renewal.
 * Amounts are each line's share after the invoice discount; by default only invoices
 * Accounts approved (Paid) are shown.
 * Backend: backend/src/server/routes/it-dhs-invoice-routes.ts
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { apiRequest } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatCardsSkeleton, TableRowsSkeleton } from "@/components/skeletons";
import { ArrowLeft, Download, Eye } from "lucide-react";
import { InvoiceDocumentDialog } from "@/components/invoice/InvoiceDocumentDialog";

type Row = {
  invoiceId: string; invoiceNumber: string; date: string; company: string | null; product: string;
  category: "Domain" | "Hosting" | "SSL" | "VPS"; domain: string | null; detail: string | null;
  status: string | null; currency: string | null; usd: number; pkr: number; grossPkr: number; createdBy: string | null;
  accountStatus: "Approved" | "Pending" | "Rejected";
  type: "New" | "Renewal"; typeReason: string;
  lastInvoiceId: string | null; lastInvoiceNumber: string | null; lastInvoiceDate: string | null;
  lastPkr: number | null; diffPkr: number | null;
  // whole invoice (after discount), its item count, and how many of its lines are in this report
  invoicePkr: number; invoiceItems: number; invoiceDhsLines: number;
  // basis=paid only: date = payment date, pkr = this line's share of the payment
  invoiceDate?: string; paidAmount?: number; paidShare?: number; paidMethod?: string; paidReceipt?: string | null;
};

const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const pkr = (n: number) => `Rs ${Math.round(n).toLocaleString("en-PK")}`;
const usd = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
const SELECT_CLS = "h-9 rounded-md border border-input bg-background px-2 text-sm";

export default function ItDhsInvoicesPage() {
  const [, setLocation] = useLocation();
  const now = new Date();
  const [start, setStart] = useState(ymd(new Date(now.getFullYear(), now.getMonth(), 1)));
  const [end, setEnd] = useState(ymd(now));
  const [type, setType] = useState("");
  const [category, setCategory] = useState("");
  const [q, setQ] = useState("");
  const [account, setAccount] = useState("Approved");
  // "paid": money received in the range, dated by payment (same as Audit → Expense Report)
  const [basis, setBasis] = useState<"invoice" | "paid">("paid");
  const paid = basis === "paid";
  const [viewId, setViewId] = useState<string | null>(null);

  const { data, isLoading, error } = useQuery<{ rows: Row[] }>({
    queryKey: ["/api/reports/it-dhs-invoices", start, end, basis],
    queryFn: async () =>
      (await apiRequest("GET", `/api/reports/it-dhs-invoices?startDate=${start}&endDate=${end}${paid ? "&basis=paid" : ""}`)).json(),
    enabled: !!start && !!end && start <= end,
  });

  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (data?.rows ?? []).filter((r) =>
      (paid || !account || r.accountStatus === account) &&
      (!type || r.type === type) && (!category || r.category === category) &&
      (!s || `${r.company ?? ""} ${r.domain ?? ""} ${r.invoiceNumber} ${r.product} ${r.createdBy ?? ""}`.toLowerCase().includes(s)));
  }, [data, type, category, q, account, paid]);

  const stats = useMemo(() => {
    const sum = (f: (r: Row) => boolean) => {
      const list = rows.filter(f);
      return { lines: list.length, invoices: new Set(list.map((r) => r.invoiceId)).size, pkr: list.reduce((a, r) => a + r.pkr, 0) };
    };
    return {
      all: sum(() => true), fresh: sum((r) => r.type === "New"), renewal: sum((r) => r.type === "Renewal"),
      byCat: (["Domain", "Hosting", "SSL", "VPS"] as const).map((c) => ({ c, ...sum((r) => r.category === c) })),
    };
  }, [rows]);

  const exportCsv = () => {
    if (paid) {
      const head = ["Payment date", "Invoice", "Invoice date", "Company", "Domain", "Product", "Category", "Type", "Method", "Receipt", "Payment PKR", "Line share", "Received PKR (this line)", "Created by"];
      const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const body = rows.map((r) => [r.date, r.invoiceNumber, r.invoiceDate, r.company, r.domain, r.product, r.category, r.type, r.paidMethod, r.paidReceipt, r.paidAmount, r.paidShare, r.pkr, r.createdBy].map(esc).join(","));
      const blob = new Blob(["\ufeff" + [head.map(esc).join(","), ...body].join("\n")], { type: "text/csv;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `domain-hosting-ssl-received_${start}_to_${end}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
      return;
    }
    const head = ["Date", "Invoice", "Company", "Domain", "Product", "Category", "Type", "Why New/Renewal", "Detail", "Accounts", "USD", "PKR (after discount)", "PKR (before discount)", "Created by", "Last invoice", "Last invoice date", "Last PKR", "Difference PKR", "Invoice total PKR", "Invoice items"];
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const body = rows.map((r) => [r.date, r.invoiceNumber, r.company, r.domain, r.product, r.category, r.type, r.typeReason, r.detail, r.accountStatus, r.usd, r.pkr, r.grossPkr, r.createdBy, r.lastInvoiceNumber, r.lastInvoiceDate, r.lastPkr, r.diffPkr, r.invoicePkr, r.invoiceItems].map(esc).join(","));
    const blob = new Blob(["\ufeff" + [head.map(esc).join(","), ...body].join("\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `domain-hosting-ssl-invoices_${start}_to_${end}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" onClick={() => setLocation("/dashboard/it-manager")}><ArrowLeft className="mr-1 h-4 w-4" />Back</Button>
        <div>
          <h1 className="text-2xl font-semibold">Domain / Hosting / SSL Invoices</h1>
          <p className="text-sm text-muted-foreground">Every domain, hosting, SSL and VPS invoice line (old DRM and new app), New and Renewal. Amounts are after the invoice discount.</p>
        </div>
      </div>

      <Card>
        <CardContent className="flex flex-wrap items-end gap-3 pt-6">
          <div><Label htmlFor="dhs-from">From</Label><Input id="dhs-from" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></div>
          <div><Label htmlFor="dhs-to">To</Label><Input id="dhs-to" type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></div>
          <div>
            <Label htmlFor="dhs-basis">Show by</Label>
            <select id="dhs-basis" className={`${SELECT_CLS} block`} value={basis} onChange={(e) => setBasis(e.target.value as "invoice" | "paid")}>
              <option value="paid">Payment date (money received)</option>
              <option value="invoice">Invoice date (invoices made)</option>
            </select>
          </div>
          {!paid && <div>
            <Label htmlFor="dhs-acc">Accounts</Label>
            <select id="dhs-acc" className={`${SELECT_CLS} block`} value={account} onChange={(e) => setAccount(e.target.value)}>
              <option value="Approved">Approved (Paid)</option><option value="Pending">Pending</option>
              <option value="Rejected">Rejected / Not Pay</option><option value="">All</option>
            </select>
          </div>}
          <div>
            <Label htmlFor="dhs-type">Type</Label>
            <select id="dhs-type" className={`${SELECT_CLS} block`} value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">New + Renewal</option><option value="New">New</option><option value="Renewal">Renewal</option>
            </select>
          </div>
          <div>
            <Label htmlFor="dhs-cat">Product</Label>
            <select id="dhs-cat" className={`${SELECT_CLS} block`} value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">All</option><option>Domain</option><option>Hosting</option><option>SSL</option><option>VPS</option>
            </select>
          </div>
          <div className="min-w-56 flex-1"><Label htmlFor="dhs-q">Search</Label><Input id="dhs-q" placeholder="Company, domain, invoice, person" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          <Button variant="outline" onClick={exportCsv} disabled={!rows.length}><Download className="mr-1 h-4 w-4" />Excel</Button>
        </CardContent>
      </Card>

      {paid && (
        <p className="text-sm text-muted-foreground">
          Money received in this range, dated by the payment (same as Audit → Expense Report, IT Department). A payment on an
          invoice with other items is shared by line amount; Free / Delay are not counted.
        </p>
      )}

      {start > end && <p className="text-sm text-destructive">"From" date must be before "To" date.</p>}
      {error && <p className="text-sm text-destructive">{String((error as Error).message).replace(/^\d+:\s*/, "")}</p>}

      {isLoading ? <StatCardsSkeleton count={4} /> : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { t: "All", s: stats.all },
            { t: "New", s: stats.fresh },
            { t: "Renewal", s: stats.renewal },
          ].map(({ t, s }) => (
            <Card key={t}>
              <CardHeader className="pb-1"><CardTitle className="text-sm font-medium text-muted-foreground">{t}</CardTitle></CardHeader>
              <CardContent>
                <div className="text-2xl font-semibold">{pkr(s.pkr)}</div>
                <div className="text-xs text-muted-foreground">{s.invoices} invoices · {s.lines} lines</div>
              </CardContent>
            </Card>
          ))}
          <Card>
            <CardHeader className="pb-1"><CardTitle className="text-sm font-medium text-muted-foreground">By product</CardTitle></CardHeader>
            <CardContent className="space-y-0.5 text-sm">
              {stats.byCat.filter((c) => c.lines).map((c) => (
                <div key={c.c} className="flex justify-between"><span>{c.c} ({c.lines})</span><span className="font-medium">{pkr(c.pkr)}</span></div>
              ))}
              {!stats.all.lines && <span className="text-muted-foreground">No invoices</span>}
            </CardContent>
          </Card>
        </div>
      )}

      <Card>
        <CardContent className="pt-6">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{paid ? "Paid on" : "Date"}</TableHead><TableHead>Invoice</TableHead><TableHead>Company</TableHead><TableHead>Domain</TableHead>
                <TableHead>Product</TableHead><TableHead>Type</TableHead><TableHead>Accounts</TableHead>
                <TableHead className="text-right">USD</TableHead><TableHead className="text-right">PKR</TableHead><TableHead>Created by</TableHead>
                <TableHead>Invoices</TableHead><TableHead className="text-right">vs last</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? <TableRowsSkeleton rows={8} cols={12} /> : rows.map((r, i) => (
                <TableRow key={`${r.invoiceId}-${i}`}>
                  <TableCell className="whitespace-nowrap">{r.date}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    {r.invoiceNumber}
                    {paid && r.invoiceDate && <div className="text-xs text-muted-foreground">Invoice {r.invoiceDate}</div>}
                  </TableCell>
                  <TableCell className="font-medium">{r.company ?? "-"}</TableCell>
                  <TableCell>{r.domain ?? "-"}</TableCell>
                  <TableCell title={r.detail ?? ""}>{r.product}<div className="text-xs text-muted-foreground">{r.category}</div></TableCell>
                  <TableCell title={r.typeReason}>
                    {r.type === "Renewal" ? <Badge variant="secondary">Renewal</Badge> : <Badge>New</Badge>}
                    <div className="mt-1 max-w-48 text-xs text-muted-foreground">{r.typeReason}</div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={r.accountStatus === "Approved" ? "default" : r.accountStatus === "Rejected" ? "destructive" : "outline"}>{r.accountStatus}</Badge>
                    {paid && <div className="mt-1 text-xs text-muted-foreground whitespace-nowrap">{r.paidMethod}{r.paidReceipt ? ` · Rcpt ${r.paidReceipt}` : ""}</div>}
                  </TableCell>
                  <TableCell className="text-right">{r.usd ? usd(r.usd) : "-"}</TableCell>
                  <TableCell className="text-right" title={!paid && r.grossPkr !== r.pkr ? `Before discount: ${pkr(r.grossPkr)}` : undefined}>
                    {pkr(r.pkr)}
                    {paid && (r.paidShare ?? 1) < 1 && (
                      <div className="text-xs text-muted-foreground whitespace-nowrap">{Math.round((r.paidShare ?? 0) * 100)}% of {pkr(r.paidAmount ?? 0)}</div>
                    )}
                    {!paid && r.grossPkr - r.pkr >= 1 && <div className="text-xs text-muted-foreground line-through">{pkr(r.grossPkr)}</div>}
                    {!paid && r.invoiceItems > 1 && (
                      <div className="text-xs text-muted-foreground whitespace-nowrap"
                        title="This invoice has more than one item; its discount is shared across the items by their amounts.">
                        Invoice {pkr(r.invoicePkr)} · {r.invoiceItems} items
                      </div>
                    )}
                  </TableCell>
                  <TableCell>{r.createdBy ?? "-"}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Button size="sm" variant="outline" className="h-7 px-2" onClick={() => setViewId(r.invoiceId)}
                      aria-label={`View invoice ${r.invoiceNumber}`}>
                      <Eye className="mr-1 h-3.5 w-3.5" />Current
                    </Button>
                    {r.lastInvoiceId && (
                      <Button size="sm" variant="ghost" className="ml-1 h-7 px-2" onClick={() => setViewId(r.lastInvoiceId)}
                        title={`${r.lastInvoiceNumber} (${r.lastInvoiceDate})`} aria-label={`View last invoice ${r.lastInvoiceNumber}`}>
                        <Eye className="mr-1 h-3.5 w-3.5" />Last
                      </Button>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-right">
                    {r.diffPkr == null ? <span className="text-muted-foreground">-</span> : (
                      <>
                        <span className={r.diffPkr > 0 ? "font-medium text-emerald-600" : r.diffPkr < 0 ? "font-medium text-destructive" : ""}>
                          {r.diffPkr > 0 ? "+" : r.diffPkr < 0 ? "−" : ""}{pkr(Math.abs(r.diffPkr))}
                        </span>
                        <div className="text-xs text-muted-foreground">Last {pkr(r.lastPkr ?? 0)}</div>
                      </>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {!isLoading && !rows.length && <p className="py-6 text-center text-sm text-muted-foreground">No domain, hosting or SSL invoices in this range.</p>}
          <InvoiceDocumentDialog invoiceId={viewId} onClose={() => setViewId(null)} />
        </CardContent>
      </Card>
    </div>
  );
}
