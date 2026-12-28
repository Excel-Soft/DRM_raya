import { useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle, Clock, XCircle } from "lucide-react";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { PagerBar, usePager } from "@/components/list-pager";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

/**
 * Leaves of other people on the Leave page (2026-12-28): admin / HOD / Account Manager see
 * everyone's, a manager sees their team's (GET /api/admin/leaves is scoped on the server).
 * Pending ones can be approved / rejected here.
 */
export type TeamLeave = {
  id: string;
  userId: string;
  userName: string | null;
  fromDate: string;
  toDate: string;
  leaveType: string | null;
  purpose: string | null;
  description: string | null;
  duration: string | null;
  time: string | null;
  alternative: string | null;
  status: string;
  rejectionReason: string | null;
  createdAt: string;
};


function fmt(d: string) {
  const x = new Date(d);
  return Number.isNaN(x.getTime()) ? "-" : x.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

function StatusBadge({ status }: { status: string }) {
  const s = (status || "Pending").toLowerCase();
  const cfg = s === "approved"
    ? { cls: "bg-emerald-100 text-emerald-800", Icon: CheckCircle }
    : s === "rejected" || s === "cancelled"
      ? { cls: "bg-red-100 text-red-800", Icon: XCircle }
      : { cls: "bg-amber-100 text-amber-800", Icon: Clock };
  return (
    <Badge variant="outline" className={`${cfg.cls} gap-1 border-transparent`}>
      <cfg.Icon className="h-3 w-3" />
      {status}
    </Badge>
  );
}

export function TeamLeavesPanel({ data, isLoading, seesAll }: { data: TeamLeave[] | undefined; isLoading: boolean; seesAll: boolean }) {
  const { toast } = useToast();
  const [status, setStatus] = useState<"Pending" | "all">("Pending");
  const [search, setSearch] = useState("");

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data ?? []).filter((r) =>
      (status === "all" || String(r.status).toLowerCase() === "pending") &&
      (!q || [r.userName, r.purpose, r.description, r.leaveType].some((v) => String(v ?? "").toLowerCase().includes(q))),
    );
  }, [data, status, search]);
  const pager = usePager(rows);
  const pendingCount = useMemo(() => (data ?? []).filter((r) => String(r.status).toLowerCase() === "pending").length, [data]);

  const decide = useMutation({
    mutationFn: async ({ id, approve }: { id: string; approve: boolean }) => {
      const res = await apiRequest("PATCH", `/api/leaves/${id}/${approve ? "approve" : "reject"}`, approve ? undefined : { reason: "" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || json?.error || `Request failed (${res.status})`);
    },
    onSuccess: (_d, v) => {
      toast({ title: v.approve ? "Leave approved" : "Leave rejected" });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/leaves"] });
    },
    onError: (e: any) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <CardTitle className="text-lg">{seesAll ? "All Leave Requests" : "Team Leave Requests"}</CardTitle>
          <CardDescription>
            {seesAll ? "Everyone's leave requests." : "Leave requests of your team members."} {pendingCount} pending.
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input placeholder="Search name / purpose" className="h-9 w-56" value={search}
            onChange={(e) => { setSearch(e.target.value); }} />
          <Button size="sm" variant={status === "Pending" ? "default" : "outline"} onClick={() => { setStatus("Pending"); }}>
            Pending ({pendingCount})
          </Button>
          <Button size="sm" variant={status === "all" ? "default" : "outline"} onClick={() => { setStatus("all"); }}>
            All
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}
          </div>
        ) : rows.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {status === "Pending" ? "No pending leave requests." : "No leave requests found."}
          </p>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Employee</TableHead>
                  <TableHead>Dates</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Purpose / Detail</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pager.slice.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-medium">{r.userName || "-"}</TableCell>
                    <TableCell className="whitespace-nowrap text-sm">
                      {fmt(r.fromDate)}{fmt(r.toDate) !== fmt(r.fromDate) ? ` – ${fmt(r.toDate)}` : ""}
                      <div className="text-xs text-muted-foreground">{r.duration || "Full Day"}{r.time ? ` · ${r.time}` : ""}</div>
                    </TableCell>
                    <TableCell className="text-sm">{r.leaveType || "-"}</TableCell>
                    <TableCell className="max-w-[380px] text-sm">
                      <div>{r.purpose || "-"}</div>
                      {r.description && r.description !== r.purpose ? (
                        <div className="text-xs text-muted-foreground whitespace-pre-wrap">{r.description}</div>
                      ) : null}
                      {r.alternative ? <div className="text-xs text-muted-foreground">Alternative: {r.alternative}</div> : null}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={r.status} />
                      {r.rejectionReason ? <div className="mt-1 text-xs text-muted-foreground">{r.rejectionReason}</div> : null}
                    </TableCell>
                    <TableCell className="text-right">
                      {String(r.status).toLowerCase() === "pending" ? (
                        <div className="flex justify-end gap-2">
                          <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700" disabled={decide.isPending}
                            onClick={() => decide.mutate({ id: r.id, approve: true })}>Approve</Button>
                          <Button size="sm" variant="destructive" disabled={decide.isPending}
                            onClick={() => decide.mutate({ id: r.id, approve: false })}>Reject</Button>
                        </div>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <PagerBar pager={pager} />
          </>
        )}
      </CardContent>
    </Card>
  );
}
