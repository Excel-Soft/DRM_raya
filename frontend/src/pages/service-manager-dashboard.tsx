import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Users, Tag, Target, ArrowRightLeft, ChevronRight, ChevronLeft, Briefcase } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, ResponsiveContainer, Tooltip } from "recharts";
import { PromotionBannerWidget } from "@/components/promotion-banner-widget";
import { apiRequest } from "@/lib/queryClient";
import { toast } from "@/hooks/use-toast";
import { TableRowsSkeleton } from "@/components/skeletons";
import { ServiceFollowupDetails } from "@/components/service-followup-details";
import { TablePager, usePagedRows } from "@/components/table-pager";
import CheckDuplicationPage from "@/pages/CheckDuplicationPage";
import ServicePrivatePool from "@/pages/service-private-pool";
import ServicePoolDashboard from "@/pages/service-pool-dashboard";
import ServiceLeaveApplication from "@/pages/service-leave-application";
import ServiceLoanApplication from "@/pages/service-loan-application";
import ServiceBvChecking from "@/pages/service-bv-checking";
import ServiceOvertime from "@/pages/service-overtime";
import ServiceGradeList from "@/pages/service-grade-list";
import ServiceAddPenalty from "@/pages/service-add-penalty";
import ServiceCommissionVerifications from "@/pages/service-commission-verifications";


// Team meetings are shown on Pakistan time regardless of the viewer's device timezone.
const PK_TZ = "Asia/Karachi";
const pkTimeFormatter = new Intl.DateTimeFormat("en-GB", { timeZone: PK_TZ, hour: "2-digit", minute: "2-digit", hour12: true });
const pkDateFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: PK_TZ });

function formatPkTime(value: string | Date | null | undefined): string {
    if (!value) return "-";
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? "-" : pkTimeFormatter.format(d).toUpperCase();
}

function formatElapsed(fromIso: string | Date, nowMs: number): string {
    const secs = Math.max(0, Math.floor((nowMs - new Date(fromIso).getTime()) / 1000));
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

function formatMinutes(totalMinutes: number): string {
    if (!totalMinutes) return "0m";
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export default function ServiceManagerDashboard() {
    const [teamWorkStartDate, setTeamWorkStartDate] = useState("");
    const [teamWorkEndDate, setTeamWorkEndDate] = useState("");
    const [appliedTeamWorkStartDate, setAppliedTeamWorkStartDate] = useState("");
    const [appliedTeamWorkEndDate, setAppliedTeamWorkEndDate] = useState("");
    const [activeView, setActiveView] = useState("dashboard");
    const [kpiPeriod, setKpiPeriod] = useState("OverAll"); // old DRM default = all-time
    // "team" = people under me; "dept" = my manager's team (the old DRM screen's view).
    const [kpiScope, setKpiScope] = useState<"team" | "dept">("team");
    const [activityPeriod, setActivityPeriod] = useState("TD");

    const queryClient = useQueryClient();
    // Pakistan calendar day (yyyy-MM-dd) for the Daily Team Meeting card.
    const todayStr = pkDateFormatter.format(new Date());
    const [nowMs, setNowMs] = useState(() => Date.now());

    const { data: summaryRes, isLoading: loadingSummary } = useQuery<any>({
        queryKey: [`/api/service/manager/stats?period=${kpiPeriod}&scope=${kpiScope}`],
    });

    const { data: activitiesRes, isLoading: loadingActivities } = useQuery<any>({
        queryKey: [`/api/service/manager/activities?period=${activityPeriod}`],
    });

    const { data: trendRes, isLoading: loadingTrend } = useQuery<any>({
        queryKey: ["/api/service/manager/current-month-graph"],
    });

    const { data: teamQueueRes } = useQuery<any>({
        queryKey: ["/api/service/manager/queue-performance"],
    });

    const teamWorkQueryUrl = appliedTeamWorkStartDate && appliedTeamWorkEndDate
        ? `/api/service/manager/team-work-performance?start=${appliedTeamWorkStartDate}&end=${appliedTeamWorkEndDate}`
        : "/api/service/manager/team-work-performance";

    const handleTeamWorkGo = () => {
        setAppliedTeamWorkStartDate(teamWorkStartDate);
        setAppliedTeamWorkEndDate(teamWorkEndDate);
    };

    const handleTeamWorkReset = () => {
        setTeamWorkStartDate("");
        setTeamWorkEndDate("");
        setAppliedTeamWorkStartDate("");
        setAppliedTeamWorkEndDate("");
    };

    const { data: teamWorkRes } = useQuery<any>({
        queryKey: [teamWorkQueryUrl],
    });

    const { data: meetingsRes, isLoading: loadingMeetings } = useQuery<any>({
        queryKey: [`/api/dashboard/daily-team-meeting?date=${todayStr}`],
        refetchInterval: 30_000,
    });

    const { data: activeMeetingsRes } = useQuery<any>({
        queryKey: ["/api/dashboard/team-meetings/active"],
        refetchInterval: 30_000,
    });

    const { data: teamUsersRes } = useQuery<any>({
        queryKey: ["/api/users?assigned=true"],
    });

    const summary = summaryRes || {};
    // Old-DRM card format: count(amount)$
    const card = (key: string) => {
        const c = summary.cards?.[key];
        return c ? `${c.count || 0}(${Math.round(c.amount || 0)})$` : "0(0)$";
    };
    const teamPerformance = [
        { title: "Total Revenue", value: card("totalRevenue"), icon: Users },
        { title: "New", value: card("new"), icon: ArrowRightLeft },
        { title: "Renew", value: card("renew"), icon: Tag },
        { title: "Expire", value: card("expire"), icon: Target },
        { title: "Vm", value: card("vm"), icon: Briefcase },
        { title: "Kwa", value: card("kwa"), icon: ArrowRightLeft },
        { title: "Psa", value: card("psa"), icon: Tag },
        { title: "Sponsor Brand", value: card("sponsorBrand"), icon: Target },
    ];

    const activityRows: any[] = Array.isArray(activitiesRes?.rows) ? activitiesRes.rows : [];
    const activityColumns: { method: string; target: number }[] = Array.isArray(activitiesRes?.columns) ? activitiesRes.columns : [];

    const teamQueue = Array.isArray(teamQueueRes) ? teamQueueRes : [];

    const chartData: { name: string; amount: number; count: number }[] = Array.isArray(trendRes) ? trendRes : [];

    const quickEntries = [
        "Duplication Check", "Private Pool", "Services Pool", "Leave Application",
        "Loan Application", "BV Checking", "Over Time", "Grade List", "Add Penalty", "Commission Verifications"
    ];

    const teamWorkPerformance = Array.isArray(teamWorkRes) ? teamWorkRes : [];

    const meetingItems: any[] = meetingsRes?.data?.items || [];
    const activeMeetingsMap: Record<string, { startTime: string }> = activeMeetingsRes?.data || {};
    const teamUsers: any[] = Array.isArray(teamUsersRes) ? teamUsersRes : (teamUsersRes?.users || []);
    // Items come newest-first; keep the latest meeting per person.
    const meetingByUserId = new Map<string, any>();
    for (const m of meetingItems) if (!meetingByUserId.has(m.userId)) meetingByUserId.set(m.userId, m);
    const hasLiveMeeting = Object.keys(activeMeetingsMap).length > 0 || meetingItems.some((m) => m.isActive);

    // Tick every second while a meeting is running so its timer is live.
    useEffect(() => {
        if (!hasLiveMeeting) return;
        setNowMs(Date.now());
        const id = window.setInterval(() => setNowMs(Date.now()), 1000);
        return () => window.clearInterval(id);
    }, [hasLiveMeeting]);

    const refreshMeetings = () => {
        queryClient.invalidateQueries({ queryKey: ["/api/dashboard/team-meetings/active"] });
        queryClient.invalidateQueries({ queryKey: [`/api/dashboard/daily-team-meeting?date=${todayStr}`] });
    };

    const startMeetingMutation = useMutation({
        mutationFn: async (userId: string) => {
            const res = await apiRequest("POST", `/api/dashboard/team-meetings/${userId}/start`);
            return res.json();
        },
        onSuccess: refreshMeetings,
        onError: (err: any) => {
            refreshMeetings();
            toast({ title: "Could not start meeting", description: err?.message, variant: "destructive" });
        },
    });

    const endMeetingMutation = useMutation({
        mutationFn: async (userId: string) => {
            const res = await apiRequest("POST", `/api/dashboard/team-meetings/${userId}/end`);
            return res.json();
        },
        onSuccess: () => {
            refreshMeetings();
            toast({ title: "Meeting ended" });
        },
        onError: (err: any) => {
            refreshMeetings();
            toast({ title: "Could not end meeting", description: err?.message, variant: "destructive" });
        },
    });

    const meetingRows = teamUsers.length > 0
        ? teamUsers.map((u: any) => ({ user: u, meeting: meetingByUserId.get(u.id) }))
        : meetingItems.map((m) => ({ user: { id: m.userId, fullName: m.userName, name: m.userName }, meeting: m }));

    // Client-side pagination for the team tables.
    const activityPager = usePagedRows(activityRows, 10);
    const queuePager = usePagedRows(teamQueue, 10);
    const meetingPager = usePagedRows(meetingRows, 10);

    if (activeView === "duplication") {
        return (
            <div className="bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950 font-sans">
                <div className="pt-6 px-6 pb-2">
                    <button onClick={() => setActiveView("dashboard")} className="text-slate-400 hover:bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 flex items-center gap-1 text-[13px] font-bold transition-colors">
                        <ChevronLeft className="h-4 w-4" /> Back to Dashboard
                    </button>
                </div>
                <div className="-mt-4">
                    <CheckDuplicationPage />
                </div>
            </div>
        );
    }

    if (activeView === "private-pool") {
        return (
            <div className="bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950 font-sans">
                <div className="pt-6 px-6 pb-2">
                    <button onClick={() => setActiveView("dashboard")} className="text-slate-400 hover:bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 flex items-center gap-1 text-[13px] font-bold transition-colors">
                        <ChevronLeft className="h-4 w-4" /> Back to Dashboard
                    </button>
                </div>
                <div className="-mt-4">
                    <ServicePrivatePool />
                </div>
            </div>
        );
    }

    if (activeView === "service-pool") {
        return (
            <div className="bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950 font-sans">
                <div className="pt-6 px-6 pb-2">
                    <button onClick={() => setActiveView("dashboard")} className="text-slate-400 hover:bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 flex items-center gap-1 text-[13px] font-bold transition-colors">
                        <ChevronLeft className="h-4 w-4" /> Back to Dashboard
                    </button>
                </div>
                <div className="-mt-4">
                    <ServicePoolDashboard />
                </div>
            </div>
        );
    }

    if (activeView === "leave-application") {
        return (
            <div className="bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950 font-sans">
                <div className="pt-6 px-6 pb-2">
                    <button onClick={() => setActiveView("dashboard")} className="text-slate-400 hover:bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 flex items-center gap-1 text-[13px] font-bold transition-colors">
                        <ChevronLeft className="h-4 w-4" /> Back to Dashboard
                    </button>
                </div>
                <div className="-mt-4">
                    <ServiceLeaveApplication />
                </div>
            </div>
        );
    }

    if (activeView === "loan-application") {
        return (
            <div className="bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950 font-sans">
                <div className="pt-6 px-6 pb-2">
                    <button onClick={() => setActiveView("dashboard")} className="text-slate-400 hover:bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 flex items-center gap-1 text-[13px] font-bold transition-colors">
                        <ChevronLeft className="h-4 w-4" /> Back to Dashboard
                    </button>
                </div>
                <div className="-mt-4">
                    <ServiceLoanApplication />
                </div>
            </div>
        );
    }

    if (activeView === "bv-checking") {
        return (
            <div className="bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950 font-sans">
                <div className="pt-6 px-6 pb-2">
                    <button onClick={() => setActiveView("dashboard")} className="text-slate-400 hover:bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 flex items-center gap-1 text-[13px] font-bold transition-colors">
                        <ChevronLeft className="h-4 w-4" /> Back to Dashboard
                    </button>
                </div>
                <div className="-mt-4">
                    <ServiceBvChecking />
                </div>
            </div>
        );
    }

    if (activeView === "overtime") {
        return (
            <div className="bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950 font-sans">
                <div className="pt-6 px-6 pb-2">
                    <button onClick={() => setActiveView("dashboard")} className="text-slate-400 hover:bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 flex items-center gap-1 text-[13px] font-bold transition-colors">
                        <ChevronLeft className="h-4 w-4" /> Back to Dashboard
                    </button>
                </div>
                <div className="-mt-4">
                    <ServiceOvertime />
                </div>
            </div>
        );
    }

    if (activeView === "grade-list") {
        return (
            <div className="bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950 font-sans">
                <div className="pt-6 px-6 pb-2">
                    <button onClick={() => setActiveView("dashboard")} className="text-slate-400 hover:bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 flex items-center gap-1 text-[13px] font-bold transition-colors">
                        <ChevronLeft className="h-4 w-4" /> Back to Dashboard
                    </button>
                </div>
                <div className="-mt-4">
                    <ServiceGradeList />
                </div>
            </div>
        );
    }

    if (activeView === "add-penalty") {
        return (
            <div className="bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950 font-sans">
                <div className="pt-6 px-6 pb-2">
                    <button onClick={() => setActiveView("dashboard")} className="text-slate-400 hover:bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 flex items-center gap-1 text-[13px] font-bold transition-colors">
                        <ChevronLeft className="h-4 w-4" /> Back to Dashboard
                    </button>
                </div>
                <div className="-mt-4">
                    <ServiceAddPenalty />
                </div>
            </div>
        );
    }

    if (activeView === "commission-verifications") {
        return (
            <div className="bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950 font-sans">
                <div className="pt-6 px-6 pb-2">
                    <button onClick={() => setActiveView("dashboard")} className="text-slate-400 hover:bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 flex items-center gap-1 text-[13px] font-bold transition-colors">
                        <ChevronLeft className="h-4 w-4" /> Back to Dashboard
                    </button>
                </div>
                <div className="-mt-4">
                    <ServiceCommissionVerifications />
                </div>
            </div>
        );
    }

    return (
        <div className="p-4 bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950 min-h-screen font-sans">
            <div className="mb-6 px-2">
                <h2 className="text-[18px] font-bold text-transparent bg-clip-text bg-gradient-to-r from-slate-800 to-slate-500 uppercase tracking-tight">
                    DASHBOARD <span className="bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500">/ SERVICE DEPARTMENT</span>
                </h2>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 mb-6">
                {/* Left Column (Activities, Queue, Performance widgets) */}
                <div className="xl:col-span-2 space-y-6">
                    {/* Team Performance */}
                    <div className="bg-white backdrop-blur-xl rounded-2xl border border-white/60 shadow-[0_4px_24px_rgba(0,0,0,0.03)] relative overflow-hidden p-6 dark:bg-zinc-900">
                        <div className="flex justify-between items-center mb-6">
                            <h3 className="text-[15px] font-bold text-[#475569] dark:text-zinc-400">Team Performance</h3>
                            <div className="flex items-center gap-2">
                            <div className="flex rounded-md border border-slate-200 p-0.5 dark:border-zinc-800" data-testid="kpi-scope">
                                {([["team", "My Team"], ["dept", "Department"]] as const).map(([value, label]) => (
                                    <button
                                        key={value}
                                        type="button"
                                        onClick={() => setKpiScope(value)}
                                        className={`h-7 px-3 rounded text-[12px] font-semibold transition-colors ${kpiScope === value ? "bg-[#059669] text-white" : "text-slate-500 hover:text-slate-800 dark:text-zinc-400 dark:hover:text-zinc-200"}`}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>
                            <Select value={kpiPeriod} onValueChange={setKpiPeriod}>
                                <SelectTrigger className="w-24 h-8 text-[13px] border-slate-200 dark:border-zinc-800">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="TD">TD</SelectItem>
                                    <SelectItem value="WC">WC</SelectItem>
                                    <SelectItem value="MC">MC</SelectItem>
                                    <SelectItem value="QC">QC</SelectItem>
                                    <SelectItem value="YC">YC</SelectItem>
                                    <SelectItem value="OverAll">OverAll</SelectItem>
                                </SelectContent>
                            </Select>
                            </div>
                        </div>
                        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                            {teamPerformance.map((stat, i) => (
                                <div key={i} className="bg-white border border-slate-100 p-4 rounded-md flex justify-between items-center shadow-sm dark:bg-zinc-900 dark:border-zinc-800">
                                    <div>
                                        <p className="text-[12px] text-slate-500 font-semibold mb-1 dark:text-zinc-400">{stat.title}</p>
                                        <p className="text-[18px] font-bold text-transparent bg-clip-text bg-gradient-to-r from-slate-800 to-slate-500">{stat.value}</p>
                                    </div>
                                    <div className="h-10 w-10 rounded-full bg-[#059669] flex items-center justify-center text-white shrink-0">
                                        <stat.icon className="h-5 w-5" />
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* Activities */}
                    <div className="bg-white backdrop-blur-xl rounded-2xl border border-white/60 shadow-[0_4px_24px_rgba(0,0,0,0.03)] relative overflow-hidden p-6 dark:bg-zinc-900">
                        <div className="flex justify-between items-center mb-4">
                            <h3 className="text-[15px] font-bold text-[#475569] dark:text-zinc-400">Activities</h3>
                            <Select value={activityPeriod} onValueChange={setActivityPeriod}>
                                <SelectTrigger className="w-24 h-8 text-[13px] border-slate-200 dark:border-zinc-800">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="TD">TD</SelectItem>
                                    <SelectItem value="WC">WC</SelectItem>
                                    <SelectItem value="MC">MC</SelectItem>
                                    <SelectItem value="QC">QC</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="overflow-x-auto rounded border border-[#059669]/20 dark:border-zinc-800">
                            <Table>
                                <TableHeader className="bg-[#059669]/10">
                                    <TableRow className="border-none hover:bg-transparent">
                                        <TableHead className="text-[11px] font-bold bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 p-2 text-center h-auto whitespace-nowrap">Name</TableHead>
                                        {activityColumns.map((col) => (
                                            <TableHead key={col.method} className="text-[11px] font-bold bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 p-2 text-center h-auto">
                                                {col.method}<br />({col.target})
                                            </TableHead>
                                        ))}
                                        <TableHead className="text-[11px] font-bold bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 p-2 text-center h-auto whitespace-nowrap">Total<br />Time</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {loadingActivities ? (
                                        <TableRowsSkeleton rows={5} cols={Math.max(activityColumns.length, 12) + 2} />
                                    ) : activityRows.length > 0 ? (
                                        activityPager.pageRows.map((row: any) => (
                                            <TableRow key={row.userId} className="hover:bg-slate-50/50 dark:hover:bg-zinc-800 border-slate-100 dark:border-zinc-800">
                                                <TableCell className="p-2 text-[12px] font-semibold text-slate-700 whitespace-nowrap dark:text-zinc-300">{row.name}</TableCell>
                                                {(row.cells || []).map((cell: any) => (
                                                    <TableCell key={cell.method} className="p-2 text-center text-[11px] text-slate-600 tabular-nums whitespace-nowrap dark:text-zinc-300">
                                                        <span className={cell.done > 0 ? "font-semibold text-slate-800 dark:text-zinc-100" : ""}>({cell.done || ""})</span>{" "}
                                                        <span className={cell.pct >= 100 ? "text-emerald-600" : ""}>{cell.pct}%</span>{" "}
                                                        {cell.minutes}
                                                    </TableCell>
                                                ))}
                                                <TableCell className="p-2 text-[11px] text-slate-700 tabular-nums dark:text-zinc-300">
                                                    Talk Time ({row.talkMinutes || ""}) W-H 8({row.workMinutes} M) Spent({row.spentMinutes} M)
                                                </TableCell>
                                            </TableRow>
                                        ))
                                    ) : (
                                        <TableRow className="border-b-0 hover:bg-slate-50/50 dark:hover:bg-zinc-800">
                                            <TableCell colSpan={(activityColumns.length || 12) + 2} className="text-center py-4 text-[13px] text-slate-500 font-medium dark:text-zinc-400">No data available in table</TableCell>
                                        </TableRow>
                                    )}
                                </TableBody>
                            </Table>
                        </div>
                        <TablePager {...activityPager.pagerProps} />
                    </div>

                    {/* Team Queue Sale Performance */}
                    <div className="bg-white backdrop-blur-xl rounded-2xl border border-white/60 shadow-[0_4px_24px_rgba(0,0,0,0.03)] relative overflow-hidden p-6 dark:bg-zinc-900">
                        <div className="flex justify-between items-center mb-4">
                            <h3 className="text-[15px] font-bold text-[#475569] dark:text-zinc-400">Team Queue Sale Performance</h3>
                            <div className="flex items-center gap-2">
                                <Select defaultValue="choose">
                                    <SelectTrigger className="w-28 h-8 text-[13px] border-slate-200 dark:border-zinc-800">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="choose">Choose</SelectItem>
                                    </SelectContent>
                                </Select>
                                <Select defaultValue="month">
                                    <SelectTrigger className="w-24 h-8 text-[13px] border-slate-200 dark:border-zinc-800">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="month">Month</SelectItem>
                                    </SelectContent>
                                </Select>
                            </div>
                        </div>
                        <div className="overflow-x-auto rounded border border-[#059669]/20 dark:border-zinc-800">
                            <Table>
                                <TableHeader className="bg-[#059669]/10">
                                    <TableRow className="border-none hover:bg-transparent">
                                        <TableHead className="text-[12px] font-bold bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 py-3 pl-4">#</TableHead>
                                        <TableHead className="text-[12px] font-bold bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 py-3">Person</TableHead>
                                        <TableHead className="text-[12px] font-bold bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 py-3">Total</TableHead>
                                        <TableHead className="text-[12px] font-bold bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 py-3">Target</TableHead>
                                        <TableHead className="text-[12px] font-bold bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 py-3">Achive</TableHead>
                                        <TableHead className="text-[12px] font-bold bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 py-3">Remain</TableHead>
                                        <TableHead className="text-[12px] font-bold bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 py-3">A-</TableHead>
                                        <TableHead className="text-[12px] font-bold bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 py-3">Prediction</TableHead>
                                        <TableHead className="text-[12px] font-bold bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 py-3">GM</TableHead>
                                        <TableHead className="text-[12px] font-bold bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 py-3">BV</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {teamQueue.length > 0 ? (
                                        queuePager.pageRows.map((row: any, idx: number) => (
                                            <TableRow key={idx} className="hover:bg-slate-50/50 dark:hover:bg-zinc-800 dark:hover:bg-zinc-800 border-slate-100 dark:border-zinc-800">
                                                <TableCell className="text-[12px] text-slate-500 py-2.5 pl-4 dark:text-zinc-400">{queuePager.offset + idx + 1}</TableCell>
                                                <TableCell className="text-[12px] font-semibold text-slate-700 py-2.5 dark:text-zinc-300">{row.user}</TableCell>
                                                <TableCell className="text-[12px] text-slate-600 py-2.5 tabular-nums dark:text-zinc-300">{row.total}</TableCell>
                                                <TableCell className="text-[12px] text-slate-600 py-2.5 tabular-nums dark:text-zinc-300">{row.target}</TableCell>
                                                <TableCell className="text-[12px] text-slate-600 py-2.5 tabular-nums dark:text-zinc-300">{row.achieve}</TableCell>
                                                <TableCell className="text-[12px] text-slate-600 py-2.5 tabular-nums dark:text-zinc-300">{row.remain}</TableCell>
                                                <TableCell className="text-[12px] text-slate-600 py-2.5 tabular-nums dark:text-zinc-300">{row.aMinus}</TableCell>
                                                <TableCell className="text-[12px] text-slate-600 py-2.5 tabular-nums dark:text-zinc-300">{row.prediction}</TableCell>
                                                <TableCell className="text-[12px] text-slate-600 py-2.5 tabular-nums dark:text-zinc-300">{row.gm}</TableCell>
                                                <TableCell className="text-[12px] text-slate-600 py-2.5 tabular-nums dark:text-zinc-300">{row.bv}</TableCell>
                                            </TableRow>
                                        ))
                                    ) : (
                                        <TableRow className="border-b-0 hover:bg-slate-50/50 dark:hover:bg-zinc-800">
                                            <TableCell colSpan={10} className="text-center py-4 text-[13px] text-slate-500 font-medium dark:text-zinc-400">No data available in table</TableCell>
                                        </TableRow>
                                    )}
                                </TableBody>
                            </Table>
                        </div>
                        <TablePager {...queuePager.pagerProps} />
                    </div>
                </div>

                {/* Right Column (Banner, Chart, Meetings, Quick Entries) */}
                <div className="space-y-6">
                    {/* Promotion Baners */}
                    <div className="bg-white backdrop-blur-xl rounded-2xl border border-white/60 shadow-[0_4px_24px_rgba(0,0,0,0.03)] relative overflow-hidden p-6 dark:bg-zinc-900">
                        <h3 className="text-[15px] font-bold text-[#475569] mb-4 dark:text-zinc-400">Promotion Baners</h3>
                        <PromotionBannerWidget />
                    </div>

                    {/* Current Month Achievement */}
                    <div className="bg-white backdrop-blur-xl rounded-2xl border border-white/60 shadow-[0_4px_24px_rgba(0,0,0,0.03)] relative overflow-hidden p-6 dark:bg-zinc-900">
                        <h3 className="text-[15px] font-bold text-[#475569] mb-4 dark:text-zinc-400">Current Month</h3>
                        <div className="h-[260px] w-full">
                            {/* Added responsive layout container */}
                            <div dangerouslySetInnerHTML={{ __html: `<style>.recharts-wrapper { font-family: sans-serif; }</style>` }} />
                            <div className="flex h-full items-center">
                                <div className="origin-center -rotate-90 whitespace-nowrap text-[11px] text-slate-400 -ml-16 mr-[-50px]">Current Month Team Achievement</div>
                                <div className="flex-1 h-full">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <BarChart data={chartData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                                            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                                            <XAxis dataKey="name" axisLine={{ stroke: '#e2e8f0' }} tickLine={false} tick={{ fontSize: 9, fill: '#64748b' }} angle={-40} textAnchor="end" height={70} interval={0} />
                                            <YAxis axisLine={{ stroke: '#e2e8f0' }} tickLine={false} tick={{ fontSize: 11, fill: '#64748b' }} allowDecimals={false} />
                                            <Tooltip formatter={(v: any, _n: any, p: any) => [`${p?.payload?.count ?? 0}(${v})$`, "Achievement"]} />
                                            <Bar dataKey="amount" fill="#059669" radius={[3, 3, 0, 0]} maxBarSize={18} />
                                        </BarChart>
                                    </ResponsiveContainer>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Daily Team Meeting */}
                    <div className="bg-white backdrop-blur-xl rounded-2xl border border-white/60 shadow-[0_4px_24px_rgba(0,0,0,0.03)] relative overflow-hidden p-6 dark:bg-zinc-900">
                        <h3 className="text-[15px] font-bold text-[#475569] mb-4 dark:text-zinc-400">Daily Team Meeting</h3>
                        <div className="overflow-x-auto">
                            <Table>
                                <TableHeader>
                                    <TableRow className="hover:bg-transparent border-slate-100 dark:border-zinc-800">
                                        <TableHead className="text-[12px] font-bold text-slate-500 py-2 dark:text-zinc-400">
                                            <span className="flex items-center gap-1"><Users className="h-3 w-3" /> Person</span>
                                        </TableHead>
                                        <TableHead className="text-[12px] font-bold text-slate-500 py-2 dark:text-zinc-400">Start</TableHead>
                                        <TableHead className="text-[12px] font-bold text-slate-500 py-2 dark:text-zinc-400">End</TableHead>
                                        <TableHead className="text-[12px] font-bold text-slate-500 py-2 dark:text-zinc-400">Total</TableHead>
                                        <TableHead className="text-[12px] font-bold text-slate-500 py-2 dark:text-zinc-400">Detail</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {loadingMeetings ? (
                                        <TableRowsSkeleton rows={5} cols={5} />
                                    ) : meetingRows.length === 0 ? (
                                        <TableRow className="border-b-0 hover:bg-slate-50/50 dark:hover:bg-zinc-800">
                                            <TableCell colSpan={5} className="text-center py-6 text-[13px] text-slate-500 font-medium dark:text-zinc-400">No meeting scheduled.</TableCell>
                                        </TableRow>
                                    ) : (
                                        meetingPager.pageRows.map(({ user, meeting }) => {
                                            const active = activeMeetingsMap[user.id];
                                            const isActive = !!active || !!meeting?.isActive;
                                            const startedAt = meeting?.startsAt || active?.startTime;
                                            const isEnding = endMeetingMutation.isPending && endMeetingMutation.variables === user.id;
                                            const isStarting = startMeetingMutation.isPending && startMeetingMutation.variables === user.id;
                                            return (
                                                <TableRow key={user.id} className="hover:bg-slate-50/50 dark:hover:bg-zinc-800 border-slate-100 dark:border-zinc-800">
                                                    <TableCell className="text-[12px] font-semibold text-slate-700 py-2 dark:text-zinc-300">{user.fullName || user.name}</TableCell>
                                                    <TableCell className="text-[12px] text-slate-500 py-2 whitespace-nowrap tabular-nums dark:text-zinc-400">
                                                        {formatPkTime(startedAt)}
                                                    </TableCell>
                                                    <TableCell className="text-[12px] text-slate-500 py-2 whitespace-nowrap tabular-nums dark:text-zinc-400">
                                                        {isActive ? (
                                                            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                                                                <span className="relative flex h-2 w-2">
                                                                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                                                                    <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                                                                </span>
                                                                Live
                                                            </span>
                                                        ) : formatPkTime(meeting?.endsAt)}
                                                    </TableCell>
                                                    <TableCell className="text-[12px] text-slate-500 py-2 whitespace-nowrap tabular-nums dark:text-zinc-400">
                                                        {isActive && startedAt ? (
                                                            <span className="font-semibold text-emerald-700 dark:text-emerald-400">{formatElapsed(startedAt, nowMs)}</span>
                                                        ) : meeting?.totalMinutes != null ? formatMinutes(meeting.totalMinutes) : "-"}
                                                    </TableCell>
                                                    <TableCell className="text-[12px] py-2">
                                                        {isActive ? (
                                                            <button
                                                                onClick={() => endMeetingMutation.mutate(user.id)}
                                                                disabled={isEnding}
                                                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-50 text-red-600 text-[11px] font-bold hover:bg-red-100 transition-colors disabled:opacity-50 dark:bg-red-500/10 dark:text-red-400"
                                                            >
                                                                {isEnding && <Loader2 className="h-3 w-3 animate-spin" />}
                                                                End
                                                            </button>
                                                        ) : !meeting ? (
                                                            <button
                                                                onClick={() => startMeetingMutation.mutate(user.id)}
                                                                disabled={isStarting}
                                                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#059669] text-white text-[11px] font-bold hover:bg-[#047857] transition-colors disabled:opacity-50"
                                                            >
                                                                {isStarting && <Loader2 className="h-3 w-3 animate-spin" />}
                                                                Start
                                                            </button>
                                                        ) : (
                                                            <span className="text-slate-400 text-[11px] font-semibold">Done</span>
                                                        )}
                                                    </TableCell>
                                                </TableRow>
                                            );
                                        })
                                    )}
                                </TableBody>
                            </Table>
                        </div>
                        <TablePager {...meetingPager.pagerProps} pageSizeOptions={[5, 10, 20]} compact />
                    </div>

                    {/* Quick Entries */}
                    <div className="bg-white backdrop-blur-xl rounded-2xl border border-white/60 shadow-[0_4px_24px_rgba(0,0,0,0.03)] relative overflow-hidden p-6 dark:bg-zinc-900">
                        <h3 className="text-[15px] font-bold text-[#475569] mb-4 dark:text-zinc-400">Quick Enteries</h3>
                        <div className="grid grid-cols-2 gap-2">
                            {quickEntries.map((item, idx) => (
                                <div
                                    key={idx}
                                    onClick={() => {
                                        if (item === "Duplication Check") setActiveView("duplication");
                                        if (item === "Private Pool") setActiveView("private-pool");
                                        if (item === "Services Pool") setActiveView("service-pool");
                                        if (item === "Leave Application") setActiveView("leave-application");
                                        if (item === "Loan Application") setActiveView("loan-application");
                                        if (item === "BV Checking") setActiveView("bv-checking");
                                        if (item === "Over Time") setActiveView("overtime");
                                        if (item === "Grade List") setActiveView("grade-list");
                                        if (item === "Add Penalty") setActiveView("add-penalty");
                                        if (item === "Commission Verifications") setActiveView("commission-verifications");
                                    }}
                                    className="flex items-center justify-between px-3 py-2 bg-slate-50/50 hover:bg-slate-100 border border-slate-100 rounded cursor-pointer transition-colors group dark:bg-zinc-900 dark:border-zinc-800 dark:hover:bg-zinc-800"
                                >
                                    <span className="text-[12px] font-semibold text-slate-600 group-hover:text-slate-800 tracking-tight dark:text-zinc-300 dark:group-hover:text-zinc-100">{item}</span>
                                    <ChevronRight className="h-3.5 w-3.5 text-slate-400 group-hover:bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500" />
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            </div>

            {/* Full width - Team Work Performance */}
            <div className="bg-white backdrop-blur-xl rounded-2xl border border-white/60 shadow-[0_4px_24px_rgba(0,0,0,0.03)] relative overflow-hidden p-6 mb-6 dark:bg-zinc-900">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
                    <h3 className="text-[15px] font-bold text-[#475569] dark:text-zinc-400">Team Work Performance</h3>
                    <div className="flex items-center gap-2">
                        <Input
                            type="date"
                            value={teamWorkStartDate}
                            onChange={(e) => setTeamWorkStartDate(e.target.value)}
                            className="h-8 w-[150px] border-slate-200 text-[13px] dark:border-zinc-800"
                            placeholder="Start Date"
                        />
                        <Input
                            type="date"
                            value={teamWorkEndDate}
                            onChange={(e) => setTeamWorkEndDate(e.target.value)}
                            className="h-8 w-[150px] border-slate-200 text-[13px] dark:border-zinc-800"
                            placeholder="End Date"
                        />
                        <Button
                            onClick={handleTeamWorkGo}
                            disabled={!teamWorkStartDate || !teamWorkEndDate}
                            className="h-8 px-4 text-[13px] bg-[#059669] hover:bg-[#047857] text-white"
                        >
                            Go
                        </Button>
                        <Button
                            onClick={handleTeamWorkReset}
                            variant="outline"
                            className="h-8 px-4 text-[13px] border-slate-200 text-slate-600 dark:border-zinc-800 dark:text-zinc-300"
                        >
                            Reset
                        </Button>
                    </div>
                </div>

                <div className="mb-4">
                    <span className="inline-block px-4 py-1.5 bg-slate-100 text-slate-600 text-[12px] font-bold rounded-full border border-slate-200 dark:text-zinc-300 dark:border-zinc-800 dark:bg-zinc-900">All Team</span>
                </div>

                <div className="overflow-x-auto rounded border border-slate-100 dark:border-zinc-800">
                    <Table>
                        <TableHeader className="bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950">
                            <TableRow className="border-slate-100 hover:bg-transparent dark:border-zinc-800">
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Name</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Leads</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Follow</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Not<br />Follow</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">A-<br />Cus</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">B+<br />Cus</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">B<br />Csu</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">B-<br />Csu</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Report</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Start<br />Rating</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Up<br />Selling</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Rfq</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Products</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Follow<br />Rate</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Sample</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Order</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Revenue</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Happay<br />With<br />Alibaba</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Happay<br />With<br />Webxl</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Call<br />Connected</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Not<br />Response</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Appointment</TableHead>
                                <TableHead className="text-[11px] font-bold text-slate-600 py-3 whitespace-nowrap dark:text-zinc-300">Meeting</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {teamWorkPerformance.map((row, idx) => (
                                <TableRow key={idx} className="hover:bg-slate-50 border-slate-100 dark:hover:bg-zinc-800 dark:border-zinc-800">
                                    <TableCell className="text-[12px] font-medium text-slate-700 py-3 whitespace-nowrap dark:text-zinc-400">{row.name}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.leads}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.follow}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.notFollow}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.aMinusCus}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.bPlusCus}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.bCus}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.bMinusCsu}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.report}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.startRating}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.upSelling}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.rfq}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.products}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.followRate}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.sample}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.order}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.revenue}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.happyAlibaba}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.happyWebxl}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.callConnected}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.notResponse}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.appointment}</TableCell>
                                    <TableCell className="text-[12px] font-medium text-slate-600 py-3 tabular-nums dark:text-zinc-300">{row.meeting}</TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </div>
            </div>

            {/* Follow Up Details (old DRM serv_dash section) */}
            <div className="mt-6">
                <ServiceFollowupDetails />
            </div>
        </div>
    );
}
