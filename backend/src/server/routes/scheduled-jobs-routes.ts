// DRM Setting -> Scheduled Jobs (admin / super_admin only).
//   GET    /api/scheduled-jobs/meta              job types, their variables/options, SMTP state
//   GET    /api/scheduled-jobs                   jobs with template name and next run
//   POST   /api/scheduled-jobs                   create (Inactive by default); creates the type's default template if none given
//   PATCH  /api/scheduled-jobs/:id               edit / switch on-off / active-from
//   DELETE /api/scheduled-jobs/:id
//   POST   /api/scheduled-jobs/:id/run           { mode: "dry" | "test" | "now", testTo? }
//   GET    /api/scheduled-jobs/runs              ?jobId=&limit=
//   GET    /api/scheduled-jobs/runs/:runId       run with preview and email log
//   GET    /api/scheduled-jobs/renewal-log       domain/hosting/SSL reminder sent log ?from=&to=&status=&q=
//   GET    /api/scheduled-jobs/invoice-pdf/:id   invoice PDF as attached to emails
//   GET/POST/PATCH/DELETE /api/email-templates   templates (by audience format)
//   POST   /api/email-templates/preview          render subject/body with sample data of a job type
import type { Express, Request, Response } from "express";
import { pool } from "../db";
import { requireRole } from "../middleware/auth.middleware";
import { recordAuditLog } from "../services/activity-service";
import { JOB_TYPES, jobTypeByKey, runJob } from "../scheduler/runner";
import { nextRun, parseCron } from "../scheduler/cron";
import { renderTemplate, validateTemplate } from "../scheduler/template-engine";
import { cleanEmails, smtpConfigured } from "../scheduler/mailer";
import { invoicePdfAttachment } from "../services/invoice-pdf.service";

const ADMIN = requireRole("admin", "super_admin");
const AUDIENCES = ["employee", "management", "customer", "user"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const uid = (req: Request) => ((req.user as any)?.impersonatorId || (req.user as any)?.userId || null) as string | null;
const fail = (res: Response, e: unknown, what: string) => {
  console.error(`[scheduled-jobs] ${what}:`, e);
  res.status(500).json({ error: `Failed to ${what}` });
};
const audit = (req: Request, action: string, entityType: string, entityId: string, before?: unknown, after?: unknown) =>
  recordAuditLog({ actorUserId: uid(req) || undefined, action, module: "Scheduled Jobs", entityType, entityId, before, after, req })
    .catch(() => {});

function cleanRecipients(r: any) {
  return {
    emails: cleanEmails(r?.emails),
    cc: cleanEmails(r?.cc),
    bcc: cleanEmails(r?.bcc),
    userIds: Array.isArray(r?.userIds) ? r.userIds.map(String).filter((x: string) => UUID_RE.test(x)) : [],
  };
}

function cleanOptions(typeKey: string, o: any) {
  const type = jobTypeByKey(typeKey);
  const out: Record<string, any> = {};
  for (const opt of type?.options || []) {
    let v = o?.[opt.key] ?? opt.default;
    if (opt.type === "select" && !opt.choices?.includes(v)) v = opt.default;
    if (opt.type === "number") v = Number(v) || opt.default || 0;
    out[opt.key] = v;
  }
  return out;
}

function checkCron(expr: string): string | null {
  try { parseCron(expr); return null; } catch (e) { return (e as Error).message; }
}

export function registerScheduledJobsRoutes(app: Express) {
  app.get("/api/scheduled-jobs/meta", ADMIN, (_req, res) => {
    res.json({
      smtpConfigured: smtpConfigured(),
      audiences: AUDIENCES,
      jobTypes: JOB_TYPES.map(({ build, sample, ...t }) => t),
    });
  });

  app.get("/api/scheduled-jobs", ADMIN, async (_req, res) => {
    try {
      const { rows } = await pool.query(
        `SELECT j.id, j.job_type, j.name, j.description, j.cron, j.is_active, j.active_from, j.template_id,
                j.recipients, j.options, j.last_run_at, j.last_status, j.created_at, j.updated_at,
                t.name AS template_name, t.audience AS template_audience
           FROM drm.scheduled_jobs j LEFT JOIN drm.email_templates t ON t.id = j.template_id
          ORDER BY j.name`);
      res.json(rows.map((r) => {
        let next: Date | null = null;
        try { next = nextRun(r.cron); } catch { /* invalid cron */ }
        return { ...r, job_label: jobTypeByKey(r.job_type)?.label || r.job_type, next_run: next };
      }));
    } catch (e) { fail(res, e, "load scheduled jobs"); }
  });

  app.post("/api/scheduled-jobs", ADMIN, async (req, res) => {
    try {
      const type = jobTypeByKey(String(req.body?.job_type || ""));
      if (!type) return res.status(400).json({ error: "Choose a job type" });
      if (!type.ready) return res.status(400).json({ error: `"${type.label}" is coming soon: its template is ready, the data part is still being built` });
      const cron = String(req.body?.cron || type.defaultCron).trim();
      const cronErr = checkCron(cron);
      if (cronErr) return res.status(400).json({ error: cronErr });
      let templateId = UUID_RE.test(String(req.body?.template_id || "")) ? String(req.body.template_id) : null;
      if (!templateId) {
        const t = await pool.query<{ id: string }>(
          `INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id`,
          [type.defaultTemplate.name, type.audience, type.key, type.defaultTemplate.subject, type.defaultTemplate.body, uid(req)]);
        templateId = t.rows[0].id;
      }
      const { rows: [job] } = await pool.query(
        `INSERT INTO drm.scheduled_jobs (job_type, name, description, cron, is_active, active_from, template_id, recipients, options, created_by, updated_by)
         VALUES ($1, $2, $3, $4, false, $5, $6, $7, $8, $9, $9) RETURNING *`,
        [type.key, String(req.body?.name || type.defaultName).slice(0, 150), req.body?.description || null, cron,
          req.body?.active_from || null, templateId, JSON.stringify(cleanRecipients(req.body?.recipients)),
          JSON.stringify(cleanOptions(type.key, req.body?.options)), uid(req)]);
      await audit(req, "scheduled_job.create", "scheduled_job", job.id, undefined, job);
      res.status(201).json(job);
    } catch (e) { fail(res, e, "create job"); }
  });

  app.patch("/api/scheduled-jobs/:id", ADMIN, async (req, res) => {
    try {
      if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: "Invalid id" });
      const { rows: [before] } = await pool.query(`SELECT * FROM drm.scheduled_jobs WHERE id = $1`, [req.params.id]);
      if (!before) return res.status(404).json({ error: "Job not found" });
      const b = req.body || {};
      const sets: string[] = [];
      const vals: any[] = [req.params.id];
      const set = (col: string, v: any) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
      if (b.name !== undefined) set("name", String(b.name).slice(0, 150));
      if (b.description !== undefined) set("description", b.description || null);
      if (b.cron !== undefined) {
        const err = checkCron(String(b.cron));
        if (err) return res.status(400).json({ error: err });
        set("cron", String(b.cron).trim());
      }
      if (b.is_active !== undefined) set("is_active", !!b.is_active);
      if (b.active_from !== undefined) set("active_from", b.active_from || null);
      if (b.template_id !== undefined) set("template_id", UUID_RE.test(String(b.template_id)) ? b.template_id : null);
      if (b.recipients !== undefined) set("recipients", JSON.stringify(cleanRecipients(b.recipients)));
      if (b.options !== undefined) set("options", JSON.stringify(cleanOptions(before.job_type, b.options)));
      if (!sets.length) return res.json(before);
      set("updated_by", uid(req));
      const { rows: [after] } = await pool.query(
        `UPDATE drm.scheduled_jobs SET ${sets.join(", ")}, updated_at = now() WHERE id = $1 RETURNING *`, vals);
      const action = b.is_active !== undefined && !!b.is_active !== before.is_active
        ? (b.is_active ? "scheduled_job.activate" : "scheduled_job.deactivate") : "scheduled_job.update";
      await audit(req, action, "scheduled_job", after.id, before, after);
      res.json(after);
    } catch (e) { fail(res, e, "update job"); }
  });

  app.delete("/api/scheduled-jobs/:id", ADMIN, async (req, res) => {
    try {
      if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: "Invalid id" });
      const { rows: [before] } = await pool.query(`DELETE FROM drm.scheduled_jobs WHERE id = $1 RETURNING *`, [req.params.id]);
      if (!before) return res.status(404).json({ error: "Job not found" });
      await audit(req, "scheduled_job.delete", "scheduled_job", before.id, before);
      res.json({ ok: true });
    } catch (e) { fail(res, e, "delete job"); }
  });

  app.post("/api/scheduled-jobs/:id/run", ADMIN, async (req, res) => {
    try {
      if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: "Invalid id" });
      const mode = String(req.body?.mode || "dry");
      if (!["dry", "test", "now"].includes(mode)) return res.status(400).json({ error: "Invalid mode" });
      let testTo: string[] = [];
      if (mode === "test") {
        testTo = cleanEmails(req.body?.testTo);
        if (!testTo.length) {
          const me = await pool.query<{ email: string }>(`SELECT email FROM drm.users WHERE id = $1`, [uid(req)]);
          testTo = cleanEmails([me.rows[0]?.email]);
        }
        if (!testTo.length) return res.status(400).json({ error: "Enter an email address for the test" });
      }
      const result = await runJob(req.params.id, {
        trigger: mode === "dry" ? "dry_run" : mode === "test" ? "test" : "manual", userId: uid(req), testTo,
      });
      if (mode !== "dry") await audit(req, mode === "test" ? "scheduled_job.test_send" : "scheduled_job.run_now", "scheduled_job", req.params.id, undefined, { status: result.status, summary: result.summary });
      res.json(result);
    } catch (e) { fail(res, e, "run job"); }
  });

  app.get("/api/scheduled-jobs/runs", ADMIN, async (req, res) => {
    try {
      const jobId = UUID_RE.test(String(req.query.jobId || "")) ? String(req.query.jobId) : null;
      const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
      const { rows } = await pool.query(
        `SELECT r.id, r.job_id, r.job_type, r.trigger, r.status, r.emails_sent, r.emails_failed, r.summary, r.error,
                r.started_at, r.finished_at, j.name AS job_name,
                coalesce(nullif(trim(u.full_name), ''), u.name) AS triggered_by_name
           FROM drm.scheduled_job_runs r
           LEFT JOIN drm.scheduled_jobs j ON j.id = r.job_id
           LEFT JOIN drm.users u ON u.id = r.triggered_by
          WHERE ($1::uuid IS NULL OR r.job_id = $1)
          ORDER BY r.started_at DESC LIMIT $2`, [jobId, limit]);
      res.json(rows);
    } catch (e) { fail(res, e, "load run history"); }
  });

  app.get("/api/scheduled-jobs/runs/:runId", ADMIN, async (req, res) => {
    try {
      const id = Number(req.params.runId);
      if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid run" });
      const { rows: [run] } = await pool.query(`SELECT * FROM drm.scheduled_job_runs WHERE id = $1`, [id]);
      if (!run) return res.status(404).json({ error: "Run not found" });
      const { rows: emails } = await pool.query(
        `SELECT id, to_email, cc, subject, status, error, attachments, created_at FROM drm.email_send_log WHERE run_id = $1 ORDER BY id`, [id]);
      res.json({ ...run, emails });
    } catch (e) { fail(res, e, "load run"); }
  });

  // Domain / hosting / SSL renewal reminders: one row per product per email
  app.get("/api/scheduled-jobs/renewal-log", ADMIN, async (req, res) => {
    try {
      const isDate = (v: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ""));
      const from = isDate(req.query.from) ? String(req.query.from) : null;
      const to = isDate(req.query.to) ? String(req.query.to) : null;
      const status = ["sent", "failed", "not_sent"].includes(String(req.query.status)) ? String(req.query.status) : null;
      const q = String(req.query.q || "").trim().slice(0, 100) || null;
      const limit = Math.min(Math.max(Number(req.query.limit) || 300, 1), 2000);
      const params = [from, to, status, q];
      const where = `($1::date IS NULL OR (l.sent_at AT TIME ZONE 'Asia/Karachi')::date >= $1::date)
                 AND ($2::date IS NULL OR (l.sent_at AT TIME ZONE 'Asia/Karachi')::date <= $2::date)
                 AND ($3::text IS NULL OR l.status = $3)
                 AND ($4::text IS NULL OR l.domain ILIKE '%' || $4 || '%' OR l.company ILIKE '%' || $4 || '%'
                      OR l.email_to ILIKE '%' || $4 || '%' OR l.invoice_number ILIKE '%' || $4 || '%')`;
      const { rows } = await pool.query(
        `SELECT l.id, l.run_id, l.job_id, j.name AS job_name, l.company_key, l.customer_id, l.company, l.domain,
                l.product_type, to_char(l.end_date, 'YYYY-MM-DD') AS end_date, l.days_before, l.email_to, l.cc,
                l.invoice_id, l.invoice_number, l.status, l.error, l.sent_at
           FROM drm.domain_renewal_reminder_log l
           LEFT JOIN drm.scheduled_jobs j ON j.id::text = l.job_id
          WHERE ${where}
          ORDER BY l.sent_at DESC, l.id DESC LIMIT ${limit}`, params);
      const { rows: [totals] } = await pool.query(
        `SELECT count(*)::int AS products,
                count(DISTINCT (l.run_id, l.company_key))::int AS emails,
                count(*) FILTER (WHERE l.status = 'sent')::int AS sent,
                count(*) FILTER (WHERE l.status = 'failed')::int AS failed,
                count(*) FILTER (WHERE l.status = 'not_sent')::int AS not_sent,
                count(*) FILTER (WHERE l.invoice_id IS NOT NULL)::int AS with_invoice
           FROM drm.domain_renewal_reminder_log l WHERE ${where}`, params);
      res.json({ rows, totals });
    } catch (e) { fail(res, e, "load renewal sent log"); }
  });

  // Invoice PDF as attached to emails (opens in the browser)
  app.get("/api/scheduled-jobs/invoice-pdf/:invoiceId", ADMIN, async (req, res) => {
    try {
      const id = String(req.params.invoiceId || "").slice(0, 64);
      const file = await invoicePdfAttachment(id, String(req.query.prefix || "") === "renewal" ? "Renewal_Proposal_Invoice" : "Invoice");
      if (!file) return res.status(404).json({ error: "Invoice not found" });
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="${file.filename}"`);
      res.setHeader("Cache-Control", "private, no-store");
      res.send(file.content);
    } catch (e) { fail(res, e, "build invoice PDF"); }
  });

  // ─── Templates ────────────────────────────────────────────────
  app.get("/api/email-templates", ADMIN, async (_req, res) => {
    try {
      const { rows } = await pool.query(
        `SELECT t.*, (SELECT count(*)::int FROM drm.scheduled_jobs j WHERE j.template_id = t.id) AS used_by
           FROM drm.email_templates t ORDER BY t.audience, t.name`);
      res.json(rows);
    } catch (e) { fail(res, e, "load templates"); }
  });

  const readTemplate = (b: any) => {
    const audience = AUDIENCES.includes(b?.audience) ? b.audience : null;
    const jobType = b?.job_type && jobTypeByKey(String(b.job_type)) ? String(b.job_type) : null;
    const name = String(b?.name || "").trim().slice(0, 150);
    const subject = String(b?.subject || "").trim().slice(0, 300);
    const body = String(b?.body_html || "");
    if (!name || !audience || !subject || !body.trim()) return { error: "Name, format, subject and body are required" };
    try { validateTemplate(subject); validateTemplate(body); } catch (e) { return { error: `Template error: ${(e as Error).message}` }; }
    return { audience, jobType, name, subject, body, is_active: b?.is_active !== false };
  };

  app.post("/api/email-templates", ADMIN, async (req, res) => {
    try {
      const t = readTemplate(req.body);
      if ("error" in t) return res.status(400).json({ error: t.error });
      const { rows: [row] } = await pool.query(
        `INSERT INTO drm.email_templates (name, audience, job_type, subject, body_html, is_active, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING *`,
        [t.name, t.audience, t.jobType, t.subject, t.body, t.is_active, uid(req)]);
      await audit(req, "email_template.create", "email_template", row.id, undefined, row);
      res.status(201).json(row);
    } catch (e) { fail(res, e, "create template"); }
  });

  app.patch("/api/email-templates/:id", ADMIN, async (req, res) => {
    try {
      if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: "Invalid id" });
      const { rows: [before] } = await pool.query(`SELECT * FROM drm.email_templates WHERE id = $1`, [req.params.id]);
      if (!before) return res.status(404).json({ error: "Template not found" });
      const t = readTemplate({ ...before, ...req.body });
      if ("error" in t) return res.status(400).json({ error: t.error });
      const { rows: [after] } = await pool.query(
        `UPDATE drm.email_templates SET name = $2, audience = $3, job_type = $4, subject = $5, body_html = $6, is_active = $7,
                updated_by = $8, updated_at = now() WHERE id = $1 RETURNING *`,
        [req.params.id, t.name, t.audience, t.jobType, t.subject, t.body, t.is_active, uid(req)]);
      await audit(req, "email_template.update", "email_template", after.id, before, after);
      res.json(after);
    } catch (e) { fail(res, e, "update template"); }
  });

  app.delete("/api/email-templates/:id", ADMIN, async (req, res) => {
    try {
      if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: "Invalid id" });
      const used = await pool.query(`SELECT name FROM drm.scheduled_jobs WHERE template_id = $1`, [req.params.id]);
      if (used.rowCount) return res.status(409).json({ error: `Used by job(s): ${used.rows.map((r) => r.name).join(", ")}. Choose another template there first.` });
      const { rows: [before] } = await pool.query(`DELETE FROM drm.email_templates WHERE id = $1 RETURNING *`, [req.params.id]);
      if (!before) return res.status(404).json({ error: "Template not found" });
      await audit(req, "email_template.delete", "email_template", before.id, before);
      res.json({ ok: true });
    } catch (e) { fail(res, e, "delete template"); }
  });

  app.post("/api/email-templates/preview", ADMIN, (req, res) => {
    try {
      const type = jobTypeByKey(String(req.body?.job_type || ""));
      const data = type ? type.sample(cleanOptions(type.key, req.body?.options)) : {};
      const subject = renderTemplate(String(req.body?.subject || ""), data, { escape: false });
      const body = renderTemplate(String(req.body?.body_html || ""), data);
      res.json({ subject: subject.output, html: body.output, missing: Array.from(new Set([...subject.missing, ...body.missing])) });
    } catch (e) {
      res.status(400).json({ error: `Template error: ${(e as Error).message}` });
    }
  });
}
