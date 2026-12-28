import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

const SIZES = [10, 25, 50] as const;

/** Client-side paging for a list already loaded in memory. Resets to page 1 when the list length changes. */
export function usePager<T>(items: T[], initialSize = 10) {
  const [page, setPage] = useState(1);
  const [size, setSize] = useState<number>(initialSize);
  const total = items.length;
  const pages = Math.max(1, Math.ceil(total / size));
  useEffect(() => { setPage(1); }, [total, size]);
  const current = Math.min(page, pages);
  const slice = useMemo(() => items.slice((current - 1) * size, current * size), [items, current, size]);
  return { slice, page: current, pages, size, total, setPage, setSize };
}

export type Pager = ReturnType<typeof usePager<unknown>>;

export function PagerBar({ pager }: { pager: Pick<Pager, "page" | "pages" | "size" | "total" | "setPage" | "setSize"> }) {
  const { page, pages, size, total, setPage, setSize } = pager;
  if (total <= SIZES[0]) return null;
  const from = (page - 1) * size + 1;
  const to = Math.min(page * size, total);
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
      <div className="flex items-center gap-2">
        <span>Rows</span>
        <select className="h-8 rounded-md border bg-background px-2 text-sm" value={size}
          onChange={(e) => setSize(Number(e.target.value))}>
          {SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <span>Showing {from}–{to} of {total}</span>
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
          <ChevronLeft className="h-4 w-4" /> Prev
        </Button>
        <span>Page {page} / {pages}</span>
        <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
          Next <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
