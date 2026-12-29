import React, { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import { Clock, Eye, Loader2, Pencil } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RoleGroupedUserSelect } from "@/components/role-grouped-user-select";
import { apiRequest, apiRequestJson } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { normalizeRole } from "@/lib/role-utils";

type Row = {
  id: string;
  drmId?: string;
  company: string;
  country?: string;
  holder: string;
  salePerson: string;
  email: string;
  mobile: string;
  createdAt?: string;
  lastBvDate?: string | null;
  lastFollowDate?: string | null;
  lastFollowUserName?: string | null;
  lastFollowDetail?: string | null;
  lastFollowStatus?: string | null;
};

function getAuthHeaders(): HeadersInit {
  try {
    const token = sessionStorage.getItem("token");
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

function parseEmailOrPhone(value: string): { email?: string; phone?: string } {
  const v = value.trim();
  if (!v) return {};
  if (v.includes("@")) return { email: v };
  return { phone: v };
}

/** Lead distribute + edit from Check Duplication — admin / lead manager only (not other dept managers). */
function canManageDuplicateLeads(): boolean {
  const r = normalizeRole(sessionStorage.getItem("userRole"));
  return r === "admin" || r === "super_admin" || r === "lead_manager";
}

function formatFollowDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function LastFollowCell({ row }: { row: Row }) {
  const user = row.lastFollowUserName || row.salePerson || "";
  const detail =
    row.lastFollowDetail ||
    (row.lastFollowStatus && row.lastFollowStatus !== "Open" ? row.lastFollowStatus : "") ||
    "";
  const dateStr = formatFollowDate(row.lastFollowDate);

  if (!user && !detail && !dateStr) {
    return <span className="text-slate-400">—</span>;
  }

  return (
    <div className="inline-block min-w-[140px] max-w-[220px] rounded border border-sky-200 bg-sky-50/90 px-2.5 py-2 text-left dark:border-sky-900 dark:bg-sky-950/40">
      {user ? (
        <div className="text-[12px] font-bold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">{user}</div>
      ) : null}
      {detail ? (
        <div className="mt-0.5 text-[11px] font-semibold uppercase text-slate-600 dark:text-zinc-300">{detail}</div>
      ) : null}
      {dateStr ? (
        <div className="mt-1 flex items-center justify-center gap-1 text-[11px] font-medium text-slate-500 dark:text-zinc-400">
          <Clock className="h-3 w-3 shrink-0" />
          {dateStr}
        </div>
      ) : null}
    </div>
  );
}

export default function CheckDuplicationPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();
  const showLeadActions = useMemo(() => canManageDuplicateLeads(), []);

  const [companyQuery, setCompanyQuery] = useState("");
  const [emailQuery, setEmailQuery] = useState("");
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(() => new Set());
  const [apiRows, setApiRows] = useState<Row[] | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const [distributeRow, setDistributeRow] = useState<Row | null>(null);
  const [distributeUserId, setDistributeUserId] = useState("");

  const debounceTimer = useRef<number | null>(null);
  const normalizedCompany = companyQuery.trim();
  const normalizedEmail = emailQuery.trim();
  const hasSearch = normalizedCompany.length > 0 || normalizedEmail.length > 0;
  const visibleRows = apiRows ?? [];

  const { data: usersData, isLoading: usersLoading } = useQuery<{ users: unknown[] }>({
    queryKey: ["/api/users", "duplicate-checker-distribute"],
    queryFn: () => apiRequestJson("GET", "/api/users"),
    enabled: showLeadActions,
    staleTime: 60_000,
  });
  const systemUsers = (usersData?.users ?? []) as Record<string, unknown>[];

  const assignMutation = useMutation({
    mutationFn: async ({ leadId, toUserId }: { leadId: string; toUserId: string }) => {
      const res = await apiRequest("POST", `/api/sales/leads/${leadId}/assign`, {
        toUserId,
        reason: "Lead distribution from Check Duplication",
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Failed to distribute lead");
      return body;
    },
    onSuccess: () => {
      toast({ title: "Lead distributed", description: "The lead has been assigned to the selected user." });
      setDistributeRow(null);
      setDistributeUserId("");
      void refetchCurrentSearch();
      queryClient.invalidateQueries({ queryKey: ["/api/sales/customers"] });
    },
    onError: (err: Error) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const refetchCurrentSearch = async () => {
    const headers = getAuthHeaders();
    if (!(headers as Record<string, string>).Authorization) return;
    const params = new URLSearchParams();
    if (companyQuery.trim()) params.set("company", companyQuery.trim());
    const { email, phone } = parseEmailOrPhone(emailQuery);
    if (email) params.set("email", email);
    if (phone) params.set("phone", phone);
    if (!params.toString()) return;
    const res = await fetch(`/api/check-duplicate?${params.toString()}`, {
      method: "GET",
      headers,
      credentials: "include",
    });
    if (!res.ok) return;
    const body = await res.json();
    setApiRows(mapDuplicateRows(body.duplicates ?? []));
  };

  const allVisibleSelected =
    visibleRows.length > 0 && visibleRows.every((r) => selectedRowIds.has(r.id));
  const someVisibleSelected =
    visibleRows.length > 0 && visibleRows.some((r) => selectedRowIds.has(r.id));

  function mapDuplicateRows(
    duplicates: Array<{
      id: string;
      drmId: string | null;
      companyName: string;
      country: string | null;
      accountName: string;
      salesPersonName: string | null;
      email: string;
      phone: string;
      createdAt?: string;
      lastBvDate?: string | null;
      lastFollowDate?: string | null;
      lastFollowUserName?: string | null;
      lastFollowDetail?: string | null;
      lastFollowStatus?: string | null;
    }>,
  ): Row[] {
    return duplicates.map((d) => ({
      id: d.id,
      drmId: d.drmId ?? undefined,
      company: d.companyName,
      country: d.country ?? "",
      holder: d.accountName,
      salePerson: d.salesPersonName ?? "-",
      email: d.email,
      mobile: d.phone,
      createdAt: d.createdAt,
      lastBvDate: d.lastBvDate,
      lastFollowDate: d.lastFollowDate,
      lastFollowUserName: d.lastFollowUserName,
      lastFollowDetail: d.lastFollowDetail,
      lastFollowStatus: d.lastFollowStatus,
    }));
  }

  useEffect(() => {
    const currentVisibleRows = apiRows ?? [];
    const visibleIds = new Set(currentVisibleRows.map((r) => r.id));
    setSelectedRowIds((prev) => {
      const next = new Set<string>();
      let changed = false;
      prev.forEach((id) => {
        if (visibleIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [apiRows]);

  useEffect(() => {
    if (!hasSearch) {
      setApiRows(null);
      setApiError(null);
      return;
    }

    if (debounceTimer.current) window.clearTimeout(debounceTimer.current);

    debounceTimer.current = window.setTimeout(async () => {
      const headers = getAuthHeaders();
      const hasToken = !!(headers as Record<string, string>).Authorization;
      if (!hasToken) {
        setApiRows(null);
        setApiError("No token found. Please login first.");
        return;
      }

      const params = new URLSearchParams();
      if (companyQuery.trim()) params.set("company", companyQuery.trim());
      const { email, phone } = parseEmailOrPhone(emailQuery);
      if (email) params.set("email", email);
      if (phone) params.set("phone", phone);

      if (!params.toString()) return;

      setIsLoading(true);
      setApiError(null);
      try {
        const res = await fetch(`/api/check-duplicate?${params.toString()}`, {
          method: "GET",
          headers,
          credentials: "include",
        });

        if (!res.ok) {
          setApiRows(null);
          if (res.status === 401) {
            setApiError("Unauthorized. Please login again.");
          } else {
            setApiError("Failed to load results.");
          }
          return;
        }

        const body = (await res.json()) as { duplicates?: Parameters<typeof mapDuplicateRows>[0] };
        setApiRows(mapDuplicateRows(body.duplicates ?? []));
      } catch {
        setApiRows(null);
        setApiError("Failed to load results.");
      } finally {
        setIsLoading(false);
      }
    }, 300);

    return () => {
      if (debounceTimer.current) window.clearTimeout(debounceTimer.current);
    };
  }, [companyQuery, emailQuery, hasSearch]);

  const onToggleAllVisible = () => {
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const r of visibleRows) next.delete(r.id);
      } else {
        for (const r of visibleRows) next.add(r.id);
      }
      return next;
    });
  };

  const onToggleRow = (id: string) => {
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="p-4 bg-[#f8fafc] min-h-screen font-sans dark:bg-zinc-950">
      <div className="mb-6 flex items-center text-[15px] font-bold tracking-tight px-2 text-slate-800 uppercase dark:text-zinc-100">
        CHECK DUPLICATION
      </div>

      <div className="bg-white rounded-[10px] shadow-sm border border-slate-100 p-6 mb-6 dark:bg-zinc-900 dark:border-zinc-800">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div>
            <label className="block text-[13px] font-semibold text-slate-600 mb-2 dark:text-zinc-300" htmlFor="companyName">
              Company Name
            </label>
            <input
              id="companyName"
              value={companyQuery}
              onChange={(e) => setCompanyQuery(e.target.value)}
              placeholder="Enter company name Or id"
              className="w-full rounded border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-700 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#059669] transition-colors dark:bg-zinc-900 dark:border-zinc-800 dark:text-zinc-400"
            />
          </div>

          <div>
            <label className="block text-[13px] font-semibold text-slate-600 mb-2 dark:text-zinc-300" htmlFor="email">
              Email
            </label>
            <input
              id="email"
              value={emailQuery}
              onChange={(e) => setEmailQuery(e.target.value)}
              placeholder="Enter e-mail/mobile no"
              className="w-full rounded border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-700 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#059669] transition-colors dark:bg-zinc-900 dark:border-zinc-800 dark:text-zinc-400"
            />
          </div>
        </div>
        {apiError ? <p className="mt-3 text-[12px] text-rose-600">{apiError}</p> : null}
      </div>

      <div className="bg-white rounded-[10px] shadow-sm border border-slate-100 p-3 dark:bg-zinc-900 dark:border-zinc-800">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#f1f5f9] border-b border-white dark:bg-zinc-800">
                <th className="py-4 px-4 text-[13px] font-bold text-slate-600 rounded-tl w-12 dark:text-zinc-300">
                  <input
                    type="checkbox"
                    aria-label="Select all rows"
                    checked={allVisibleSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = !allVisibleSelected && someVisibleSelected;
                    }}
                    onChange={onToggleAllVisible}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-[#059669] focus:ring-[#059669] dark:border-zinc-800 dark:text-zinc-400"
                  />
                </th>
                <th className="py-4 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">ID</th>
                <th className="py-4 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Company</th>
                <th className="py-4 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Holder</th>
                <th className="py-4 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Sale Person</th>
                <th className="py-4 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Email</th>
                <th className="py-4 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300 whitespace-nowrap">Created Date</th>
                <th className="py-4 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300 whitespace-nowrap">Last BV Date</th>
                <th className="py-4 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">Last Follow</th>
                <th className="py-4 px-4 text-[13px] font-bold text-slate-600 rounded-tr w-28 text-center dark:text-zinc-300">Action</th>
              </tr>
            </thead>
            <tbody>
              {hasSearch && visibleRows.length > 0 ? (
                visibleRows.map((r) => (
                  <tr key={r.id} className="border-b border-slate-50 hover:bg-slate-50/50 dark:hover:bg-zinc-800 transition-colors dark:border-zinc-800">
                    <td className="py-4 px-4 w-12 text-[13px]">
                      <input
                        type="checkbox"
                        aria-label={`Select row ${r.id}`}
                        checked={selectedRowIds.has(r.id)}
                        onChange={() => onToggleRow(r.id)}
                        className="h-3.5 w-3.5 rounded border-slate-300 text-[#059669] focus:ring-[#059669] dark:border-zinc-800 dark:text-zinc-400"
                      />
                    </td>
                    <td className="py-4 px-4 text-[13px] font-bold text-slate-600 dark:text-zinc-300">{r.drmId || "—"}</td>
                    <td className="py-4 px-4 text-[13px] font-semibold text-slate-500 uppercase dark:text-zinc-400">{r.company}</td>
                    <td className="py-4 px-4 text-[13px] font-medium text-slate-500 dark:text-zinc-400">{r.holder}</td>
                    <td className="py-4 px-4 text-[13px] font-medium text-slate-500 dark:text-zinc-400">{r.salePerson}</td>
                    <td className="py-4 px-4 text-[13px] font-medium text-slate-500 dark:text-zinc-400">{r.email}</td>
                    <td className="py-4 px-4 text-[13px] font-medium text-slate-500 whitespace-nowrap dark:text-zinc-400">{formatFollowDate(r.createdAt) || "—"}</td>
                    <td className="py-4 px-4 text-[13px] font-medium text-slate-500 whitespace-nowrap dark:text-zinc-400">{r.lastBvDate || "N/A"}</td>
                    <td className="py-4 px-4 text-[13px] font-medium text-slate-500 dark:text-zinc-400">
                      <LastFollowCell row={r} />
                    </td>
                    <td className="py-4 px-4 text-center">
                      {showLeadActions ? (
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            title="Lead distribute"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm"
                            onClick={() => {
                              setDistributeRow(r);
                              setDistributeUserId("");
                            }}
                          >
                            <Eye className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            title="Edit company details"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-sky-500 text-white hover:bg-sky-600 shadow-sm"
                            onClick={() => setLocation(`/sales/add-customer?customerId=${encodeURIComponent(r.id)}`)}
                          >
                            <Pencil className="h-4 w-4" />
                          </button>
                        </div>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={10} className="px-6 py-12 text-center text-[13px] text-slate-400 font-medium tracking-wide">
                    {isLoading ? "Searching..." : hasSearch ? "No matching records found." : "Search to check for duplications."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Dialog
        open={!!distributeRow}
        onOpenChange={(open) => {
          if (!open) {
            setDistributeRow(null);
            setDistributeUserId("");
          }
        }}
      >
        <DialogContent className="max-w-md sm:rounded-lg">
          <DialogHeader>
            <DialogTitle>Lead Distribution</DialogTitle>
          </DialogHeader>
          {distributeRow ? (
            <div className="space-y-4">
              <div>
                <label className="text-[13px] font-semibold text-slate-600 dark:text-zinc-300">Company</label>
                <Input readOnly value={distributeRow.company} className="mt-1 h-10 bg-slate-50 dark:bg-zinc-800" />
              </div>
              <div>
                <label className="text-[13px] font-semibold text-slate-600 dark:text-zinc-300">User</label>
                <div className="mt-1">
                  {usersLoading && systemUsers.length === 0 ? (
                    <div className="flex h-10 items-center gap-2 rounded-md border border-slate-200 px-3 text-[13px] text-slate-500 dark:border-zinc-800">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Loading users...
                    </div>
                  ) : (
                    <RoleGroupedUserSelect
                      users={systemUsers}
                      value={distributeUserId}
                      onChange={(val) => setDistributeUserId(val)}
                      placeholder="Search user..."
                      className="h-10 w-full text-[13px]"
                      searchPlaceholder="Search user..."
                      disabled={systemUsers.length === 0}
                    />
                  )}
                </div>
              </div>
              <Button
                className="h-10 w-full bg-emerald-600 font-bold text-white hover:bg-emerald-700"
                disabled={!distributeUserId || assignMutation.isPending}
                onClick={() =>
                  distributeUserId &&
                  assignMutation.mutate({ leadId: distributeRow.id, toUserId: distributeUserId })
                }
              >
                {assignMutation.isPending ? "Saving..." : "Save"}
              </Button>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}