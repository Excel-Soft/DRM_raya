// Admin dashboard widgets (old DRM admin home): Today GM, Complaints List,
// Monthly VAS Analytics and Alibaba Payment Pending — one request
// (GET /api/dashboard/admin-widgets), skeletons while loading, paginated tables.
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequestJson } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { TableRowsSkeleton } from "@/components/skeletons";
import { cn } from "@/lib/utils";

type Widgets = {
  todayGm: { period: string; items: Array<{ id: string; company: string; package: string; person: string; status: string; type: string; price: string | number }> };
  complaints: {
    today: Complaint[];
    pending: Complaint[];
    todayEmails: Array<{ id: string; receiver: string; type: string; createdAt: string; company: string; sender: string }>;
  };
  vas: { vas50k: VasRow[]; vas100k: VasRow[]; vas150k: VasRow[] };
  alibabaPending: { type: string; total: number; items: Array<{ company: string; package: string; person: string; type: string }> };
};
type Complaint = { id: string; createdAt: string; company: string; tasker: string; project: string; status: string; detail: string };
type VasRow = { name: string; total: number };

const PAGE = 10;
const fmtDateTime = (v?: string) => (v ? new Date(v).toLocaleString("en-GB", { hour12: true }) : "-");
const typeBadge = (t: string) => (
  <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", t === "New" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600")}>{t || "-"}</span>
);

function Pager({ page, total, onPage }: { page: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / PAGE));
  if (pages <= 1) return null;
  return (
    <div className="mt-2 flex items-center justify-between px-1 text-[11px] text-muted-foreground">
      <span>Showing {(page - 1) * PAGE + 1}–{Math.min(page * PAGE, total)} of {total}</span>
      <div className="flex gap-2">
        <button className="rounded-md border px-3 py-1 disabled:opacity-50" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
        <button className="rounded-md border px-3 py-1 disabled:opacity-50" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
      </div>
    </div>
  );
}

function SimpleTable({ head, rows, loading, empty }: { head: string[]; rows: ReactNode[][]; loading: boolean; empty: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[12px]">
        <thead className="bg-muted/50">
          <tr>{head.map((h) => <th key={h} className="px-2 py-2 text-left font-semibold whitespace-nowrap">{h}</th>)}</tr>
        </thead>
        <tbody>
          {loading ? (
            <TableRowsSkeleton rows={5} cols={head.length} />
          ) : rows.length === 0 ? (
            <tr><td colSpan={head.length} className="px-2 py-4 text-center text-muted-foreground">{empty}</td></tr>
          ) : (
            rows.map((r, i) => (
              <tr key={i} className="border-b border-slate-100 last:border-0 dark:border-zinc-800">
                {r.map((c, j) => <td key={j} className="px-2 py-2 align-top">{c}</td>)}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

export function AdminDashboardWidgets() {
  const [gmPeriod, setGmPeriod] = useState<"today" | "month">("today");
  const [abType, setAbType] = useState("all");
  const [complaintTab, setComplaintTab] = useState<"today" | "pending" | "emails">("pending");
  const [gmPage, setGmPage] = useState(1);
  const [cPage, setCPage] = useState(1);
  const [abPage, setAbPage] = useState(1);

  const { data, isLoading, isFetching } = useQuery<Widgets>({
    queryKey: ["/api/dashboard/admin-widgets", gmPeriod, abType],
    queryFn: () => apiRequestJson("GET", `/api/dashboard/admin-widgets?gmPeriod=${gmPeriod}&abType=${abType}`),
    staleTime: 60_000,
    placeholderData: (prev) => prev,
  });
  const loading = isLoading || (!data && isFetching);

  const gmItems = data?.todayGm.items ?? [];
  const complaintRows = complaintTab === "emails" ? data?.complaints.todayEmails ?? [] : data?.complaints[complaintTab] ?? [];
  const abItems = data?.alibabaPending.items ?? [];

  return (
    <div className="grid gap-4 lg:col-span-full lg:grid-cols-2">
      {/* Today GM */}
      <Card className="dashboard-card">
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
          <CardTitle>Today GM</CardTitle>
          <div className="flex overflow-hidden rounded-md border text-xs">
            {(["today", "month"] as const).map((p) => (
              <button key={p} onClick={() => { setGmPeriod(p); setGmPage(1); }}
                className={cn("px-3 py-1.5 capitalize", gmPeriod === p ? "bg-emerald-600 text-white" : "bg-background")}>{p}</button>
            ))}
          </div>
        </CardHeader>
        <CardContent className={cn(isFetching && !loading && "opacity-70")}>
          <SimpleTable
            head={["No", "Company", "Package", "Person", "Status", "Type", "Price"]}
            loading={loading}
            empty={gmPeriod === "today" ? "No GM today." : "No GM this month."}
            rows={gmItems.slice((gmPage - 1) * PAGE, gmPage * PAGE).map((g, i) => [
              (gmPage - 1) * PAGE + i + 1, g.company, g.package, g.person,
              <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", /cash/i.test(g.status) ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600")}>{g.status || "-"}</span>,
              typeBadge(g.type), Number(g.price || 0).toFixed(2),
            ])}
          />
          <Pager page={gmPage} total={gmItems.length} onPage={setGmPage} />
        </CardContent>
      </Card>

      {/* Complaints List */}
      <Card className="dashboard-card">
        <CardHeader className="pb-2">
          <CardTitle>Complaints List</CardTitle>
          <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
            {([["today", "Today"], ["pending", "Pending"], ["emails", "Today Send Email"]] as const).map(([k, label]) => (
              <button key={k} onClick={() => { setComplaintTab(k); setCPage(1); }}
                className={cn("rounded-md py-1.5 font-medium", complaintTab === k ? "bg-emerald-600 text-white" : "bg-muted/50")}>
                {label}{data ? ` (${k === "emails" ? data.complaints.todayEmails.length : data.complaints[k].length})` : ""}
              </button>
            ))}
          </div>
        </CardHeader>
        <CardContent>
          {complaintTab === "emails" ? (
            <SimpleTable
              head={["No#", "Date", "Company", "Sender", "Receiver", "Type"]}
              loading={loading}
              empty="No emails sent today."
              rows={(complaintRows as Widgets["complaints"]["todayEmails"]).slice((cPage - 1) * PAGE, cPage * PAGE).map((e, i) => [
                (cPage - 1) * PAGE + i + 1, fmtDateTime(e.createdAt), e.company || "-", e.sender || "-", e.receiver || "-", e.type || "-",
              ])}
            />
          ) : (
            <SimpleTable
              head={["No#", "Create Date", "Company", "Tasker", "Project", "Status", "Detail"]}
              loading={loading}
              empty={complaintTab === "today" ? "No complaints today." : "No pending complaints."}
              rows={(complaintRows as Complaint[]).slice((cPage - 1) * PAGE, cPage * PAGE).map((c, i) => [
                (cPage - 1) * PAGE + i + 1, fmtDateTime(c.createdAt), <span className="font-semibold">{c.company || "-"}</span>,
                c.tasker || "-", c.project || "-",
                <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", c.status === "Open" ? "bg-red-50 text-red-600" : "bg-emerald-50 text-emerald-700")}>{c.status === "Open" ? "Pending" : c.status}</span>,
                <span className="line-clamp-2">{c.detail || "-"}</span>,
              ])}
            />
          )}
          <Pager page={cPage} total={complaintRows.length} onPage={setCPage} />
        </CardContent>
      </Card>

      {/* Monthly VAS Analytics */}
      <Card className="dashboard-card">
        <CardHeader className="pb-2"><CardTitle>Monthly VAS Analytics</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-3 gap-3 text-[12px]">
          {([["Vas 50k", "vas50k", "bg-emerald-700"], ["Vas 100K", "vas100k", "bg-emerald-400"], ["Vas 150K", "vas150k", "bg-red-500"]] as const).map(([label, key, dot]) => (
            <div key={key} className="space-y-1">
              <div className="flex items-center gap-2 font-medium text-muted-foreground"><span className={cn("h-2.5 w-2.5 rounded-full", dot)} />{label}</div>
              {loading ? (
                <><Skeleton className="h-4 w-32" /><Skeleton className="h-4 w-28" /></>
              ) : (data?.vas[key] ?? []).length === 0 ? (
                <div className="text-muted-foreground">—</div>
              ) : (
                data!.vas[key].map((v) => <div key={v.name} className="font-semibold">› {v.name} {v.total.toLocaleString()}Rs</div>)
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Alibaba Payment Pending */}
      <Card className="dashboard-card">
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
          <CardTitle>Alibaba Payment Pending{data ? ` (${data.alibabaPending.total})` : ""}</CardTitle>
          <Select value={abType} onValueChange={(v) => { setAbType(v); setAbPage(1); }}>
            <SelectTrigger className="h-8 w-32 text-xs"><SelectValue placeholder="Choose" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All types</SelectItem>
              <SelectItem value="New">New</SelectItem>
              <SelectItem value="Rc">Rc</SelectItem>
              <SelectItem value="Ec">Ec</SelectItem>
              <SelectItem value="Rc-Up">Rc-Up</SelectItem>
            </SelectContent>
          </Select>
        </CardHeader>
        <CardContent className={cn(isFetching && !loading && "opacity-70")}>
          <SimpleTable
            head={["Company", "Package", "Person", "Type"]}
            loading={loading}
            empty="No Alibaba payment pending."
            rows={abItems.slice((abPage - 1) * PAGE, abPage * PAGE).map((a) => [a.company, a.package, a.person, typeBadge(a.type)])}
          />
          <Pager page={abPage} total={abItems.length} onPage={setAbPage} />
        </CardContent>
      </Card>
    </div>
  );
}
