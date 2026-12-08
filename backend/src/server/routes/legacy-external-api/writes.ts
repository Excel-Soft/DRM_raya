import type { Request, Response } from "express";
import { pool } from "../../db";

function readBody(req: Request): Record<string, unknown> {
  const raw = req.body;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  return {};
}

async function nextLegacyComplaintId(): Promise<string> {
  const { rows } = await pool.query<{ m: string }>(
    `SELECT COALESCE(MAX(NULLIF(regexp_replace(_legacy_pk, '[^0-9]', '', 'g'), '')::bigint), 0) + 1 AS m
       FROM legacy_archive.webxl_complaints`,
  );
  return String(rows[0]?.m ?? Date.now());
}

/** insert_api_data.php — save_project_data + form1 complaints */
export async function handleInsertApiData(req: Request, res: Response) {
  const input = readBody(req);
  const action = String(input.action ?? "");

  if (action === "save_project_data") {
    const proId = String(input.pro_id ?? input.com_id ?? "").trim();
    if (!proId) {
      return res.json({ status: "error", message: "Project ID (pro_id or com_id) is required" });
    }
    const payload = { ...input };
    delete payload.action;
    const dataJson = JSON.stringify(payload);
    const now = new Date().toISOString().slice(0, 19).replace("T", " ");

    const { rows: existing } = await pool.query(
      `SELECT _legacy_pk FROM legacy_archive.webxl_project_data WHERE pro_id = $1 LIMIT 1`,
      [proId],
    );

    if (existing.length > 0) {
      await pool.query(
        `UPDATE legacy_archive.webxl_project_data
            SET data = $2, create_at = $3
          WHERE pro_id = $1`,
        [proId, dataJson, now],
      );
      return res.json({
        status: "success",
        message: "Project data updated successfully",
        action: "updated",
        pro_id: proId,
      });
    }

    const pk = proId;
    await pool.query(
      `INSERT INTO legacy_archive.webxl_project_data
         (_legacy_pk, _legacy_pk_column, pro_id, data, create_at)
       VALUES ($1, 'pro_id', $2, $3, $4)
       ON CONFLICT (_source_table, _legacy_pk) DO UPDATE SET data = EXCLUDED.data, create_at = EXCLUDED.create_at`,
      [pk, proId, dataJson, now],
    );
    return res.json({
      status: "success",
      message: "Project data saved successfully",
      action: "inserted",
      pro_id: proId,
    });
  }

  const formId = String(input.form_identifier ?? req.body?.form_identifier ?? "");
  if (req.method === "POST" && formId === "form1") {
    const com_id = String(input.com_id ?? "");
    const service = String(input.service ?? "");
    const user_id = String(input.user_id ?? "");
    const dep = String(input.dep ?? "");
    const priority = String(input.priority ?? "");
    const detail = String(input.detail ?? "");
    const token = String(input._token ?? "");
    const now = new Date().toISOString().slice(0, 19).replace("T", " ");
    const id = await nextLegacyComplaintId();

    await pool.query(
      `INSERT INTO legacy_archive.webxl_complaints
         (_legacy_pk, _legacy_pk_column, id, com_id, service, user_id, dep, priority, detail,
          status, chat_system, _token, person_status, dep_status, create_date)
       VALUES ($1, 'id', $1, $2, $3, $4, $5, $6, $7, 'Pending', 'Yes', $8, 'Pending', 'Pending', $9)
       ON CONFLICT (_source_table, _legacy_pk) DO NOTHING`,
      [id, com_id, service, user_id, dep, priority, detail, token, now],
    );

    return res.json({ success: true, message: "Data inserted successfully" });
  }

  if (req.method === "POST" && formId) {
    return res.status(400).json({ success: false, message: "Invalid form identifier" });
  }
  if (req.method === "POST") {
    return res.status(400).json({ success: false, message: "Form identifier not provided" });
  }
  return res.status(405).json({ success: false, message: "Invalid request method" });
}