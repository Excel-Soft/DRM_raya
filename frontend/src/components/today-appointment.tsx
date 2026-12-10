import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PlusCircle, ArrowRightCircle } from "lucide-react";
import { useState, type ReactNode } from "react";
import { AppointmentModal } from "@/components/appointment-modal";
import { getAuthHeader } from "@/lib/queryClient";

interface Appointment {
  id: string;
  company: string;
  purpose: string;
  time: string;
}

/** Today list is a bare array; the manage modal uses `{ data, meta }` on the same route with `?all=true`. */
function normalizeAppointmentList(raw: unknown): Appointment[] {
  if (Array.isArray(raw)) return raw as Appointment[];
  if (raw && typeof raw === "object" && Array.isArray((raw as { data?: unknown }).data)) {
    return (raw as { data: Appointment[] }).data;
  }
  return [];
}

export function TodayAppointment({
  apiEndpoint = "/api/sales/appointments/today",
  renderModal,
}: {
  apiEndpoint?: string;
  /** Optional override for the "create appointment" modal opened by the "+"
   *  button. Defaults to the shared Sales AppointmentModal — pass this to
   *  point the create flow at a different department's own endpoints
   *  (e.g. Service Executive) without touching Sales/Reception's behavior. */
  renderModal?: (props: { open: boolean; onClose: () => void }) => ReactNode;
}) {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const queryClient = useQueryClient();

  const { data: appointmentsRaw, isLoading } = useQuery<unknown>({
    queryKey: [apiEndpoint, "today"],
    queryFn: async () => {
      const res = await fetch(apiEndpoint, {
        headers: { ...getAuthHeader() },
        credentials: "include",
      });
      if (!res.ok) throw new Error("Failed to load appointments");
      return res.json();
    },
  });
  const appointments = normalizeAppointmentList(appointmentsRaw);

  const handleCloseModal = () => {
    setIsModalOpen(false);
    void queryClient.invalidateQueries({ queryKey: [apiEndpoint, "today"] });
  };

  return (
    <>
      <Card data-testid="card-today-appointment" className="shadow-sm border-slate-200 dark:border-zinc-800">
        <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3 pt-4 px-5">
          <CardTitle className="text-[15px] font-bold text-slate-700 font-sans tracking-tight dark:text-zinc-400">
            Today Appointment
          </CardTitle>
          <button
            onClick={() => setIsModalOpen(true)}
            data-testid="button-add-appointment"
            className="text-[#34d399] hover:text-[#059669] transition-colors dark:text-zinc-100"
          >
            <PlusCircle className="w-[20px] h-[20px]" strokeWidth={2.5} />
          </button>
        </CardHeader>
        <CardContent className="px-5 pb-4 pt-0">
          <div className="flex flex-col">
            <div className="grid grid-cols-[minmax(0,1.2fr)_1fr_72px] gap-2 text-[12px] font-bold text-slate-600 pb-2 border-b border-slate-100 dark:text-zinc-300 dark:border-zinc-800">
              <div className="flex items-center gap-1.5">
                <ArrowRightCircle className="w-[14px] h-[14px] text-slate-500 dark:text-zinc-400" strokeWidth={2} />
                Company
              </div>
              <div className="text-left">Purpose</div>
              <div className="text-left">Time</div>
            </div>

            <div className="max-h-[220px] overflow-y-auto mt-1">
              {isLoading ? (
                <div className="py-4 text-center text-[13px] text-slate-400">Loading...</div>
              ) : appointments.length === 0 ? (
                <div className="py-4 text-center text-[13px] text-slate-500 dark:text-zinc-400">
                  No appointments for today
                </div>
              ) : (
                <div className="space-y-1.5 py-1">
                  {appointments.map((apt) => (
                    <div
                      key={apt.id}
                      className="grid grid-cols-[minmax(0,1.2fr)_1fr_72px] gap-2 text-[12px] text-slate-600 items-center dark:text-zinc-300"
                    >
                      <div className="truncate pr-1 text-slate-700 font-medium dark:text-zinc-400">{apt.company}</div>
                      <div className="truncate pr-1">{apt.purpose}</div>
                      <div className="font-medium text-slate-500 dark:text-zinc-400">{apt.time || "—"}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </CardContent>
      </Card>
      {isModalOpen &&
        (renderModal ? (
          renderModal({ open: isModalOpen, onClose: handleCloseModal })
        ) : (
          <AppointmentModal open={isModalOpen} onClose={handleCloseModal} />
        ))}
    </>
  );
}