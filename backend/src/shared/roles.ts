/**
 * Authoritative role constants — single source of truth, safe for shared/,
 * server/, and client/ code to import (zero internal imports; `shared/` never
 * imports from `server/` or `client/`, per the enforced dependency direction:
 * client -> shared, server -> shared, shared -> nothing).
 *
 * This is the registry docs/completion/TRACEABILITY_MATRIX.md (P00-001)
 * identified as the one actually enforced by permission-checking code, of the
 * four disagreeing role registries found in that audit — that ambiguity
 * itself remains open pending MD-7
 * (docs/completion/MANAGEMENT_DECISIONS_REQUIRED.md).
 *
 * `server/utils/role-utils.ts` re-exports `ROLES`/`RoleKey` from here instead
 * of defining its own copy, so there is exactly one definition and every
 * existing consumer of `server/utils/role-utils.ts` keeps working unchanged.
 */
export const ROLES = {
  ADMIN: "admin",
  SALES_MANAGER: "sales_manager",
  SALES_ASSISTANT_MANAGER: "sales_assistant_manager",
  SALES_EXECUTIVE: "sales_executive",
  ACCOUNT_MANAGER: "account_manager",
  DEVELOPER: "developer",
  // Legacy roles (kept for backward compatibility)
  HOD: "hod",
  SUPER_HOD: "super_hod",
  SERVICE_MANAGER: "service_manager",
  SERVICE_ASSISTANT_MANAGER: "service_assistant_manager",
  SERVICE_EXECUTIVE: "service_executive",
  PRODUCT_POSTING_EXECUTIVE: "product_posting_executive",
  PRODUCT_POSTING_MANAGER: "product_posting_manager",
  QA_MANAGER: "qa_manager",
  VERIFICATION_MANAGER: "verification_manager",
  /** @deprecated Same as PRODUCT_POSTING_EXECUTIVE — kept for legacy parses only. */
  POSTING_EXECUTIVE: "product_posting_executive",
  DD_MANAGER: "dd_manager",
  DD_ASSISTANT_MANAGER: "dd_assistant_manager",
  DD_EXECUTIVE: "dd_executive",
  IT_MANAGER: "it_manager",
  IT_EXECUTIVE: "it_executive",
  RECEPTION_MANAGER: "reception_manager",
  SEO_SMM_MANAGER: "seo_smm_manager",
  SEO_SMM_EXECUTIVE: "seo_smm_executive",
  SOFTWARE_MANAGER: "software_manager",
  SOFTWARE_EXECUTIVE: "software_executive",
  AI_MANAGER: "ai_manager",
  AI_ASSISTANT_MANAGER: "ai_assistant_manager",
  AI_EXECUTIVE: "ai_executive",
  /** VA Department (2026-12-29): basic roles, no project family. */
  VA_MANAGER: "va_manager",
  VA_ASSISTANT_MANAGER: "va_assistant_manager",
  VA_EXECUTIVE: "va_executive",
  LEAD_MANAGER: "lead_manager",
  LEAD_EXECUTIVE: "lead_executive",
  MARKETING_MANAGER: "marketing_manager",
  MARKETING_EXECUTIVE: "marketing_executive",
  COMPLAINT_MANAGER: "complaint_manager",
  /** Office Account → Office Expense only (2026-12-26). No department, no other menu. */
  EXPENSE_EDITOR: "expense_editor",
} as const;

export type RoleKey = (typeof ROLES)[keyof typeof ROLES] | string;
