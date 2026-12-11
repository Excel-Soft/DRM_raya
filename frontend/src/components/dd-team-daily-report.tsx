import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, LayoutDashboard } from "lucide-react";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiRequestJson } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

/**
 * Team "Daily Report" (old DRM layout): today's tasks of the department, one header row per
 * executive (login time, free time, counts) followed by their task rows.
 */
type TaskRow = {
  id: string; movable: boolean;
  company: string; project: string; task: string; detail: string; status: string;
  taskTime: string; remaining: string; freeTime: string; totalSpent: string;
};
type Person = {
  userId: string; name: string; loginTime: string | null; freeTime: string;
  companies: number; projects: number; statuses: number; taskTime: string; tasks: TaskRow[];
};
type LiveRow = { userId: string; name: string; freeTime: string; loginTime: string; workHours: string; tasks: number };
type Report = { totalTaskTime: string; totalFree: string; people: Person[]; live?: LiveRow[] };

const COLS = ["Name", "Company", "Project", "Status", "Task Time", "Remaining", "Free Time", "Total Spent", "Action"];

const PERIODS = [
  { value: "today", label: "Today" },
  { value: "week", label: "Weekly" },
  { value: "month", label: "Monthly" },
];

/** Old DRM Product Posting manager filter (monthlyComFiilterddPP). */
export const PP_TEAM_REPORT_PERIODS = [
  { value: "today", label: "Daily Report" },
  { value: "yesterday", label: "Yesterday Report" },
  { value: "week", label: "Weekly Report" },
  { value: "live", label: "Live" },
];

const PERIOD_TEXT: Record<string, string> = {
  today: "today", yesterday: "yesterday", week: "this week", month: "this month", live: "today",
};
const LIVE_COLS = ["Name", "Total Free Time", "Login Time", "Work Hours", "Tasks"];

export function DdTeamDailyReport({ dep = "10", periods = PERIODS }: { dep?: string; periods?: { value: string; label: string }[] }) {
  const [period, setPeriod] = useState(periods[0]?.value || "today");
  const isLive = period === "live";
  const [moving, setMoving] = useState<{ task: TaskRow; from: string } | null>(null);
  const [assigneeId, setAssigneeId] = useState("");
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data, isLoading, isFetching, isError } = useQuery<Report>({
    queryKey: ["/api/dd-manager/team-daily-report", dep, period],
    queryFn: () => apiRequestJson("GET", `/api/dd-manager/team-daily-report?dep=${dep}&period=${period}`),
    refetchInterval: 120_000,
  });
  const { data: team = [] } = useQuery<{ id: string; name: string }[]>({
    queryKey: ["/api/dd-manager/move-task/team"],
    enabled: !!moving,
    queryFn: () => apiRequestJson("GET", "/api/dd-manager/move-task/team"),
  });
  const move = useMutation({
    mutationFn: () => apiRequestJson("POST", `/api/dd-manager/tasks/${moving!.task.id}/move`, { assigneeId }),
    onSuccess: () => {
      toast({ title: "Task moved", description: "The new person has been notified." });
      queryClient.invalidateQueries({ queryKey: ["/api/dd-manager/team-daily-report"] });
      setMoving(null);
    },
    onError: (e: any) => toast({ title: "Could not move the task", description: e?.message, variant: "destructive" }),
  });
  const th = "px-3 py-2.5 text-left text-[12px] font-bold whitespace-nowrap";
  const td = "px-3 py-3 text-[12px] align-top";

  return (
    <Card className="dashboard-card overflow-hidden mt-6">
      <CardHeader className="py-4 px-6 border-b bg-muted/5">
        <div className="flex items-center justify-between gap-3">
          <CardTitle className="text-[14px] font-bold flex items-center gap-2">
            <LayoutDashboard className="h-4 w-4 text-primary" />
            Daily Report
          </CardTitle>
          <Select value={period} onValueChange={setPeriod}>
            <SelectTrigger className="h-8 w-[160px] text-[12px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              {periods.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      {isLive ? (
      <div className="overflow-x-auto max-h-[700px] overflow-y-auto">
        <table className="w-full min-w-[640px] border-collapse">
          <thead className="sticky top-0 z-10 bg-card shadow-sm">
            <tr className="bg-[#5aa87a] text-white">
              <td className="px-3 py-2 text-[12px] font-bold" colSpan={LIVE_COLS.length}>Total Free: {data?.totalFree ?? "--:--"}</td>
            </tr>
            <tr className="border-b">{LIVE_COLS.map((c) => <th key={c} className={th}>{c}</th>)}</tr>
          </thead>
          <tbody>
            {isLoading || (isFetching && !data) ? (
              Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {LIVE_COLS.map((c) => <td key={c} className={td}><Skeleton className="h-4 w-20" /></td>)}
                </tr>
              ))
            ) : isError ? (
              <tr><td colSpan={LIVE_COLS.length} className="py-8 text-center text-[12px] text-red-500">Could not load the live report.</td></tr>
            ) : !data?.live?.length ? (
              <tr><td colSpan={LIVE_COLS.length} className="py-8 text-center text-[12px] text-muted-foreground">Nobody from the team has logged in today.</td></tr>
            ) : (
              data.live.map((r) => (
                <tr key={r.userId} className="border-b">
                  <td className={td}>
                    <div className="flex items-center gap-2">
                      <img src={`https://ui-avatars.com/api/?name=${encodeURIComponent(r.name)}&background=random`} alt="" className="h-7 w-7 rounded-full" />
                      <span className="font-semibold">{r.name}</span>
                    </div>
                  </td>
                  <td className={td}><span className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">{r.freeTime}</span></td>
                  <td className={td}>{r.loginTime}</td>
                  <td className={td}>{r.workHours}</td>
                  <td className={td}>{r.tasks}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      ) : (
      <div className="overflow-x-auto max-h-[700px] overflow-y-auto">
        <table className="w-full min-w-[980px] border-collapse">
          <thead className="sticky top-0 z-10 bg-card shadow-sm">
            <tr className="bg-[#5aa87a] text-white">
              <td className="px-3 py-2 text-[12px] font-bold" colSpan={4}>Total Summary</td>
              <td className="px-3 py-2 text-[12px] font-bold whitespace-nowrap">Total Spent: {data?.totalTaskTime ?? "--:--"}</td>
              <td className="px-3 py-2 text-[12px] font-bold whitespace-nowrap">Total Free: {data?.totalFree ?? "--:--"}</td>
              <td colSpan={3} />
            </tr>
            <tr className="border-b">{COLS.map((c) => <th key={c} className={th}>{c}</th>)}</tr>
          </thead>
          <tbody>
            {isLoading || isFetching && !data ? (
              Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {COLS.map((c) => <td key={c} className={td}><Skeleton className="h-4 w-20" /></td>)}
                </tr>
              ))
            ) : isError ? (
              <tr><td colSpan={COLS.length} className="py-8 text-center text-[12px] text-red-500">Could not load the report.</td></tr>
            ) : !data?.people.length ? (
              <tr><td colSpan={COLS.length} className="py-8 text-center text-[12px] text-muted-foreground">No tasks {dep === "9" && period !== "week" ? "worked on" : "assigned"} {PERIOD_TEXT[period] || "today"}.</td></tr>
            ) : (
              data.people.map((p) => [
                <tr key={p.userId} className="bg-[#EFF2F7] dark:bg-zinc-800/60 border-b">
                  <td className={td}>
                    <div className="flex items-start gap-2">
                      <img
                        src={`https://ui-avatars.com/api/?name=${encodeURIComponent(p.name)}&background=random`}
                        alt=""
                        className="h-8 w-8 rounded-full"
                      />
                      <div>
                        <div className="font-semibold text-[13px] text-foreground">{p.name}</div>
                        {(period === "today") && <div className="font-bold">Login Time: {p.loginTime || "Not marked"}</div>}
                        <div className="font-bold">Total Free Time: {p.freeTime}</div>
                      </div>
                    </div>
                  </td>
                  <td className={`${td} font-bold`}>{p.companies}</td>
                  <td className={`${td} font-bold`}>Total Projects: {p.projects}<br />Total Tasks: {p.tasks.length}</td>
                  <td className={`${td} font-bold`}>{p.statuses}</td>
                  <td className={`${td} font-bold`}>{p.taskTime}</td>
                  <td className={td} />
                  <td className={`${td} font-bold`}>{p.freeTime}</td>
                  <td className={td} />
                  <td className={td} />
                </tr>,
                ...p.tasks.map((t, i) => (
                  <tr key={`${p.userId}-${i}`} className="border-b">
                    <td className={td} />
                    <td className={td}>{t.company}</td>
                    <td className={td}>
                      <div>{t.project}</div>
                      <div className="text-muted-foreground"><b>Task:</b> {t.task}</div>
                      <div className="text-muted-foreground"><b>Detail:</b> {t.detail}</div>
                    </td>
                    <td className={td}>{t.status}</td>
                    <td className={td}>{t.taskTime}</td>
                    <td className={td}>
                      {t.remaining ? <span className="rounded-full bg-slate-100 px-2 py-0.5 dark:bg-zinc-800">{t.remaining}</span> : null}
                    </td>
                    <td className={td}>
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">{t.freeTime}</span>
                    </td>
                    <td className={`${td} whitespace-nowrap`}>{t.totalSpent}</td>
                    <td className={td}>
                      <button
                        type="button"
                        disabled={!t.movable}
                        title={t.movable ? "Move task to another person" : "Only open new-app tasks can be moved"}
                        onClick={() => { setAssigneeId(""); setMoving({ task: t, from: p.name }); }}
                        className="disabled:opacity-30 disabled:cursor-not-allowed"
                      >
                        <ArrowLeftRight className="h-4 w-4 text-emerald-500" />
                      </button>
                    </td>
                  </tr>
                )),
              ])
            )}
          </tbody>
        </table>
      </div>
      )}

      <Dialog open={!!moving} onOpenChange={(o) => !o && setMoving(null)}>
        <DialogContent className="sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle>Move Task</DialogTitle>
          </DialogHeader>
          {moving && (
            <div className="space-y-4 text-[13px]">
              <div className="rounded border p-3 bg-muted/30">
                <div className="font-semibold">{moving.task.project}</div>
                <div className="text-muted-foreground">Task: {moving.task.task} · {moving.task.company}</div>
                <div className="text-muted-foreground">Currently with: {moving.from}</div>
              </div>
              <div className="space-y-1.5">
                <label className="font-semibold">Move to</label>
                <Select value={assigneeId} onValueChange={setAssigneeId}>
                  <SelectTrigger><SelectValue placeholder="Choose person..." /></SelectTrigger>
                  <SelectContent className="max-h-72">
                    {team.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex justify-end gap-3">
                <button type="button" onClick={() => setMoving(null)} className="px-4 py-2 rounded font-bold bg-muted">Close</button>
                <button
                  type="button"
                  disabled={!assigneeId || move.isPending}
                  onClick={() => move.mutate()}
                  className="px-5 py-2 rounded font-bold text-white bg-[#00a65a] hover:bg-[#008d4c] disabled:opacity-50"
                >
                  {move.isPending ? "Moving..." : "Move"}
                </button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
