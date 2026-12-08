// In-memory "who is online": every authenticated API request marks its user as seen, and
// page views record the page. Super Admin → System Monitor reads it. Kept in memory only
// (cheap, no DB writes per request); after a restart it fills again within a minute.

export type PresenceEntry = { lastSeen: number; lastPath?: string; lastTitle?: string; ip?: string };

const presence = new Map<string, PresenceEntry>();
const FORGET_AFTER_MS = 24 * 60 * 60 * 1000;

export function touchPresence(userId: string | undefined | null, ip?: string): void {
  if (!userId) return;
  const key = String(userId);
  const cur = presence.get(key);
  if (cur) {
    cur.lastSeen = Date.now();
    if (ip) cur.ip = ip;
  } else {
    presence.set(key, { lastSeen: Date.now(), ip });
  }
}

export function setPresencePage(userId: string | undefined | null, path: string, title?: string): void {
  if (!userId) return;
  const key = String(userId);
  const cur = presence.get(key) ?? { lastSeen: Date.now() };
  cur.lastSeen = Date.now();
  cur.lastPath = path;
  cur.lastTitle = title;
  presence.set(key, cur);
}

/** Users seen within `windowMs`, newest first. Also drops entries older than a day. */
export function onlineUsers(windowMs: number): Array<{ userId: string } & PresenceEntry> {
  const now = Date.now();
  const out: Array<{ userId: string } & PresenceEntry> = [];
  presence.forEach((e, userId) => {
    if (now - e.lastSeen > FORGET_AFTER_MS) presence.delete(userId);
    else if (now - e.lastSeen <= windowMs) out.push({ userId, ...e });
  });
  return out.sort((a, b) => b.lastSeen - a.lastSeen);
}
