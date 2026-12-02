// Shared skeleton loaders. Project rule: content that is loading shows a skeleton
// shaped like the final layout — never a full-page / table spinner. (Small spinners
// inside a clicked button while it submits are fine.)
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** Rows for inside an existing <tbody> while its data loads. */
export function TableRowsSkeleton({ rows = 5, cols = 6 }: { rows?: number; cols?: number }) {
  return (
    <>
      {Array.from({ length: rows }).map((_, r) => (
        <tr key={r} className="border-b border-slate-100 dark:border-zinc-800">
          {Array.from({ length: cols }).map((__, c) => (
            <td key={c} className="px-3 py-3">
              <Skeleton className={cn("h-4", c === 0 ? "w-8" : c % 3 === 1 ? "w-32" : "w-20")} />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

/** A whole table (header + rows) while it loads. */
export function TableSkeleton({ rows = 8, cols = 8, className }: { rows?: number; cols?: number; className?: string }) {
  return (
    <div className={cn("overflow-hidden rounded-sm border border-gray-100 dark:border-zinc-800", className)}>
      <table className="w-full">
        <thead>
          <tr className="bg-slate-50 dark:bg-zinc-800/60">
            {Array.from({ length: cols }).map((_, c) => (
              <th key={c} className="px-3 py-3 text-left">
                <Skeleton className="h-4 w-20" />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <TableRowsSkeleton rows={rows} cols={cols} />
        </tbody>
      </table>
    </div>
  );
}

/** Stat cards (label + value) while numbers load. */
export function StatCardsSkeleton({ count = 4, className }: { count?: number; className?: string }) {
  return (
    <div className={cn("grid grid-cols-2 gap-4 md:grid-cols-4", className)}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="space-y-2 rounded-md border border-slate-100 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-6 w-32" />
        </div>
      ))}
    </div>
  );
}

/** Page with a narrow side panel (wallet / filters) and a main table area. */
export function SidePanelPageSkeleton() {
  return (
    <div className="flex min-h-screen gap-4 bg-[#f4f6f9] p-4 dark:bg-zinc-950" aria-busy="true" aria-label="Loading">
      <div className="hidden w-[360px] shrink-0 space-y-4 lg:block">
        <div className="space-y-4 rounded-md border border-slate-100 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-8 w-40" />
          <div className="grid grid-cols-2 gap-3 pt-2">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="space-y-2">
                <Skeleton className="h-3 w-20" />
                <Skeleton className="h-5 w-28" />
              </div>
            ))}
          </div>
          <div className="grid grid-cols-4 gap-2 pt-2">
            {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-9" />)}
          </div>
        </div>
        <div className="space-y-3 rounded-md border border-slate-100 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <Skeleton className="h-5 w-48" />
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3">
              <Skeleton className="h-10 w-10 rounded-full" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-3 w-24" />
              </div>
              <Skeleton className="h-4 w-16" />
            </div>
          ))}
        </div>
      </div>
      <div className="min-w-0 flex-1 space-y-4 rounded-md border border-slate-100 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex gap-3">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-9 w-28" />)}
        </div>
        <Skeleton className="h-7 w-64" />
        <div className="flex gap-3">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-10 w-40" />
          <Skeleton className="h-10 w-40" />
        </div>
        <TableSkeleton rows={10} cols={9} />
      </div>
    </div>
  );
}
