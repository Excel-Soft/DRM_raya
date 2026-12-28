import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle, Clock, Laptop, Paperclip, XCircle } from "lucide-react";
import { apiRequest, extractApiError, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PagerBar, usePager } from "@/components/list-pager";
import { Textarea } from "@/components/ui/textarea";

/**
 * Remote Application (2026-12-28): apply for any past date worked remotely with a report;
 * the manager (or a HOD when there is no manager) approves and the day becomes
 * Present (Remote). Every remote day is its own request.
 */
type RemoteApp = {
  id: string;
  workDate: string;
  report: string | null;
  attachmentUrl: string | null;
  attachmentName: string | null;
  status: "Pending" | "Approved" | "Rejected" | "Cancelled";
  decisionNote: string | null;
  createdAt: string;
  decidedAt: string | null;
  userName: string;
  attendanceId: string | null;
  department: string | null;
  branch: string | null;
  approverName: string;
  decidedByName: string | null;
};

const MINE_KEY = ["/api/remote-applications/mine"];
const TEAM_KEY = (status: string) => ["/api/remote-applications/to-approve", status];

function pkToday(): string {
  return new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
}

function fmtDate(d: string) {
  const [y, m, day] = d.split("-").map(Number);
  return new Date(y, m - 1, day).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", weekday: "short" });
}

function StatusBadge({ status }: { status: RemoteApp["status"] }) {
  const map = {
    Pending: { cls: "bg-amber-100 text-amber-800", Icon: Clock },
    Approved: { cls: "bg-emerald-100 text-emerald-800", Icon: CheckCircle },
    Rejected: { cls: "bg-red-100 text-red-800", Icon: XCircle },
    Cancelled: { cls: "bg-slate-100 text-slate-600", Icon: XCircle },
  } as const;
  const { cls, Icon } = map[status] ?? map.Pending;
  return (
    <Badge variant="outline" className={`${cls} gap-1 border-transparent`}>
      <Icon className="h-3 w-3" />
      {status === "Approved" ? "Approved (Present)" : status}
    </Badge>
  );
}

function ReportCell({ r }: { r: RemoteApp }) {
  return (
    <div className="max-w-[420px] space-y-1">
      {r.report ? <p className="whitespace-pre-wrap text-sm">{r.report}</p> : null}
      {r.attachmentUrl ? (
        <a href={r.attachmentUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline">
          <Paperclip className="h-3 w-3" />
          {r.attachmentName || "Report file"}
        </a>
      ) : null}
    </div>
  );
}

function TableSkeleton({ cols }: { cols: number }) {
  return (
    <div className="space-y-2">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="flex gap-3">
          {Array.from({ length: cols }).map((__, j) => (
            <Skeleton key={j} className="h-8 flex-1" />
          ))}
        </div>
      ))}
    </div>
  );
}

export function RemoteApplicationPanel() {
  const { toast } = useToast();
  const [workDate, setWorkDate] = useState("");
  const [report, setReport] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [teamStatus, setTeamStatus] = useState<"Pending" | "all">("Pending");
  const [notes, setNotes] = useState<Record<string, string>>({});

  const mine = useQuery<{ items: RemoteApp[]; approverName: string }>({ queryKey: MINE_KEY });
  const team = useQuery<{ items: RemoteApp[]; canApprove: boolean }>({
    queryKey: TEAM_KEY(teamStatus),
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/remote-applications/to-approve?status=${teamStatus}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(json, res.status));
      return json;
    },
  });

  const submit = useMutation({
    mutationFn: async () => {
      const fd = new FormData();
      fd.append("workDate", workDate);
      fd.append("report", report);
      if (file) fd.append("file", file);
      const res = await apiRequest("POST", "/api/remote-applications", fd);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(json, res.status));
      return json;
    },
    onSuccess: () => {
      toast({ title: "Remote application submitted", description: `Sent to ${mine.data?.approverName || "your manager"} for approval.` });
      setWorkDate("");
      setReport("");
      setFile(null);
      setFileKey((k) => k + 1);
      queryClient.invalidateQueries({ queryKey: MINE_KEY });
    },
    onError: (e: any) => toast({ title: "Could not submit", description: e.message, variant: "destructive" }),
  });

  const cancel = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("PATCH", `/api/remote-applications/${id}/cancel`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(json, res.status));
    },
    onSuccess: () => {
      toast({ title: "Application cancelled" });
      queryClient.invalidateQueries({ queryKey: MINE_KEY });
    },
    onError: (e: any) => toast({ title: "Could not cancel", description: e.message, variant: "destructive" }),
  });

  const decide = useMutation({
    mutationFn: async ({ id, decision }: { id: string; decision: "approve" | "reject" }) => {
      const res = await apiRequest("PATCH", `/api/remote-applications/${id}/decide`, { decision, note: notes[id] || "" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(json, res.status));
    },
    onSuccess: (_d, v) => {
      toast({ title: v.decision === "approve" ? "Approved: the day is marked Present (Remote)" : "Application rejected" });
      queryClient.invalidateQueries({ queryKey: ["/api/remote-applications/to-approve"] });
    },
    onError: (e: any) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });

  const canSubmit = !!workDate && (report.trim().length > 0 || !!file) && !submit.isPending;
  const teamItems = team.data?.items ?? [];
  const teamPager = usePager(teamItems);
  const minePager = usePager(mine.data?.items ?? []);
  const showTeam = !!team.data?.canApprove || teamItems.length > 0;

  return (
    <div className="space-y-6">
      {team.isLoading ? (
        <Card><CardContent className="pt-6"><TableSkeleton cols={5} /></CardContent></Card>
      ) : showTeam ? (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="text-lg">Team Remote Applications</CardTitle>
              <CardDescription>
                Remote requests waiting for you (people with no manager come to the HOD; Admin sees everyone's).
              </CardDescription>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant={teamStatus === "Pending" ? "default" : "outline"} onClick={() => setTeamStatus("Pending")}>Pending</Button>
              <Button size="sm" variant={teamStatus === "all" ? "default" : "outline"} onClick={() => setTeamStatus("all")}>All</Button>
            </div>
          </CardHeader>
          <CardContent>
            {teamItems.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                {teamStatus === "Pending" ? "No pending remote applications." : "No remote applications."}
              </p>
            ) : (
              <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Employee</TableHead>
                      <TableHead>Date</TableHead>
                      <TableHead>Report</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Decision</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {teamPager.slice.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell>
                          <div className="font-medium">{r.userName}</div>
                          <div className="text-xs text-muted-foreground">
                            {[r.attendanceId && `Att ${r.attendanceId}`, r.department, r.branch].filter(Boolean).join(" · ")}
                          </div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">{fmtDate(r.workDate)}</TableCell>
                        <TableCell><ReportCell r={r} /></TableCell>
                        <TableCell>
                          <StatusBadge status={r.status} />
                          {r.decidedByName && r.status !== "Pending" ? (
                            <p className="mt-1 text-xs text-muted-foreground">by {r.decidedByName}{r.decisionNote ? `: ${r.decisionNote}` : ""}</p>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-right">
                          {r.status === "Pending" ? (
                            <div className="flex min-w-[240px] flex-col items-end gap-2">
                              <Input
                                placeholder="Note (optional)"
                                className="h-8 text-xs"
                                value={notes[r.id] ?? ""}
                                onChange={(e) => setNotes((n) => ({ ...n, [r.id]: e.target.value }))}
                              />
                              <div className="flex gap-2">
                                <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700" disabled={decide.isPending}
                                  onClick={() => decide.mutate({ id: r.id, decision: "approve" })}>Approve</Button>
                                <Button size="sm" variant="destructive" disabled={decide.isPending}
                                  onClick={() => decide.mutate({ id: r.id, decision: "reject" })}>Reject</Button>
                              </div>
                            </div>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <PagerBar pager={teamPager} />
              </>
            )}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <Laptop className="h-5 w-5 text-emerald-600" />
            Apply for a Remote Day
          </CardTitle>
          <CardDescription>
            Worked remotely? Apply for that date with your work report. It goes to{" "}
            <span className="font-medium text-foreground">{mine.isLoading ? "…" : mine.data?.approverName || "HOD"}</span>; once
            approved, the day is counted as Present (Remote).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 md:grid-cols-[220px_1fr]">
            <div className="space-y-2">
              <Label htmlFor="remote-date">Remote date *</Label>
              <Input id="remote-date" type="date" max={pkToday()} value={workDate} onChange={(e) => setWorkDate(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="remote-report">Work report *</Label>
              <Textarea
                id="remote-report"
                rows={4}
                className="resize-y"
                placeholder="What did you work on that day?"
                value={report}
                onChange={(e) => setReport(e.target.value)}
              />
              <div className="flex flex-wrap items-center gap-3">
                <Input
                  key={fileKey}
                  type="file"
                  className="max-w-xs"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
                <span className="text-xs text-muted-foreground">Attach the report file (optional if you wrote the report above, max 10 MB).</span>
              </div>
            </div>
          </div>
          <div className="mt-4 flex justify-end">
            <Button onClick={() => submit.mutate()} disabled={!canSubmit} className="bg-emerald-600 hover:bg-emerald-700">
              {submit.isPending ? "Submitting…" : "Submit Remote Application"}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">My Remote Applications</CardTitle>
        </CardHeader>
        <CardContent>
          {mine.isLoading ? (
            <TableSkeleton cols={5} />
          ) : (mine.data?.items ?? []).length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No remote applications yet.</p>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Report</TableHead>
                    <TableHead>Approver</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {minePager.slice.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell className="whitespace-nowrap font-medium">{fmtDate(r.workDate)}</TableCell>
                      <TableCell><ReportCell r={r} /></TableCell>
                      <TableCell className="whitespace-nowrap text-sm">{r.decidedByName || r.approverName}</TableCell>
                      <TableCell>
                        <StatusBadge status={r.status} />
                        {r.decisionNote ? <p className="mt-1 text-xs text-muted-foreground">{r.decisionNote}</p> : null}
                      </TableCell>
                      <TableCell className="text-right">
                        {r.status === "Pending" ? (
                          <Button size="sm" variant="outline" disabled={cancel.isPending} onClick={() => cancel.mutate(r.id)}>
                            Cancel
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <PagerBar pager={minePager} />
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
