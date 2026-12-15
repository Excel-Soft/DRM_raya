// Department "Overall Report" sections from this app's tables, for an old-DRM department id and a
// PKT date range. Used by the Overall Report screen (routes/pms-overall-report-routes.ts) and the
// Daily Project Report email (scheduler/jobs/department-daily-dashboard.ts), next to their
// old-DRM (legacy_archive) sections. Read only; run inside the caller's transaction / timeout.
import type { PoolClient } from "pg";
import { sqlDepartmentForLegacyDep } from "@shared/project-department-variants";
import { pktMidnight } from "../scheduler/cron";

type Row = Record<string, any>;
/** The old DRM was shut down after 8 Dec 2026; this app is the record from the next day (server-local time). */
const OLD_DRM_CLOSED = "2026-12-09 00:00:00";
export type NewAppSections = Record<
  "delay" | "received" | "unApproved" | "approved" | "running" | "qaReceived" | "qaApproved" | "qaReject" | "completed" | "compliant" | "resolved",
  Row[]
>;

// The old DRM was shut down after 8 Dec 2026, so everything since happens in this app. Same
// sections from the new-app tables, for the department's projects (department_type family):
// documents (received = uploaded, approved), tasks (running = created, QA received = sent to QA,
// QA approved / completed = QA / verification reviewed), link rejections (task_files), delay =
// due today (created + service min_day) and not verified, complaints = support tickets whose
// service (subject "Service · Department · …", a service id, or the old complaint) is the department's.
// ::timestamptz first: project_documents / support_tickets keep server-local time without a zone.
const PKT = (col: string) => `to_char((${col})::timestamptz AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI:SS')`;
export async function loadNewAppSections(c: PoolClient, depId: string, start: string, end: string): Promise<NewAppSections> {
  const from = pktMidnight(start);
  const to = new Date(pktMidnight(end).getTime() + 86_400_000);
  const proj = `dp AS MATERIALIZED (
    SELECT p.id, p.created_at,
           COALESCE(NULLIF(btrim(cu.company_name), ''), NULLIF(btrim(inv.company_name), ''), p.name) AS company,
           COALESCE(NULLIF(btrim(p.service_type), ''), NULLIF(btrim(inv.service_type), ''), p.name) AS project
      FROM drm.projects p
      LEFT JOIN drm.product_posting_invoices inv ON inv.id::text = p.invoice_id::text
      LEFT JOIN drm.customers cu ON cu.id = COALESCE(p.customer_id, inv.customer_id)
     WHERE NOT coalesce(p.is_deleted, false) AND ${sqlDepartmentForLegacyDep("p.department_type", depId)})`;
  const q = async (sql: string): Promise<Row[]> => (await c.query(sql, [from, to])).rows;
  const taskEvent = (col: string, extra = "", where = "") => q(
    `WITH ${proj}
     SELECT dp.company, dp.project, ${PKT(`t.${col}`)} AS date ${extra}
       FROM drm.tasks t JOIN dp ON dp.id = t.project_id
      WHERE NOT coalesce(t.is_deleted, false) AND t.${col} >= $1 AND t.${col} < $2 ${where}
      ORDER BY t.${col} DESC`);

  const docs = await q(
    `WITH ${proj},
     d AS (
       SELECT d.project_id, min(d.created_at) FILTER (WHERE d.created_at >= $1 AND d.created_at < $2) AS uploaded_today,
              max(d.updated_at) FILTER (WHERE d.status = 'APPROVED') AS approved_at
         FROM drm.project_documents d WHERE d.project_id IN (SELECT id FROM dp) GROUP BY 1
     )
     SELECT dp.company, dp.project, ${PKT("d.uploaded_today")} AS uploaded, ${PKT("d.approved_at")} AS approved,
            d.approved_at >= $1 AND d.approved_at < $2 AS approved_today
       FROM d JOIN dp ON dp.id = d.project_id
      WHERE d.uploaded_today IS NOT NULL OR (d.approved_at >= $1 AND d.approved_at < $2)
      ORDER BY coalesce(d.approved_at, d.uploaded_today) DESC`);
  const received: Row[] = docs.filter((r) => r.uploaded).map((r) => ({ ...r, date: r.uploaded }));
  const unApproved = received.filter((r: Row) => !r.approved);
  const approved = docs.filter((r) => r.approved_today).map((r) => ({ ...r, date: r.approved }));

  // old tasks moved into this app were counted as running on their old assign date already
  const running = await taskEvent("created_at", "", "AND NOT EXISTS (SELECT 1 FROM drm.legacy_task_reviews r WHERE r.task_id = t.id)");
  const qaReceived = await taskEvent("sent_to_qa_at");
  const qaApproved = await taskEvent("qa_reviewed_at");
  const completed = await taskEvent("verification_reviewed_at", `, ${PKT("t.qa_reviewed_at")} AS qa_date`);
  const qaReject = await q(
    `WITH ${proj}
     SELECT DISTINCT ON (f.task_id) dp.company, dp.project, ${PKT("f.qa_reviewed_at")} AS date
       FROM drm.task_files f JOIN drm.tasks t ON t.id = f.task_id JOIN dp ON dp.id = t.project_id
      WHERE f.qa_status = 'rejected' AND f.qa_reviewed_at >= $1 AND f.qa_reviewed_at < $2
      ORDER BY f.task_id, f.qa_reviewed_at DESC`);

  // Due today and not verified; projects moved over from the old DRM are in its delay list already.
  const delay = (await c.query(
    `WITH ${proj},
     svc AS (SELECT DISTINCT ON (lower(btrim(name))) lower(btrim(name)) AS name, nullif(btrim(min_day), '')::int AS min_day
               FROM legacy_archive.webxl_quotation_services ORDER BY lower(btrim(name)), _legacy_pk)
     SELECT dp.company, dp.project, to_char(due, 'YYYY-MM-DD') AS date FROM (
       SELECT dp.*, ((dp.created_at AT TIME ZONE 'Asia/Karachi')::date + coalesce(svc.min_day, 0)) AS due
         FROM dp LEFT JOIN svc ON svc.name = lower(dp.project)
        WHERE NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids m
                           WHERE m.entity_type = 'create_project_row' AND m.legacy_table = 'webxl_create_project'
                             AND m.modern_id = dp.id::text)
          AND NOT EXISTS (SELECT 1 FROM drm.tasks t WHERE t.project_id = dp.id AND t.verification_reviewed_at IS NOT NULL)
     ) dp WHERE due >= $1::date AND due <= $2::date ORDER BY due DESC`, [start, end])).rows;

  const complaints = (where: string, dateCol: string) => c.query(
    `WITH svc AS (SELECT DISTINCT _legacy_pk AS id, lower(btrim(name)) AS name FROM legacy_archive.webxl_quotation_services
                   WHERE btrim(coalesce(dep_id, '')) = $3),
     lc AS (SELECT DISTINCT ON (ticket_no) ticket_no, btrim(service) AS service, btrim(coalesce(dep_status, '')) AS dep_status
              FROM legacy_archive.webxl_complaints
             WHERE ticket_no IS NOT NULL ORDER BY ticket_no, _legacy_pk)
     SELECT DISTINCT ON (coalesce(t.external_reference, t.id::text)) COALESCE(NULLIF(btrim(cu.company_name), ''), '-') AS company, btrim(coalesce(t.priority::text, '')) AS priority,
            ${PKT(dateCol)} AS date
       FROM drm.support_tickets t
       LEFT JOIN drm.customers cu ON cu.id = t.customer_id
       LEFT JOIN lc ON lc.ticket_no = t.external_reference
      WHERE NOT coalesce(t.is_deleted, false) AND ${dateCol} >= $1 AND ${dateCol} < $2 ${where}
        AND (lc.service IN (SELECT id FROM svc) OR btrim(t.subject) IN (SELECT id FROM svc)
             OR lower(btrim(split_part(t.subject, ' · ', 1))) IN (SELECT name FROM svc))
      ORDER BY coalesce(t.external_reference, t.id::text), ${dateCol} DESC`, [from, to, depId])
    .then((r) => (r.rows as Row[]).sort((x, y) => String(y.date).localeCompare(String(x.date))));
  // Old complaints copied into support_tickets are in the old sections already; only their
  // resolution here (not resolved in the old DRM) is new.
  const compliant = await complaints("AND lc.ticket_no IS NULL", "t.created_at");
  // (until the shutdown the old DRM was the record; updates then were the Old Data Import's).
  const resolved = await complaints(
    `AND t.status::text = 'Resolved' AND (lc.ticket_no IS NULL OR (coalesce(lc.dep_status, '') <> 'Resolved' AND t.updated_at >= '${OLD_DRM_CLOSED}'))`,
    // updated_at is written by the app (drizzle, new Date()) in UTC; created_at by now() in server time
    "(t.updated_at AT TIME ZONE 'UTC')");

  return { delay, received, unApproved, approved, running, qaReceived, qaApproved, qaReject, completed, compliant, resolved };
}
