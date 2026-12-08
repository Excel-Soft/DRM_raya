// Job types are written in code: each one knows how to collect its own data and which
// variables its email template can use. Admins pick a job type, schedule, template and
// recipients on DRM Setting -> Scheduled Jobs; they never write SQL.
export type Audience = "employee" | "management" | "customer" | "user";

export type JobVariable = { name: string; description: string };

export type JobContext = {
  /** the job's saved options (e.g. { branch: "Sialkot" }) */
  options: Record<string, any>;
  now: Date;
};

export type MailAttachment = { filename: string; content: Buffer; contentType?: string };

/** One email to send. `to` empty = send to the job's recipient list (management/user formats). */
export type JobMessage = {
  to?: string[];
  name?: string;
  data: Record<string, any>;
  /** file names shown in previews / logs (dry runs too) */
  attachmentNames?: string[];
  /** builds the files only when the email is really sent (manual / scheduled / test, never dry run) */
  attachments?: () => Promise<MailAttachment[]>;
  /** called after a real send attempt (manual / scheduled runs only, not test or dry run) */
  afterSend?: (r: { status: "sent" | "failed" | "not_sent"; error?: string; runId: number; jobId: string; to: string[]; cc: string[] }) => Promise<void>;
};

export type JobBuildResult = {
  messages: JobMessage[];
  /** short human summary for Run History, e.g. "27 executives, 412 follow-ups" */
  summary: string;
  /** set to skip sending (e.g. "no late employees today") */
  skipReason?: string;
};

export type JobOption = {
  key: string;
  label: string;
  type: "select" | "number" | "text";
  choices?: string[];
  default?: any;
};

export interface JobType {
  key: string;
  label: string;
  description: string;
  audience: Audience;
  /** what the old DRM cron did, for reference in the UI */
  replaces?: string;
  defaultCron: string;
  defaultName: string;
  options?: JobOption[];
  variables: JobVariable[];
  defaultTemplate: { name: string; subject: string; body: string };
  sample: (options: Record<string, any>) => Record<string, any>;
  /** false = template is ready but the data part is not built yet ("coming soon") */
  ready: boolean;
  build: (ctx: JobContext) => Promise<JobBuildResult>;
}
