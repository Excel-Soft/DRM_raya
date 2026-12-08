import type { Request } from "express";

export type LegacyEndpointParts = {
  endpoint: string;
  endpointNew: string;
  pathIds: string[];
  comId: string | undefined;
  pageNo: string | undefined;
};

/** Mirrors index.php: /api/{segment}/... */
export function resolveLegacyEndpoint(req: Request): LegacyEndpointParts {
  const raw = req.path.replace(/^\/api\/?/, "").replace(/\/$/, "");
  const parts = raw.split("/").filter(Boolean);
  const endpoint = parts[0] ?? "";
  return {
    endpoint,
    endpointNew: endpoint,
    pathIds: parts.slice(1),
    comId: parts[1],
    pageNo: parts[2],
  };
}