import type { PoolClient } from "pg";

/**
 * Move one unfinished old-DRM task assignment (legacy_archive.webxl_task_assign, read-only)
 * into the new task flow: a drm.tasks row in ToDo for the same executive, the old assigned time
 * as notes.duration, the time already spent as a task_time_logs row, and the old links copied into
 * task_files. drm.legacy_task_reviews records the move, so it happens only once per old task.
 *
 * Used by POST /api/pms/legacy-tasks/:id/activate (executive starts an old task), by
 * GET /api/tasks/my-executions (recent old tasks are moved automatically) and by the one-time
 * backfill script. Runs inside the caller's transaction on `client`.
 *
 * Returns { taskId } on success (alreadyMoved when it was moved before), { notOpen } when the old
 * task is not open for this executive, { handled } when it was closed another way.
 */
export type LegacyActivateResult =
  | { taskId: string; alreadyMoved?: boolean }
  | { notOpen: true }
  | { handled: true };

export function legacyAssignDurationMinutes(
  durText: string | null | undefined,
  durHours: number,
  durMin: number,
): number {
  const t = durText?.trim() || "";
  if (t) {
    const dayM = t.match(/^([0-9]+)d\s+([0-9]+):([0-9]+):([0-9]+)$/);
    if (dayM) {
      const sec = Number(dayM[1]) * 86400 + Number(dayM[2]) * 3600 + Number(dayM[3]) * 60 + Number(dayM[4]);
      return Math.round(sec / 60);
    }
    const hms = t.match(/^(-?[0-9]+):(-?[0-9]+):(-?[0-9]+)$/);
    if (hms) return Number(hms[1]) * 60 + Number(hms[2]) + Math.round(Number(hms[3]) / 60);
    const hm = t.match(/^(-?[0-9]+):(-?[0-9]+)$/);
    if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
  }
  return durHours * 60 + durMin;
}

export async function activateLegacyAssign(
  client: PoolClient,
  pk: string,
  executiveUserId: string,
  historyNote?: string,
): Promise<LegacyActivateResult> {
  const me = executiveUserId;
  const existing = await client.query(
    `SELECT task_id FROM drm.legacy_task_reviews WHERE legacy_assign_id = $1 FOR UPDATE`, [pk]);
  if (existing.rows[0]?.task_id) return { taskId: existing.rows[0].task_id, alreadyMoved: true };
  if (existing.rowCount) return { handled: true };

  const { rows } = await client.query(
    `SELECT p.id AS project_id, p.owner_user_id, a.pro_id, a.task_id,
            coalesce(nullif(trim(tl.name), ''), nullif(trim(td.detail), ''), nullif(trim(a.soft_task_name), ''), 'Task ' || coalesce(a.task_id, a._legacy_pk)) AS title,
            coalesce(nullif(trim(tl.detail), ''), nullif(trim(td.detail), ''), nullif(trim(a.soft_task_detail), '')) AS detail,
            um.modern_id AS exec_id,
            ub.modern_id AS assigner_id,
            migration_meta.mig_ts(a.assign_date) AS assigned_at,
            nullif(trim(coalesce(a."totalTimespent", a.timespent, '')), '') AS dur_text,
            coalesce(nullif(regexp_replace(trim(coalesce(a.hours, '')), '[^0-9]', '', 'g'), '')::int, 0) AS budget_hours,
            coalesce(nullif(regexp_replace(trim(coalesce(a.min, '')), '[^0-9]', '', 'g'), '')::int, 0) AS budget_min
       FROM legacy_archive.webxl_task_assign a
       JOIN LATERAL (
         SELECT pm.modern_id
           FROM migration_meta.migration_legacy_ids pm
          WHERE pm.modern_table = 'projects' AND trim(pm.legacy_id) = trim(a.pro_id)
          ORDER BY (pm.entity_type = 'create_project_row') DESC
          LIMIT 1
       ) pmap ON true
       JOIN drm.projects p ON p.id::text = pmap.modern_id AND coalesce(p.is_deleted, false) = false
       LEFT JOIN LATERAL (
         SELECT x.name, x.detail FROM legacy_archive.webxl_tasks_list x
          WHERE trim(x._legacy_pk) = trim(a.task_id) OR trim(x.id) = trim(a.task_id)
          LIMIT 1
       ) tl ON true
       LEFT JOIN LATERAL (
         SELECT y.detail FROM legacy_archive.webxl_task_detail y
          WHERE trim(y._legacy_pk) = trim(a.task_id)
          LIMIT 1
       ) td ON true
       JOIN migration_meta.migration_legacy_ids um
         ON um.legacy_table = 'webxl_user' AND um.legacy_id = trim(a.user_id)
       LEFT JOIN migration_meta.migration_legacy_ids ub
         ON ub.legacy_table = 'webxl_user' AND ub.legacy_id = trim(a.assgin_by) AND trim(a.assgin_by) NOT IN ('', '0')
      WHERE a._source_table = 'webxl_task_assign' AND a._legacy_pk = $1
        AND um.modern_id = $2::text
        AND lower(trim(coalesce(a.stauts, ''))) NOT IN ('end', 'completed', 'done', 'finish', 'finished')
        AND trim(coalesce(a.mng_status, '')) NOT IN ('1', 'yes')
        AND trim(coalesce(a.qa_status, '')) NOT IN ('1', 'yes')
        AND trim(coalesce(a.fy_status, '')) <> '1'
      LIMIT 1`,
    [pk, me],
  );
  const t = rows[0];
  if (!t) return { notOpen: true };

  const ownerId: string =
    (t.assigner_id && (await client.query("SELECT id FROM drm.users WHERE id::text = $1", [t.assigner_id])).rows[0]?.id)
    || t.owner_user_id
    || me;
  const budgetMinutes = Math.max(0, Number(t.budget_hours) * 60 + Number(t.budget_min));
  // Only real time spent — not the hours/min fallback (that is the assigned budget).
  const spentMinutes = t.dur_text ? Math.max(0, legacyAssignDurationMinutes(t.dur_text, 0, 0)) : 0;
  const remainingSeconds = budgetMinutes > 0 && spentMinutes > 0
    ? Math.max(0, (budgetMinutes - spentMinutes) * 60)
    : null;
  const links = (await client.query(
    `SELECT coalesce(nullif(trim(l.link), ''), nullif(trim(l.detail), '')) AS link,
            coalesce(migration_meta.mig_ts(l.create_at), now()::timestamp) AS created_at
       FROM legacy_archive.webxl_task_links l
      WHERE l._source_table = 'webxl_task_links' AND trim(l.pro_id) = trim($1)
        AND (trim(l.task_id) = trim($2) OR trim(l.task_id) = $3)
        AND coalesce(nullif(trim(l.link), ''), nullif(trim(l.detail), '')) IS NOT NULL
      ORDER BY l._legacy_pk::bigint`,
    [t.pro_id, t.task_id ?? "", pk],
  )).rows;

  const task = (await client.query(
    `INSERT INTO drm.tasks (project_id, title, description, owner_user_id, assigned_to_user_id, status,
                           start_date, notes, remaining_seconds, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'ToDo', $6, $7, $8, coalesce($6, now()), now())
     RETURNING id`,
    [t.project_id, t.title, t.detail, ownerId, me, t.assigned_at,
     JSON.stringify({ duration: String(budgetMinutes), legacyAssignId: pk }), remainingSeconds],
  )).rows[0];
  await client.query(
    `INSERT INTO drm.task_status_history (task_id, user_id, from_status, to_status, changed_at, notes)
     VALUES ($1, $2, NULL, 'ToDo', now(), $3)`,
    [task.id, me, historyNote || `Old DRM task #${pk} started in the new system`],
  );
  for (const l of links) {
    await client.query(
      `INSERT INTO drm.task_files (task_id, uploaded_by_user_id, description, created_at) VALUES ($1, $2, $3, $4)`,
      [task.id, me, l.link, l.created_at],
    );
  }
  if (spentMinutes > 0) {
    await client.query(
      `INSERT INTO drm.task_time_logs (task_id, user_id, duration_minutes, notes, start_at)
       VALUES ($1, $2, $3, 'Old DRM time', coalesce($4, now()))`,
      [task.id, me, spentMinutes, t.assigned_at],
    );
  }
  await client.query(
    `INSERT INTO drm.legacy_task_reviews (legacy_assign_id, project_id, status, reviewed_by, task_id)
     VALUES ($1, $2, 'moved', $3, $4)`,
    [pk, t.project_id, me, task.id],
  );
  return { taskId: task.id };
}
