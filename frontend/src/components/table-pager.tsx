import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** Client-side pagination for small in-memory lists. */
export function usePagedRows<T>(rows: T[], initialPageSize = 10) {
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(initialPageSize);
    const total = rows.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));

    // Keep the page in range when the list shrinks (filter / refetch).
    useEffect(() => {
        if (page > totalPages) setPage(totalPages);
    }, [page, totalPages]);

    const pageRows = useMemo(
        () => rows.slice((page - 1) * pageSize, page * pageSize),
        [rows, page, pageSize],
    );
    const offset = (page - 1) * pageSize;

    return {
        pageRows,
        offset,
        pagerProps: {
            page,
            totalPages,
            total,
            pageSize,
            onPageChange: setPage,
            onPageSizeChange: (n: number) => { setPageSize(n); setPage(1); },
        },
    };
}

type TablePagerProps = {
    page: number;
    totalPages: number;
    total: number;
    pageSize: number;
    onPageChange: (page: number) => void;
    onPageSizeChange: (size: number) => void;
    pageSizeOptions?: number[];
    compact?: boolean;
};

export function TablePager({
    page,
    totalPages,
    total,
    pageSize,
    onPageChange,
    onPageSizeChange,
    pageSizeOptions = [5, 10, 20, 50],
    compact = false,
}: TablePagerProps) {
    if (total === 0) return null;
    const start = (page - 1) * pageSize + 1;
    const end = Math.min(total, page * pageSize);

    return (
        <div className="flex flex-wrap items-center justify-between gap-2 mt-3 text-[12px] text-slate-600 dark:text-zinc-400">
            <div className="flex items-center gap-2">
                {!compact && <span>Show</span>}
                <Select value={String(pageSize)} onValueChange={(v) => onPageSizeChange(Number(v))}>
                    <SelectTrigger className="h-7 w-[64px] text-[12px]" aria-label="Rows per page"><SelectValue /></SelectTrigger>
                    <SelectContent>
                        {pageSizeOptions.map((n) => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}
                    </SelectContent>
                </Select>
                <span className="tabular-nums">{start}–{end} of {total}</span>
            </div>
            <div className="flex items-center gap-1">
                <Button variant="outline" size="sm" className="h-7 px-2" disabled={page <= 1} onClick={() => onPageChange(page - 1)} aria-label="Previous page">
                    <ChevronLeft className="h-4 w-4" />
                </Button>
                <span className="px-1.5 tabular-nums">{page} / {totalPages}</span>
                <Button variant="outline" size="sm" className="h-7 px-2" disabled={page >= totalPages} onClick={() => onPageChange(page + 1)} aria-label="Next page">
                    <ChevronRight className="h-4 w-4" />
                </Button>
            </div>
        </div>
    );
}
