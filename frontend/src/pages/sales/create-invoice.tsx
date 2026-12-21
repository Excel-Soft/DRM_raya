import { useState, useEffect, useMemo, useRef } from "react";
import { useRoute, useLocation } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, mutationRequest } from "@/lib/queryClient";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Trash2, ChevronsUpDown, Check } from "lucide-react";
import { format } from "date-fns";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { InvoiceReceipt } from "@/components/invoice/InvoiceReceipt";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { cn } from "@/lib/utils";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import html2canvas from "html2canvas";
import { useReactToPrint } from "react-to-print";
import { useServiceExecutiveCreateGates } from "@/hooks/use-ui-workflow-config";
import Swal from "sweetalert2";
import { isDepartmentAllowedFor, useDepartmentCodeNames } from "@/lib/department-access";

// Allowed departments are stored as department codes (e.g. "LEGACY-2" = Sales Department);
// resolved to names with the /api/drm/departments list loaded by CreateInvoice.
let deptCodeNames: Map<string, string> = new Map();
const isDepartmentAllowed = (userRole: string, allowedDeps: string[]) =>
    isDepartmentAllowedFor(userRole, allowedDeps, deptCodeNames);

interface InvoiceItem {
    id: string;
    productId: string;
    detail: string;
    unitPrice: number;
    quantity: number;
    totalPkr: number;
    discount: number;
    /** AB discount (USD per unit) from the source quotation — display only, already in unitPrice. */
    abDiscountUsd?: number;
}

interface Customer {
    id: string;
    companyName: string;
    accountName: string;
    email: string;
    phone: string;
    address?: string | null;
    city?: string | null;
    country?: string | null;
}

function ProductCombobox({ item, products, flatProducts, updateItemProduct }: { item: InvoiceItem; products: any[]; flatProducts: any[]; updateItemProduct: (itemId: string, productId: string, selectedProduct: any) => void }) {
    const [open, setOpen] = useState(false);

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <Button
                    variant="outline"
                    role="combobox"
                    aria-expanded={open}
                    className="w-full justify-between bg-white border-slate-200 h-11 focus:ring-emerald-500 font-normal dark:bg-zinc-900 dark:border-zinc-800 overflow-hidden text-ellipsis whitespace-nowrap"
                >
                    <span className="truncate">{item.productId ? flatProducts.find((p: any) => p.id === item.productId)?.name || "Select" : "Select"}</span>
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[300px] p-0" align="start">
                <Command>
                    <CommandInput placeholder="Search product..." />
                    <CommandList>
                        <CommandEmpty>No product found.</CommandEmpty>
                        <CommandGroup>
                            {flatProducts.map((product: any) => (
                                <CommandItem
                                    key={product.id}
                                    value={product.name}
                                    onSelect={() => {
                                        const allowedDeps = product.routeDepartments || [];
                                        const role = typeof window !== "undefined" ? sessionStorage.getItem("userRole") || "sales_executive" : "sales_executive";
                                        
                                        if (!isDepartmentAllowed(role, allowedDeps)) {
                                            Swal.fire({
                                                icon: "error",
                                                title: "Access Denied",
                                                text: "You cannot create a Quotation or Invoice for this service. Please get this service allowed first."
                                            });
                                            setOpen(false);
                                            return;
                                        }

                                        updateItemProduct(item.id, product.id, product);
                                        setOpen(false);
                                    }}
                                    className={cn("text-slate-700", item.productId === product.id ? "bg-emerald-600 text-white" : "")}
                                >
                                    {product.name}
                                </CommandItem>
                            ))}
                        </CommandGroup>
                    </CommandList>
                </Command>
            </PopoverContent>
        </Popover>
    );
}

export default function CreateInvoice() {
    deptCodeNames = useDepartmentCodeNames();
    const [, params] = useRoute("/sales/create-invoice/:customerId");
    const [, setLocation] = useLocation();
    const { toast } = useToast();
    const customerId = params?.customerId;
    const receiptRef = useRef<HTMLDivElement>(null);

    // Set when opened via "Create Invoice" on an Approved quotation (see
    // MyQuotationsWidget) — pre-fills the items below from that quotation
    // and tags the created invoice with quotationId so the backend can mark
    // the quotation "Converted" (and so requireManualInvoiceCreator can
    // verify a sales_executive owns an actually-approved quotation).
    const quotationId = useMemo(() => {
        if (typeof window === "undefined") return undefined;
        return new URLSearchParams(window.location.search).get("quotationId") || undefined;
    }, []);
    const { data: quotationData } = useQuery<{ success: boolean; data: { quotation: any; items: any[] } }>({
        queryKey: [`/api/quotations/${quotationId}`],
        queryFn: async () => {
            const res = await apiRequest("GET", `/api/quotations/${quotationId}`);
            return res.json();
        },
        enabled: !!quotationId,
    });
    const [prefilledFromQuotation, setPrefilledFromQuotation] = useState(false);
    // An invoice created from an Approved quotation must reflect exactly
    // what the HOD approved — editing items here (or removing/adding lines)
    // afterward would defeat the point of the approval step, so every
    // product/pricing field becomes read-only and the Delete / Add Product
    // actions are hidden entirely once that quotation data is locked in.
    const isLockedFromQuotation = !!quotationId;

    const userRoleName = (typeof window !== "undefined" ? sessionStorage.getItem("userRole") : "")?.toLowerCase().replace(/\s+/g, "_") || "";
    // Service Executive is admitted the same way the Private Pool's invoice
    // button is gated (useServiceExecutiveCreateGates) — this page enforced
    // sales_executive only, so a Service Executive with the config flag
    // enabled could see the button but still hit this page-level denial.
    const { canCreateManualInvoice } = useServiceExecutiveCreateGates();
    const canCreateInvoice = userRoleName === "sales_executive" || (userRoleName === "service_executive" && canCreateManualInvoice);

    const [dollarRate, setDollarRate] = useState(280);

    const [items, setItems] = useState<InvoiceItem[]>([
        { id: Math.random().toString(36).substr(2, 9), productId: "", detail: "", unitPrice: 0.5, quantity: 1, totalPkr: 0.5 * dollarRate, discount: 0 }
    ]);

    const [subAmount, setSubAmount] = useState(0);
    const [gstPercent, setGstPercent] = useState(0);
    const [totalAmount, setTotalAmount] = useState(0);
    const [pkrDiscountValue, setPkrDiscountValue] = useState(0);
    const [discountType, setDiscountType] = useState<"percentage" | "amount">("percentage");
    const [grandTotal, setGrandTotal] = useState(0);
    const [pkrAmount, setPkrAmount] = useState(0);
    const [showReceipt, setShowReceipt] = useState(false);
    const [lastSavedInvoice, setLastSavedInvoice] = useState<any>(null);

    const { data: customer, isLoading: isLoadingCustomer, isError: isCustomerError } = useQuery<Customer>({
        queryKey: [`/api/sales/customers/${customerId}`],
        enabled: !!customerId,
        select: (res: any) => res.data || res,
    });

    const customerAddress = [customer?.address, customer?.city, customer?.country].filter(Boolean).join(", ") || "N/A";

    const { data: invoiceInfo } = useQuery<{ invoiceNumber: string }>({
        queryKey: ["/api/account/invoices/next-number"],
    });

    const { data: meData } = useQuery<{ data: any }>({
        queryKey: ["/api/auth/me"],
    });

    const { data: products = [] } = useQuery({
        queryKey: ["/api/sales/services"],
        select: (data: any) => data.items || data.data || data || [],
    });

    const flatProducts = useMemo(() => {
        const list: any[] = [];
        for (const p of products) {
            if (p.subServices && p.subServices.length > 0) {
                for (const sub of p.subServices) {
                    const subRouteDeps = sub.routeDepartments && sub.routeDepartments.length > 0 ? sub.routeDepartments : (p.routeDepartments || []);
                    const subProjDep = sub.projectDepartment || p.projectDepartment;
                    
                    list.push({ 
                        ...sub, 
                        parentName: p.name, 
                        price: sub.price ?? p.price, 
                        description: sub.description !== null && sub.description !== undefined ? sub.description : (p.description !== null && p.description !== undefined ? p.description : sub.name),
                        routeDepartments: subRouteDeps,
                        projectDepartment: subProjDep
                    });
                    
                    if (sub.subSubservices && sub.subSubservices.length > 0) {
                        for (const subSub of sub.subSubservices) {
                            list.push({
                                ...subSub,
                                parentName: `${p.name} > ${sub.name}`,
                                price: subSub.price ?? sub.price ?? p.price,
                                description: subSub.description !== null && subSub.description !== undefined ? subSub.description : (sub.description !== null && sub.description !== undefined ? sub.description : subSub.name),
                                routeDepartments: subSub.routeDepartments && subSub.routeDepartments.length > 0 ? subSub.routeDepartments : subRouteDeps,
                                projectDepartment: subSub.projectDepartment || subProjDep
                            });
                        }
                    }
                }
            } else {
                list.push({
                    ...p,
                    parentName: p.name,
                    routeDepartments: p.routeDepartments || [],
                    projectDepartment: p.projectDepartment || null
                });
            }
        }
        // Same service name can appear as a configured top-level Attributes row
        // and as a blank nested subservice (quotation productId often points at
        // the nested copy). Inherit Allowed/Project from the configured twin.
        const byName = new Map<string, { routeDepartments: string[]; projectDepartment: string | null }>();
        for (const item of list) {
            const key = String(item.name || "").trim().toLowerCase();
            if (!key) continue;
            const rd = Array.isArray(item.routeDepartments) ? item.routeDepartments : [];
            const pd = item.projectDepartment || null;
            if (rd.length === 0 && !pd) continue;
            const prev = byName.get(key);
            if (!prev) {
                byName.set(key, { routeDepartments: rd, projectDepartment: pd });
            } else {
                if (prev.routeDepartments.length === 0 && rd.length > 0) prev.routeDepartments = rd;
                if (!prev.projectDepartment && pd) prev.projectDepartment = pd;
            }
        }
        return list.map((item) => {
            const key = String(item.name || "").trim().toLowerCase();
            const cfg = byName.get(key);
            if (!cfg) return item;
            const rd = Array.isArray(item.routeDepartments) ? item.routeDepartments : [];
            return {
                ...item,
                routeDepartments: rd.length > 0 ? rd : cfg.routeDepartments,
                projectDepartment: item.projectDepartment || cfg.projectDepartment,
            };
        });
    }, [products]);

    // Item title for the invoice. productId is a (sub)service id, but invoices made from a
    // follow-up/quotation can carry the product name itself (e.g. "Platinum Hosting Plan"):
    // match it by name too instead of falling back to the placeholder "Service".
    const productNameFor = (productId: any): string => {
        const id = String(productId ?? "").trim();
        if (!id) return "Service";
        const byId = flatProducts.find((p: any) => p.id === id)?.name || products.find((p: any) => p.id === id)?.name;
        if (byId) return byId;
        const key = id.toLowerCase().replace(/\s+/g, " ");
        const byName = flatProducts.find((p: any) => String(p.name || "").trim().toLowerCase().replace(/\s+/g, " ") === key)?.name
            || products.find((p: any) => String(p.name || "").trim().toLowerCase().replace(/\s+/g, " ") === key)?.name;
        if (byName) return byName;
        return /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id) ? "Service" : id;
    };

    useEffect(() => {
        if (!quotationId || prefilledFromQuotation) return;
        const quotationItems = quotationData?.data?.items;
        const quotation = quotationData?.data?.quotation;
        if (!quotationItems) return;

        // Carry dollar rate + PKR Extra Discount from the approved quotation
        // so a ₨56,000 "In Amount" discount still nets to ₨0 on the invoice
        // (previously only line items were copied and discount was dropped).
        const qRate = Number(quotation?.dollarRate) || dollarRate || 280;
        if (quotation?.dollarRate != null) {
            setDollarRate(qRate);
        }
        const qDiscType = String(quotation?.discountType || "").toUpperCase();
        if (qDiscType === "PERCENT" || qDiscType === "PERCENTAGE") {
            setDiscountType("percentage");
        } else if (qDiscType === "AMOUNT") {
            setDiscountType("amount");
        }
        if (quotation?.discountValue != null) {
            setPkrDiscountValue(Number(quotation.discountValue) || 0);
        }

        setItems(
            quotationItems.length
                ? quotationItems.map((it: any) => {
                      // Quotations store real per-unit pricing (unitPrice x
                      // quantity = line total); this Invoice page's own
                      // convention is unitPrice fixed at 1 with quantity
                      // carrying the dollar amount (confirmed against every
                      // existing invoice row: SSL Certificate unitPrice=1/
                      // quantity=35, Logo Design unitPrice=1/quantity=19,
                      // etc. — see the fresh-product-select handler below,
                      // which already does this). Converting here keeps a
                      // quotation-sourced line consistent with that
                      // convention instead of carrying over the quotation's
                      // raw unitPrice/quantity verbatim (same grand total
                      // either way, but the wrong breakdown — and these
                      // fields are read-only once locked from a quotation,
                      // so there was no way to fix it after the fact).
                      // Prefer the quotation's own stored itemTotal (computed
                      // at save time via computeLineItemUsd, which special-
                      // cases at least one product — "Xlserp - Free Website"
                      // — where unitPrice x quantity would be wrong) over
                      // re-deriving it here.
                      const lineTotalUsd =
                          it.itemTotal != null ? Number(it.itemTotal) : (Number(it.unitPrice) || 0) * (Number(it.quantity) || 1);
                      // Show the real breakdown: Unit Price = per-unit dollar price, Quantity = count
                      // (unit price x quantity = line total, so the grand total is unchanged).
                      const qty = Number(it.quantity) > 0 ? Number(it.quantity) : 1;
                      return {
                          id: Math.random().toString(36).substr(2, 9),
                          productId: it.productId || "",
                          detail: it.detail || "",
                          unitPrice: Math.round((lineTotalUsd / qty) * 100) / 100,
                          quantity: qty,
                          totalPkr: lineTotalUsd * qRate,
                          discount: 0,
                          abDiscountUsd: Number(it.abDiscount ?? 0) || 0,
                      };
                  })
                : items,
        );
        setPrefilledFromQuotation(true);
    }, [quotationId, quotationData, prefilledFromQuotation, dollarRate]);

    useEffect(() => {
        const subPkr = items.reduce((acc, item) => acc + (item.totalPkr - item.discount), 0);
        setSubAmount(subPkr);

        const gstAmount = (subPkr * gstPercent) / 100;
        const totalPkr = subPkr + gstAmount;
        setTotalAmount(totalPkr);

        let finalDiscount = 0;
        if (discountType === "percentage") {
            finalDiscount = (totalPkr * pkrDiscountValue) / 100;
        } else {
            finalDiscount = pkrDiscountValue;
        }

        const gTotalPkr = totalPkr - finalDiscount;
        setPkrAmount(gTotalPkr);
        setGrandTotal(gTotalPkr / dollarRate);
    }, [items, gstPercent, pkrDiscountValue, discountType, dollarRate]);

    const addItem = () => {
        setItems([...items, { id: Math.random().toString(36).substr(2, 9), productId: "", detail: "", unitPrice: 0, quantity: 1, totalPkr: 0, discount: 0 }]);
    };

    const removeItem = (id: string) => {
        setItems(items.filter(item => item.id !== id));
    };

    const updateItem = (id: string, field: keyof InvoiceItem, value: any) => {
        setItems(items.map(item => {
            if (item.id === id) {
                const updated = { ...item, [field]: value };
                if (field === "unitPrice" || field === "quantity") {
                    const isXlserp = flatProducts.find((p: any) => p.id === item.productId)?.name === 'Xlserp - Free Website';
                    updated.totalPkr = isXlserp ? (Number(updated.quantity) / 90) * 25600 : Number(updated.unitPrice) * Number(updated.quantity) * dollarRate;
                }
                return updated;
            }
            return item;
        }));
    };
    const [finalInvoiceNumber, setFinalInvoiceNumber] = useState<string>("");

    const createInvoiceMutation = useMutation({
        mutationFn: async (payload: any) => {
            return await mutationRequest("POST", "/api/account/invoices", payload);
        },
        onSuccess: (data: any, variables: any) => {
            toast({ title: "Invoice Created", description: "The invoice has been saved successfully." });
            setLastSavedInvoice(data.data || data);
            setFinalInvoiceNumber(data?.data?.invoiceNumber || data?.data?.invoice_number || data?.invoiceNumber || data?.invoice_number || variables.invoiceNumber);
            setShowReceipt(true);
            setTimeout(() => handleDownload(), 500);
        },
        onError: (err: Error) => {
            toast({ title: "Error", description: err.message, variant: "destructive" });
        }
    });

    const updateInvoiceMutation = useMutation({
        mutationFn: async ({ id, payload }: { id: string, payload: any }) => {
            const { invoiceNumber, ...updatePayload } = payload;
            return await mutationRequest("PATCH", `/api/account/invoices/${id}`, updatePayload);
        },
        onSuccess: (data: any, variables: any) => {
            toast({ title: "Invoice Updated", description: "The invoice has been updated successfully." });
            setLastSavedInvoice(data.data || data);
            setFinalInvoiceNumber(data?.data?.invoiceNumber || data?.data?.invoice_number || data?.invoiceNumber || data?.invoice_number || variables.payload.invoiceNumber);
            setShowReceipt(true);
            setTimeout(() => handleDownload(), 500);
        },
        onError: (err: Error) => {
            toast({ title: "Error", description: err.message, variant: "destructive" });
        }
    });

    const handleSave = () => {
        if (!customer) {
            toast({ title: "No customer", description: "Please wait for customer data to load.", variant: "destructive" });
            return;
        }

        // Validate departments. Allowed (routeDepartments) gates who can invoice;
        // Project (projectDepartment) is the target routing dept shown in Attributes.
        // Duplicate catalog rows often leave nested copies blank while the
        // top-level Attributes row is configured — treat either field as enough
        // to prove the service is wired, then enforce Allowed via role.
        const role =
            (typeof window !== "undefined" ? sessionStorage.getItem("userRole") : null) ||
            meData?.data?.role ||
            meData?.data?.roleId ||
            "sales_executive";
        for (const item of items) {
            const product = flatProducts.find(p => p.id === item.productId);
            if (product) {
                const routeDepts = product.routeDepartments || [];
                const projectDept = product.projectDepartment || null;
                if (routeDepts.length === 0 && !projectDept) {
                    toast({
                        title: "Target Department Not Found",
                        description: `Target department not found for service "${product.name}". Please contact management to add a target department for this service.`,
                        variant: "destructive"
                    });
                    return;
                }
                if (routeDepts.length > 0 && !isDepartmentAllowed(role, routeDepts)) {
                    toast({
                        title: "Department Not Allowed",
                        description: `You cannot create an Invoice for service "${product.name}". Please get this service allowed for your department first.`,
                        variant: "destructive"
                    });
                    return;
                }
            }
        }

        const payload = {
            customerId: customer.id,
            customerName: customer.companyName || customer.accountName || "N/A",
            customerEmail: customer.email,
            customerAddress,
            items: JSON.stringify(items.map(item => ({
                ...item,
                // productId is often a subservice id — resolve via flatProducts, not top-level only
                name: productNameFor(item.productId),
            }))),
            subtotal: (subAmount / dollarRate).toString(),
            tax: (((subAmount / dollarRate) * gstPercent) / 100).toString(),
            total: grandTotal.toString(),
            dollarRate: dollarRate.toString(),
            status: "Pending",
            invoiceNumber: invoiceInfo?.invoiceNumber || `INV-${Math.floor(Math.random() * 100000)}`,
            ...(quotationId ? { quotationId } : {}),
        };
        
        if (lastSavedInvoice?.id) {
            updateInvoiceMutation.mutate({ id: lastSavedInvoice.id, payload });
        } else {
            createInvoiceMutation.mutate(payload);
        }
    };

    const handlePrint = useReactToPrint({
        contentRef: receiptRef,
        documentTitle: `Invoice_${customer?.accountName || "Guest"}`,
    });

    const handleDownload = async () => {
        if (!receiptRef.current) return;
        
        try {
            const element = receiptRef.current;
            
            // Allow browser to apply layout before capturing
            await new Promise(resolve => setTimeout(resolve, 500));
            
            const canvas = await html2canvas(element, {
                scale: 2,
                useCORS: true,
                logging: false,
                windowWidth: 800
            });

            const imgData = canvas.toDataURL('image/png');
            const pdf = new jsPDF({
                orientation: 'portrait',
                unit: 'mm',
                format: 'a4'
            });

            const pdfWidth = pdf.internal.pageSize.getWidth();
            const pdfHeight = (canvas.height * pdfWidth) / canvas.width;

            pdf.addImage(imgData, 'PNG', 0, 0, pdfWidth, pdfHeight);
            
            const companyName = customer?.companyName || customer?.accountName || "Company";
            const dateStr = new Date().toISOString().split('T')[0];
            pdf.save(`${companyName}_${dateStr}.pdf`);
        } catch (error) {
            console.error("Error generating PDF:", error);
            toast({ title: "Error", description: "Failed to generate PDF.", variant: "destructive" });
        }
    };

    if (!canCreateInvoice) {
        return (
            <div className="flex flex-col items-center justify-center h-screen bg-slate-50 dark:bg-zinc-900 space-y-4">
                <div className="p-4 bg-red-100 text-red-700 rounded-full dark:bg-red-900/30 dark:text-red-400">
                    <Trash2 className="w-8 h-8" />
                </div>
                <h2 className="text-2xl font-bold text-slate-800 dark:text-zinc-100">Access Denied</h2>
                <p className="text-slate-500 dark:text-zinc-400">Only Sales Executives are authorized to create invoices.</p>
                <Button variant="outline" onClick={() => window.history.back()}>Go Back</Button>
            </div>
        );
    }

    if (isLoadingCustomer) {
        return (
            <div className="flex items-center justify-center h-full">
                <Loader2 className="w-8 h-8 animate-spin text-primary" />
            </div>
        );
    }

    if (!customerId) {
        return (
            <div className="flex flex-col items-center justify-center h-screen bg-slate-50 dark:bg-zinc-900 space-y-4">
                <h2 className="text-2xl font-bold text-slate-800 dark:text-zinc-100">Invalid invoice link</h2>
                <p className="text-slate-500 dark:text-zinc-400">No customer was specified for this invoice.</p>
                <Button variant="outline" onClick={() => setLocation("/sales/customers")}>Go to Customers</Button>
            </div>
        );
    }

    if (isCustomerError || !customer) {
        return (
            <div className="flex flex-col items-center justify-center h-screen bg-slate-50 dark:bg-zinc-900 space-y-4">
                <h2 className="text-2xl font-bold text-slate-800 dark:text-zinc-100">Customer not found</h2>
                <p className="text-slate-500 dark:text-zinc-400">We couldn't load the customer for this invoice. They may have been removed.</p>
                <Button variant="outline" onClick={() => setLocation("/sales/customers")}>Go to Customers</Button>
            </div>
        );
    }

    const now = new Date();
    const formattedDate = format(now, "dd-MM-yyyy hh:mm a");

    return (
        <div className="p-6 space-y-6 bg-[#f8f9fc] min-h-full dark:bg-zinc-900">
            <div className="flex items-center gap-2">
                <h1 className="text-xl font-bold text-[#00a65a] dark:text-zinc-400">Invoice</h1>
                <span className="text-xl font-bold text-[#00a65a] dark:text-zinc-400">{formattedDate}</span>
            </div>

            <Card className="border-none shadow-sm rounded-lg overflow-hidden">
                <CardContent className="p-6 space-y-8">
                    {/* Header Fields */}
                    <div className="grid grid-cols-1 md:grid-cols-5 gap-6">
                        <div className="space-y-2">
                            <Label className="text-sm font-medium text-slate-600 dark:text-zinc-300">Account Holder</Label>
                            <Input
                                value={customer?.accountName || ""}
                                readOnly
                                className="bg-white border-slate-200 h-11 focus:ring-emerald-500 dark:bg-zinc-900 dark:border-zinc-800"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label className="text-sm font-medium text-slate-600 dark:text-zinc-300">Company</Label>
                            <Input
                                value={customer?.companyName || ""}
                                readOnly
                                className="bg-white border-slate-200 h-11 focus:ring-emerald-500 dark:bg-zinc-900 dark:border-zinc-800"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label className="text-sm font-medium text-slate-600 dark:text-zinc-300">Email</Label>
                            <Input
                                value={customer?.email || "null"}
                                readOnly
                                className="bg-white border-slate-200 h-11 focus:ring-emerald-500 dark:bg-zinc-900 dark:border-zinc-800"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label className="text-sm font-medium text-slate-600 dark:text-zinc-300">Contact</Label>
                            <Input
                                value={customer?.phone || ""}
                                readOnly
                                className="bg-white border-slate-200 h-11 focus:ring-emerald-500 dark:bg-zinc-900 dark:border-zinc-800"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label className="text-sm font-medium text-slate-600 dark:text-zinc-300">Dollar Rate</Label>
                            <Input
                                type="number"
                                value={dollarRate}
                                readOnly={isLockedFromQuotation}
                                onChange={(e) => {
                                    if (isLockedFromQuotation) return;
                                    const newRate = Number(e.target.value);
                                    setDollarRate(newRate);
                                    // Also update existing items' totalPkr based on new rate
                                    setItems(prev => prev.map(item => {
                                        const isXlserp = flatProducts.find((p: any) => p.id === item.productId)?.name === 'Xlserp - Free Website';
                                        return {
                                            ...item,
                                            totalPkr: isXlserp ? (Number(item.quantity) / 90) * 25600 : Number(item.unitPrice) * Number(item.quantity) * newRate
                                        };
                                    }));
                                }}
                                className={cn("bg-white border-slate-200 h-11 focus:ring-emerald-500 dark:bg-zinc-900 dark:border-zinc-800", isLockedFromQuotation && "bg-slate-50 dark:bg-zinc-800")}
                            />
                        </div>
                    </div>

                    {/* Items Table */}
                    <div className="space-y-4">
                        <div className="grid grid-cols-12 gap-4 border-b border-slate-100 pb-2 mb-2 font-semibold text-slate-700 text-sm dark:border-zinc-800 dark:text-zinc-400">
                            <div className="col-span-3">Product</div>
                            <div className="col-span-3 text-center">Detail</div>
                            <div className="col-span-1 text-center">Unit Price</div>
                            <div className="col-span-1 text-center">Quantity</div>
                            <div className="col-span-1 text-center">Total Pkr</div>
                            <div className="col-span-1 text-center">Discount</div>
                            <div className="col-span-2 text-center">Action</div>
                        </div>

                        {items.map((item, idx) => (
                            <div key={item.id} className="grid grid-cols-12 gap-4 items-center animate-in fade-in slide-in-from-top-1 duration-200">
                                <div className="col-span-3">
                                    {isLockedFromQuotation ? (
                                        <div className="h-11 flex items-center px-3 rounded-md border border-slate-200 bg-slate-50 text-sm text-slate-700 truncate dark:bg-zinc-800 dark:border-zinc-800 dark:text-zinc-300">
                                            {productNameFor(item.productId)}
                                        </div>
                                    ) : (
                                        <ProductCombobox
                                            item={item}
                                            products={products}
                                            flatProducts={flatProducts}
                                            updateItemProduct={(itemId: string, productId: string, selectedProduct: any) => {
                                                setItems(items.map(it => {
                                                    if (it.id === itemId) {
                                                        // Unit Price = product's dollar price, Quantity = 1. "Xlserp - Free Website"
                                                        // keeps its old quantity-based formula (quantity / 90 x 25600).
                                                        const isXlserpPick = selectedProduct?.name === 'Xlserp - Free Website';
                                                        const quantity = isXlserpPick
                                                            ? Number(selectedProduct.price || 0)
                                                            : (selectedProduct ? 1 : (it.quantity > 0 ? it.quantity : 1));
                                                        const unitPrice = isXlserpPick ? 1 : (selectedProduct ? Number(selectedProduct.price || 0) : it.unitPrice);
                                                        return {
                                                            ...it,
                                                            productId,
                                                            detail: selectedProduct ? (selectedProduct.description !== null && selectedProduct.description !== undefined ? selectedProduct.description : "") : "",
                                                            unitPrice,
                                                            quantity,
                                                            totalPkr: isNaN(unitPrice * quantity) ? 0 : (selectedProduct?.name === 'Xlserp - Free Website' ? (quantity / 90) * 25600 : unitPrice * quantity * dollarRate)
                                                        };
                                                    }
                                                    return it;
                                                }));
                                            }}
                                        />
                                    )}
                                </div>
                                <div className="col-span-3 text-center">
                                    <Input
                                        value={item.detail}
                                        readOnly={isLockedFromQuotation}
                                        onChange={(e) => !isLockedFromQuotation && updateItem(item.id, "detail", e.target.value)}
                                        className={cn("bg-white border-slate-200 h-11 focus:ring-emerald-500 dark:bg-zinc-900 dark:border-zinc-800", isLockedFromQuotation && "bg-slate-50 dark:bg-zinc-800")}
                                    />
                                </div>
                                <div className="col-span-1 text-center">
                                    <Input
                                        type="number"
                                        value={item.unitPrice}
                                        readOnly={isLockedFromQuotation}
                                        onChange={(e) => !isLockedFromQuotation && updateItem(item.id, "unitPrice", parseFloat(e.target.value) || 0)}
                                        className={cn("bg-white border-slate-200 h-11 focus:ring-emerald-500 text-center dark:bg-zinc-900 dark:border-zinc-800", isLockedFromQuotation && "bg-slate-50 dark:bg-zinc-800")}
                                    />
                                </div>
                                <div className="col-span-1 text-center">
                                    <Input
                                        type="number"
                                        value={item.quantity}
                                        readOnly={isLockedFromQuotation}
                                        onChange={(e) => !isLockedFromQuotation && updateItem(item.id, "quantity", parseInt(e.target.value) || 0)}
                                        className={cn("bg-white border-slate-200 h-11 focus:ring-emerald-500 text-center dark:bg-zinc-900 dark:border-zinc-800", isLockedFromQuotation && "bg-slate-50 dark:bg-zinc-800")}
                                    />
                                </div>
                                <div className="col-span-1 text-center">
                                    <Input
                                        value={Math.round(item.totalPkr)}
                                        readOnly
                                        className="bg-slate-50 border-slate-200 h-11 text-center font-medium dark:bg-zinc-900 dark:border-zinc-800"
                                    />
                                </div>
                                <div className="col-span-1 text-center">
                                    <Input
                                        type="number"
                                        value={item.discount}
                                        readOnly={isLockedFromQuotation}
                                        onChange={(e) => !isLockedFromQuotation && updateItem(item.id, "discount", parseFloat(e.target.value) || 0)}
                                        className={cn("bg-white border-slate-200 h-11 focus:ring-emerald-500 text-center dark:bg-zinc-900 dark:border-zinc-800", isLockedFromQuotation && "bg-slate-50 dark:bg-zinc-800")}
                                    />
                                    {Number(item.abDiscountUsd || 0) > 0 && (
                                        <div
                                            className="mt-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-400"
                                            title="AB discount from the quotation — already deducted in the unit price"
                                        >
                                            AB ${Number(item.abDiscountUsd).toFixed(2)} x {item.quantity} (included)
                                        </div>
                                    )}
                                </div>
                                <div className="col-span-2 flex justify-center gap-2">
                                    {!isLockedFromQuotation && (
                                        <Button
                                            variant="destructive"
                                            size="sm"
                                            className="bg-emerald-600 hover:bg-emerald-700 h-11 px-6 font-bold"
                                            onClick={() => removeItem(item.id)}
                                        >
                                            Delete
                                        </Button>
                                    )}
                                </div>
                            </div>
                        ))}

                        {!isLockedFromQuotation && (
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={addItem}
                                className="mt-2 border-dashed border-2 border-slate-300 text-slate-500 hover:border-emerald-500 hover:text-emerald-500 hover:bg-emerald-50 transition-all dark:text-zinc-400 dark:border-zinc-800"
                            >
                                + Add Product
                            </Button>
                        )}
                    </div>

                    {/* Totals Section */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-8 pt-8 border-t border-slate-100 dark:border-zinc-800">
                        <div className="space-y-4">
                            <div className="space-y-2">
                                <Label className="text-sm font-bold text-slate-700 dark:text-zinc-400">Sub Amount</Label>
                                <Input
                                    value={subAmount.toFixed(2)}
                                    readOnly
                                    className="bg-white border-slate-200 h-11 dark:bg-zinc-900 dark:border-zinc-800"
                                />
                            </div>
                            <div className="flex items-center gap-6 pt-2">
                                <span className="text-sm font-bold text-slate-700 whitespace-nowrap dark:text-zinc-400">Pkr Discount</span>
                                <div className="flex items-center gap-4">
                                    <div className="flex items-center space-x-2">
                                        <Checkbox
                                            id="in-percent"
                                            disabled={isLockedFromQuotation}
                                            checked={discountType === "percentage"}
                                            onCheckedChange={() => setDiscountType("percentage")}
                                        />
                                        <label htmlFor="in-percent" className="text-xs font-medium text-slate-500 cursor-pointer dark:text-zinc-400">In Percentage</label>
                                    </div>
                                    <div className="flex items-center space-x-2">
                                        <Checkbox
                                            id="in-amount"
                                            disabled={isLockedFromQuotation}
                                            checked={discountType === "amount"}
                                            onCheckedChange={() => setDiscountType("amount")}
                                        />
                                        <label htmlFor="in-amount" className="text-xs font-medium text-slate-500 cursor-pointer dark:text-zinc-400">In Amount</label>
                                    </div>
                                </div>
                            </div>
                            <Input
                                type="number"
                                value={pkrDiscountValue}
                                readOnly={isLockedFromQuotation}
                                onChange={(e) => !isLockedFromQuotation && setPkrDiscountValue(parseFloat(e.target.value) || 0)}
                                className={cn("bg-[#f0f4f8] border-none h-11 dark:bg-zinc-900", isLockedFromQuotation && "bg-slate-100 dark:bg-zinc-800")}
                                placeholder="..."
                            />
                        </div>

                        <div className="space-y-4">
                            <div className="space-y-2">
                                <Label className="text-sm font-bold text-slate-700 dark:text-zinc-400">GST %</Label>
                                <Input
                                    type="number"
                                    value={gstPercent}
                                    readOnly={isLockedFromQuotation}
                                    onChange={(e) => !isLockedFromQuotation && setGstPercent(parseFloat(e.target.value) || 0)}
                                    className={cn("bg-white border-slate-200 h-11 focus:ring-emerald-500 dark:bg-zinc-900 dark:border-zinc-800", isLockedFromQuotation && "bg-slate-50 dark:bg-zinc-800")}
                                />
                            </div>
                            <div className="space-y-2">
                                <Label className="text-sm font-bold text-slate-700 dark:text-zinc-400">$Grand Total</Label>
                                <Input
                                    value={grandTotal.toFixed(2)}
                                    readOnly
                                    className="bg-white border-slate-200 h-11 font-bold text-lg dark:bg-zinc-900 dark:border-zinc-800"
                                />
                            </div>
                        </div>

                        <div className="space-y-4">
                            <div className="space-y-2">
                                <Label className="text-sm font-bold text-slate-700 dark:text-zinc-400">Total Amount</Label>
                                <Input
                                    value={totalAmount.toFixed(2)}
                                    readOnly
                                    className="bg-white border-slate-200 h-11 dark:bg-zinc-900 dark:border-zinc-800"
                                />
                            </div>
                            <div className="space-y-2">
                                <Label className="text-sm font-bold text-slate-700 dark:text-zinc-400">Pkr Amount</Label>
                                <Input
                                    value={pkrAmount.toFixed(2)}
                                    readOnly
                                    className="bg-white border-slate-200 h-11 dark:bg-zinc-900 dark:border-zinc-800"
                                />
                            </div>
                        </div>
                    </div>

                    {/* Action Buttons */}
                    <div className="flex items-center gap-2 pt-6 print:hidden">
                        <Button
                            className="bg-[#00a65a] hover:bg-[#008d4c] text-white px-8 h-12 font-bold text-lg rounded-md transition-all active:scale-95"
                            onClick={handleSave}
                            disabled={createInvoiceMutation.isPending || updateInvoiceMutation.isPending}
                        >
                            {(createInvoiceMutation.isPending || updateInvoiceMutation.isPending) ? "Saving..." : "Save Change"}
                        </Button>
                        <Button
                            variant="outline"
                            className="bg-white hover:bg-slate-50 text-slate-700 border-slate-200 px-8 h-12 font-bold text-lg rounded-md transition-all active:scale-95 dark:bg-zinc-900 dark:hover:bg-zinc-800 dark:border-zinc-800 dark:text-zinc-400"
                            onClick={handlePrint}
                        >
                            Print Slip
                        </Button>
                        <Button
                            variant="outline"
                            className="bg-white hover:bg-slate-50 text-slate-700 border-slate-200 px-8 h-12 font-bold text-lg rounded-md transition-all active:scale-95 dark:bg-zinc-900 dark:hover:bg-zinc-800 dark:border-zinc-800 dark:text-zinc-400"
                            onClick={handleDownload}
                        >
                            Download PDF
                        </Button>
                        {!isLockedFromQuotation && (
                            <Button
                                variant="secondary"
                                className="bg-[#00a65a] hover:bg-[#008d4c] text-white px-8 h-12 font-bold text-lg rounded-md transition-all active:scale-95"
                                onClick={() => setItems([{ id: Math.random().toString(36).substr(2, 9), productId: "", detail: "", unitPrice: 0.5, quantity: 1, totalPkr: 0.5, discount: 0 }])}
                            >
                                Reset
                            </Button>
                        )}
                    </div>
                </CardContent>
            </Card>

            {/* Old print slip removed */}

            {/* Hidden component for html2canvas to capture */}
            <div 
                style={{ 
                    position: "absolute", 
                    left: "-9999px", 
                    top: "-9999px"
                }}
            >
                <div ref={receiptRef} style={{ width: "800px", padding: "20px" }}>
                <InvoiceReceipt
                    invoiceData={{
                        invoiceNumber: finalInvoiceNumber || lastSavedInvoice?.invoiceNumber || lastSavedInvoice?.invoice_number || (lastSavedInvoice?.id ? `INV-${String(lastSavedInvoice.id).slice(0, 6).toUpperCase()}` : null) || invoiceInfo?.invoiceNumber || "DRAFT",
                        date: new Date(),
                        from: {
                            name: "Web Excels",
                            whatsapp: "+92-334-8086611",
                            phone: "+92-52-4271592",
                            email: "Support@Webexcels.com",
                            address: "Al-Amin Center, Paris Rd, Opposite The Sialkot Chamber Of Commerce, Sialkot 51310 Pakistan"
                        },
                        to: {
                            name: customer?.companyName || customer?.accountName || "N/A",
                            phone: customer?.phone || "N/A",
                            email: customer?.email || "N/A",
                            address: customerAddress
                        },
                        items: items.map(item => ({
                            name: productNameFor(item.productId),
                            detail: item.detail,
                            price: item.unitPrice,
                            quantity: item.quantity,
                            total: item.totalPkr
                        })),
                        subTotalUsd: subAmount / dollarRate,
                        subTotalPkr: Math.round(subAmount),
                        taxUsd: ((subAmount / dollarRate) * gstPercent) / 100,
                        discountPkr: Math.round(totalAmount - pkrAmount),
                        totalPkr: Math.round(pkrAmount)
                    }}
                    hideButtons={true}
                />
                </div>
            </div>

            {/* Receipt Modal */}
            <Dialog open={showReceipt} onOpenChange={setShowReceipt}>
                <DialogContent className="max-w-4xl p-0 h-auto max-h-[90vh] overflow-y-auto bg-white border-none shadow-2xl dark:bg-zinc-900">
                    <DialogTitle className="sr-only">Invoice Receipt</DialogTitle>
                    {lastSavedInvoice && (
                        <div className="p-0">
                            <InvoiceReceipt
                                invoiceData={{
                                    invoiceNumber: finalInvoiceNumber || lastSavedInvoice?.invoiceNumber || lastSavedInvoice?.invoice_number || (lastSavedInvoice?.id ? `INV-${String(lastSavedInvoice.id).slice(0, 6).toUpperCase()}` : null) || invoiceInfo?.invoiceNumber || "DRAFT",
                                    date: new Date(),
                                    from: {
                                        name: "Web Excels",
                                        whatsapp: "+92-334-8086611",
                                        phone: "+92-52-4271592",
                                        email: "Support@Webexcels.com",
                                        address: "Al-Amin Center, Paris Rd, Opposite The Sialkot Chamber Of Commerce, Sialkot 51310 Pakistan"
                                    },
                                    to: {
                                        name: customer?.companyName || customer?.accountName || "N/A",
                                        phone: customer?.phone || "N/A",
                                        email: customer?.email || "N/A",
                                        address: customerAddress
                                    },
                                    items: items.map(item => ({
                                        name: productNameFor(item.productId),
                                        detail: item.detail,
                                        price: item.unitPrice,
                                        quantity: item.quantity,
                                        total: item.totalPkr
                                    })),
                                    subTotalUsd: subAmount / dollarRate,
                                    subTotalPkr: Math.round(subAmount),
                                    taxUsd: ((subAmount / dollarRate) * gstPercent) / 100,
                                    discountPkr: Math.round(totalAmount - pkrAmount),
                                    totalPkr: Math.round(pkrAmount)
                                }}
                                onClose={() => {
                                    setShowReceipt(false);
                                    setLocation("/customers/private-pool");
                                }}
                            />
                        </div>
                    )}
                </DialogContent>
            </Dialog>
        </div >
    );
}
