// 5-field cron ("min hour day month weekday") evaluated in Pakistan time (UTC+5, no DST),
// whatever timezone the server runs in. Supports *, lists (1,4), ranges (1-6) and steps (*/15, 0-30/5).
// Like classic cron: when both day-of-month and weekday are restricted, either one matching is enough.

const PKT_OFFSET_MS = 5 * 60 * 60 * 1000;
const RANGES: [number, number][] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];

export type CronSpec = { sets: Set<number>[]; domStar: boolean; dowStar: boolean };

function parseField(field: string, [lo, hi]: [number, number], isDow: boolean): Set<number> {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part.trim());
    if (!m) throw new Error(`Invalid cron part "${part}"`);
    let [a, b] = m[1] === "*" ? [lo, hi] : m[1].split("-").map(Number).concat([]) as number[];
    if (b === undefined) b = m[2] ? hi : a;
    const step = m[2] ? Number(m[2]) : 1;
    if (isDow) { if (a === 7) a = 0; if (b === 7) b = 6; }
    if (a < lo || b > hi || a > b || step < 1) throw new Error(`Cron value out of range in "${part}"`);
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}

export function parseCron(expr: string): CronSpec {
  const f = String(expr || "").trim().split(/\s+/);
  if (f.length !== 5) throw new Error("Schedule must have 5 parts: minute hour day month weekday");
  return {
    sets: f.map((x, i) => parseField(x, RANGES[i], i === 4)),
    domStar: f[2] === "*",
    dowStar: f[4] === "*",
  };
}

/** Pakistan-time parts of a UTC instant. */
export function pktParts(d: Date) {
  const p = new Date(d.getTime() + PKT_OFFSET_MS);
  return { minute: p.getUTCMinutes(), hour: p.getUTCHours(), day: p.getUTCDate(), month: p.getUTCMonth() + 1, dow: p.getUTCDay(), year: p.getUTCFullYear() };
}

export function cronMatches(spec: CronSpec, d: Date): boolean {
  const t = pktParts(d);
  const [mi, h, dom, mon, dow] = spec.sets;
  if (!mi.has(t.minute) || !h.has(t.hour) || !mon.has(t.month)) return false;
  const domOk = dom.has(t.day), dowOk = dow.has(t.dow);
  if (spec.domStar || spec.dowStar) return domOk && dowOk;
  return domOk || dowOk;
}

/** Next run strictly after `from`, searching up to ~400 days. */
export function nextRun(expr: string, from = new Date()): Date | null {
  const spec = parseCron(expr);
  let t = Math.floor(from.getTime() / 60000) * 60000 + 60000;
  const end = t + 400 * 24 * 60 * 60000;
  while (t < end) {
    const d = new Date(t);
    const p = pktParts(d);
    const [, h, , mon] = spec.sets;
    if (!mon.has(p.month) || !dayOk(spec, p)) { t += (24 * 60 - p.hour * 60 - p.minute) * 60000; continue; }
    if (!h.has(p.hour)) { t += (60 - p.minute) * 60000; continue; }
    if (cronMatches(spec, d)) return d;
    t += 60000;
  }
  return null;
}

function dayOk(spec: CronSpec, p: ReturnType<typeof pktParts>): boolean {
  const domOk = spec.sets[2].has(p.day), dowOk = spec.sets[4].has(p.dow);
  if (spec.domStar || spec.dowStar) return domOk && dowOk;
  return domOk || dowOk;
}

/** Today's date in Pakistan as YYYY-MM-DD. */
export function pktDate(d = new Date()): string {
  return new Date(d.getTime() + PKT_OFFSET_MS).toISOString().slice(0, 10);
}

/** UTC instant of 00:00 Pakistan time on the given PKT date. */
export function pktMidnight(dateStr: string): Date {
  return new Date(new Date(`${dateStr}T00:00:00Z`).getTime() - PKT_OFFSET_MS);
}
