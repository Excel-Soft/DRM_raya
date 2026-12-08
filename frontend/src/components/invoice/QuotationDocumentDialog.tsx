import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequest } from "@/lib/queryClient";
import { InvoiceReceipt } from "@/components/invoice/InvoiceReceipt";
import { quotationToDocumentData } from "@/components/invoice/quotation-document";

/** Shows a quotation in the invoice document template (logo, From/To, items, totals, terms). */
export function QuotationDocumentDialog({ quotationId, onClose }: { quotationId: string | null; onClose: () => void }) {
    const { data, isLoading, error } = useQuery({
        queryKey: ["/api/quotations", quotationId, "document"],
        queryFn: async () => {
            const res = await apiRequest("GET", `/api/quotations/${quotationId}`);
            const json = await res.json();
            return quotationToDocumentData(json.data);
        },
        enabled: !!quotationId,
    });

    return (
        <Dialog open={!!quotationId} onOpenChange={(o) => { if (!o) onClose(); }}>
            <DialogContent className="max-w-[750px] p-0 border-none bg-transparent shadow-none max-h-[95vh] overflow-y-auto thin-scrollbar">
                <DialogTitle className="sr-only">Quotation</DialogTitle>
                {isLoading ? (
                    <div className="space-y-3 rounded-lg bg-white p-5 dark:bg-zinc-900">
                        <Skeleton className="h-12 w-40" />
                        <Skeleton className="h-6 w-full" />
                        <Skeleton className="h-24 w-full" />
                        <Skeleton className="h-32 w-full" />
                    </div>
                ) : error || !data ? (
                    <div className="rounded-lg bg-white p-6 text-center text-sm text-red-600 dark:bg-zinc-900">
                        {(error as Error)?.message || "Could not load the quotation"}
                    </div>
                ) : (
                    <InvoiceReceipt invoiceData={data} documentType="quotation" onClose={onClose} />
                )}
            </DialogContent>
        </Dialog>
    );
}
