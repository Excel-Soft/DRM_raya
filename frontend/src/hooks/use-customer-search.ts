import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequestJson } from "@/lib/queryClient";

export type CustomerOption = { id: string; company_name: string; person_name: string | null; drm_id: string | null };

/**
 * Company picker data: searches ALL customers on the server (GET /api/account/customers-list?q=)
 * as the user types (debounced). Without a term (or under 2 chars) it returns the first 500 by
 * name. Never filter the unsearched list client-side: it holds only 500 of ~234k customers.
 */
export function useCustomerSearch(term: string, delayMs = 300) {
  const [debounced, setDebounced] = useState(term.trim());
  useEffect(() => {
    const t = setTimeout(() => setDebounced(term.trim()), delayMs);
    return () => clearTimeout(t);
  }, [term, delayMs]);

  const q = debounced.length >= 2 ? debounced : "";
  const query = useQuery<CustomerOption[]>({
    queryKey: ["/api/account/customers-list", q],
    queryFn: () =>
      apiRequestJson<CustomerOption[]>("GET", `/api/account/customers-list${q ? `?q=${encodeURIComponent(q)}` : ""}`),
    staleTime: 60_000,
    placeholderData: (prev) => prev,
  });
  return { customers: query.data ?? [], isSearching: query.isFetching };
}
