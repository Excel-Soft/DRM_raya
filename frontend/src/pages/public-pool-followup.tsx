import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useLocation } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Loader2, Eye, MessageSquarePlus } from "lucide-react";
import { Breadcrumb } from "@/components/breadcrumb";
import { useToast } from "@/hooks/use-toast";
import { FollowupModal } from "@/pages/service-private-pool";
import { GlobalCompanyResults, GlobalCompanySearchInput } from "@/components/global-company-search";

export default function PublicPoolFollowup() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [selectedMainService, setSelectedMainService] = useState<string | null>(null);
  const [selectedSubService, setSelectedSubService] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [followTarget, setFollowTarget] = useState<{ id: string; name: string } | null>(null);
  // Old global_followup.php "Search Any Customer in DRM": while searching, the
  // service lists are replaced by the search results.
  const [globalQuery, setGlobalQuery] = useState("");
  const isSearching = globalQuery.trim().length >= 2;

  // 1. Fetch Main Services
  const { data: mainServices, isLoading: isLoadingMain } = useQuery({
    queryKey: ["public-pool-followup", "main-services"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/sales/public-pool-followup/main-services");
      return await res.json();
    },
  });

  const mainServiceNames: Record<string, string> = {
    "1": "Alibaba Membership",
    "2": "Alibaba Services",
    "3": "Design Development",
    "4": "Domain Hosting",
    "5": "AI Services",
  };

  // 2. Fetch Sub Services when a main service is selected
  const { data: subServices, isLoading: isLoadingSub } = useQuery({
    queryKey: ["public-pool-followup", "sub-services", selectedMainService],
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/sales/public-pool-followup/sub-services?mainServiceId=${selectedMainService}`);
      return await res.json();
    },
    enabled: !!selectedMainService,
  });

  // 3. Fetch Customers when a sub service is selected
  const { data: customersData, isLoading: isLoadingCustomers } = useQuery({
    queryKey: ["public-pool-followup", "customers", selectedSubService, page],
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/sales/public-pool-followup/customers?subService=${encodeURIComponent(selectedSubService || "")}&page=${page}`);
      return await res.json();
    },
    enabled: !!selectedSubService,
  });

  // "Follow Up" opens the real "Follow The Customer" form directly — no claim
  // yet. The lead is only claimed (self-assigned, via the same endpoint the
  // Sales lead-transfer UI uses) at the moment the follow-up is actually
  // submitted (see onBeforeSubmit below), not just from opening the modal.
  // Claiming on open previously meant a rep who opened the form and backed
  // out without submitting still silently stole the lead from its current
  // owner — these are companies inactive 60+ days, often still assigned to
  // whoever last touched them, so that reassignment should only happen when
  // someone actually does the work.
  const claimMutation = useMutation({
    mutationFn: async (customerId: string) => {
      const res = await apiRequest("POST", `/api/sales/leads/${customerId}/assign`, {});
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error || "Failed to claim this lead");
      }
      return res.json();
    },
    onError: (err: any) => {
      toast({ title: "Failed to claim this lead", description: err.message, variant: "destructive" });
    },
  });

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 dark:bg-zinc-950 p-4 md:p-6 pb-24">
      <Breadcrumb
        items={[
          { label: "Dashboard", href: "/" },
          { label: "Customer" },
          { label: "Public Pool (Follow up)", active: true },
        ]}
      />
      
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-6 gap-4 mt-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-zinc-100">Public Pool (Follow up)</h1>
          <p className="text-muted-foreground">View and follow-up with companies inactive for 60+ days.</p>
        </div>
        <GlobalCompanySearchInput value={globalQuery} onChange={setGlobalQuery} className="w-full sm:w-[340px]" />
      </div>

      {isSearching && (
        <GlobalCompanyResults
          query={globalQuery}
          renderAction={(c) => (
            <Button size="sm" onClick={() => setFollowTarget({ id: c.id, name: c.cname || "Unknown" })}>
              <MessageSquarePlus className="w-4 h-4 mr-1" /> Add Follow-up
            </Button>
          )}
        />
      )}

      <div className={isSearching ? "hidden" : "space-y-6"}>
        {/* Main Services Card */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Main Services</CardTitle>
          </CardHeader>
          <CardContent>
            {isLoadingMain ? (
              <div className="flex items-center justify-center p-6"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
            ) : (
              <div className="flex flex-wrap gap-3">
                {Object.entries(mainServiceNames).map(([id, name]) => {
                  const count = mainServices?.[id] || 0;
                  const isSelected = selectedMainService === id;
                  return (
                    <Button
                      key={id}
                      variant={isSelected ? "default" : "outline"}
                      onClick={() => {
                        setSelectedMainService(id);
                        setSelectedSubService(null);
                        setPage(1);
                      }}
                      className="relative min-w-[150px] justify-between"
                    >
                      <span>{name}</span>
                      <Badge variant={isSelected ? "secondary" : "default"} className="ml-2">
                        {count}
                      </Badge>
                    </Button>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Sub Services Card */}
        {selectedMainService && (
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Sub Services</CardTitle>
            </CardHeader>
            <CardContent>
              {isLoadingSub ? (
                <div className="flex items-center justify-center p-6"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : (
                <div className="flex flex-wrap gap-3">
                  {subServices?.map((sub: any) => {
                    const isSelected = selectedSubService === sub.name;
                    return (
                      <Button
                        key={sub.name}
                        variant={isSelected ? "default" : "outline"}
                        onClick={() => {
                          setSelectedSubService(sub.name);
                          setPage(1);
                        }}
                        size="sm"
                        className="relative justify-between"
                      >
                        <span>{sub.name}</span>
                        <Badge variant={isSelected ? "secondary" : "default"} className="ml-2 bg-slate-200 text-slate-700 hover:bg-slate-300 dark:bg-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-600">
                          {sub.count}
                        </Badge>
                      </Button>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* Customers Table Card */}
        {selectedSubService && (
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Companies for {selectedSubService}</CardTitle>
            </CardHeader>
            <CardContent>
              {isLoadingCustomers ? (
                <div className="flex items-center justify-center p-12"><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></div>
              ) : (
                <div className="space-y-4">
                  <div className="rounded-md border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900">
                    <Table>
                      <TableHeader>
                        <TableRow className="bg-slate-50 dark:bg-zinc-800/50 dark:hover:bg-zinc-800/50">
                          <TableHead>Company ID</TableHead>
                          <TableHead>Co Name</TableHead>
                          <TableHead>Acc Holder</TableHead>
                          <TableHead>Email</TableHead>
                          <TableHead>Contact No</TableHead>
                          <TableHead>Assigned To</TableHead>
                          <TableHead className="text-right">Action</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {customersData?.data?.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={7} className="text-center py-8 text-muted-foreground">
                              No companies found matching the criteria.
                            </TableCell>
                          </TableRow>
                        ) : (
                          customersData?.data?.map((customer: any) => (
                            <TableRow key={customer.id} className="dark:hover:bg-zinc-800/50">
                              <TableCell className="font-medium text-blue-600 dark:text-blue-400">{customer.com_id || "-"}</TableCell>
                              <TableCell>{customer.cname || "Unknown"}</TableCell>
                              <TableCell>{customer.account_name || "-"}</TableCell>
                              <TableCell>{customer.email || "-"}</TableCell>
                              <TableCell>{customer.phone || "-"}</TableCell>
                              <TableCell>{customer.assigned_to || <Badge variant="outline" className="text-muted-foreground">Unassigned</Badge>}</TableCell>
                              <TableCell className="text-right space-x-2">
                                <Button size="sm" variant="outline" onClick={() => setLocation(`/sales/customers/${customer.id}`)}>
                                  <Eye className="w-4 h-4 mr-1" /> View
                                </Button>
                                <Button
                                  size="sm"
                                  onClick={() => setFollowTarget({ id: customer.id, name: customer.cname || "Unknown" })}
                                >
                                  <MessageSquarePlus className="w-4 h-4 mr-1" /> Follow Up
                                </Button>
                              </TableCell>
                            </TableRow>
                          ))
                        )}
                      </TableBody>
                    </Table>
                  </div>
                  
                  <div className="flex items-center justify-between">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setPage(p => Math.max(1, p - 1))}
                      disabled={page === 1 || isLoadingCustomers}
                    >
                      Previous
                    </Button>
                    <span className="text-sm text-muted-foreground">Page {page}</span>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setPage(p => p + 1)}
                      disabled={!customersData?.hasNextPage || isLoadingCustomers}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      {followTarget && (
        <FollowupModal
          open={!!followTarget}
          onClose={() => {
            setFollowTarget(null);
            // The followed-up company now has recent activity, so it should
            // drop out of this "inactive 60+ days" list on next fetch.
            queryClient.invalidateQueries({ queryKey: ["public-pool-followup", "customers"] });
            queryClient.invalidateQueries({ queryKey: ["public-pool-followup", "main-services"] });
            queryClient.invalidateQueries({ queryKey: ["public-pool-followup", "sub-services"] });
          }}
          customerId={followTarget.id}
          companyName={followTarget.name}
          presetSubServiceName={selectedSubService}
          // 2026-11-30: following up an open service no longer re-assigns the company —
          // it stays with its sales person (claimMutation kept unused for reference).
        />
      )}
    </div>
  );
}
