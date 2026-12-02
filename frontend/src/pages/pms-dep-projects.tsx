import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableRowsSkeleton } from "@/components/skeletons";
import { apiRequestJson } from "@/lib/queryClient";

/**
 * Department Project report — the old DRM "Department Project" page (func.php user_project_view).
 * Department (admin / account manager / HOD see all, others their own), City, Status
 * (Project Create … Verification Pending) and a date range; lists Company, Package, Status,
 * Project, Amount, Method and the date the chosen status was reached.
 */
const STATUSES = [
  { value: "create", label: "Project Create" },
  { value: "verify", label: "Data Verify" },
  { value: "Manager Complete", label: "Manager Complete" },
  { value: "Qa Completed", label: "Qa Completed" },
  { value: "Verification Completed", label: "Verification Completed" },
  { value: "Verification Pending", label: "Verification Pending" },
];

type Row = {
  id: string;
  company: string;
  package: string;
  status: string;
  project: string;
  amount: number | null;
  method: string;
  date: string | null;
};

type Report = { rows: Row[]; totalAmount: number; isStage: boolean; companies: number };

const fmtMoney = (n: number) => n.toLocaleString("en-PK", { maximumFractionDigits: 2 });

export default function PmsDepProjects() {
  const [form, setForm] = useState({ dep: "", city: "All", type: "", startDate: "", endDate: "" });
  const [applied, setApplied] = useState<typeof form | null>(null);
  const [search, setSearch] = useState("");

  const { data: departments = [] } = useQuery<{ id: string; name: string }[]>({
    queryKey: ["/api/pms/dep-project-report/departments"],
    queryFn: () => apiRequestJson("GET", "/api/pms/dep-project-report/departments"),
  });
  const { data: cities = [] } = useQuery<string[]>({
    queryKey: ["/api/pms/dep-project-report/cities"],
    queryFn: () => apiRequestJson("GET", "/api/pms/dep-project-report/cities"),
  });

  // A non-admin only has their own department: pick it for them.
  useEffect(() => {
    if (departments.length === 1 && !form.dep) setForm((f) => ({ ...f, dep: departments[0].id }));
  }, [departments, form.dep]);

  const { data, isFetching, isError, error } = useQuery<Report>({
    queryKey: ["/api/pms/dep-project-report", applied],
    enabled: !!applied,
    queryFn: () => {
      const p = new URLSearchParams({ dep: applied!.dep, type: applied!.type, city: applied!.city });
      if (applied!.startDate) p.set("startDate", applied!.startDate);
      if (applied!.endDate) p.set("endDate", applied!.endDate);
      return apiRequestJson("GET", `/api/pms/dep-project-report?${p.toString()}`);
    },
  });

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = data?.rows || [];
    if (!q) return list;
    return list.filter((r) => [r.company, r.project, r.package, r.status, r.method].some((v) => String(v || "").toLowerCase().includes(q)));
  }, [data, search]);

  const canView = !!form.dep && !!form.type && !!form.startDate && !!form.endDate;
  const label = "text-[12.5px] font-semibold text-[#495057] dark:text-zinc-400";
  const dateLabel = applied ? (STATUSES.find((s) => s.value === applied.type)?.label ?? "Date") : "Create/Verify";

  return (
    <div className="p-4 md:p-6 space-y-6">
      <h1 className="text-[17px] font-bold text-[#495057] uppercase tracking-wide dark:text-zinc-400">Department Project</h1>

      <div className="bg-white rounded-lg border shadow-sm p-5 dark:bg-zinc-900 dark:border-zinc-800">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <div className="flex flex-col gap-2">
            <label className={label}>Department</label>
            <Select value={form.dep} onValueChange={(v) => setForm((f) => ({ ...f, dep: v }))}>
              <SelectTrigger className="h-10 text-[13px]"><SelectValue placeholder="Choose..." /></SelectTrigger>
              <SelectContent className="max-h-72">
                {departments.map((d) => (
                  <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-2">
            <label className={label}>Select City</label>
            <Select value={form.city} onValueChange={(v) => setForm((f) => ({ ...f, city: v }))}>
              <SelectTrigger className="h-10 text-[13px]"><SelectValue placeholder="Choose..." /></SelectTrigger>
              <SelectContent>
                <SelectItem value="All">All</SelectItem>
                {cities.map((c) => (
                  <SelectItem key={c} value={c}>{c}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-2">
            <label className={label}>Select Status</label>
            <Select value={form.type} onValueChange={(v) => setForm((f) => ({ ...f, type: v }))}>
              <SelectTrigger className="h-10 text-[13px]"><SelectValue placeholder="Choose..." /></SelectTrigger>
              <SelectContent>
                {STATUSES.map((s) => (
                  <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-2">
            <label className={label}>Start Date</label>
            <Input type="date" value={form.startDate} onChange={(e) => setForm((f) => ({ ...f, startDate: e.target.value }))} className="h-10 text-[13px]" />
          </div>
          <div className="flex flex-col gap-2">
            <label className={label}>End Date</label>
            <Input type="date" value={form.endDate} onChange={(e) => setForm((f) => ({ ...f, endDate: e.target.value }))} className="h-10 text-[13px]" />
          </div>
        </div>
        <div className="mt-4">
          <button
            type="button"
            disabled={!canView}
            onClick={() => setApplied({ ...form })}
            className="bg-[#00a65a] hover:bg-[#008d4c] disabled:opacity-50 text-white px-8 py-2 rounded text-[13px] font-bold"
          >
            View
          </button>
          {!canView && <span className="ml-3 text-[12px] text-gray-400">Choose department, status and both dates.</span>}
        </div>
      </div>

      <div className="bg-white rounded-lg border shadow-sm dark:bg-zinc-900 dark:border-zinc-800">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between px-5 py-4 border-b dark:border-zinc-800">
          <h2 className="text-[15px] font-bold text-gray-800 dark:text-zinc-100">
            List{data ? <span className="ml-2 text-[12px] font-medium text-gray-400">{rows.length} project(s)</span> : null}
          </h2>
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search company, project..." className="h-9 w-full sm:w-64 text-[13px]" />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px] min-w-[860px]">
            <thead>
              <tr className="bg-[#d4edda] text-[#155724] dark:bg-emerald-950 dark:text-emerald-300">
                {["#", "Company", "Package", "Status", "Project", "Amount", "Method", dateLabel].map((h) => (
                  <th key={h} className="px-4 py-3 text-left font-bold">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {isFetching ? (
                <TableRowsSkeleton rows={8} cols={8} />
              ) : isError ? (
                <tr><td colSpan={8} className="py-10 text-center text-red-500">{(error as any)?.message || "Could not load the report."}</td></tr>
              ) : !applied ? (
                <tr><td colSpan={8} className="py-10 text-center text-gray-400">Choose the filters and click View.</td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={8} className="py-10 text-center text-gray-400">No projects found.</td></tr>
              ) : (
                rows.map((r, i) => (
                  <tr key={r.id} className="border-b last:border-0 hover:bg-gray-50 dark:border-zinc-800 dark:hover:bg-zinc-800/50">
                    <td className="px-4 py-2.5 font-semibold text-gray-500">{i + 1}</td>
                    <td className="px-4 py-2.5 font-semibold text-gray-800 dark:text-zinc-200">{r.company}</td>
                    <td className="px-4 py-2.5">{r.package || "—"}</td>
                    <td className="px-4 py-2.5">{r.status || "—"}</td>
                    <td className="px-4 py-2.5">{r.project}</td>
                    <td className="px-4 py-2.5 tabular-nums">{r.amount != null ? fmtMoney(r.amount) : "—"}</td>
                    <td className="px-4 py-2.5">{r.method || "—"}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap">{r.date ? format(new Date(r.date), "dd MMM yyyy hh:mm a") : "—"}</td>
                  </tr>
                ))
              )}
            </tbody>
            {data && !isFetching && rows.length > 0 && (
              <tfoot>
                {data.isStage ? (
                  <tr className="bg-gray-50 font-bold text-[12.5px] dark:bg-zinc-800/60">
                    <td className="px-4 py-3" colSpan={2}>Total: {data.companies} x 500 = {fmtMoney(data.companies * 500)}</td>
                    <td className="px-4 py-3" colSpan={3}>Assistant: {data.companies} x 200 = {fmtMoney(data.companies * 200)}</td>
                    <td className="px-4 py-3" colSpan={3}>Manager: {data.companies} x 300 = {fmtMoney(data.companies * 300)}</td>
                  </tr>
                ) : (
                  <tr className="bg-gray-50 font-bold dark:bg-zinc-800/60">
                    <td className="px-4 py-3" colSpan={5}>Total</td>
                    <td className="px-4 py-3 tabular-nums">{fmtMoney(rows.reduce((s, r) => s + (r.amount || 0), 0))}</td>
                    <td colSpan={2} />
                  </tr>
                )}
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}
