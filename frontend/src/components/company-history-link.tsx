// Company name that opens the company's full history (Company Ledger → account history:
// invoices and their payments), like the old DRM approval screens did. Opens in the SAME
// tab: the login token lives in sessionStorage, which a new tab does not get.
import { useLocation } from "wouter";

export function CompanyHistoryLink({
  name,
  className = "",
}: {
  name: string | null | undefined;
  className?: string;
}) {
  const [, navigate] = useLocation();
  const n = (name || "").trim();
  if (!n) return <span className={className}>-</span>;
  return (
    <a
      href={`/account/history/${encodeURIComponent(n)}`}
      title="Open company history"
      onClick={(e) => {
        // Always same tab (even with Ctrl/Cmd): a new tab would land on the login screen.
        e.stopPropagation();
        e.preventDefault();
        navigate(`/account/history/${encodeURIComponent(n)}`);
      }}
      className={`cursor-pointer underline-offset-2 hover:underline hover:text-emerald-700 dark:hover:text-emerald-400 ${className}`}
    >
      {n}
    </a>
  );
}
