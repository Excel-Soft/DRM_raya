import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest, mutationRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableRowsSkeleton } from "@/components/skeletons";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { canDeleteAttributes, DELETE_NOT_ALLOWED_TITLE } from "@/lib/attribute-access";

interface Role {
    id: string;
    name: string;
    description: string | null;
}

// Old-DRM roles are stored as "<Title> [L<n>]"; the tag links users to the role and is
// kept by the server on rename, so it is shown separately and not editable.
const LEGACY_TAG = /\s*\[L(\d+)\]\s*$/;
const splitName = (name: string) => {
    const m = name.match(LEGACY_TAG);
    return { title: name.replace(LEGACY_TAG, ""), legacyNo: m ? m[1] : null };
};

type FormState = { id?: string; name: string; description: string };
const EMPTY_FORM: FormState = { name: "", description: "" };
const QUERY_KEY = ["/api/settings/roles"];

export function RolesManager() {
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const canDelete = canDeleteAttributes();
    const [open, setOpen] = useState(false);
    const [form, setForm] = useState<FormState>(EMPTY_FORM);

    const { data: roles = [], isLoading } = useQuery<Role[]>({
        queryKey: QUERY_KEY,
        queryFn: async () => (await apiRequest("GET", "/api/settings/roles")).json(),
    });

    const invalidate = () => queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    const onError = (error: Error) => toast({ title: "Error", description: error.message, variant: "destructive" });

    const saveMutation = useMutation({
        mutationFn: async (f: FormState) => {
            const body = { name: f.name.trim(), description: f.description.trim() || null };
            return f.id
                ? mutationRequest("PATCH", `/api/settings/roles/${f.id}`, body)
                : mutationRequest("POST", "/api/settings/roles", body);
        },
        onSuccess: (_d, f) => {
            invalidate();
            setOpen(false);
            setForm(EMPTY_FORM);
            toast({ title: f.id ? "Role updated" : "Role added" });
        },
        onError,
    });

    const deleteMutation = useMutation({
        mutationFn: async (id: string) => mutationRequest("DELETE", `/api/settings/roles/${id}`),
        onSuccess: () => {
            invalidate();
            toast({ title: "Role deleted" });
        },
        onError,
    });

    return (
        <div className="w-full max-w-none space-y-4">
            <Button
                className="bg-[#008d4c] text-white hover:bg-[#00733e]"
                onClick={() => {
                    setForm(EMPTY_FORM);
                    setOpen(true);
                }}
            >
                <Plus className="mr-2 h-4 w-4" />
                Add New Role
            </Button>

            <Card className="w-full border-t-4 border-t-[#008d4c] shadow-sm">
                <CardHeader className="pb-2">
                    <CardTitle className="text-lg font-bold text-slate-700 dark:text-zinc-400">Role</CardTitle>
                </CardHeader>
                <CardContent className="p-0">
                    <Table className="w-full">
                        <TableHeader className="bg-slate-50 dark:bg-zinc-900">
                            <TableRow>
                                <TableHead className="min-w-[220px] font-semibold text-slate-700 dark:text-zinc-400">Role</TableHead>
                                <TableHead className="font-semibold text-slate-700 dark:text-zinc-400">Description</TableHead>
                                <TableHead className="w-28 text-center font-semibold text-slate-700 dark:text-zinc-400">Action</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {isLoading ? (
                                <TableRowsSkeleton rows={10} cols={3} />
                            ) : roles.length === 0 ? (
                                <TableRow>
                                    <TableCell colSpan={3} className="py-8 text-center text-muted-foreground">
                                        No roles found.
                                    </TableCell>
                                </TableRow>
                            ) : (
                                roles.map((role) => {
                                    const { title, legacyNo } = splitName(role.name);
                                    return (
                                        <TableRow key={role.id}>
                                            <TableCell className="whitespace-normal break-words font-medium text-slate-700 dark:text-zinc-300">
                                                {title}
                                                {legacyNo && (
                                                    <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 dark:bg-zinc-800" title="Old DRM role id">
                                                        L{legacyNo}
                                                    </span>
                                                )}
                                            </TableCell>
                                            <TableCell className="whitespace-normal break-words text-slate-600 dark:text-zinc-400">{role.description || "—"}</TableCell>
                                            <TableCell className="text-center">
                                                <div className="flex items-center justify-center gap-1">
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        className="h-8 w-8 p-0 text-slate-500 hover:text-slate-800"
                                                        title="Edit"
                                                        onClick={() => {
                                                            setForm({ id: role.id, name: title, description: role.description ?? "" });
                                                            setOpen(true);
                                                        }}
                                                    >
                                                        <Pencil className="h-4 w-4" />
                                                    </Button>
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        className="h-8 w-8 p-0 text-red-500 hover:bg-red-50 hover:text-red-700 disabled:text-slate-300"
                                                        title={canDelete ? "Delete" : DELETE_NOT_ALLOWED_TITLE}
                                                        disabled={!canDelete || deleteMutation.isPending}
                                                        onClick={() => {
                                                            if (confirm(`Delete role "${title}"?`)) deleteMutation.mutate(role.id);
                                                        }}
                                                    >
                                                        <Trash2 className="h-4 w-4" />
                                                    </Button>
                                                </div>
                                            </TableCell>
                                        </TableRow>
                                    );
                                })
                            )}
                        </TableBody>
                    </Table>
                </CardContent>
            </Card>

            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{form.id ? "Edit Role" : "Add New Role"}</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-4 py-2">
                        <div className="space-y-2">
                            <Label>Role Name</Label>
                            <Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="e.g. AI Manager" />
                        </div>
                        <div className="space-y-2">
                            <Label>Description</Label>
                            <Textarea value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} rows={3} />
                        </div>
                        <Button
                            className="w-full bg-[#008d4c] hover:bg-[#00733e]"
                            disabled={saveMutation.isPending || !form.name.trim()}
                            onClick={() => saveMutation.mutate(form)}
                        >
                            {saveMutation.isPending ? "Saving..." : form.id ? "Update" : "Add"}
                        </Button>
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}
