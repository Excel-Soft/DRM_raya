// Replaces old DRM emails/project_delay.php (05:30, D&D) and project_delay_posting.php (05:15, P&P):
// projects of the department due in 1-3 days whose department work is still Pending.
// Old rule: webxl_dep_project_comm rows with an account holder (acc_holder <> '0'); deadline =
// date(create_at) + project_total_time days; days left (deadline - today) between 1 and 3; each
// invoice item (pro_id) whose project (webxl_create_project.project) is a service of the department
// (webxl_quotation_services.dep_id 10 / 9) and whose dep_finish entry is 'Pending'.
// The old commission rows (final as of 8 Dec 2026, when the old DRM was shut down) leave out items
// whose department work was finished in this app since. New-app-only projects (not copied from the
// old DRM) are added with deadline = created + service min_day, while no task has finished.
import { sqlDepartmentFamilyIn } from "@shared/project-department-variants";
import { catalogJob } from "./old-email-catalog";
import { fmtDayMon, fmtDmy, pickDepartment, pktDay, readOnly } from "./pms-email-shared";

export const projectDelayNoticeJob = catalogJob("project_delay_notice", async ({ options, now }) => {
  const dep = pickDepartment(options.department);
  const { day } = pktDay(now);
  const projects = await readOnly(async (c) => {
    const legacy = (await c.query(
      `WITH dep_svc AS MATERIALIZED (
         SELECT DISTINCT btrim(name) AS name FROM legacy_archive.webxl_quotation_services WHERE btrim(coalesce(dep_id, '')) = $1
       ),
       comm AS (
         SELECT nullif(btrim(id), '')::bigint AS id, btrim(cname) AS cname, items, dep_finish,
                left(btrim(create_at), 10)::date + nullif(regexp_replace(coalesce(project_total_time, ''), '[^0-9]', '', 'g'), '')::int AS deadline
           FROM legacy_archive.webxl_dep_project_comm
          WHERE btrim(coalesce(acc_holder, '')) NOT IN ('0', '') AND btrim(create_at) ~ '^\\d{4}-\\d{2}-\\d{2}'
       ),
       due AS (SELECT * FROM comm WHERE deadline - $2::date BETWEEN 1 AND 3),
       items AS (
         SELECT d.id, d.cname, d.deadline, d.dep_finish, substring(o[1] from '"pro_id"\\s*:\\s*"?([0-9]+)') AS pro_id, o.n
           FROM due d CROSS JOIN LATERAL regexp_matches(coalesce(d.items, ''), '\\{[^{}]*\\}', 'g') WITH ORDINALITY AS o(o, n)
       )
       SELECT i.cname AS company, btrim(cp.project) AS project, i.deadline::text AS deadline
         FROM items i
         JOIN legacy_archive.webxl_create_project cp
           ON cp._source_table = 'webxl_create_project' AND cp._legacy_pk = i.pro_id
         JOIN dep_svc sv ON sv.name = btrim(cp.project)
        WHERE (SELECT substring(f[1] from '"dep_finish_status"\\s*:\\s*"([^"]*)"')
                 FROM regexp_matches(coalesce(i.dep_finish, ''), '\\{[^{}]*\\}', 'g') AS f
                WHERE substring(f[1] from '"pro_id"\\s*:\\s*"?([0-9]+)') = i.pro_id
                LIMIT 1) = 'Pending'
          -- the old DRM was shut down after 8 Dec 2026: department work finished here since then
          AND NOT EXISTS (
            SELECT 1 FROM migration_meta.migration_legacy_ids m
             WHERE m.entity_type = 'create_project_row' AND m.legacy_table = 'webxl_create_project'
               AND m.legacy_id = i.pro_id
               AND EXISTS (SELECT 1 FROM drm.tasks t WHERE t.project_id = m.modern_id::uuid AND NOT coalesce(t.is_deleted, false)
                         AND (t.status::text IN ('READY_FOR_QA', 'Completed') OR t.qa_reviewed_at IS NOT NULL
                              OR t.verification_reviewed_at IS NOT NULL)))
        ORDER BY i.id DESC, i.n`,
      [dep.depId, day],
    )).rows;
    // New-app projects: nothing records a promised project time here (end_date is never set), so the
    // deadline is the one the delay reports use: created date + the service's min_day (old quotation
    // services, by name). Pending = no task of the project has finished its department work yet.
    const modern = (await c.query(
      `WITH svc AS (
         SELECT DISTINCT ON (lower(btrim(name))) lower(btrim(name)) AS name, nullif(btrim(min_day), '')::int AS min_day
           FROM legacy_archive.webxl_quotation_services ORDER BY lower(btrim(name)), _legacy_pk
       )
       SELECT company, project, deadline::text AS deadline FROM (
         SELECT COALESCE(NULLIF(btrim(cu.company_name), ''), NULLIF(btrim(inv.company_name), ''), '-') AS company,
                COALESCE(NULLIF(btrim(p.service_type), ''), NULLIF(btrim(inv.service_type), ''), p.name) AS project,
                (p.created_at AT TIME ZONE 'Asia/Karachi')::date + coalesce(svc.min_day, 0) AS deadline
           FROM drm.projects p
           LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
           LEFT JOIN drm.customers cu ON cu.id = COALESCE(p.customer_id, inv.customer_id)
           LEFT JOIN svc ON svc.name = lower(COALESCE(NULLIF(btrim(p.service_type), ''), NULLIF(btrim(inv.service_type), ''), p.name))
          WHERE coalesce(p.is_deleted, false) = false AND coalesce(p.status, '') NOT IN ('Completed', 'Cancelled')
            AND ${sqlDepartmentFamilyIn("p.department_type", dep.family)}
            AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids m
                             WHERE m.modern_table = 'projects' AND m.modern_id = p.id::text)
            AND NOT EXISTS (SELECT 1 FROM drm.tasks t WHERE t.project_id = p.id AND NOT coalesce(t.is_deleted, false)
                         AND (t.status::text IN ('READY_FOR_QA', 'Completed') OR t.qa_reviewed_at IS NOT NULL
                              OR t.verification_reviewed_at IS NOT NULL))
       ) x
       WHERE deadline - $1::date BETWEEN 1 AND 3
       ORDER BY deadline, company`,
      [day],
    )).rows;
    return [...legacy, ...modern].map((r: any) => ({
      company: r.company || "-", project: r.project || "-", deadline: fmtDmy(r.deadline),
    }));
  });

  const data = { report: { date: fmtDayMon(day) }, department: { name: dep.short }, projects };
  // Sent every day like the old cron, even with an empty list.
  return { messages: [{ data }], summary: `${dep.short}: ${projects.length} pending projects due in 1-3 days` };
});
