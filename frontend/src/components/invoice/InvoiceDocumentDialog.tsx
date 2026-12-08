import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequest } from "@/lib/queryClient";
import { InvoiceReceipt } from "@/components/invoice/InvoiceReceipt";
import { savedInvoiceToDocumentData } from "@/components/invoice/invoice-document";

/** Shows a saved invoice (drm.invoices) in the invoice document template. */
export function InvoiceDocumentDialog({ invoiceId, onClose }: { invoiceId: string | null; onClose: () => void }) {
    const { data, isLoading, error } = useQuery({
        queryKey: ["/api/account/invoices", invoiceId, "document"],
        queryFn: async () => {
            const res = await apiRequest("GET", `/api/account/invoices/${invoiceId}`);
            return savedInvoiceToDocumentData(await res.json());
        },
        enabled: !!invoiceId,
    });

    return (
        <Dialog open={!!invoiceId} onOpenChange={(o) => { if (!o) onClose(); }}>
            <DialogContent className="max-w-[750px] p-0 border-none bg-transparent shadow-none max-h-[95vh] overflow-y-auto thin-scrollbar">
                <DialogTitle className="sr-only">Invoice</DialogTitle>
                {isLoading ? (
                    <div className="space-y-3 rounded-lg bg-white p-5 dark:bg-zinc-900">
                        <Skeleton className="h-12 w-40" />
                        <Skeleton className="h-6 w-full" />
                        <Skeleton className="h-24 w-full" />
                        <Skeleton className="h-32 w-full" />
                    </div>
                ) : error || !data ? (
                    <div className="rounded-lg bg-white p-6 text-center text-sm text-red-600 dark:bg-zinc-900">
                        {(error as Error)?.message || "Could not load the invoice"}
                    </div>
                ) : (
                    <InvoiceReceipt invoiceData={data} documentType="invoice" onClose={onClose} />
                )}
            </DialogContent>
        </Dialog>
    );
}
