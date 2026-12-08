import { pool } from "../../db";

/** Port of Helper_function.php getAssignedCompanyCount */
export async function getAssignedCompanyCount(legacyUserId: number): Promise<number> {
  const { rows } = await pool.query<{ total: string }>(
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

/** Port of Helper_function.php getAllCompaniesWithDetailsPaginated */
export async function getAllCompaniesWithDetailsPaginated(page = 1, limit = 100) {
  const p = Math.max(1, page);
  const lim = Math.max(1, limit);
  const offset = (p - 1) * lim;

  const countRes = await pool.query<{ total: string }>(
    `SELECT COUNT(*)::int AS total FROM legacy_archive.webxl_company`,
  );
  const totalRecords = Number(countRes.rows[0]?.total ?? 0);
  const totalPages = Math.ceil(totalRecords / lim) || 0;

  const { rows } = await pool.query(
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