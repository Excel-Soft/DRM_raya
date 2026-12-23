import type { Express, Request, Response } from "express";
import { createHash } from "crypto";
import { pool } from "../db";

/**
 * ZKTeco push endpoint (replaces old webexcels.pk/api/zkt/push.php).
 * The office laptop reads the machine over LAN (rats/zkteco getAttendance)
 * and posts batches: { office, device_ip, attendance: [{uid, id, state, timestamp, type}] }.
 * Auth: per-office token (?token= or X-ZKT-Token), stored hashed in drm.attendance_devices;
 * the stored office name wins over the one in the body.
 * Punches are only stored here (never processed): att_timestamp keeps the old
 * convention of Pakistan wall-clock stored as Europe/Berlin, and the unique
 * index (office, legacy_uid, att_timestamp) makes re-sending the full log safe.
 */
const TS_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const MAX_BATCH = 5000;

function sha256(v: string) {
  return createHash("sha256").update(v).digest("hex");
}

export function registerZktPushRoutes(app: Express) {
  app.post("/api/zkt/push", async (req: Request, res: Response) => {
    try {
      const token = String(req.query.token ?? req.get("x-zkt-token") ?? "").trim();
      if (!token) return res.status(401).json({ status: false, message: "token required" });

      const { rows: devs } = await pool.query<{ id: number; office: string }>(
        `SELECT id, office FROM drm.attendance_devices WHERE token_hash = $1 AND is_active`,
        [sha256(token)],
      );
      const dev = devs[0];
      if (!dev) return res.status(401).json({ status: false, message: "invalid token" });

      const body = req.body ?? {};
      const list: any[] = Array.isArray(body.attendance) ? body.attendance : [];
      if (list.length > MAX_BATCH) {
        return res.status(413).json({ status: false, message: `max ${MAX_BATCH} records per batch` });
      }
      const deviceIp = body.device_ip ? String(body.device_ip).slice(0, 64) : null;

      const uids: string[] = [];
      const states: (string | null)[] = [];
      const types: (string | null)[] = [];
      const stamps: string[] = [];
      const raws: string[] = [];
      for (const a of list) {
        const uid = a?.id ?? a?.user_id;
        const ts = String(a?.timestamp ?? "");
        if (uid === undefined || uid === null || String(uid).trim() === "" || !TS_RE.test(ts)) continue;
        uids.push(String(uid).trim().slice(0, 32));
        states.push(a?.state === undefined || a?.state === null ? null : String(a.state));
        types.push(a?.type === undefined || a?.type === null ? null : String(a.type));
        stamps.push(ts);
        raws.push(JSON.stringify(a));
      }

      let inserted = 0;
      if (uids.length) {
        const r = await pool.query(
          `INSERT INTO drm.attendance_raw_punches
             (legacy_uid, office, device_ip, state, punch_type, att_timestamp, received_at, raw_json)
           SELECT u, $1, $2, s, t, (ts::timestamp AT TIME ZONE 'Europe/Berlin'), now(), rj::jsonb
             FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[]) AS x(u, s, t, ts, rj)
           ON CONFLICT (office, legacy_uid, att_timestamp) DO NOTHING`,
          [dev.office, deviceIp, uids, states, types, stamps, raws],
        );
        inserted = r.rowCount ?? 0;
      }

      await pool.query(
        `UPDATE drm.attendance_devices
            SET last_push_at = now(), last_device_ip = $2, last_remote_ip = $3,
                last_received = $4, last_inserted = $5
          WHERE id = $1`,
        [dev.id, deviceIp, String(req.get("x-real-ip") ?? req.ip ?? "").slice(0, 64), list.length, inserted],
      );

      return res.json({ status: true, office: dev.office, received: list.length, valid: uids.length, inserted });
    } catch (err: any) {
      console.error("[zkt-push] error:", err?.message || err);
      return res.status(500).json({ status: false, message: "server error" });
    }
  });
}
