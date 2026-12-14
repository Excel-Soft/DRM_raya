import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest, mutationRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableRowsSkeleton } from "@/components/skeletons";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { canDeleteAttributes, DELETE_NOT_ALLOWED_TITLE } from "@/lib/attribute-access";

interface Department {
    id: string;
    code: string;
    name: string;
    email: string | null;
    isActive: boolean;
}

type FormState = { id?: string; name: string; email: string };
const EMPTY_FORM: FormState = { name: "", email: "" };
const QUERY_KEY = ["/api/drm/departments"];

// Departments (drm.departments — the same list used by the service catalog and projects).
export function DepartmentsManager() {
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const canDelete = canDeleteAttributes();
    const [open, setOpen] = useState(false);
    const [form, setForm] = useState<FormState>(EMPTY_FORM);

    const { data: departments = [], isLoading } = useQuery<Department[]>({
        queryKey: QUERY_KEY,
        queryFn: async () => {
            const res = await apiRequest("GET", "/api/drm/departments");
            const json = await res.json();
            return json?.data ?? [];
        },
    });

    const invalidate = () => {
        queryClient.invalidateQueries({ queryKey: QUERY_KEY });
        queryClient.invalidateQueries({ queryKey: ["/api/attributes/legacy-departments"] });
    };
    const onError = (error: Error) => toast({ title: "Error", description: error.message, variant: "destructive" });

    const saveMutation = useMutation({
        mutationFn: async (f: FormState) => {
            const body = { name: f.name.trim(), email: f.email.trim() || null };
            return f.id
                ? mutationRequest("PATCH", `/api/drm/departments/${f.id}`, body)
                : mutationRequest("POST", "/api/drm/departments", body);
        },
        onSuccess: (_d, f) => {
            invalidate();
            setOpen(false);
            setForm(EMPTY_FORM);
            toast({ title: f.id ? "Department updated" : "Department added" });
        },
        onError,
    });

    const deleteMutation = useMutation({
        mutationFn: async (id: string) => mutationRequest("DELETE", `/api/drm/departments/${id}`),
        onSuccess: () => {
            invalidate();
            toast({ title: "Department deleted" });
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
                Add New Department
            </Button>

            <Card className="w-full border-t-4 border-t-[#008d4c] shadow-sm">
                <CardHeader className="pb-2">
                    <CardTitle className="text-lg font-bold text-slate-700 dark:text-zinc-400">Departments</CardTitle>
                </CardHeader>
                <CardContent className="p-0">
                    <Table className="w-full">
                        <TableHeader className="bg-slate-50 dark:bg-zinc-900">
                            <TableRow>
                                <TableHead className="min-w-[200px] font-semibold text-slate-700 dark:text-zinc-400">Name</TableHead>
                                <TableHead className="font-semibold text-slate-700 dark:text-zinc-400">Email</TableHead>
                                <TableHead className="w-28 text-center font-semibold text-slate-700 dark:text-zinc-400">Action</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {isLoading ? (
                                <TableRowsSkeleton rows={8} cols={3} />
                            ) : departments.length === 0 ? (
                                <TableRow>
                                    <TableCell colSpan={3} className="py-8 text-center text-muted-foreground">
                                        No departments found.
                                    </TableCell>
                                </TableRow>
                            ) : (
                                departments.map((dept) => (
                                    <TableRow key={dept.id}>
                                        <TableCell className="whitespace-normal break-words font-medium text-slate-700 dark:text-zinc-400">{dept.name}</TableCell>
                                        <TableCell className="whitespace-normal break-words text-slate-600 dark:text-zinc-400">{dept.email ?? "—"}</TableCell>
                                        <TableCell className="text-center">
                                            <div className="flex items-center justify-center gap-1">
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    className="h-8 w-8 p-0 text-slate-500 hover:text-slate-800"
                                                    title="Edit"
                                                    onClick={() => {
                                                        setForm({ id: dept.id, name: dept.name, email: dept.email ?? "" });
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
                                                        if (confirm(`Delete department "${dept.name}"?`)) deleteMutation.mutate(dept.id);
                                                    }}
                                                >
                                                    <Trash2 className="h-4 w-4" />
                                                </Button>
                                            </div>
                                        </TableCell>
                                    </TableRow>
                                ))
                            )}
                        </TableBody>
                    </Table>
                </CardContent>
            </Card>

            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{form.id ? "Edit Department" : "Add New Department"}</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-4 py-2">
                        <div className="space-y-2">
                            <Label>Name</Label>
                            <Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="e.g. AI Department" />
                        </div>
                        <div className="space-y-2">
                            <Label>Email (optional, comma separated)</Label>
                            <Input value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} placeholder="name@webexcels.com" />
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
