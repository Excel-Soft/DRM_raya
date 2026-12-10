import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText, Download, FolderOpen } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/**
 * "Docs" button for executives: opens the project's sales-submitted details
 * (package, web url, phone, ...) and attached documents. New projects read
 * drm.project_details / drm.project_documents; old-DRM projects fall back to
 * the legacy project form on the backend.
 */
export function ProjectDocsButton({
    projectId,
    title,
    className,
}: {
    projectId?: string | null;
    title?: string;
    className?: string;
}) {
    const [open, setOpen] = useState(false);
    const validId = !!projectId && /^[0-9a-f-]{36}$/i.test(String(projectId));

    const { data: details, isLoading: loadingDetails } = useQuery({
        queryKey: ["/api/projects", projectId, "details"],
        enabled: open && validId,
        staleTime: 120_000,
        queryFn: async () => {
            const res = await apiRequest("GET", `/api/projects/${projectId}/details`);
            if (!res.ok) return null;
            return (await res.json())?.data ?? null;
        },
    });
    const { data: docs, isLoading: loadingDocs } = useQuery({
        queryKey: ["/api/projects", projectId, "documents"],
        enabled: open && validId,
        staleTime: 120_000,
        queryFn: async () => {
            const res = await apiRequest("GET", `/api/projects/${projectId}/documents`);
            if (!res.ok) return [];
            return (await res.json())?.data ?? [];
        },
    });

    if (!validId) return null;

    const files: { url: string; at?: string }[] = [];
    for (const d of (docs as any[]) || []) {
        if (d?.documentUrl) files.push({ url: d.documentUrl, at: d.createdAt });
    }
    const evidence = details?.evidenceUrl;
    if (evidence && evidence !== "none" && evidence !== "#" && !files.some((f) => f.url === evidence)) {
        files.push({ url: evidence });
    }

    const rows: [string, any][] = [
        ["Company", details?.project?.companyName],
        ["Package", details?.packageName],
        ["Web URL", details?.minisiteUrl],
        ["Phone", details?.phone],
        ["Mobile", details?.mobile],
        ["Address", details?.address],
        ["Reference Web", details?.reference],
        ["Categories", details?.categories],
        ["Detail", details?.detailNotes],
    ];

    return (
        <>
            <Button
                type="button"
                variant="outline"
                size="sm"
                className={className ?? "h-7 px-2 text-[11px] gap-1"}
                onClick={(e) => {
                    e.stopPropagation();
                    setOpen(true);
                }}
                title="Project documents"
            >
                <FolderOpen className="h-3.5 w-3.5" /> Docs
            </Button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="max-w-2xl">
                    <DialogHeader>
                        <DialogTitle className="text-[15px]">Project Documents{title ? ` — ${title}` : ""}</DialogTitle>
                    </DialogHeader>
                    <div className="grid gap-5 md:grid-cols-2">
                        <div className="space-y-1.5">
                            <h4 className="text-[12px] font-bold uppercase text-muted-foreground">Project Details</h4>
                            {loadingDetails ? (
                                Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-4 w-full" />)
                            ) : (
                                rows.map(([label, value]) => (
                                    <div key={label} className="flex gap-2 text-[12px]">
                                        <span className="w-28 shrink-0 font-semibold text-gray-600 dark:text-zinc-400">{label}</span>
                                        <span className="break-all">
                                            {value ? (
                                                /^https?:\/\//i.test(String(value)) ? (
                                                    <a href={String(value)} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline">
                                                        {String(value)}
                                                    </a>
                                                ) : (
                                                    String(value)
                                                )
                                            ) : (
                                                "N/A"
                                            )}
                                        </span>
                                    </div>
                                ))
                            )}
                        </div>
                        <div className="space-y-2">
                            <h4 className="text-[12px] font-bold uppercase text-muted-foreground">Attached Files</h4>
                            {loadingDocs ? (
                                <Skeleton className="h-12 w-full" />
                            ) : files.length === 0 ? (
                                <div className="rounded-lg border border-dashed p-4 text-center text-[12px] text-muted-foreground">
                                    No file attached
                                </div>
                            ) : (
                                files.map((f, i) => {
                                    const name = f.url.split("/").pop()?.split("?")[0] || "Document";
                                    return (
                                        <a
                                            key={`${f.url}-${i}`}
                                            href={f.url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="flex items-center justify-between rounded-lg border p-2.5 hover:border-[#00a65a]"
                                        >
                                            <span className="flex items-center gap-2 text-[12px] font-semibold">
                                                <FileText className="h-4 w-4 text-[#00a65a]" />
                                                <span className="max-w-[200px] truncate">{name}</span>
                                            </span>
                                            <Download className="h-4 w-4 text-muted-foreground" />
                                        </a>
                                    );
                                })
                            )}
                        </div>
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}

export default ProjectDocsButton;
