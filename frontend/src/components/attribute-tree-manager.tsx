import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest, mutationRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { TableSkeleton } from "@/components/skeletons";
import { ChevronDown, ChevronRight, Folder, Pencil, Plus, Tag, Trash2 } from "lucide-react";
import { canDeleteAttributes, DELETE_NOT_ALLOWED_TITLE } from "@/lib/attribute-access";

type TreeNode = {
    id: string;
    name: string;
    parentId: string | null;
    price?: number | null;
    kind?: string | null;
    children: TreeNode[];
};

type Kind = "alibaba-packages" | "portfolio-categories";

const LABELS: Record<Kind, { main: string; sub: string }> = {
    "alibaba-packages": { main: "Package", sub: "Sub Package" },
    "portfolio-categories": { main: "Category", sub: "Sub Category" },
};

type FormState = { id?: string; name: string; parentId: string; price: string; kind: string };
const EMPTY_FORM: FormState = { name: "", parentId: "", price: "", kind: "package" };

// Editable 2-level tree for Alibaba Packages / Portfolio Categories (Attributes page).
export function AttributeTreeManager({ kind, title }: { kind: Kind; title: string }) {
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const isPkg = kind === "alibaba-packages";
    const labels = LABELS[kind];
    const canDelete = canDeleteAttributes();
    const queryKey = [`/api/attributes/${kind}/tree`];

    const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
    const [dialog, setDialog] = useState<null | "main" | "sub" | "edit">(null);
    const [form, setForm] = useState<FormState>(EMPTY_FORM);

    const { data: tree = [], isLoading } = useQuery<TreeNode[]>({
        queryKey,
        queryFn: async () => (await apiRequest("GET", `/api/attributes/${kind}/tree`)).json(),
    });

    const invalidate = () => queryClient.invalidateQueries({ queryKey });
    const onError = (error: Error) => toast({ title: "Error", description: error.message, variant: "destructive" });

    const saveMutation = useMutation({
        mutationFn: async (f: FormState) => {
            const body: Record<string, unknown> = { name: f.name.trim() };
            if (dialog !== "main") body.parentId = f.parentId || null;
            if (isPkg) {
                body.price = f.price.trim() === "" ? null : Number(f.price);
                body.kind = f.kind || "package";
            }
            return f.id
                ? mutationRequest("PATCH", `/api/attributes/${kind}/items/${f.id}`, body)
                : mutationRequest("POST", `/api/attributes/${kind}/items`, body);
        },
        onSuccess: (_d, f) => {
            invalidate();
            setDialog(null);
            setForm(EMPTY_FORM);
            toast({ title: f.id ? "Updated" : "Added" });
        },
        onError,
    });

    const deleteMutation = useMutation({
        mutationFn: async (id: string) => mutationRequest("DELETE", `/api/attributes/${kind}/items/${id}`),
        onSuccess: () => {
            invalidate();
            toast({ title: "Deleted" });
        },
        onError,
    });

    const openAdd = (which: "main" | "sub", parentId = "") => {
        setForm({ ...EMPTY_FORM, parentId });
        setDialog(which);
    };
    const openEdit = (node: TreeNode) => {
        setForm({
            id: node.id,
            name: node.name,
            parentId: node.parentId ?? "",
            price: node.price != null ? String(node.price) : "",
            kind: node.kind || "package",
        });
        setDialog("edit");
    };
    const confirmDelete = (node: TreeNode) => {
        const subs = node.children.length;
        const msg = subs
            ? `Delete "${node.name}" and its ${subs} sub item${subs === 1 ? "" : "s"}?`
            : `Delete "${node.name}"?`;
        if (confirm(msg)) deleteMutation.mutate(node.id);
    };
    const toggle = (id: string) =>
        setCollapsed((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });

    const editingMainWithSubs =
        dialog === "edit" && !!form.id && (tree.find((n) => n.id === form.id)?.children.length ?? 0) > 0;

    const actions = (node: TreeNode) => (
        <div className="flex shrink-0 items-center gap-1">
            <Button variant="ghost" size="sm" className="h-8 w-8 p-0 text-slate-500 hover:text-slate-800" title="Edit" onClick={() => openEdit(node)}>
                <Pencil className="h-4 w-4" />
            </Button>
            <Button
                variant="ghost"
                size="sm"
                className="h-8 w-8 p-0 text-red-500 hover:bg-red-50 hover:text-red-700 disabled:text-slate-300"
                title={canDelete ? "Delete" : DELETE_NOT_ALLOWED_TITLE}
                disabled={!canDelete || deleteMutation.isPending}
                onClick={() => confirmDelete(node)}
            >
                <Trash2 className="h-4 w-4" />
            </Button>
        </div>
    );

    const priceText = (node: TreeNode) =>
        isPkg ? (
            <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-600 dark:bg-zinc-800 dark:text-zinc-300">
                {node.price != null ? `$${Number(node.price).toLocaleString()}` : "No price"} · {node.kind || "package"}
            </span>
        ) : null;

    return (
        <div className="w-full max-w-none space-y-4">
            <div className="flex flex-wrap items-center gap-3">
                <Button className="bg-[#008d4c] text-white hover:bg-[#00733e]" onClick={() => openAdd("main")}>
                    <Plus className="mr-2 h-4 w-4" />
                    Add New {labels.main}
                </Button>
                <Button variant="outline" onClick={() => openAdd("sub")} disabled={!tree.length}>
                    <Plus className="mr-2 h-4 w-4" />
                    Add {labels.sub}
                </Button>
            </div>

            <div className="rounded-lg border border-t-4 border-slate-200 border-t-[#008d4c] bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-950">
                <div className="border-b border-slate-100 px-5 py-3 text-lg font-bold text-slate-700 dark:border-zinc-800 dark:text-zinc-300">{title}</div>
                {isLoading ? (
                    <div className="p-4">
                        <TableSkeleton rows={6} cols={3} />
                    </div>
                ) : tree.length === 0 ? (
                    <p className="py-12 text-center text-sm text-muted-foreground">No items found. Add one above.</p>
                ) : (
                    <div className="divide-y divide-slate-100 dark:divide-zinc-800">
                        {tree.map((node) => {
                            const open = !collapsed.has(node.id);
                            return (
                                <div key={node.id} className="py-1">
                                    <div className="flex items-center gap-2 px-4 py-2">
                                        <button
                                            type="button"
                                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                            onClick={() => node.children.length && toggle(node.id)}
                                        >
                                            {node.children.length ? (
                                                open ? <ChevronDown className="h-4 w-4 shrink-0 text-slate-500" /> : <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" />
                                            ) : (
                                                <span className="inline-block h-4 w-4 shrink-0" />
                                            )}
                                            <Folder className="h-4 w-4 shrink-0 text-amber-500" />
                                            <span className="font-semibold text-slate-800 dark:text-zinc-200">{node.name}</span>
                                            {priceText(node)}
                                        </button>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            className="h-8 px-2 text-xs text-[#008d4c]"
                                            title={`Add ${labels.sub}`}
                                            onClick={() => openAdd("sub", node.id)}
                                        >
                                            <Plus className="mr-1 h-3.5 w-3.5" />
                                            Sub
                                        </Button>
                                        {actions(node)}
                                    </div>
                                    {open && node.children.length > 0 && (
                                        <div className="ml-8 border-l border-slate-200 dark:border-zinc-800">
                                            {node.children.map((child) => (
                                                <div key={child.id} className="flex items-center gap-2 py-1.5 pl-4 pr-4">
                                                    <Tag className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                                                    <span className="min-w-0 flex-1 text-sm text-slate-700 dark:text-zinc-300">
                                                        {child.name} {priceText(child)}
                                                    </span>
                                                    {actions(child)}
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>

            <Dialog open={dialog !== null} onOpenChange={(o) => !o && setDialog(null)}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>
                            {dialog === "edit" ? `Edit ${form.parentId ? labels.sub : labels.main}` : dialog === "sub" ? `Add ${labels.sub}` : `Add New ${labels.main}`}
                        </DialogTitle>
                    </DialogHeader>
                    <div className="space-y-4 py-2">
                        {(dialog === "sub" || (dialog === "edit" && !editingMainWithSubs)) && (
                            <div className="space-y-2">
                                <Label>{dialog === "sub" ? `Main ${labels.main}` : `Main ${labels.main} (leave empty for a main ${labels.main.toLowerCase()})`}</Label>
                                <Select value={form.parentId || "__none"} onValueChange={(v) => setForm((f) => ({ ...f, parentId: v === "__none" ? "" : v }))}>
                                    <SelectTrigger>
                                        <SelectValue placeholder={`Select ${labels.main.toLowerCase()}`} />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {dialog === "edit" && <SelectItem value="__none">— None (main {labels.main.toLowerCase()}) —</SelectItem>}
                                        {tree
                                            .filter((n) => n.id !== form.id)
                                            .map((n) => (
                                                <SelectItem key={n.id} value={n.id}>
                                                    {n.name}
                                                </SelectItem>
                                            ))}
                                    </SelectContent>
                                </Select>
                            </div>
                        )}
                        <div className="space-y-2">
                            <Label>Name</Label>
                            <Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="Enter name..." />
                        </div>
                        {isPkg && (
                            <div className="grid grid-cols-2 gap-3">
                                <div className="space-y-2">
                                    <Label>Price (USD)</Label>
                                    <Input type="number" min="0" step="0.01" value={form.price} onChange={(e) => setForm((f) => ({ ...f, price: e.target.value }))} placeholder="0" />
                                </div>
                                <div className="space-y-2">
                                    <Label>Type</Label>
                                    <Select value={form.kind} onValueChange={(v) => setForm((f) => ({ ...f, kind: v }))}>
                                        <SelectTrigger>
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="package">Package</SelectItem>
                                            <SelectItem value="service">Service</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>
                            </div>
                        )}
                        <Button
                            className="w-full bg-[#008d4c] hover:bg-[#00733e]"
                            disabled={saveMutation.isPending || !form.name.trim() || (dialog === "sub" && !form.parentId)}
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
