import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiRequestJson } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

/**
 * Product Posting "Complete Task" modal (old DRM): the manager's review of a task the executive
 * submitted (auto-approved into Completed Projects).
 *   Status = Complete -> the task is sent to QA (POST /api/pms/tasks/:id/send-to-qa).
 *   Status = Changing -> the submission is rejected: back to the same executive for rework, with a
 *                        notification (POST /api/pms/tasks/:id/manager-changing).
 */
export const PP_STAGES = ["Design", "Development", "Data Feeding"];

export type PpCompleteTaskTarget = { taskId: string; company: string; project: string } | null;

export function PpCompleteTaskModal({
  target,
  onClose,
  onDone,
}: {
  target: PpCompleteTaskTarget;
  onClose: () => void;
  onDone: () => void;
}) {
  const { toast } = useToast();
  const [status, setStatus] = useState<"" | "complete" | "changing">("");
  const [stage, setStage] = useState("");
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (target) {
      setStatus("");
      setStage("");
      setReason("");
    }
  }, [target]);

  const { data: filesRes, isLoading: linksLoading } = useQuery<{ data?: any[] }>({
    queryKey: [`/api/tasks/${target?.taskId}/files`, "pp-complete"],
    enabled: !!target?.taskId,
    queryFn: () => apiRequestJson("GET", `/api/tasks/${target!.taskId}/files`),
  });
  const links = (filesRes?.data || [])
    .filter((f: any) => !f.fileUrl && !f.file_url && String(f.description || "").trim())
    .map((f: any) => String(f.description).trim());

  const save = useMutation({
    mutationFn: async () => {
      if (!target) return;
      if (status === "complete") {
        return apiRequestJson("POST", `/api/pms/tasks/${target.taskId}/send-to-qa`, { stage: stage || undefined });
      }
      return apiRequestJson("POST", `/api/pms/tasks/${target.taskId}/manager-changing`, {
        reason: reason.trim(),
        stage: stage || undefined,
      });
    },
    onSuccess: () => {
      toast(
        status === "complete"
          ? { title: "Sent to QA", description: "The project moved to QA." }
          : { title: "Sent back for changes", description: "The executive has been notified and the task is back with them." },
      );
      onDone();
      onClose();
    },
    onError: (e: any) => toast({ title: "Could not save", description: e?.message || "Please try again.", variant: "destructive" }),
  });

  const canSave = !!status && (status === "complete" || reason.trim().length > 0) && !save.isPending;
  const label = "text-[13px] font-semibold text-gray-600 dark:text-zinc-300";

  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>Complete Task</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className={label}>Company</label>
            <Input value={target?.company || ""} readOnly className="bg-slate-100 dark:bg-zinc-800" />
          </div>
          <div className="space-y-1.5">
            <label className={label}>Status</label>
            <Select value={status} onValueChange={(v) => setStatus(v as any)}>
              <SelectTrigger><SelectValue placeholder="Choose..." /></SelectTrigger>
              <SelectContent>
                <SelectItem value="complete">Complete</SelectItem>
                <SelectItem value="changing">Changing</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <label className={label}>Stage</label>
            <Select value={stage} onValueChange={setStage}>
              <SelectTrigger><SelectValue placeholder="Choose..." /></SelectTrigger>
              <SelectContent>
                {PP_STAGES.map((s) => (
                  <SelectItem key={s} value={s}>{s}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {status === "changing" && (
            <div className="space-y-1.5">
              <label className={label}>What needs to change *</label>
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Tell the executive what to fix..."
                className="w-full border border-gray-200 rounded min-h-[70px] p-3 text-[13px] outline-none focus:ring-1 focus:ring-emerald-500 bg-transparent dark:border-zinc-800"
              />
            </div>
          )}
          <div className="space-y-1.5">
            <label className={label}>Links ({links.length})</label>
            <textarea
              readOnly
              value={linksLoading ? "Loading links..." : links.join("\n") || "No links submitted."}
              className="w-full border border-gray-200 rounded min-h-[110px] max-h-[220px] p-3 text-[12px] bg-slate-50 dark:bg-zinc-900 dark:border-zinc-800"
            />
          </div>
          <div className="flex justify-end gap-3 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded text-[13px] font-bold text-gray-600 bg-gray-100 hover:bg-gray-200 dark:bg-zinc-800 dark:text-zinc-300"
            >
              Close
            </button>
            <button
              type="button"
              disabled={!canSave}
              onClick={() => save.mutate()}
              className="bg-[#00a65a] hover:bg-[#008d4c] disabled:opacity-50 text-white px-5 py-2 rounded text-[13px] font-bold"
            >
              {save.isPending ? "Saving..." : "Save"}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
