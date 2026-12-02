import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableRowsSkeleton } from "@/components/skeletons";
import { apiRequestJson } from "@/lib/queryClient";

/**
 * Performance System (old DRM performance page, non-sales departments): pick "All Team" or one
 * team member and a date range. All Team = working hours (8 x days without Sundays) and task /
 * spent / free time per person; one person = every task assigned in the range.
 */
type TeamRow = { userId: string; name: string; tasks: number; taskTime: string; spentTime: string; freeTime: string };
type TaskRow = {
  no: number; date: string | null; company: string; taskTime: string; spentTime: string; freeTime: string;
  checkIn: string | null; checkOut: string | null; lateMinutes: number | null; links: number; status: string;
};
type Report =
  | { mode: "team"; days: number; workingHours: number; rows: TeamRow[] }
  | { mode: "user"; days: number; workingHours: number; rows: TaskRow[]; totals: { taskTime: string; spentTime: string; freeTime: string; links: number } };

const fmtTime = (v: string | null) => (v ? format(new Date(v), "hh:mm a") : "-");

export default function PmsPerformanceReport() {
  const [form, setForm] = useState({ userId: "All", startDate: "", endDate: "" });
  const [applied, setApplied] = useState<typeof form | null>(null);

  const { data: users = [] } = useQuery<{ id: string; name: string }[]>({
    queryKey: ["/api/pms/performance-report/users"],
    queryFn: () => apiRequestJson("GET", "/api/pms/performance-report/users"),
  });

  const { data, isFetching, isError, error } = useQuery<Report>({
    queryKey: ["/api/pms/performance-report", applied],
    enabled: !!applied,
    queryFn: () =>
      apiRequestJson(
        "GET",
        `/api/pms/performance-report?${new URLSearchParams({ userId: applied!.userId, startDate: applied!.startDate, endDate: applied!.endDate })}`,
      ),
  });

  const canView = !!form.startDate && !!form.endDate;
  const label = "text-[12.5px] font-semibold text-[#495057] dark:text-zinc-400";
  const th = "px-3 py-3 text-left font-bold whitespace-nowrap";
  const td = "px-3 py-2.5 whitespace-nowrap";
  const teamCols = ["Name", "Days", "Total Time", "Tasks", "Task Time", "Spent Time", "Free Time", "Date"];
  const userCols = ["#", "Date", "Company", "Task Time", "Spent Time", "Free Time", "In / Out / Late", "Links", "Status"];
  const cols = applied?.userId === "All" ? teamCols : userCols;

  return (
    <div className="p-4 md:p-6 space-y-6">
      <h1 className="text-[17px] font-bold text-[#495057] uppercase tracking-wide dark:text-zinc-400">Performance System</h1>

      <div className="bg-white rounded-lg border shadow-sm p-5 dark:bg-zinc-900 dark:border-zinc-800">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="flex flex-col gap-2">
            <label className={label}>Select User</label>
            <Select value={form.userId} onValueChange={(v) => setForm((f) => ({ ...f, userId: v }))}>
              <SelectTrigger className="h-10 text-[13px]"><SelectValue placeholder="Choose..." /></SelectTrigger>
              <SelectContent className="max-h-72">
                <SelectItem value="All">All Team</SelectItem>
                {users.map((u) => (
                  <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>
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
        <button
          type="button"
          disabled={!canView}
          onClick={() => setApplied({ ...form })}
          className="mt-4 bg-[#00a65a] hover:bg-[#008d4c] disabled:opacity-50 text-white px-8 py-2 rounded text-[13px] font-bold"
        >
          View
        </button>
      </div>

      <div className="bg-white rounded-lg border shadow-sm dark:bg-zinc-900 dark:border-zinc-800">
        <h2 className="px-5 py-4 border-b text-[15px] font-bold text-gray-800 dark:text-zinc-100 dark:border-zinc-800">Performance View</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px] min-w-[900px]">
            <thead>
              <tr className="bg-[#d4edda] text-[#155724] dark:bg-emerald-950 dark:text-emerald-300">
                {cols.map((h) => <th key={h} className={th}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {isFetching ? (
                <TableRowsSkeleton rows={8} cols={cols.length} />
              ) : isError ? (
                <tr><td colSpan={cols.length} className="py-10 text-center text-red-500">{(error as any)?.message || "Could not load the report."}</td></tr>
              ) : !data ? (
                <tr><td colSpan={cols.length} className="py-10 text-center text-gray-400">Choose a user and dates, then click View.</td></tr>
              ) : data.rows.length === 0 ? (
                <tr><td colSpan={cols.length} className="py-10 text-center text-gray-400">No tasks in this range.</td></tr>
              ) : data.mode === "team" ? (
                data.rows.map((r) => (
                  <tr key={r.userId} className="border-b last:border-0 dark:border-zinc-800">
                    <td className={`${td} font-semibold`}>{r.name}</td>
                    <td className={td}>Total (8 Hour/Day: {data.days})</td>
                    <td className={td}>8 Hours × {data.days} Days = {data.workingHours} Hours</td>
                    <td className={td}>{r.tasks}</td>
                    <td className={td}>{r.taskTime}</td>
                    <td className={td}>{r.spentTime}</td>
                    <td className={td}>{r.freeTime}</td>
                    <td className={td}>{applied!.startDate} To {applied!.endDate}</td>
                  </tr>
                ))
              ) : (
                data.rows.map((r) => (
                  <tr key={r.no} className="border-b last:border-0 dark:border-zinc-800">
                    <td className={td}>{r.no}</td>
                    <td className={td}>{r.date ? format(new Date(r.date), "dd-MM-yyyy hh:mm a") : "-"}</td>
                    <td className={`${td} font-semibold`}>{r.company}</td>
                    <td className={td}>{r.taskTime}</td>
                    <td className={td}>{r.spentTime}</td>
                    <td className={td}>{r.freeTime}</td>
                    <td className={td}>{fmtTime(r.checkIn)} / {fmtTime(r.checkOut)} / {r.lateMinutes ? `${r.lateMinutes}m` : "-"}</td>
                    <td className={td}>{r.links}</td>
                    <td className={td}>{r.status}</td>
                  </tr>
                ))
              )}
            </tbody>
            {data && !isFetching && data.mode === "user" && data.rows.length > 0 && (
              <tfoot>
                <tr className="bg-gray-50 font-bold dark:bg-zinc-800/60">
                  <td className={td} />
                  <td className={td}>Total (8 Hour/Day: {data.days})</td>
                  <td className={td}>8 Hours × {data.days} Days = {data.workingHours} Hours</td>
                  <td className={td}>Task Time ({data.totals.taskTime})</td>
                  <td className={td}>Spent Time ({data.totals.spentTime})</td>
                  <td className={td}>Free Time ({data.totals.freeTime})</td>
                  <td className={td} />
                  <td className={td}>Total Links ({data.totals.links})</td>
                  <td className={td} />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}
