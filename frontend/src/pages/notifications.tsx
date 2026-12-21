import { useState } from "react";
import { useLocation } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Bell, CheckCheck, Clock } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequest } from "@/lib/queryClient";
import { resolveNotificationLink } from "@/lib/notification-link";
import { cn } from "@/lib/utils";

/**
 * All Activity — full notification history for the logged-in user ("View All Activity" in the bell).
 * Backend: GET /api/notifications/all?page=&pageSize=&status=unread
 */

type Notif = {
  id: string;
  message: string;
  type: string;
  readStatus: string;
  link?: string | null;
  targetUrl?: string | null;
  createdAt: string;
};

type HistoryResponse = { data: Notif[]; page: number; pageSize: number; total: number; unread: number };

const PAGE_SIZE = 25;

function dotClass(type: string) {
  if (type === "ERROR") return "bg-red-500";
  if (type === "WARNING") return "bg-orange-500";
  if (type === "SUCCESS") return "bg-emerald-500";
  return "bg-blue-500";
}

function formatWhen(value: string) {
  try {
    return new Date(value).toLocaleString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  } catch {
    return "";
  }
}

export default function NotificationsPage() {
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [page, setPage] = useState(1);

  const { data, isLoading, isFetching } = useQuery<HistoryResponse>({
    queryKey: ["/api/notifications/all", filter, page],
    queryFn: async () => {
      const qs = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (filter === "unread") qs.set("status", "unread");
      const res = await apiRequest("GET", `/api/notifications/all?${qs.toString()}`);
      return res.json();
    },
    placeholderData: (prev) => prev,
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
    queryClient.invalidateQueries({ queryKey: ["/api/notifications/all"] });
  };

  const markRead = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("PUT", `/api/notifications/${id}/read`);
    },
    onSuccess: refresh,
  });

  const markAll = useMutation({
    mutationFn: async () => {
      await apiRequest("PUT", "/api/notifications/read-all");
    },
    onSuccess: refresh,
  });

  const rows = data?.data ?? [];
  const total = data?.total ?? 0;
  const unread = data?.unread ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const open = (n: Notif) => {
    if (n.readStatus === "UNREAD") markRead.mutate(n.id);
    const link = resolveNotificationLink(n);
    if (!link) return;
    if (link.startsWith("http")) window.location.href = link;
    else setLocation(link);
  };

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-4xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-zinc-100">All Activity</h1>
          <p className="text-sm text-slate-500">Every notification sent to you, newest first.</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-md border bg-white dark:bg-zinc-900 p-0.5">
            {(["all", "unread"] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => {
                  setFilter(f);
                  setPage(1);
                }}
                className={cn(
                  "px-3 py-1 text-sm rounded font-medium transition-colors",
                  filter === f ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-100 dark:text-zinc-300",
                )}
              >
                {f === "all" ? "All" : `Unread${unread ? ` (${unread})` : ""}`}
              </button>
            ))}
          </div>
          <Button size="sm" variant="outline" disabled={!unread || markAll.isPending} onClick={() => markAll.mutate()}>
            <CheckCheck className="h-4 w-4 mr-1" /> Mark all read
          </Button>
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="divide-y">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="p-4 flex gap-3">
                  <Skeleton className="h-2.5 w-2.5 rounded-full mt-1.5" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-4 w-3/4" />
                    <Skeleton className="h-3 w-32" />
                  </div>
                </div>
              ))}
            </div>
          ) : rows.length === 0 ? (
            <div className="p-12 text-center flex flex-col items-center gap-2">
              <div className="h-12 w-12 rounded-full bg-slate-50 flex items-center justify-center dark:bg-zinc-900">
                <Bell className="h-6 w-6 text-slate-300" />
              </div>
              <p className="text-sm text-slate-500 font-medium">
                {filter === "unread" ? "No unread notifications" : "No notifications yet"}
              </p>
            </div>
          ) : (
            <div className={cn("divide-y", isFetching && "opacity-70")}>
              {rows.map((n) => {
                const isUnread = n.readStatus === "UNREAD";
                const link = n.link || n.targetUrl;
                return (
                  <div
                    key={n.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => open(n)}
                    onKeyDown={(e) => e.key === "Enter" && open(n)}
                    className={cn(
                      "p-4 flex items-start gap-3 cursor-pointer transition-colors",
                      isUnread ? "bg-blue-50/40 hover:bg-blue-50" : "hover:bg-slate-50 dark:hover:bg-zinc-900",
                    )}
                  >
                    <span className={cn("mt-1.5 h-2.5 w-2.5 rounded-full shrink-0", dotClass(n.type))} />
                    <div className="flex-1 min-w-0 space-y-1">
                      <p className={cn("text-sm leading-snug", isUnread ? "font-bold text-slate-900 dark:text-zinc-100" : "text-slate-600 dark:text-zinc-300")}>
                        {n.message}
                      </p>
                      <p className="text-xs text-slate-400 flex items-center gap-1">
                        <Clock className="h-3 w-3" /> {formatWhen(n.createdAt)}
                        {isUnread && <Badge variant="outline" className="ml-2 text-[10px] py-0">New</Badge>}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {isUnread && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            markRead.mutate(n.id);
                          }}
                          className="text-xs text-blue-600 hover:underline"
                        >
                          Mark read
                        </button>
                      )}
                      {link && (
                        <span className="bg-blue-100 text-blue-700 p-1 rounded" title="Open">
                          <ArrowRight className="h-3.5 w-3.5" />
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {total > PAGE_SIZE && (
        <div className="flex items-center justify-between text-sm text-slate-600">
          <span>
            Page {page} of {pages} · {total} notifications
          </span>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              Previous
            </Button>
            <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
