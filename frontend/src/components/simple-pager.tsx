import { Button } from "@/components/ui/button";

/** Client-side list pager: "Showing X to Y of N" + Previous / Page X of Y / Next. Hidden when everything fits on one page. */
export function SimplePager({
    page,
    pageSize,
    total,
    onPageChange,
    className,
}: {
    page: number;
    pageSize: number;
    total: number;
    onPageChange: (p: number) => void;
    className?: string;
}) {
    if (total <= pageSize) return null;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(Math.max(1, page), totalPages);
    return (
        <div className={className ?? "flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 border-t"}>
            <span className="text-[11px] font-medium text-muted-foreground">
                Showing {(safePage - 1) * pageSize + 1} to {Math.min(safePage * pageSize, total)} of {total}
            </span>
            <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" className="h-7 text-[11px] px-3" disabled={safePage <= 1} onClick={() => onPageChange(safePage - 1)}>
                    Previous
                </Button>
                <span className="text-[11px] font-medium px-1">
                    Page {safePage} of {totalPages}
                </span>
                <Button variant="outline" size="sm" className="h-7 text-[11px] px-3" disabled={safePage >= totalPages} onClick={() => onPageChange(safePage + 1)}>
                    Next
                </Button>
            </div>
        </div>
    );
}

/** Slice helper that clamps the page to the available range. */
export function pageSlice<T>(rows: T[] | undefined | null, page: number, pageSize: number): T[] {
    const list = Array.isArray(rows) ? rows : [];
    const totalPages = Math.max(1, Math.ceil(list.length / pageSize));
    const safePage = Math.min(Math.max(1, page), totalPages);
    return list.slice((safePage - 1) * pageSize, safePage * pageSize);
}

export default SimplePager;
