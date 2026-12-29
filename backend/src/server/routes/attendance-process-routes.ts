/**
 * Daily attendance processing API (2026-12-28). Admin / Account Manager only.
 * Preview = dry run (nothing saved); Run = write drm.attendance + month totals; Undo a run.
 */
import type { Express, Request } from "express";
import { pool } from "../db";
import { normalizeRole } from "../utils/role-utils";
import { getAutoProcess, runAutoProcessOnce, setAutoProcess, startAttendanceAutoProcess } from "../services/attendance-auto-process.service";
import { ENGINE_OFFICES, pkToday, processAttendance, shiftForUserDay, undoAttendanceRun, type EngineOffice } from "../services/attendance-engine.service";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function allowed(req: Request): boolean {
  const u: any = (req as any).user || {};
  const r = normalizeRole(String(u.activeRoleId ?? u.roleId ?? u.role ?? "")) || "";
  return ["admin", "super_admin", "account_manager"].includes(r);
}

function parse(req: Request): { error?: string; from: string; to: string; office: EngineOffice } {
  const from = String(req.body?.from ?? "");
  const to = String(req.body?.to ?? "");
  const office = String(req.body?.office ?? "") as EngineOffice;
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) return { error: "Select the From and To dates.", from, to, office };
  if (from > to) return { error: "From must be on or before To.", from, to, office };
  if (to >= pkToday()) return { error: "Process up to yesterday only — today is still running.", from, to, office };
  if ((Date.parse(to) - Date.parse(from)) / 86400000 > 62) return { error: "At most 2 months at a time.", from, to, office };
  if (!ENGINE_OFFICES.includes(office)) return { error: "Select the office.", from, to, office };
  return { from, to, office };
}

export function registerAttendanceProcessRoutes(app: Express) {
  startAttendanceAutoProcess();

  // Auto processing for the current month (switch on Raw Attendance → Process Attendance).
  app.get("/api/attendance-process/auto", async (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    if (!allowed(req)) return res.status(403).json({ error: "Only Admin or Account Manager can process attendance." });
    try {
      res.json(await getAutoProcess());
    } catch (e: any) {
      console.error("[attendance-process] auto get", e);
      res.status(500).json({ error: "Failed to load the auto-process setting" });
    }
  });

  app.post("/api/attendance-process/auto", async (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    if (!allowed(req)) return res.status(403).json({ error: "Only Admin or Account Manager can process attendance." });
    const enabled = req.body?.enabled === true;
    const offices = Array.isArray(req.body?.offices) ? req.body.offices.map(String) : [];
    try {
      const s = await setAutoProcess(enabled, offices, String((req.user as any).userId));
      // switched on: process up to yesterday now instead of waiting for the next check
      if (enabled) void runAutoProcessOnce({ force: true }).catch((e) => console.error("[attendance-auto] first run", e?.message ?? e));
      res.json(s);
    } catch (e: any) {
      res.status(400).json({ error: e?.message || "Could not save" });
    }
  });

  // Shift of one person on one day, for the Attendance edit modal's late/absent auto-calculation.
  app.get("/api/attendance-process/shift", async (req, res) => {
    if (!(req as any).user) return res.status(401).json({ error: "Not authenticated" });
    const userId = String(req.query.userId ?? "");
    const date = String(req.query.date ?? "");
    if (!/^[0-9a-f-]{36}$/i.test(userId) || !DATE_RE.test(date)) return res.status(400).json({ error: "Invalid employee or date" });
    try {
      const shift = await shiftForUserDay(userId, date);
      if (!shift) return res.status(404).json({ error: "Employee not found" });
      res.json(shift);
    } catch (e: any) {
      console.error("[attendance-process] shift", e);
      res.status(500).json({ error: "Failed to load the shift" });
    }
  });

  app.post("/api/attendance-process/preview", async (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    if (!allowed(req)) return res.status(403).json({ error: "Only Admin or Account Manager can process attendance." });
    const p = parse(req);
    if (p.error) return res.status(400).json({ error: p.error });
    try {
      const r = await processAttendance({ ...p, dryRun: true, actorId: String((req.user as any).userId) });
      res.json(r);
    } catch (e: any) {
      console.error("[attendance-process] preview", e);
      res.status(500).json({ error: e?.message || "Preview failed" });
    }
  });

  app.post("/api/attendance-process/run", async (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    if (!allowed(req)) return res.status(403).json({ error: "Only Admin or Account Manager can process attendance." });
    const p = parse(req);
    if (p.error) return res.status(400).json({ error: p.error });
    try {
      const r = await processAttendance({ ...p, dryRun: false, actorId: String((req.user as any).userId) });
      res.json({ runId: r.runId, summary: r.summary, monthsRecalculated: r.monthsRecalculated });
    } catch (e: any) {
      console.error("[attendance-process] run", e);
      res.status(500).json({ error: e?.message || "Processing failed" });
    }
  });

  app.get("/api/attendance-process/runs", async (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    if (!allowed(req)) return res.status(403).json({ error: "Only Admin or Account Manager can process attendance." });
    const { rows } = await pool.query(
      `SELECT r.id::text, to_char(r.date_from, 'YYYY-MM-DD') AS "from", to_char(r.date_to, 'YYYY-MM-DD') AS "to",
              r.office, r.summary, r.rows_written AS "rowsWritten", r.months_recalculated AS "monthsRecalculated",
              r.created_at AS "createdAt", r.undone_at AS "undoneAt",
              coalesce(nullif(btrim(u.full_name), ''), u.name) AS "actorName"
         FROM drm.attendance_process_runs r LEFT JOIN drm.users u ON u.id = r.actor_id
        ORDER BY r.id DESC LIMIT 30`);
    res.json(rows);
  });

  app.post("/api/attendance-process/runs/:id/undo", async (req, res) => {
    if (!req.user) return res.status(401).json({ error: "Not authenticated" });
    if (!allowed(req)) return res.status(403).json({ error: "Only Admin or Account Manager can process attendance." });
    if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: "Bad run id" });
    try {
      const r = await pool.query(`SELECT undone_at FROM drm.attendance_process_runs WHERE id = $1`, [req.params.id]);
      if (!r.rows[0]) return res.status(404).json({ error: "Run not found" });
      if (r.rows[0].undone_at) return res.status(400).json({ error: "This run was already undone." });
      res.json(await undoAttendanceRun(req.params.id));
    } catch (e: any) {
      console.error("[attendance-process] undo", e);
      res.status(500).json({ error: e?.message || "Undo failed" });
    }
  });
}
