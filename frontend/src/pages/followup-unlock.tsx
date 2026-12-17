// Super HOD / Admin: unlock a company's service that is locked to someone by follow-ups only
// (no quotation / invoice on it in the 60 days). Backend: routes/followup-unlock-routes.ts.
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { TableRowsSkeleton } from "@/components/skeletons";
import { Lock, LockOpen, Search } from "lucide-react";

type Company = { id: string; company: string; drmId: string | null; pool: string | null; owner: string | null };
type LockRow = {
  sub: string; serviceName: string; lockedByName: string; lastActivityAt: string; lockedUntil: string;
  hasQuotationOrInvoice: boolean; dealAt: string | null; unlocked: boolean; unlockedAt: string | null;
  unlockedByName: string | null; unlockReason: string | null; canUnlock: boolean;
};

const day = (v: string | null) => (v ? new Date(v).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "-");

export default function FollowupUnlockPage() {
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [selected, setSelected] = useState<Company | null>(null);
  const [confirm, setConfirm] = useState<LockRow | null>(null);
  const [reason, setReason] = useState("");

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 350);
    return () => clearTimeout(t);
  }, [search]);

  const companies = useQuery<{ items: Company[] }>({
    queryKey: ["/api/followup-unlock/customers", debounced],
    queryFn: async () => (await apiRequest("GET", `/api/followup-unlock/customers?search=${encodeURIComponent(debounced)}`)).json(),
    enabled: debounced.length >= 2,
  });

  const locks = useQuery<{ locks: LockRow[] }>({
    queryKey: ["/api/followup-unlock/locks", selected?.id],
    queryFn: async () => (await apiRequest("GET", `/api/followup-unlock/customers/${selected!.id}/locks`)).json(),
    enabled: !!selected,
  });

  const unlock = useMutation({
    mutationFn: async (row: LockRow) =>
      (await apiRequest("POST", `/api/followup-unlock/customers/${selected!.id}/unlock`, { sub: row.sub, reason })).json(),
    onSuccess: () => {
      toast({ title: "Service unlocked", description: "Anyone can follow up this service now." });
      queryClient.invalidateQueries({ queryKey: ["/api/followup-unlock/locks", selected?.id] });
      setConfirm(null);
      setReason("");
    },
    onError: (e: any) => toast({ title: "Unlock failed", description: e?.message || "Please try again", variant: "destructive" }),
  });

  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-6 pb-24 space-y-5">
      <div>
        <h1 className="text-2xl font-bold">Follow-up Unlock</h1>
        <p className="text-sm text-muted-foreground">
          A service is locked for 60 days to the person who last followed it up. If only a follow-up was added and no
          quotation / invoice was made on that service, you can unlock it here so anyone can follow it up.
        </p>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">1. Find the company</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="relative max-w-xl">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input className="pl-9" placeholder="Company name, DRM id, phone or email (min 2 letters)"
              value={search} onChange={(e) => { setSearch(e.target.value); setSelected(null); }} />
          </div>
          {selected && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 dark:border-emerald-900 dark:bg-emerald-950/30">
              <div className="text-sm">
                Selected: <b>{selected.company}</b>
                <span className="text-muted-foreground"> · {selected.drmId || "-"} · Owner: {selected.owner || "-"}</span>
              </div>
              <Button size="sm" variant="outline" onClick={() => setSelected(null)}>Change company</Button>
            </div>
          )}
          {!selected && debounced.length >= 2 && (
            <Table>
              <TableHeader>
                <TableRow><TableHead>Company</TableHead><TableHead>DRM id</TableHead><TableHead>Owner</TableHead><TableHead>Pool</TableHead><TableHead /></TableRow>
              </TableHeader>
              <TableBody>
                {companies.isLoading ? <TableRowsSkeleton rows={4} cols={5} /> :
                  (companies.data?.items || []).length === 0 ? (
                    <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground">No company found</TableCell></TableRow>
                  ) : companies.data!.items.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell className="font-medium">{c.company}</TableCell>
                      <TableCell>{c.drmId || "-"}</TableCell>
                      <TableCell>{c.owner || "-"}</TableCell>
                      <TableCell>{c.pool || "-"}</TableCell>
                      <TableCell className="text-right">
                        <Button size="sm" variant="outline" onClick={() => setSelected(c)}>Show locks</Button>
                      </TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {selected && (
        <Card>
          <CardHeader><CardTitle className="text-base">2. Locked services of {selected.company}</CardTitle></CardHeader>
          <CardContent className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Service</TableHead><TableHead>Locked to</TableHead><TableHead>Last activity</TableHead>
                  <TableHead>Locked until</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {locks.isLoading ? <TableRowsSkeleton rows={4} cols={6} /> : locks.isError ? (
                    <TableRow><TableCell colSpan={6} className="text-center text-red-600">{(locks.error as any)?.message || "Failed to load locks"}</TableCell></TableRow>
                  ) :
                  (locks.data?.locks || []).length === 0 ? (
                    <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">No service of this company is locked — anyone can follow it up.</TableCell></TableRow>
                  ) : locks.data!.locks.map((l) => (
                    <TableRow key={l.sub}>
                      <TableCell className="font-medium">{l.serviceName}</TableCell>
                      <TableCell>{l.lockedByName}</TableCell>
                      <TableCell>{day(l.lastActivityAt)}</TableCell>
                      <TableCell>{l.unlocked ? "-" : day(l.lockedUntil)}</TableCell>
                      <TableCell>
                        {l.unlocked ? (
                          <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100" title={l.unlockReason || ""}>
                            Unlocked {day(l.unlockedAt)}{l.unlockedByName ? ` by ${l.unlockedByName}` : ""}
                          </Badge>
                        ) : l.hasQuotationOrInvoice ? (
                          <Badge variant="secondary">Quotation / invoice made ({day(l.dealAt)})</Badge>
                        ) : (
                          <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100"><Lock className="mr-1 h-3 w-3" />Follow-up only</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button size="sm" disabled={!l.canUnlock} onClick={() => { setReason(""); setConfirm(l); }}
                          title={l.hasQuotationOrInvoice ? "Cannot unlock: a quotation / invoice exists on this service" : ""}>
                          <LockOpen className="mr-1 h-4 w-4" />Unlock
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Unlock {confirm?.serviceName}?</AlertDialogTitle>
            <AlertDialogDescription>
              <b>{selected?.company}</b> — this service is locked to <b>{confirm?.lockedByName}</b> by a follow-up. After
              unlocking, anyone can follow it up. (A new follow-up locks it again for the person who adds it.)
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={unlock.isPending} onClick={(e) => { e.preventDefault(); if (confirm) unlock.mutate(confirm); }}>
              Yes, Unlock
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
