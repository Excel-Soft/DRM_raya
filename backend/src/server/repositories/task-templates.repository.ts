import { db, pool } from "../db";
import { taskTemplates, InsertTaskTemplate, TaskTemplate } from "@shared/schema";
import { eq, desc, and, asc, sql } from "drizzle-orm";

let taskTemplatesSchemaEnsured = false;

/**
 * Old-DRM department name -> task_templates.department key. Departments that own projects use their
 * project family key (so a project's Add Task lists them); the rest get a slug of their name.
 */
const LEGACY_DEPARTMENT_KEYS: Record<string, string> = {
  "product posting": "product_posting",
  "d&d department": "dnd",
  "seo/smm department": "seo_smm",
  "s.e.o department": "seo_smm",
  "s.e.o": "seo_smm",
  "software department": "software",
  "it department": "it",
  "service department": "service",
  "ai department": "ai",
  "media department": "media",
  "project department": "project",
  "welc": "welc",
};

export function templateDepartmentKey(name: string): string {
  const n = String(name || "").trim().toLowerCase();
  if (!n) return "";
  return LEGACY_DEPARTMENT_KEYS[n] ?? n.replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

async function ensureTaskTemplatesSchema() {
  if (taskTemplatesSchemaEnsured) return;
  taskTemplatesSchemaEnsured = true;

  // Add missing columns if the DB still has the older shape (name + template_json only).
  const alterSql = `
    alter table task_templates
      add column if not exists time integer not null default 0,
      add column if not exists detail text,
      add column if not exists repeat_daily integer not null default 0,
      add column if not exists department text,
      add column if not exists created_by_user_id uuid,
      add column if not exists is_active integer not null default 1,
      add column if not exists updated_at timestamptz default now();

    alter table task_templates
      alter column template_json drop not null,
      alter column template_json set default '{}'::jsonb;

    update task_templates set updated_at = coalesce(updated_at, now());
  `;

  try {
    await pool.query(alterSql);
  } catch (err) {
    console.error("Failed to ensure task_templates schema (continuing):", err);
    // Keep going so API doesn't crash even if alter fails (e.g., insufficient perms).
  }
}

export const taskTemplatesRepository = {
  async findAll(department?: string): Promise<TaskTemplate[]> {
    await ensureTaskTemplatesSchema();

    if (department) {
      return db
        .select()
        .from(taskTemplates)
        .where(and(
          eq(taskTemplates.isActive, 1),
          eq(taskTemplates.department, department)
        ))
        .orderBy(asc(sql`coalesce(${taskTemplates.groupName}, 'Main')`), asc(taskTemplates.name));
    }
    return db
      .select()
      .from(taskTemplates)
      .where(eq(taskTemplates.isActive, 1))
      .orderBy(desc(taskTemplates.createdAt));
  },

  async findById(id: string): Promise<TaskTemplate | undefined> {
    await ensureTaskTemplatesSchema();

    const [template] = await db
      .select()
      .from(taskTemplates)
      .where(eq(taskTemplates.id, id))
      .limit(1);
    return template;
  },

  async create(data: InsertTaskTemplate, createdByUserId?: string): Promise<TaskTemplate> {
    await ensureTaskTemplatesSchema();

    const [template] = await db
      .insert(taskTemplates)
      .values({ ...data, ...(createdByUserId ? { createdByUserId } : {}) })
      .returning();
    return template;
  },

  async update(id: string, data: Partial<InsertTaskTemplate>): Promise<TaskTemplate | undefined> {
    await ensureTaskTemplatesSchema();

    const [template] = await db
      .update(taskTemplates)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(taskTemplates.id, id))
      .returning();
    return template;
  },

  async delete(id: string): Promise<boolean> {
    await ensureTaskTemplatesSchema();

    const [template] = await db
      .update(taskTemplates)
      .set({ isActive: 0, updatedAt: new Date() })
      .where(eq(taskTemplates.id, id))
      .returning();
    return !!template;
  },

  /**
   * Group dropdown of the old DRM "ADD Task" modal: "Main" + every webxl_task_group (not filtered by
   * department, like the old page), then any other group a new-app template uses.
   */
  async groups(): Promise<string[]> {
    await ensureTaskTemplatesSchema();
    const { rows } = await pool.query(
      `select g from (
         select regexp_replace(name, '^\\s+|\\s+$', '', 'g') as g, 0 as src, _legacy_pk::int as ord
           from legacy_archive.webxl_task_group
         union all
         select btrim(group_name), 1, 0 from drm.task_templates where is_active = 1 and nullif(btrim(group_name), '') is not null
       ) x
       where g <> ''
       order by src, ord, g`,
    );
    return Array.from(new Set(["Main", ...rows.map((r: any) => String(r.g))]));
  },

  /** Department dropdown of the old modal: every webxl_department, with the key templates are stored under. */
  async departments(): Promise<{ key: string; label: string }[]> {
    const { rows } = await pool.query(
      `select regexp_replace(name, '^\\s+|\\s+$', '', 'g') as label
         from legacy_archive.webxl_department
        order by _legacy_pk::int`,
    );
    const seen = new Set<string>();
    const out: { key: string; label: string }[] = [];
    for (const r of rows) {
      const label = String(r.label || "");
      const key = templateDepartmentKey(label);
      if (!label || !key || seen.has(key)) continue;
      seen.add(key);
      out.push({ key, label });
    }
    return out;
  },

  async hardDelete(id: string): Promise<boolean> {
    const result = await db
      .delete(taskTemplates)
      .where(eq(taskTemplates.id, id))
      .returning();
    return result.length > 0;
  },
};
