import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { cn } from "@/lib/utils";

// Old DRM document_terms_conditions.php + the support-app banner, shown on invoices and
// quotations. One source for the screen views and the server PDF:
// frontend/public/document-terms.json and frontend/public/support_app_banner.jpeg.
// The banner goes on every document; the terms only on documents with a domain / hosting / SSL
// item (same rule as backend services/invoice-pdf.service.ts hasDomainHostingItem).

type DocumentTerm = { label: string; text: string };
type DocumentTerms = { title: string; items: DocumentTerm[]; note: string };

export const SUPPORT_APP_BANNER = "/support_app_banner.jpeg";

export function hasDomainHostingItem(items: { name?: string; detail?: string }[]): boolean {
    return items.some((it) => /\b(domain|hosting|ssl)\b/i.test(`${it.name ?? ""} ${it.detail ?? ""}`));
}

export function useDocumentTerms(enabled = true) {
    return useQuery<DocumentTerms>({
        queryKey: ["/document-terms.json"],
        queryFn: async () => {
            const res = await fetch("/document-terms.json", { cache: "no-cache" });
            if (!res.ok) return { title: "", items: [], note: "" };
            const json = await res.json();
            const items: DocumentTerm[] = Array.isArray(json?.items)
                ? json.items.map((t: any) => (typeof t === "string" ? { label: "", text: t } : { label: String(t?.label ?? ""), text: String(t?.text ?? "") }))
                : [];
            return { title: String(json?.title ?? "Terms & Conditions"), items, note: String(json?.note ?? "") };
        },
        staleTime: 5 * 60_000,
        enabled,
    });
}

/** "Scan to Download Customer Support App" banner (all invoices and quotations). */
export function SupportAppBanner({ className }: { className?: string }) {
    const [ok, setOk] = useState(true);
    if (!ok) return null;
    return (
        <img
            src={SUPPORT_APP_BANNER}
            alt="Scan to Download Customer Support App"
            className={cn("w-full max-w-[380px] rounded-sm", className)}
            onError={() => setOk(false)}
        />
    );
}

/** Compact terms list: small print, two columns on wide screens. */
export function DocumentTermsList({ className }: { className?: string }) {
    const { data: terms } = useDocumentTerms();
    if (!terms || terms.items.length === 0) return null;
    return (
        <div className={cn("text-left text-[8.5px] leading-snug text-gray-600 dark:text-zinc-400", className)}>
            <p className="mb-1 text-[9.5px] font-bold text-gray-800 dark:text-zinc-200">{terms.title}</p>
            <ol className="list-decimal gap-x-6 pl-3.5 sm:columns-2 [&>li]:mb-0.5 [&>li]:break-inside-avoid">
                {terms.items.map((t, i) => (
                    <li key={i}>{t.label && <strong className="text-gray-800 dark:text-zinc-200">{t.label}: </strong>}{t.text}</li>
                ))}
            </ol>
            {terms.note && (
                <p className="mt-1"><strong className="text-gray-800 dark:text-zinc-200">Note:</strong> {terms.note}</p>
            )}
        </div>
    );
}

/** Banner + (optionally) terms stacked, for places that show them in one block. */
export function DocumentTermsBlock({ className, showBanner = true, showTerms = true }: { className?: string; showBanner?: boolean; showTerms?: boolean }) {
    return (
        <div className={cn("min-w-0 space-y-3", className)}>
            {showBanner && <SupportAppBanner />}
            {showTerms && <DocumentTermsList />}
        </div>
    );
}
