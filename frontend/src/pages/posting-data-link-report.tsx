import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { format } from "date-fns";
import { Calendar as CalendarIcon, AlertTriangle } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

const BASE = "/api/team-report/link-report";

interface ReportUser {
  id: string;
  name: string;
  fullName?: string | null;
  email?: string;
}

interface LinkRow {
  id: string;
  displayId: string;
  company: string;
  links: string;
  date: string | null;
  sourceModule: string;
  sourceRecordId: string;
  verifyStatus: string;
  verifyNote: string | null;
}

interface ReportSummary {
  total: number;
  totalLinks: number;
  totalDuplicates: number;
  actualLinks: number;
  reward: number;
  commissionVerified: boolean;
  commissionPending: boolean;
  verificationId: string | null;
}

interface ReportResponse {
  rows: LinkRow[];
  summary: ReportSummary;
  canVerify: boolean;
  isSelf: boolean;
}

interface FetchParams {
  userId: string;
  startDate: string;
  endDate: string;
}

export default function PostingDataLinkReport() {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [selectedUser, setSelectedUser] = useState<string>("");
  const [userSearch, setUserSearch] = useState("");
  const [startDate, setStartDate] = useState<string>("");
  const [endDate, setEndDate] = useState<string>("");
  const [fetchParams, setFetchParams] = useState<FetchParams | null>(null);
  const [popupDismissedFor, setPopupDismissedFor] = useState<string | null>(null);

  const { data: usersData } = useQuery<{ users: ReportUser[] }>({
    queryKey: [`${BASE}/users`],
    queryFn: async () => {
      const res = await apiRequest("GET", `${BASE}/users`);
      if (!res.ok) throw new Error("Failed to load users");
      return res.json();
    },
  });
  const users = usersData?.users ?? [];

  // Self-only users get a single entry — pre-select so the dropdown isn't empty-looking.
  useEffect(() => {
    if (users.length === 1 && !selectedUser) {
      setSelectedUser(users[0].id);
    }
  }, [users, selectedUser]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) => u.name?.toLowerCase().includes(q) || u.email?.toLowerCase().includes(q),
    );
  }, [users, userSearch]);

  const { data: reportData, isLoading } = useQuery<ReportResponse>({
    queryKey: [BASE, fetchParams],
    queryFn: async () => {
      const params = new URLSearchParams();
      params.set("userId", fetchParams!.userId);
      params.set("startDate", fetchParams!.startDate);
      params.set("endDate", fetchParams!.endDate);
      const res = await apiRequest("GET", `${BASE}?${params.toString()}`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.message || "Failed to load link report");
      }
      return res.json();
    },
    enabled: !!fetchParams,
  });

  const verifyMutation = useMutation({
    mutationFn: async () => {
      if (!fetchParams) return;
      const res = await apiRequest("POST", `${BASE}/verify-commission`, {
        userId: fetchParams.userId,
        startDate: fetchParams.startDate,
        endDate: fetchParams.endDate,
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.message || "Failed to verify commission");
      }
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Commission verified" });
      queryClient.invalidateQueries({ queryKey: [BASE, fetchParams] });
    },
    onError: (err: any) => {
      toast({ title: "Verification failed", description: err?.message, variant: "destructive" });
    },
  });

  const confirmMutation = useMutation({
    mutationFn: async (verificationId: string) => {
      const res = await apiRequest("POST", `${BASE}/${verificationId}/confirm`, {});
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.message || "Failed to confirm commission");
      }
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Commission confirmed" });
      queryClient.invalidateQueries({ queryKey: [BASE, fetchParams] });
    },
    onError: (err: any) => {
      toast({ title: "Confirmation failed", description: err?.message, variant: "destructive" });
    },
  });

  const verifyLinkMutation = useMutation({
    mutationFn: async (vars: { linkId: string; status: "Verified" | "Rejected" }) => {
      const res = await apiRequest("PATCH", `${BASE}/${vars.linkId}/verify`, { status: vars.status });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.message || "Failed to update link status");
      }
      return res.json();
    },
    onSuccess: (_data, vars) => {
      toast({ title: vars.status === "Verified" ? "Link verified" : "Link rejected" });
      queryClient.invalidateQueries({ queryKey: [BASE, fetchParams] });
    },
    onError: (err: any) => {
      toast({ title: "Update failed", description: err?.message, variant: "destructive" });
    },
  });

  const handleView = () => {
    if (!selectedUser || !startDate || !endDate) {
      toast({ title: "Please select a user and date range", variant: "destructive" });
      return;
    }
    setFetchParams({ userId: selectedUser, startDate, endDate });
  };

  const rows = reportData?.rows ?? [];
  const summary = reportData?.summary;
  const canVerify = reportData?.canVerify ?? false;
  const commissionVerified = summary?.commissionVerified ?? false;
  const isSelf = reportData?.isSelf ?? false;
  const verificationId = summary?.verificationId ?? null;
  const showConfirmPrompt = isSelf && !!summary?.commissionPending && !!verificationId;
  const popupOpen = showConfirmPrompt && popupDismissedFor !== verificationId;

  const fmtDate = (d: string | null) => (d ? format(new Date(d), "dd-MM-yyyy") : "-");

  // Duplicate-link detection: flag any row whose link value repeats elsewhere
  // in the currently loaded report data. Pure client-side detection over the
  // existing data set — does not alter how links are stored or fetched.
  const duplicateLinkCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of rows) {
      const key = (item.links || "").trim().toLowerCase();
      if (!key) continue;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }, [rows]);

  const isDuplicateLink = (link: string | undefined | null) => {
    const key = (link || "").trim().toLowerCase();
    return !!key && (duplicateLinkCounts.get(key) || 0) > 1;
  };

  // Rows that share a URL with another row (a URL posted twice = 2 rows).
  const duplicateRowCount = rows.filter((item: any) => isDuplicateLink(item.links)).length;
  // Distinct URLs that repeat — legacy func.php formula, same number as the
  // "Total Duplicate Links" summary (Actual Links = Total - this).
  const duplicateLinkCount =
    summary?.totalDuplicates ?? Array.from(duplicateLinkCounts.values()).filter((c) => c > 1).length;

  // Pagination: 50 rows per page, back to page 1 on every new View.
  const PAGE_SIZE = 50;
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [fetchParams]);
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageStart = (currentPage - 1) * PAGE_SIZE;
  const pageRows = rows.slice(pageStart, pageStart + PAGE_SIZE);
  const pageButtons: (number | "gap")[] = [];
  for (let p = 1; p <= totalPages; p++) {
    if (p === 1 || p === totalPages || Math.abs(p - currentPage) <= 1) pageButtons.push(p);
    else if (pageButtons[pageButtons.length - 1] !== "gap") pageButtons.push("gap");
  }

  return (
    <div className="p-6 max-w-[1600px] mx-auto space-y-6">
      <h1 className="text-xl font-bold text-slate-700 dark:text-zinc-200 uppercase tracking-widest mb-6">
        LINK REPORT
      </h1>

      <Card className="border-none shadow-sm dark:bg-zinc-900">
        <CardContent className="p-6">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-6 items-end">
            <div className="space-y-2 md:col-span-2">
              <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400">Select User</label>
              <Select
                // Executives only get themselves back — show it read-only.
                disabled={users.length <= 1}
                value={selectedUser}
                onValueChange={(v) => {
                  setSelectedUser(v);
                  setUserSearch("");
                }}
              >
                <SelectTrigger className="bg-white dark:bg-zinc-800" data-testid="select-user">
                  <SelectValue placeholder="Choose..." />
                </SelectTrigger>
                <SelectContent>
                  <div className="p-2" onKeyDown={(e) => e.stopPropagation()}>
                    <Input
                      placeholder="Search user..."
                      value={userSearch}
                      onChange={(e) => setUserSearch(e.target.value)}
                      className="h-8"
                      data-testid="input-user-search"
                    />
                  </div>
                  {filteredUsers.length === 0 ? (
                    <div className="px-2 py-1.5 text-sm text-muted-foreground">No users found</div>
                  ) : (
                    filteredUsers.map((u) => (
                      <SelectItem key={u.id} value={u.id}>
                        {u.name}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2 relative">
              <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400">Start Date</label>
              <div className="relative">
                <Input
                  type="date"
                  className="bg-white dark:bg-zinc-800 pl-3 pr-10 text-sm"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  data-testid="input-start-date"
                />
                <CalendarIcon className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
              </div>
            </div>

            <div className="space-y-2 relative">
              <label className="text-xs font-semibold text-slate-600 dark:text-zinc-400">End Date</label>
              <div className="relative">
                <Input
                  type="date"
                  className="bg-white dark:bg-zinc-800 pl-3 pr-10 text-sm"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  data-testid="input-end-date"
                />
                <CalendarIcon className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
              </div>
            </div>
          </div>

          <div className="mt-6">
            <Button
              onClick={handleView}
              className="bg-[#00a65a] hover:bg-[#008d4c] text-white font-medium px-8"
              data-testid="button-view"
            >
              View
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card className="border-none shadow-sm dark:bg-zinc-900 mt-6">
        <div className="p-4 border-b border-slate-100 dark:border-zinc-800 flex items-center justify-between">
          <h2 className="font-semibold text-slate-700 dark:text-zinc-300">List</h2>
          {duplicateLinkCount > 0 && (
            <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1 dark:bg-amber-900/20 dark:text-amber-400 dark:border-amber-900/40">
              <AlertTriangle className="h-3.5 w-3.5" />
              {duplicateLinkCount} duplicate link{duplicateLinkCount > 1 ? "s" : ""} detected
              <span className="font-normal">({duplicateRowCount} rows)</span>
            </div>
          )}
        </div>
        <CardContent className="p-0">
          {fetchParams && !isLoading && showConfirmPrompt && (
            <div className="m-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900/40 dark:bg-amber-900/20 dark:text-amber-300">
              <span>
                Your commission for this period has been calculated ({summary?.actualLinks} links, reward{" "}
                {summary?.reward}). Please confirm it.
              </span>
              <Button
                size="sm"
                onClick={() => verificationId && confirmMutation.mutate(verificationId)}
                disabled={confirmMutation.isPending}
                className="bg-[#00a65a] hover:bg-[#008d4c] text-white"
                data-testid="button-confirm-commission-banner"
              >
                Confirm My Commission
              </Button>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-[#d1f2e2] dark:bg-emerald-900/30 text-slate-700 dark:text-zinc-300">
                <tr>
                  <th className="py-4 px-4 font-bold border-b">#</th>
                  <th className="py-4 px-4 font-bold border-b">ID</th>
                  <th className="py-4 px-4 font-bold border-b">Company</th>
                  <th className="py-4 px-4 font-bold border-b">Links</th>
                  <th className="py-4 px-4 font-bold border-b">Date</th>
                  <th className="py-4 px-4 font-bold border-b">Duplicate</th>
                  <th className="py-4 px-4 font-bold border-b">Verify</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                {isLoading ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-500">
                      Loading data...
                    </td>
                  </tr>
                ) : rows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-500">
                      No entries found
                    </td>
                  </tr>
                ) : (
                  pageRows.map((item, i) => {
                    const index = pageStart + i;
                    return (
                    <tr
                      key={item.id}
                      className="hover:bg-slate-50/50 dark:hover:bg-zinc-800/50 transition-colors"
                      data-testid={`row-link-${index}`}
                    >
                      <td className="py-4 px-4 text-slate-600 dark:text-zinc-400">{index + 1}</td>
                      <td className="py-4 px-4 text-slate-600 dark:text-zinc-400">{item.displayId || "-"}</td>
                      <td className="py-4 px-4 text-slate-600 dark:text-zinc-400">{item.company || "-"}</td>
                      <td className="py-4 px-4 text-slate-600 dark:text-zinc-400 break-all">
                        {item.links ? (
                          <a
                            href={item.links}
                            target="_blank"
                            rel="noreferrer"
                            className="text-[#00a65a] hover:underline"
                          >
                            {item.links}
                          </a>
                        ) : (
                          "-"
                        )}
                      </td>
                      <td className="py-4 px-4 text-slate-600 dark:text-zinc-400">{fmtDate(item.date)}</td>
                      <td className="py-4 px-4">
                        {isDuplicateLink(item.links) ? (
                          <Badge variant="destructive" className="gap-1">
                            <AlertTriangle className="h-3 w-3" /> Duplicate
                          </Badge>
                        ) : (
                          <Badge variant="outline">Unique</Badge>
                        )}
                      </td>
                      <td className="py-4 px-4">
                        {item.verifyStatus === "Verified" ? (
                          <Badge className="bg-emerald-600 hover:bg-emerald-600">Already Verified</Badge>
                        ) : item.verifyStatus === "Rejected" ? (
                          <Badge variant="destructive">Rejected</Badge>
                        ) : canVerify ? (
                          <div className="flex gap-1.5">
                            <Button
                              size="sm"
                              className="h-7 px-2.5 text-xs bg-[#00a65a] hover:bg-[#008d4c] text-white"
                              disabled={verifyLinkMutation.isPending}
                              onClick={() => verifyLinkMutation.mutate({ linkId: item.id, status: "Verified" })}
                            >
                              Verify
                            </Button>
                            <Button
                              size="sm"
                              variant="destructive"
                              className="h-7 px-2.5 text-xs"
                              disabled={verifyLinkMutation.isPending}
                              onClick={() => verifyLinkMutation.mutate({ linkId: item.id, status: "Rejected" })}
                            >
                              Reject
                            </Button>
                          </div>
                        ) : (
                          <Badge variant="outline">Pending</Badge>
                        )}
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {!isLoading && rows.length > PAGE_SIZE && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-slate-100 dark:border-zinc-800 text-xs text-slate-500 dark:text-zinc-400">
              <div>
                Showing {pageStart + 1} to {pageStart + pageRows.length} of {rows.length.toLocaleString()} entries
              </div>
              <div className="flex flex-wrap gap-1">
                <Button variant="outline" size="sm" className="h-8 px-3" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>
                  Previous
                </Button>
                {pageButtons.map((p, i) =>
                  p === "gap" ? (
                    <span key={`gap-${i}`} className="h-8 px-2 flex items-center">…</span>
                  ) : (
                    <Button
                      key={p}
                      size="sm"
                      variant={p === currentPage ? "default" : "outline"}
                      className={p === currentPage ? "h-8 min-w-8 px-2 bg-[#00a65a] hover:bg-[#008d4c]" : "h-8 min-w-8 px-2"}
                      onClick={() => setPage(p)}
                    >
                      {p}
                    </Button>
                  ),
                )}
                <Button variant="outline" size="sm" className="h-8 px-3" disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)}>
                  Next
                </Button>
              </div>
            </div>
          )}

          {fetchParams && !isLoading && (
            <div
              className="flex flex-wrap items-center justify-between gap-4 p-4 border-t border-slate-100 dark:border-zinc-800"
              data-testid="summary-row"
            >
              <div className="flex flex-wrap items-center gap-6 text-sm text-slate-700 dark:text-zinc-300">
                <span className="font-semibold">
                  Total: <span data-testid="summary-total">{summary?.totalLinks ?? rows.length}</span>
                </span>
                <span className="font-semibold">
                  Total Duplicate Links: <span data-testid="summary-duplicates">{summary?.totalDuplicates ?? 0}</span>
                </span>
                <span className="font-semibold">
                  Actual Links: <span data-testid="summary-actual">{summary?.actualLinks ?? rows.length}</span>
                </span>
                <span className="font-semibold">
                  Reward: <span data-testid="summary-reward">{summary?.reward ?? 0}</span>
                </span>
              </div>
              {canVerify && (
                <Button
                  onClick={() => verifyMutation.mutate()}
                  disabled={commissionVerified || verifyMutation.isPending || rows.length === 0}
                  className="bg-[#00a65a] hover:bg-[#008d4c] text-white font-medium px-6"
                  data-testid="button-verify-commission"
                >
                  {commissionVerified ? "Commission Verified" : "Verify Commission"}
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={popupOpen}
        onOpenChange={(open) => {
          if (!open) setPopupDismissedFor(verificationId);
        }}
      >
        <DialogContent data-testid="dialog-confirm-commission">
          <DialogHeader>
            <DialogTitle>Confirm Your Commission</DialogTitle>
            <DialogDescription>
              Your Product Posting link commission for {fetchParams?.startDate} to {fetchParams?.endDate} has been
              calculated: {summary?.actualLinks} links, reward {summary?.reward}. Please confirm it.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPopupDismissedFor(verificationId)}>
              Later
            </Button>
            <Button
              onClick={() => verificationId && confirmMutation.mutate(verificationId)}
              disabled={confirmMutation.isPending}
              className="bg-[#00a65a] hover:bg-[#008d4c] text-white"
              data-testid="button-confirm-commission-popup"
            >
              Confirm My Commission
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
