import { pool } from "../../db";

/** Port of Helper_function.php getAssignedCompanyCount */
export async function getAssignedCompanyCount(legacyUserId: number): Promise<number> {
  const { rows } = await legacyQuery<{ total: string }>(
    `SELECT COUNT(*)::int AS total FROM (
       SELECT c.id
         FROM legacy_archive.webxl_company c
         INNER JOIN legacy_archive.webxl_verify_gm vgm ON vgm.com_id = c.id
         INNER JOIN legacy_archive.webxl_invoice inv ON inv.com_id = c.id
         LEFT JOIN legacy_archive.webxl_com_detail cd ON cd.com_id = c.id
        WHERE lower(btrim(coalesce(vgm.acc_disc_status, ''))) = 'approved'
          AND lower(btrim(coalesce(vgm.ceo_disc_status, ''))) = 'approved'
          AND inv.hod = 'Approved'
          AND inv.account = 'Paid'
          AND cd.email IS NOT NULL AND btrim(cd.email) <> ''
          AND c."assignId" = $1::text
        GROUP BY c.id
     ) AS counted_companies`,
    [String(legacyUserId)],
  );
  return Number(rows[0]?.total ?? 0);
}

/**
 * getAssignedCompanyCount for many users in one query (same rule). The per-user version joins the
 * 234k-row company table for each user; this starts from the small qualifying sets instead.
 */
export async function getAssignedCompanyCounts(legacyUserIds: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (!legacyUserIds.length) return out;
  // two steps: legacy_archive has no planner statistics, so one big join can pick a nested loop
  // that runs for minutes. 1) companies meeting all three conditions (hash set operations)
  const { rows: ok } = await legacyQuery<{ com_id: string }>(
    `SELECT com_id FROM legacy_archive.webxl_verify_gm
      WHERE lower(btrim(coalesce(acc_disc_status, ''))) = 'approved'
        AND lower(btrim(coalesce(ceo_disc_status, ''))) = 'approved' AND com_id IS NOT NULL
     INTERSECT
     SELECT com_id FROM legacy_archive.webxl_invoice WHERE hod = 'Approved' AND account = 'Paid'
     INTERSECT
     SELECT com_id FROM legacy_archive.webxl_com_detail WHERE email IS NOT NULL AND btrim(email) <> ''`,
  );
  if (!ok.length) return out;
  // 2) those companies per assigned user
  const { rows } = await legacyQuery<{ uid: string; total: number }>(
    `SELECT c."assignId" AS uid, count(DISTINCT c.id)::int AS total
       FROM legacy_archive.webxl_company c
      WHERE c."assignId" = ANY($1::text[]) AND c.id = ANY($2::text[])
      GROUP BY 1`,
    [legacyUserIds.map(String), ok.map((r) => r.com_id)],
  );
  for (const r of rows) out.set(Number(r.uid), Number(r.total));
  return out;
}

/** Port of Helper_function.php getAllCompaniesWithDetailsPaginated */
export async function getAllCompaniesWithDetailsPaginated(page = 1, limit = 100) {
  const p = Math.max(1, page);
  const lim = Math.max(1, limit);
  const offset = (p - 1) * lim;

  const countRes = await legacyQuery<{ total: string }>(
    `SELECT COUNT(*)::int AS total FROM legacy_archive.webxl_company`,
  );
  const totalRecords = Number(countRes.rows[0]?.total ?? 0);
  const totalPages = Math.ceil(totalRecords / lim) || 0;

  const { rows } = await legacyQuery(
    `SELECT c.*, cd.*
       FROM legacy_archive.webxl_company c
       LEFT JOIN legacy_archive.webxl_com_detail cd ON cd.com_id = c.id
       ORDER BY c.id::bigint DESC NULLS LAST
       LIMIT $1 OFFSET $2`,
    [lim, offset],
  );

  return {
    status: true as const,
    pagination: {
      current_page: p,
      per_page: lim,
      total_records: totalRecords,
      total_pages: totalPages,
    },
    data: rows,
  };
}

export function legacyListResponse(rows: unknown[]) {
  if (rows.length > 0) {
    return { status: "true", data: rows, result: "found" };
  }
  return { status: "true", data: "No data found", result: "not found" };
}
/**
 * Every legacy external API read runs read-only with a 20 s limit: these endpoints are public and
 * an unindexed legacy_archive join must never hold one of the app's few DB connections for long.
 */
export async function legacyQuery<T = any>(sql: string, params: unknown[] = []): Promise<{ rows: T[] }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = 20000");
    const r = await client.query(sql, params);
    await client.query("COMMIT");
    return { rows: r.rows as T[] };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
