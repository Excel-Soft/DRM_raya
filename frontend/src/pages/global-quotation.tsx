// Global Quotation (old global_quotation.php): search any customer in DRM, then
// "Add Quotation" opens the quotation form for that company.
import { useState } from "react";
import { useLocation } from "wouter";
import { FilePlus2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Breadcrumb } from "@/components/breadcrumb";
import { GlobalCompanyResults, GlobalCompanySearchInput } from "@/components/global-company-search";

export default function GlobalQuotationPage() {
  const [, setLocation] = useLocation();
  const [query, setQuery] = useState("");

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 p-4 pb-24 dark:bg-zinc-950 md:p-6">
      <Breadcrumb items={[{ label: "Dashboard", href: "/" }, { label: "Global Quotation" }]} />
      <h1 className="mb-6 mt-6 text-2xl font-bold tracking-tight text-slate-900 dark:text-zinc-100">Global Quotation</h1>

      <Card className="mb-6">
        <CardContent className="pt-6">
          <label className="mb-2 block text-sm font-medium">Search Any Customer in DRM</label>
          <GlobalCompanySearchInput
            value={query}
            onChange={setQuery}
            placeholder="Enter company name or ID"
            className="md:w-1/2"
          />
        </CardContent>
      </Card>

      <GlobalCompanyResults
        query={query}
        renderAction={(c) => (
          <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700" onClick={() => setLocation(`/sales/quotation?leadId=${c.id}`)}>
            <FilePlus2 className="mr-1 h-4 w-4" /> Add Quotation
          </Button>
        )}
      />
    </div>
  );
}
