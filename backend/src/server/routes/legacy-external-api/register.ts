import type { Express, Request, Response, NextFunction } from "express";
import { legacyExternalCors } from "./cors";
import { LEGACY_EXTERNAL_API_SEGMENTS } from "./segments";
import { isLegacyExternalApiRequest } from "./client";
import { resolveLegacyEndpoint } from "./resolve";
import { dispatchLegacyExternalApi, handleCompanyPhp, handleServicePrivatePoolCustomer } from "./handlers";
import { handleInsertApiData } from "./writes";

export function registerLegacyExternalApiRoutes(app: Express) {
  const gate = async (req: Request, res: Response, next: NextFunction) => {
    if (req.method === "OPTIONS") {
      return res.status(204).end();
    }
    const { endpoint, pathIds } = resolveLegacyEndpoint(req);
    if (!LEGACY_EXTERNAL_API_SEGMENTS.has(endpoint)) {
      return next();
    }
    if (!isLegacyExternalApiRequest(req, endpoint, pathIds)) {
      return next();
    }
    await dispatchLegacyExternalApi(req, res);
  };

  app.options("/insert_api_data.php", legacyExternalCors, (_req, res) => res.status(204).end());
  app.post("/insert_api_data.php", legacyExternalCors, handleInsertApiData);

  app.options("/company.php", legacyExternalCors, (_req, res) => res.status(204).end());
  app.get("/company.php", legacyExternalCors, handleCompanyPhp);

  app.options("/Serviceapis.php", legacyExternalCors, (_req, res) => res.status(204).end());
  app.get("/Serviceapis.php", legacyExternalCors, (req, res) => {
    if (String(req.query.endpoint ?? "") === "service-private-pool-customer") {
      return handleServicePrivatePoolCustomer(req, res);
    }
    return res.json({ status: "false", data: "No data found", result: "not found" });
  });

  app.use("/api", legacyExternalCors, gate);
}