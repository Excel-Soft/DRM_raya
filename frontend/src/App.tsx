import { Switch, Route, Redirect, useLocation } from "wouter";
import { DEPT_REPORTS } from "@/pages/audit/dept-report-config";
import { reportPageView } from "@/lib/page-view-audit";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { useIdleLogout } from "@/hooks/use-idle-logout";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/app-sidebar";
import { TopBar } from "@/components/top-bar";
import { ThemeProvider, useTheme } from "@/components/theme-provider";
import { UserSettingsSync } from "@/components/user-settings-sync";
import { AssistantProvider } from "@/contexts/assistant-context";
import { ScreenContextProvider } from "@/contexts/screen-context";
import { AIAssistantButton, DRMBOT_FAREWELL_EVENT, DRMBOT_FAREWELL_MS } from "@/components/ai-assistant-button";
import { UnpaidInvoiceReminder } from "@/components/unpaid-invoice-reminder";
import { TicketAssignmentPopup } from "@/components/ticket-assignment-popup";
import { TicketReviewPopup } from "@/components/ticket-review-popup";
import { ComplaintBoxWidget } from "@/components/complaint-box-widget";
import { isRoleDashboardPath } from "@/lib/my-complaints-api";
import { PenaltyAcknowledgementPopup } from "@/components/penalty-acknowledgement-popup";
import { BvCommissionAckPopup } from "@/components/bv-commission-ack-popup";
import { lazy, Suspense, useEffect, useState } from "react";
import { ErrorBoundary, type FallbackProps } from "react-error-boundary";
import { Button } from "@/components/ui/button";
import { useRouteProtection } from "@/hooks/useRouteProtection";

// ---------------------------------------------------------------------------
// Feature-flag helpers (not components) — kept as a static import since they
// run synchronously while choosing which route component to render below.
// ---------------------------------------------------------------------------
import { isChunkLoadError, reloadForNewBuild } from "@/lib/chunk-reload";
import { isSupportModuleEnabled, isBotSystemEnabled, isOnlineFormEnabled, isFbPostEnabled } from "@/lib/feature-flags";

// ---------------------------------------------------------------------------
// Lazily loaded (code-split): none of these are required to render the
// initial Home/Admin Dashboard, so they're fetched on demand instead of being
// bundled into the main entry chunk. (Previously static imports — this also
// removes the xlsx/jsPDF/jspdf-autotable/html2canvas code pulled in by a few
// of these pages from every page load.)
// ---------------------------------------------------------------------------
const NotFound = lazy(() => import("@/pages/not-found"));
const AuthPage = lazy(() => import("@/pages/auth"));
const CustomerManagement = lazy(() => import("@/pages/customer-management"));
const DuplicateChecker = lazy(() => import("@/pages/duplicate-checker"));
const AddCustomer = lazy(() => import("@/pages/add-customer"));
const TempContact = lazy(() => import("@/pages/temp-contact"));
const LeadPools = lazy(() => import("@/pages/lead-pools"));
const InvoicePool = lazy(() => import("@/pages/invoice-pool"));
const AttendanceManagement = lazy(() => import("@/pages/attendance-management"));
const LeaveRequest = lazy(() => import("@/pages/leave-request"));
const OvertimeSubmission = lazy(() => import("@/pages/overtime-submission"));
const LoanRequest = lazy(() => import("@/pages/loan-request"));
const SupportTickets = lazy(() => import("@/pages/support-tickets"));
const SupportTicketDetail = lazy(() => import("@/pages/support-ticket-detail"));
const ComplaintsPage = lazy(() => import("@/pages/complaints"));
const SupportInactive = lazy(() => import("@/pages/support-inactive"));
const BotSystemInactive = lazy(() => import("@/pages/bot-system-inactive"));
const OnlineFormInactive = lazy(() => import("@/pages/online-form-inactive"));
const FbPostInactive = lazy(() => import("@/pages/fb-post-inactive"));
const AMinusCustomersPage = lazy(() => import("@/pages/a-minus-customers"));
const VasDocumentsPage = lazy(() => import("@/pages/vas-documents"));
const TrainingCenter = lazy(() => import("@/pages/training-center"));
const Workspace = lazy(() => import("@/pages/workspace"));
const PoliciesSettings = lazy(() => import("@/pages/policies-settings"));
const NoticeBoard = lazy(() => import("@/pages/notice-board"));
const AddPortfolio = lazy(() => import("@/pages/add-portfolio"));
const PortfolioList = lazy(() => import("@/pages/portfolio-list"));
const ItServers = lazy(() => import("@/pages/it-servers"));
const ItDomains = lazy(() => import("@/pages/it-domains"));
const ItBackup = lazy(() => import("@/pages/it-backup"));
const ItSystemReport = lazy(() => import("@/pages/it-system-report"));
const AccountGmEntries = lazy(() => import("@/pages/account-gm-entries"));
const CommissionVerification = lazy(() => import("@/pages/commission-verification"));
const AccountTempGm = lazy(() => import("@/pages/account-temp-gm"));
const AccountRefundGm = lazy(() => import("@/pages/account-refund-gm"));
const AccountDonations = lazy(() => import("@/pages/account-donations"));
const AppointmentsPage = lazy(() => import("@/pages/appointments"));
const AttendanceTodo = lazy(() => import("@/pages/attendance-todo"));
const PerformanceEvaluation = lazy(() => import("@/pages/performance-evaluation"));
const AccountInvoices = lazy(() => import("@/pages/account-invoices"));
const AccountLedger = lazy(() => import("@/pages/account-ledger"));
const AccountHistory = lazy(() => import("@/pages/account-history"));
const OfficeExpenses = lazy(() => import("@/pages/office-expenses"));
const ChartOfAccounts = lazy(() => import("@/pages/chart-of-accounts"));
const GeneralLedger = lazy(() => import("@/pages/general-ledger"));
const JournalVoucher = lazy(() => import("@/pages/journal-voucher"));
const OfficeVasPage = lazy(() => import("@/pages/office-vas"));
const Approvals = lazy(() => import("@/pages/approvals"));
const ChequeSystem = lazy(() => import("@/pages/cheque-system"));
const BusinessCustomers = lazy(() => import("@/pages/business-customers"));
const GmPoolAddGm = lazy(() => import("@/pages/gm-pool-add-gm"));
const QuotationPage = lazy(() => import("@/pages/quotation"));
const GlobalQuotationPage = lazy(() => import("@/pages/global-quotation"));
const CustomersVerification = lazy(() => import("@/pages/customers-verification"));
const TracingPage = lazy(() => import("@/pages/tracing"));
const TracingViewPage = lazy(() => import("@/pages/tracing-view"));
const CustomerAttributePage = lazy(() => import("@/pages/customer-attribute-page"));
const AddUser = lazy(() => import("@/pages/add-user"));
const CreateInvoice = lazy(() => import("@/pages/sales/create-invoice"));
const ActiveClientsPage = lazy(() => import("@/pages/active-clients"));
const AnnualLeaveReportPage = lazy(() => import("@/pages/annual-leave-report"));
const AdminSaleReportPage = lazy(() => import("@/pages/admin-sale-report"));
const AllGraphPage = lazy(() => import("@/pages/all-graph"));
const CreateTarget = lazy(() => import("./pages/create-target"));
const SetTarget = lazy(() => import("./pages/set-target"));
const ViewTarget = lazy(() => import("./pages/view-target"));
const DailyTarget = lazy(() => import("./pages/daily-target"));
const AddKwa = lazy(() => import("./pages/add-kwa"));
const KwaHistory = lazy(() => import("./pages/kwa-history"));
const UserList = lazy(() => import("@/pages/user-list"));
const UserGroups = lazy(() => import("@/pages/user-groups"));
const AttributesPage = lazy(() => import("@/pages/drm/attributes"));
const PermissionPage = lazy(() => import("@/pages/drm/permission"));
const DelayProjectPage = lazy(() => import("@/pages/drm/delay-project"));
const PromotionPage = lazy(() => import("@/pages/drm/promotion"));
const RelatedCustomerPage = lazy(() => import("@/pages/drm/related-customer"));
const PmsSettingPage = lazy(() => import("@/pages/drm/pms-setting"));
const MonthlyCompleteProject = lazy(() => import("@/pages/drm/monthly-complete-project"));
const OverallReportPage = lazy(() => import("@/pages/drm/overall-report"));
const TodayPostPage = lazy(() => import("@/pages/drm/today-post"));
const AddPenaltyPage = lazy(() => import("@/pages/drm/add-penalty"));
const CommissionVerificationPage = lazy(() => import("@/pages/drm/commission-verification"));
const AllSocialAccountsPage = lazy(() => import("@/pages/drm/all-social-accounts"));
const IncrementPage = lazy(() => import("@/pages/drm/increment"));
const PerformancePage = lazy(() => import("@/pages/drm/performance"));
const LateComingPage = lazy(() => import("@/pages/drm/late-coming"));
const BotSystem = lazy(() => import("@/pages/bot-system"));
const OnlineForm = lazy(() => import("@/pages/online-form"));
const FbPost = lazy(() => import("@/pages/fb-post"));
const DelayProjectsNewPage = lazy(() => import("./pages/drm/delay-projects-new"));
const DollarSystem = lazy(() => import("@/pages/dollar-system"));
const DollarBuying = lazy(() => import("@/pages/dollar-buying"));
const DollarPay = lazy(() => import("@/pages/dollar-pay"));
const DollarAdvancePayment = lazy(() => import("@/pages/dollar-advance-payment"));
const UpcomingProjectPage = lazy(() => import("@/pages/drm/upcoming-project"));
const SocialMedia = lazy(() => import("@/pages/social-media"));
const VasSystem = lazy(() => import("@/pages/vas-system"));
const OfficeTrialBalance = lazy(() => import("@/pages/office-trial-balance"));
const AllowedIpList = lazy(() => import("@/pages/allowed-ip-list"));
const SecurityPage = lazy(() => import("@/pages/drm/security"));
const ScheduledJobsPage = lazy(() => import("@/pages/drm/scheduled-jobs"));
const DeptWisePerformancePage = lazy(() => import("@/pages/audit/dept-wise-performance"));
const DeptSizeBudgetPage = lazy(() => import("@/pages/audit/dept-size-budget"));
const AdminExpenseSplitPage = lazy(() => import("@/pages/audit/admin-expense-split"));
const SalesDeptReportPage = lazy(() => import("@/pages/audit/sales-dept"));
const AbServiceDeptReportPage = lazy(() => import("@/pages/audit/ab-service-dept"));
const CeoHomeStaffReportPage = lazy(() => import("@/pages/audit/ceo-home-staff"));
const AdminExpenseDetailsPage = lazy(() => import("@/pages/audit/admin-expense-details"));
const ExpenseReportPage = lazy(() => import("@/pages/audit/expense-report"));
const ProfitLossKpiPage = lazy(() => import("@/pages/audit/profit-loss-kpi"));
const AlibabaAuditPage = lazy(() => import("@/pages/audit/alibaba-audit"));
const ShiftManagementPage = lazy(() => import("@/pages/hr/shift-management"));
const DeptReportPage = lazy(() => import("@/pages/audit/dept-report-page"));
const FollowupUnlockPage = lazy(() => import("@/pages/followup-unlock"));

// ---------------------------------------------------------------------------
// Lazily loaded (code-split) heavy pages: dashboards, reports, service, PMS,
// product-posting, and events. These only render inside the Suspense boundary
// wrapping the router <Switch>.
// ---------------------------------------------------------------------------
// Dashboards
const Dashboard = lazy(() => import("@/pages/dashboard"));
const SalesExecutiveDashboard = lazy(() => import("@/pages/sales-executive-dashboard"));
const SalesManagerDashboard = lazy(() => import("@/pages/sales-manager-dashboard"));
const SalesAssistantManagerDashboard = lazy(() => import("@/pages/sales-assistant-manager-dashboard"));
const AccountManagerDashboard = lazy(() => import("@/pages/account-manager-dashboard"));
const HodDashboard = lazy(() => import("@/pages/hod-dashboard"));
const SuperHODDashboard = lazy(() => import("@/pages/super-hod-dashboard"));
const DDManagerDashboard = lazy(() => import("@/pages/dd-manager-dashboard"));
const ComplaintManagerDashboard = lazy(() => import("@/pages/complaint-manager-dashboard"));
const DDExecutiveDashboard = lazy(() => import("@/pages/dd-executive-dashboard"));
const DeveloperDashboard = lazy(() => import("@/pages/developer-dashboard"));
const ItManagerDashboard = lazy(() => import("@/pages/it-manager-dashboard"));
const ItExecutiveDashboard = lazy(() => import("@/pages/it-executive-dashboard"));
const SeoSmmExecutiveDashboard = lazy(() => import("@/pages/seo-smm-executive-dashboard"));
const ServiceManagerDashboard = lazy(() => import("@/pages/service-manager-dashboard"));
const ServiceAssistantManagerDashboard = lazy(() => import("@/pages/service-assistant-manager-dashboard"));
const ServiceExecutiveDashboard = lazy(() => import("@/pages/service-executive-dashboard"));
const ReceptionDashboard = lazy(() => import("@/pages/reception-dashboard"));
const SuperAdminDashboard = lazy(() => import("@/pages/super-admin-dashboard"));
const AdminDashboard = lazy(() => import("@/pages/admin-dashboard"));
const AuditLogsPage = lazy(() => import("@/pages/admin/audit-logs"));
const LoginAuditPage = lazy(() => import("@/pages/admin/login-audit"));
const ProfilePage = lazy(() => import("@/pages/profile"));
const AccountSettingsPage = lazy(() => import("@/pages/account-settings"));
const LegacyImportPage = lazy(() => import("@/pages/admin/legacy-import"));
const ProductPostingDashboard = lazy(() => import("@/pages/product-posting-dashboard"));
const QAManagerDashboard = lazy(() => import("@/pages/qa-manager-dashboard"));
const VerificationManagerDashboard = lazy(() => import("@/pages/verification-manager-dashboard"));
const SeoSmmManagerDashboard = lazy(() => import("@/pages/seo-smm-manager-dashboard"));
const AiManagerDashboard = lazy(() => import("@/pages/ai-manager-dashboard"));
const AiExecutiveDashboard = lazy(() => import("@/pages/ai-executive-dashboard"));
const LeadManagerDashboard = lazy(() => import("@/pages/lead-manager-dashboard"));
const LeadExecutiveDashboard = lazy(() => import("@/pages/lead-executive-dashboard"));
const SoftwareManagerDashboard = lazy(() => import("@/pages/software-manager-dashboard"));
const SoftwareExecutiveDashboard = lazy(() => import("@/pages/software-executive-dashboard"));
const MarketingManagerDashboard = lazy(() => import("@/pages/marketing-manager-dashboard"));

// Reports
const AttendanceReport = lazy(() => import("@/pages/attendance-report"));
const ReportsBvPendingRc = lazy(() => import("@/pages/reports-bv-pending-rc"));
const ReportsBvPendingEcnc = lazy(() => import("@/pages/reports-bv-pending-ecnc"));
const ReportsInService = lazy(() => import("@/pages/reports-in-service"));
const ReportsDiagnose = lazy(() => import("@/pages/reports-diagnose"));
const ReportsFollowUp = lazy(() => import("@/pages/reports-follow-up"));
const SaleServiceReport = lazy(() => import("@/pages/sale-service-report"));
const UpdateSaleServiceReport = lazy(() => import("@/pages/update-sale-service-report"));
const HodFollowUpReport = lazy(() => import("@/pages/hod-follow-up-report"));
const HodMeetingReport = lazy(() => import("@/pages/hod-meeting-report"));
const QuotationReport = lazy(() => import("@/pages/quotation-report"));
const ItQuotationReport = lazy(() => import("@/pages/it-quotation-report"));
const ItRenewalNoQuotationReport = lazy(() => import("@/pages/it-renewal-no-quotation-report"));
const ItDhsInvoicesPage = lazy(() => import("@/pages/it-dhs-invoices"));
const NotificationsPage = lazy(() => import("@/pages/notifications"));
const ReportsProjects = lazy(() => import("@/pages/reports-projects"));
const ReportsDayTarget = lazy(() => import("@/pages/reports-day-target"));
const PostingDataLinkReport = lazy(() => import("@/pages/posting-data-link-report"));
const UserReports = lazy(() => import("@/pages/user-reports"));
const UserActivityReport = lazy(() => import("@/pages/user-report"));
const LedgerReport = lazy(() => import("@/pages/ledger-report"));
const GMReport = lazy(() => import("@/pages/gm-report"));
const RefundReport = lazy(() => import("@/pages/refund-report"));
const InvoiceReport = lazy(() => import("@/pages/invoice-report"));
const DuePaymentReport = lazy(() => import("@/pages/due-payment-report"));
const BvReportNew = lazy(() => import("@/pages/bv-report-new"));
const LoanReportNew = lazy(() => import("@/pages/loan-report-new"));
const VasReportNew = lazy(() => import("@/pages/vas-report-new"));
const GmReportNew = lazy(() => import("@/pages/gm-report-new"));
const LoanReportEdit = lazy(() => import("@/pages/loan-report-edit"));
const SalaryCreate = lazy(() => import("@/pages/salary-create"));
const GradeSystem = lazy(() => import("@/pages/grade-system"));
const BvSystem = lazy(() => import("@/pages/bv-system"));
const SalaryReport = lazy(() => import("@/pages/salary-report"));
const BalanceReport = lazy(() => import("@/pages/balance-report"));
const SalaryBonuses = lazy(() => import("@/pages/salary-bonuses"));
const AbReport = lazy(() => import("@/pages/ab-report"));
const ReportsRawAttendance = lazy(() => import("@/pages/reports-raw-attendance"));
const EditAtt = lazy(() => import("@/pages/reports-edit-att"));
const ReceptionReport = lazy(() => import("@/pages/reports-reception"));
const EventReport = lazy(() => import("@/pages/reports-event"));
const DepartmentReport = lazy(() => import("@/pages/reports-department"));
const DailyAddedGmReport = lazy(() => import("@/pages/daily-added-gm-report"));

// Service
const PublicPoolFollowup = lazy(() => import("@/pages/public-pool-followup"));
const ServicePoolDashboard = lazy(() => import("@/pages/service-pool-dashboard"));
const ServiceBvChecking = lazy(() => import("@/pages/service-bv-checking"));
const ServiceMyPenalties = lazy(() => import("@/pages/service-my-penalties"));
const MyPenalties = lazy(() => import("@/pages/my-penalties"));
const ServicePublicPool = lazy(() => import("@/pages/service-public-pool"));
const ServiceACustomer = lazy(() => import("@/pages/service-a-customer"));
const ServiceBPlusCustomer = lazy(() => import("@/pages/service-b-plus-customer"));
const ServiceBCustomer = lazy(() => import("@/pages/service-b-customer"));
const ServiceBMinusCustomer = lazy(() => import("@/pages/service-b-minus-customer"));
const ServiceMonthlyFollowup = lazy(() => import("@/pages/service-monthly-followup"));
const ServiceWeeklyDropout = lazy(() => import("@/pages/service-weekly-dropout"));
const ServiceDropoutCustomer = lazy(() => import("@/pages/service-dropout-customer"));
const ServiceComplaintList = lazy(() => import("@/pages/service-complaint-list"));
const ServiceNotFollowCustomer = lazy(() => import("@/pages/service-not-follow-customer"));
const ServiceBvDocumentList = lazy(() => import("@/pages/service-bv-document-list"));
const ServiceVasDocumentList = lazy(() => import("@/pages/service-vas-document-list"));
const ServiceDueVasPayment = lazy(() => import("@/pages/service-due-vas-payment"));
const ServiceTodoList = lazy(() => import("@/pages/service-todo-list"));
const ServicePool = lazy(() => import("@/pages/service-pool"));
const ServicePrivatePool = lazy(() => import("@/pages/service-private-pool"));

// PMS
const PmsTasks = lazy(() => import("@/pages/pms-tasks"));
const PmsStatus = lazy(() => import("@/pages/pms-status"));
const PmsDepProjects = lazy(() => import("@/pages/pms-dep-projects"));
const PmsPerformanceReport = lazy(() => import("@/pages/pms-performance-report"));
const PmsRunningProjects = lazy(() => import("@/pages/pms-running-projects"));
const PmsOverallProjects = lazy(() => import("@/pages/pms-overall-projects"));
const PmsCompletedProjects = lazy(() => import("@/pages/pms-completed-projects"));
const PmsCompleteClosedProjects = lazy(() => import("@/pages/pms-complete-closed-projects"));
const PmsPendingApprovals = lazy(() => import("@/pages/pms-pending-approvals"));
const PmsTaskHistory = lazy(() => import("@/pages/pms-task-history"));
const PmsTeamWorkspace = lazy(() => import("@/pages/pms-team-workspace"));
const PmsTaskTemplates = lazy(() => import("@/pages/pms-task-templates"));
const PmsProjectReport = lazy(() => import("@/pages/pms-project-report"));

// Product posting
const PostingData = lazy(() => import("@/pages/posting-data"));

// Events
const EventsAdd = lazy(() => import("@/pages/events-add"));
const EventsMenu = lazy(() => import("@/pages/events-menu"));
const EventsDutyPlanner = lazy(() => import("@/pages/events-duty-planner"));

function DynamicPrivatePool() {
  const userRole = sessionStorage.getItem("userRole")?.toLowerCase().replace(/\s+/g, "_") || "";
  if (userRole.includes("service")) return <ServicePrivatePool />;
  return <LeadPools />;
}

function DynamicPublicPool() {
  const userRole = sessionStorage.getItem("userRole")?.toLowerCase().replace(/\s+/g, "_") || "";
  if (userRole.includes("service")) return <ServicePublicPool />;
  return <LeadPools />;
}

function PageLoader() {
  return (
    <div className="flex h-full min-h-[40vh] w-full items-center justify-center">
      <div
        className="h-8 w-8 animate-spin rounded-full border-2 border-muted border-t-primary"
        role="status"
        aria-label="Loading"
      />
    </div>
  );
}

function RouteErrorFallback({ error, resetErrorBoundary }: FallbackProps) {
  // A stale tab after a deploy asks for chunk files that no longer exist —
  // reload once to pick up the new build instead of showing this error.
  const staleBuild = isChunkLoadError(error);
  const [reloading] = useState(() => staleBuild && reloadForNewBuild());
  if (reloading) return null;
  return (
    <div className="flex min-h-[40vh] flex-col items-center justify-center gap-4 p-8 text-center">
      <p className="text-sm font-medium text-destructive">This page failed to load.</p>
      <p className="text-xs text-muted-foreground max-w-md">
        {(error as Error)?.message || "Try again or refresh the browser."}
      </p>
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => resetErrorBoundary()}>
          Try again
        </Button>
        <Button type="button" size="sm" onClick={() => window.location.reload()}>
          Refresh
        </Button>
      </div>
    </div>
  );
}

function Router() {
  const [location] = useLocation();
  return (
    <ErrorBoundary FallbackComponent={RouteErrorFallback} resetKeys={[location]}>
    <Suspense fallback={<PageLoader />}>
    <Switch>
      <Route path="/auth" component={AuthPage} />
      <Route path="/" component={Dashboard} />
      <Route path="/dashboard" component={Dashboard} />
      <Route path="/dashboard/hod" component={HodDashboard} />
      <Route path="/dashboard/super-hod" component={SuperHODDashboard} />
      <Route path="/dashboard/sales-manager" component={SalesManagerDashboard} />
      <Route path="/dashboard/sales-assistant-manager" component={SalesAssistantManagerDashboard} />
      <Route path="/dashboard/account-manager" component={AccountManagerDashboard} />
      <Route path="/dashboard/sales-executive" component={SalesExecutiveDashboard} />
      <Route path="/dashboard/dd-manager" component={DDManagerDashboard} />
      <Route path="/dashboard/complaint-manager" component={ComplaintManagerDashboard} />
      <Route path="/dashboard/it-manager" component={ItManagerDashboard} />
      <Route path="/dashboard/it-executive" component={ItExecutiveDashboard} />
      <Route path="/dashboard/seo-smm-executive" component={SeoSmmExecutiveDashboard} />
      <Route path="/dashboard/service-manager" component={ServiceManagerDashboard} />
      <Route path="/dashboard/service-assistant-manager" component={ServiceAssistantManagerDashboard} />
      <Route path="/dashboard/service-executive" component={ServiceExecutiveDashboard} />
      <Route path="/dashboard/vas-system" component={VasSystem} />
      <Route path="/dashboard/reception" component={ReceptionDashboard} />
      <Route path="/product-posting/manager" component={ProductPostingDashboard} />
      <Route path="/product-posting/executive" component={ProductPostingDashboard} />
      <Route path="/qa/manager" component={QAManagerDashboard} />
      <Route path="/verification/manager" component={VerificationManagerDashboard} />
      <Route path="/verification/customers" component={CustomersVerification} />
      <Route path="/dashboard/seo-smm" component={SeoSmmManagerDashboard} />
      <Route path="/dashboard/ai-manager" component={AiManagerDashboard} />
      <Route path="/dashboard/ai-assistant-manager" component={AiManagerDashboard} />
      <Route path="/dashboard/ai-executive" component={AiExecutiveDashboard} />
      <Route path="/dashboard/dd-executive" component={DDExecutiveDashboard} />
      <Route path="/dashboard/developer" component={DeveloperDashboard} />
      <Route path="/product-posting" component={ProductPostingDashboard} />
      <Route path="/dashboard/lead-manager" component={LeadManagerDashboard} />
      <Route path="/dashboard/lead-executive" component={LeadExecutiveDashboard} />
      <Route path="/dashboard/software-manager" component={SoftwareManagerDashboard} />
      <Route path="/dashboard/software-executive" component={SoftwareExecutiveDashboard} />
      <Route path="/dashboard/marketing-manager" component={MarketingManagerDashboard} />
      <Route path="/events/add" component={EventsAdd} />
      <Route path="/events/menu" component={EventsMenu} />
      <Route path="/events/duty-planner" component={EventsDutyPlanner} />
      <Route path="/social-media" component={SocialMedia} />
      <Route path="/sales/customers" component={CustomerManagement} />
      <Route path="/sales/duplicate-checker" component={DuplicateChecker} />
      <Route path="/sales/add-customer" component={AddCustomer} />
      <Route path="/customer/temporary-contact" component={TempContact} />
      {/* Alias → canonical /customer/temporary-contact (Stage 2) */}
      <Route path="/sales/temp-contact">{() => <Redirect to="/customer/temporary-contact" />}</Route>
      <Route path="/sales/tracing" component={TracingPage} />
      <Route path="/sales/tracing/view/:id" component={TracingViewPage} />
      <Route path="/customers/private-pool" component={DynamicPrivatePool} />
      <Route path="/customers/attribute/:id" component={CustomerAttributePage} />
      <Route path="/customers/service-pool" component={ServicePool} />
      <Route path="/customers/gmbv-pool" component={LeadPools} />
      <Route path="/customers/public-pool" component={DynamicPublicPool} />
      <Route path="/customers/public-pool-followup" component={PublicPoolFollowup} />
      <Route path="/sales/lead-pools" component={LeadPools} />
      <Route path="/sales/active-clients" component={ActiveClientsPage} />
      <Route path="/hr/annual-leaves" component={AnnualLeaveReportPage} />
      <Route path="/sales/invoice-pool" component={InvoicePool} />
      <Route path="/drm/attributes" component={AttributesPage} />
      {/* Branches are managed in DRM Setting -> Attributes -> Company Branch; old links land there. */}
      <Route path="/drm/branches">{() => <Redirect to="/drm/attributes?category=Company%20Branch" />}</Route>
      <Route path="/gm-pool/add-gm" component={GmPoolAddGm} />
      <Route path="/sales/appointments" component={AppointmentsPage} />
      <Route path="/sales/performance-evaluation" component={PerformanceEvaluation} />
      <Route path="/hr/attendance" component={AttendanceManagement} />
      <Route path="/hr/attendance/todo" component={AttendanceTodo} />
      <Route path="/hr/leave-request" component={LeaveRequest} />
      <Route path="/hr/overtime" component={OvertimeSubmission} />
      <Route path="/hr/shift-management" component={ShiftManagementPage} />
      <Route path="/hr/loan" component={LoanRequest} />
      <Route path="/projects/upcoming" component={UpcomingProjectPage} />
      <Route path="/pms/tasks" component={PmsTasks} />
      {/* Alias → canonical /drm/delay-project (Stage 2) */}
      <Route path="/projects">{() => <Redirect to="/drm/delay-project" />}</Route>
      <Route path="/pms/task-templates" component={PmsTaskTemplates} />
      <Route path="/pms/status" component={PmsStatus} />
      <Route path="/pms/dep-projects" component={PmsDepProjects} />
      <Route path="/pms/performance-report" component={PmsPerformanceReport} />
      <Route path="/drm/delay-project" component={DelayProjectPage} />
      <Route path="/drm/delay-projects-new" component={DelayProjectsNewPage} />
      <Route path="/drm/pms-setting" component={PmsSettingPage} />
      <Route path="/drm/pms-project-assign">{() => <Redirect to="/drm/pms-setting" />}</Route>
      {/* Deprecated alias: canonical PMS settings live at /drm/pms-setting */}
      <Route path="/pms/settings">{() => <Redirect to="/drm/pms-setting" />}</Route>
      <Route path="/drm/monthly-complete-project" component={MonthlyCompleteProject} />
      <Route path="/drm/overall-report" component={OverallReportPage} />
      <Route path="/drm/today-post" component={TodayPostPage} />
      <Route path="/drm/add-penalty" component={AddPenaltyPage} />
      <Route path="/drm/commission-verification" component={CommissionVerificationPage} />
      <Route path="/drm/all-social-accounts" component={AllSocialAccountsPage} />
      <Route path="/drm/increment" component={IncrementPage} />
      <Route path="/drm/performance" component={PerformancePage} />
      <Route path="/drm/late-coming" component={LateComingPage} />
      <Route path="/pms/overall-projects" component={PmsOverallProjects} />
      <Route path="/pms/running-projects" component={PmsRunningProjects} />
      <Route path="/pms/completed-projects" component={PmsCompletedProjects} />
      <Route path="/pms/complete-closed-projects" component={PmsCompleteClosedProjects} />
      <Route path="/pms/approvals" component={PmsPendingApprovals} />
      <Route path="/approvals" component={Approvals} />
      <Route path="/pms/task-history" component={PmsTaskHistory} />
      <Route path="/pms/project-report" component={PmsProjectReport} />
      {/* Alias → canonical /pms/project-report (Stage 2) */}
      <Route path="/dd-manager/project-report">{() => <Redirect to="/pms/project-report" />}</Route>
      <Route path="/pms/team-workspace" component={PmsTeamWorkspace} />
      <Route path="/service/pool" component={ServicePoolDashboard} />
      <Route path="/service/bv-checking" component={ServiceBvChecking} />
      <Route path="/service/my-penalties" component={ServiceMyPenalties} />
      <Route path="/my-penalties" component={MyPenalties} />
      <Route path="/service/public-pool" component={ServicePublicPool} />
      <Route path="/office/trial-balance-report" component={OfficeTrialBalance} />
      <Route path="/office/old-account-head">{() => <Redirect to="/office/chart-of-accounts" />}</Route>
      <Route path="/office/chart-of-accounts" component={ChartOfAccounts} />
      <Route path="/office/general-ledger" component={GeneralLedger} />
      <Route path="/office/journal-voucher" component={JournalVoucher} />
      <Route path="/office/account-head">{() => <Redirect to="/office/chart-of-accounts" />}</Route>
      <Route path="/service/a-customer" component={ServiceACustomer} />
      <Route path="/service/b-plus-customer" component={ServiceBPlusCustomer} />
      <Route path="/service/b-customer" component={ServiceBCustomer} />
      <Route path="/service/b-minus-customer" component={ServiceBMinusCustomer} />
      <Route path="/service/monthly-followup" component={ServiceMonthlyFollowup} />
      <Route path="/service/weekly-dropout" component={ServiceWeeklyDropout} />
      <Route path="/service/dropout-customer" component={ServiceDropoutCustomer} />
      <Route path="/service/complaint-list" component={ServiceComplaintList} />
      <Route path="/service/not-follow-customer" component={ServiceNotFollowCustomer} />
      <Route path="/service/bv-document-list" component={ServiceBvDocumentList} />
      <Route path="/service/vas-document-list" component={ServiceVasDocumentList} />
      <Route path="/service/due-vas-payment" component={ServiceDueVasPayment} />
      <Route path="/service/todo-list" component={ServiceTodoList} />
      <Route path="/drm/bot-system" component={isBotSystemEnabled() ? BotSystem : BotSystemInactive} />
      <Route path="/drm/online-form" component={isOnlineFormEnabled() ? OnlineForm : OnlineFormInactive} />
      <Route path="/drm/fb-post" component={isFbPostEnabled() ? FbPost : FbPostInactive} />
      <Route path="/account/gm-entries" component={AccountGmEntries} />
      <Route path="/sale/commission-verification" component={CommissionVerification} />
      <Route path="/support/tickets" component={isSupportModuleEnabled() ? SupportTickets : SupportInactive} />
      <Route path="/support/tickets/:id" component={isSupportModuleEnabled() ? SupportTicketDetail : SupportInactive} />
      <Route path="/support/complaints" component={isSupportModuleEnabled() ? ComplaintsPage : SupportInactive} />
      <Route path="/sales/customers/a-minus" component={AMinusCustomersPage} />
      <Route path="/office/vas-documents" component={VasDocumentsPage} />
      <Route path="/reports/bv-pending-rc" component={ReportsBvPendingRc} />
      <Route path="/reports/bv-pending-ecnc" component={ReportsBvPendingEcnc} />
      <Route path="/reports/in-service" component={ReportsInService} />
      <Route path="/reports/follow-up" component={ReportsFollowUp} />
      <Route path="/reports/sale-service" component={SaleServiceReport} />
      <Route path="/reports/sale-service/update" component={UpdateSaleServiceReport} />
      <Route path="/reports/hod-follow-up" component={HodFollowUpReport} />
      <Route path="/reports/hod-meeting" component={HodMeetingReport} />
      <Route path="/reports/quotation-report" component={QuotationReport} />
      <Route path="/reports/it-quotation-report" component={ItQuotationReport} />
      <Route path="/reports/it-renewal-no-quotation" component={ItRenewalNoQuotationReport} />
      <Route path="/reports/it-dhs-invoices" component={ItDhsInvoicesPage} />
      <Route path="/notifications" component={NotificationsPage} />
      <Route path="/reports/projects" component={ReportsProjects} />
      <Route path="/reports/day-target" component={ReportsDayTarget} />

      <Route path="/reports/diagnose" component={ReportsDiagnose} />
      <Route path="/reports/attendance" component={AttendanceReport} />
      <Route path="/reports/raw-attendance" component={ReportsRawAttendance} />
      <Route path="/reports/salary-create" component={SalaryCreate} />
      <Route path="/reports/salary-bonuses" component={SalaryBonuses} />
      <Route path="/reports/grade-system" component={GradeSystem} />
      <Route path="/reports/bv-system" component={BvSystem} />
      <Route path="/reports/salary" component={SalaryReport} />
      <Route path="/reports/balance-report" component={BalanceReport} />
      {/* Old DRM URLs (webexcels.pk/drm/balance-report). */}
      <Route path="/balance-report">{() => <Redirect to="/reports/balance-report" />}</Route>
      <Route path="/drm/balance-report">{() => <Redirect to="/reports/balance-report" />}</Route>
      <Route path="/reports/reception" component={ReceptionReport} />
      <Route path="/reports/event" component={EventReport} />
      <Route path="/reports/department" component={DepartmentReport} />
      <Route path="/reports/edit-att" component={EditAtt} />
      <Route path="/reports/admin-sale-report" component={AdminSaleReportPage} />
      <Route path="/reports/all-graph" component={AllGraphPage} />
      <Route path="/reports/due-payment" component={DuePaymentReport} />
      <Route path="/reports" component={UserReports} />
      <Route path="/reports/:type" component={UserReports} />
      <Route path="/analytics/user-activity" component={UserActivityReport} />
      <Route path="/analytics/ledger" component={LedgerReport} />
      <Route path="/analytics/gm" component={GMReport} />
      <Route path="/analytics/refund" component={RefundReport} />
      <Route path="/analytics/invoice" component={InvoiceReport} />
      <Route path="/training" component={TrainingCenter} />
      <Route path="/super-admin" component={SuperAdminDashboard} />
      <Route path="/admin" component={AdminDashboard} />
      <Route path="/admin/audit-logs" component={AuditLogsPage} />
      <Route path="/admin/login-audit" component={LoginAuditPage} />
      <Route path="/profile" component={ProfilePage} />
      <Route path="/settings" component={AccountSettingsPage} />
      <Route path="/admin/legacy-import" component={LegacyImportPage} />
      <Route path="/training/:category" component={TrainingCenter} />
      <Route path="/workspace" component={Workspace} />
      <Route path="/policies" component={PoliciesSettings} />
      <Route path="/notice-board" component={NoticeBoard} />
      <Route path="/account/temp-gm" component={AccountTempGm} />
      <Route path="/account/refund-gm" component={AccountRefundGm} />
      <Route path="/account/donations" component={AccountDonations} />
      <Route path="/account/invoices" component={AccountInvoices} />
      <Route path="/account/ab-report" component={AbReport} />
      <Route path="/account/dollar-system" component={DollarSystem} />
      <Route path="/account/dollar-buying" component={DollarBuying} />
      <Route path="/account/dollar-pay" component={DollarPay} />
      <Route path="/account/dollar-advance-payment" component={DollarAdvancePayment} />
      <Route path="/account/ledger" component={AccountLedger} />
      <Route path="/account/history/:companyId" component={AccountHistory} />
      <Route path="/office/expenses" component={OfficeExpenses} />
      <Route path="/office/vas" component={OfficeVasPage} />
      <Route path="/office/cheques" component={ChequeSystem} />
      <Route path="/office/business-customers" component={BusinessCustomers} />
      <Route path="/sales/quotation" component={QuotationPage} />
      <Route path="/sales/global-quotation" component={GlobalQuotationPage} />
      <Route path="/reports/bv/new" component={BvReportNew} />
      <Route path="/reports/loan/new" component={LoanReportNew} />
      <Route path="/reports/loan/:id/edit" component={LoanReportEdit} />
      <Route path="/reports/vas/new" component={VasReportNew} />
      <Route path="/reports/gm/new" component={GmReportNew} />
      <Route path="/users">{() => <Redirect to="/drm/users/list" />}</Route>
      <Route path="/drm/users/add" component={AddUser} />
      <Route path="/drm/users/list" component={UserList} />
      <Route path="/drm/users/groups" component={UserGroups} />
      <Route path="/drm/permission" component={PermissionPage} />
      <Route path="/drm/promotion" component={PromotionPage} />
      <Route path="/drm/related-customer" component={RelatedCustomerPage} />
      <Route path="/sales/create-invoice/:customerId" component={CreateInvoice} />
      <Route path="/posting-data" component={PostingData} />
      <Route path="/posting-data/add-products" component={PostingData} />
      <Route path="/posting-data/add-keywords" component={PostingData} />
      <Route path="/posting-data/keywords" component={PostingData} />
      <Route path="/posting-data/verified" component={PostingData} />
      <Route path="/posting-data/view-keywords" component={PostingData} />
      <Route path="/posting-data/view-products" component={PostingData} />
      <Route path="/posting-data/restricted-products" component={PostingData} />
      <Route path="/posting-data/trash-products" component={PostingData} />
      <Route path="/posting-data/link-report" component={PostingDataLinkReport} />
      {/* Alias → canonical /posting-data/link-report (Stage 2) */}
      <Route path="/team-report/link-report">{() => <Redirect to="/posting-data/link-report" />}</Route>
      <Route path="/posting-data/data-verify" component={PostingData} />
      <Route path="/posting-data/restricted-keywords" component={PostingData} />
      <Route path="/portfolio-add" component={AddPortfolio} />
      <Route path="/portfolio-view" component={PortfolioList} />
      <Route path="/it/servers" component={ItServers} />
      <Route path="/it/domains" component={ItDomains} />
      <Route path="/it/backup" component={ItBackup} />
      <Route path="/it/system-report" component={ItSystemReport} />
      {/* Target System Module Routes */}
      <Route path="/target-system/create" component={CreateTarget} />
      <Route path="/target-system/set" component={SetTarget} />
      <Route path="/target-system/view" component={ViewTarget} />
      <Route path="/target-system/daily" component={DailyTarget} />
      <Route path="/target-system/add-kwa" component={AddKwa} />
      <Route path="/target-system/kwa-history" component={KwaHistory} />
      <Route path="/allowed-ip/drm-ip-list" component={AllowedIpList} />
      <Route path="/drm/security" component={SecurityPage} />
      <Route path="/drm/scheduled-jobs" component={ScheduledJobsPage} />
      <Route path="/audit-reports/dept-wise" component={DeptWisePerformancePage} />
      <Route path="/audit-reports/dept-size" component={DeptSizeBudgetPage} />
      <Route path="/audit-reports/admin-expense-split" component={AdminExpenseSplitPage} />
      <Route path="/audit-reports/admin-expense-details" component={AdminExpenseDetailsPage} />
      <Route path="/audit-reports/expense-report" component={ExpenseReportPage} />
      <Route path="/audit-reports/profit-loss-kpi" component={ProfitLossKpiPage} />
      <Route path="/audit-reports/alibaba" component={AlibabaAuditPage} />
      <Route path="/audit-reports/sales-dept" component={SalesDeptReportPage} />
      <Route path="/audit-reports/ab-service-dept" component={AbServiceDeptReportPage} />
      <Route path="/audit-reports/ceo-home-staff" component={CeoHomeStaffReportPage} />
      {DEPT_REPORTS.map((c) => (
        <Route key={c.slug} path={`/audit-reports/${c.slug}`} component={DeptReportPage} />
      ))}
      <Route path="/super-hod/followup-unlock" component={FollowupUnlockPage} />
      <Route path="/daily-reports/added-gm" component={DailyAddedGmReport} />

      <Route component={NotFound} />
    </Switch>
    </Suspense>
    </ErrorBoundary>
  );
}



type AuthStatus = "loading" | "authed" | "unauthed";

function AppContent() {
  const [location, setLocation] = useLocation();
  const { theme, toggleTheme } = useTheme();
  const [userName, setUserName] = useState<string>("John Doe");
  const [userRole, setUserRole] = useState<string>("Sales Executive");
  const [userRoles, setUserRoles] = useState<string[]>([]);
  const [activeRoleId, setActiveRoleId] = useState<string>("");
  const [authStatus, setAuthStatus] = useState<AuthStatus>("loading");

  const isAuthRoute = location === "/auth";

  // Audit: every page a logged-in user opens (Admin → Audit Logs, "Viewed").
  useEffect(() => {
    if (authStatus !== "authed" || isAuthRoute) return;
    const t = setTimeout(() => reportPageView(location), 600);
    return () => clearTimeout(t);
  }, [location, authStatus, isAuthRoute]);

  // Add route protection driven by the authoritative server auth state.
  useRouteProtection({
    activeRoleId,
    userRoles,
    ready: authStatus !== "loading",
    isAuthenticated: authStatus === "authed",
  });

  const style = {
    "--sidebar-width": "280px",
  };

  useEffect(() => {
    // The auth page does not require a validated session.
    if (isAuthRoute) return;

    // Re-validating on every in-app route change caused overlapping /api/auth/me
    // requests; a slow/failed response could set unauthed and render null (blank
    // screen) until a full refresh. Session is checked once per app load / login.
    if (authStatus === "authed") return;

    const token = sessionStorage.getItem("token");
    const storedName = sessionStorage.getItem("userName");
    const storedRole = sessionStorage.getItem("userRole");
    const storedRoles = sessionStorage.getItem("userRoles");
    if (storedName) setUserName(storedName);
    if (storedRole) setUserRole(storedRole);
    if (storedRoles) try { setUserRoles(JSON.parse(storedRoles)); } catch { }

    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    let cancelled = false;

    // Authoritatively validate the session against the server before showing
    // any private page. Stale sessionStorage values are NOT trusted on their own.
    // Only a 401/403 means the session is invalid. A 5xx or network error (server busy,
    // restart, flaky connection) is retried instead of logging the user out.
    const fetchMe = async (): Promise<any> => {
      for (let attempt = 0; ; attempt++) {
        let res: Response | null = null;
        try {
          res = await fetch("/api/auth/me", { headers, credentials: "include" });
        } catch { /* network error -> retry */ }
        if (res?.ok) return res.json();
        if (res && (res.status === 401 || res.status === 403)) throw new Error("unauthenticated");
        if (cancelled || attempt >= 5) throw new Error("unauthenticated");
        await new Promise((r) => setTimeout(r, Math.min(15000, 2000 * 2 ** attempt)));
      }
    };
    fetchMe()
      .then((data) => {
        if (cancelled) return;
        if (data?.fullName) {
          setUserName(data.fullName);
          sessionStorage.setItem("userName", data.fullName);
        }
        const effectiveRole = data?.activeRoleId || data?.role;
        if (effectiveRole) {
          setUserRole(effectiveRole);
          setActiveRoleId(effectiveRole);
          sessionStorage.setItem("userRole", effectiveRole);
        }
        if (data?.roles && Array.isArray(data.roles)) {
          setUserRoles(data.roles);
          sessionStorage.setItem("userRoles", JSON.stringify(data.roles));
        }
        setAuthStatus("authed");
      })
      .catch(() => {
        if (cancelled) return;
        // Fail-closed: the session is invalid/expired. Clear any stale client
        // state, surface an expired-session message, and force re-login. This
        // prevents private pages from flashing for an unauthenticated user.
        sessionStorage.removeItem("token");
        sessionStorage.removeItem("userId");
        sessionStorage.removeItem("userName");
        sessionStorage.removeItem("userRole");
        sessionStorage.removeItem("userRoles");
    sessionStorage.removeItem("isImpersonating");
        sessionStorage.setItem("authMessage", "Your session has expired. Please sign in again.");
        queryClient.clear();
        setAuthStatus("unauthed");
        setLocation("/auth");
      });

    return () => {
      cancelled = true;
    };
  }, [location, isAuthRoute, setLocation, authStatus]);

  const handleLogout = () => {
    // The assistant robot says goodbye first (it acks the event), then the logout runs.
    const farewell = new CustomEvent<{ ack: boolean }>(DRMBOT_FAREWELL_EVENT, { detail: { ack: false } });
    window.dispatchEvent(farewell);
    if (farewell.detail.ack) {
      setTimeout(doLogout, DRMBOT_FAREWELL_MS);
      return;
    }
    doLogout();
  };

  const doLogout = () => {
    // Tell the server first (login audit "logout" row); never blocks the logout itself.
    try {
      const t = sessionStorage.getItem("token");
      if (t) {
        fetch("/api/auth/logout", { method: "POST", headers: { Authorization: `Bearer ${t}` }, credentials: "include", keepalive: true }).catch(() => {});
      }
    } catch { /* ignore */ }
    sessionStorage.removeItem("token");
    sessionStorage.removeItem("userName");
    sessionStorage.removeItem("userRole");
    sessionStorage.removeItem("userRoles");
    sessionStorage.removeItem("isImpersonating");
    // Clear the query cache to ensure subsequent logins do not see cached data
    queryClient.clear();
    setAuthStatus("unauthed");
    setLocation("/auth");
  };

  // Auto logout after 45 minutes without any mouse / keyboard activity (all tabs share the clock).
  useIdleLogout(authStatus === "authed" && !isAuthRoute, () => {
    doLogout();
    try {
      sessionStorage.setItem("authMessage", "You were logged out after 45 minutes of inactivity. Please sign in again.");
    } catch { /* ignore */ }
  });

  const renderBody = () => {
    if (isAuthRoute) {
      return <Router />;
    }
    // Hold rendering until the server has validated the session — avoids a
    // flash of private content before auth resolves.
    if (authStatus === "loading") {
      return (
        <div className="flex h-screen w-full items-center justify-center text-muted-foreground">
          Loading…
        </div>
      );
    }
    // Not authenticated: redirect is in flight (handled in the effect / logout).
    if (authStatus !== "authed") {
      return null;
    }
    return (
      <div className="flex w-full min-w-0">
        <AppSidebar />
        <div className="flex flex-col flex-1 min-w-0 overflow-x-auto">
          <TopBar
            userRole={userRole}
            userRoles={userRoles}
            userName={userName}
            isDark={theme === "dark"}
            onThemeToggle={toggleTheme}
            onLogout={handleLogout}
            onNavigate={(path) => setLocation(path)}
            showPeriodFilter={location.startsWith("/product-posting") && !location.startsWith("/product-posting/executive") && !String(userRole || "").toLowerCase().includes("executive")}
          />
          <main className="page-frame flex flex-col min-h-0">
            <div className="flex-1 min-w-0">
              <Router />
            </div>
            {isRoleDashboardPath(location) && (
              <div className="px-3 md:px-6 pb-4 pt-2 w-full max-w-[1800px]">
                <ComplaintBoxWidget />
              </div>
            )}
          </main>
        </div>
      </div>
    );
  };

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ScreenContextProvider>
          <AssistantProvider userName={userName} userRole={userRole}>
            <SidebarProvider style={style as React.CSSProperties}>
              {renderBody()}
            </SidebarProvider>
            {authStatus === "authed" && !isAuthRoute && (
              // Only for a signed-in user; unmounting on logout drops its chat,
              // reminders and speech. Keyed by user so a new login starts fresh.
              <AIAssistantButton key={sessionStorage.getItem("userId") || userName} userName={userName} userRole={userRole} />
            )}
            {authStatus === "authed" && <TicketAssignmentPopup />}
            {authStatus === "authed" && <TicketReviewPopup />}
            {authStatus === "authed" && <PenaltyAcknowledgementPopup />}
            {authStatus === "authed" && <BvCommissionAckPopup />}
            {authStatus === "authed" && <UnpaidInvoiceReminder />}
            {authStatus === "authed" && <UserSettingsSync />}
            <Toaster />
          </AssistantProvider>
        </ScreenContextProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <div className="min-h-screen bg-background text-foreground transition-colors">
        <AppContent />
      </div>
    </ThemeProvider>
  );
}
