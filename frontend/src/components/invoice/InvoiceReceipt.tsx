import React from "react";
import { DocumentTermsList, SupportAppBanner, hasDomainHostingItem } from "@/components/invoice/DocumentTermsBlock";
import { format } from "date-fns";
import { cn } from "@/lib/utils";
import { markChangedDetailLines } from "@/lib/detail-diff";

interface InvoiceReceiptProps {
    invoiceData: {
        invoiceNumber: string;
        date: Date;
        from: {
            name: string;
            whatsapp: string;
            phone: string;
            email: string;
            address: string;
        };
        to: {
            name: string;
            phone: string;
            email: string;
            address: string;
        };
        items: Array<{
            name: string;
            detail: string;
            price: number;
            quantity: number;
            total: number;
            startYear?: number | string | null;
            endYear?: number | string | null;
            /** Catalog (auto-loaded) detail: changed lines show red on screen only. */
            catalogDetail?: string | null;
        }>;
        subTotalUsd: number;
        subTotalPkr: number;
        taxUsd: number;
        discountPkr: number;
        totalPkr: number;
    };
    onClose?: () => void;
    hideButtons?: boolean;
    /** Same template for quotations: changes the number label, title and footer. */
    documentType?: "invoice" | "quotation";
}

const detailText = (text: string | null | undefined) =>
    String(stripAlibabaSuffix(text) ?? "").replace(/<br\s*\/?>/gi, "\n");

const stripAlibabaSuffix = (text: string | null | undefined): string => {
    if (!text) return "";
    return text
        .replace(/\s*\([^)]*\)/gi, "")
        .trim();
};

/** Domain / hosting / SSL / VPS lines carry a service period. */
const isPeriodItem = (item: { name?: string; detail?: string }) =>
    /\b(domain|hosting|ssl|vps)\b|\.(com|net|org|pk)\b/i.test(`${item.name ?? ""} ${item.detail ?? ""}`);

/**
 * "From / To" of an IT service line: the item's own years, else the period the
 * quotation / invoice form wrote into the detail -- "(2026 to 2027)" or
 * "(18/07/2026) to (18/07/2027)". stripAlibabaSuffix removes those brackets
 * from the detail, so without this the period never showed on the document.
 */
const itemPeriod = (item: { name?: string; detail?: string; startYear?: number | string | null; endYear?: number | string | null }) => {
    if (!isPeriodItem(item)) return null;
    if (item.startYear && item.endYear) return { from: String(item.startYear), to: String(item.endYear) };
    const text = `${item.detail ?? ""} ${item.name ?? ""}`;
    const dates = text.match(/(\d{1,2}[/.-]\d{1,2}[/.-]\d{4})\)?\s*(?:to|-|–)\s*\(?(\d{1,2}[/.-]\d{1,2}[/.-]\d{4})/i);
    if (dates) return { from: dates[1], to: dates[2] };
    const years = text.match(/\b(20\d{2})\s*(?:to|-|–)\s*(20\d{2})\b/i);
    if (years) return { from: years[1], to: years[2] };
    return null;
};

/**
 * Print only the document. window.print() printed the whole page, and the fixed-position
 * preview modal repeated on every printed page of the page behind it (a quotation came out
 * 8 times). Copy the document + the app's styles into a hidden iframe and print that.
 */
function printDocumentElement(el: HTMLElement | null, title: string) {
    if (!el) return;
    const iframe = document.createElement("iframe");
    iframe.setAttribute("aria-hidden", "true");
    iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    if (!doc || !win) { iframe.remove(); window.print(); return; }
    const styles = Array.from(document.querySelectorAll('style, link[rel="stylesheet"]')).map((n) => n.outerHTML).join("");
    const safeTitle = title.replace(/[<>&]/g, "");
    doc.open();
    doc.write(`<!doctype html><html><head><meta charset="utf-8"><base href="${document.baseURI}"><title>${safeTitle}</title>${styles}
<style>@page{margin:8mm}html,body{background:#fff!important;margin:0}.no-print{display:none!important}
.invoice-print-container{box-shadow:none!important;border:0!important;max-width:none!important;margin:0!important}
*{-webkit-print-color-adjust:exact;print-color-adjust:exact}.doc-changed{color:inherit!important;font-weight:inherit!important}</style></head><body>${el.outerHTML}</body></html>`);
    doc.close();
    let printed = false;
    const go = () => {
        if (printed) return;
        printed = true;
        win.focus();
        win.print();
        setTimeout(() => iframe.remove(), 1000);
    };
    // Wait for stylesheets and images (logo / QR) so the print is complete.
    const pending = [
        ...Array.from(doc.querySelectorAll('link[rel="stylesheet"]')).map((l) => new Promise<void>((r) => { (l as HTMLLinkElement).onload = () => r(); (l as HTMLLinkElement).onerror = () => r(); })),
        ...Array.from(doc.images).filter((img) => !img.complete).map((img) => new Promise<void>((r) => { img.onload = () => r(); img.onerror = () => r(); })),
    ];
    Promise.all(pending).then(() => setTimeout(go, 50));
    setTimeout(go, 3000); // never hang if a resource does not report back
}

const formatInvoiceNo = (invNum: string | null | undefined): string => {
    if (!invNum) return "9876";
    const str = invNum.toString().trim();
    // Extract numbers only (strips letters, dashes, hex characters like 'd' in UUID)
    const digitsOnly = str.replace(/\D/g, "");
    if (digitsOnly.length > 0) {
        return digitsOnly;
    }
    // Fallback numeric hash if input string contains no digits
    let sum = 0;
    for (let i = 0; i < str.length; i++) {
        sum += str.charCodeAt(i);
    }
    return String(1000 + (sum % 9000));
};

export function InvoiceReceipt({ invoiceData, onClose, hideButtons, documentType = "invoice" }: InvoiceReceiptProps) {
    const printRef = React.useRef<HTMLDivElement>(null);
    const docLabel = documentType === "quotation" ? "Quotation" : "Invoice";
    return (
        <div ref={printRef} className="invoice-print-container bg-white p-5 max-w-3xl mx-auto shadow-lg border rounded-lg overflow-hidden font-sans dark:bg-zinc-900">
            <div className="flex justify-between items-start mb-6 gap-4">
                <div className="flex items-center gap-2">
                    <img
                        src="/webexcels-logo.png"
                        alt="Web Excels Logo"
                        className="h-12 w-auto object-contain"
                        onError={(e) => {
                            (e.target as HTMLImageElement).src = 'https://via.placeholder.com/60/00a65a/ffffff?text=WE';
                        }}
                    />
                </div>
                <div className="text-right text-[12px] text-gray-800 font-medium dark:text-zinc-300 whitespace-nowrap pt-1">
                    <p><span className="font-bold">{docLabel} No:</span> {formatInvoiceNo(invoiceData.invoiceNumber)}</p>
                    <p><span className="font-bold">Date:</span> {format(invoiceData.date, "yyyy-MM-dd HH:mm:ss")}</p>
                </div>
            </div>

            {/* Invoice Header Section */}
            <div className="flex items-center gap-3 mb-4">
                <div className="flex-1 h-6 bg-[#00a65a]"></div>
                <h2 className="text-2xl font-black text-gray-800 tracking-wider uppercase dark:text-zinc-100">{docLabel}</h2>
                <div className="flex-1 h-6 bg-[#00a65a]"></div>
            </div>

            {/* Addresses Section */}
            <div className="grid grid-cols-2 gap-6 mb-6 border-b border-gray-100 pb-4 dark:border-zinc-800">
                <div className="space-y-1">
                    <h3 className="font-bold text-[12px] text-gray-800 border-b border-gray-300 inline-block uppercase dark:text-zinc-100 dark:border-zinc-800">From:</h3>
                    <p className="font-bold text-[11px]">{invoiceData.from.name}</p>
                    <p className="text-[10px] text-gray-600 font-medium dark:text-zinc-300">{invoiceData.from.whatsapp} (Whatsapp)</p>
                    <p className="text-[10px] text-gray-600 font-medium dark:text-zinc-300">{invoiceData.from.phone}</p>
                    <p className="text-[10px] text-gray-600 font-medium dark:text-zinc-300">{invoiceData.from.email}</p>
                    <p className="text-[10px] text-gray-600 font-medium max-w-[200px] dark:text-zinc-300">{invoiceData.from.address}</p>
                </div>
                <div className="space-y-1 text-right">
                    <h3 className="font-bold text-[12px] text-gray-800 border-b border-gray-300 inline-block uppercase dark:text-zinc-100 dark:border-zinc-800">To:</h3>
                    <p className="font-bold text-[11px]">{stripAlibabaSuffix(invoiceData.to.name)}</p>
                    <p className="text-[10px] text-gray-600 font-medium dark:text-zinc-300">Phone: {invoiceData.to.phone}</p>
                    <p className="text-[10px] text-gray-600 font-medium dark:text-zinc-300">Email: {invoiceData.to.email}</p>
                    <p className="text-[10px] text-gray-600 font-medium dark:text-zinc-300">Address: {invoiceData.to.address || "..."}</p>
                </div>
            </div>

            {/* Items Table */}
            <table className="w-full border-collapse mb-6 border-2 border-gray-600 dark:border-zinc-800">
                <thead>
                    <tr className="bg-[#343a40] text-white text-[11px] font-bold">
                        <th className="py-2 px-3 text-center border-r border-gray-500 w-10 dark:border-zinc-800">Sl.</th>
                        <th className="py-2 px-3 text-left border-r border-gray-500 dark:border-zinc-800">Item Description</th>
                        <th className="py-2 px-3 text-center border-r border-gray-500 w-20 dark:border-zinc-800">Price</th>
                        <th className="py-2 px-3 text-center border-r border-gray-500 w-20 dark:border-zinc-800">Qty</th>
                        <th className="py-2 px-3 text-center w-20">Total</th>
                    </tr>
                </thead>
                <tbody>
                    {invoiceData.items.map((item, idx) => (
                        <tr key={idx} className="text-[10px] text-gray-800 border-b border-gray-600 last:border-b-0 dark:text-zinc-100 dark:border-zinc-800">
                            <td className="py-2 px-3 text-center border-r border-gray-600 font-bold dark:border-zinc-800">{idx + 1}</td>
                            <td className="py-2 px-3 border-r border-gray-600 dark:border-zinc-800">
                                <p className="font-bold">{stripAlibabaSuffix(item.name)}</p>
                                <p className="text-[9px] text-gray-500 leading-tight whitespace-pre-line dark:text-zinc-400">
                                    {item.catalogDetail
                                        ? markChangedDetailLines(detailText(item.detail), detailText(item.catalogDetail)).map((l, i, arr) => (
                                              <React.Fragment key={i}>
                                                  {l.changed ? (
                                                      <span className="doc-changed font-semibold text-red-600 dark:text-red-400" title="Changed from the product's default detail">{l.text}</span>
                                                  ) : l.text}
                                                  {i < arr.length - 1 ? "\n" : null}
                                              </React.Fragment>
                                          ))
                                        : detailText(item.detail)}
                                </p>
                                {(() => {
                                    const period = itemPeriod(item);
                                    return period ? (
                                        <p className="mt-0.5 text-[9px] font-semibold text-gray-700 dark:text-zinc-300">
                                            From: {period.from} &nbsp; To: {period.to}
                                        </p>
                                    ) : null;
                                })()}
                            </td>
                            <td className="py-2 px-3 text-center border-r border-gray-600 dark:border-zinc-800">${item.price}</td>
                            <td className="py-2 px-3 text-center border-r border-gray-600 dark:border-zinc-800">
                                {((item.name || "").toLowerCase().includes("product posting") || (item.detail || "").toLowerCase().includes("product posting")) && (item.quantity === 1 || !item.quantity)
                                    ? 100
                                    : item.quantity}
                            </td>
                            <td className="py-2 px-3 text-center font-bold text-gray-700 dark:text-zinc-400">{item.total}</td>
                        </tr>
                    ))}
                </tbody>
            </table>

            {/* Support-app banner (left) and Totals (right), as in the old invoice; terms below,
                only when the document has a domain / hosting / SSL item */}
            <div className="mb-4 flex flex-col-reverse gap-6 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 flex-1"><SupportAppBanner /></div>
            <div className="flex flex-col items-end space-y-1 pr-2">
                <div className="flex justify-between w-40 text-[11px] font-bold text-gray-700 dark:text-zinc-400">
                    <span>Sub Total:</span>
                    <span>${invoiceData.subTotalUsd}</span>
                </div>
                <div className="flex justify-between w-40 text-[11px] font-bold text-gray-700 dark:text-zinc-400">
                    <span>Sub Total:</span>
                    <span>{invoiceData.subTotalPkr} Pkr</span>
                </div>
                <div className="flex justify-between w-40 text-[11px] font-bold text-gray-700 dark:text-zinc-400">
                    <span>Tax:</span>
                    <span>${invoiceData.taxUsd}</span>
                </div>
                <div className="flex justify-between w-40 text-[11px] font-bold text-gray-700 dark:text-zinc-400">
                    <span>Discount:</span>
                    <span>{invoiceData.discountPkr} Pkr</span>
                </div>
                <div className="mt-2 w-44 bg-[#00a65a] text-white p-1.5 flex justify-between items-center rounded-sm shadow-sm">
                    <span className="text-[12px] font-bold tracking-wide uppercase">Total:</span>
                    <span className="text-[13px] font-black">{invoiceData.totalPkr} Pkr</span>
                </div>
            </div>
            </div>

            {hasDomainHostingItem(invoiceData.items) && (
                <DocumentTermsList className="mb-6 border-t border-gray-100 pt-3 dark:border-zinc-800" />
            )}

            {/* Footer Section */}
            <div className="border-t-2 border-[#00a65a] pt-4 mt-8 flex flex-col items-center gap-1.5 dark:border-zinc-800">
                <p className="text-[12px] font-black tracking-tight text-gray-800 dark:text-zinc-100">
                    This {docLabel} Only For <span className="text-[#00a65a] dark:text-zinc-400">{stripAlibabaSuffix(invoiceData.to.name)}</span>. Copyright 2026 Reserved By Webexcels.
                </p>
                {!hideButtons && (
                    <div className="flex gap-4 mt-4 no-print">
                        <button
                            onClick={() => printDocumentElement(printRef.current, `${docLabel} ${invoiceData?.to?.name ?? ""}`.trim())}
                            className="bg-[#00a65a] text-white py-1.5 px-6 rounded-md font-bold text-xs hover:bg-[#008d4c] shadow-sm transition-all active:scale-95"
                        >
                            Print Now
                        </button>
                        {onClose && (
                            <button
                                onClick={onClose}
                                className="bg-gray-100 text-gray-700 py-1.5 px-6 rounded-md font-bold text-xs hover:bg-gray-200 transition-all active:scale-95 dark:bg-zinc-900 dark:text-zinc-400"
                            >
                                Close
                            </button>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
