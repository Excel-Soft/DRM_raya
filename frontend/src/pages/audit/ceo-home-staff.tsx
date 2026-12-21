import { DeptStaffReport } from "./dept-staff-report";

export default function CeoHomeStaffReportPage() {
  return (
    <DeptStaffReport
      department="Home"
      title="CEO Home Staff Report"
      subtitle="Salaries and net cost of the CEO home staff for the selected dates."
      fileName="ceo-home-staff"
    />
  );
}
