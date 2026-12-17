// Sales "Target" chart (LD … NF) counted the way the old DRM did (func.php
// monthlyChartFilter): from the real customer / follow-up / invoice / GM records of
// customers assigned to the sales person — not from drm.opportunities, which is
// almost never filled, so the chart showed 0 everywhere.
//
//   LD  new customers assigned to the user (customers.created_at)
//   FW  follow-ups the user added on their own customers
//   QF  FW on customers graded A+ … D
//   IN  invoices the user created
//   GM  GM entries of the user on their own customers
//   NC  GM entry_type 1 / New (old renwal=1), RC entry_type 0 (renwal=0), EC entry_type 2 (renwal=2)
//   BV  GM accounts (old webxl_gmaccount) of the user, by BV date
//   NF  customers whose latest follow-up by the user has its next call date in the range
//   PM  (no payments are recorded in the new system yet) and AY (no old definition)
//       stay on the previous drm.opportunities count.
//
// "The user's own customer" (old: webxl_company.assignId = user) = customers.owner_user_id,
// or — when the new system left the owner empty (e.g. GM/BV pool companies) — the
// old DRM assignId of the migrated company.
import { pool } from "../db";

const OWNED_CTE = `WITH owned AS (
    SELECT c.id AS customer_id, c.owner_user_id AS user_id
      FROM drm.customers c
     WHERE c.owner_user_id = ANY($1::uuid[])
    UNION
    SELECT c.id, um.modern_id::uuid
      FROM migration_meta.migration_legacy_ids um
      JOIN legacy_archive.webxl_company w ON btrim(w."assignId"::text) = um.legacy_id
      JOIN migration_meta.migration_legacy_ids cm
        ON cm.entity_type = 'customer' AND cm.legacy_table = 'webxl_company' AND cm.legacy_id = w.id::text
      JOIN drm.customers c ON c.id::text = cm.modern_id AND c.owner_user_id IS NULL
     WHERE um.entity_type = 'user' AND um.legacy_table = 'webxl_user'
       AND um.modern_id = ANY($1::text[])
  )`;
const ownedBy = (customerCol: string, userCol: string) =>
  `EXISTS (SELECT 1 FROM owned o WHERE o.customer_id = ${customerCol} AND o.user_id = ${userCol})`;

const QF_GRADES = ["A+", "A-", "B+", "B", "B-", "C+", "C", "D"];

export async function countSalesStagesLikeOldDrm(params: {
  userIds: string[];
  dateFrom?: Date;
  dateTo?: Date;
}): Promise<Record<string, number>> {
  const { userIds } = params;
  const from = params.dateFrom ?? new Date(0);
  const to = params.dateTo ?? new Date("2999-12-31");
  const args = [userIds, from, to];
  const one = async (sql: string, extra: unknown[] = []) => {
    const { rows } = await pool.query(sql, [...args, ...extra]);
    return Number(rows[0]?.n ?? 0);
  };

  const [LD, FW, QF, IN, GM, NC, RC, EC, BV, NF] = await Promise.all([
    one(`SELECT count(*) AS n FROM drm.customers c
          WHERE c.owner_user_id = ANY($1::uuid[]) AND c.created_at >= $2 AND c.created_at <= $3`),
    one(`${OWNED_CTE} SELECT count(*) AS n FROM drm.follow_ups f JOIN drm.customers c ON c.id = f.customer_id
          WHERE coalesce(f.is_deleted, false) = false AND f.created_by = ANY($1::uuid[])
            AND ${ownedBy("c.id", "f.created_by")} AND f.created_at >= $2 AND f.created_at <= $3`),
    one(`${OWNED_CTE} SELECT count(*) AS n FROM drm.follow_ups f JOIN drm.customers c ON c.id = f.customer_id
          WHERE coalesce(f.is_deleted, false) = false AND f.created_by = ANY($1::uuid[])
            AND ${ownedBy("c.id", "f.created_by")} AND f.created_at >= $2 AND f.created_at <= $3
            AND btrim(c.grade) = ANY($4::text[])`, [QF_GRADES]),
    one(`SELECT count(*) AS n FROM drm.invoices i
          WHERE i.created_by_user_id = ANY($1::uuid[]) AND i.created_at >= $2 AND i.created_at <= $3`),
    one(`${OWNED_CTE} SELECT count(*) AS n FROM drm.gm_entries g JOIN drm.customers c ON c.id = g.customer_id
          WHERE coalesce(g.is_deleted, false) = false AND g.sales_person_id = ANY($1::uuid[])
            AND ${ownedBy("c.id", "g.sales_person_id")} AND g.created_at >= $2 AND g.created_at <= $3`),
    one(`${OWNED_CTE} SELECT count(*) AS n FROM drm.gm_entries g JOIN drm.customers c ON c.id = g.customer_id
          WHERE coalesce(g.is_deleted, false) = false AND g.sales_person_id = ANY($1::uuid[])
            AND ${ownedBy("c.id", "g.sales_person_id")} AND g.created_at >= $2 AND g.created_at <= $3
            AND g.entry_type::text IN ('1', 'New')`),
    one(`${OWNED_CTE} SELECT count(*) AS n FROM drm.gm_entries g JOIN drm.customers c ON c.id = g.customer_id
          WHERE coalesce(g.is_deleted, false) = false AND g.sales_person_id = ANY($1::uuid[])
            AND ${ownedBy("c.id", "g.sales_person_id")} AND g.created_at >= $2 AND g.created_at <= $3
            AND (g.entry_type::text = '0' OR g.entry_type::text ILIKE 'Renew%')`),
    one(`${OWNED_CTE} SELECT count(*) AS n FROM drm.gm_entries g JOIN drm.customers c ON c.id = g.customer_id
          WHERE coalesce(g.is_deleted, false) = false AND g.sales_person_id = ANY($1::uuid[])
            AND ${ownedBy("c.id", "g.sales_person_id")} AND g.created_at >= $2 AND g.created_at <= $3
            AND g.entry_type::text = '2'`),
    one(`${OWNED_CTE} SELECT count(*) AS n FROM drm.legacy_gm_accounts a JOIN drm.customers c ON c.id = a.customer_id
          WHERE a.sales_person_id = ANY($1::uuid[]) AND ${ownedBy("c.id", "a.sales_person_id")}
            AND a.bv_date >= $2 AND a.bv_date <= $3`),
    one(`${OWNED_CTE} SELECT count(*) AS n FROM (
            SELECT DISTINCT ON (f.customer_id) f.customer_id, f.due_at
              FROM drm.follow_ups f JOIN drm.customers c ON c.id = f.customer_id
             WHERE coalesce(f.is_deleted, false) = false AND f.created_by = ANY($1::uuid[])
               AND ${ownedBy("c.id", "f.created_by")}
             ORDER BY f.customer_id, f.created_at DESC
          ) last WHERE last.due_at >= $2 AND last.due_at <= $3`),
  ]);

  return { LD, FW, QF, IN, GM, NC, RC, EC, BV, NF };
}
