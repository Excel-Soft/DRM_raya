// Super Admin → System Monitor: users online / active / deactivated and the VPS stats
// (CPU, load, RAM, disk, network, PM2 apps, top processes, PostgreSQL, Node app).
// Data: GET /api/admin/system-monitor (backend/src/server/routes/system-monitor-routes.ts).
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatCardsSkeleton, TableRowsSkeleton } from "@/components/skeletons";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Activity, Cpu, Database, HardDrive, MemoryStick, Network, RefreshCw, Server, UserCheck, UserX, Users, Wifi,
} from "lucide-react";
import { cn } from "@/lib/utils";

type Stats = {
  generatedAt: string;
  users: {
    error?: string;
    totalAccounts?: number; activeAccounts?: number; inactiveAccounts?: number; loggedInToday?: number;
    onlineWindowMinutes?: number;
    online: { id: string; name: string; role: string | null; department: string | null; lastSeen: string; page: string | null; ip: string | null }[];
  };
  server: {
    hostname: string; os: string; uptimeSeconds: number; cpuModel: string; cores: number; loadAvg: number[];
    cpu: { percent: number; perCore: number[] };
    memory: { total: number; available: number; used: number; cache: number; free: number; swapTotal: number; swapUsed: number };
    disks: { mount: string; size: number; used: number; avail: number }[];
    network: { rxTotal: number; txTotal: number; rxRate: number | null; txRate: number | null };
  };
  pm2: { name: string; status: string; pid: number; cpu: number; memory: number; restarts: number; uptimeSince: number | null; mode: string }[];
  processes: { pid: number; cpu: number; mem: number; rss: number; command: string }[];
  database: {
    error?: string; size?: number; maxConnections?: number; version?: string; uptimeSeconds?: number; connections?: number;
    active?: number; idleInTransaction?: number; longestQuerySeconds?: number; cacheHitPercent?: number | null;
    pool?: { total: number; idle: number; waiting: number; max: number | null };
  };
  app: { node: string; pid: number; uptimeSeconds: number; rss: number; heapUsed: number; heapTotal: number; eventLoopDelayMs: number; eventLoopDelayMaxMs: number };
};

const REFRESH_MS = 10_000;

function bytes(n: number | null | undefined, digits = 1): string {
  if (n == null || !isFinite(n)) return "—";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i === 0 ? 0 : digits)} ${u[i]}`;
}

function duration(s: number | null | undefined): string {
  if (s == null) return "—";
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
}

function ago(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  return `${Math.floor(s / 60)}m ago`;
}

function pktTime(iso: string): string {
  return new Intl.DateTimeFormat("en-PK", { timeZone: "Asia/Karachi", hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true }).format(new Date(iso));
}

/** green < 60, amber < 85, red above */
function level(pct: number) {
  return pct >= 85 ? "bg-rose-500" : pct >= 60 ? "bg-amber-500" : "bg-emerald-500";
}

function Meter({ pct, className }: { pct: number; className?: string }) {
  const p = Math.max(0, Math.min(100, pct || 0));
  return (
    <div className={cn("h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-zinc-800", className)}>
      <div className={cn("h-full rounded-full transition-all", level(p))} style={{ width: `${p}%` }} />
    </div>
  );
}

function StatCard({ title, value, sub, icon: Icon, tone }: { title: string; value: React.ReactNode; sub?: React.ReactNode; icon: any; tone?: string }) {
  return (
    <Card className="border-slate-200 shadow-sm dark:border-zinc-800">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">{title}</CardTitle>
        <Icon className={cn("h-4 w-4 text-muted-foreground", tone)} />
      </CardHeader>
      <CardContent>
        <div className={cn("text-2xl font-bold", tone)}>{value}</div>
        {sub && <div className="mt-1 text-[12px] text-muted-foreground">{sub}</div>}
      </CardContent>
    </Card>
  );
}

function UsageCard({ title, icon: Icon, pct, main, rows }: { title: string; icon: any; pct: number; main: string; rows: [string, string][] }) {
  return (
    <Card className="border-slate-200 shadow-sm dark:border-zinc-800">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">{title}</CardTitle>
        <Icon className="h-4 w-4 text-muted-foreground" />
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="flex items-baseline justify-between">
          <span className="text-2xl font-bold">{Math.round(pct)}%</span>
          <span className="text-[12px] text-muted-foreground">{main}</span>
        </div>
        <Meter pct={pct} />
        <div className="space-y-0.5 pt-1">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between text-[12px]">
              <span className="text-muted-foreground">{k}</span>
              <span className="font-medium">{v}</span>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

export default function SystemMonitor() {
  const [search, setSearch] = useState("");
  const q = useQuery<Stats>({
    queryKey: ["/api/admin/system-monitor"],
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/admin/system-monitor");
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || "Failed to load system stats");
      return res.json();
    },
    refetchInterval: REFRESH_MS,
    refetchIntervalInBackground: false,
  });
  const d = q.data;

  const online = useMemo(() => {
    const list = d?.users.online ?? [];
    const s = search.trim().toLowerCase();
    if (!s) return list;
    return list.filter((u) => [u.name, u.role, u.department, u.page, u.ip].some((x) => (x || "").toLowerCase().includes(s)));
  }, [d, search]);

  if (q.isLoading) {
    return (
      <div className="space-y-4">
        <StatCardsSkeleton count={4} />
        <StatCardsSkeleton count={4} />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (q.isError || !d) {
    return <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-[13px] text-rose-700">{(q.error as Error)?.message || "Failed to load system stats."}</div>;
  }

  const { users, server, database: db, app } = d;
  const mem = server.memory;
  const memPct = mem.total ? (mem.used / mem.total) * 100 : 0;
  const swapPct = mem.swapTotal ? (mem.swapUsed / mem.swapTotal) * 100 : 0;
  const root = server.disks.find((x) => x.mount === "/") ?? server.disks[0];
  const diskPct = root?.size ? (root.used / root.size) * 100 : 0;
  const loadPct = server.cores ? (server.loadAvg[0] / server.cores) * 100 : 0;
  const dbConnPct = db.maxConnections ? ((db.connections ?? 0) / db.maxConnections) * 100 : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted-foreground">
        <span>
          <Server className="mr-1 inline h-3.5 w-3.5" />
          <b className="text-foreground">{server.hostname}</b> · {server.os} · server up {duration(server.uptimeSeconds)}
        </span>
        <span className="flex items-center gap-1">
          <RefreshCw className={cn("h-3.5 w-3.5", q.isFetching && "animate-spin")} />
          Updated {pktTime(d.generatedAt)} · refreshes every {REFRESH_MS / 1000}s
        </span>
      </div>

      {/* Users */}
      <section className="space-y-3">
        <h3 className="text-sm font-semibold">Users</h3>
        {users.error && <div className="text-[12px] text-rose-600">{users.error}</div>}
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          <StatCard title="Online now" icon={Wifi} tone="text-emerald-600" value={users.online.length}
            sub={`Used DRM in the last ${users.onlineWindowMinutes ?? 5} minutes`} />
          <StatCard title="Logged in today" icon={Activity} value={users.loggedInToday ?? "—"} sub="Different users who logged in today (PKT)" />
          <StatCard title="Active users" icon={UserCheck} tone="text-sky-600" value={users.activeAccounts ?? "—"} sub={`of ${users.totalAccounts ?? "—"} accounts`} />
          <StatCard title="Inactive users" icon={UserX} tone="text-rose-600" value={users.inactiveAccounts ?? "—"} sub="Deactivated accounts (cannot log in)" />
        </div>
      </section>

      {/* Server */}
      <section className="space-y-3">
        <h3 className="text-sm font-semibold">Server (VPS)</h3>
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          <UsageCard title="CPU" icon={Cpu} pct={server.cpu.percent} main={`${server.cores} cores`} rows={[
            ["Load (1 / 5 / 15 min)", server.loadAvg.join(" / ")],
            ["Load vs cores", `${Math.round(loadPct)}%`],
            ["Model", server.cpuModel.replace(/\s+/g, " ").slice(0, 32)],
          ]} />
          <UsageCard title="RAM" icon={MemoryStick} pct={memPct} main={`${bytes(mem.used)} / ${bytes(mem.total)}`} rows={[
            ["Available", bytes(mem.available)],
            ["Disk cache (freed when needed)", bytes(mem.cache)],
            ["Swap", mem.swapTotal ? `${bytes(mem.swapUsed)} / ${bytes(mem.swapTotal)} (${Math.round(swapPct)}%)` : "none"],
          ]} />
          <UsageCard title="Disk" icon={HardDrive} pct={diskPct} main={root ? `${bytes(root.used)} / ${bytes(root.size)}` : "—"} rows={
            server.disks.map((x) => [x.mount, `${bytes(x.avail)} free of ${bytes(x.size)}`] as [string, string])
          } />
          <Card className="border-slate-200 shadow-sm dark:border-zinc-800">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Network</CardTitle>
              <Network className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent className="space-y-1 text-[12px]">
              <div className="flex justify-between"><span className="text-muted-foreground">Download now</span><b>{server.network.rxRate == null ? "…" : `${bytes(server.network.rxRate)}/s`}</b></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Upload now</span><b>{server.network.txRate == null ? "…" : `${bytes(server.network.txRate)}/s`}</b></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Received since boot</span><span>{bytes(server.network.rxTotal)}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Sent since boot</span><span>{bytes(server.network.txTotal)}</span></div>
            </CardContent>
          </Card>
        </div>
        {server.cpu.perCore.length > 1 && (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {server.cpu.perCore.map((p, i) => (
              <div key={i} className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <span className="w-12 shrink-0">Core {i + 1}</span>
                <Meter pct={p} />
                <span className="w-10 text-right">{Math.round(p)}%</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Database + App */}
      <section className="grid gap-4 lg:grid-cols-2">
        <Card className="border-slate-200 shadow-sm dark:border-zinc-800">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Database (PostgreSQL {db.version?.split(" ")[0] ?? ""})</CardTitle>
            <Database className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent className="space-y-2 text-[12px]">
            {db.error ? <div className="text-rose-600">{db.error}</div> : (
              <>
                <div className="flex justify-between"><span className="text-muted-foreground">Connections</span><b>{db.connections} / {db.maxConnections}</b></div>
                <Meter pct={dbConnPct} />
                <div className="grid grid-cols-2 gap-x-6 gap-y-1 pt-1">
                  <div className="flex justify-between"><span className="text-muted-foreground">Running queries</span><span>{db.active}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">Longest query</span>
                    <span className={cn((db.longestQuerySeconds ?? 0) > 5 && "font-semibold text-rose-600")}>{db.longestQuerySeconds}s</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">Stuck (idle in tx)</span>
                    <span className={cn((db.idleInTransaction ?? 0) > 0 && "font-semibold text-amber-600")}>{db.idleInTransaction}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">Cache hit</span><span>{db.cacheHitPercent ?? "—"}%</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">Database size</span><span>{bytes(db.size)}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">DB up</span><span>{duration(db.uptimeSeconds)}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">App pool (used / max)</span>
                    <span>{(db.pool?.total ?? 0) - (db.pool?.idle ?? 0)} / {db.pool?.max ?? "—"}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">Waiting for pool</span>
                    <span className={cn((db.pool?.waiting ?? 0) > 0 && "font-semibold text-rose-600")}>{db.pool?.waiting ?? 0}</span></div>
                </div>
              </>
            )}
          </CardContent>
        </Card>
        <Card className="border-slate-200 shadow-sm dark:border-zinc-800">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">DRM app (Node {app.node})</CardTitle>
            <Activity className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-x-6 gap-y-1 text-[12px]">
            <div className="flex justify-between"><span className="text-muted-foreground">App up since restart</span><span>{duration(app.uptimeSeconds)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Memory (RSS)</span><span>{bytes(app.rss)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Heap used</span><span>{bytes(app.heapUsed)} / {bytes(app.heapTotal)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">PID</span><span>{app.pid}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Response delay (avg)</span>
              <span className={cn(app.eventLoopDelayMs > 100 && "font-semibold text-rose-600")}>{app.eventLoopDelayMs} ms</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Response delay (max)</span>
              <span className={cn(app.eventLoopDelayMaxMs > 1000 && "font-semibold text-rose-600")}>{app.eventLoopDelayMaxMs} ms</span></div>
          </CardContent>
        </Card>
      </section>

      {/* PM2 + processes */}
      <section className="grid gap-4 lg:grid-cols-2">
        <Card className="border-slate-200 shadow-sm dark:border-zinc-800">
          <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">PM2 apps</CardTitle></CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader><TableRow>
                <TableHead className="text-[12px]">Name</TableHead><TableHead className="text-[12px]">Status</TableHead>
                <TableHead className="text-[12px]">CPU</TableHead><TableHead className="text-[12px]">Memory</TableHead>
                <TableHead className="text-[12px]">Restarts</TableHead><TableHead className="text-[12px]">Up</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {d.pm2.length === 0 ? (
                  <TableRow><TableCell colSpan={6} className="py-6 text-center text-[12px] text-muted-foreground">PM2 info not available.</TableCell></TableRow>
                ) : d.pm2.map((p) => (
                  <TableRow key={`${p.name}-${p.pid}`} className="text-[12px]">
                    <TableCell className="font-medium">{p.name}</TableCell>
                    <TableCell><span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium",
                      p.status === "online" ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700")}>{p.status}</span></TableCell>
                    <TableCell>{p.cpu}%</TableCell>
                    <TableCell>{bytes(p.memory)}</TableCell>
                    <TableCell>{p.restarts}</TableCell>
                    <TableCell>{p.uptimeSince ? duration((Date.now() - p.uptimeSince) / 1000) : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        <Card className="border-slate-200 shadow-sm dark:border-zinc-800">
          <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">Top processes on the server (by CPU)</CardTitle></CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader><TableRow>
                <TableHead className="text-[12px]">Process</TableHead><TableHead className="text-[12px]">PID</TableHead>
                <TableHead className="text-[12px]">CPU</TableHead><TableHead className="text-[12px]">RAM</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {d.processes.map((p) => (
                  <TableRow key={p.pid} className="text-[12px]">
                    <TableCell className="max-w-[220px] truncate font-medium" title={p.command}>{p.command}</TableCell>
                    <TableCell>{p.pid}</TableCell>
                    <TableCell>{p.cpu}%</TableCell>
                    <TableCell>{bytes(p.rss)} ({p.mem}%)</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </section>

      {/* Online users */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold"><Users className="h-4 w-4" />Online now ({users.online.length})</h3>
          <Input placeholder="Search name, role, page…" value={search} onChange={(e) => setSearch(e.target.value)} className="h-8 max-w-xs text-[12px]" />
        </div>
        <div className="overflow-x-auto rounded-lg border border-slate-100 dark:border-zinc-800">
          <Table>
            <TableHeader className="bg-[#f1f5f9] dark:bg-zinc-800"><TableRow className="hover:bg-transparent">
              <TableHead className="text-[12px] font-bold">User</TableHead>
              <TableHead className="text-[12px] font-bold">Role</TableHead>
              <TableHead className="text-[12px] font-bold">Department</TableHead>
              <TableHead className="text-[12px] font-bold">Last page</TableHead>
              <TableHead className="text-[12px] font-bold">IP</TableHead>
              <TableHead className="text-[12px] font-bold">Last active</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {q.isFetching && !d ? <TableRowsSkeleton rows={5} cols={6} /> : online.length === 0 ? (
                <TableRow><TableCell colSpan={6} className="py-6 text-center text-[12px] text-muted-foreground">
                  {users.online.length === 0 ? "No one online right now." : "No online user matches this search."}
                </TableCell></TableRow>
              ) : online.map((u) => (
                <TableRow key={u.id} className="text-[12px]">
                  <TableCell className="font-medium"><span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-emerald-500" />{u.name}</TableCell>
                  <TableCell>{u.role || "—"}</TableCell>
                  <TableCell>{u.department || "—"}</TableCell>
                  <TableCell className="max-w-[240px] truncate" title={u.page || ""}>{u.page || "—"}</TableCell>
                  <TableCell className="font-mono">{u.ip || "—"}</TableCell>
                  <TableCell className="whitespace-nowrap">{ago(u.lastSeen)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>
    </div>
  );
}
