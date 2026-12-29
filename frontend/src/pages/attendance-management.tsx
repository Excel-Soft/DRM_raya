import { Fragment, useMemo, useState } from "react";
import { Link } from "wouter";
import { CalendarIcon, Search, Loader2, LogIn, LogOut, CheckCircle2, PartyPopper } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { format } from "date-fns";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";

import { isManagerialRole } from "@/lib/role-utils";
import { RoleGroupedUserSelect } from "@/components/role-grouped-user-select";
import { TableRowsSkeleton } from "@/components/skeletons";

const hmText = (min: number) => `${Math.floor((min || 0) / 60)}:${String((min || 0) % 60).padStart(2, "0")}`;
/** Salary figures stay blurred until the mouse is over them (as in the old DRM report). */
const HIDE = "blur-[5px] hover:blur-none transition-[filter] duration-150 cursor-default select-none hover:select-auto";

/** Live-month calculation as plain text, for the row's mouse-over tooltip. */
function calcText(c: any): string {
  if (!c) return "";
  if (!c.monthProcessed) return "This month's attendance is not processed yet.";
  const sal = c.salary;
  if (!sal) return `Late total ${c.lateTotalMin} min · Leaves ${c.leaves} · no salary on this profile, so no cutting.`;
  const r0 = (n: number) => Math.round(Number(n) || 0).toLocaleString();
  return [
    `Salary Rs ${r0(sal.netSalary)} · per day Rs ${r0(sal.perDay)} (÷30) · per minute Rs ${sal.perMinute} (÷30÷8÷60)`,
    `Late cutting: ${c.lateTotalMin} min − ${sal.relaxationMin} relaxation${sal.lateWithoutInformMin ? ` + ${sal.lateWithoutInformMin} late without inform` : ""} = ${Math.max(0, sal.cuttingMin)} min × Rs ${sal.perMinute}/min → Rs ${r0(sal.lateCutRs)}`,
    `Leaves: ${c.leaves} (absent days) − ${sal.paidLeave} paid = ${sal.unpaidLeave} unpaid × Rs ${r0(sal.perDay)} → Rs ${r0(sal.leaveCutRs)}`,
    `Total cutting Rs ${r0(sal.totalCutting)} · Salary after cutting Rs ${r0(sal.salaryAfterCutting)}`,
  ].join("\n");
}

/** Old-report number: up to 2 decimals, "-" when missing. */
const num = (n: unknown) => (n === null || n === undefined || n === "" ? "-" : Number(n).toLocaleString("en-US", { maximumFractionDigits: 2 }));
const rs = (n: number | null | undefined) => `Rs ${Math.round(Number(n) || 0).toLocaleString()}`;

const SELF_ATTENDANCE_VALUE = "__self__";

export default function AttendanceManagement() {
  const user = {
    userId: sessionStorage.getItem("userId") || "",
    fullName: sessionStorage.getItem("userName") || "",
    roleId: sessionStorage.getItem("userRole") || ""
  };
  const [activeTab, setActiveTab] = useState("daily");
  const [startDate, setStartDate] = useState<Date | undefined>();
  const [endDate, setEndDate] = useState<Date | undefined>();
  const [selectedUserId, setSelectedUserId] = useState<string>(user?.userId || "");
  const [paymentStatuses, setPaymentStatuses] = useState<Record<string, boolean>>({});
  const [dailyPage, setDailyPage] = useState(1);
  const [dailyPageSize, setDailyPageSize] = useState(25);


  const isManager = isManagerialRole(user?.roleId);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // The employee confirms a salary slip was received (saved; old-DRM "Pay Received" also counts).
  const markReceived = useMutation({
    mutationFn: async (slipId: string) => {
      const res = await apiRequest("POST", `/api/attendance/salary/${encodeURIComponent(slipId)}/received`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || "Failed to mark received");
      return slipId;
    },
    onSuccess: (slipId) => {
      setPaymentStatuses((prev) => ({ ...prev, [slipId]: true }));
      queryClient.invalidateQueries({ queryKey: ["/api/attendance/salary"] });
      toast({ title: "Marked as received" });
    },
    onError: (e: Error) => toast({ title: "Could not mark received", description: e.message, variant: "destructive" }),
  });

  // Today's check-in/check-out status — always for the logged-in user
  // themselves, independent of whichever employee a manager has selected
  // in the dropdown above (you can only check yourself in/out).
  const { data: attendanceSettings } = useQuery<{ selfCheckInEnabled: boolean; message?: string }>({
    queryKey: ["/api/attendance/settings"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/attendance/settings");
      return res.json();
    },
  });
  const selfCheckInEnabled = attendanceSettings?.selfCheckInEnabled === true;

  // Public holidays from today to 4 days ahead (banner under "Today").
  const { data: upcomingHolidays = [] } = useQuery<{ name: string; tentative: boolean; startDate: string; endDate: string; daysLeft: number }[]>({
    queryKey: ["/api/hr/holidays/upcoming"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/hr/holidays/upcoming");
      return res.json();
    },
    staleTime: 30 * 60 * 1000,
  });

  const { data: todayData, isLoading: isLoadingToday } = useQuery<{ record: any | null }>({
    queryKey: ["/api/attendance/today"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/attendance/today");
      return res.json();
    },
  });
  const todayRecord = todayData?.record || null;

  const checkInMutation = useMutation({
    mutationFn: async () => apiRequest("POST", "/api/attendance/check-in", {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/attendance/today"] });
      queryClient.invalidateQueries({ queryKey: ["/api/attendance"], exact: false });
      toast({ title: "Checked in" });
    },
    onError: () => {
      toast({ title: "Failed to check in", variant: "destructive" });
    },
  });

  const checkOutMutation = useMutation({
    mutationFn: async () => apiRequest("POST", "/api/attendance/check-out", {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/attendance/today"] });
      queryClient.invalidateQueries({ queryKey: ["/api/attendance"], exact: false });
      toast({ title: "Checked out" });
    },
    onError: () => {
      toast({ title: "Failed to check out", variant: "destructive" });
    },
  });

  // Fetch users for manager dropdown
  const { data: usersData = [] } = useQuery<any[]>({
    queryKey: ["/api/users"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/users");
      const data = await res.json();
      return data.users || [];
    },
    enabled: false, // employee picker removed
  });

  // Fetch Attendance Records (Daily)
  const { data: attendanceData, isLoading: isLoadingAttendance, isError: isErrorAttendance, error: errorAttendance, refetch: refetchAttendance } = useQuery<any>({
    queryKey: ["/api/attendance", { startDate, endDate, userId: selectedUserId, dailyPage, dailyPageSize }],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (startDate) params.append("startDate", startDate.toISOString());
      if (endDate) params.append("endDate", endDate.toISOString());
      if (isManager && selectedUserId) params.append("userId", selectedUserId);
      params.append("page", String(dailyPage));
      params.append("pageSize", String(dailyPageSize));

      const res = await apiRequest("GET", `/api/attendance?${params.toString()}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || "Failed to fetch attendance records");
      return body;
    }
  });

  // Fetch Summary
  const { data: summaryData, isLoading: isLoadingSummary, isError: isErrorSummary, error: errorSummary, refetch: refetchSummary } = useQuery<any>({
    queryKey: ["/api/attendance/summary", { startDate, endDate, userId: selectedUserId }],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (startDate) params.append("startDate", startDate.toISOString());
      if (endDate) params.append("endDate", endDate.toISOString());
      if (isManager && selectedUserId) params.append("userId", selectedUserId);

      const res = await apiRequest("GET", `/api/attendance/summary?${params.toString()}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || "Failed to fetch attendance summary");
      return body;
    }
  });

  // Fetch Salary Details
  const { data: salaryData, isLoading: isLoadingSalary, isError: isErrorSalary, error: errorSalary, refetch: refetchSalary } = useQuery<any>({
    queryKey: ["/api/attendance/salary", { startDate, endDate, userId: selectedUserId }],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (startDate) params.append("startDate", startDate.toISOString());
      if (endDate) params.append("endDate", endDate.toISOString());
      if (isManager && selectedUserId) params.append("userId", selectedUserId);

      const res = await apiRequest("GET", `/api/attendance/salary?${params.toString()}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || "Failed to fetch salary details");
      return body;
    }
  });

  // Annual Leaves tab: this person's 24-leave annual cycle (same as the Annual Leave Report).
  const annualUserId = (isManager && selectedUserId) ? selectedUserId : user.userId;
  const { data: annualData, isLoading: isLoadingAnnual, error: errorAnnual } = useQuery<any>({
    queryKey: ["/api/reports/annual-leaves", { userId: annualUserId }],
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/reports/annual-leaves?userId=${encodeURIComponent(annualUserId)}`);
      return res.json();
    },
    enabled: activeTab === "annual" && !!annualUserId,
  });

  const records = attendanceData?.records || [];
  const dailyTotal = attendanceData?.total ?? records.length;
  const dailyTotalPages = attendanceData?.totalPages ?? 1;

  const formatLegacyClock = (text: string | null | undefined) => {
    if (!text) return "-";
    const parts = String(text).trim().split(":");
    if (parts.length < 2) return text;
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return text;
    const d = new Date();
    d.setHours(h, m, 0, 0);
    return format(d, "hh:mm a");
  };

  function parseLegacyDateParts(dateText: string): Date | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText.trim());
    if (!m) return null;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  const formatRecordDate = (r: any) => {
    if (r.dateText) {
      const d = parseLegacyDateParts(r.dateText);
      return d ? format(d, "dd-MM-yyyy") : r.dateText;
    }
    return r.date ? format(new Date(r.date), "dd-MM-yyyy") : "-";
  };

  const displayUserName =
    summaryData?.userName ||
    salaryData?.userName ||
    user?.fullName ||
    "User";
  // Every profile of the person (main + child accounts) when the API sends them.
  const summary = Array.isArray(summaryData?.summaries) && summaryData.summaries.length
    ? summaryData.summaries
    : summaryData?.summary ? (Array.isArray(summaryData.summary) ? summaryData.summary : [summaryData.summary]) : [];
  const salaryDetails = salaryData?.salaryDetails ? (Array.isArray(salaryData.salaryDetails) ? salaryData.salaryDetails : [salaryData.salaryDetails]) : [];

  // Monthly Details rows (old DRM layout): each saved salary slip in the chosen dates, newest
  // first; without dates only the current month. A month with no slip yet shows live figures.
  const monthlyRows = useMemo(() => {
    const slips: any[] = (salaryData?.salaryDetails || []).filter((sd: any) => sd.slip && sd.slip.month);
    const key = (y: number, m: number) => y * 100 + m;
    const now = new Date();
    const currentKey = key(now.getFullYear(), now.getMonth() + 1);
    const shown = (startDate || endDate) ? slips : slips.filter((sd) => key(sd.slip.year, sd.slip.month) === currentKey);
    const rows: any[] = shown.map((sd) => {
      const sl = sd.slip;
      const present = Number(sd.daysPresent) || 0;
      return {
        userName: sd.userName, isMain: sd.isMainProfile !== false, live: false,
        salary: sd.grossSalary, paidLeave: sl.paidLeave,
        // Earn days: the 30-day salary month minus unpaid absents only; Sundays and paid
        // leaves are earned (user rule 2026-12-29).
        earnDays: `30 - ${sl.pendingLeave}=${30 - sl.pendingLeave}`,
        absents: sl.pendingLeave, absentsRs: sl.pendingLeaveRs,
        lateMin: sl.lateMin, lateComing: "",
        cuttingMin: `(${sl.lateMin} - ${sl.relaxationMin}) + = ${sl.cuttingMin}`,
        minRs: sl.perMinute, perDay: sl.perDay, loan: sl.loanDeducted, penalty: sl.penalty,
        vas: sl.vas, bonus5: sl.bonus5, alibaba: sl.alibaba, project: sl.project, ppp: sl.ppp, posting: sl.posting,
        otRs: sl.overtimeRs, totalCutting: sd.totalCutting, totalSalary: sd.totalSalary,
        monthYear: `${sl.month} / ${sl.year}`, sortKey: key(sl.year, sl.month),
      };
    });
    const ref = endDate || new Date();
    const liveKey = key(ref.getFullYear(), ref.getMonth() + 1);
    const hasSlip = new Set(slips.map((sd) => `${sd.userName}|${key(sd.slip.year, sd.slip.month)}`));
    for (const s of summary) {
      const name = s.userName || displayUserName;
      if (hasSlip.has(`${name}|${liveKey}`)) continue;
      const sal = s.calc?.salary;
      const present = (Number(s.present) || 0) + (Number(s.late) || 0);
      const paid = sal?.paidLeave ?? 2;
      rows.push({
        userName: name, isMain: s.isMainProfile !== false, live: true, calc: s.calc,
        salary: sal?.netSalary, paidLeave: paid,
        earnDays: `30 - ${sal?.unpaidLeave ?? 0}=${30 - (sal?.unpaidLeave ?? 0)}`,
        absents: sal?.unpaidLeave ?? s.absent ?? 0, absentsRs: sal?.leaveCutRs,
        lateMin: s.calc?.lateTotalMin ?? 0, lateComing: s.late ?? "",
        cuttingMin: sal ? `(${s.calc.lateTotalMin} - ${sal.relaxationMin}) + ${sal.lateWithoutInformMin || ""} = ${Math.max(0, sal.cuttingMin)}` : "-",
        minRs: sal?.perMinute, perDay: sal?.perDay, loan: null, penalty: null,
        vas: sal?.commission?.vas ?? 0, bonus5: sal?.commission?.bonus5 ?? 0, alibaba: sal?.commission?.alibaba ?? 0,
        project: sal?.commission?.project ?? 0, ppp: sal?.commission?.ppp ?? 0, posting: sal?.commission?.posting ?? 0,
        otRs: null, totalCutting: sal?.totalCutting, totalSalary: sal?.salaryAfterCutting,
        monthYear: `${ref.getMonth() + 1} / ${ref.getFullYear()}`, sortKey: liveKey,
      });
    }
    return rows.sort((a, b) => b.sortKey - a.sortKey || (a.isMain === b.isMain ? 0 : a.isMain ? -1 : 1));
  }, [salaryData, summary, displayUserName, startDate, endDate]);


  return (
    <div className="p-4 bg-[#f8fafc] min-h-screen font-sans dark:bg-zinc-950">
      <div className="flex justify-between items-center mb-4">
        <h1 className="text-[16px] font-bold text-slate-600 uppercase px-1 tracking-tight dark:text-zinc-300">ATTENDANCE REPORT</h1>
        
        {/* Employee picker removed: every role, managers included, sees only their own attendance here. */}
        {false && isManager && (
          <div className="w-64">
            <RoleGroupedUserSelect
              grouped={false}
              users={usersData.filter(u => u.id !== user?.userId)}
              value={selectedUserId || SELF_ATTENDANCE_VALUE}
              onChange={(v) => setSelectedUserId(v === SELF_ATTENDANCE_VALUE ? "" : v)}
              extraOptions={[{ value: SELF_ATTENDANCE_VALUE, label: "My Attendance" }]}
              placeholder="Select Employee"
              className="h-[38px] bg-white border-slate-200 dark:bg-zinc-900 dark:border-zinc-800"
            />
          </div>
        )}
      </div>

      {/* Check-In / Check-Out Card */}
      <div className="bg-white p-5 rounded-[4px] shadow-sm border border-slate-100 mb-4 flex items-center justify-between gap-4 dark:bg-zinc-900 dark:border-zinc-800">
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold text-slate-600 dark:text-zinc-300">Today, {format(new Date(), 'dd MMM yyyy')}</p>
          {!selfCheckInEnabled ? (
            <p className="text-[12px] text-slate-500 mt-1 dark:text-zinc-400 max-w-xl">
              {attendanceSettings?.message ||
                "Attendance is recorded from the office system. Self check-in is currently disabled."}
            </p>
          ) : isLoadingToday ? (
            <p className="text-[12px] text-slate-400 mt-1">Loading status...</p>
          ) : todayRecord?.timeIn && todayRecord?.timeOut ? (
            <p className="text-[12px] text-slate-500 mt-1 dark:text-zinc-400">
              Checked in at {format(new Date(todayRecord.timeIn), 'hh:mm a')} &middot; Checked out at {format(new Date(todayRecord.timeOut), 'hh:mm a')}
            </p>
          ) : todayRecord?.timeIn ? (
            <p className="text-[12px] text-slate-500 mt-1 dark:text-zinc-400">
              Checked in at {format(new Date(todayRecord.timeIn), 'hh:mm a')} &middot; not checked out yet
            </p>
          ) : (
            <p className="text-[12px] text-slate-500 mt-1 dark:text-zinc-400">You haven't checked in today.</p>
          )}
          {upcomingHolidays.map((h) => {
            const dayLabel = (iso: string) => format(new Date(`${iso}T00:00:00`), "EEE, dd MMM");
            const when = h.startDate === h.endDate ? dayLabel(h.startDate) : `${dayLabel(h.startDate)} – ${dayLabel(h.endDate)}`;
            const countdown = h.daysLeft <= 0 ? "Today" : h.daysLeft === 1 ? "Tomorrow" : `In ${h.daysLeft} days`;
            return (
              <div key={`${h.name}-${h.startDate}`}
                className="mt-3 flex items-center gap-3 rounded-md border border-emerald-200 bg-gradient-to-r from-emerald-50 via-teal-50 to-white px-3 py-2.5 dark:border-emerald-900 dark:from-emerald-950/60 dark:via-teal-950/40 dark:to-zinc-900">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white shadow-sm">
                  <PartyPopper className="h-[18px] w-[18px]" aria-hidden />
                </span>
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
                    {h.daysLeft <= 0 ? "Public holiday today" : "Upcoming public holiday"}
                  </p>
                  <p className="text-[13px] font-semibold text-slate-800 dark:text-zinc-100">{h.name}</p>
                  <p className="text-[12px] text-slate-500 dark:text-zinc-400">
                    {when}{h.tentative && " · date depends on moon sighting"}
                  </p>
                </div>
                <span className="ml-auto shrink-0 rounded-full bg-emerald-600 px-3 py-1 text-[11px] font-bold text-white">{countdown}</span>
              </div>
            );
          })}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {!selfCheckInEnabled ? (
            <span className="text-[12px] font-semibold text-slate-500 bg-slate-100 dark:bg-zinc-800 px-4 py-2 rounded-[4px] border border-slate-200 dark:border-zinc-700">
              Office attendance (read-only)
            </span>
          ) : todayRecord?.timeIn && todayRecord?.timeOut ? (
            <span className="flex items-center gap-1.5 text-[13px] font-bold text-[#059669]">
              <CheckCircle2 className="h-4 w-4" /> Day complete
            </span>
          ) : todayRecord?.timeIn ? (
            <button
              className="bg-amber-500 hover:bg-amber-600 text-white text-[13px] font-bold px-6 py-2 rounded-[4px] shadow-sm transition-colors h-[38px] flex items-center gap-2 disabled:opacity-60"
              disabled={checkOutMutation.isPending}
              onClick={() => checkOutMutation.mutate()}
            >
              {checkOutMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />}
              Check Out
            </button>
          ) : (
            <button
              className="bg-[#059669] hover:bg-[#047857] text-white text-[13px] font-bold px-6 py-2 rounded-[4px] shadow-sm transition-colors h-[38px] flex items-center gap-2 disabled:opacity-60"
              disabled={checkInMutation.isPending || isLoadingToday}
              onClick={() => checkInMutation.mutate()}
            >
              {checkInMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogIn className="h-4 w-4" />}
              Check In
            </button>
          )}
        </div>
      </div>

      {/* Date Filters Card */}
      <div className="bg-white p-5 rounded-[4px] shadow-sm border border-slate-100 mb-4 flex flex-col md:flex-row gap-4 md:items-end dark:bg-zinc-900 dark:border-zinc-800">
        <div className="flex-1">
          <label className="text-[13px] font-semibold text-slate-600 mb-1.5 block dark:text-zinc-300">Start Date</label>
          <Popover>
            <PopoverTrigger asChild>
              <div className="flex w-full items-center border border-slate-200 rounded-[4px] overflow-hidden hover:border-[#059669] transition-colors bg-white cursor-pointer h-[38px] dark:bg-zinc-900 dark:border-zinc-800">
                <span className={`flex-1 px-3 text-[13px] outline-none truncate select-none leading-none pt-1 ${startDate ? 'text-slate-800 dark:text-slate-200' : 'text-slate-400'}`}>
                  {startDate ? format(startDate, 'dd MMM, yyyy') : 'dd M, yyyy'}
                </span>
                <div className="px-3 border-l border-slate-200 text-slate-400 bg-[#f8fafc] h-full flex items-center justify-center dark:bg-zinc-900 dark:border-zinc-800">
                  <CalendarIcon className="h-4 w-4 shrink-0" />
                </div>
              </div>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="start">
              <Calendar mode="single" selected={startDate} onSelect={setStartDate} initialFocus />
            </PopoverContent>
          </Popover>
        </div>
        <div className="flex-1">
          <label className="text-[13px] font-semibold text-slate-600 mb-1.5 block dark:text-zinc-300">End Date</label>
          <Popover>
            <PopoverTrigger asChild>
              <div className="flex w-full items-center border border-slate-200 rounded-[4px] overflow-hidden hover:border-[#059669] transition-colors bg-white cursor-pointer h-[38px] dark:bg-zinc-900 dark:border-zinc-800">
                <span className={`flex-1 px-3 text-[13px] outline-none truncate select-none leading-none pt-1 ${endDate ? 'text-slate-800 dark:text-slate-200' : 'text-slate-400'}`}>
                  {endDate ? format(endDate, 'dd MMM, yyyy') : 'dd M, yyyy'}
                </span>
                <div className="px-3 border-l border-slate-200 text-slate-400 bg-[#f8fafc] h-full flex items-center justify-center dark:bg-zinc-900 dark:border-zinc-800">
                  <CalendarIcon className="h-4 w-4 shrink-0" />
                </div>
              </div>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="start">
              <Calendar mode="single" selected={endDate} onSelect={setEndDate} initialFocus />
            </PopoverContent>
          </Popover>
        </div>
        <div>
          <button
            className="bg-[#059669] hover:bg-[#047857] text-white text-[14px] font-bold px-8 py-2 rounded-[4px] shadow-sm transition-colors h-[38px] flex items-center gap-2"
            onClick={() => {
              setDailyPage(1);
              refetchAttendance();
              refetchSummary();
              refetchSalary();
            }}
          >
            <Search className="h-4 w-4" /> Search
          </button>
        </div>
      </div>

      {/* Main Tabs Card */}
      <div className="bg-white rounded-[4px] shadow-sm border border-slate-100 p-5 dark:bg-zinc-900 dark:border-zinc-800">
        {/* Custom Tab Bar */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-6 text-center border-b border-slate-50 pb-4 dark:border-zinc-800">
          <div
            onClick={() => setActiveTab('daily')}
            className={`py-2 px-2 rounded-[4px] cursor-pointer text-[13px] font-bold transition-colors ${activeTab === 'daily' ? 'bg-[#059669] text-white shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:bg-zinc-900'}`}
          >
            Daily Details
          </div>
          <div
            onClick={() => setActiveTab('monthly')}
            className={`py-2 px-2 rounded-[4px] cursor-pointer text-[13px] font-bold transition-colors ${activeTab === 'monthly' ? 'bg-[#059669] text-white shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:bg-zinc-900'}`}
          >
            Monthly Details
          </div>
          <div
            onClick={() => setActiveTab('salary')}
            className={`py-2 px-2 rounded-[4px] cursor-pointer text-[13px] font-bold transition-colors ${activeTab === 'salary' ? 'bg-[#059669] text-white shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:bg-zinc-900'}`}
          >
            Salary Detail
          </div>
          <div
            onClick={() => setActiveTab('annual')}
            className={`py-2 px-2 rounded-[4px] cursor-pointer text-[13px] font-bold transition-colors ${activeTab === 'annual' ? 'bg-[#059669] text-white shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:bg-zinc-900'}`}
          >
            Annual Leaves
          </div>
        </div>

        {/* Tab Content: Daily Details */}
        {activeTab === 'daily' && (
          <div className="space-y-4">
            <div className="flex justify-between items-end mb-2 px-1">
              <div>
                <label className="text-xs text-slate-500 block mb-1 dark:text-zinc-400">Show</label>
                <div className="flex items-center gap-2">
                  <Select
                    value={String(dailyPageSize)}
                    onValueChange={(v) => {
                      setDailyPageSize(Number(v));
                      setDailyPage(1);
                    }}
                  >
                    <SelectTrigger className="w-[70px] h-8 text-xs border-slate-200 dark:border-zinc-800">
                      <SelectValue placeholder="25" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="10">10</SelectItem>
                      <SelectItem value="25">25</SelectItem>
                      <SelectItem value="50">50</SelectItem>
                    </SelectContent>
                  </Select>
                  <span className="text-xs text-slate-500 block dark:text-zinc-400">entries</span>
                </div>
              </div>
              <div>
                <label className="text-xs text-slate-500 block text-right mb-1 dark:text-zinc-400">Search:</label>
                <input type="text" className="h-8 border border-slate-200 rounded-[4px] px-2 w-[180px] text-xs focus:outline-none focus:border-[#059669] bg-transparent dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100" />
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[1000px]">
                <thead>
                  <tr className="border-b border-slate-100 bg-white dark:bg-zinc-900 dark:border-zinc-800">
                    <th className="py-4 px-4 text-[13px] font-bold text-[#1e3a5f] dark:text-zinc-100">Time In</th>
                    <th className="py-4 px-4 text-[13px] font-bold text-[#1e3a5f] dark:text-zinc-100">Time Out</th>
                    <th className="py-4 px-4 text-[13px] font-bold text-[#1e3a5f] dark:text-zinc-100">Late - Absent</th>
                    <th className="py-4 px-4 text-[13px] font-bold text-[#1e3a5f] dark:text-zinc-100">Date</th>
                  </tr>
                </thead>
                <tbody>
                  {isLoadingAttendance ? (
                    <tr><td colSpan={4} className="py-10 text-center"><Loader2 className="h-6 w-6 animate-spin mx-auto text-slate-300" /></td></tr>
                  ) : isErrorAttendance ? (
                    <tr><td colSpan={4} className="py-10 text-center text-red-500">{(errorAttendance as Error)?.message || "Failed to load attendance records."}</td></tr>
                  ) : records.length === 0 ? (
                    <tr><td colSpan={4} className="py-10 text-center text-slate-400">No records found.</td></tr>
                  ) : (
                    records.map((r: any, idx: number) => (
                      <tr key={r.id || idx} className="border-b border-slate-50 hover:bg-slate-50/50 transition-colors bg-white dark:bg-zinc-900 dark:border-zinc-800">
                        <td className="py-4 px-4 text-[13px] text-slate-500 dark:text-zinc-400">
                          {r.timeInText ? formatLegacyClock(r.timeInText) : (r.timeIn ? format(new Date(r.timeIn), "hh:mm a") : "-")}
                        </td>
                        <td className="py-4 px-4 text-[13px] text-slate-500 dark:text-zinc-400">
                          {r.timeOutText ? formatLegacyClock(r.timeOutText) : (r.timeOut ? format(new Date(r.timeOut), "hh:mm a") : "-")}
                        </td>
                        <td className="py-4 px-4 text-[13px] text-slate-500 dark:text-zinc-400">
                          {r.lateAbsentLabel && r.lateAbsentLabel !== "True"
                            ? r.lateAbsentLabel
                            : (r.status || "Absent")}
                          {r.isLate && r.lateMinutes ? ` (${r.lateMinutes}m)` : ""}
                        </td>
                        <td className="py-4 px-4 text-[13px] text-slate-500 dark:text-zinc-400">{formatRecordDate(r)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-1 pt-2 border-t border-slate-100 dark:border-zinc-800">
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Showing{" "}
                {dailyTotal === 0
                  ? "0"
                  : `${(dailyPage - 1) * dailyPageSize + 1}–${Math.min(dailyPage * dailyPageSize, dailyTotal)}`}{" "}
                of {dailyTotal} legacy records
                {attendanceData?.source === "legacy" ? "" : " (current system)"}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 text-xs"
                  disabled={dailyPage <= 1 || isLoadingAttendance}
                  onClick={() => setDailyPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </Button>
                <span className="text-xs text-slate-600 dark:text-zinc-300 min-w-[80px] text-center">
                  Page {dailyPage} / {Math.max(1, dailyTotalPages)}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 text-xs"
                  disabled={dailyPage >= dailyTotalPages || isLoadingAttendance}
                  onClick={() => setDailyPage((p) => p + 1)}
                >
                  Next
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Tab Content: Monthly Details — old DRM layout: one row per person per salary month
            (saved salary slip), plus this month's live figures until its slip is made. */}
        {activeTab === 'monthly' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[1600px]">
              <thead>
                <tr className="border-b border-slate-100 bg-white dark:bg-zinc-900 dark:border-zinc-800">
                  {["User Name", "Salary", "Paid Leave", "Earn Days", "Absents", "Absents RS", "Late Min", "Late Coming", "Cutting Min", "Min RS", "Per Day", "Loan", "Penalty", "VAS", "5% Bonus", "AB Bonus", "Project Bonus", "PPP Bonus", "PP Bonus", "OT RS", "Total Cutting", "Total Salary", "Month / Year"].map((h) => (
                    <th key={h} className="py-3 px-2 text-[12px] font-bold text-[#1e3a5f] dark:text-zinc-100 whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(isLoadingSummary || isLoadingSalary) ? (
                  <TableRowsSkeleton rows={4} cols={23} />
                ) : (isErrorSummary && isErrorSalary) ? (
                  <tr><td colSpan={23} className="py-10 text-center text-red-500">{(errorSummary as Error)?.message || "Failed to load summary."}</td></tr>
                ) : monthlyRows.length === 0 ? (
                  <tr><td colSpan={23} className="py-10 text-center text-slate-400">No records found.</td></tr>
                ) : (
                  monthlyRows.map((r: any, idx: number) => (
                    <Fragment key={idx}>
                      <tr title={r.live ? calcText(r.calc) : undefined} className={`border-b border-slate-50 hover:bg-slate-50/50 dark:hover:bg-zinc-800 transition-colors dark:border-zinc-800 ${r.isMain ? "bg-slate-50/40 dark:bg-zinc-900" : ""}`}>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">
                          <span className={r.isMain ? "font-bold" : ""}>{r.userName}</span>
                        </td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top"><span className={HIDE}>{num(r.salary)}</span></td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{r.paidLeave ?? "-"}</td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top whitespace-nowrap">{r.earnDays}</td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{r.absents ?? "-"}</td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top"><span className={HIDE}>{num(r.absentsRs)}</span></td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{r.lateMin ?? "-"}</td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{r.lateComing ?? ""}</td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top whitespace-nowrap">{r.cuttingMin}</td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top"><span className={HIDE}>{num(r.minRs)}</span></td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top"><span className={HIDE}>{num(r.perDay)}</span></td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(r.loan)}</td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(r.penalty)}</td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(r.vas)}</td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(r.bonus5)}</td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(r.alibaba)}</td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(r.project)}</td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(r.ppp)}</td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(r.posting)}</td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(r.otRs)}</td>
                        <td className="py-3 px-2 text-[12px] font-semibold text-red-600 align-top">{num(r.totalCutting)}</td>
                        <td className="py-3 px-2 text-[12px] font-bold text-[#1e3a5f] dark:text-zinc-100 align-top"><span className={HIDE}>{num(r.totalSalary)}</span></td>
                        <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top whitespace-nowrap">{r.monthYear}</td>
                      </tr>
                    </Fragment>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Tab Content: Salary Detail — old DRM columns from the saved salary slip */}
        {activeTab === 'salary' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[1300px]">
              <thead>
                <tr className="border-b border-slate-100 bg-white dark:bg-zinc-900 dark:border-zinc-800">
                  {["#", "User Name", "Date", "Gross Salary", "VAS", "5% Bonus", "AB Bonus", "Project Bonus", "PPP Bonus", "PP Bonus", "OT RS", "Reward", "Total Cutting", "Total Salary", "Status"].map((h) => (
                    <th key={h} className="py-3 px-2 text-[12px] font-bold text-[#1e3a5f] dark:text-zinc-100 whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {isLoadingSalary ? (
                  <TableRowsSkeleton rows={4} cols={15} />
                ) : isErrorSalary ? (
                  <tr><td colSpan={15} className="py-10 text-center text-red-500">{(errorSalary as Error)?.message || "Failed to load salary details."}</td></tr>
                ) : salaryDetails.length === 0 ? (
                  <tr><td colSpan={15} className="py-10 text-center text-slate-400">No records found.</td></tr>
                ) : (
                  salaryDetails.map((sd: any, idx: number) => {
                    const sl = sd.slip || {};
                    return (
                    <tr key={idx} className="border-b border-slate-50 hover:bg-slate-50/50 transition-colors bg-white dark:bg-zinc-900 dark:border-zinc-800">
                      <td className="py-3 px-2 text-[12px] font-semibold text-[#1e3a5f] dark:text-zinc-100">{sd.slipId || "-"}</td>
                      <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">
                        {sd.userName || displayUserName}
                        {sd.isMainProfile === false && (
                          <span className="ml-1 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold text-sky-700 dark:bg-sky-950 dark:text-sky-300">Child profile</span>
                        )}
                      </td>
                      <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 whitespace-nowrap" >
                        {sl.month ? `${String(sl.month).padStart(2, "0")}-${sl.year}` : (sd.salaryMonth || sd.periodLabel || "-")}
                        {sd.periodLabel && <span className="block text-[10px] text-slate-400">Slip {sd.periodLabel}</span>}
                      </td>
                      <td className="py-3 px-2 text-[12px] font-bold text-[#1e3a5f] dark:text-zinc-100"><span className={HIDE}>{num(sd.grossSalary)}</span></td>
                      <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(sl.vas)}</td>
                      <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(sl.bonus5)}</td>
                      <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(sl.alibaba)}</td>
                      <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(sl.project)}</td>
                      <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(sl.ppp)}</td>
                      <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(sl.posting)}</td>
                      <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(sl.overtimeRs)}</td>
                      <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(sl.reward)}</td>
                      <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{num(sd.totalCutting)}</td>
                      <td className="py-3 px-2 text-[12px] font-bold text-[#1e3a5f] dark:text-zinc-100"><span className={HIDE}>{num(sd.totalSalary)}</span></td>
                      <td className="py-3 px-2 text-left">
                        {sd.paymentStatus === "paid" || (sd.slipId && paymentStatuses[sd.slipId]) ? (
                          <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#059669]">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Pay Received
                          </span>
                        ) : sd.slipId && sd.canMark ? (
                          <button
                            onClick={() => markReceived.mutate(sd.slipId)}
                            disabled={markReceived.isPending}
                            className="px-3 py-1.5 rounded-[4px] text-[11px] font-bold text-white transition-colors cursor-pointer border-none shadow-sm bg-amber-500 hover:bg-amber-600 disabled:opacity-60"
                          >
                            Mark Received
                          </button>
                        ) : (
                          <span className="text-[12px] font-semibold text-amber-600">Not received</span>
                        )}
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Tab Content: Annual Leaves — 24 leaves per year from the joining anniversary */}
        {activeTab === 'annual' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[800px]">
              <thead>
                <tr className="border-b border-slate-100 bg-white dark:bg-zinc-900 dark:border-zinc-800">
                  {["User Name", "Joining Date", "Current Annual Cycle", "Allowed Leaves", "Consumed Leaves", "Balanced Leaves"].map((h) => (
                    <th key={h} className="py-3 px-2 text-[12px] font-bold text-[#1e3a5f] dark:text-zinc-100 whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {isLoadingAnnual ? (
                  <TableRowsSkeleton rows={1} cols={6} />
                ) : errorAnnual || annualData?.success === false ? (
                  <tr><td colSpan={6} className="py-10 text-center text-red-500">{annualData?.message || (errorAnnual as Error)?.message?.replace(/^\d+:\s*/, "") || "Failed to load annual leaves."}</td></tr>
                ) : !(annualData?.data ?? []).length ? (
                  <tr><td colSpan={6} className="py-10 text-center text-slate-400">No records found.</td></tr>
                ) : (
                  (annualData.data as any[]).map((a: any) => (
                    <tr key={a.id} className="border-b border-slate-50 dark:border-zinc-800">
                      <td className="py-3 px-2 text-[12px] font-bold text-[#1e3a5f] dark:text-zinc-100">{a.name}</td>
                      <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{a.joinDate ? a.joinDate.split("-").reverse().join("-") : "N/A"}</td>
                      <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{String(a.currentAnnualCycle || "").replace(/(\d{4})-(\d{2})-(\d{2})/g, "$3-$2-$1")}</td>
                      <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">{a.allowedLeaves}</td>
                      <td className="py-3 px-2 text-[12px] text-[#1e3a5f] dark:text-zinc-100 align-top">
                        <span className={`inline-block min-w-[28px] rounded-full px-2 py-0.5 text-center text-[11px] font-bold ${a.consumedLeaves >= 24 ? "bg-red-600 text-white" : a.consumedLeaves >= 10 ? "bg-amber-400 text-slate-900" : "bg-emerald-600 text-white"}`}>{a.consumedLeaves}</span>
                      </td>
                      <td className="py-3 px-2 text-[12px] font-bold text-[#1e3a5f] dark:text-zinc-100">{a.balancedLeaves}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            <p className="mt-2 text-[11px] text-slate-400">24 leaves per year, counted from the joining date anniversary; absent days count, at most 2 per month.</p>
          </div>
        )}

      </div>
    </div>
  );
}
