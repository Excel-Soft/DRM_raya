import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, History, Inbox, Loader2, Send } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequestJson, queryClient } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { MY_COMPLAINTS } from "@/lib/my-complaints-api";
import type { ComplaintDisplayTicket } from "@/lib/complaint-display";
import { ComplaintSummaryLines } from "@/components/complaint-summary-lines";

type ComplaintTicket = ComplaintDisplayTicket & {
  status: string;
  priority: string;
};

// "My Complaints" — pending (awaiting accept) + active + history (legacy migrated).
export function ComplaintBoxWidget({ className }: { className?: string }) {
  const { toast } = useToast();
  const [submitTarget, setSubmitTarget] = useState<ComplaintTicket | null>(null);
  const [submitComment, setSubmitComment] = useState("");

  const pendingQuery = useQuery<ComplaintTicket[]>({
    queryKey: [MY_COMPLAINTS.pending],
    refetchOnWindowFocus: true,
  });
  const acceptedQuery = useQuery<ComplaintTicket[]>({
    queryKey: [MY_COMPLAINTS.accepted],
    refetchOnWindowFocus: true,
  });
  const allQuery = useQuery<ComplaintTicket[]>({
    queryKey: [MY_COMPLAINTS.all],
    refetchOnWindowFocus: true,
  });

  const pending = pendingQuery.data ?? [];
  const accepted = acceptedQuery.data ?? [];
  const all = allQuery.data ?? [];
  const history = all.filter((t) => ["Resolved", "Closed", "Failed"].includes(t.status));

  const loading = pendingQuery.isLoading || acceptedQuery.isLoading || allQuery.isLoading;

  const acceptMutation = useMutation({
    mutationFn: async (id: string) => apiRequestJson("POST", MY_COMPLAINTS.ticketAction(id, "accept")),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [MY_COMPLAINTS.pending] });
      queryClient.invalidateQueries({ queryKey: [MY_COMPLAINTS.accepted] });
      queryClient.invalidateQueries({ queryKey: [MY_COMPLAINTS.all] });
      toast({ title: "Complaint accepted" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to accept", description: error?.message || "Please try again", variant: "destructive" });
    },
  });

  const submitMutation = useMutation({
    mutationFn: async ({ id, comment }: { id: string; comment: string }) =>
      apiRequestJson("POST", MY_COMPLAINTS.ticketAction(id, "submit"), { comment }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [MY_COMPLAINTS.accepted] });
      queryClient.invalidateQueries({ queryKey: [MY_COMPLAINTS.all] });
      queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
      setSubmitTarget(null);
      setSubmitComment("");
      toast({ title: "Submitted to Complaint Manager" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to submit", description: error?.message || "Please try again", variant: "destructive" });
    },
  });

  return (
    <>
      <Card className={cn("dashboard-card overflow-hidden", className)}>
        <CardHeader className="py-4 px-6 border-b flex flex-row items-center justify-between bg-muted/5">
          <CardTitle className="text-[14px] font-bold uppercase tracking-wide">My Complaints</CardTitle>
          <Inbox className="h-4 w-4 text-emerald-500" />
        </CardHeader>
        <CardContent className="p-4 space-y-4">
          {loading ? (
            <p className="text-[12px] text-muted-foreground text-center py-6">Loading...</p>
          ) : (
            <>
              {pending.length > 0 && (
                <div className="space-y-2">
                  <p className="text-[11px] font-bold uppercase text-amber-700 dark:text-amber-400 flex items-center gap-1">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Action required ({pending.length})
                  </p>
                  {pending.map((t) => (
                    <div
                      key={t.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-md border border-amber-200/80 bg-amber-50/50 dark:bg-amber-950/20 px-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <ComplaintSummaryLines ticket={t} compact />
                      </div>
                      <Button
                        size="sm"
                        disabled={acceptMutation.isPending}
                        onClick={() => acceptMutation.mutate(t.id)}
                        className="h-8 px-3 text-[11px] bg-emerald-600 hover:bg-emerald-700 text-white font-bold shrink-0"
                      >
                        Accept
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-2">
                {pending.length > 0 && accepted.length > 0 && (
                  <p className="text-[11px] font-bold uppercase text-muted-foreground">In progress</p>
                )}
                {accepted.length === 0 && pending.length === 0 && history.length === 0 ? (
                  <p className="text-[12px] text-muted-foreground text-center py-4">No complaints assigned to you yet.</p>
                ) : (
                  accepted.map((t) => (
                    <div
                      key={t.id}
                      className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 rounded-md border border-border/50 px-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <ComplaintSummaryLines ticket={t} compact />
                      </div>
                      <div className="flex items-center gap-2 shrink-0 sm:pt-1">
                        <Badge
                          className={cn(
                            "border-none",
                            t.priority === "High" ? "bg-rose-50 text-rose-600" : "bg-slate-100 text-slate-600",
                          )}
                        >
                          {t.displayStatus || t.status}
                        </Badge>
                        {(t.status === "InProgress" || t.status === "Open") && (
                          <Button
                            size="sm"
                            disabled={submitMutation.isPending}
                            onClick={() => {
                              setSubmitComment("");
                              setSubmitTarget(t);
                            }}
                            className="h-8 px-2.5 text-[11px] bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                          >
                            <Send className="h-3.5 w-3.5 mr-1" />
                            Submit
                          </Button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>

              {history.length > 0 && (
                <div className="space-y-2 border-t border-border/60 pt-3">
                  <p className="text-[11px] font-bold uppercase text-muted-foreground flex items-center gap-1">
                    <History className="h-3.5 w-3.5" />
                    Previous complaints ({history.length})
                  </p>
                  <div className="max-h-52 overflow-y-auto space-y-2">
                    {history.slice(0, 25).map((t) => (
                      <div key={t.id} className="rounded-md border border-border/40 px-3 py-2 flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <ComplaintSummaryLines ticket={t} compact />
                        </div>
                        <Badge variant="secondary" className="text-[10px] shrink-0">{t.displayStatus || t.status}</Badge>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!submitTarget} onOpenChange={(open) => !open && setSubmitTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Submit resolved complaint</DialogTitle>
          </DialogHeader>
          {submitTarget && (
            <div className="space-y-3">
              <div className="rounded-lg border bg-muted/30 p-3">
                <ComplaintSummaryLines ticket={submitTarget} />
              </div>
              <div className="space-y-1.5">
                <label className="text-[12px] font-bold">
                  Resolution comment <span className="text-rose-600">*</span>
                </label>
                <textarea
                  value={submitComment}
                  onChange={(e) => setSubmitComment(e.target.value)}
                  rows={4}
                  className="w-full rounded-md border border-border bg-background p-2 text-[13px] resize-none focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                  placeholder="What did you do to resolve this complaint?"
                />
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="secondary" onClick={() => setSubmitTarget(null)}>
              Cancel
            </Button>
            <Button
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
              disabled={submitMutation.isPending || !submitComment.trim()}
              onClick={() => {
                if (!submitTarget) return;
                submitMutation.mutate({ id: submitTarget.id, comment: submitComment.trim() });
              }}
            >
              {submitMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Submit to Complaint Manager"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}