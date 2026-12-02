import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiRequestJson } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

/**
 * Predefined tasks ("Predefine Task" in the old DRM PMS): reusable task names with a set time and
 * detail per department (drm.task_templates). Managers create them in PredefineTaskModal; the
 * Add Task form's title field (PredefinedTaskTitleInput) lists the project's department's
 * templates and fills time + detail on pick, while still allowing a custom title.
 */

export type TaskTemplate = {
  id: string;
  name: string;
  time: number; // minutes
  detail: string | null;
  repeatDaily: number;
  department: string | null;
  groupName: string | null;
};

export const TEMPLATE_DEPARTMENTS: { key: string; label: string }[] = [
  { key: "product_posting", label: "Product Posting" },
  { key: "dnd", label: "D&D" },
  { key: "seo_smm", label: "SEO/SMM" },
  { key: "software", label: "Software" },
  { key: "it", label: "IT" },
  { key: "service", label: "Service" },
  { key: "media", label: "Media" },
];

/** Project department_type (any spelling) -> template department key. */
export function templateDepartmentOf(departmentType?: string | null): string | null {
  const d = String(departmentType || "").trim().toUpperCase().replace(/^DEP:/, "").replace(/^LEGACY-/, "");
  if (!d) return null;
  if (d.includes("POSTING") || d === "9") return "product_posting";
  if (d === "DND" || d === "DD" || d.includes("D&D") || d.includes("DESIGN") || d === "10") return "dnd";
  if (d.includes("SEO") || d === "8") return "seo_smm";
  if (d.includes("SOFTWARE") || d === "27") return "software";
  if (d === "IT" || d === "13") return "it";
  if (d.includes("SERVICE") || d === "5") return "service";
  return null;
}

export function useTaskTemplates(department: string | null) {
  return useQuery<TaskTemplate[]>({
    queryKey: ["/api/pms/task-templates", department],
    queryFn: () =>
      apiRequestJson("GET", `/api/pms/task-templates${department ? `?department=${encodeURIComponent(department)}` : ""}`),
    staleTime: 60_000,
  });
}

export function formatMinutes(min: number): string {
  const h = Math.floor((min || 0) / 60);
  const m = (min || 0) % 60;
  return h ? `${h}h${m ? ` ${m}m` : ""}` : `${m}m`;
}

/** Task title input with a dropdown of the department's predefined tasks. */
export function PredefinedTaskTitleInput({
  value,
  onChange,
  onPick,
  department,
}: {
  value: string;
  onChange: (v: string) => void;
  onPick: (t: TaskTemplate) => void;
  department: string | null;
}) {
  const { data: templates = [] } = useTaskTemplates(department);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  const matches = useMemo(() => {
    const q = value.trim().toLowerCase();
    const list = q ? templates.filter((t) => t.name.toLowerCase().includes(q) || (t.groupName || "").toLowerCase().includes(q)) : templates;
    return list.slice(0, 100);
  }, [templates, value]);

  return (
    <div ref={wrapRef} className="relative">
      <Input
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        placeholder={templates.length ? "Pick a predefined task or type a custom title" : "e.g., Design homepage banner"}
        className="h-10 text-[13px] border-gray-200 dark:border-zinc-800"
        data-testid="input-new-task-title"
        autoComplete="off"
      />
      {open && matches.length > 0 && (
        <div className="absolute z-50 mt-1 w-full max-h-64 overflow-y-auto rounded border border-gray-200 bg-white shadow-lg dark:bg-zinc-900 dark:border-zinc-800">
          <div className="px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-gray-400 border-b dark:border-zinc-800">
            Predefined tasks
          </div>
          {matches.map((t) => (
            <button
              key={t.id}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onPick(t);
                setOpen(false);
              }}
              className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-[13px] hover:bg-emerald-50 dark:hover:bg-zinc-800"
            >
              <span className="truncate">
                <span className="font-medium text-gray-700 dark:text-zinc-200">{t.name}</span>
                {t.groupName && t.groupName !== "Main" && <span className="ml-2 text-[11px] text-gray-400">{t.groupName}</span>}
              </span>
              <span className="shrink-0 text-[11px] text-gray-500">{formatMinutes(t.time)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const EMPTY = { name: "", group: "Main", department: "", hours: "", mins: "0", detail: "", repeatDaily: false };

/** "ADD Task" modal of the old DRM: creates a predefined task for a department. */
export function PredefineTaskModal({
  open,
  onOpenChange,
  defaultDepartment,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  defaultDepartment: string | null;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState(EMPTY);

  useEffect(() => {
    if (open) setForm({ ...EMPTY, department: defaultDepartment || "" });
  }, [open, defaultDepartment]);

  // Same lists as the old DRM "ADD Task" modal: every task group, every department.
  const { data: groups = ["Main"] } = useQuery<string[]>({
    queryKey: ["/api/pms/task-templates/groups"],
    enabled: open,
    queryFn: () => apiRequestJson("GET", "/api/pms/task-templates/groups"),
  });
  const { data: departments = TEMPLATE_DEPARTMENTS } = useQuery<{ key: string; label: string }[]>({
    queryKey: ["/api/pms/task-templates/departments"],
    enabled: open,
    queryFn: () => apiRequestJson("GET", "/api/pms/task-templates/departments"),
  });

  const minutes = (parseInt(form.hours || "0", 10) || 0) * 60 + (parseInt(form.mins || "0", 10) || 0);
  const save = useMutation({
    mutationFn: () =>
      apiRequestJson("POST", "/api/pms/task-templates", {
        name: form.name.trim(),
        groupName: form.group,
        department: form.department,
        time: minutes,
        detail: form.detail.trim() || null,
        repeatDaily: form.repeatDaily ? 1 : 0,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/pms/task-templates"] });
      queryClient.invalidateQueries({ queryKey: ["/api/pms/task-templates/groups"] });
      toast({ title: "Predefined task saved", description: `"${form.name.trim()}" is now in the task title list.` });
      onOpenChange(false);
    },
    onError: (e: any) => toast({ title: "Could not save", description: e?.message || "Please try again.", variant: "destructive" }),
  });

  const label = "text-[13px] font-bold text-gray-600 dark:text-zinc-300";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>Add Predefined Task</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className={label}>Task Name *</label>
            <Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="Create task name" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className={label}>Group</label>
              <Select value={form.group} onValueChange={(v) => setForm((f) => ({ ...f, group: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent className="max-h-72">
                  {groups.map((g) => (
                    <SelectItem key={g} value={g}>{g}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className={label}>Department *</label>
              <Select value={form.department} onValueChange={(v) => setForm((f) => ({ ...f, department: v }))}>
                <SelectTrigger><SelectValue placeholder="Choose..." /></SelectTrigger>
                <SelectContent>
                  {departments.map((d) => (
                    <SelectItem key={d.key} value={d.key}>{d.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className={label}>Hours</label>
              <Input type="number" min="0" value={form.hours} onChange={(e) => setForm((f) => ({ ...f, hours: e.target.value }))} placeholder="00" />
            </div>
            <div className="space-y-1.5">
              <label className={label}>Min</label>
              <Select value={form.mins} onValueChange={(v) => setForm((f) => ({ ...f, mins: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {[0, 10, 20, 30, 40, 50, 60].map((m) => (
                    <SelectItem key={m} value={String(m)}>{String(m).padStart(2, "0")}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center gap-4">
              <label className={label}>Detail</label>
              <label className="flex items-center gap-2 text-[13px] text-gray-600 dark:text-zinc-300">
                <input type="checkbox" checked={form.repeatDaily} onChange={(e) => setForm((f) => ({ ...f, repeatDaily: e.target.checked }))} />
                Repeat Daily
              </label>
            </div>
            <textarea
              value={form.detail}
              onChange={(e) => setForm((f) => ({ ...f, detail: e.target.value }))}
              className="w-full border border-gray-200 rounded min-h-[80px] p-3 text-[13px] outline-none focus:ring-1 focus:ring-emerald-500 bg-transparent dark:border-zinc-800"
            />
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="px-4 py-2 rounded text-[13px] font-bold text-gray-600 bg-gray-100 hover:bg-gray-200 dark:bg-zinc-800 dark:text-zinc-300"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => save.mutate()}
              disabled={!form.name.trim() || !form.department || minutes <= 0 || save.isPending}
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
