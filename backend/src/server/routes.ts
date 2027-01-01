import type { Express, Request, Response } from "express";
import { autoAuditMiddleware } from "./middleware/auto-audit.middleware";
import { createServer, type Server } from "http";
import { pool, checkDbHealth, getDbUnavailableReason, isNetworkOrDnsError, markDbUnavailable } from "./db";
import gradeSystemRoutes from "./routes/grade-system-routes";
import bvSystemRoutes from "./routes/bv-system-routes";
import bvCommissionVerificationRoutes from "./routes/bv-commission-verification-routes";
import { storage } from "./storage";
import aiRoutes from "./routes/ai-routes";
import { registerCopilotRoutes } from "./routes/copilot-routes";
import { ensureCopilotSchema } from "./services/copilot/ensure-schema";
import authRoutes from "./routes/auth.routes";
import { registerSalesRoutes } from "./routes/sales-routes";
import { registerPublicPoolFollowupRoutes } from "./routes/public-pool-followup-routes";
import { registerAdminDashboardWidgetRoutes } from "./routes/admin-dashboard-widgets-routes";
import { registerPmsRoutes } from "./routes/pms-routes";
import { assignmentOverrideRouter } from "./routes/assignment-override-routes";
import { gmCommissionRouter } from "./routes/gm-commission-routes";
import { registerSupportRoutes } from "./routes/support-routes";
import { isSupportModuleEnabled, isBotSystemEnabled, isOnlineFormEnabled, isFbPostEnabled } from "./utils/feature-flags";
import { registerSettingsRoutes } from "./routes/settings-routes";
import { registerAttendanceRoutes } from "./routes/attendance-routes";
import { registerAttendanceImportRoutes } from "./routes/attendance-import-routes";
import { registerAttendanceEditRoutes } from "./routes/attendance-edit-routes";
import { registerSalaryRoutes } from "./routes/salary-routes";
import { registerOldSalaryReportRoutes } from "./routes/old-salary-report-routes";
import { registerBalanceReportRoutes } from "./routes/balance-report-routes";
import { registerLegacyImportRoutes } from "./routes/legacy-import-routes";
import { registerUnpaidInvoiceReminderRoutes } from "./routes/unpaid-invoice-reminder-routes";
import { registerPmsSettingActivityRoutes } from "./routes/pms-setting-activity-routes";
import { registerPmsPerformanceReportRoutes } from "./routes/pms-performance-report-routes";
import { registerPmsOverallReportRoutes } from "./routes/pms-overall-report-routes";
import { registerDdTeamDailyReportRoutes } from "./routes/dd-team-daily-report-routes";
import { registerAuditReportRoutes } from "./routes/audit-report-routes";
import { registerAlibabaAuditRoutes } from "./routes/alibaba-audit-routes";
import { registerExpenseReportRoutes } from "./routes/expense-report-routes";
import { registerHrShiftRoutes } from "./routes/hr-shift-routes";
import { registerItDhsInvoiceRoutes } from "./routes/it-dhs-invoice-routes";
import { registerFollowupUnlockRoutes } from "./routes/followup-unlock-routes";
import { registerAccountSecurityRoutes } from "./routes/account-security-routes";
import { registerStage3ReportsRoutes } from "./routes/stage3-reports-routes";
import { registerLeaveRoutes } from "./routes/leave-routes";
import { registerRemoteApplicationRoutes } from "./routes/remote-application-routes";
import { registerLateAdjustmentRoutes } from "./routes/late-adjustment-routes";
import { registerEventAdjustmentRoutes } from "./routes/event-adjustment-routes";
import { registerAttendanceProcessRoutes } from "./routes/attendance-process-routes";
import { registerOvertimeRoutes } from "./routes/overtime-routes";
import { registerLoanRoutes } from "./routes/loan-routes";
import { registerReportsRoutes } from "./routes/reports-routes";
// diagnosis-report-routes.ts (ticket-based diagnosis_reports) is retired —
// "Diagnose Report" now means legacy's webxl_followup_service customer
// follow-up survey (diagnose-followup-routes.ts). The old file/table are left
// in place, just unregistered, so no real data is destroyed.
import { registerDiagnoseFollowupRoutes } from "./routes/diagnose-followup-routes";
import { registerFollowUpReportRoutes } from "./routes/follow-up-report-routes";
import { registerTodoRoutes } from "./routes/todo-routes";
// Manager routes removed
import { registerAccountRoutes } from "./routes/account-routes";
import { registerDollarPayRoutes } from "./routes/dollar-pay-routes";
import { registerGmBvPoolRoutes } from "./routes/gm-bv-pool-routes";
import tempContactsRoutes from "./routes/temp-contacts-routes";
import poolsRoutes from "./routes/pools-routes";
import trainingRoutes from "./routes/training-routes";
import crmRoutes from "./routes/crm-routes";
import officeAccountRoutes from "./routes/office-account-routes";
import { companyLedgerRouter } from "./routes/company-ledger-routes";
import { checkUrlPermission, checkAllowedIp } from "./middleware/settings.middleware";
import { usersRepository } from "./repositories/users.repository";
import { registerHodRoutes } from "./routes/hod-routes";
import { registerQuickEntriesRoutes } from "./routes/quick-entries-routes";
import { registerDashboardRoutes } from "./dashboard-routes";
import { registerGmPoolRoutes } from "./routes/gm-pool-routes";
import assistantNudgesRoutes from "./routes/assistant-nudges-routes";
import { registerProjectActivityRoutes } from "./routes/project-activity-routes";
import { registerQuotationRoutes } from "./routes/quotation-routes";
import { registerSaleServiceReportRoutes } from "./routes/sale-service-report-routes";
import { registerHodFollowUpReportRoutes } from "./routes/hod-follow-up-report-routes";
import { registerHodMeetingReportRoutes } from "./routes/hod-meeting-report-routes";
import { registerServicePoolRoutes } from "./routes/service-pool-routes";
import { authMiddleware, getAuthToken } from "./middleware/auth.middleware";
import { authService } from "./auth.service";
import { normalizeRole } from "./utils/role-utils";
import usersRoutes from "./users-routes";
import adminActivityRoutes from "./routes/admin-activity-routes";
import auditLogRoutes from "./routes/audit-log-routes";
import { registerAuditPageViewRoutes } from "./routes/audit-page-view-routes";
import { registerAllowedMacsRoutes } from "./routes/allowed-macs-routes";
import { registerSystemMonitorRoutes } from "./routes/system-monitor-routes";
import { registerScheduledJobsRoutes } from "./routes/scheduled-jobs-routes";
import rbacRoutes from "./routes/rbac-routes";
import attributesRoutes from "./routes/attributes-routes";
import drmRoutes from "./routes/drm-routes";
import { registerBotRoutes } from "./routes/bot-routes";
import { registerFormRoutes } from "./routes/form-routes";
import { registerFbRoutes } from "./routes/fb-routes";
import { registerDdManagerRoutes } from "./routes/dd-manager-routes";
import { registerDdExecutiveRoutes } from "./routes/dd-executive-routes";
import noticeRoutes from "./routes/notice-routes";
import policyRoutes from "./routes/policy-routes";
import portfolioRoutes from "./routes/portfolio-routes";
import itAssetsRoutes from "./routes/it-assets-routes";
import seoSmmProjectsRoutes from "./routes/seo-smm-projects-routes";
import aiDeptProjectsRoutes from "./routes/ai-dept-projects-routes";
import branchesRoutes from "./routes/branches-routes";
import departmentsRoutes from "./routes/departments-routes";
import servicesCatalogRoutes from "./routes/services-catalog-routes";
import itAssetInventoryRoutes from "./routes/it-asset-inventory-routes";
import receptionRoutes from "./routes/reception-routes";
import complaintManagerRoutes from "./routes/complaint-manager-routes";
import complaintAssigneeRoutes from "./routes/complaint-assignee-routes";
import marketingManagerRoutes from "./routes/marketing-manager-routes";
import { registerLegacyExternalApiRoutes } from "./routes/legacy-external-api/register";
import { registerZktPushRoutes } from "./routes/zkt-push-routes";

import { registerServiceExecutiveRoutes } from "./routes/service-executive-routes";
import { registerServiceManagerRoutes } from "./routes/service-manager-routes";
import { registerActiveClientsRoutes } from "./routes/active-clients-routes";
import { registerAnnualLeavesRoutes } from "./routes/annual-leaves-routes";
import { registerAdminQuickCountsRoutes } from "./routes/admin-quick-counts-routes";
import { registerAdminSaleReportRoutes } from "./routes/admin-sale-report-routes";
import { registerServiceCoreRoutes } from "./routes/service-core-routes";
import { registerServiceReportsRoutes } from "./routes/service-reports-routes";
// Product Posting Workflow Routes
import { invoiceRouter } from "./routes/invoice-routes";
import { projectDocRouter } from "./routes/project-doc-routes";
import { taskExecutionRouter } from "./routes/task-execution-routes";
import { notificationRouter } from "./routes/notification-routes";
import { productPostingWorkflowRouter } from "./routes/product-posting-workflow-routes";
import { teamCommissionRouter } from "./routes/team-commission-routes";
import { softwareWorkflowRouter } from "./routes/software-workflow-routes";
import { registerPostingDataRoutes } from "./routes/posting-data-routes";
import { registerLegacyAssetRoutes } from "./routes/legacy-assets-routes";
import { registerLeadsImportRoutes } from "./routes/leads-import-routes";
import { registerCrmDuplicatesRoutes } from "./routes/crm-duplicates-routes";
import { registerLeadBulkRoutes } from "./routes/lead-bulk-routes";
import targetSystemRoutes from "./routes/target-system-routes";
import { registerPerformanceRoutes } from "./routes/performance-routes";
import { registerIncrementRoutes } from "./routes/increment-routes";
import { registerPenaltyRoutes } from "./routes/penalty-routes";
import { registerPromotionRoutes } from "./routes/promotion-routes";
import { registerTodayPostRoutes } from "./routes/today-post-routes";
import { registerCommissionVerificationRoutes } from "./routes/commission-verification-routes";
import { registerVasCommFinalRoutes } from "./routes/vas-comm-final-routes";
import { registerSocialAccountsRoutes } from "./routes/social-accounts-routes";
import { registerSocialMediaRoutes } from "./routes/social-media-routes";
import { registerLateComingRoutes } from "./routes/late-coming-routes";
import { registerEventsRoutes } from "./routes/events-routes";
import { registerTeamReportLinkReportRoutes } from "./routes/team-report-link-report-routes";
import { registerProjectReportRoutes } from "./routes/project-report-routes";
import { communicationRouter } from "./routes/communication-routes";
import { CommunicationService } from "./services/communication.service";
import { approvalRouter } from "./routes/approval-routes";
import { gmSalesWorkflowRouter } from "./routes/gm-sales-workflow-routes";
import { workflowReconciliationRouter } from "./routes/workflow-reconciliation-routes";
import { CrossDepartmentStatusService } from "./services/cross-department-status.service";


export async function registerRoutes(app: Express): Promise<Server> {
  // Every successful add / edit / update / delete call -> drm.activity_logs (Admin → Audit Logs).
  // Mounted first so every router is covered; the actor is read when the response finishes.
  app.use("/api", autoAuditMiddleware);
  // Patch 4 Stage 6 (ISS-02 P2): Support module deactivation gate. Mounted before
  // the global auth / IP / permission middleware so the entire `/api/support/*`
  // surface returns 404 (regardless of authentication) when the module is
  // disabled. Fully reversible via the `SUPPORT_MODULE_ENABLED` env flag.
  app.use("/api/support", (_req, res, next) => {
    if (!isSupportModuleEnabled()) {
      return res.status(404).json({ error: "Not Found" });
    }
    next();
  });

  // MD-22 (Project Owner, 2026-07-27): Bot System / Online Form / FB Post are
  // mock chat-widget stubs with no real provider behind them — do not build
  // fake bot/form-processing/Facebook-posting logic. Deactivated by default,
  // same pattern and same ordering rule as the Support gate above (mounted
  // before global auth so a disabled module 404s instead of leaking via 401).
  // Each has its own flag since each is a separate future integration.
  app.use("/api/bot", (_req, res, next) => {
    if (!isBotSystemEnabled()) {
      return res.status(404).json({ error: "Not Found" });
    }
    next();
  });
  app.use("/api/forms", (_req, res, next) => {
    if (!isOnlineFormEnabled()) {
      return res.status(404).json({ error: "Not Found" });
    }
    next();
  });
  app.use("/api/fb", (_req, res, next) => {
    if (!isFbPostEnabled()) {
      return res.status(404).json({ error: "Not Found" });
    }
    next();
  });

  // SECURITY (J): MOCK_AUTH bypasses real JWT authentication. It must never be
  // active in production. If it is enabled in a production build, refuse to start.
  if (process.env.NODE_ENV === "production" && process.env.MOCK_AUTH === "true") {
    throw new Error(
      "FATAL: MOCK_AUTH=true is not allowed when NODE_ENV=production. " +
        "Mock authentication bypasses real auth and would expose the app. " +
        "Unset MOCK_AUTH (or set it to false) before starting in production.",
    );
  }

  // To enable legacy mock auth (NOT recommended), set MOCK_AUTH=true.
  // Refreshing server to apply .env changes...
  if (process.env.MOCK_AUTH === "true") {
    console.warn("MOCK_AUTH=true: Using header/env-based mock user (unsafe for multi-user deployments).");
    app.use("/api", async (req, res, next) => {
      try {
        const headerEmail = req.headers["x-mock-user-email"];
        const email =
          (typeof headerEmail === "string" && headerEmail.trim() ? headerEmail.trim() : undefined) ??
          (process.env.MOCK_AUTH_EMAIL?.trim() ? process.env.MOCK_AUTH_EMAIL.trim() : undefined) ??
          "admin@webexcels.com";

        const user = await usersRepository.findByEmail(email);
        if (!user) {
          return res.status(401).json({ error: `Mock user not found for email: ${email}` });
        }

        const actingRole = req.headers["x-acting-role"] as string;
        const normalizedActingRole = actingRole ? normalizeRole(actingRole) : undefined;

        req.user = {
          userId: user.id,
          email: user.email,
          roleId: normalizedActingRole || (user as any).role_id || (user as any).role || "",
          activeRoleId: normalizedActingRole || (user as any).role_id || (user as any).role || "",
          role: actingRole || (user as any).role || "",
          roles: (user as any).roles || [],
          branch: (user as any).branch || "",
          country: (user as any).country || "",
        } as any;
        return next();
      } catch (error) {
        console.error("Error fetching mock user:", error);
        return res.status(500).json({ error: "Failed to authenticate mock user" });
      }
    });
  }

  // DRM Routes
  app.use("/api/drm", drmRoutes);

  // Authentication routes (public)
  app.use("/api/auth", authRoutes);

  // Lightweight DB health check (public)
  // Lightweight DB health check (public)
  const dbHealthHandler = async (_req: Request, res: Response) => {
    const health = await checkDbHealth();
    if (health.ok) {
      return res.status(200).json({ ok: true, db: "up", time: new Date().toISOString() });
    }
    return res.status(503).json({
      ok: false,
      db: "down",
      code: "UNREACHABLE",
      message: health.error || getDbUnavailableReason() || "Database unreachable",
      time: new Date().toISOString(),
    });
  };
  app.get("/health/db", dbHealthHandler);
  app.get("/api/health/db", dbHealthHandler);

  // Auth health check (reports presence/validity of token or cookie)
  const authHealthHandler = (req: Request, res: Response) => {
    const tokenInfo = getAuthToken(req);
    const base = {
      hasAuthHeader: tokenInfo.hasAuthHeader,
      hasAuthCookie: tokenInfo.hasAuthCookie,
    };

    if (!tokenInfo.token) {
      return res.status(401).json({ ok: false, authenticated: false, reason: "missing-token", ...base });
    }

    try {
      const payload = authService.verifyToken(tokenInfo.token);
      const userId = (payload as any).userId ?? (payload as any).id ?? (payload as any).user_id;
      const roleId = normalizeRole(
        (payload as any).roleId ?? (payload as any).role ?? (payload as any).role_id,
      );

      return res.json({
        ok: true,
        authenticated: true,
        userId,
        roleId,
        email: (payload as any).email ?? null,
        ...base,
      });
    } catch (err: any) {
      return res.status(401).json({
        ok: false,
        authenticated: false,
        reason: err?.message || "Invalid token",
        ...base,
      });
    }
  };
  app.get("/health/auth", authHealthHandler);
  app.get("/api/health/auth", authHealthHandler);

  // Public legacy product-image proxy (old-DRM posting_data photos) — must be
  // registered before the auth middleware; see routes/legacy-assets-routes.ts.
  registerLegacyAssetRoutes(app);

  // Old PHP external JSON APIs (index.php, company.php, insert_api_data.php, Serviceapis.php).
  registerLegacyExternalApiRoutes(app);

  // ZKT biometric machine push (per-office token, public).
  registerZktPushRoutes(app);

  // Protect all other API routes with JWT auth.
  if (process.env.MOCK_AUTH !== "true") {
    app.use("/api", authMiddleware);
  }

  // Page-view audit (every logged-in user; before the URL permission check).
  registerAuditPageViewRoutes(app);
  // DRM Setting → Security → MAC Addresses (list only; not enforced at login).
  registerAllowedMacsRoutes(app);
  // Super Admin → System Monitor (users online + VPS stats).
  registerSystemMonitorRoutes(app);
  // DRM Setting → Scheduled Jobs (old DRM cron jobs + email templates).
  registerScheduledJobsRoutes(app);

  // Basic profile/settings endpoints for user menu
  app.get("/api/me/profile", async (req: Request, res: Response) => {
    try {
      const userId = (req.user as any)?.userId || (req.user as any)?.id;
      if (!userId) return res.status(401).json({ error: "Not authenticated" });
      const user = await usersRepository.findById(userId);
      if (!user) return res.status(404).json({ error: "User not found" });
      return res.json({
        id: user.id,
        name: user.name ?? user.username ?? user.email,
        email: user.email,
        roleId: (user as any).roleId ?? (user as any).role_id ?? "sales_executive",
        branch: (user as any).branch ?? null,
        country: (user as any).country ?? null,
        createdAt: (user as any).createdAt ?? (user as any).created_at ?? null,
      });
    } catch (err: any) {
      console.error("Failed to fetch profile", err);
      return res.status(500).json({ error: "Failed to fetch profile" });
    }
  });

  app.get("/api/me/settings", async (req: Request, res: Response) => {
    try {
      const userId = (req.user as any)?.userId || (req.user as any)?.id;
      if (!userId) return res.status(401).json({ error: "Not authenticated" });
      return res.json({
        userId,
        preferences: {
          theme: "light",
          notifications: true,
          language: "en",
        },
      });
    } catch (err: any) {
      console.error("Failed to fetch settings", err);
      return res.status(500).json({ error: "Failed to fetch settings" });
    }
  });

  // IP restriction (only enforced if IP_RESTRICTION_ENABLED=true env var is set)
  app.use(checkAllowedIp);

  // URL permission checking (enforces role-based access control)
  app.use(checkUrlPermission);

  // Attributes routes — now behind the global auth + IP + URL-permission chain;
  // each endpoint is additionally guarded by requireActionPermission (view =
  // authenticated; create/delete = admin/super_hod, audited).
  app.use("/api", attributesRoutes);
  app.use("/api", assistantNudgesRoutes);

  // AI Assistant routes (protected) — legacy chat; superseded in the UI by
  // Copilot below. Left running as-is for any direct caller (see
  // docs/copilot/SECURITY.md); the panel itself no longer calls it.
  app.use("/api/ai", aiRoutes);

  // WebExcels DRM Copilot V1 (protected). Disabled end-to-end unless
  // COPILOT_ENABLED=true, a model+key are configured, and the caller is on
  // the pilot allowlist — see backend/copilot.env.example.
  try {
    await ensureCopilotSchema();
  } catch (err) {
    if (process.env.SKIP_SCHEMA_ENSURE === "true") {
      console.warn("[copilot] ensureCopilotSchema skipped after error (staging)");
    } else {
      throw err;
    }
  }
  registerCopilotRoutes(app);

  // Sales routes (protected)
  registerSalesRoutes(app);
  registerPublicPoolFollowupRoutes(app);
  registerAdminDashboardWidgetRoutes(app);

  // PMS routes (protected)
  registerPmsRoutes(app);
  app.use("/api/pms/assignment-override", assignmentOverrideRouter);

  // Support routes (protected)
  registerSupportRoutes(app);
  registerGmPoolRoutes(app);
  registerGmBvPoolRoutes(app);
  registerProjectActivityRoutes(app);
  registerQuotationRoutes(app);
  registerSaleServiceReportRoutes(app);
  registerHodFollowUpReportRoutes(app);
  registerHodMeetingReportRoutes(app);
  registerServicePoolRoutes(app);

  // Register newly created Service Department Workflow Routes
  registerServiceExecutiveRoutes(app);
  registerServiceManagerRoutes(app);
  registerActiveClientsRoutes(app);
  registerAnnualLeavesRoutes(app);
  registerAdminQuickCountsRoutes(app);
  registerAdminSaleReportRoutes(app);
  registerServiceCoreRoutes(app);
  await registerServiceReportsRoutes(app);

  // Settings routes (protected)
  registerSettingsRoutes(app);

  // Attendance routes (protected)
  registerAttendanceRoutes(app);
  registerAttendanceImportRoutes(app);
  registerAttendanceEditRoutes(app);
  registerTodoRoutes(app);

  // Salary / payroll routes (protected, role-guarded)
  registerSalaryRoutes(app);
  registerOldSalaryReportRoutes(app);
  // Old DRM "Balance Report" (Reports -> Balance Report)
  registerBalanceReportRoutes(app);
  registerLegacyImportRoutes(app);
  registerUnpaidInvoiceReminderRoutes(app);
  registerPmsSettingActivityRoutes(app);
  registerPmsPerformanceReportRoutes(app);
  registerPmsOverallReportRoutes(app);
  registerDdTeamDailyReportRoutes(app);
  registerAuditReportRoutes(app);
  registerAlibabaAuditRoutes(app);
  registerExpenseReportRoutes(app);
  registerHrShiftRoutes(app);
  registerItDhsInvoiceRoutes(app);
  registerFollowupUnlockRoutes(app);
  registerAccountSecurityRoutes(app);

  // Leave routes (protected)
  registerLeaveRoutes(app);
  registerRemoteApplicationRoutes(app);
  registerLateAdjustmentRoutes(app);
  registerEventAdjustmentRoutes(app);
  registerAttendanceProcessRoutes(app);

  // Overtime routes (protected)
  registerOvertimeRoutes(app);

  // Loan routes (protected)
  registerLoanRoutes(app);

  // D&D Manager → Project Report routes (protected). Mounted BEFORE the reports
  // router so the exact /api/reports/projects path wins over its /reports/:type
  // parameterized route.
  registerProjectReportRoutes(app);

  // Stage 3 report endpoints with exact /api/reports/* paths. Mounted BEFORE the
  // reports router so they win over its /reports/:type parameterized route.
  console.log("registering Stage3ReportsRoutes");
  registerStage3ReportsRoutes(app);

  console.log("registering DiagnosisReportRoutes");
  registerDiagnoseFollowupRoutes(app);
  registerFollowUpReportRoutes(app);
  
  // Custom Reports (Grade System) - Must be before registerReportsRoutes
  app.use("/api/reports/grade-system", gradeSystemRoutes);
  app.use("/api/reports/bv-system", bvSystemRoutes);
  app.use("/api/bv-commission-verifications", bvCommissionVerificationRoutes);

  // Register company ledger routes here (for /api/reports/ledger)
  app.use(companyLedgerRouter);

  console.log("registering ReportsRoutes");
  registerReportsRoutes(app);
  console.log("registering AccountRoutes");
  registerAccountRoutes(app);
  console.log("registering DollarPayRoutes");
  registerDollarPayRoutes(app);
  console.log("registering QuickEntriesRoutes");
  registerQuickEntriesRoutes(app);
  console.log("registering DashboardRoutes");
  registerDashboardRoutes(app);
  console.log("registering HodRoutes");
  registerHodRoutes(app);
  console.log("registering BotRoutes");
  registerBotRoutes(app);
  console.log("registering FormRoutes");
  registerFormRoutes(app);
  console.log("registering FbRoutes");
  registerFbRoutes(app);
  console.log("registering DdManagerRoutes");
  registerDdManagerRoutes(app);
  console.log("registering DdExecutiveRoutes");
  registerDdExecutiveRoutes(app);
  console.log("finished registering DdExecutiveRoutes");

  // Temp contacts routes (protected)
  app.use("/api/customer/temporary-contact", tempContactsRoutes);
  app.use("/api/temp-contact", tempContactsRoutes);

  // Pools routes (protected)
  app.use("/api/pools", poolsRoutes);

  // Training routes (protected)
  app.use("/api/training", trainingRoutes);


  // CRM routes (protected) - consolidated endpoints for customers, activities, meetings, etc.
  app.use("/api/crm", crmRoutes);
  app.use("/api", crmRoutes); // Add root mounting for /api/customers/search

  // Office Account routes (protected)
  app.use("/api/office", officeAccountRoutes);

  // Users management routes (protected)
  app.use("/api/users", usersRoutes);

  // Admin activity/dashboard routes (protected)
  app.use("/api/admin/activities", adminActivityRoutes);
  app.use("/api/audit-logs", auditLogRoutes);

  // RBAC & Role Navigator routes (protected)
  app.use("/api", rbacRoutes);

  app.use("/api/notice-board", noticeRoutes);
  app.use("/api/policies", policyRoutes);
  app.use("/api/portfolio", portfolioRoutes);
  app.use("/api/it", itAssetsRoutes);
  app.use("/api/seo-smm", seoSmmProjectsRoutes);
  app.use("/api/ai-dept", aiDeptProjectsRoutes);
  app.use("/api/drm/branches", branchesRoutes);
  app.use("/api/drm/departments", departmentsRoutes);
  app.use("/api/drm/services", servicesCatalogRoutes);
  app.use("/api/it/asset-inventory", itAssetInventoryRoutes);

  // Reception routes
  app.use("/api/reception", receptionRoutes);
  app.use("/api/my-complaints", complaintAssigneeRoutes);
  app.use("/api/complaint-manager", complaintManagerRoutes);
  app.use("/api/marketing-manager", marketingManagerRoutes);

  // Product Posting Workflow Routes (protected)
  app.use("/api/invoices", invoiceRouter);
  app.use("/api/projects", projectDocRouter);
  app.use("/api/tasks", taskExecutionRouter);
  app.use("/api/notifications", notificationRouter);
  app.use("/api/sales/reconciliation", workflowReconciliationRouter);

  app.use("/api/communications", communicationRouter);
  app.use("/api/product-posting", productPostingWorkflowRouter);
  app.use("/api/commission", teamCommissionRouter);
  app.use("/api/software", softwareWorkflowRouter);

  // Stage 7 — unified communication / follow-up timeline (protected). Ensure the
  // runtime table/enums exist before serving (db:push is broken repo-wide).
  await CommunicationService.ensureSchema();
  app.use("/api/communications", communicationRouter);

  // Patch 3 Stage 5 — unified approvals (read-only aggregator) + cross-department
  // status ledger. Ensure the runtime table exists before serving (db:push is
  // broken repo-wide). The dashboard only reads here; writes go to each module's
  // own approve/reject endpoints via the item `actions` metadata.
  await CrossDepartmentStatusService.ensureSchema();
  app.use("/api/approvals", approvalRouter);

  // Patch 5 Stage 1 — GM/Sales workflow config (admin-only). The config table is
  // created + seeded lazily on first access (db:push is broken repo-wide), so no
  // boot-time ensure is required here.
  app.use("/api/gm-sales-workflow", gmSalesWorkflowRouter);

  // Patch 6 Stage 4 — read-only cross-department workflow reconciliation report.
  app.use("/api/workflow", workflowReconciliationRouter);

  registerPostingDataRoutes(app);
  registerLeadsImportRoutes(app);
  registerCrmDuplicatesRoutes(app);
  registerLeadBulkRoutes(app);
  app.use("/api/target-system", targetSystemRoutes);
  app.use("/api/target-system/gm-commission", gmCommissionRouter);

  // Performance System routes (protected, read-only) — mounted after auth middleware
  registerPerformanceRoutes(app);

  // Increment Management routes (protected) — mounted after auth + permission middleware
  registerIncrementRoutes(app);

  // Penalty Management routes (protected) — mounted after auth + permission middleware
  registerPenaltyRoutes(app);

  // Stage 7 DRM/DD operations (protected) — mounted after auth + permission middleware.
  // Awaited because each registrar runs idempotent table DDL before serving requests.
  await registerPromotionRoutes(app);
  await registerTodayPostRoutes(app);
  await registerCommissionVerificationRoutes(app);
  registerVasCommFinalRoutes(app);
  await registerSocialAccountsRoutes(app);
  // Patch 4 Stage 5 — Social Media Posting lifecycle (posts) + accounts alias.
  // Registered AFTER social accounts so its FK target table already exists.
  await registerSocialMediaRoutes(app);
  await registerLateComingRoutes(app);

  // Stage 8 Events (persistence/workflow) routes (protected) — mounted after auth +
  // permission middleware. Awaited because the registrar runs idempotent table DDL
  // before serving requests.
  await registerEventsRoutes(app);

  // Team Report → Link Report routes (protected) — mounted after auth + permission middleware
  registerTeamReportLinkReportRoutes(app);

  // put application routes here
  // prefix all routes with /api

  // use storage to perform CRUD operations on the storage interface
  // e.g. storage.insertUser(user) or storage.getUserByUsername(username)

  const httpServer = createServer(app);

  return httpServer;
}
