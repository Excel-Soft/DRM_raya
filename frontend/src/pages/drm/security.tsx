// DRM Setting → Security: MAC Addresses (new) and the existing DRM IP list in one place.
// MAC addresses are only a managed list for now: they are NOT checked at login.
// Backend: backend/src/server/routes/allowed-macs-routes.ts
import { lazy, Suspense, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { RoleGroupedUserSelect } from "@/components/role-grouped-user-select";
import { TableRowsSkeleton, TableSkeleton } from "@/components/skeletons";
import { Cpu, Download, Info, Network, Pencil, Plus, Save, Search, ShieldCheck, Trash2, Wand2 } from "lucide-react";

// Local MAC agent (DRM-MAC-Agent.zip): runs on the office PC and answers on 127.0.0.1 only.
const AGENT_URL = "http://127.0.0.1:47615/mac";
const AGENT_ZIP = "/downloads/DRM-MAC-Agent.zip";
type AgentMac = { mac: string; name?: string; description?: string; status?: string };
type AgentReply = { computer?: string; macs?: AgentMac[] };

async function readAgent(): Promise<AgentReply> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 3000);
  try {
    const res = await fetch(AGENT_URL, { signal: ctrl.signal, cache: "no-store" });
    if (!res.ok) throw new Error(`Agent replied ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

const AllowedIpList = lazy(() => import("@/pages/allowed-ip-list"));

const API = "/api/settings/allowed-macs";

type AllowedMac = {
  id: string;
  mac_address: string;
  device_name: string | null;
  description: string | null;
  user_id: string | null;
  user_name: string | null;
  is_active: boolean;
  createdAt: string;
  updatedAt: string;
  createdByName: string | null;
};

type FormState = { mac_address: string; device_name: string; description: string; user_id: string; is_active: boolean };
const emptyForm: FormState = { mac_address: "", device_name: "", description: "", user_id: "", is_active: true };

type UserOption = { id: string; fullName: string; email?: string; isDeactive?: boolean };

/** Same rule as the server: any of : - . or none between 12 hex digits. */
function normalizeMac(v: string): string | null {
  const hex = v.trim().replace(/[\s:.\-]/g, "").toUpperCase();
  if (!/^[0-9A-F]{12}$/.test(hex)) return null;
  return hex.match(/.{2}/g)!.join(":");
}

const PKT_DATE = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", day: "2-digit", month: "short", year: "numeric" });
const when = (v?: string) => {
  const d = v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? PKT_DATE.format(d) : "—";
};

async function readError(res: Response, fallback: string) {
  try {
    const b = await res.json();
    return b?.error || fallback;
  } catch {
    return fallback;
  }
}

function MacAddressesTab() {
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [deleteTarget, setDeleteTarget] = useState<AllowedMac | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [detected, setDetected] = useState<AgentReply | null>(null);

  const detectMac = async () => {
    setDetecting(true);
    setDetected(null);
    try {
      const reply = await readAgent();
      const macs = (reply.macs ?? []).filter((m) => normalizeMac(m.mac));
      if (macs.length === 0) throw new Error("The agent found no network adapter on this computer.");
      const up = macs.filter((m) => (m.status || "").toLowerCase() === "up");
      const pick = (up.length === 1 ? up[0] : macs.length === 1 ? macs[0] : null);
      setForm((f) => ({
        ...f,
        mac_address: pick ? normalizeMac(pick.mac)! : f.mac_address,
        device_name: f.device_name || reply.computer || "",
      }));
      setDetected({ ...reply, macs });
    } catch {
      toast({
        title: "MAC agent not found on this computer",
        description: "Download the MAC agent from this page, run install.bat on this computer, then try again.",
        variant: "destructive",
      });
    } finally {
      setDetecting(false);
    }
  };

  const listQuery = useQuery<AllowedMac[]>({
    queryKey: [API],
    queryFn: async () => {
      const res = await apiRequest("GET", API);
      if (!res.ok) throw new Error(await readError(res, "Failed to load MAC addresses"));
      return res.json();
    },
  });

  const usersQuery = useQuery<UserOption[]>({
    queryKey: ["/api/users", "mac-picklist"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/users");
      const body = await res.json();
      const rows = body.users ?? body;
      return (Array.isArray(rows) ? rows : []).map((u: any) => ({
        id: String(u.id),
        fullName: String(u.fullName || u.name || u.email || u.id),
        email: u.email,
        isDeactive: !!u.isDeactive,
      }));
    },
  });

  const rows = listQuery.data ?? [];
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    const qHex = q.replace(/[\s:.\-]/g, "");
    return rows.filter((r) =>
      r.mac_address.toLowerCase().replace(/:/g, "").includes(qHex || q) ||
      (r.device_name || "").toLowerCase().includes(q) ||
      (r.user_name || "").toLowerCase().includes(q) ||
      (r.description || "").toLowerCase().includes(q));
  }, [rows, search]);
  const activeCount = rows.filter((r) => r.is_active).length;

  const invalidate = () => queryClient.invalidateQueries({ queryKey: [API] });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const mac = normalizeMac(form.mac_address);
      if (!mac) throw new Error("Enter a valid MAC address, e.g. AA:BB:CC:DD:EE:FF");
      const payload = {
        mac_address: mac,
        device_name: form.device_name,
        description: form.description,
        user_id: form.user_id || null,
        is_active: form.is_active,
      };
      const res = editingId
        ? await apiRequest("PATCH", `${API}/${editingId}`, payload)
        : await apiRequest("POST", API, payload);
      if (!res.ok) throw new Error(await readError(res, "Failed to save MAC address"));
      return res.json();
    },
    onSuccess: () => {
      toast({ title: editingId ? "MAC address updated" : "MAC address added" });
      setOpen(false);
      invalidate();
    },
    onError: (e: any) => toast({ title: "Could not save", description: e?.message, variant: "destructive" }),
  });

  const toggleMutation = useMutation({
    mutationFn: async (r: AllowedMac) => {
      const res = await apiRequest("PATCH", `${API}/${r.id}`, { is_active: !r.is_active });
      if (!res.ok) throw new Error(await readError(res, "Failed to update"));
    },
    onSuccess: invalidate,
    onError: (e: any) => toast({ title: "Could not update", description: e?.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("DELETE", `${API}/${id}`);
      if (!res.ok) throw new Error(await readError(res, "Failed to delete"));
    },
    onSuccess: () => {
      toast({ title: "MAC address deleted" });
      invalidate();
    },
    onError: (e: any) => toast({ title: "Could not delete", description: e?.message, variant: "destructive" }),
  });

  const openAdd = () => {
    setDetected(null);
    setEditingId(null);
    setForm(emptyForm);
    setOpen(true);
  };
  const openEdit = (r: AllowedMac) => {
    setDetected(null);
    setEditingId(r.id);
    setForm({
      mac_address: r.mac_address,
      device_name: r.device_name || "",
      description: r.description || "",
      user_id: r.user_id || "",
      is_active: r.is_active,
    });
    setOpen(true);
  };

  const macPreview = form.mac_address ? normalizeMac(form.mac_address) : null;

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-300">
        <Info className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          This list is <b>not checked at login yet</b>. Web browsers do not share a computer's MAC address,
          so each office computer needs the small <b>MAC agent</b> program (download below). With it installed,
          "Detect this computer" in the Add dialog fills the MAC address by itself.
        </span>
        <a href={AGENT_ZIP} download className="ml-auto shrink-0">
          <Button type="button" size="sm" variant="outline" className="h-8 border-amber-300 bg-white text-[12px] text-amber-900 hover:bg-amber-100 dark:bg-transparent dark:text-amber-200">
            <Download className="mr-1 h-3.5 w-3.5" />Download MAC agent (Windows)
          </Button>
        </a>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-xs">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
          <Input
            placeholder="Search MAC, device or user"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-9 pl-8 text-[13px]"
          />
        </div>
        <span className="text-[12px] text-slate-500">{rows.length} total · {activeCount} active</span>
        <Button onClick={openAdd} className="ml-auto h-9 bg-emerald-600 text-[13px] hover:bg-emerald-700">
          <Plus className="mr-1 h-4 w-4" />Add MAC address
        </Button>
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-100 dark:border-zinc-800">
        <Table>
          <TableHeader className="bg-[#f1f5f9] dark:bg-zinc-800">
            <TableRow className="hover:bg-transparent">
              <TableHead className="text-[12px] font-bold">MAC address</TableHead>
              <TableHead className="text-[12px] font-bold">Device</TableHead>
              <TableHead className="text-[12px] font-bold">User</TableHead>
              <TableHead className="text-[12px] font-bold">Description</TableHead>
              <TableHead className="text-[12px] font-bold">Added</TableHead>
              <TableHead className="text-[12px] font-bold">Active</TableHead>
              <TableHead className="text-right text-[12px] font-bold">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {listQuery.isLoading ? (
              <TableRowsSkeleton rows={5} cols={7} />
            ) : listQuery.isError ? (
              <TableRow>
                <TableCell colSpan={7} className="py-8 text-center text-[13px] text-rose-500">
                  {(listQuery.error as Error)?.message || "Failed to load MAC addresses."}
                </TableCell>
              </TableRow>
            ) : filtered.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-8 text-center text-[13px] text-slate-500">
                  {rows.length === 0 ? "No MAC addresses yet. Click \"Add MAC address\" to add one." : "No MAC address matches this search."}
                </TableCell>
              </TableRow>
            ) : (
              filtered.map((r) => (
                <TableRow key={r.id} className="text-[13px]">
                  <TableCell className="font-mono font-semibold">{r.mac_address}</TableCell>
                  <TableCell>{r.device_name || "—"}</TableCell>
                  <TableCell>{r.user_name || "—"}</TableCell>
                  <TableCell className="max-w-[260px] truncate" title={r.description || ""}>{r.description || "—"}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <div>{when(r.createdAt)}</div>
                    {r.createdByName && <div className="text-[11px] text-slate-400">{r.createdByName}</div>}
                  </TableCell>
                  <TableCell>
                    <Switch
                      checked={r.is_active}
                      disabled={toggleMutation.isPending}
                      onCheckedChange={() => toggleMutation.mutate(r)}
                    />
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="outline" className="h-8" onClick={() => openEdit(r)}>
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button size="sm" variant="outline" className="h-8 text-red-600" onClick={() => setDeleteTarget(r)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit MAC address" : "Add MAC address"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label className="text-[13px]">MAC address *</Label>
              <div className="flex gap-2">
                <Input
                  value={form.mac_address}
                  onChange={(e) => setForm({ ...form, mac_address: e.target.value })}
                  placeholder="AA:BB:CC:DD:EE:FF"
                  className="font-mono"
                />
                <Button type="button" variant="outline" className="shrink-0 text-[12px]" disabled={detecting} onClick={detectMac}>
                  <Wand2 className="mr-1 h-3.5 w-3.5" />{detecting ? "Detecting…" : "Detect this computer"}
                </Button>
              </div>
              {detected?.macs && detected.macs.length > 1 && (
                <div className="space-y-1 rounded border border-slate-200 p-2 dark:border-zinc-800">
                  <div className="text-[11px] text-slate-500">
                    {detected.computer ? `${detected.computer}: ` : ""}choose the adapter this computer uses for the office network
                  </div>
                  {detected.macs.map((m) => {
                    const mac = normalizeMac(m.mac)!;
                    return (
                      <button
                        key={mac}
                        type="button"
                        onClick={() => setForm((f) => ({ ...f, mac_address: mac }))}
                        className={`flex w-full items-center justify-between rounded px-2 py-1 text-left text-[12px] hover:bg-slate-100 dark:hover:bg-zinc-800 ${normalizeMac(form.mac_address) === mac ? "bg-emerald-50 dark:bg-emerald-900/20" : ""}`}
                      >
                        <span className="font-mono font-semibold">{mac}</span>
                        <span className="ml-2 truncate text-slate-500">{m.name}{m.status ? ` · ${m.status}` : ""}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              <p className={`text-[11px] ${form.mac_address && !macPreview ? "text-rose-600" : "text-slate-500"}`}>
                {form.mac_address
                  ? (macPreview ? `Saved as ${macPreview}` : "12 hex digits, e.g. AA:BB:CC:DD:EE:FF or AA-BB-CC-DD-EE-FF")
                  : "Windows: run getmac or ipconfig /all (Physical Address)."}
              </p>
            </div>
            <div className="space-y-1.5">
              <Label className="text-[13px]">Device name</Label>
              <Input
                value={form.device_name}
                onChange={(e) => setForm({ ...form, device_name: e.target.value })}
                placeholder="e.g. Sales PC 3, Reception laptop"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-[13px]">User</Label>
              <RoleGroupedUserSelect
                grouped={false}
                users={usersQuery.data ?? []}
                value={form.user_id || "none"}
                getLabel={(u: any) => `${u.fullName}${u.email ? ` (${u.email})` : ""}`}
                extraOptions={[{ value: "none", label: "— No user linked —" }]}
                placeholder="Select user..."
                className="h-10 text-[13px]"
                onChange={(v) => setForm({ ...form, user_id: v === "none" ? "" : v })}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-[13px]">Description</Label>
              <Input
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="Optional note"
              />
            </div>
            <div className="flex items-center gap-2">
              <Switch checked={form.is_active} onCheckedChange={(v) => setForm({ ...form, is_active: v })} />
              <Label className="text-[13px]">Active</Label>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              onClick={() => saveMutation.mutate()}
              disabled={!macPreview || saveMutation.isPending}
              className="bg-emerald-600 hover:bg-emerald-700"
            >
              <Save className="mr-1 h-4 w-4" />{saveMutation.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteTarget} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this MAC address?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget?.mac_address}
              {deleteTarget?.device_name ? ` (${deleteTarget.device_name})` : ""} will be removed from the list.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700"
              onClick={() => { if (deleteTarget) deleteMutation.mutate(deleteTarget.id); setDeleteTarget(null); }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export default function SecurityPage() {
  return (
    <div className="min-h-screen bg-slate-50/50 p-4 md:p-6 dark:bg-transparent">
      <div className="mb-1 text-[12px] text-slate-400 dark:text-zinc-500">DRM Setting / Security</div>
      <div className="mb-4 flex items-center gap-2">
        <ShieldCheck className="h-5 w-5 text-emerald-600" />
        <h1 className="text-[18px] font-bold text-slate-700 dark:text-zinc-200">Security</h1>
      </div>
      <Tabs defaultValue="mac" className="w-full">
        <TabsList>
          <TabsTrigger value="mac" className="gap-1.5"><Cpu className="h-4 w-4" />MAC Addresses</TabsTrigger>
          <TabsTrigger value="ip" className="gap-1.5"><Network className="h-4 w-4" />Allowed IPs</TabsTrigger>
        </TabsList>
        <TabsContent value="mac" className="mt-4 rounded-2xl border border-slate-100 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <MacAddressesTab />
        </TabsContent>
        <TabsContent value="ip" className="mt-4">
          <Suspense fallback={<TableSkeleton rows={6} cols={5} />}>
            <AllowedIpList />
          </Suspense>
        </TabsContent>
      </Tabs>
    </div>
  );
}
