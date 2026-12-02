// "Search Any Customer in DRM" — old global_quotation.php / global_followup.php search
// (func.php searchGlobalCompany): company name or company ID, newest 20 matches.
// The Action column is supplied by the page (Add Quotation / Add Follow-up).
import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Search } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";

export type GlobalCompany = {
  id: string;
  com_id: string | null;
  cname: string | null;
  account_name: string | null;
  email: string | null;
  phone: string | null;
  assigned_to: string | null;
};

export function useGlobalCompanySearch(query: string) {
  const [debounced, setDebounced] = useState(query.trim());
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 350);
    return () => clearTimeout(t);
  }, [query]);
  const enabled = debounced.length >= 2;
  const result = useQuery<{ data: GlobalCompany[] }>({
    queryKey: ["/api/sales/global-company-search", debounced],
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/sales/global-company-search?q=${encodeURIComponent(debounced)}`);
      if (!res.ok) throw new Error("Search failed");
      return res.json();
    },
    enabled,
    staleTime: 30_000,
  });
  return { ...result, enabled };
}

export function GlobalCompanySearchInput({
  value,
  onChange,
  className = "",
  placeholder = "Search Any Customer in DRM (ID or Name)",
}: {
  value: string;
  onChange: (v: string) => void;
  className?: string;
  placeholder?: string;
}) {
  return (
    <div className={`relative ${className}`}>
      <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="pl-9" />
    </div>
  );
}

export function GlobalCompanyResults({
  query,
  renderAction,
}: {
  query: string;
  renderAction: (c: GlobalCompany) => ReactNode;
}) {
  const { data, isFetching, isError, enabled } = useGlobalCompanySearch(query);
  const rows = data?.data ?? [];
  let message: string | null = null;
  if (!enabled) message = "Search to view customers";
  else if (isError) message = "Search failed. Please try again.";
  else if (!isFetching && rows.length === 0) message = "No Companies Found";

  return (
    <div className="relative rounded-md border border-slate-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
      {isFetching && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/50 dark:bg-zinc-900/50">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      )}
      <Table>
        <TableHeader>
          <TableRow className="bg-slate-50 dark:bg-zinc-800/50 dark:hover:bg-zinc-800/50">
            <TableHead>Company ID</TableHead>
            <TableHead>Co Name</TableHead>
            <TableHead>Acc Holder</TableHead>
            <TableHead>Email</TableHead>
            <TableHead>Contact No</TableHead>
            <TableHead>Assigned To</TableHead>
            <TableHead className="text-right">Action</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {message ? (
            <TableRow>
              <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">{message}</TableCell>
            </TableRow>
          ) : (
            rows.map((c) => (
              <TableRow key={c.id} className="dark:hover:bg-zinc-800/50">
                <TableCell className="font-medium text-blue-600 dark:text-blue-400">{c.com_id || "-"}</TableCell>
                <TableCell>{c.cname || "Unknown"}</TableCell>
                <TableCell>{c.account_name || "-"}</TableCell>
                <TableCell>{c.email || "-"}</TableCell>
                <TableCell>{c.phone || "-"}</TableCell>
                <TableCell>{c.assigned_to || <Badge variant="outline" className="text-muted-foreground">N/A</Badge>}</TableCell>
                <TableCell className="text-right">{renderAction(c)}</TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </div>
  );
}
