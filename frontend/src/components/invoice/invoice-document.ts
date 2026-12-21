// Saved invoice (drm.invoices row from GET /api/account/invoices/:id) -> InvoiceReceipt data.
// Same rules as the server PDF (backend services/invoice-pdf.service.ts). Two item formats exist:
//  - app invoices:      { name, detail, unitPrice ($), quantity, totalPkr }   subtotal/total in USD
//  - old DRM (LEG-...): { name, description, unitPrice ($), quantity, total }  subtotal/total in PKR

const FROM = {
    name: "Web Excels",
    whatsapp: "+92-334-8086611",
    phone: "+92-52-4271592",
    email: "Support@Webexcels.com",
    address: "Al-Amin Center, Paris Rd, Opposite The Sialkot Chamber Of Commerce, Sialkot 51310 Pakistan",
};

const num = (v: unknown) => {
    const n = Number(String(v ?? "").replace(/[^0-9.-]/g, ""));
    return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;
const plain = (html: unknown) =>
    String(html ?? "")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
        .replace(/\r/g, "")
        .split("\n").map((l) => l.trim()).filter(Boolean).join("\n");

export function savedInvoiceToDocumentData(
    inv: any,
    fallback: { name?: string; phone?: string; email?: string; address?: string } = {},
) {
    let raw: any[] = [];
    try {
        const parsed = typeof inv?.items === "string" ? JSON.parse(inv.items) : inv?.items;
        raw = Array.isArray(parsed) ? parsed : [];
    } catch { raw = []; }
    const rate = num(inv?.dollarRate ?? inv?.dollar_rate) || 280;
    const appFormat = raw.some((it) => it && it.totalPkr != null);
    const items = raw.map((it) => {
        const price = num(it?.unitPrice ?? it?.price);
        const quantity = num(it?.quantity ?? it?.qty) || 1;
        const total = it?.totalPkr != null ? num(it.totalPkr) : it?.total != null ? num(it.total) : price * quantity * rate;
        const detail = plain(it?.detail ?? it?.description);
        // "Service" was saved as a placeholder when the product was not found by id; the
        // productId then holds the real product name (e.g. "Domain Registration").
        const pid = plain(it?.productId);
        const rawName = plain(it?.name);
        const name = rawName && rawName.toLowerCase() !== "service" ? rawName
            : pid && !/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(pid) ? pid
            : rawName || detail.split("\n")[0] || "Service";
        return { name, detail, price: round2(price), quantity, total: Math.round(total) };
    });
    // app invoices keep USD rounded to cents (e.g. 80000.74 for an 80,000 Pkr deal): snap to 10 Pkr
    const toPkr = (usd: number) => {
        const v = usd * rate;
        const ten = Math.round(v / 10) * 10;
        return Math.abs(v - ten) <= rate * 0.006 ? ten : Math.round(v);
    };
    const subTotalUsd = round2(items.reduce((s, it) => s + it.price * it.quantity, 0));
    const taxUsd = round2(num(inv?.tax));
    const subTotalPkr = Math.round(appFormat ? num(inv?.subtotal) * rate : num(inv?.subtotal));
    const totalPkr = appFormat ? toPkr(num(inv?.total)) : Math.round(num(inv?.total));
    const discountPkr = Math.max(0, Math.round(subTotalPkr + (appFormat ? taxUsd * rate : 0) - totalPkr));
    const email = String(inv?.customerEmail ?? inv?.customer_email ?? "");
    return {
        invoiceNumber: String(inv?.invoiceNumber ?? inv?.invoice_number ?? ""),
        date: new Date(inv?.issueDate ?? inv?.issue_date ?? inv?.createdAt ?? inv?.created_at ?? Date.now()),
        from: FROM,
        to: {
            name: inv?.customerName || inv?.customer_name || fallback.name || "N/A",
            phone: fallback.phone || "N/A",
            email: (email && !email.endsWith(".local") ? email : fallback.email) || "N/A",
            address: inv?.customerAddress || inv?.customer_address || fallback.address || "N/A",
        },
        items,
        subTotalUsd,
        subTotalPkr,
        taxUsd,
        discountPkr,
        totalPkr,
    };
}
