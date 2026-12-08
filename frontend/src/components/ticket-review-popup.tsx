import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { apiRequestJson, queryClient } from "@/lib/queryClient";
import { MY_COMPLAINTS } from "@/lib/my-complaints-api";
import type { ComplaintDisplayTicket } from "@/lib/complaint-display";
import { ComplaintSummaryLines } from "@/components/complaint-summary-lines";

type PendingReview = ComplaintDisplayTicket & {
  priority: string;
  status: string;
  assignedTo?: { name?: string } | null;
  submittedByName?: string | null;
};

// Sticky review popup for Complaint Manager after executive submits resolution.
export function TicketReviewPopup() {
  const { toast } = useToast();

  const pendingQuery = useQuery<PendingReview[]>({
    queryKey: [MY_COMPLAINTS.pendingReview],
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    refetchOnMount: true,
  });

  const approveMutation = useMutation({
    mutationFn: async (id: string) => apiRequestJson("POST", MY_COMPLAINTS.ticketAction(id, "approve")),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [MY_COMPLAINTS.pendingReview] });
      queryClient.invalidateQueries({ queryKey: ["/api/complaint-manager/tickets"] });
      toast({ title: "Complaint closed" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to approve", description: error?.message || "Please try again", variant: "destructive" });
    },
  });

  const pending = pendingQuery.data ?? [];
  if (pending.length === 0) return null;

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-lg rounded-xl bg-background border border-border shadow-2xl">
        <div className="px-5 py-4 border-b border-border">
          <h2 className="text-[15px] font-bold">
            {pending.length === 1 ? "Complaint resolved — your review" : `${pending.length} complaints awaiting your review`}
          </h2>
          <p className="text-[12px] text-muted-foreground mt-0.5">An executive submitted a resolution. Approve to close.</p>
        </div>
        <div className="max-h-[60vh] overflow-y-auto divide-y divide-border">
          {pending.map((t) => {
            const by = t.submittedByName || t.assignedTo?.name || t.taskerName;
            return (
              <div key={t.id} className="px-5 py-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <Badge variant="outline" className="text-[10px] font-bold uppercase text-rose-600 border-rose-200">
                    {t.priority} priority
                  </Badge>
                  <Badge className="bg-emerald-50 text-emerald-700 border-none text-[10px]">Submitted</Badge>
                </div>
                <ComplaintSummaryLines ticket={t} />
                {by && (
                  <p className="text-[11px] text-muted-foreground">
                    Resolved by <span className="font-bold text-foreground">{by}</span>
                  </p>
                )}
                <Button
                  size="sm"
                  disabled={approveMutation.isPending}
                  onClick={() => approveMutation.mutate(t.id)}
                  className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold h-9"
                >
                  {approveMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4 mr-1" />}
                  OK / Approve and close
                </Button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}