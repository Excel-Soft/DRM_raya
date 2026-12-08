// The old DRM cron emails, recreated as templates (subject/body/variables/sample data) from the
// old PHP files in /emails. Their data part ("build") is added one by one; until then they are
// listed as "coming soon": templates can be viewed, edited and previewed, jobs cannot be created.
// Data: ./old-email-catalog.data.ts (generated from the old email files).
import type { JobOption, JobType } from "../job-types";
import { OLD_EMAIL_DEFS } from "./old-email-catalog.data";

type Def = {
  key: string; label: string; description: string; audience: JobType["audience"]; replaces?: string;
  defaultCron: string; defaultName: string; options?: JobOption[]; variables: { name: string; description: string }[];
  templateName: string; subject: string; body: string; sample: Record<string, any>;
};

export const OLD_EMAIL_CATALOG: JobType[] = (OLD_EMAIL_DEFS as unknown as Def[]).map((d) => ({
  key: d.key,
  label: d.label,
  description: d.description,
  audience: d.audience,
  replaces: d.replaces,
  defaultCron: d.defaultCron,
  defaultName: d.defaultName,
  options: d.options,
  variables: d.variables,
  defaultTemplate: { name: d.templateName, subject: d.subject, body: d.body },
  sample: () => d.sample,
  ready: false,
  build: async () => { throw new Error(`"${d.label}" is not available yet`); },
}));

/**
 * A built job: same template/variables/options/sample as the catalog entry, plus its data part.
 * Use in a job file:  export const fooJob = catalogJob("foo", async ({ options, now }) => ({ messages, summary }));
 */
export function catalogJob(key: string, build: JobType["build"], overrides: Partial<JobType> = {}): JobType {
  const base = OLD_EMAIL_CATALOG.find((c) => c.key === key);
  if (!base) throw new Error(`No catalog entry "${key}"`);
  return { ...base, ...overrides, ready: true, build };
}
