import { useLocation } from "wouter";
import { DeptStaffReport } from "./dept-staff-report";
import { DEPT_REPORTS } from "./dept-report-config";

export default function DeptReportPage() {
  const [location] = useLocation();
  const slug = location.split("?")[0].replace(/\/+$/, "").split("/").pop();
  const cfg = DEPT_REPORTS.find((c) => c.slug === slug);
  if (!cfg) return <div className="p-6 text-sm text-muted-foreground">Report not found.</div>;
  return (
    <DeptStaffReport
      key={cfg.slug}
      department={cfg.department}
      title={cfg.title}
      subtitle={`Salaries, commission, expenses and net cost of the ${cfg.department} department for the selected dates.`}
      fileName={cfg.slug}
    />
  );
}
