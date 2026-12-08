// Replaces old DRM emails/project_delay.php (05:30, D&D) and project_delay_posting.php (05:15, P&P):
// projects of the department due in 1-3 days whose department work is still Pending.
// Old rule: webxl_dep_project_comm rows with an account holder (acc_holder <> '0'); deadline =
// date(create_at) + project_total_time days; days left (deadline - today) between 1 and 3; each
// invoice item (pro_id) whose project (webxl_create_project.project) is a service of the department
// (webxl_quotation_services.dep_id 10 / 9) and whose dep_finish entry is 'Pending'.
// The new app has no screen for this; the old commission rows are still the only place with a
// promised project time. New-app-only projects (not copied from the old DRM) are added when their
// end_date falls 1-3 days ahead and the project is not Completed.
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
        ORDER BY i.id DESC, i.n`,
      [dep.depId, day],
    )).rows;
    const modern = (await c.query(
      `SELECT COALESCE(cu.company_name, inv.company_name, '-') AS company,
              COALESCE(NULLIF(inv.project_name, ''), p.name) AS project,
              to_char(p.end_date AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD') AS deadline
         FROM drm.projects p
         LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
         LEFT JOIN drm.customers cu ON cu.id = COALESCE(p.customer_id, inv.customer_id)
        WHERE coalesce(p.is_deleted, false) = false AND p.status NOT IN ('Completed', 'Cancelled')
          AND ${sqlDepartmentFamilyIn("p.department_type", dep.family)}
          AND p.end_date IS NOT NULL
          AND (p.end_date AT TIME ZONE 'Asia/Karachi')::date - $1::date BETWEEN 1 AND 3
          AND NOT EXISTS (SELECT 1 FROM migration_meta.migration_legacy_ids m
                           WHERE m.modern_table = 'projects' AND m.modern_id = p.id::text)
        ORDER BY p.end_date`,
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
