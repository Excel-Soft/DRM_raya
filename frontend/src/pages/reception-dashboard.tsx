import { useState, useRef, useEffect, useMemo } from "react";
import { isSupportModuleEnabled } from "@/lib/feature-flags";
import { Link } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest, apiRequestJson } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import {
    Users, Target, ArrowRightLeft, ChevronRight, PlusCircle, ChevronLeft, ChevronDown, ChevronUp
} from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
    DialogClose,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { PromotionBannerWidget } from "@/components/promotion-banner-widget";

// Removing static mock data and using dynamic queries

type CustomerSearchResult = {
    id: string;
    companyName: string;
    accountName?: string;
    drmId?: string | null;
    ownerRole?: string | null;
};

type StaffSearchResult = {
    id: string;
    fullName: string;
    role: string;
};

function formatRoleLabel(role: string) {
    return String(role || "")
        .replace(/_/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase());
}

function SearchCombobox<T>({
    placeholder,
    selectedLabel,
    searchValue,
    onSearchChange,
    isLoading,
    options,
    getOptionKey,
    renderOption,
    onSelect,
    emptyText,
}: {
    placeholder: string;
    selectedLabel: string | null;
    searchValue: string;
    onSearchChange: (value: string) => void;
    isLoading: boolean;
    options: T[];
    getOptionKey: (option: T) => string;
    renderOption: (option: T) => React.ReactNode;
    onSelect: (option: T) => void;
    emptyText: string;
}) {
    const [isOpen, setIsOpen] = useState(false);
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        function handleClickOutside(event: MouseEvent) {
            if (ref.current && !ref.current.contains(event.target as Node)) {
                setIsOpen(false);
            }
        }
        document.addEventListener("mousedown", handleClickOutside);
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, []);

    return (
        <div className="relative w-full" ref={ref}>
            <div
                className="flex h-10 w-full cursor-pointer items-center justify-between rounded-md border border-slate-200 bg-white px-3 py-2 text-[13px] dark:bg-zinc-900 dark:border-zinc-800"
                onClick={() => setIsOpen((v) => !v)}
            >
                <span className={cn("truncate text-slate-500 dark:text-zinc-400", selectedLabel && "text-slate-800 dark:text-zinc-100")}>
                    {selectedLabel || placeholder}
                </span>
                {isOpen ? <ChevronUp className="h-4 w-4 text-muted-foreground shrink-0" /> : <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />}
            </div>

            {isOpen && (
                <div className="absolute left-0 z-30 mt-1 w-full rounded-md border border-slate-200 bg-white shadow-lg dark:bg-zinc-900 dark:border-zinc-800">
                    <div className="p-2 border-b border-slate-100 dark:border-zinc-800">
                        <input
                            autoFocus
                            type="text"
                            placeholder="Search by company name or DRM id..."
                            value={searchValue}
                            onChange={(e) => onSearchChange(e.target.value)}
                            onClick={(e) => e.stopPropagation()}
                            className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-[12px] outline-none focus:border-[#059669] bg-transparent dark:border-zinc-800"
                        />
                    </div>
                    <div className="max-h-52 overflow-y-auto py-1">
                        {isLoading ? (
                            <div className="px-3 py-2 text-[12px] text-muted-foreground">Loading...</div>
                        ) : options.length === 0 ? (
                            <div className="px-3 py-2 text-[12px] text-muted-foreground">{emptyText}</div>
                        ) : (
                            options.map((option) => (
                                <div
                                    key={getOptionKey(option)}
                                    onClick={() => { onSelect(option); setIsOpen(false); }}
                                    className="cursor-pointer px-3 py-2 text-[12px] transition-colors hover:bg-[#059669] hover:text-white"
                                >
                                    {renderOption(option)}
                                </div>
                            ))
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default function ReceptionDashboard() {
    const { toast } = useToast();
    const [activeMeetingTab, setActiveMeetingTab] = useState("in-process");
    const [meetingSearch, setMeetingSearch] = useState("");
    const [meetingPage, setMeetingPage] = useState(1);
    const [inProcessPage, setInProcessPage] = useState(1);
    const meetingPageSize = 10;
    const inProcessPageSize = 10;
    const [isMeetingModalOpen, setIsMeetingModalOpen] = useState(false);
    const [meetingFile, setMeetingFile] = useState<File | null>(null);
    const [lastMeetingId, setLastMeetingId] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const [selectedCustomer, setSelectedCustomer] = useState<CustomerSearchResult | null>(null);
    const [selectedStaff, setSelectedStaff] = useState<StaffSearchResult | null>(null);
    const [companySearch, setCompanySearch] = useState("");
    const [debouncedCompanySearch, setDebouncedCompanySearch] = useState("");
    const [staffSearch, setStaffSearch] = useState("");
    const [debouncedStaffSearch, setDebouncedStaffSearch] = useState("");

    useEffect(() => {
        const t = window.setTimeout(() => setDebouncedCompanySearch(companySearch), 300);
        return () => window.clearTimeout(t);
    }, [companySearch]);

    useEffect(() => {
        const t = window.setTimeout(() => setDebouncedStaffSearch(staffSearch), 300);
        return () => window.clearTimeout(t);
    }, [staffSearch]);
    const [selectedService, setSelectedService] = useState<string>("");
    const [topSellingFilter, setTopSellingFilter] = useState<string>("ld");
    const [expectedClientFilter, setExpectedClientFilter] = useState<string>("expected");
    const [expectedClientPage, setExpectedClientPage] = useState(1);
    const expectedClientPageSize = 10;

    const clientPanelPath =
        expectedClientFilter === "monthly"
            ? "/api/reception/monthly-visits"
            : expectedClientFilter === "event"
              ? "/api/reception/event-attendance"
              : "/api/reception/expected-clients";

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files && e.target.files[0]) {
            setMeetingFile(e.target.files[0]);
        }
    };

    const handleSaveMeetingFile = () => {
        if (!meetingFile) {
            toast({
                title: "Error",
                description: "Please select a file to attach to the meeting.",
                variant: "destructive"
            });
            return;
        }
        if (!lastMeetingId) {
            toast({
                title: "Error",
                description: "Please create a meeting before attaching a document.",
                variant: "destructive"
            });
            return;
        }
        attachMeetingFileMutation.mutate({ id: lastMeetingId, file: meetingFile });
    };

    const handleModalClose = (open: boolean) => {
        setIsMeetingModalOpen(open);
        if (!open) setMeetingFile(null);
    };

    const queryClient = useQueryClient();

    const refreshReceptionMeetingViews = () => {
        queryClient.invalidateQueries({ queryKey: ["/api/reception/meetings"] });
        queryClient.invalidateQueries({ queryKey: ["/api/reception/stats"] });
        queryClient.invalidateQueries({
            predicate: (q) =>
                typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith("/api/reception/"),
        });
    };

    const { data: statsData } = useQuery({
        queryKey: ['/api/reception/stats', topSellingFilter],
        queryFn: async () => {
            const res = await apiRequest("GET", `/api/reception/stats?period=${topSellingFilter}`);
            return await res.json();
        }
    });
    
    // Default stats map
    const stats: any = statsData || {
        totalClients: 0,
        totalMeetings: 0,
        expectedClients: 0,
        interviewClients: 0,
        noticesCount: 0,
        complaintsCount: 0,
        eventCount: 0,
        loginTime: "00:00"
    };

    const pktToday = useMemo(
        () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date()),
        [],
    );

    const { data: meetingsData } = useQuery({
        queryKey: ["/api/reception/meetings", "dashboard", pktToday],
        queryFn: async () => {
            const [inProgRes, endedRes] = await Promise.all([
                apiRequest("GET", `/api/reception/meetings?status=in_progress&date=${pktToday}&limit=500`),
                apiRequest("GET", `/api/reception/meetings?status=ended&date=${pktToday}&limit=500`),
            ]);
            const inProg = await inProgRes.json();
            const ended = await endedRes.json();
            return { data: [...(inProg?.data ?? []), ...(ended?.data ?? [])] };
        },
    });

    const { data: clientPanelData, isLoading: clientPanelLoading } = useQuery({
        queryKey: [clientPanelPath, expectedClientPage, expectedClientPageSize],
        queryFn: async () => {
            const res = await apiRequest(
                "GET",
                `${clientPanelPath}?page=${expectedClientPage}&limit=${expectedClientPageSize}`,
            );
            return await res.json();
        },
    });

    const customerSearchQuery = useQuery<CustomerSearchResult[]>({
        queryKey: ["/api/customers/search", debouncedCompanySearch],
        queryFn: async () => {
            const res = await apiRequestJson<{ customers: CustomerSearchResult[] }>(
                "GET",
                `/api/customers/search?q=${encodeURIComponent(debouncedCompanySearch)}&limit=120`,
            );
            return res.customers ?? [];
        },
    });

    const staffSearchQuery = useQuery<StaffSearchResult[]>({
        queryKey: ["/api/users", "reception-meeting-staff", debouncedStaffSearch],
        queryFn: async () => {
            const params = new URLSearchParams();
            if (debouncedStaffSearch.trim()) params.set("search", debouncedStaffSearch.trim());
            params.set("limit", "120");
            const res = await apiRequestJson<{
                users: Array<{ id: string; fullName?: string; name?: string; role?: string; isDeactive?: boolean }>;
            }>("GET", `/api/users?${params.toString()}`);
            return (res.users ?? [])
                .filter((u) => !u.isDeactive)
                .map((u) => ({
                    id: u.id,
                    fullName: u.fullName || u.name || "Unknown",
                    role: u.role || "",
                }));
        },
    });

    const meetingsList = (meetingsData as any)?.data || [];
    
    // Format helpers
    const formatTime = (isoString: string) => {
        if (!isoString) return "-";
        return new Date(isoString).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    };
    
    const formatDate = (isoString: string) => {
        if (!isoString) return "-";
        return new Date(isoString).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' + formatTime(isoString);
    };

    const formatDateShort = (isoString: string) => {
        if (!isoString) return "-";
        const d = new Date(isoString);
        const dd = String(d.getDate()).padStart(2, "0");
        const mm = String(d.getMonth() + 1).padStart(2, "0");
        const yyyy = d.getFullYear();
        return `${dd}-${mm}-${yyyy}`;
    };
    
    const formatDuration = (seconds: number) => {
        if (!seconds) return "-";
        const h = Math.floor(seconds / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        const s = seconds % 60;
        return `${h}:${m}:${s}`;
    };

    const clientPanelRows = ((clientPanelData as any)?.data || []).map((row: any) => ({
        ...row,
        company: row.company || "UNKNOWN",
        meeting: row.meeting || "-",
        time: row.time ? formatTime(row.time) : "-",
        date: row.lastContact ? formatDate(row.lastContact) : "-",
        visitDate: row.visitDate ? formatDateShort(row.visitDate) : "-",
        service: row.service || "-",
    }));
    const clientPanelTotal = (clientPanelData as any)?.metadata?.total ?? 0;
    const clientPanelTotalPages = Math.max(1, Math.ceil(clientPanelTotal / expectedClientPageSize));

    const inProcessClients = meetingsList.filter((m: any) => m.status === 'in_progress').map((m: any, idx: number) => ({
        ...m, no: idx + 1, company: m.companyName || m.personName || "UNKNOWN", service: m.meetingType, meeting: m.personName, time: formatTime(m.startTime)
    }));
    const inProcessTotalPages = Math.max(1, Math.ceil(inProcessClients.length / inProcessPageSize));
    const paginatedInProcessClients = inProcessClients.slice(
        (inProcessPage - 1) * inProcessPageSize,
        inProcessPage * inProcessPageSize,
    );
    const endClients = meetingsList.filter((m: any) => m.status === 'ended').map((m: any, idx: number) => ({
        ...m, no: idx + 1, company: m.companyName || m.personName || "UNKNOWN", service: m.meetingType, meeting: m.personName, start: formatTime(m.startTime), end: formatTime(m.endTime), total: formatDuration(m.totalDurationSeconds)
    }));

    const filteredEndClients = endClients.filter((row: any) => {
        if (!meetingSearch) return true;
        const q = meetingSearch.toLowerCase();
        return (row.company || "").toLowerCase().includes(q) ||
               (row.service || "").toLowerCase().includes(q) ||
               (row.meeting || "").toLowerCase().includes(q);
    });
    
    const startMeetingMutation = useMutation({
        mutationFn: async (id: string) => {
            await apiRequest("PATCH", `/api/reception/meetings/${id}/start`);
        },
        onSuccess: () => {
            refreshReceptionMeetingViews();
            toast({ title: "Status Updated", description: `Meeting moved to In Process.` });
        }
    });

    const endMeetingMutation = useMutation({
        mutationFn: async (id: string) => {
            await apiRequest("PATCH", `/api/reception/meetings/${id}/end`);
        },
        onSuccess: () => {
            refreshReceptionMeetingViews();
            toast({ title: "Meeting Ended", description: `Meeting has ended.` });
        }
    });

    const createMeetingMutation = useMutation({
        mutationFn: async (data: any) => {
            const res = await apiRequest("POST", "/api/reception/meetings", data);
            return await res.json();
        },
        onSuccess: (response: any) => {
            refreshReceptionMeetingViews();
            toast({ title: "Meeting Created", description: `Meeting added to the Expected Client list.` });
            setSelectedCustomer(null);
            setSelectedStaff(null);
            setCompanySearch("");
            setStaffSearch("");
            setSelectedService("");
            setLastMeetingId(response?.data?.id ?? null);
        }
    });

    const attachMeetingFileMutation = useMutation({
        mutationFn: async ({ id, file }: { id: string; file: File }) => {
            const fileUrl = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(reader.result as string);
                reader.onerror = () => reject(reader.error || new Error("Failed to read file"));
                reader.readAsDataURL(file);
            });
            const res = await apiRequest("PATCH", `/api/reception/meetings/${id}/file`, { fileUrl });
            return await res.json();
        },
        onSuccess: () => {
            refreshReceptionMeetingViews();
            toast({ title: "Success", description: "Meeting document securely uploaded." });
            setMeetingFile(null);
            setIsMeetingModalOpen(false);
        },
        onError: (error: any) => {
            toast({
                title: "Error",
                description: error?.message || "Failed to attach meeting document.",
                variant: "destructive"
            });
        }
    });

    const startLegacyExpectedMeeting = useMutation({
        mutationFn: async (client: any) => {
            const res = await apiRequest("POST", "/api/reception/meetings", {
                companyId: client.companyId || undefined,
                personName: client.meeting,
                meetingType: "Inform",
            });
            const body = await res.json();
            const meetingId = body?.data?.id;
            if (!meetingId) throw new Error("Could not create meeting");
            await apiRequest("PATCH", `/api/reception/meetings/${meetingId}/start`);
            return meetingId;
        },
        onSuccess: () => {
            refreshReceptionMeetingViews();
            toast({ title: "Status Updated", description: "Meeting moved to In Process." });
        },
        onError: (error: any) => {
            toast({
                title: "Error",
                description: error?.message || "Could not start meeting.",
                variant: "destructive",
            });
        },
    });

    const moveToInProcess = (client: any) => {
        if (expectedClientFilter !== "expected") return;
        if (String(client.id).startsWith("lf-") || client.source === "legacy") {
            if (!client.companyId) {
                toast({
                    title: "Error",
                    description: "This company is not mapped in CRM yet — start the meeting from Create Meeting.",
                    variant: "destructive",
                });
                return;
            }
            startLegacyExpectedMeeting.mutate(client);
        } else {
            startMeetingMutation.mutate(client.id);
        }
        setActiveMeetingTab('in-process');
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const moveToEnd = (client: any) => {
        endMeetingMutation.mutate(client.id);
        setActiveMeetingTab('end');
    };

    const handleCreateMeeting = () => {
        if (!selectedCustomer || !selectedStaff || !selectedService) {
            toast({ title: "Error", description: "Please select company, staff person, and meeting type.", variant: "destructive" });
            return;
        }

        const companyLabel = selectedCustomer.companyName || selectedCustomer.accountName || "";
        const payload: Record<string, string> = {
            personType: "user",
            userId: selectedStaff.id,
            personName: selectedStaff.fullName,
            meetingType: selectedService,
        };
        if (UUID_RE.test(selectedCustomer.id)) {
            payload.companyId = selectedCustomer.id;
        }
        if (companyLabel) {
            payload.personName = `${companyLabel} — ${selectedStaff.fullName}`;
        }

        createMeetingMutation.mutate(payload as any);

        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    return (
        <div className="p-4 bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950 min-h-screen font-sans">
            {/* Header */}
            <div className="mb-6 flex items-center gap-1.5 text-[15px] font-bold tracking-tight px-2">
                <span className="text-slate-800 uppercase dark:text-zinc-100">DASHBOARD</span>
                <span className="bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 px-0.5">/</span>
                <span className="bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 uppercase">RECEPTION DEPARTMENT</span>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 px-2">
                {/* Left Column (Span 2) */}
                <div className="xl:col-span-2 space-y-6">

                    {/* Top Selling Card */}
                    <div className="bg-white rounded-[10px] shadow-sm border border-slate-100 p-5 dark:bg-zinc-900 dark:border-zinc-800">
                        <div className="flex justify-between items-center mb-6">
                            <h2 className="text-[15px] font-bold text-slate-700 dark:text-zinc-400">Top Selling</h2>
                            <Select value={topSellingFilter} onValueChange={setTopSellingFilter}>
                                <SelectTrigger className="w-[70px] h-8 text-[12px] font-medium border-slate-200 focus:ring-0 text-slate-600 dark:text-zinc-300 dark:border-zinc-800">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="ld">LD</SelectItem>
                                    <SelectItem value="wc">WC</SelectItem>
                                    <SelectItem value="mc">MC</SelectItem>
                                    <SelectItem value="qc">QC</SelectItem>
                                    <SelectItem value="yc">YC</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                            {/* Stat 1 */}
                            <div className="bg-white border text-center border-slate-100 rounded-lg p-4 shadow-[0_2px_10px_-4px_rgba(0,0,0,0.05)] relative pr-16 flex items-center justify-between dark:bg-zinc-900 dark:border-zinc-800">
                                <div>
                                    <p className="text-[13px] font-semibold text-slate-500 mb-2 dark:text-zinc-400">Total Clients</p>
                                    <p className="text-[22px] font-bold text-slate-800 text-left dark:text-zinc-100">{stats.totalClients}</p>
                                </div>
                                <div className="h-10 w-10 absolute right-4 rounded-full bg-[#059669] flex items-center justify-center text-white shadow-sm">
                                    <Users className="h-5 w-5" />
                                </div>
                            </div>

                            {/* Stat 2 */}
                            <div className="bg-white border text-center border-slate-100 rounded-lg p-4 shadow-[0_2px_10px_-4px_rgba(0,0,0,0.05)] relative pr-16 flex items-center justify-between dark:bg-zinc-900 dark:border-zinc-800">
                                <div>
                                    <p className="text-[13px] font-semibold text-slate-500 mb-2 dark:text-zinc-400">Meeting</p>
                                    <p className="text-[22px] font-bold text-slate-800 text-left dark:text-zinc-100">{stats.totalMeetings}</p>
                                </div>
                                <div className="h-10 w-10 absolute right-4 rounded-full bg-[#059669] flex items-center justify-center text-white shadow-sm">
                                    <ArrowRightLeft className="h-5 w-5" />
                                </div>
                            </div>

                            {/* Stat 3 (Expected/Interview split) */}
                            <div className="bg-white border border-slate-100 rounded-lg p-4 shadow-[0_2px_10px_-4px_rgba(0,0,0,0.05)] relative flex items-start gap-4 justify-between dark:bg-zinc-900 dark:border-zinc-800">
                                <div>
                                    <p className="text-[13px] font-semibold text-slate-500 mb-2 dark:text-zinc-400">Expected</p>
                                    <p className="text-[22px] font-bold text-slate-800 dark:text-zinc-100">{stats.expectedClients}</p>
                                </div>
                                <div className="border-l border-slate-100 pl-4 dark:border-zinc-800">
                                    <p className="text-[13px] font-semibold text-slate-500 mb-2 dark:text-zinc-400">Interview</p>
                                    <p className="text-[22px] font-bold text-slate-800 dark:text-zinc-100">{stats.interviewClients}</p>
                                </div>
                                <div className="h-10 w-10 rounded-full bg-[#059669] flex items-center justify-center text-white shadow-sm ml-auto mt-2 shrink-0">
                                    <Target className="h-5 w-5" />
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Meeting Detail Card */}
                    <div className="bg-white rounded-[10px] shadow-sm border border-slate-100 p-6 dark:bg-zinc-900 dark:border-zinc-800">
                        <div className="flex items-center justify-between mb-6">
                            <h2 className="text-[15px] font-bold text-slate-700 w-1/3 dark:text-zinc-400">Meeting Detail</h2>
                            <div className="flex gap-6 justify-center w-1/3">
                                <button
                                    onClick={() => { setActiveMeetingTab('in-process'); setInProcessPage(1); }}
                                    className={`text-[13px] font-bold px-8 py-2 rounded transition-colors ${activeMeetingTab === 'in-process' ? 'bg-[#059669] text-white shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:bg-zinc-900'}`}
                                >
                                    In Process
                                </button>
                                <button
                                    onClick={() => { setActiveMeetingTab('end'); setMeetingPage(1); }}
                                    className={`text-[13px] font-bold px-8 py-2 rounded transition-colors ${activeMeetingTab === 'end' ? 'bg-[#059669] text-white shadow-sm' : 'text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:bg-zinc-900'}`}
                                >
                                    End
                                </button>
                            </div>
                            <div className="w-1/3"></div>
                        </div>

                        {activeMeetingTab === 'in-process' ? (
                            <div className="flex flex-col gap-4">
                                <div className="overflow-x-auto">
                                    <table className="w-full text-left border-collapse">
                                        <thead>
                                            <tr className="bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950 border-b border-white">
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 rounded-tl dark:text-zinc-300">No#</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Company</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Service</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Meeting</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Time</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 rounded-tr w-16 dark:text-zinc-300">Action</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {inProcessClients.length === 0 ? (
                                                <tr>
                                                    <td colSpan={6} className="py-8 text-center text-slate-500 text-[13px]">
                                                        No in-process meetings.
                                                    </td>
                                                </tr>
                                            ) : (
                                                paginatedInProcessClients.map((row: any, idx: number) => (
                                                    <tr key={row.id} className="border-b border-slate-50 hover:bg-slate-50/50 dark:hover:bg-zinc-800 transition-colors dark:border-zinc-800">
                                                        <td className="py-4 px-4 text-[13px] font-bold text-slate-700 dark:text-zinc-400">{(inProcessPage - 1) * inProcessPageSize + idx + 1}</td>
                                                        <td className="py-4 px-4 text-[13px] font-semibold text-slate-600 uppercase dark:text-zinc-300">{row.company}</td>
                                                        <td className="py-4 px-4 text-[13px] font-medium text-slate-500 dark:text-zinc-400">{row.service}</td>
                                                        <td className="py-4 px-4 text-[13px] font-medium text-slate-600 dark:text-zinc-300">{row.meeting}</td>
                                                        <td className="py-4 px-4 text-[13px] font-medium text-slate-500 dark:text-zinc-400">{row.time}</td>
                                                        <td className="py-4 px-4">
                                                            <button onClick={() => moveToEnd(row)} className="h-6 w-8 bg-[#ef4444] rounded flex flex-col items-center justify-center hover:bg-[#dc2626] transition-colors relative overflow-hidden group dark:bg-zinc-900 dark:hover:bg-zinc-800">
                                                                <ChevronRight className="h-5 w-5 text-white stroke-[3] group-hover:scale-110 transition-transform" />
                                                            </button>
                                                        </td>
                                                    </tr>
                                                ))
                                            )}
                                        </tbody>
                                    </table>
                                </div>
                                {inProcessClients.length > 0 && (
                                    <div className="flex items-center justify-between mt-1">
                                        <span className="text-[13px] text-slate-500 dark:text-zinc-400">
                                            Showing {(inProcessPage - 1) * inProcessPageSize + 1} to {Math.min(inProcessPage * inProcessPageSize, inProcessClients.length)} of {inProcessClients.length} entries
                                            {inProcessTotalPages > 1 ? ` (page ${inProcessPage} of ${inProcessTotalPages})` : ""}
                                        </span>
                                        <div className="flex gap-2">
                                            <button
                                                onClick={() => setInProcessPage((p) => Math.max(1, p - 1))}
                                                disabled={inProcessPage === 1}
                                                className="px-4 py-1.5 border border-slate-200 rounded-md text-[13px] font-medium text-slate-400 hover:text-slate-600 hover:bg-slate-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed dark:border-zinc-800 dark:hover:bg-zinc-800"
                                            >
                                                Previous
                                            </button>
                                            <button
                                                onClick={() => setInProcessPage((p) => Math.min(inProcessTotalPages, p + 1))}
                                                disabled={inProcessPage >= inProcessTotalPages}
                                                className="px-6 py-1.5 border border-slate-200 rounded-md text-[13px] font-medium text-slate-400 hover:text-slate-600 hover:bg-slate-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed dark:border-zinc-800 dark:hover:bg-zinc-800"
                                            >
                                                Next
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        ) : (
                            <div className="flex flex-col gap-4">
                                <div className="flex justify-between items-center mb-1">
                                    <div className="flex items-center gap-2 text-[13px] text-slate-600 dark:text-zinc-300">
                                        <div className="flex flex-col">
                                            <span>Show</span>
                                            <Select defaultValue="10">
                                                <SelectTrigger className="w-[65px] h-8 text-[12px]"><SelectValue /></SelectTrigger>
                                                <SelectContent><SelectItem value="10">10</SelectItem></SelectContent>
                                            </Select>
                                            <span>entries</span>
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2 text-[13px] text-slate-600 self-end mb-5 dark:text-zinc-300">
                                        <div className="flex flex-col items-end gap-1">
                                            <span>Search:</span>
                                            <input type="text" value={meetingSearch} onChange={(e) => { setMeetingSearch(e.target.value); setMeetingPage(1); }} className="h-8 w-[180px] text-[13px] border border-slate-200 rounded px-2 outline-none focus:border-[#059669] dark:border-zinc-800" />
                                        </div>
                                    </div>
                                </div>
                                <div className="overflow-x-auto mt-[-10px]">
                                    <table className="w-full text-left border-collapse">
                                        <thead>
                                            <tr className="bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950 border-b border-white">
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 rounded-tl dark:text-zinc-300">No#</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Company</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Service</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Meeting</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Start</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">End</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 rounded-tr dark:text-zinc-300">Total</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {filteredEndClients
                                                .slice((meetingPage - 1) * meetingPageSize, meetingPage * meetingPageSize)
                                                .map((row: any, idx: number) => (
                                                <tr key={row.id} className="border-b border-slate-50 hover:bg-slate-50/50 dark:hover:bg-zinc-800 transition-colors dark:border-zinc-800">
                                                    <td className="py-4 px-4 text-[13px] font-bold text-slate-700 dark:text-zinc-400">{(meetingPage - 1) * meetingPageSize + idx + 1}</td>
                                                    <td className="py-4 px-4 text-[13px] font-semibold text-slate-600 uppercase dark:text-zinc-300">{row.company}</td>
                                                    <td className="py-4 px-4 text-[13px] font-medium text-slate-500 dark:text-zinc-400">{row.service}</td>
                                                    <td className="py-4 px-4 text-[13px] font-medium text-slate-600 dark:text-zinc-300">{row.meeting}</td>
                                                    <td className="py-4 px-4 text-[13px] font-medium text-slate-500 dark:text-zinc-400">{row.start}</td>
                                                    <td className="py-4 px-4 text-[13px] font-medium text-slate-500 dark:text-zinc-400">{row.end}</td>
                                                    <td className="py-4 px-4 text-[13px] font-medium text-slate-500 dark:text-zinc-400">{row.total}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                                {filteredEndClients.length > meetingPageSize && (
                                    <div className="flex items-center justify-between mt-2">
                                        <span className="text-[13px] text-slate-500 dark:text-zinc-400">
                                            Showing {(meetingPage - 1) * meetingPageSize + 1} to {Math.min(meetingPage * meetingPageSize, filteredEndClients.length)} of {filteredEndClients.length} entries
                                        </span>
                                        <div className="flex gap-2">
                                            <button
                                                onClick={() => setMeetingPage((p) => Math.max(1, p - 1))}
                                                disabled={meetingPage === 1}
                                                className="px-4 py-1.5 border border-slate-200 rounded-md text-[13px] font-medium text-slate-400 hover:text-slate-600 hover:bg-slate-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed dark:border-zinc-800 dark:hover:bg-zinc-800"
                                            >
                                                Previous
                                            </button>
                                            <button
                                                onClick={() => setMeetingPage((p) => (p * meetingPageSize < filteredEndClients.length ? p + 1 : p))}
                                                disabled={meetingPage * meetingPageSize >= filteredEndClients.length}
                                                className="px-6 py-1.5 border border-slate-200 rounded-md text-[13px] font-medium text-slate-400 hover:text-slate-600 hover:bg-slate-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed dark:border-zinc-800 dark:hover:bg-zinc-800"
                                            >
                                                Next
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Daily Expected Client Card */}
                    <div className="bg-white rounded-[10px] shadow-sm border border-slate-100 p-6 dark:bg-zinc-900 dark:border-zinc-800">
                        <div className="flex justify-between items-center mb-6 pt-2 border-t border-slate-100 mt-[-10px] dark:border-zinc-800">
                            <h2 className="text-[15px] font-bold text-slate-700 mt-2 dark:text-zinc-400">
                                {expectedClientFilter === 'expected'
                                    ? 'Daily Expected Client'
                                    : expectedClientFilter === 'monthly'
                                      ? 'Monthly Visit'
                                      : 'Event Attendance'}
                            </h2>
                            <Select value={expectedClientFilter} onValueChange={(v) => { setExpectedClientFilter(v); setExpectedClientPage(1); }}>
                                <SelectTrigger className="w-[160px] h-9 text-[13px] font-semibold border-slate-200 focus:ring-0 text-slate-600 mt-2 dark:text-zinc-300 dark:border-zinc-800">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="expected">Expected Client</SelectItem>
                                    <SelectItem value="monthly">Monthly Visit</SelectItem>
                                    <SelectItem value="event">Event Attendance</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>

                        <div className="overflow-x-auto border border-slate-100 rounded dark:border-zinc-800">
                            <table className="w-full text-left border-collapse">
                                <thead>
                                    <tr className="border-b border-slate-100 dark:border-zinc-800">
                                        <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">No#</th>
                                        <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Company</th>
                                        {expectedClientFilter === "monthly" ? (
                                            <>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Service</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Meeting By</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Time</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Date</th>
                                            </>
                                        ) : expectedClientFilter === "event" ? (
                                            <>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Event</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Person</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Status</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Created</th>
                                            </>
                                        ) : (
                                            <>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Meeting</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Time</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Last Contact</th>
                                                <th className="py-3 px-4 text-[13px] font-bold text-slate-600 text-center dark:text-zinc-300">Action</th>
                                            </>
                                        )}
                                    </tr>
                                </thead>
                                <tbody>
                                    {clientPanelLoading ? (
                                        <tr>
                                            <td colSpan={6} className="py-8 text-center text-slate-500 text-[13px]">
                                                Loading…
                                            </td>
                                        </tr>
                                    ) : clientPanelRows.length === 0 ? (
                                        <tr>
                                            <td colSpan={6} className="py-8 text-center text-slate-500 text-[13px]">
                                                No {expectedClientFilter === "monthly" ? "monthly visits" : expectedClientFilter === "event" ? "event attendance" : "expected clients"} found.
                                            </td>
                                        </tr>
                                    ) : (
                                        clientPanelRows.map((row: any, idx: number) => (
                                            <tr key={row.id} className="border-b border-slate-100 hover:bg-slate-50 transition-colors dark:hover:bg-zinc-800 dark:border-zinc-800">
                                                <td className="py-4 px-4 text-[13px] font-bold text-slate-700 dark:text-zinc-400">{(expectedClientPage - 1) * expectedClientPageSize + idx + 1}</td>
                                                <td className="py-4 px-4 text-[13px] font-bold text-slate-600 uppercase dark:text-zinc-300">{row.company}</td>
                                                {expectedClientFilter === "monthly" ? (
                                                    <>
                                                        <td className="py-4 px-4 text-[13px] font-medium text-slate-500 dark:text-zinc-400">{row.service}</td>
                                                        <td className="py-4 px-4 text-[13px] font-medium text-slate-600 dark:text-zinc-300">{row.meeting}</td>
                                                        <td className="py-4 px-4 text-[13px] font-medium text-slate-500 dark:text-zinc-400">{row.time}</td>
                                                        <td className="py-4 px-4">
                                                            <span className="inline-block px-2 py-0.5 rounded bg-slate-100 text-[12px] text-slate-600 dark:bg-zinc-800 dark:text-zinc-300">{row.visitDate}</span>
                                                        </td>
                                                    </>
                                                ) : expectedClientFilter === "event" ? (
                                                    <>
                                                        <td className="py-4 px-4 text-[13px] font-medium text-slate-600 dark:text-zinc-300">{row.meeting}</td>
                                                        <td className="py-4 px-4 text-[13px] font-medium text-slate-600 dark:text-zinc-300">{row.service}</td>
                                                        <td className="py-4 px-4 text-[13px] font-medium text-slate-500 dark:text-zinc-400">Absent</td>
                                                        <td className="py-4 px-4 text-[13px] font-medium text-slate-500 dark:text-zinc-400">{row.date}</td>
                                                    </>
                                                ) : (
                                                    <>
                                                        <td className="py-4 px-4 text-[13px] font-medium text-slate-600 w-[140px] dark:text-zinc-300">{row.meeting}</td>
                                                        <td className="py-4 px-4 text-[13px] font-medium text-slate-500 w-[90px] dark:text-zinc-400">{row.time}</td>
                                                        <td className="py-4 px-4 text-[13px] font-medium text-slate-500 w-[160px] dark:text-zinc-400">{row.date}</td>
                                                        <td className="py-4 px-4 w-16 text-center">
                                                            <button onClick={() => moveToInProcess(row)} className="mx-auto h-6 w-8 bg-transparent flex flex-col items-center justify-center group">
                                                                <ChevronRight className="h-6 w-6 text-emerald-600 stroke-[3] group-hover:scale-110 transition-transform" />
                                                            </button>
                                                        </td>
                                                    </>
                                                )}
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                        {clientPanelTotal > 0 && (
                            <div className="flex items-center justify-between mt-3">
                                <span className="text-[13px] text-slate-500 dark:text-zinc-400">
                                    Showing {(expectedClientPage - 1) * expectedClientPageSize + 1} to {Math.min(expectedClientPage * expectedClientPageSize, clientPanelTotal)} of {clientPanelTotal} entries
                                    {clientPanelTotalPages > 1 ? ` (page ${expectedClientPage} of ${clientPanelTotalPages})` : ""}
                                </span>
                                <div className="flex gap-2">
                                    <button
                                        onClick={() => setExpectedClientPage((p) => Math.max(1, p - 1))}
                                        disabled={expectedClientPage === 1}
                                        className="px-4 py-1.5 border border-slate-200 rounded-md text-[13px] font-medium text-slate-400 hover:text-slate-600 hover:bg-slate-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed dark:border-zinc-800 dark:hover:bg-zinc-800"
                                    >
                                        Previous
                                    </button>
                                    <button
                                        onClick={() => setExpectedClientPage((p) => Math.min(clientPanelTotalPages, p + 1))}
                                        disabled={expectedClientPage >= clientPanelTotalPages}
                                        className="px-6 py-1.5 border border-slate-200 rounded-md text-[13px] font-medium text-slate-400 hover:text-slate-600 hover:bg-slate-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed dark:border-zinc-800 dark:hover:bg-zinc-800"
                                    >
                                        Next
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                </div>

                {/* Right Column (Span 1) */}
                <div className="space-y-6">

                    {/* Promotion Baners */}
                    <div className="bg-white rounded-[10px] shadow-sm border border-slate-100 p-5 dark:bg-zinc-900 dark:border-zinc-800">
                        <h3 className="text-[14px] font-bold text-slate-700 mb-4 dark:text-zinc-400">Promotion Baners</h3>
                        <PromotionBannerWidget />
                    </div>

                    {/* Projects Overview */}
                    <div className="bg-white rounded-[10px] shadow-sm border border-slate-100 p-5 mt-[-2px] dark:bg-zinc-900 dark:border-zinc-800">
                        <h3 className="text-[15px] font-bold text-[#1e3a5f] mb-4 dark:text-zinc-100">Projects Overview</h3>
                        <div className="grid grid-cols-2 gap-3 gap-y-2">
                            {[
                                { name: 'Notice Board', link: '/notice-board' },
                                { name: 'DRM Policies', link: '/policies' },
                                { name: 'Over Time', link: '/hr/overtime' },
                                { name: 'Leave Application', link: '/hr/leave-request' },
                                { name: 'Remote Application', link: '/hr/leave-request?tab=remote' },
                                { name: 'Late Minute Adjustment', link: '/hr/overtime?tab=late' },
                                { name: 'Attendance', link: '/hr/attendance' },
                                ...(isSupportModuleEnabled() ? [{ name: 'Support Tickets', link: '/support/tickets' }] : []),
                            ].map((item, idx) => (
                                <Link key={idx} href={item.link}>
                                    <a className="bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950 border border-slate-100 px-3 py-2.5 flex items-center justify-between cursor-pointer hover:bg-slate-100 transition-colors rounded-[2px] block w-full hover:no-underline dark:border-zinc-800 dark:hover:bg-zinc-800">
                                        <span className="text-[13px] font-medium text-[#1e6199] truncate dark:text-zinc-100">{item.name}</span>
                                        <ChevronRight className="h-3.5 w-3.5 text-slate-400 stroke-[2] shrink-0" />
                                    </a>
                                </Link>
                            ))}
                        </div>
                    </div>

                    {/* Create Meeting Card */}
                    <div className="bg-white rounded-[10px] shadow-sm border border-slate-100 p-5 dark:bg-zinc-900 dark:border-zinc-800">
                        <div className="flex justify-between items-center mb-5 border-b border-slate-50 pb-4 dark:border-zinc-800">
                            <h3 className="text-[14px] font-bold text-slate-700 dark:text-zinc-400">Create Meeting</h3>
                            <PlusCircle onClick={() => setIsMeetingModalOpen(true)} className="h-5 w-5 bg-clip-text text-transparent bg-gradient-to-r from-emerald-600 to-teal-500 cursor-pointer hover:scale-110 transition-transform" />
                        </div>

                        <div className="space-y-4 mb-6">
                            <SearchCombobox
                                placeholder="Search Company Through Id/Name"
                                selectedLabel={
                                    selectedCustomer
                                        ? `${selectedCustomer.companyName || selectedCustomer.accountName}${selectedCustomer.drmId ? ` (#${selectedCustomer.drmId})` : ""}`
                                        : null
                                }
                                searchValue={companySearch}
                                onSearchChange={(v) => { setCompanySearch(v); setSelectedCustomer(null); }}
                                isLoading={customerSearchQuery.isLoading}
                                options={customerSearchQuery.data ?? []}
                                getOptionKey={(c) => c.id}
                                renderOption={(c) => (
                                    <div className="flex flex-col gap-0.5">
                                        <span className="font-semibold">{c.companyName || c.accountName}</span>
                                        {c.drmId ? <span className="text-[11px] opacity-80">ID: {c.drmId}</span> : null}
                                    </div>
                                )}
                                onSelect={(c) => { setSelectedCustomer(c); setCompanySearch(""); }}
                                emptyText="No companies found — try another name or DRM id"
                            />
                            <SearchCombobox
                                placeholder="Select person (staff) for meeting"
                                selectedLabel={
                                    selectedStaff
                                        ? `${selectedStaff.fullName} — ${formatRoleLabel(selectedStaff.role)}`
                                        : null
                                }
                                searchValue={staffSearch}
                                onSearchChange={(v) => { setStaffSearch(v); setSelectedStaff(null); }}
                                isLoading={staffSearchQuery.isLoading}
                                options={staffSearchQuery.data ?? []}
                                getOptionKey={(u) => u.id}
                                renderOption={(u) => (
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="font-medium">{u.fullName}</span>
                                        <span className="text-[11px] opacity-80 whitespace-nowrap">{formatRoleLabel(u.role)}</span>
                                    </div>
                                )}
                                onSelect={(u) => { setSelectedStaff(u); setStaffSearch(""); }}
                                emptyText="No staff found"
                            />
                        </div>

                        <div className="grid grid-cols-2 lg:grid-cols-3 gap-x-2 gap-y-3 mb-6">
                            {[
                                'New Sell', 'Renewal', 'Inform', 'Designing',
                                'Development', 'Posting', 'Training', 'Project Overview',
                                'Domain Registration', 'Seminar', 'Webinar', 'Photoshoots',
                                'Outdoor', 'Digital marketing', 'Service'
                            ].map((option, idx) => (
                                <label key={idx} onClick={() => setSelectedService(option)} className="flex items-center gap-1.5 cursor-pointer group col-span-1">
                                    <div className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center transition-colors ${selectedService === option ? 'border-[#059669]' : 'border-slate-300 bg-white dark:bg-zinc-900 group-hover:border-[#059669]'}`}>
                                        {selectedService === option && (
                                            <div className="w-[6px] h-[6px] rounded-full bg-[#059669] shrink-0" />
                                        )}
                                    </div>
                                    <span className="text-[12px] font-medium text-[#1e3a5f] font-sans tracking-tight leading-tight line-clamp-1 group-hover:text-slate-800 dark:text-zinc-100 dark:group-hover:text-zinc-100">{option}</span>
                                </label>
                            ))}
                        </div>

                        <button onClick={handleCreateMeeting} type="button" className="bg-[#059669] hover:bg-[#047857] text-white text-[13px] font-bold px-7 py-2 rounded transition-colors shadow-none mt-2">
                            Add
                        </button>
                    </div>

                    {/* Important Info section matches screenshot placement under 'Add' button */}
                    <div className="bg-white rounded-[10px] shadow-sm border border-slate-100 p-5 mt-6 dark:bg-zinc-900 dark:border-zinc-800">
                        <h3 className="text-[14px] font-bold text-slate-800 mb-4 dark:text-zinc-100">Important</h3>
                        <div className="bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950 rounded-md overflow-hidden grid grid-cols-2 divide-x divide-slate-100 shadow-[inset_0_0_2px_rgba(0,0,0,0.05)] text-slate-600 dark:text-zinc-300">
                            <div className="flex justify-between px-3 py-2.5 bg-slate-100/50">
                                <span className="text-[12px] font-bold">Notice</span>
                                <span className="text-[12px] font-medium italic select-all">{stats.noticesCount}</span>
                            </div>
                            <div className="flex justify-between px-3 py-2.5 bg-slate-100/50">
                                <span className="text-[12px] font-bold">Complaints</span>
                                <span className="text-[12px] font-medium italic select-all">{stats.complaintsCount}</span>
                            </div>
                            <div className="flex justify-between px-3 py-2.5">
                                <span className="text-[12px] font-bold">Event</span>
                                <span className="text-[12px] font-medium italic select-all">{stats.eventCount}</span>
                            </div>
                            <div className="flex justify-between px-3 py-2.5">
                                <span className="text-[12px] font-bold">Login Time</span>
                                <span className="text-[12px] font-medium italic select-all">{stats.loginTime}</span>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {/* Add Meeting Modal */}
            <Dialog open={isMeetingModalOpen} onOpenChange={handleModalClose}>
                <DialogContent className="sm:max-w-[450px] p-0 overflow-hidden bg-white border-0 gap-0 dark:bg-zinc-900">
                    <DialogHeader className="px-6 py-5 border-b border-slate-100 dark:border-zinc-800">
                        <DialogTitle className="text-[17px] font-bold text-slate-600 tracking-tight dark:text-zinc-300">Add Meeting</DialogTitle>
                    </DialogHeader>
                    <div className="p-6 pb-8">
                        <label className="text-[14px] font-bold text-slate-600 block mb-2 dark:text-zinc-300">Company</label>
                        <div
                            onClick={() => fileInputRef.current?.click()}
                            className="flex w-full items-center border border-[#059669] rounded-[4px] cursor-pointer overflow-hidden transition-colors dark:border-zinc-800"
                        >
                            <input type="file" ref={fileInputRef} onChange={handleFileChange} className="hidden" />
                            <div className="bg-[#f1f5f9] px-4 py-2 border-r border-slate-200 text-[13px] text-slate-600 font-medium hover:bg-slate-200 transition-colors dark:bg-zinc-800 dark:text-zinc-300 dark:border-zinc-800">
                                Choose file
                            </div>
                            <div className="px-3 py-2 text-[13px] text-slate-500 font-medium flex-1 bg-white truncate dark:bg-zinc-900 dark:text-zinc-400">
                                {meetingFile ? meetingFile.name : "No file chosen"}
                            </div>
                        </div>
                    </div>
                    <DialogFooter className="px-6 py-4 border-t border-slate-100 bg-white sm:justify-end flex gap-3 dark:bg-zinc-900 dark:border-zinc-800">
                        <DialogClose asChild>
                            <button type="button" className="px-5 py-2 min-w-[80px] bg-slate-50/50 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-100 via-slate-50 to-emerald-50/20 dark:bg-none dark:bg-zinc-950 hover:bg-slate-100 text-[#0f172a] text-[14px] font-bold rounded-[4px] transition-colors shadow-sm dark:hover:bg-zinc-800 dark:text-zinc-400">
                                Close
                            </button>
                        </DialogClose>
                        <button type="button" disabled={attachMeetingFileMutation.isPending} className="px-5 py-2 min-w-[80px] bg-[#059669] hover:bg-[#047857] text-white text-[14px] font-bold rounded-[4px] transition-colors shadow-sm disabled:opacity-60 disabled:cursor-not-allowed" onClick={handleSaveMeetingFile}>
                            {attachMeetingFileMutation.isPending ? "Saving..." : "Save"}
                        </button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

        </div>
    );
}
