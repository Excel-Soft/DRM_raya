import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { addDays, format } from "date-fns";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiRequestJson } from "@/lib/queryClient";
import { TableRowsSkeleton } from "@/components/skeletons";
import { cn } from "@/lib/utils";

/**
 * IT Renewals Without Quotation — companies whose domain / hosting / SSL expires in the chosen
 * range but no IT quotation was made for them (from 90 days before the expiry onwards).
 * Backend: GET /api/reports/it-renewals-without-quotation (IT Manager, HOD, Admin only).
 */

type Row = {
  id: string;
  customerId: string | null;
  company: string;
  drmId: string | null;
  phone: string | null;
  domain: string;
  items: { type: string; expiry: string }[];
  firstExpiry: string;
  daysLeft: number;
  lastQuotationAt: string | null;
};

type Resp = {
  summary: { domains: number; companies: number; expired: number; upcoming: number };
  rows: Row[];
};

const VIEWS = [
  { key: "all", label: "Total Domains" },
  { key: "expired", label: "Expired" },
  { key: "upcoming", label: "Upcoming" },
] as const;

const ymd = (d: Date) => format(d, "yyyy-MM-dd");
const fmtDate = (v: string) => format(new Date(`${v}T00:00:00`), "dd MMM yyyy");

export default function ItRenewalNoQuotationReport() {
  const now = new Date();
  const initial = { startDate: ymd(addDays(now, -30)), endDate: ymd(addDays(now, 30)) };
  const [startDate, setStartDate] = useState(initial.startDate);
  const [endDate, setEndDate] = useState(initial.endDate);
  const [applied, setApplied] = useState(initial);
  const [view, setView] = useState<(typeof VIEWS)[number]["key"]>("all");
  const [search, setSearch] = useState("");

  const { data, isLoading, isFetching, error } = useQuery<Resp>({
    queryKey: ["/api/reports/it-renewals-without-quotation", applied],
    queryFn: () => {
      const p = new URLSearchParams(applied);
      return apiRequestJson("GET", `/api/reports/it-renewals-without-quotation?${p.toString()}`);
    },
    placeholderData: (prev) => prev,
  });

  const rows = useMemo(() => {
    let all = data?.rows ?? [];
    if (view === "expired") all = all.filter((r) => r.daysLeft < 0);
    if (view === "upcoming") all = all.filter((r) => r.daysLeft >= 0);
    const q = search.trim().toLowerCase();
    if (!q) return all;
    return all.filter((r) =>
      [r.company, r.domain, r.drmId, r.phone].some((v) => String(v || "").toLowerCase().includes(q)),
    );
  }, [data, view, search]);

  const s = data?.summary;
  const forbidden = (error as any)?.message?.includes("403") || (error as any)?.status === 403;

  const range = (fromDays: number, toDays: number) => {
    const v = { startDate: ymd(addDays(new Date(), fromDays)), endDate: ymd(addDays(new Date(), toDays)) };
    setStartDate(v.startDate);
    setEndDate(v.endDate);
    setApplied(v);
  };

  const count = (k: (typeof VIEWS)[number]["key"]) =>
    k === "all" ? s?.domains : k === "expired" ? s?.expired : s?.upcoming;

  return (
    <div className="p-6 space-y-6">
      <Card>
        <CardContent className="p-4 space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h4 className="text-xl font-bold text-[#495057] dark:text-zinc-300">IT Renewals Without Quotation</h4>
              <p className="text-xs text-gray-500 dark:text-zinc-400">
                Domain, hosting & SSL renewals in this period with no IT quotation made for the company.
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <div className="space-y-1.5">
                <Label className="text-xs text-gray-500">Expiry From</Label>
                <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-gray-500">Expiry To</Label>
                <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
              </div>
              <Button
                onClick={() => setApplied({ startDate, endDate: endDate < startDate ? startDate : endDate })}
                disabled={!startDate || !endDate}
                className="bg-[#00a65a] hover:bg-[#008d4c] text-white"
              >
                Apply
              </Button>
              <Button variant="outline" onClick={() => range(-30, 0)}>Expired (30 Days)</Button>
              <Button variant="outline" onClick={() => range(0, 30)}>Next 30 Days</Button>
              <Button variant="outline" onClick={() => range(0, 90)}>Next 90 Days</Button>
            </div>
          </div>

          {/* Summary — also acts as the view filter */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {VIEWS.map((v) => (
              <button
                key={v.key}
                type="button"
                onClick={() => setView(v.key)}
                className={cn(
                  "rounded-lg border p-3 text-left transition-colors dark:border-zinc-800",
                  view === v.key ? "border-[#00a65a] bg-emerald-50 dark:bg-emerald-950/20" : "hover:bg-gray-50 dark:hover:bg-zinc-800",
                )}
              >
                <div className="text-[11px] font-bold uppercase text-gray-500 dark:text-zinc-400">{v.label}</div>
                <div className={cn("text-2xl font-black", v.key === "expired" ? "text-red-600" : "text-gray-800 dark:text-zinc-100")}>
                  {count(v.key) ?? 0}
                </div>
              </button>
            ))}
            <div className="rounded-lg border p-3 dark:border-zinc-800">
              <div className="text-[11px] font-bold uppercase text-gray-500 dark:text-zinc-400">Companies</div>
              <div className="text-2xl font-black text-gray-800 dark:text-zinc-100">{s?.companies ?? 0}</div>
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1.5 flex-1 min-w-[220px]">
              <Label className="text-xs text-gray-500">Search</Label>
              <Input placeholder="Company, domain, DRM ID or phone..." value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <div className="text-xs text-gray-500 dark:text-zinc-400 pb-2">
              {rows.length} domain{rows.length === 1 ? "" : "s"}
            </div>
          </div>

          <div className={cn("border rounded-md overflow-x-auto dark:border-zinc-800", isFetching && !isLoading && "opacity-60")}>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>#</TableHead>
                  <TableHead>Company</TableHead>
                  <TableHead>Domain</TableHead>
                  <TableHead>Expiring</TableHead>
                  <TableHead>Expiry</TableHead>
                  <TableHead>Last IT Quotation</TableHead>
                  <TableHead>Phone</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableRowsSkeleton rows={6} cols={7} />
                ) : forbidden ? (
                  <TableRow><TableCell colSpan={7} className="text-center py-8 text-red-500">Only IT Manager, HOD or Admin can view this report.</TableCell></TableRow>
                ) : error ? (
                  <TableRow><TableCell colSpan={7} className="text-center py-8 text-red-500">Failed to load the report.</TableCell></TableRow>
                ) : rows.length === 0 ? (
                  <TableRow><TableCell colSpan={7} className="text-center py-8 text-gray-500">Every renewal in this period has a quotation.</TableCell></TableRow>
                ) : (
                  rows.map((r, i) => (
                    <TableRow key={r.id}>
                      <TableCell>{i + 1}</TableCell>
                      <TableCell>
                        <div className="font-semibold">{r.company}</div>
                        {r.drmId && <div className="text-[11px] text-gray-400">{r.drmId}</div>}
                      </TableCell>
                      <TableCell className="font-medium">{r.domain}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {r.items.map((it) => (
                            <span
                              key={`${it.type}-${it.expiry}`}
                              className="inline-block rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-zinc-800 dark:text-zinc-300"
                              title={fmtDate(it.expiry)}
                            >
                              {it.type} · {fmtDate(it.expiry)}
                            </span>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <span
                          className={cn(
                            "inline-block rounded-full px-2 py-0.5 text-[11px] font-bold",
                            r.daysLeft < 0
                              ? "bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400"
                              : r.daysLeft <= 7
                                ? "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400"
                                : "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400",
                          )}
                        >
                          {r.daysLeft < 0
                            ? `Expired ${Math.abs(r.daysLeft)} day${Math.abs(r.daysLeft) === 1 ? "" : "s"} ago`
                            : r.daysLeft === 0
                              ? "Expires today"
                              : `In ${r.daysLeft} day${r.daysLeft === 1 ? "" : "s"}`}
                        </span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-gray-600 dark:text-zinc-400">
                        {r.lastQuotationAt ? format(new Date(r.lastQuotationAt), "dd MMM yyyy") : "Never"}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{r.phone || "-"}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
