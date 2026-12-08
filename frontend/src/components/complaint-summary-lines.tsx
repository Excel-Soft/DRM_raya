import {
  type ComplaintDisplayTicket,
  complaintCompanyName,
  complaintDetailLabel,
  complaintProjectLabel,
  complaintTicketNo,
} from "@/lib/complaint-display";

export function ComplaintSummaryLines({
  ticket,
  compact,
}: {
  ticket: ComplaintDisplayTicket;
  compact?: boolean;
}) {
  const gap = compact ? "space-y-0.5" : "space-y-1";
  return (
    <div className={gap}>
      <p className={`font-bold text-foreground ${compact ? "text-[12px]" : "text-[13px]"}`}>
        {complaintCompanyName(ticket)}
      </p>
      <p className={`text-muted-foreground ${compact ? "text-[10px]" : "text-[11px]"}`}>
        <span className="font-semibold text-foreground/80">Ticket:</span> {complaintTicketNo(ticket)}
      </p>
      <p className={`text-muted-foreground ${compact ? "text-[10px]" : "text-[11px]"}`}>
        <span className="font-semibold text-foreground/80">Project:</span> {complaintProjectLabel(ticket)}
      </p>
      <p className={`text-muted-foreground ${compact ? "text-[10px]" : "text-[11px]"} line-clamp-2`}>
        <span className="font-semibold text-foreground/80">Detail:</span> {complaintDetailLabel(ticket)}
      </p>
    </div>
  );
}