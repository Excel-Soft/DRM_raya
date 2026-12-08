// Super Admin → System Monitor.
//   GET /api/admin/system-monitor
// Users (online now / logged in today / active / deactivated accounts) and the VPS this app
// runs on: CPU, load, RAM, swap, disk, network, PM2 apps, top processes, PostgreSQL, Node.
// Read-only. Result is cached for 4 s so several open dashboards don't add load.
import type { Express, Request, Response } from "express";
import os from "os";
import { promises as fsp } from "fs";
import { execFile } from "child_process";
import { monitorEventLoopDelay } from "perf_hooks";
import { pool } from "../db";
import { requireRole } from "../middleware/auth.middleware";
import { onlineUsers } from "../services/presence.service";

const ONLINE_WINDOW_MS = 5 * 60 * 1000;
const CACHE_MS = 4000;

const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();

function run(cmd: string, args: string[], timeout = 5000): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, COLUMNS: "300" } },
      (err, stdout) => resolve(err ? "" : String(stdout)));
  });
}

async function readCpuTimes(): Promise<{ idle: number; total: number; perCore: { idle: number; total: number }[] }> {
  const text = await fsp.readFile("/proc/stat", "utf8");
  const parse = (line: string) => {
    const n = line.trim().split(/\s+/).slice(1).map(Number);
    const idle = (n[3] || 0) + (n[4] || 0);
    return { idle, total: n.slice(0, 8).reduce((a, b) => a + (b || 0), 0) };
  };
  const lines = text.split("\n");
  return {
    ...parse(lines[0]),
    perCore: lines.filter((l) => /^cpu\d+ /.test(l)).map(parse),
  };
}

async function cpuUsage(): Promise<{ percent: number; perCore: number[] }> {
  try {
    const a = await readCpuTimes();
    await new Promise((r) => setTimeout(r, 300));
    const b = await readCpuTimes();
    const pct = (x: { idle: number; total: number }, y: { idle: number; total: number }) => {
      const dt = y.total - x.total;
      return dt > 0 ? Math.round((1 - (y.idle - x.idle) / dt) * 1000) / 10 : 0;
    };
    return { percent: pct(a, b), perCore: b.perCore.map((c, i) => pct(a.perCore[i], c)) };
  } catch {
    return { percent: 0, perCore: [] };
  }
}

async function memInfo() {
  try {
    const text = await fsp.readFile("/proc/meminfo", "utf8");
    const kb = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+)`, "m").exec(text)?.[1] || 0) * 1024;
    const total = kb("MemTotal");
    const available = kb("MemAvailable");
    const cache = kb("Cached") + kb("Buffers") + kb("SReclaimable");
    return {
      total, available, used: total - available, cache, free: kb("MemFree"),
      swapTotal: kb("SwapTotal"), swapUsed: kb("SwapTotal") - kb("SwapFree"),
    };
  } catch {
    const total = os.totalmem();
    return { total, available: os.freemem(), used: total - os.freemem(), cache: 0, free: os.freemem(), swapTotal: 0, swapUsed: 0 };
  }
}

async function diskInfo() {
  const out = await run("df", ["-B1", "-x", "tmpfs", "-x", "devtmpfs", "-x", "squashfs", "-x", "overlay", "--output=target,size,used,avail"]);
  return out.split("\n").slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p.length === 4 && p[0].startsWith("/"))
    .filter((p) => !p[0].startsWith("/boot") && !p[0].startsWith("/snap"))
    .map(([mount, size, used, avail]) => ({ mount, size: Number(size), used: Number(used), avail: Number(avail) }));
}

let lastNet: { at: number; rx: number; tx: number } | null = null;
async function netInfo() {
  try {
    const text = await fsp.readFile("/proc/net/dev", "utf8");
    let rx = 0, tx = 0;
    for (const line of text.split("\n").slice(2)) {
      const [iface, rest] = line.split(":");
      if (!rest || iface.trim() === "lo") continue;
      const n = rest.trim().split(/\s+/).map(Number);
      rx += n[0] || 0;
      tx += n[8] || 0;
    }
    const now = Date.now();
    let rxRate: number | null = null, txRate: number | null = null;
    if (lastNet && now > lastNet.at) {
      const s = (now - lastNet.at) / 1000;
      rxRate = Math.max(0, (rx - lastNet.rx) / s);
      txRate = Math.max(0, (tx - lastNet.tx) / s);
    }
    lastNet = { at: now, rx, tx };
    return { rxTotal: rx, txTotal: tx, rxRate, txRate };
  } catch {
    return { rxTotal: 0, txTotal: 0, rxRate: null, txRate: null };
  }
}

async function pm2Apps() {
  const out = await run("pm2", ["jlist"]);
  try {
    const list = JSON.parse(out.slice(out.indexOf("[")));
    return (Array.isArray(list) ? list : []).map((p: any) => ({
      name: p.name,
      status: p.pm2_env?.status,
      pid: p.pid,
      cpu: p.monit?.cpu ?? 0,
      memory: p.monit?.memory ?? 0,
      restarts: p.pm2_env?.restart_time ?? 0,
      uptimeSince: p.pm2_env?.pm_uptime ?? null,
      mode: p.pm2_env?.exec_mode,
    }));
  } catch {
    return [];
  }
}

// CPU % over the last 0.5 s (top's second sample), not ps's lifetime average.
async function topProcesses() {
  const out = await run("top", ["-b", "-c", "-n", "2", "-d", "0.5", "-w", "300"]);
  const blocks = out.split(/\n\s*PID\s+USER[^\n]*\n/);
  const last = blocks.length > 1 ? blocks[blocks.length - 1] : "";
  const totalMem = os.totalmem();
  return last.split("\n").map((l) => l.trim().split(/\s+/)).filter((p) => p.length >= 12 && /^\d+$/.test(p[0]))
    .map((p) => ({ pid: Number(p[0]), cpu: Number(p[8]), mem: Number(p[9]), rss: Math.round(Number(p[9]) / 100 * totalMem), command: p.slice(11).join(" ") }))
    .filter((p) => !/^top(\s|$)/.test(p.command))
    .sort((a, b) => b.cpu - a.cpu || b.mem - a.mem)
    .slice(0, 10);
}

async function dbInfo() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = 3000");
    const { rows: [r] } = await client.query(`
      SELECT pg_database_size(current_database())::bigint AS size,
             current_setting('max_connections')::int AS max_connections,
             current_setting('server_version') AS version,
             extract(epoch FROM now() - pg_postmaster_start_time())::bigint AS uptime_s,
             (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend')::int AS connections,
             (SELECT count(*) FROM pg_stat_activity WHERE state = 'active' AND backend_type = 'client backend' AND pid <> pg_backend_pid())::int AS active,
             (SELECT count(*) FROM pg_stat_activity WHERE state = 'idle in transaction')::int AS idle_in_tx,
             (SELECT coalesce(max(extract(epoch FROM now() - query_start)), 0) FROM pg_stat_activity
               WHERE state = 'active' AND backend_type = 'client backend' AND pid <> pg_backend_pid())::float AS longest_query_s,
             (SELECT round(100.0 * sum(blks_hit) / nullif(sum(blks_hit) + sum(blks_read), 0), 2) FROM pg_stat_database)::float AS cache_hit
    `);
    await client.query("COMMIT");
    return {
      size: Number(r.size), maxConnections: r.max_connections, version: r.version, uptimeSeconds: Number(r.uptime_s),
      connections: r.connections, active: r.active, idleInTransaction: r.idle_in_tx,
      longestQuerySeconds: Math.round(r.longest_query_s * 10) / 10, cacheHitPercent: r.cache_hit,
      pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount, max: (pool as any).options?.max ?? null },
    };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    return { error: (e as Error).message };
  } finally {
    client.release();
  }
}

async function userInfo() {
  const online = onlineUsers(ONLINE_WINDOW_MS);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = 3000");
    // role 54 = "Deactive" (old DRM); is_active=false is the new-app switch.
    const { rows: [c] } = await client.query(`
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE coalesce(is_active, true) AND coalesce(role_id, '') <> '54')::int AS active,
             count(*) FILTER (WHERE NOT coalesce(is_active, true) OR coalesce(role_id, '') = '54')::int AS inactive
        FROM drm.users`);
    const { rows: [t] } = await client.query(`
      SELECT count(DISTINCT user_id)::int AS n FROM drm.login_audit
       WHERE event = 'login_success'
         AND created_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Karachi') AT TIME ZONE 'Asia/Karachi')`);
    const ids = online.map((o) => o.userId).filter((id) => /^[0-9a-f-]{36}$/i.test(id));
    const { rows: people } = ids.length
      ? await client.query(
          `SELECT id::text, coalesce(nullif(full_name, ''), name, email) AS name, role, department
             FROM drm.users WHERE id = ANY($1::uuid[])`, [ids])
      : { rows: [] as any[] };
    await client.query("COMMIT");
    const byId = new Map(people.map((p: any) => [p.id, p]));
    return {
      totalAccounts: c.total,
      activeAccounts: c.active,
      inactiveAccounts: c.inactive,
      loggedInToday: t.n,
      onlineWindowMinutes: ONLINE_WINDOW_MS / 60000,
      online: online.filter((o) => byId.has(o.userId)).map((o) => {
        const p: any = byId.get(o.userId);
        return { id: o.userId, name: p.name, role: p.role, department: p.department, lastSeen: new Date(o.lastSeen).toISOString(), page: o.lastTitle || o.lastPath || null, ip: o.ip || null };
      }),
    };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    return { error: (e as Error).message, online: [] };
  } finally {
    client.release();
  }
}

let cache: { at: number; data: unknown } | null = null;
let inflight: Promise<unknown> | null = null;

async function collect() {
  // Sample CPU first, so the monitor's own helper commands (pm2 spawns node) don't show as load.
  const [cpu, processes] = await Promise.all([cpuUsage(), topProcesses()]);
  const [memory, disks, network, pm2, database, users] = await Promise.all([
    memInfo(), diskInfo(), netInfo(), pm2Apps(), dbInfo(), userInfo(),
  ]);
  const mu = process.memoryUsage();
  return {
    generatedAt: new Date().toISOString(),
    users,
    server: {
      hostname: os.hostname(),
      os: `${os.type()} ${os.release()}`,
      uptimeSeconds: Math.round(os.uptime()),
      cpuModel: os.cpus()[0]?.model?.trim() || "",
      cores: os.cpus().length,
      loadAvg: os.loadavg().map((n) => Math.round(n * 100) / 100),
      cpu,
      memory,
      disks,
      network,
    },
    pm2,
    processes,
    database,
    app: {
      node: process.version,
      pid: process.pid,
      uptimeSeconds: Math.round(process.uptime()),
      rss: mu.rss,
      heapUsed: mu.heapUsed,
      heapTotal: mu.heapTotal,
      eventLoopDelayMs: Math.round(loopDelay.mean / 1e6 * 10) / 10,
      eventLoopDelayMaxMs: Math.round(loopDelay.max / 1e6),
    },
  };
}

export function registerSystemMonitorRoutes(app: Express) {
  app.get("/api/admin/system-monitor", requireRole("admin", "super_admin"), async (_req: Request, res: Response) => {
    try {
      if (!cache || Date.now() - cache.at > CACHE_MS) {
        inflight = inflight ?? collect().finally(() => { inflight = null; });
        const data = await inflight;
        cache = { at: Date.now(), data };
        loopDelay.reset();
      }
      res.json(cache.data);
    } catch (e) {
      console.error("[system-monitor]", e);
      res.status(500).json({ error: "Failed to read system stats" });
    }
  });
}
