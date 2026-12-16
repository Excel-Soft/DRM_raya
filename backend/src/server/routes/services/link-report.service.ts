import { db, pool } from "../../db";
import {
  linkReports,
  linkReportCommissionVerifications,
  productPostingEvidenceLinks,
  users,
  targetSystemUserTargets,
  notifications,
} from "@shared/schema";
import { eq, and, inArray } from "drizzle-orm";

/**
 * Real implementation of the Link Report (legacy's linkreport.php + func.php's
 * user_id_links_view handler). Replaces a stub that resolved `undefined` and
 * crashed every request with a 500 — the route layer (team-report-link-report-routes.ts)
 * and frontend were already complete, just calling into nothing.
 *
 * Legacy sourced this from webxl_task_links (one row per link posted against a
 * task). linkReports looked like the obvious modern equivalent (same shape,
 * already Drizzle-declared with a full commission-verification table beside
 * it) but turned out to be entirely unused by the live app — 0 rows, nothing
 * writes to it. Live Product Posting executives submit links via
 * POST /api/tasks/:id/files (drm.task_files — description holds the URL,
 * file_url empty), matching legacy webxl_task_links. We union that with
 * product_posting_evidence_links and link_reports when present.
 * linkReportCommissionVerifications is still used as-is for verification
 * tracking — it just stores opaque link ids in a jsonb array, so it doesn't
 * care which table those ids came from.
 */

/**
 * drm.task_files is not present in every database (it is missing on the
 * legacy-stage DB, which made every Link Report call 500). Only touch it —
 * including the additive ALTERs — when the table exists.
 */
async function taskFilesTableExists(): Promise<boolean> {
  const { rows } = await pool.query(`SELECT to_regclass('drm.task_files') IS NOT NULL AS ok`);
  return rows[0]?.ok === true;
}

// Once per server process: ALTER TABLE takes an exclusive lock on drm.task_files even when the
// columns exist, and per-request it froze all task_files reads behind long reports.
let verifyColumnsReady: Promise<void> | null = null;
async function ensureTaskFileVerifyColumns() {
  if (!verifyColumnsReady) {
    verifyColumnsReady = (async () => {
      const { rows } = await pool.query(
        `select count(*)::int as n from information_schema.columns
          where table_schema = 'drm' and table_name = 'task_files'
            and column_name in ('verify_status','verify_note','verified_by_user_id','verified_at')`);
      if (Number(rows[0]?.n) === 4) return;
      await pool.query(`ALTER TABLE drm.task_files ADD COLUMN IF NOT EXISTS verify_status text`);
      await pool.query(`ALTER TABLE drm.task_files ADD COLUMN IF NOT EXISTS verify_note text`);
      await pool.query(`ALTER TABLE drm.task_files ADD COLUMN IF NOT EXISTS verified_by_user_id uuid REFERENCES drm.users(id)`);
      await pool.query(`ALTER TABLE drm.task_files ADD COLUMN IF NOT EXISTS verified_at timestamptz`);
    })().catch((e) => { verifyColumnsReady = null; throw e; });
  }
  return verifyColumnsReady;
}

export interface LinkReportUser {
  id: string;
  name: string;
  fullName?: string | null;
  email?: string;
}

export async function listUsersForReport(allowed: string[] | null): Promise<LinkReportUser[]> {
  const rows = await db
    .select({ id: users.id, fullName: users.fullName, username: users.username, email: users.email })
    .from(users)
    .where(allowed ? inArray(users.id, allowed) : undefined);
  return rows
    .map((u) => ({ id: u.id, name: u.fullName || u.username, fullName: u.fullName, email: u.email }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export interface LinkReportRow {
  id: string;
  displayId: string;
  company: string;
  links: string;
  date: string | null;
  sourceModule: string;
  sourceRecordId: string | null;
  verifyStatus: string;
  verifyNote: string | null;
}

export async function listLinkReport(userId: string, startDate: string, endDate: string): Promise<LinkReportRow[]> {
  const hasTaskFiles = await taskFilesTableExists();
  if (hasTaskFiles) await ensureTaskFileVerifyColumns();

  const taskFilesBranch = !hasTaskFiles ? "" : `
      SELECT
        'taskfile:' || f.id::text AS id,
        NULL::text AS display_id,
        COALESCE(c.company_name, '-') AS company,
        btrim(f.description) AS links,
        f.created_at AS link_date,
        'task_file' AS source_module,
        f.task_id::text AS source_record_id,
        CASE
          WHEN lower(coalesce(f.verify_status, '')) IN ('verified', 'yes') THEN 'Verified'
          WHEN lower(coalesce(f.verify_status, '')) IN ('rejected', 'reject') THEN 'Rejected'
          WHEN lower(coalesce(f.qa_status, '')) IN ('approved', '1', 'yes') THEN 'Verified'
          WHEN lower(coalesce(f.qa_status, '')) IN ('rejected', '0', 'reject') THEN 'Rejected'
          ELSE 'Pending'
        END AS verify_status,
        coalesce(f.verify_note, f.qa_comment) AS verify_note
      FROM drm.task_files f
      JOIN drm.tasks t ON t.id = f.task_id
      LEFT JOIN drm.projects p ON p.id = t.project_id
      LEFT JOIN drm.customers c ON c.id = p.customer_id
      WHERE f.uploaded_by_user_id::text = $1
        AND f.created_at::date >= $2::date
        AND f.created_at::date <= $3::date
        AND (f.file_url IS NULL OR btrim(f.file_url) = '')
        AND f.description IS NOT NULL AND btrim(f.description) <> ''
        -- Links posted on test tasks are marked verify_status = 'testing' and are not real work.
        AND lower(coalesce(f.verify_status, '')) <> 'testing'

      UNION ALL
  `;

  const { rows } = await pool.query(
    `
    WITH combined AS (
      ${taskFilesBranch}
      SELECT
        'evidence:' || el.id::text AS id,
        el.display_id::text AS display_id,
        COALESCE(c.company_name, '-') AS company,
        el.url AS links,
        el.created_at AS link_date,
        'product_posting' AS source_module,
        el.task_id::text AS source_record_id,
        el.verify_status AS verify_status,
        el.verify_note AS verify_note
      FROM drm.product_posting_evidence_links el
      LEFT JOIN drm.projects p ON p.id = el.project_id
      LEFT JOIN drm.customers c ON c.id = p.customer_id
      WHERE el.created_by_user_id::text = $1
        AND el.created_at::date >= $2::date
        AND el.created_at::date <= $3::date

      UNION ALL

      SELECT
        'linkreport:' || lr.id::text,
        lr.display_id::text,
        COALESCE(NULLIF(NULLIF(btrim(lr.company_name), ''), '-'), lc.company_name, '-'),
        lr.link_url,
        lr.submitted_at,
        lr.source_module,
        lr.source_record_id::text,
        -- Migrated legacy links (webxl_task_links) keep their verdict in legacy_metadata.
        CASE lower(coalesce(lr.legacy_metadata->>'verify', ''))
          WHEN 'yes' THEN 'Verified'
          WHEN 'verified' THEN 'Verified'
          WHEN 'reject' THEN 'Rejected'
          WHEN 'rejected' THEN 'Rejected'
          ELSE 'Pending'
        END,
        NULLIF(btrim(lr.legacy_metadata->>'note'), '')
      FROM drm.link_reports lr
      -- Legacy project (pro_id) -> modern project -> customer, for the Company column.
      LEFT JOIN LATERAL (
        SELECT c.company_name
        FROM migration_meta.migration_legacy_ids m
        JOIN drm.projects p ON p.id = m.modern_id::uuid
        JOIN drm.customers c ON c.id = p.customer_id
        WHERE lr.legacy_metadata ? 'legacy_pro_id'
          AND m.entity_type = 'create_project_row'
          AND m.legacy_table = 'webxl_create_project'
          AND m.legacy_id = lr.legacy_metadata->>'legacy_pro_id'
        LIMIT 1
      ) lc ON true
      WHERE lr.submitted_by_user_id::text = $1
        AND lr.deleted_at IS NULL
        AND lr.submitted_at::date >= $2::date
        AND lr.submitted_at::date <= $3::date
    )
    ,
    -- Old DRM is still live: an executive often posts the same link in old DRM (synced into
    -- link_reports) and in the new task (task_files / evidence links). That is one link, not a
    -- duplicate, so new-system rows whose URL this user already has in link_reports are skipped.
    legacy_urls AS MATERIALIZED (
      SELECT DISTINCT lower(btrim(lr.link_url)) AS u
      FROM drm.link_reports lr
      WHERE lr.submitted_by_user_id = $1::uuid
        AND lr.deleted_at IS NULL
        AND lr.link_url IS NOT NULL
    )
    -- LEFT JOIN (hash anti-join) instead of a correlated NOT EXISTS: the per-row probe
    -- over ~40k legacy URLs took ~40s for busy posters and the page never loaded.
    SELECT cb.* FROM combined cb
    LEFT JOIN legacy_urls lu ON lu.u = lower(btrim(cb.links))
    WHERE cb.id LIKE 'linkreport:%'
       OR lu.u IS NULL
    ORDER BY link_date ASC
    `,
    [userId, startDate, endDate],
  );

  return rows.map((r: any, idx: number) => ({
    id: r.id,
    displayId: r.display_id ? String(r.display_id) : String(idx + 1),
    company: r.company ?? "-",
    links: r.links,
    date: r.link_date ? new Date(r.link_date).toISOString() : null,
    sourceModule: r.source_module,
    sourceRecordId: r.source_record_id,
    verifyStatus: r.verify_status || "Pending",
    verifyNote: r.verify_note ?? null,
  }));
}

export interface LinkReportSummary {
  totalLinks: number;
  totalDuplicates: number;
  actualLinks: number;
  reward: number;
}

/**
 * Legacy's exact formula from func.php: totalDuplicates counts DISTINCT link
 * URLs that occur more than once (not the number of extra rows) — e.g. a URL
 * repeated 3 times counts as 1 duplicate, not 2. actualLinks = totalLinks -
 * totalDuplicates, clamped to 0. Reproduced as-is rather than "fixed" since
 * the ask was specifically to match func.php's own calculation.
 */
function countDistinctDuplicatedUrls(urls: string[]): number {
  const counts = new Map<string, number>();
  for (const u of urls) {
    const key = u.trim().toLowerCase();
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let distinctDuplicated = 0;
  for (const c of Array.from(counts.values())) {
    if (c > 1) distinctDuplicated++;
  }
  return distinctDuplicated;
}

/**
 * Tiered reward lookup — legacy's SalaryMakeFunPPppComm2(), minus the ~15
 * hardcoded special-case users by old numeric id (no reliable mapping to
 * modern accounts, so not reproduced). Finds the user's currently-active
 * "PP Link" category assignment whose [price, maxPrice] range contains
 * actualLinks, returning that assignment's reward; 0 if none matches.
 */
export async function getPpLinkReward(userId: string, actualLinks: number): Promise<number> {
  const rows = await db
    .select()
    .from(targetSystemUserTargets)
    .where(and(eq(targetSystemUserTargets.userId, userId), eq(targetSystemUserTargets.category, "PP Link")));

  const today = new Date();
  const candidates = rows
    .filter((r) => {
      const afterStart = !r.startDate || new Date(r.startDate) <= today;
      const beforeEnd = !r.endDate || new Date(r.endDate) >= today;
      return afterStart && beforeEnd;
    })
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  for (const r of candidates) {
    const price = Number(r.price);
    const maxPrice = Number(r.maxPrice);
    if (actualLinks >= price && actualLinks <= maxPrice) {
      return Number(r.reward);
    }
  }
  return 0;
}

export async function getLinkReportSummary(userId: string, startDate: string, endDate: string): Promise<LinkReportSummary> {
  const rows = await listLinkReport(userId, startDate, endDate);
  const totalLinks = rows.length;
  const totalDuplicates = countDistinctDuplicatedUrls(rows.map((r) => r.links));
  const actualLinks = Math.max(0, totalLinks - totalDuplicates);
  const reward = await getPpLinkReward(userId, actualLinks);
  return { totalLinks, totalDuplicates, actualLinks, reward };
}

/** Per-link reviewer verdict — legacy's per-row Verify/Reject on webxl_task_links. */
export async function verifyLink(params: {
  linkId: string;
  status: "Verified" | "Rejected";
  verifiedByUserId: string;
  note?: string;
}) {
  const rawId = params.linkId;
  const taskFileId = rawId.startsWith("taskfile:") ? rawId.slice("taskfile:".length) : null;
  const evidenceId = rawId.startsWith("evidence:") ? rawId.slice("evidence:".length) : null;
  const legacyEvidenceId = !taskFileId && !evidenceId && !rawId.startsWith("linkreport:") ? rawId : null;

  const linkReportId = rawId.startsWith("linkreport:") ? rawId.slice("linkreport:".length) : null;
  if (linkReportId) {
    // Migrated legacy links: store the verdict in the same legacy_metadata keys
    // (verify Yes/Reject, note, verify_date) the old webxl_task_links row used.
    const { rows } = await pool.query(
      `UPDATE drm.link_reports
          SET legacy_metadata = coalesce(legacy_metadata, '{}'::jsonb) || jsonb_build_object(
                'verify', $1::text, 'note', $2::text, 'verify_date', to_char(now(), 'YYYY-MM-DD'),
                'verified_by_user_id', $3::text),
              updated_at = now()
        WHERE id::text = $4 AND deleted_at IS NULL
        RETURNING id`,
      [params.status === "Verified" ? "Yes" : "Reject", params.note ?? null, params.verifiedByUserId, linkReportId],
    );
    if (!rows[0]) {
      const err: any = new Error("Link not found.");
      err.statusCode = 404;
      throw err;
    }
    return { id: rawId, verifyStatus: params.status, verifyNote: params.note ?? null };
  }

  if (taskFileId) {
    if (!(await taskFilesTableExists())) {
      const err: any = new Error("Link not found.");
      err.statusCode = 404;
      throw err;
    }
    await ensureTaskFileVerifyColumns();
    const { rows } = await pool.query(
      `UPDATE drm.task_files
          SET verify_status = $1, verify_note = $2, verified_by_user_id = $3, verified_at = NOW()
        WHERE id = $4
        RETURNING id, verify_status as "verifyStatus", verify_note as "verifyNote"`,
      [params.status, params.note ?? null, params.verifiedByUserId, taskFileId],
    );
    if (!rows[0]) {
      const err: any = new Error("Link not found.");
      err.statusCode = 404;
      throw err;
    }
    return rows[0];
  }

  const evidenceUuid = evidenceId || legacyEvidenceId;
  if (!evidenceUuid) {
    const err: any = new Error("Link not found.");
    err.statusCode = 404;
    throw err;
  }

  const [updated] = await db
    .update(productPostingEvidenceLinks)
    .set({
      verifyStatus: params.status,
      verifyNote: params.note ?? null,
      verifiedByUserId: params.verifiedByUserId,
      verifiedAt: new Date(),
    })
    .where(eq(productPostingEvidenceLinks.id, evidenceUuid))
    .returning();
  if (!updated) {
    const err: any = new Error("Link not found.");
    err.statusCode = 404;
    throw err;
  }
  return updated;
}

export async function getVerification(userId: string, startDate: string, endDate: string) {
  const [row] = await db
    .select()
    .from(linkReportCommissionVerifications)
    .where(
      and(
        eq(linkReportCommissionVerifications.userId, userId),
        eq(linkReportCommissionVerifications.startDate, startDate),
        eq(linkReportCommissionVerifications.endDate, endDate),
      ),
    );
  return row ?? null;
}

/**
 * Creates the commission request — the manager/admin action. Recomputes
 * totalLinks/reward server-side (never trusts a client-supplied count for a
 * financial figure); status starts "Pending" until the link-submitter
 * themselves confirms via confirmCommission. A real notification is created
 * for them at the same time, matching the same two-step pattern already used
 * for GM/BV commission verification.
 */
export async function verifyCommission(params: {
  userId: string;
  verifiedByUserId: string;
  startDate: string;
  endDate: string;
}) {
  const existing = await getVerification(params.userId, params.startDate, params.endDate);
  if (existing) {
    const err: any = new Error("Commission already verified for this period.");
    err.statusCode = 400;
    throw err;
  }

  const rows = await listLinkReport(params.userId, params.startDate, params.endDate);
  if (rows.length === 0) {
    const err: any = new Error("No links found for this user in this date range.");
    err.statusCode = 400;
    throw err;
  }
  const summary = await getLinkReportSummary(params.userId, params.startDate, params.endDate);

  const [created] = await db
    .insert(linkReportCommissionVerifications)
    .values({
      userId: params.userId,
      verifiedByUserId: params.verifiedByUserId,
      startDate: params.startDate,
      endDate: params.endDate,
      linkReportIds: rows.map((r) => r.id),
      totalLinks: summary.actualLinks,
      reward: String(summary.reward),
      status: "Pending",
    })
    .returning();

  await db.insert(notifications).values({
    userId: params.userId,
    message: `Your Product Posting link commission for ${params.startDate} to ${params.endDate} has been calculated (${summary.actualLinks} links, reward ${summary.reward}). Please confirm it.`,
    type: "INFO",
    readStatus: "UNREAD",
    targetUrl: "/posting-data/link-report",
    module: "link-report-commission",
    entityType: "LinkReportCommissionVerification",
    entityId: created.id,
  });

  return created;
}

/** Only the record's own userId may confirm — the link-submitter accepting their own commission. */
export async function confirmCommission(verificationId: string, userId: string) {
  const [existing] = await db
    .select()
    .from(linkReportCommissionVerifications)
    .where(eq(linkReportCommissionVerifications.id, verificationId));
  if (!existing) {
    const err: any = new Error("Verification record not found.");
    err.statusCode = 404;
    throw err;
  }
  if (existing.userId !== userId) {
    const err: any = new Error("You can only confirm your own commission.");
    err.statusCode = 403;
    throw err;
  }
  if (existing.status === "Verified") {
    return existing;
  }
  const [updated] = await db
    .update(linkReportCommissionVerifications)
    .set({ status: "Verified", confirmedAt: new Date(), updatedAt: new Date() })
    .where(eq(linkReportCommissionVerifications.id, verificationId))
    .returning();
  return updated;
}

export async function createLinkReport(params: {
  submittedByUserId: string;
  companyName: string;
  linkUrl: string;
  companyId: string | null;
}) {
  const [created] = await db
    .insert(linkReports)
    .values({
      submittedByUserId: params.submittedByUserId,
      companyName: params.companyName,
      linkUrl: params.linkUrl,
      companyId: params.companyId,
      sourceModule: "manual",
    })
    .returning();
  return created;
}
