// One entry per department staff report (Audit Reports → <Dept> Report).
// `department` must match the department name in Dept Wise Performance → Settings.
// To add a report: add a line here; the route and the sidebar item come from this list.
export type DeptReportConfig = { slug: string; department: string; title: string };

export const DEPT_REPORTS: DeptReportConfig[] = [
  { slug: "accounts-dept", department: "Accounts", title: "Accounts Report" },
  { slug: "welc-dept", department: "WELC", title: "WELC Report" },
  { slug: "trade-assurance-dept", department: "Trade Assurance Dept.", title: "Trade Assurance Report" },
  { slug: "top-management", department: "Top Management", title: "Top Management Report" },
  { slug: "qa-dept", department: "QA Department", title: "QA Dept Report" },
  { slug: "it-dept", department: "IT Dept.", title: "IT Dept Report" },
  { slug: "office-receptionist", department: "Office Receptionist", title: "Office Receptionist Report" },
  { slug: "office-support", department: "Office Support", title: "Office Support / Office Boy Report" },
  { slug: "hr-dept", department: "HR", title: "HR Dept Report" },
  { slug: "networking", department: "Networking", title: "Networking / IT Team Report" },
  { slug: "lead-dept", department: "Lead Department/Customer Care", title: "Lead Dept / Customer Care Report" },
  { slug: "vas-service-dept", department: "Customer Service - VATs", title: "VATs Team Lahore Report" },
  { slug: "marketing-dept", department: "Marketing Dept.", title: "Marketing Dept Report" },
  { slug: "software-dev", department: "Software Development", title: "USA Project RAYA Report" },
  { slug: "posting-dept", department: "Posting Dept.", title: "Posting Dept Report" },
  { slug: "dd-dept", department: "D & D Dept.", title: "D & D Dept Report" },
];
