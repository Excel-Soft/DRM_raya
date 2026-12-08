import { and, inArray, isNull, or, sql } from "drizzle-orm";
import { customers } from "@shared/schema";
import { ROLES, normalizeRole } from "./role-utils";

/** Infer created_by_role from creator profile (safe to re-run). */
export const BACKFILL_CUSTOMER_CREATED_BY_ROLE_SQL = `
UPDATE drm.customers c
SET created_by_role = sub.inferred
FROM (
  SELECT
    c2.id,
    CASE
      WHEN EXISTS (
        SELECT 1 FROM unnest(
          string_to_array(regexp_replace(coalesce(cu.role_id::text, ''), '\\s', '', 'g'), ',')
        ) AS rid WHERE rid = '69'
      )
      OR lower(regexp_replace(coalesce(cu.role::text, ''), '[\\s-]+', '_', 'g')) = 'lead_executive'
      OR EXISTS (
        SELECT 1 FROM unnest(coalesce(cu.roles, ARRAY[]::text[])) rk
        WHERE lower(replace(trim(rk), ' ', '_')) = 'lead_executive'
      )
        THEN 'lead_executive'
      WHEN EXISTS (
        SELECT 1 FROM unnest(
          string_to_array(regexp_replace(coalesce(cu.role_id::text, ''), '\\s', '', 'g'), ',')
        ) AS rid WHERE rid = '55'
      )
      OR lower(regexp_replace(coalesce(cu.role::text, ''), '[\\s-]+', '_', 'g')) = 'lead_manager'
      OR EXISTS (
        SELECT 1 FROM unnest(coalesce(cu.roles, ARRAY[]::text[])) rk
        WHERE lower(replace(trim(rk), ' ', '_')) = 'lead_manager'
      )
        THEN 'lead_manager'
      WHEN EXISTS (
        SELECT 1 FROM unnest(
          string_to_array(regexp_replace(coalesce(cu.role_id::text, ''), '\\s', '', 'g'), ',')
        ) AS rid WHERE rid = '60'
      )
      OR lower(regexp_replace(coalesce(cu.role::text, ''), '[\\s-]+', '_', 'g')) = 'marketing_manager'
      OR EXISTS (
        SELECT 1 FROM unnest(coalesce(cu.roles, ARRAY[]::text[])) rk
        WHERE lower(replace(trim(rk), ' ', '_')) = 'marketing_manager'
      )
        THEN 'marketing_manager'
      WHEN lower(regexp_replace(coalesce(cu.role::text, ''), '[\\s-]+', '_', 'g')) LIKE '%marketing%exec%'
      OR EXISTS (
        SELECT 1 FROM unnest(coalesce(cu.roles, ARRAY[]::text[])) rk
        WHERE lower(replace(trim(rk), ' ', '_')) = 'marketing_executive'
      )
        THEN 'marketing_executive'
      ELSE NULL
    END AS inferred
  FROM drm.customers c2
  LEFT JOIN drm.users cu ON cu.id = c2.created_by
  WHERE c2.created_by_role IS NULL
    AND coalesce(c2.is_deleted, false) = false
) sub
WHERE c.id = sub.id
  AND sub.inferred IS NOT NULL;
`;

const LEAD_PIPELINE_ROLES = new Set<string>([ROLES.LEAD_MANAGER, ROLES.LEAD_EXECUTIVE]);
const MARKETING_PIPELINE_ROLES = new Set<string>([ROLES.MARKETING_MANAGER, ROLES.MARKETING_EXECUTIVE]);

export function buildCustomerCreatedByRoleFilter(normalizedRoles: string[]) {
  if (normalizedRoles.length === 0) return undefined;

  const roles = normalizedRoles.map((r) => normalizeRole(r));
  const primary = inArray(customers.createdByRole, roles);

  const isLeadPipeline =
    roles.some((r) => LEAD_PIPELINE_ROLES.has(r)) &&
    !roles.some((r) => MARKETING_PIPELINE_ROLES.has(r));
  const isMarketingPipeline =
    roles.some((r) => MARKETING_PIPELINE_ROLES.has(r)) &&
    !roles.some((r) => LEAD_PIPELINE_ROLES.has(r));

  const unassignedLegacy = and(isNull(customers.ownerUserId), isNull(customers.createdByRole));

  if (isLeadPipeline) {
    return or(primary, unassignedLegacy);
  }

  if (isMarketingPipeline) {
    return or(
      primary,
      and(
        unassignedLegacy,
        sql`exists (
          select 1 from drm.users cu
          where cu.id = ${customers.createdBy}
            and (
              exists (
                select 1 from unnest(
                  string_to_array(regexp_replace(coalesce(cu.role_id::text, ''), '\\s', '', 'g'), ',')
                ) rid where rid in ('60')
              )
              or lower(regexp_replace(coalesce(cu.role::text, ''), '[\\s-]+', '_', 'g')) like '%marketing%'
              or exists (
                select 1 from unnest(coalesce(cu.roles, ARRAY[]::text[])) rk
                where lower(replace(trim(rk), ' ', '_')) like '%marketing%'
              )
            )
        )`,
      ),
    );
  }

  return primary;
}

let backfillKickStarted = false;

export function kickCustomerCreatedByRoleBackfill(pool: { query: (sql: string) => Promise<unknown> }) {
  if (backfillKickStarted) return;
  backfillKickStarted = true;
  void pool.query(BACKFILL_CUSTOMER_CREATED_BY_ROLE_SQL).catch((err) =>
    console.error("created_by_role backfill:", (err as Error)?.message ?? err),
  );
}