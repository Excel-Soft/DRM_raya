import { pool } from "../db";

export class ServicePoolRepository {
  async ensureTable() {
    const enumDdl = `
      DO $$ 
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_type t 
          JOIN pg_namespace n ON t.typnamespace = n.oid 
          WHERE t.typname = 'service_pool_status' AND n.nspname = 'drm'
        ) THEN
          CREATE TYPE drm.service_pool_status AS ENUM ('active', 'dropout', 'completed', 'refund', 'temp', 'pending');
        END IF;
      END $$;
    `;

    const tableDdl = `
      CREATE TABLE IF NOT EXISTS drm.service_pool_entries (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        customer_id uuid NOT NULL REFERENCES drm.customers(id) ON DELETE CASCADE,
        service_code text,
        subservice_code text,
        service_person_id uuid REFERENCES drm.users(id) ON DELETE SET NULL,
        sales_person_id uuid REFERENCES drm.users(id) ON DELETE SET NULL,
        ta_person_id uuid REFERENCES drm.users(id) ON DELETE SET NULL,
        status drm.service_pool_status NOT NULL DEFAULT 'active',
        dropout_category text,
        metadata jsonb,
        started_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX IF NOT EXISTS idx_spe_customer ON drm.service_pool_entries(customer_id);
      CREATE INDEX IF NOT EXISTS idx_spe_status ON drm.service_pool_entries(status);
      CREATE INDEX IF NOT EXISTS idx_spe_service_person ON drm.service_pool_entries(service_person_id);
      CREATE INDEX IF NOT EXISTS idx_spe_sales_person ON drm.service_pool_entries(sales_person_id);
      
      -- Unique index to prevent duplicate active services for same customer
      CREATE UNIQUE INDEX IF NOT EXISTS uq_active_service_customer 
      ON drm.service_pool_entries(customer_id, COALESCE(service_code, ''), COALESCE(subservice_code, '')) 
      WHERE status = 'active';
    `;
    try {
      await pool.query(enumDdl);
      await pool.query(tableDdl);
    } catch (err) {
      console.error("Failed ensuring service_pool_entries table:", err);
    }
  }

  async list(filters: {
    search?: string;
    status?: string;
    dropoutCategory?: string;
    page: number;
    pageSize: number;
    showDuplicates?: boolean;
    currentQ?: boolean;
    userIds?: string[] | null;
  }) {
    const { search, status, dropoutCategory, page, pageSize, showDuplicates, currentQ, userIds } = filters;
    const offset = (page - 1) * pageSize;
    const params: any[] = [];
    let p = 1;

    // Customers merged away as duplicates (is_deleted) must not be listed: their
    // profile opens but follow-ups on them fail with "customer not found".
    const whereParts: string[] = ["coalesce(c.is_deleted, false) = false"];

    if (showDuplicates) {
      whereParts.push(`spe.customer_id in (
        select customer_id from drm.service_pool_entries
        group by customer_id
        having count(*) > 1
      )`);
    } else {
      if (status) {
        whereParts.push(`spe.status = $${p++}`);
        params.push(status);
      }

      if (dropoutCategory) {
        whereParts.push(`spe.dropout_category = $${p++}`);
        params.push(dropoutCategory);
      }

      if (currentQ) {
        whereParts.push(`spe.started_at >= (date_trunc('quarter', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')`);
      }
    }

    if (search) {
      whereParts.push(`(c.company_name ilike $${p} or c.account_name ilike $${p} or c.drm_id ilike $${p})`);
      params.push(`%${search}%`);
      p++;
    }

    const whereSql = whereParts.join(" and ");

    if (userIds && userIds.length > 0) {
      whereParts.push(`(spe.sales_person_id = ANY($${p}) OR spe.service_person_id = ANY($${p}))`);
      params.push(userIds);
      p++;
    }

    const finalWhereSql = whereParts.join(" and ");

    const query = `
      WITH RankedEntries AS (
        SELECT DISTINCT ON (spe.customer_id)
          spe.id,
          c.id AS "customerId",
          c.drm_id AS "drmId",
          c.company_name AS "companyName",
          spe.service_code AS "serviceCode",
          spe.subservice_code AS "subserviceCode",
          spe.sales_person_id AS "_salesPersonId",
          u_sales.name AS "salesPersonName",
          u_service.name AS "servicePersonName",
          spe.service_person_id AS "servicePersonId",
          u_ta.name AS "taPersonName",
          c.account_name AS "accountHolder",
          c.phone AS "contactNo",
          (SELECT MAX(br.report_date) FROM drm.bv_reports br WHERE br.customer_id = c.id) AS "bvDate",
          spe.status,
          spe.dropout_category AS "dropoutCategory",
          spe.started_at AS "startedAt",
          spe.updated_at AS "updatedAt"
        FROM drm.service_pool_entries spe
        JOIN drm.customers c ON c.id = spe.customer_id
        LEFT JOIN drm.users u_sales ON u_sales.id = spe.sales_person_id
        LEFT JOIN drm.users u_service ON u_service.id = spe.service_person_id
        LEFT JOIN drm.users u_ta ON u_ta.id = spe.ta_person_id
        WHERE ${finalWhereSql}
        ORDER BY spe.customer_id, spe.updated_at DESC
      )
      ,
      PageRows AS (
        SELECT *
        FROM RankedEntries
        ORDER BY "updatedAt" DESC
        LIMIT $${p++} OFFSET $${p++}
      )
      -- Migrated entries have no sales person / service of their own. Like the old DRM
      -- service pool, fall back to the company's GM account seller, then the latest GM
      -- entry (seller + package). Done for the page rows only, so the list stays fast.
      SELECT r.id, r."customerId", r."drmId", r."companyName",
             coalesce(r."serviceCode", gmx.package_type) AS "serviceCode",
             r."subserviceCode",
             coalesce(r."salesPersonName", u_lgm.name, u_gmx.name, gmx.sales_person_name) AS "salesPersonName",
             r."servicePersonName", r."servicePersonId", r."taPersonName", r."accountHolder", r."contactNo",
             r."bvDate", r.status, r."dropoutCategory", r."startedAt", r."updatedAt"
        FROM PageRows r
        LEFT JOIN LATERAL (
          SELECT la.sales_person_id FROM drm.legacy_gm_accounts la
           WHERE la.customer_id = r."customerId" AND la.sales_person_id IS NOT NULL
           ORDER BY la.created_at DESC LIMIT 1
        ) lgm ON r."_salesPersonId" IS NULL
        LEFT JOIN drm.users u_lgm ON u_lgm.id = lgm.sales_person_id
        LEFT JOIN LATERAL (
          SELECT g.package_type, g.sales_person_id, g.sales_person_name FROM drm.gm_entries g
           WHERE g.customer_id = r."customerId" AND coalesce(g.is_deleted, false) = false
           ORDER BY g.created_at DESC LIMIT 1
        ) gmx ON true
        LEFT JOIN drm.users u_gmx ON u_gmx.id = gmx.sales_person_id
       ORDER BY r."updatedAt" DESC
    `;

    params.push(pageSize, offset);

    const countQuery = `
      SELECT COUNT(DISTINCT spe.customer_id)::int AS total
      FROM drm.service_pool_entries spe
      JOIN drm.customers c ON c.id = spe.customer_id
      WHERE ${finalWhereSql}
    `;

    const [rowsRes, countRes] = await Promise.all([
      pool.query(query, params),
      pool.query(countQuery, params.slice(0, -2))
    ]);

    return {
      items: rowsRes.rows,
      total: countRes.rows[0]?.total || 0
    };
  }

  // ─── Old-DRM tabs (func.php) on the migrated legacy tables ─────────────
  // Dropout In 1-Year / More Than 1-Year: allUserCustomerServicePoolDropOutInOneYera
  // / ...MoreThanInOneYera — webxl_gmaccount.endData (GM expiry) joined to
  // webxl_servicepool, one row per legacy company (com_id), oldest expiry first.
  // Duplicate Data: allServicePoolDublicates — servicepool companies with more
  // than one row, parent rows only. Old DRM showed these company-wide; the
  // caller passes scopeIds only to narrow them for non-managers.
  private legacyDateSql(field: string) {
    return `CASE WHEN (x.payload->>'${field}') ~ '^\\d{4}-\\d{2}-\\d{2}' AND (x.payload->>'${field}') NOT LIKE '0000%'
                 THEN substr(x.payload->>'${field}', 1, 10)::date END`;
  }

  private legacyDropoutCte(category: "dropout_in_1_year" | "dropout_more_than_1_year") {
    const today = `(now() AT TIME ZONE 'Asia/Karachi')::date`;
    const range = category === "dropout_in_1_year"
      ? `gm.end_date BETWEEN (${today} - interval '1 year')::date AND ${today}`
      : `gm.end_date <= (${today} - interval '1 year')::date`;
    return `
      WITH gm AS (
        SELECT x.payload->>'com_id' AS com_id, x.customer_id, x.sales_person_id,
               ${this.legacyDateSql("startData")} AS start_date,
               ${this.legacyDateSql("endData")} AS end_date
          FROM drm.legacy_gm_accounts x
      ),
      rows AS (
        SELECT DISTINCT ON (sp.payload->>'com_id')
               sp.id, sp.payload->>'com_id' AS com_id,
               coalesce(sp.customer_id, gm.customer_id) AS customer_id,
               gm.sales_person_id, sp.user_id AS service_person_id, sp.ta_user_id,
               gm.start_date, gm.end_date,
               coalesce(CASE WHEN (sp.payload->>'create_date') ~ '^\\d{4}-\\d{2}-\\d{2}' AND (sp.payload->>'create_date') NOT LIKE '0000%'
                        THEN substr(sp.payload->>'create_date', 1, 19)::timestamp END, sp.created_at) AS created_at,
               nullif(regexp_replace(coalesce(sp.payload->>'id',''),'[^0-9]','','g'),'')::bigint AS legacy_sp_id
          FROM gm
          JOIN drm.legacy_servicepool sp ON sp.payload->>'com_id' = gm.com_id
         WHERE ${range}
         ORDER BY sp.payload->>'com_id', gm.end_date DESC, sp.created_at DESC
      )`;
  }

  private legacyDuplicateCte() {
    return `
      WITH dup AS (
        SELECT payload->>'com_id' AS com_id FROM drm.legacy_servicepool
         GROUP BY 1 HAVING count(*) > 1
      ),
      rows AS (
        SELECT sp.id, sp.payload->>'com_id' AS com_id, sp.customer_id,
               NULL::uuid AS sales_person_id, sp.user_id AS service_person_id, sp.ta_user_id,
               NULL::date AS start_date, NULL::date AS end_date,
               coalesce(CASE WHEN (sp.payload->>'create_date') ~ '^\\d{4}-\\d{2}-\\d{2}' AND (sp.payload->>'create_date') NOT LIKE '0000%'
                        THEN substr(sp.payload->>'create_date', 1, 19)::timestamp END, sp.created_at) AS created_at,
               nullif(regexp_replace(coalesce(sp.payload->>'id',''),'[^0-9]','','g'),'')::bigint AS legacy_sp_id
          FROM drm.legacy_servicepool sp
          JOIN dup ON dup.com_id = sp.payload->>'com_id'
         WHERE coalesce(sp.legacy_parent_id, '') IN ('', '0')
      )`;
  }

  private legacyScopeSql(scopeIds: string[] | null, paramIndex: number) {
    return scopeIds && scopeIds.length
      ? ` AND (r.service_person_id::text = ANY($${paramIndex}::text[]) OR r.sales_person_id::text = ANY($${paramIndex}::text[]))`
      : "";
  }

  async listLegacyTab(opts: {
    tab: "dropout_in_1_year" | "dropout_more_than_1_year" | "duplicates";
    search?: string;
    page: number;
    pageSize: number;
    scopeIds: string[] | null;
  }) {
    const cte = opts.tab === "duplicates" ? this.legacyDuplicateCte() : this.legacyDropoutCte(opts.tab);
    const params: any[] = [];
    let where = "TRUE";
    if (opts.search) {
      params.push(`%${opts.search}%`);
      where += ` AND (c.company_name ILIKE $${params.length} OR c.account_name ILIKE $${params.length} OR c.drm_id ILIKE $${params.length})`;
    }
    if (opts.scopeIds && opts.scopeIds.length) {
      params.push(opts.scopeIds);
      where += this.legacyScopeSql(opts.scopeIds, params.length);
    }
    const order = opts.tab === "duplicates"
      ? `r.com_id, r.created_at`
      : `r.end_date ASC, r.legacy_sp_id DESC NULLS LAST`;
    const fromSql = `FROM rows r
      LEFT JOIN drm.customers c ON c.id = r.customer_id
      LEFT JOIN drm.users u_sales ON u_sales.id = r.sales_person_id
      LEFT JOIN drm.users u_service ON u_service.id = r.service_person_id
      LEFT JOIN drm.users u_ta ON u_ta.id = r.ta_user_id
      WHERE ${where}`;

    const countRes = await pool.query(`${cte} SELECT count(*)::int AS total ${fromSql}`, params);
    const dataParams = [...params, opts.pageSize, (opts.page - 1) * opts.pageSize];
    const rowsRes = await pool.query(
      `${cte}
       SELECT r.id,
              r.customer_id AS "customerId",
              c.drm_id AS "drmId",
              coalesce(c.company_name, 'Company #' || r.com_id) AS "companyName",
              NULL AS "serviceCode", NULL AS "subserviceCode",
              coalesce(u_sales.full_name, u_sales.name) AS "salesPersonName",
              coalesce(u_service.full_name, u_service.name) AS "servicePersonName",
              r.service_person_id AS "servicePersonId",
              coalesce(u_ta.full_name, u_ta.name) AS "taPersonName",
              c.account_name AS "accountHolder",
              c.phone AS "contactNo",
              NULL AS "bvDate",
              'legacy' AS status,
              NULL AS "dropoutCategory",
              to_char(r.start_date, 'DD-MM-YYYY') AS "startDate",
              to_char(r.end_date, 'DD-MM-YYYY') AS "expireDate",
              to_char(r.created_at, 'DD-MM-YYYY') AS "createDate",
              r.created_at AS "startedAt",
              r.created_at AS "updatedAt",
              true AS "isLegacy"
         ${fromSql}
        ORDER BY ${order}
        LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
      dataParams,
    );
    return { items: rowsRes.rows, total: Number(countRes.rows[0]?.total ?? 0) };
  }

  async getLegacyTabCounts(scopeIds: string[] | null) {
    const params: any[] = scopeIds && scopeIds.length ? [scopeIds] : [];
    const scope = this.legacyScopeSql(scopeIds, 1);
    const count = async (cte: string) => {
      const r = await pool.query(`${cte} SELECT count(*)::int AS n FROM rows r WHERE TRUE ${scope}`, params);
      return Number(r.rows[0]?.n ?? 0);
    };
    const [dropoutIn1Year, dropoutMoreThan1Year, duplicateData] = await Promise.all([
      count(this.legacyDropoutCte("dropout_in_1_year")),
      count(this.legacyDropoutCte("dropout_more_than_1_year")),
      count(this.legacyDuplicateCte()),
    ]);
    return { dropoutIn1Year, dropoutMoreThan1Year, duplicateData };
  }

  async getSummary(userIds?: string[] | null, includeGmNotInPool?: boolean, legacyScopeIds: string[] | null = null) {
    let whereClause = "";
    const params: any[] = [];
    if (userIds && userIds.length > 0) {
      whereClause = "WHERE (spe.sales_person_id = ANY($1) OR spe.service_person_id = ANY($1))";
      params.push(userIds);
    }
    const query = `
      SELECT
        COUNT(*) FILTER (WHERE spe.status = 'active') AS "allInService",
        COUNT(*) FILTER (WHERE spe.dropout_category = 'dropout_in_1_year') AS "dropoutIn1Year",
        COUNT(*) FILTER (WHERE spe.dropout_category = 'dropout_more_than_1_year') AS "dropoutMoreThan1Year",
        COUNT(*) FILTER (WHERE spe.started_at >= (date_trunc('quarter', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')) AS "currentQ",
        (
          SELECT COUNT(*) FROM (
            SELECT spe2.customer_id FROM drm.service_pool_entries spe2
            JOIN drm.customers c2 ON c2.id = spe2.customer_id AND coalesce(c2.is_deleted, false) = false
            ${userIds && userIds.length > 0 ? "WHERE (spe2.sales_person_id = ANY($1) OR spe2.service_person_id = ANY($1))" : ""}
            GROUP BY spe2.customer_id
            HAVING COUNT(*) > 1
          ) sub
        ) AS "duplicateData"
      FROM drm.service_pool_entries spe
      JOIN drm.customers c ON c.id = spe.customer_id AND coalesce(c.is_deleted, false) = false
      ${whereClause}
    `;
    const res = await pool.query(query, params);
    const row = res.rows[0] || {};
    // Dropout / duplicate tabs use the old-DRM formulas on the legacy tables.
    const legacy = await this.getLegacyTabCounts(legacyScopeIds);
    const summary = {
      allInService: Number(row.allInService || 0),
      dropoutIn1Year: legacy.dropoutIn1Year,
      dropoutMoreThan1Year: legacy.dropoutMoreThan1Year,
      currentQ: Number(row.currentQ || 0),
      duplicateData: legacy.duplicateData,
    };
    if (!includeGmNotInPool) return summary;
    return { ...summary, gmNotInPoolCount: await this.getGmNotInPoolCount() };
  }

  // Approved/Completed GM sales whose company was never pulled into the
  // service pool — mirrors the legacy "GM Account Not In Service Pool" tab
  // (func.php's allGMAccountNotInServicePool()), which exists to surface
  // onboarding gaps so a manager can hand the new account to a Service
  // Executive. gm_entries has no FK to customers; the link is the shared
  // drm_id both rows are synced to at GM-creation time (see
  // resolveOrCreateCanonicalDrmId in gm-pool-routes.ts).
  private gmNotInPoolFromSql = `
    FROM drm.gm_entries g
    JOIN drm.customers c ON c.drm_id = g.drm_id
    LEFT JOIN drm.users u ON u.id = g.sales_person_id
    WHERE coalesce(g.is_deleted, false) = false
      AND lower(g.status::text) IN ('approved', 'completed')
      -- Old DRM flow: a GM reaches the service pool only after BOTH Accounts and
      -- HOD approved it; then the Service Manager assigns a service executive.
      AND lower(coalesce(g.hod_status, '')) = 'approved'
      AND lower(coalesce(g.account_manager_status, '')) = 'approved'
      AND NOT EXISTS (
        SELECT 1 FROM drm.service_pool_entries spe WHERE spe.customer_id = c.id
      )
  `;

  async getGmNotInPoolCount() {
    const res = await pool.query(`SELECT COUNT(*)::int AS count ${this.gmNotInPoolFromSql}`);
    return Number(res.rows[0]?.count || 0);
  }

  async listGmAccountsNotInServicePool() {
    const query = `
      SELECT
        c.id AS "customerId",
        c.drm_id AS "drmId",
        c.company_name AS "companyName",
        c.account_name AS "accountHolder",
        c.phone AS "contactNo",
        u.name AS "salesPersonName",
        g.approved_at AS "startDate",
        g.gm_bv_submitted_at AS "bvDate",
        g.created_at AS "createDate"
      ${this.gmNotInPoolFromSql}
      ORDER BY g.created_at DESC
      LIMIT 1000
    `;
    const res = await pool.query(query);
    return res.rows;
  }

  // Pulls a GM-sourced company into the pool (or re-targets it if a row
  // already slipped in through another path), carrying over the GM's
  // sales_person_id so it renders correctly in the main pool list.
  async assignGmAccountToPool(customerId: string, servicePersonId: string, note: string | undefined, byUserId: string) {
    const gm = await pool.query(
      `SELECT g.sales_person_id AS "salesPersonId"
         FROM drm.gm_entries g
         JOIN drm.customers c ON c.drm_id = g.drm_id
        WHERE c.id = $1 AND coalesce(g.is_deleted, false) = false
        ORDER BY g.created_at DESC
        LIMIT 1`,
      [customerId],
    );
    const salesPersonId = gm.rows[0]?.salesPersonId || null;

    const existing = await pool.query(
      `SELECT id FROM drm.service_pool_entries WHERE customer_id = $1 AND status = 'active' LIMIT 1`,
      [customerId],
    );

    let id: string;
    if ((existing.rowCount ?? 0) > 0) {
      id = existing.rows[0].id;
      await pool.query(
        `UPDATE drm.service_pool_entries
           SET service_person_id = $2, sales_person_id = COALESCE(sales_person_id, $3), updated_at = now()
         WHERE id = $1`,
        [id, servicePersonId, salesPersonId],
      );
    } else {
      const inserted = await pool.query(
        `INSERT INTO drm.service_pool_entries (customer_id, service_person_id, sales_person_id, status, started_at, updated_at)
         VALUES ($1, $2, $3, 'active', now(), now())
         RETURNING id`,
        [customerId, servicePersonId, salesPersonId],
      );
      id = inserted.rows[0].id;
    }

    await this.appendAudit(id, { type: "assign_from_gm_not_in_pool", servicePersonId, note: note || null, by: byUserId });
    return { id };
  }

  async upsertFromFollowup(data: {
    customerId: string;
    salesPersonId: string;
    serviceCode?: string;
    subserviceCode?: string;
  }) {
    const { customerId, salesPersonId, serviceCode, subserviceCode } = data;
    // We only automatically add to service pool if it's an 'active' service being logged
    const query = `
      INSERT INTO drm.service_pool_entries (customer_id, sales_person_id, service_code, subservice_code, status, started_at, updated_at)
      VALUES ($1, $2, $3, $4, 'active', NOW(), NOW())
      ON CONFLICT (customer_id, COALESCE(service_code, ''), COALESCE(subservice_code, '')) 
      WHERE status = 'active'
      DO UPDATE SET updated_at = NOW()
    `;
    await pool.query(query, [customerId, salesPersonId, serviceCode, subserviceCode]);
  }

  private async appendAudit(id: string, event: Record<string, any>) {
    await pool.query(
      `UPDATE drm.service_pool_entries
         SET metadata = jsonb_set(
           COALESCE(metadata, '{}'::jsonb),
           '{audit}',
           COALESCE(metadata->'audit', '[]'::jsonb) || $2::jsonb
         ),
         updated_at = now()
       WHERE id = $1`,
      [id, JSON.stringify([{ ...event, at: new Date().toISOString() }])],
    );
  }

  async assign(id: string, servicePersonId: string, byUserId: string) {
    const res = await pool.query(
      `UPDATE drm.service_pool_entries
         SET service_person_id = $2, updated_at = now()
       WHERE id = $1 RETURNING id`,
      [id, servicePersonId],
    );
    if (res.rowCount === 0) return null;
    await this.appendAudit(id, { type: "assign", servicePersonId, by: byUserId });
    return res.rows[0];
  }

  async transfer(id: string, servicePersonId: string, byUserId: string) {
    const prev = await pool.query(
      `SELECT service_person_id AS "from" FROM drm.service_pool_entries WHERE id = $1`,
      [id],
    );
    if (prev.rowCount === 0) return null;
    await pool.query(
      `UPDATE drm.service_pool_entries
         SET service_person_id = $2, updated_at = now()
       WHERE id = $1`,
      [id, servicePersonId],
    );
    await this.appendAudit(id, {
      type: "transfer",
      from: prev.rows[0]?.from || null,
      to: servicePersonId,
      by: byUserId,
    });
    return { id };
  }

  async recordMessageDraft(id: string, channel: string, message: string, byUserId: string) {
    const exists = await pool.query(`SELECT id FROM drm.service_pool_entries WHERE id = $1`, [id]);
    if (exists.rowCount === 0) return null;
    await this.appendAudit(id, { type: "message_draft", channel, message, by: byUserId });
    return { id, channel, message, draftedBy: byUserId, draftedAt: new Date().toISOString() };
  }
}

export const servicePoolRepository = new ServicePoolRepository();
