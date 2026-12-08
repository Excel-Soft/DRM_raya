// Outgoing mail for Scheduled Jobs. Reads SMTP_* from the environment (backend/.env).
// Without SMTP_HOST/USER/PASS nothing is sent: the caller gets { status: "not_sent" } and logs it.
import nodemailer, { type Transporter } from "nodemailer";
import type { MailAttachment } from "./job-types";

export type MailResult = { status: "sent" | "failed" | "not_sent"; error?: string };

let transporter: Transporter | null = null;

export function smtpConfigured(): boolean {
  return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

function getTransporter(): Transporter {
  if (!transporter) {
    const port = Number(process.env.SMTP_PORT || 587);
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      requireTLS: port === 587,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      pool: true,
      maxConnections: 2,
      rateDelta: 1000,
      rateLimit: 5, // at most 5 mails per second, so the mail server doesn't block us
      connectionTimeout: 20000,
    });
  }
  return transporter;
}

export async function sendMail(msg: { to: string[]; cc?: string[]; bcc?: string[]; subject: string; html: string; attachments?: MailAttachment[] }): Promise<MailResult> {
  if (!smtpConfigured()) return { status: "not_sent", error: "SMTP is not configured (backend .env SMTP_PASS missing)" };
  try {
    await getTransporter().sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: msg.to.join(", "),
      cc: msg.cc?.length ? msg.cc.join(", ") : undefined,
      bcc: msg.bcc?.length ? msg.bcc.join(", ") : undefined,
      subject: msg.subject,
      html: msg.html,
      attachments: msg.attachments?.length
        ? msg.attachments.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType }))
        : undefined,
    });
    return { status: "sent" };
  } catch (e) {
    return { status: "failed", error: String((e as Error)?.message || e).slice(0, 500) };
  }
}

export const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/i;
export function cleanEmails(list: unknown): string[] {
  const arr = Array.isArray(list) ? list : String(list ?? "").split(/[,;\s]+/);
  return Array.from(new Set(arr.map((x) => String(x).trim().toLowerCase()).filter((x) => EMAIL_RE.test(x))));
}
