// Runs Scheduled Jobs: builds data (job type), renders the template, resolves recipients,
// sends mail and records everything in drm.scheduled_job_runs / drm.email_send_log.
// The scheduler checks every 30 s; a job fires once per matching Pakistan-time minute, only when
// it is active and its "active from" time has passed. A Postgres advisory lock stops the same job
// from running twice at once (e.g. a click on "Run now" during a scheduled run).
import { pool } from "../db";
import { cronMatches, parseCron } from "./cron";
import { renderTemplate } from "./template-engine";
import { cleanEmails, sendMail, smtpConfigured } from "./mailer";
import type { JobType, MailAttachment } from "./job-types";
import { salesDailyActivityJob } from "./jobs/sales-daily-activity";
import { OLD_EMAIL_CATALOG } from "./jobs/old-email-catalog";

import { BUILT_JOBS } from "./jobs";

// Built job types first, then the old-DRM email templates whose data part is still to come.
const BUILT: JobType[] = [salesDailyActivityJob, ...BUILT_JOBS];
export const JOB_TYPES: JobType[] = [
  ...BUILT,
  ...OLD_EMAIL_CATALOG.filter((c) => !BUILT.some((b) => b.key === c.key)),
];
export const jobTypeByKey = (key: string) => JOB_TYPES.find((j) => j.key === key);

export type Recipients = { emails?: string[]; userIds?: string[]; cc?: string[]; bcc?: string[] };
export type RunTrigger = "schedule" | "manual" | "dry_run" | "test";

const LOCK_NS = 74311; // advisory lock namespace for scheduled jobs

async function resolveRecipients(r: Recipients): Promise<{ to: string[]; cc: string[]; bcc: string[] }> {
  let fromUsers: string[] = [];
  const ids = (r.userIds || []).filter((x) => /^[0-9a-f-]{36}$/i.test(String(x)));
  if (ids.length) {
    const { rows } = await pool.query<{ email: string }>(
      `SELECT email FROM drm.users WHERE id = ANY($1::uuid[]) AND coalesce(is_active, true) AND coalesce(role_id, '') <> '54'`, [ids]);
    fromUsers = rows.map((x) => x.email);
  }
  return { to: cleanEmails([...(r.emails || []), ...fromUsers]), cc: cleanEmails(r.cc || []), bcc: cleanEmails(r.bcc || []) };
}

export type RunResult = {
  runId: number;
  status: string;
  summary: string;
  sent: number;
  failed: number;
  notSent: number;
  previews: { to: string[]; cc: string[]; subject: string; html: string; missing: string[]; attachments?: string[] }[];
  error?: string;
};

export async function runJob(jobId: string, opts: { trigger: RunTrigger; userId?: string | null; testTo?: string[] }): Promise<RunResult> {
  const { rows: [job] } = await pool.query(
    `SELECT j.*, t.subject AS t_subject, t.body_html AS t_body, t.is_active AS t_active
       FROM drm.scheduled_jobs j LEFT JOIN drm.email_templates t ON t.id = j.template_id WHERE j.id = $1`, [jobId]);
  if (!job) throw new Error("Job not found");
  const type = jobTypeByKey(job.job_type);
  const { rows: [run] } = await pool.query<{ id: number }>(
    `INSERT INTO drm.scheduled_job_runs (job_id, job_type, trigger, triggered_by) VALUES ($1, $2, $3, $4) RETURNING id`,
    [jobId, job.job_type, opts.trigger, opts.userId || null]);
  const result: RunResult = { runId: run.id, status: "success", summary: "", sent: 0, failed: 0, notSent: 0, previews: [] };

  const client = await pool.connect();
  let locked = false;
  try {
    locked = (await client.query(`SELECT pg_try_advisory_lock($1, hashtext($2)) AS ok`, [LOCK_NS, jobId])).rows[0].ok;
    if (!locked) throw new Error("This job is already running. Try again in a minute.");
    if (!type) throw new Error(`Unknown job type "${job.job_type}"`);
    if (!type.ready) throw new Error(`"${type.label}" is not available yet: its template is ready, the data part is still being built`);
    if (!job.template_id || !job.t_subject) throw new Error("No email template selected for this job");

    const built = await type.build({ options: job.options || {}, now: new Date() });
    result.summary = built.summary;
    if (built.skipReason) {
      result.status = "skipped";
      result.summary = `${built.summary} - skipped: ${built.skipReason}`;
    } else {
      const list = await resolveRecipients(job.recipients || {});
      const dry = opts.trigger === "dry_run";
      const test = opts.trigger === "test";
      for (const msg of built.messages) {
        const subject = renderTemplate(job.t_subject, msg.data, { escape: false });
        const body = renderTemplate(job.t_body, msg.data);
        // per-record recipients (employee/customer formats) get the job list as CC
        let to = msg.to?.length ? cleanEmails(msg.to) : list.to;
        let cc = msg.to?.length ? Array.from(new Set([...list.to, ...list.cc])) : list.cc;
        let bcc = list.bcc;
        if (test) { to = cleanEmails(opts.testTo || []); cc = []; bcc = []; }
        const subj = (test ? "[TEST] " : "") + subject.output.replace(/\s+/g, " ").trim();
        if (result.previews.length < 5) {
          result.previews.push({
            to, cc, subject: subj, html: body.output, missing: Array.from(new Set([...subject.missing, ...body.missing])),
            attachments: msg.attachmentNames?.length ? msg.attachmentNames : undefined,
          });
        }
        if (dry) continue;
        const after = async (status: "sent" | "failed" | "not_sent", error?: string) => {
          if (test || !msg.afterSend) return;
          await msg.afterSend({ status, error, runId: run.id, jobId, to, cc })
            .catch((e) => console.warn("[scheduled-jobs] afterSend failed:", (e as Error).message));
        };
        if (!to.length) {
          result.failed++;
          await logMail(run.id, jobId, "(no recipient)", cc, subj, "failed", "No valid recipient email");
          await after("failed", "No valid recipient email");
          continue;
        }
        let files: MailAttachment[] = [];
        if (msg.attachments) {
          try {
            files = await msg.attachments();
          } catch (e) {
            // an attachment problem never blocks the email itself
            console.warn("[scheduled-jobs] attachment failed:", (e as Error).message);
          }
        }
        const attNames = files.map((f) => f.filename).join(", ");
        const res = await sendMail({ to, cc, bcc, subject: subj, html: body.output, attachments: files });
        if (res.status === "sent") result.sent++;
        else if (res.status === "failed") result.failed++;
        else result.notSent++;
        await logMail(run.id, jobId, to.join(", "), cc, subj, res.status, res.error, attNames);
        await after(res.status, res.error);
      }
      if (dry) result.summary = `${built.summary} - dry run, ${built.messages.length} email(s) prepared, nothing sent`;
      else {
        if (result.notSent && !smtpConfigured()) result.error = "SMTP is not configured, emails were not sent";
        result.status = result.failed || result.notSent ? (result.sent ? "partial" : "failed") : "success";
        result.summary = `${built.summary} - ${result.sent} sent${result.failed ? `, ${result.failed} failed` : ""}${result.notSent ? `, ${result.notSent} not sent` : ""}`;
      }
    }
  } catch (e) {
    result.status = "failed";
    result.error = String((e as Error)?.message || e).slice(0, 1000);
  } finally {
    if (locked) await client.query(`SELECT pg_advisory_unlock($1, hashtext($2))`, [LOCK_NS, jobId]).catch(() => {});
    client.release();
  }

  await pool.query(
    `UPDATE drm.scheduled_job_runs SET status = $2, emails_sent = $3, emails_failed = $4, summary = $5, error = $6,
            preview = $7, finished_at = now() WHERE id = $1`,
    [run.id, result.status, result.sent, result.failed + result.notSent, result.summary || null, result.error || null,
      JSON.stringify(result.previews.slice(0, 1).map((p) => ({ ...p, html: p.html.slice(0, 200000) })))]);
  if (opts.trigger !== "dry_run" && opts.trigger !== "test") {
    await pool.query(`UPDATE drm.scheduled_jobs SET last_run_at = now(), last_status = $2 WHERE id = $1`, [jobId, result.status]);
  }
  return result;
}

async function logMail(runId: number, jobId: string, to: string, cc: string[], subject: string, status: string, error?: string, attachments?: string) {
  await pool.query(
    `INSERT INTO drm.email_send_log (run_id, job_id, to_email, cc, subject, status, error, attachments) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [runId, jobId, to.slice(0, 2000), cc.join(", ").slice(0, 2000) || null, subject.slice(0, 500), status, error?.slice(0, 1000) || null, attachments?.slice(0, 1000) || null],
  ).catch((e) => console.warn("[scheduled-jobs] email log failed:", (e as Error).message));
}

// ─── Scheduler loop ─────────────────────────────────────────────
let timer: NodeJS.Timeout | null = null;
let ticking = false;

async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const now = new Date();
    const minute = new Date(Math.floor(now.getTime() / 60000) * 60000);
    const { rows } = await pool.query<{ id: string; cron: string; name: string }>(
      `SELECT id, cron, name FROM drm.scheduled_jobs
        WHERE is_active AND (active_from IS NULL OR active_from <= now())
          AND (last_scheduled_for IS NULL OR last_scheduled_for < $1)`, [minute]);
    for (const j of rows) {
      let due = false;
      try { due = cronMatches(parseCron(j.cron), minute); } catch { continue; }
      if (!due) continue;
      // claim this minute first, so a restart or second process never sends it twice
      const claim = await pool.query(
        `UPDATE drm.scheduled_jobs SET last_scheduled_for = $2 WHERE id = $1 AND (last_scheduled_for IS NULL OR last_scheduled_for < $2)`,
        [j.id, minute]);
      if (!claim.rowCount) continue;
      runJob(j.id, { trigger: "schedule" })
        .then((r) => console.log(`[scheduled-jobs] ${j.name}: ${r.status} - ${r.summary}${r.error ? ` (${r.error})` : ""}`))
        .catch((e) => console.error(`[scheduled-jobs] ${j.name} crashed:`, e));
    }
  } catch (e) {
    console.warn("[scheduled-jobs] tick failed:", (e as Error).message);
  } finally {
    ticking = false;
  }
}

export function startScheduledJobs() {
  if (process.env.SCHEDULED_JOBS_ENABLED === "false") {
    console.log("[scheduled-jobs] disabled by SCHEDULED_JOBS_ENABLED=false");
    return;
  }
  if (timer) return;
  timer = setInterval(() => { void tick(); }, 30_000);
  timer.unref();
  console.log(`[scheduled-jobs] scheduler started (${JOB_TYPES.length} job types, SMTP ${smtpConfigured() ? "configured" : "NOT configured"})`);
}
