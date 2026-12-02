import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Search, ChevronDown, ChevronUp } from "lucide-react";
import { cn } from "@/lib/utils";
import { apiRequestJson } from "@/lib/queryClient";

/**
 * Department Overall Report (old DRM "dep_all_report_dep"): for the manager's department and a date
 * range, the project pipeline section by section, from the old-DRM data (GET /api/pms/overall-report).
 */
type Section = { id: string; title: string; columns: { label: string; key: string }[] };

const C = { sno: { label: "S.No", key: "sno" }, company: { label: "Company Name", key: "company" }, project: { label: "Project", key: "project" }, date: { label: "Date", key: "date" } };
const projectCols = [C.sno, C.company, C.project, C.date];

const SECTIONS: Section[] = [
  { id: "attendance", title: "Drm Attendance Report", columns: [C.sno, { label: "Name", key: "name" }, C.date] },
  { id: "received", title: "Total Received", columns: projectCols },
  { id: "unApproved", title: "Total Un-Approved", columns: projectCols },
  { id: "approved", title: "Total Approved", columns: projectCols },
  { id: "running", title: "Total Running", columns: projectCols },
  { id: "qaReceived", title: "QA Received", columns: projectCols },
  { id: "qaApproved", title: "QA Approved", columns: projectCols },
  { id: "qaReject", title: "QA Reject / Changing", columns: projectCols },
  { id: "delay", title: "Delay Projects", columns: projectCols },
  { id: "completed", title: "Total Completed Projects", columns: [C.sno, C.company, C.project, { label: "Qa Date", key: "qa_date" }, { label: "Vfy Date", key: "date" }] },
  { id: "compliant", title: "Total Compliant", columns: [C.sno, C.company, { label: "Priority", key: "priority" }, C.date] },
  { id: "resolved", title: "Resolved Compliant", columns: [C.sno, C.company, { label: "Priority", key: "priority" }, C.date] },
];

type Report = { dep: string; sections: Record<string, any[]> };

const monthStart = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
};
const today = () => new Date().toISOString().slice(0, 10);

export default function OverallReportPage() {
  const [openItems, setOpenItems] = useState<Record<string, boolean>>({});
  const [form, setForm] = useState({ dep: "", startDate: monthStart(), endDate: today() });
  const [applied, setApplied] = useState<typeof form | null>(null);

  const { data: departments = [] } = useQuery<{ id: string; name: string }[]>({
    queryKey: ["/api/pms/overall-report/departments"],
    queryFn: () => apiRequestJson("GET", "/api/pms/overall-report/departments"),
  });

  // A manager has only their own department: load the current month for it right away.
  useEffect(() => {
    if (!form.dep && departments.length > 0) {
      const dep = departments.length === 1 ? departments[0].id : departments.find((d) => d.id === "10")?.id || departments[0].id;
      const next = { ...form, dep };
      setForm(next);
      if (!applied) setApplied(next);
    }
  }, [departments]); // eslint-disable-line react-hooks/exhaustive-deps

  const { data, isFetching, isError, error } = useQuery<Report>({
    queryKey: ["/api/pms/overall-report", applied],
    enabled: !!applied?.dep,
    queryFn: () =>
      apiRequestJson("GET", `/api/pms/overall-report?${new URLSearchParams({ dep: applied!.dep, startDate: applied!.startDate, endDate: applied!.endDate })}`),
  });

  const toggleItem = (id: string) => setOpenItems((prev) => ({ ...prev, [id]: !prev[id] }));
  const dateInput = "w-[150px] h-9 text-[13px] text-gray-600 border-gray-300 dark:text-zinc-400 dark:border-zinc-800";

  return (
    <div className="p-4 md:p-6 bg-[#f8f9fa] min-h-[calc(100vh-60px)] dark:bg-zinc-950">
      <h1 className="text-[15px] font-bold text-[#495057] tracking-wide uppercase mb-4 dark:text-zinc-400">Project Management</h1>
      <Card className="border border-gray-100 shadow-sm rounded-md bg-white dark:bg-zinc-900 dark:border-zinc-800">
        <CardContent className="p-4 md:p-6">
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 pb-6 border-b border-gray-100 gap-4 dark:border-zinc-800">
            <div className="flex items-center gap-2 min-w-[220px]">
              {departments.length > 1 ? (
                <Select value={form.dep} onValueChange={(v) => setForm((f) => ({ ...f, dep: v }))}>
                  <SelectTrigger className="h-9 w-[240px] text-[13px]"><SelectValue placeholder="Department" /></SelectTrigger>
                  <SelectContent className="max-h-72">
                    {departments.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              ) : (
                <span className="text-[13px] font-semibold text-[#495057] dark:text-zinc-400">{departments[0]?.name || ""}</span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Input type="date" value={form.startDate} onChange={(e) => setForm((f) => ({ ...f, startDate: e.target.value }))} className={dateInput} />
              <Input type="date" value={form.endDate} onChange={(e) => setForm((f) => ({ ...f, endDate: e.target.value }))} className={dateInput} />
              <Button
                className="bg-[#00a65a] hover:bg-[#008d4c] text-white h-9 w-10 px-0 shadow-none rounded-sm flex items-center justify-center"
                disabled={!form.dep || !form.startDate || !form.endDate}
                onClick={() => setApplied({ ...form })}
              >
                <Search size={16} />
              </Button>
            </div>
          </div>

          {isError && <p className="mb-4 text-[13px] text-red-500">{(error as any)?.message || "Could not load the report."}</p>}

          <div className="w-full border border-gray-200 rounded-sm dark:border-zinc-800">
            {SECTIONS.map((item) => {
              const rows = data?.sections?.[item.id] || [];
              const isOpen = openItems[item.id];
              return (
                <div key={item.id} className="border-b border-gray-200 dark:border-zinc-800 last:border-b-0">
                  <div
                    className={cn(
                      "flex justify-between items-center px-4 py-3 cursor-pointer select-none transition-colors",
                      isOpen ? "bg-[#f2f4fb] text-[#4f67c3] dark:bg-zinc-800" : "bg-white dark:bg-zinc-900 text-[#495057] dark:text-zinc-300 hover:bg-gray-50 dark:hover:bg-zinc-800",
                    )}
                    onClick={() => toggleItem(item.id)}
                  >
                    <span className="text-[14px] font-medium tracking-tight flex items-center gap-1">
                      {item.title} (
                      {isFetching ? <Skeleton className="h-3.5 w-6 inline-block" /> : rows.length}
                      )
                    </span>
                    {isOpen ? <ChevronUp size={18} className="text-[#a5b2e0]" /> : <ChevronDown size={18} className="text-gray-400" />}
                  </div>
                  {isOpen && (
                    <div className="bg-white border-t border-gray-200 overflow-x-auto max-h-[420px] overflow-y-auto dark:bg-zinc-900 dark:border-zinc-800">
                      <table className="w-full text-left min-w-[600px] border-collapse">
                        <thead className="sticky top-0 bg-white dark:bg-zinc-900">
                          <tr className="border-b border-gray-200 text-[#495057] text-[12px] font-bold dark:text-zinc-400 dark:border-zinc-800">
                            {item.columns.map((col) => <th key={col.label} className="p-3 pl-4">{col.label}</th>)}
                          </tr>
                        </thead>
                        <tbody>
                          {isFetching ? (
                            Array.from({ length: 4 }).map((_, r) => (
                              <tr key={r} className="border-b border-gray-100 dark:border-zinc-800">
                                {item.columns.map((c) => <td key={c.label} className="p-3 pl-4"><Skeleton className="h-4 w-24" /></td>)}
                              </tr>
                            ))
                          ) : rows.length === 0 ? (
                            <tr>
                              <td colSpan={item.columns.length} className="p-3 text-center text-[#6c757d] text-[13px] bg-gray-50 dark:bg-zinc-900">No records found.</td>
                            </tr>
                          ) : (
                            rows.map((row, rIdx) => (
                              <tr key={rIdx} className="border-b border-gray-100 last:border-b-0 hover:bg-gray-50/50 dark:hover:bg-zinc-800 dark:border-zinc-800">
                                {item.columns.map((col) => (
                                  <td key={col.label} className="p-3 py-3 pl-4 text-[13px] text-[#495057] dark:text-zinc-400">
                                    {col.key === "sno" ? rIdx + 1 : row[col.key] || "-"}
                                  </td>
                                ))}
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
