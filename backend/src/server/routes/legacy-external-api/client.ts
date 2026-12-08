import type { Request } from "express";
import { getAuthToken } from "../../middleware/auth.middleware";

/**
 * Old external apps call GET /api/customers without JWT and without SPA query params.
 * The modern CRM uses the same path with Authorization + pageSize/search/sortBy.
 */
export function isLegacyExternalCustomersRequest(req: Request): boolean {
  const token = getAuthToken(req).token;
  if (token) return false;
  if (req.headers.authorization) return false;
  const q = req.query;
  if (q.pageSize != null || q.search != null || q.sortBy != null || q.sortOrder != null) return false;
  if (q.page != null && q.page !== "" && String(q.page) !== "1") return false;
  return true;
}

export function isLegacyExternalApiRequest(req: Request, endpoint: string): boolean {
  if (endpoint === "customers") return isLegacyExternalCustomersRequest(req);
  return true;
}