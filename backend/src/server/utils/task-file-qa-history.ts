import { pool } from "../db";

/**
 * Append-only QA history for Product Posting links (drm.task_file_qa_history).
 * Records the link's CURRENT qa_comment / qa_reject_image_url alongside the
 * action, so a later resubmit/reject never loses earlier comments or images.
 * Best-effort: a history failure must never break the QA action itself.
 */
export async function logTaskFileQaHistory(
  fileIds: string[],
  action: "rejected" | "approved" | "resubmitted" | "edited",
  actedBy: string | null | undefined,
): Promise<void> {
  const ids = Array.from(new Set((fileIds || []).filter(Boolean).map(String)));
  if (ids.length === 0) return;
  try {
    await pool.query(
      `INSERT INTO drm.task_file_qa_history (task_file_id, task_id, action, link, comment, image_url, acted_by)
       SELECT f.id, f.task_id, $2, f.description,
              CASE WHEN $2 IN ('rejected', 'approved') THEN f.qa_comment END,
              CASE WHEN $2 = 'rejected' THEN f.qa_reject_image_url END,
              $3::uuid
         FROM drm.task_files f
        WHERE f.id::text = ANY($1::text[])`,
      [ids, action, actedBy || null],
    );
  } catch (err) {
    console.error("[qa-history] failed to log", action, err);
  }
}
