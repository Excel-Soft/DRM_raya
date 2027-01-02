// Maps GET /api/quotations/:id to the InvoiceReceipt document template
// (rendered with documentType="quotation").

const FROM = {
    name: "Web Excels",
    whatsapp: "+92-334-8086611",
    phone: "+92-52-4271592",
    email: "Support@Webexcels.com",
    address: "Al-Amin Center, Paris Rd, Opposite The Sialkot Chamber Of Commerce, Sialkot 51310 Pakistan.",
};

const clean = (v: unknown) => {
    const t = String(v ?? "").trim();
    // migration placeholders are not real contact details
    return !t || /@drm\.migrated\.local$/i.test(t) ? "-" : t;
};

export function quotationToDocumentData(api: { quotation: any; items: any[] }) {
    const q = api.quotation ?? {};
    const items = (api.items ?? []).map((it: any) => ({
        name: it.productName || it.detail || "-",
        detail: it.productName && it.detail && it.detail !== it.productName ? it.detail : "",
        // auto-loaded catalog text: lines of `detail` not in it show red on screen (not in print)
        catalogDetail: it.catalogDetail ?? null,
        price: Number(it.unitPrice) || 0,
        quantity: Number(it.quantity) || 1,
        total: Number(it.itemTotal) || (Number(it.unitPrice) || 0) * (Number(it.quantity) || 1),
        startYear: it.startYear ?? null,
        endYear: it.endYear ?? null,
    }));
    const subTotalUsd = Number(q.subAmount) || Number(q.grandTotal) || items.reduce((s, i) => s + i.total, 0);
    const rate = Number(q.dollarRate) || 280;
    const subTotalPkr = Math.round(subTotalUsd * rate);
    const type = String(q.discountType || "").toUpperCase();
    const val = Number(q.discountValue) || 0;
    const discountPkr = type === "PERCENT" || type === "PERCENTAGE" ? Math.round((subTotalPkr * val) / 100) : Math.round(val);
    const storedPkr = Number(q.pkrTotal);
    const totalPkr = Number.isFinite(storedPkr) && storedPkr > 0 ? Math.round(storedPkr) : Math.max(0, subTotalPkr - discountPkr);
    return {
        invoiceNumber: String(q.legacyNumber || q.quotationNo || q.id || ""),
        date: new Date(q.createdAt || Date.now()),
        from: FROM,
        to: {
            name: q.company || q.accountHolder || "-",
            phone: clean(q.contact || q.customerPhone),
            email: clean(q.email),
            address: clean(q.customerAddress),
        },
        items,
        subTotalUsd,
        subTotalPkr,
        taxUsd: Number(q.gstAmount) || 0,
        discountPkr,
        totalPkr,
    };
}
