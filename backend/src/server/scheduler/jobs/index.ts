// Registry of built old-DRM email jobs (data part done). Each comes from catalogJob(key, build).
// All of them only READ data (read-only transactions); they never write to the database.
import type { JobType } from "../job-types";
import { serviceDailyActivityJob } from "./service-daily-activity";
import { ppDailyTasksJob } from "./pp-daily-tasks";
import { projectDelayNoticeJob } from "./project-delay-notice";
import { departmentDailyDashboardJob } from "./department-daily-dashboard";
import { overallProjectDelayJob } from "./overall-project-delay";
import { ddFreeTaskReportJob } from "./dd-free-task-report";
import { gmBvPendingJob, gmBvPendingUserJob } from "./gm-bv-pending";
import { extraDiscountAlertJob } from "./extra-discount-alert";
import { dailyClosingJob } from "./daily-closing";
import { martiniPendingJob, paymentPendingAccountsJob, paymentsRecoveryJob, alibabaTempPaymentJob } from "./gm-account-alerts";
import { lateAttendanceEmployeeJob, lateAttendanceSummaryJob } from "./late-attendance";
import { domainRenewalReminderJob } from "./domain-renewal-reminder";

export const BUILT_JOBS: JobType[] = [
  // management reports
  serviceDailyActivityJob,
  ppDailyTasksJob,
  projectDelayNoticeJob,
  departmentDailyDashboardJob,
  overallProjectDelayJob,
  ddFreeTaskReportJob,
  gmBvPendingJob,
  extraDiscountAlertJob,
  dailyClosingJob,
  martiniPendingJob,
  paymentPendingAccountsJob,
  paymentsRecoveryJob,
  alibabaTempPaymentJob,
  lateAttendanceSummaryJob,
  // one email per employee
  gmBvPendingUserJob,
  lateAttendanceEmployeeJob,
  // one email per customer
  domainRenewalReminderJob,
];
