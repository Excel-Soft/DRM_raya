import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarCheck, CheckCircle, Clock, XCircle } from "lucide-react";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type EventOption = { id: string; name: string; eventType: string | null; eventDate: string; startTime: string | null; endTime: string | null; venue: string | null };
const OTHER = "__other__";

/**
 * Event Adjustment (2026-12-29): a person who spent the day at an event (e.g. the sales team at a
 * manager's event) asks for that day; the manager (or a HOD when there is none) approves first,
 * then the Account Manager. Approved days are marked Present in attendance.
 */
type EventAdj = {
  id: string;
  workDate: string;
  eventName: string;
  details: string | null;
  status: "Pending" | "Manager Approved" | "Approved" | "Rejected" | "Cancelled";
  decisionNote: string | null;
  userName: string;
  attendanceId: string | null;
  department: string | null;
  branch: string | null;
  approverId: string | null;
  approverName: string;
  managerDecidedByName: string | null;
  accountDecidedByName: string | null;
  dayAttendance: string | null;
};

const MINE_KEY = ["/api/event-adjustments/mine"];
const TEAM_KEY = (s: string) => ["/api/event-adjustments/to-approve", s];

const pkToday = () => new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
function fmtDate(d: string) {
  const [y, m, day] = d.split("-").map(Number);
  return new Date(y, m - 1, day).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", weekday: "short" });
}

function StatusBadge({ status }: { status: EventAdj["status"] }) {
  const map = {
    Pending: { cls: "bg-amber-100 text-amber-800", Icon: Clock, label: "Pending (Manager)" },
    "Manager Approved": { cls: "bg-blue-100 text-blue-800", Icon: Clock, label: "Pending (Accounts)" },
    Approved: { cls: "bg-emerald-100 text-emerald-800", Icon: CheckCircle, label: "Approved" },
    Rejected: { cls: "bg-red-100 text-red-800", Icon: XCircle, label: "Rejected" },
    Cancelled: { cls: "bg-slate-100 text-slate-600", Icon: XCircle, label: "Cancelled" },
  } as const;
  const c = map[status] ?? map.Pending;
  return (
    <Badge variant="outline" className={`${c.cls} gap-1 border-transparent whitespace-nowrap`}>
      <c.Icon className="h-3 w-3" />
      {c.label}
    </Badge>
  );
}

function Trail({ r }: { r: EventAdj }) {
  const parts = [
    r.managerDecidedByName ? `Manager: ${r.managerDecidedByName}` : null,
    r.accountDecidedByName ? `Accounts: ${r.accountDecidedByName}` : null,
  ].filter(Boolean);
  return (
    <>
      {parts.length ? <p className="mt-1 text-xs text-muted-foreground">{parts.join(" · ")}</p> : null}
      {r.decisionNote ? <p className="mt-1 text-xs text-muted-foreground">{r.decisionNote}</p> : null}
    </>
  );
}

function TableSkeleton() {
  return (
    <div className="space-y-2">
      {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-9 w-full" />)}
    </div>
  );
}

async function jsonOrThrow(res: Response) {
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(extractApiError(json, res.status));
  return json;
}

export function EventAdjustmentPanel() {
  const { toast } = useToast();
  const [workDate, setWorkDate] = useState("");
  const [eventName, setEventName] = useState("");
  const [eventId, setEventId] = useState(""); // drm.events id, OTHER = type the name
  const eventsQ = useQuery<{ items: EventOption[] }>({ queryKey: ["/api/event-adjustments/events"] });
  const picked = (eventsQ.data?.items ?? []).find((e) => e.id === eventId);
  const [details, setDetails] = useState("");
  const [teamStatus, setTeamStatus] = useState<"Pending" | "all">("Pending");
  const [notes, setNotes] = useState<Record<string, string>>({});

  const mine = useQuery<{ items: EventAdj[]; approverName: string }>({ queryKey: MINE_KEY });
  const team = useQuery<{ items: EventAdj[]; canApprove: boolean }>({
    queryKey: TEAM_KEY(teamStatus),
    queryFn: async () => jsonOrThrow(await apiRequest("GET", `/api/event-adjustments/to-approve?status=${teamStatus}`)),
  });

  const submit = useMutation({
    mutationFn: async () => jsonOrThrow(await apiRequest("POST", "/api/event-adjustments", { workDate, eventName, details, eventId: eventId && eventId !== OTHER ? eventId : undefined })),
    onSuccess: () => {
      toast({ title: "Request submitted", description: `Sent to ${mine.data?.approverName || "your manager"}, then Accounts.` });
      setWorkDate(""); setEventName(""); setEventId(""); setDetails("");
      queryClient.invalidateQueries({ queryKey: MINE_KEY });
    },
    onError: (e: any) => toast({ title: "Could not submit", description: e.message, variant: "destructive" }),
  });
  const cancel = useMutation({
    mutationFn: async (id: string) => jsonOrThrow(await apiRequest("PATCH", `/api/event-adjustments/${id}/cancel`)),
    onSuccess: () => { toast({ title: "Request cancelled" }); queryClient.invalidateQueries({ queryKey: MINE_KEY }); },
    onError: (e: any) => toast({ title: "Could not cancel", description: e.message, variant: "destructive" }),
  });
  const decide = useMutation({
    mutationFn: async ({ id, decision }: { id: string; decision: "approve" | "reject" }) =>
      jsonOrThrow(await apiRequest("PATCH", `/api/event-adjustments/${id}/decide`, { decision, note: notes[id] || "" })),
    onSuccess: (d: any) => {
      toast({ title: d?.status === "Manager Approved" ? "Approved — sent to Accounts" : d?.status === "Approved" ? "Approved — marked Present" : "Request rejected" });
      queryClient.invalidateQueries({ queryKey: ["/api/event-adjustments/to-approve"] });
    },
    onError: (e: any) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });

  const canSubmit = !submit.isPending && (picked ? true : eventId === OTHER && !!workDate && eventName.trim().length > 0);
  const teamItems = team.data?.items ?? [];
  const teamPager = usePager(teamItems);
  const minePager = usePager(mine.data?.items ?? []);
  const showTeam = !!team.data?.canApprove || teamItems.length > 0;

  return (
    <div className="space-y-6">
      {team.isLoading ? (
        <Card><CardContent className="pt-6"><TableSkeleton /></CardContent></Card>
      ) : showTeam ? (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="text-lg">Event Requests to Approve</CardTitle>
              <CardDescription>Manager approves first, then the Account Manager.</CardDescription>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant={teamStatus === "Pending" ? "default" : "outline"} onClick={() => setTeamStatus("Pending")}>Waiting for me</Button>
              <Button size="sm" variant={teamStatus === "all" ? "default" : "outline"} onClick={() => setTeamStatus("all")}>All</Button>
            </div>
          </CardHeader>
          <CardContent>
            {teamItems.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                {teamStatus === "Pending" ? "Nothing waiting for you." : "No event requests."}
              </p>
            ) : (
              <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Employee</TableHead>
                      <TableHead>Date</TableHead>
                                            <TableHead>Event</TableHead>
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
                        <TableCell className="whitespace-nowrap">
                          {fmtDate(r.workDate)}
                          {r.dayAttendance ? <div className="text-xs text-muted-foreground">Attendance that day: {r.dayAttendance}</div> : null}
                        </TableCell>
                        <TableCell className="max-w-[360px] whitespace-pre-wrap text-sm">
                          <div className="font-medium">{r.eventName}</div>
                          {r.details ? <div className="text-xs text-muted-foreground">{r.details}</div> : null}
                        </TableCell>
                        <TableCell><StatusBadge status={r.status} /><Trail r={r} /></TableCell>
                        <TableCell className="text-right">
                          {r.status === "Pending" || r.status === "Manager Approved" ? (
                            <div className="flex min-w-[230px] flex-col items-end gap-2">
                              <Input placeholder="Note (optional)" className="h-8 text-xs" value={notes[r.id] ?? ""}
                                onChange={(e) => setNotes((n) => ({ ...n, [r.id]: e.target.value }))} />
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
            <CalendarCheck className="h-5 w-5 text-emerald-600" />
            Ask for Event Adjustment
          </CardTitle>
          <CardDescription>
            Spent the day at an event (e.g. the team at a manager's event)? It goes to{" "}
            <span className="font-medium text-foreground">{mine.isLoading ? "…" : mine.data?.approverName || "HOD"}</span>, then the
            Account Manager. Once approved, that day is marked Present in your attendance.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 md:grid-cols-[minmax(0,360px)_200px_1fr]">
            <div className="space-y-2">
              <Label>Event *</Label>
              <Select value={eventId} onValueChange={(v) => {
                setEventId(v);
                const ev = (eventsQ.data?.items ?? []).find((e) => e.id === v);
                if (ev) { setEventName(ev.name); setWorkDate(ev.eventDate); } else { setEventName(""); }
              }}>
                <SelectTrigger><SelectValue placeholder={eventsQ.isLoading ? "Loading events…" : "Select the event"} /></SelectTrigger>
                <SelectContent className="max-h-[320px]">
                  {(eventsQ.data?.items ?? []).map((e) => (
                    <SelectItem key={e.id} value={e.id}>
                      {e.name} · {fmtDate(e.eventDate)}{e.venue ? ` · ${e.venue.slice(0, 40)}` : ""}
                    </SelectItem>
                  ))}
                  <SelectItem value={OTHER}>Other (not in the list)</SelectItem>
                </SelectContent>
              </Select>
              {eventId === OTHER ? (
                <Input id="event-name" maxLength={300} value={eventName} onChange={(e) => setEventName(e.target.value)}
                  placeholder="Event name" />
              ) : picked ? (
                <p className="text-xs text-muted-foreground">
                  {[picked.eventType, picked.startTime && picked.endTime ? `${picked.startTime}–${picked.endTime}` : null, picked.venue].filter(Boolean).join(" · ")}
                </p>
              ) : null}
            </div>
            <div className="space-y-2">
              <Label htmlFor="event-date">Date *</Label>
              <Input id="event-date" type="date" max={pkToday()} value={workDate} disabled={!!picked}
                onChange={(e) => setWorkDate(e.target.value)} />
              {picked ? <p className="text-xs text-muted-foreground">Event date</p> : null}
            </div>
            <div className="space-y-2">
              <Label htmlFor="event-details">Details</Label>
              <Textarea id="event-details" rows={3} className="resize-y" value={details} onChange={(e) => setDetails(e.target.value)}
                placeholder="Where, with whom, what you did (optional)" />
            </div>
          </div>
          <div className="mt-4 flex justify-end">
            <Button onClick={() => submit.mutate()} disabled={!canSubmit} className="bg-emerald-600 hover:bg-emerald-700">
              {submit.isPending ? "Submitting…" : "Submit Request"}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-lg">My Event Requests</CardTitle></CardHeader>
        <CardContent>
          {mine.isLoading ? (
            <TableSkeleton />
          ) : (mine.data?.items ?? []).length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No requests yet.</p>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                                        <TableHead>Event</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {minePager.slice.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell className="whitespace-nowrap font-medium">{fmtDate(r.workDate)}</TableCell>
                      <TableCell className="max-w-[380px] whitespace-pre-wrap text-sm">
                        <div className="font-medium">{r.eventName}</div>
                        {r.details ? <div className="text-xs text-muted-foreground">{r.details}</div> : null}
                      </TableCell>
                      <TableCell><StatusBadge status={r.status} /><Trail r={r} /></TableCell>
                      <TableCell className="text-right">
                        {r.status === "Pending" ? (
                          <Button size="sm" variant="outline" disabled={cancel.isPending} onClick={() => cancel.mutate(r.id)}>Cancel</Button>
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
