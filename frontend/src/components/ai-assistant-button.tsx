import { useState, useRef, useEffect, useCallback, lazy, Suspense } from "react";
import { createPortal } from "react-dom";
import { Volume2, VolumeX, X, ArrowRight } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { getAuthHeader } from "@/lib/queryClient";
import { getRoleHome } from "@/lib/role-dashboards";

// Not needed for the initial visible dashboard — only fetched once the user
// actually opens the assistant. `hasOpenedOnce` (not `isOpen`) gates mounting
// so the panel — and its chat history — stays mounted across subsequent
// close/reopen toggles, matching the previous always-mounted behavior.
const CopilotPanel = lazy(() =>
  import("./copilot/copilot-panel").then((m) => ({ default: m.CopilotPanel })),
);

// Robot size (the draggable box).
const W = 64;
const H = 76;
const MARGIN = 8;
const TOP_SAFE = 72; // keep clear of the top bar
const POS_KEY = "ai-assistant-button-pos";
const MUTE_KEY = "ai-assistant-bot-muted";

const GREET_EVERY_MS = 60_000; // wave + ask once a minute
const FIRST_GREET_MS = 12_000;
const BUBBLE_MS = 7_000;
const NUDGE_BUBBLE_MS = 10_000;
const NUDGE_REFRESH_MS = 120_000;
const WELCOME_KEY = "drmbot-welcome"; // set by the login page, once per login
const WELCOME_BUBBLE_MS = 5_000;
const WELCOME_STEP_MS = 8_000; // each pending item after the welcome
const WELCOME_WAIT_MS = 15_000; // longest wait for the reminders to load

/** App logout dispatches this; the robot acks it and says goodbye, logout waits DRMBOT_FAREWELL_MS. */
export const DRMBOT_FAREWELL_EVENT = "drmbot:farewell";
export const DRMBOT_FAREWELL_MS = 2_200;

/** Personal "needs your attention" items from GET /api/assistant/nudges. */
type Nudge = { key: string; text: string; url: string; count: number; priority: number };
type Bubble = { text: string; url?: string };

async function fetchNudges(): Promise<Nudge[]> {
  const res = await fetch("/api/assistant/nudges", { headers: getAuthHeader(), credentials: "include" });
  if (!res.ok) return [];
  const body = await res.json().catch(() => null);
  return Array.isArray(body?.nudges) ? body.nudges : [];
}
const WALK_MS = 4_500; // time to walk to the new spot
const WALK_EVERY_MIN = 35_000;
const WALK_EVERY_MAX = 55_000;

type Pos = { x: number; y: number };

const clampPos = (p: Pos): Pos => ({
  x: Math.min(Math.max(MARGIN, p.x), window.innerWidth - W - MARGIN),
  y: Math.min(Math.max(TOP_SAFE, p.y), window.innerHeight - H - MARGIN),
});

/** Default spot = bottom-right corner. */
const defaultPos = (): Pos => clampPos({ x: window.innerWidth - W - 24, y: window.innerHeight - H - 24 });

function loadPos(): Pos {
  try {
    const raw = localStorage.getItem(POS_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) return clampPos(p);
    }
  } catch { /* storage unavailable */ }
  return defaultPos();
}

function loadMuted(): boolean {
  try { return localStorage.getItem(MUTE_KEY) === "1"; } catch { return false; }
}

const rand = (a: number, b: number) => a + Math.random() * (b - a);

/** A spot on a different screen edge than the current one (left, right or bottom). */
function nextSpot(cur: Pos): Pos {
  const maxX = window.innerWidth - W - MARGIN;
  const maxY = window.innerHeight - H - MARGIN;
  const side = cur.x <= MARGIN + 4 ? "left" : cur.x >= maxX - 4 ? "right" : cur.y >= maxY - 4 ? "bottom" : "other";
  const sides = (["left", "right", "bottom"] as const).filter((s) => s !== side);
  const pick = sides[Math.floor(Math.random() * sides.length)];
  if (pick === "left") return clampPos({ x: MARGIN, y: rand(window.innerHeight * 0.35, maxY) });
  if (pick === "right") return clampPos({ x: maxX, y: rand(window.innerHeight * 0.35, maxY) });
  return clampPos({ x: rand(window.innerWidth * 0.2, maxX), y: maxY });
}

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const BOT_CSS = `
@keyframes drmbot-breathe { 0%,100% { transform: translateY(0) } 50% { transform: translateY(-3px) } }
@keyframes drmbot-blink { 0%,92%,100% { transform: scaleY(1) } 95% { transform: scaleY(0.1) } }
@keyframes drmbot-glow { 0%,100% { opacity: .55 } 50% { opacity: 1 } }
@keyframes drmbot-wave { 0%,100% { transform: rotate(-150deg) } 50% { transform: rotate(-110deg) } }
@keyframes drmbot-step-a { 0%,100% { transform: translateY(0) } 50% { transform: translateY(-4px) } }
@keyframes drmbot-step-b { 0%,100% { transform: translateY(-4px) } 50% { transform: translateY(0) } }
@keyframes drmbot-bob { 0%,100% { transform: translateY(0) rotate(-3deg) } 50% { transform: translateY(-2px) rotate(3deg) } }
@keyframes drmbot-pop { from { opacity: 0; transform: translateY(6px) scale(.9) } to { opacity: 1; transform: none } }
.drmbot-body { animation: drmbot-breathe 3s ease-in-out infinite; transform-origin: center bottom; }
.drmbot-walking .drmbot-body { animation: drmbot-bob .45s ease-in-out infinite; }
.drmbot-eye { animation: drmbot-blink 4.5s infinite; transform-box: fill-box; transform-origin: center; }
.drmbot-tip { animation: drmbot-glow 1.6s ease-in-out infinite; }
.drmbot-arm-r { transform-box: fill-box; transform-origin: 50% 8%; transition: transform .3s; }
.drmbot-waving .drmbot-arm-r { animation: drmbot-wave .5s ease-in-out infinite; }
.drmbot-leg-a, .drmbot-leg-b { transform-box: fill-box; }
.drmbot-walking .drmbot-leg-a { animation: drmbot-step-a .45s ease-in-out infinite; }
.drmbot-walking .drmbot-leg-b { animation: drmbot-step-b .45s ease-in-out infinite; }
.drmbot-bubble { animation: drmbot-pop .25s ease-out; }
@media (prefers-reduced-motion: reduce) {
  .drmbot-body, .drmbot-eye, .drmbot-tip, .drmbot-waving .drmbot-arm-r,
  .drmbot-walking .drmbot-leg-a, .drmbot-walking .drmbot-leg-b { animation: none !important; }
}
`;

function RobotSvg() {
  return (
    <svg viewBox="0 0 64 76" width={W} height={H} aria-hidden="true" style={{ overflow: "visible" }}>
      <ellipse cx="32" cy="73" rx="16" ry="3" fill="rgba(15,23,42,.18)" />
      <g className="drmbot-body">
        {/* legs */}
        <rect className="drmbot-leg-a" x="23" y="60" width="7" height="10" rx="3.5" fill="hsl(var(--primary))" />
        <rect className="drmbot-leg-b" x="34" y="60" width="7" height="10" rx="3.5" fill="hsl(var(--primary))" />
        {/* left arm */}
        <rect x="12" y="45" width="7" height="14" rx="3.5" fill="hsl(var(--primary))" />
        {/* body */}
        <rect x="19" y="42" width="26" height="20" rx="8" fill="hsl(var(--primary))" />
        <circle cx="32" cy="52" r="3.2" fill="#22d3ee" className="drmbot-tip" />
        {/* right arm (waves) */}
        <rect className="drmbot-arm-r" x="45" y="45" width="7" height="14" rx="3.5" fill="hsl(var(--primary))" />
        {/* antenna */}
        <line x1="32" y1="10" x2="32" y2="3" stroke="hsl(var(--primary))" strokeWidth="2.5" strokeLinecap="round" />
        <circle className="drmbot-tip" cx="32" cy="3" r="3.2" fill="#facc15" />
        {/* head */}
        <rect x="10" y="9" width="44" height="32" rx="13" fill="hsl(var(--primary))" />
        <rect x="6" y="20" width="5" height="10" rx="2.5" fill="hsl(var(--primary))" />
        <rect x="53" y="20" width="5" height="10" rx="2.5" fill="hsl(var(--primary))" />
        <rect x="15" y="15" width="34" height="20" rx="9" fill="#0f172a" />
        <ellipse className="drmbot-eye" cx="25" cy="23.5" rx="3.4" ry="3.8" fill="#67e8f9" />
        <ellipse className="drmbot-eye" cx="39" cy="23.5" rx="3.4" ry="3.8" fill="#67e8f9" />
        <path d="M26.5 29 Q32 33.5 37.5 29" stroke="#67e8f9" strokeWidth="2" fill="none" strokeLinecap="round" />
        <circle cx="19.5" cy="30" r="1.8" fill="#f472b6" opacity=".7" />
        <circle cx="44.5" cy="30" r="1.8" fill="#f472b6" opacity=".7" />
      </g>
    </svg>
  );
}

export function AIAssistantButton({ userName, userRole, authed = true }: { userName?: string; userRole?: string; authed?: boolean } = {}) {
  const [, navigate] = useLocation();
  const [isOpen, setIsOpen] = useState(false);
  const [hasOpenedOnce, setHasOpenedOnce] = useState(false);
  // Draggable: press and move to reposition anywhere on screen; a press without
  // movement still opens the assistant. Position is remembered per browser.
  const [pos, setPos] = useState<Pos>(loadPos);
  const drag = useRef<{ startX: number; startY: number; origin: Pos; moved: boolean } | null>(null);

  const [walking, setWalking] = useState(false);
  const [facingLeft, setFacingLeft] = useState(false);
  const [waving, setWaving] = useState(false);
  const [bubble, setBubble] = useState<Bubble | null>(null);
  const [muted, setMuted] = useState(loadMuted);
  const [hovered, setHovered] = useState(false);

  // Refs so the timers always see the latest values without re-arming.
  const busy = useRef(false);
  busy.current = isOpen || hovered || !!drag.current;
  const posRef = useRef(pos);
  posRef.current = pos;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  const firstName = (userName || "").trim().split(/\s+/)[0] || "";

  // What this user should be reminded about (tasks, meetings, approvals...).
  const { data: nudges = [], isFetched: nudgesLoaded } = useQuery({
    queryKey: ["assistant-nudges", userRole || ""],
    queryFn: fetchNudges,
    refetchInterval: NUDGE_REFRESH_MS,
    refetchIntervalInBackground: false,
    staleTime: 60_000,
    retry: false,
    enabled: authed,
  });
  const nudgesRef = useRef<Nudge[]>(nudges);
  nudgesRef.current = nudges;
  const nudgeIdx = useRef(0);
  const prevCounts = useRef<Record<string, number> | null>(null);
  const nudgesLoadedRef = useRef(nudgesLoaded);
  nudgesLoadedRef.current = nudgesLoaded;
  // True while the after-login welcome runs, so the regular greeting waits.
  const welcoming = useRef(false);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const hoveredRef = useRef(hovered);
  hoveredRef.current = hovered;

  useEffect(() => {
    const onResize = () => setPos((p) => clampPos(p));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const speak = useCallback((text: string) => {
    if (mutedRef.current) return;
    try {
      const synth = window.speechSynthesis;
      if (!synth) return;
      synth.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "en-US";
      u.rate = 1;
      u.pitch = 1.35;
      const voice = synth.getVoices().find((v) => /en[-_](US|GB)/i.test(v.lang) && /female|samantha|zira|google us/i.test(v.name))
        || synth.getVoices().find((v) => /^en/i.test(v.lang));
      if (voice) u.voice = voice;
      synth.speak(u);
    } catch { /* speech not available */ }
  }, []);

  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const say = useCallback((b: Bubble, ms: number) => {
    setWaving(true);
    setBubble(b);
    speak(b.text);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => { setWaving(false); setBubble(null); }, ms);
  }, [speak]);
  // Logout / unmount: stop any pending bubble right away; the goodbye may still be speaking.
  const sayingGoodbye = useRef(false);
  useEffect(() => () => {
    clearTimeout(hideTimer.current);
    if (sayingGoodbye.current) return;
    try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
  }, []);

  // Logout: say "Allah Hafiz" (the app waits DRMBOT_FAREWELL_MS before logging out).
  useEffect(() => {
    const onFarewell = (e: Event) => {
      const detail = (e as CustomEvent<{ ack: boolean }>).detail;
      if (detail) detail.ack = true;
      welcoming.current = false;
      sayingGoodbye.current = true;
      setIsOpen(false);
      say({ text: `Allah Hafiz${firstName ? ` ${firstName}` : ""}! Take care, see you soon.` }, DRMBOT_FAREWELL_MS + 1_000);
    };
    window.addEventListener(DRMBOT_FAREWELL_EVENT, onFarewell);
    return () => window.removeEventListener(DRMBOT_FAREWELL_EVENT, onFarewell);
  }, [firstName, say]);

  // After a login: welcome the user, then go through the pending items one by one.
  // Waits while the user hovers the bubble; stops when the assistant opens.
  useEffect(() => {
    let fresh = false;
    try {
      fresh = sessionStorage.getItem(WELCOME_KEY) === "1";
      sessionStorage.removeItem(WELCOME_KEY);
    } catch { /* storage unavailable */ }
    if (!fresh) return;
    welcoming.current = true;
    let t: ReturnType<typeof setTimeout>;
    let stopped = false;
    const startedAt = Date.now();
    const later = (fn: () => void, ms: number) => { t = setTimeout(fn, ms); };
    const step = (i: number) => {
      if (stopped || !welcoming.current) return;
      if (isOpenRef.current) { welcoming.current = false; return; }
      if (hoveredRef.current || document.hidden) { later(() => step(i), 1_000); return; }
      const list = nudgesRef.current;
      if (i === 0) {
        if (!nudgesLoadedRef.current && Date.now() - startedAt < WELCOME_WAIT_MS) { later(() => step(0), 500); return; }
        const total = list.length;
        const tail = total === 0
          ? " You have nothing pending right now. Have a great day!"
          : ` You have ${total} pending ${total === 1 ? "item" : "items"}, let me remind you.`;
        say({ text: `Assalam-o-Alaikum${firstName ? ` ${firstName}` : ""}! Welcome to DRM.${tail}` }, WELCOME_BUBBLE_MS + 2_000);
        if (total === 0) { welcoming.current = false; return; }
        later(() => step(1), WELCOME_BUBBLE_MS + 2_000);
        return;
      }
      const n = list[i - 1];
      if (!n) { welcoming.current = false; nudgeIdx.current = list.length; return; }
      say({ text: n.text, url: n.url }, WELCOME_STEP_MS);
      later(() => step(i + 1), WELCOME_STEP_MS + 600);
    };
    later(() => step(0), 1_200);
    return () => { stopped = true; clearTimeout(t); welcoming.current = false; };
    // runs once per mount (= once per login)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Wave once a minute: go through this user's reminders one by one, and after
  // the last one just offer help; with nothing pending it only offers help.
  useEffect(() => {
    const greet = () => {
      if (busy.current || document.hidden || welcoming.current) return;
      const list = nudgesRef.current;
      const hi = `Hi${firstName ? ` ${firstName}` : ""}!`;
      const i = nudgeIdx.current;
      nudgeIdx.current = list.length ? (i + 1) % (list.length + 1) : 0;
      if (list.length && i < list.length) {
        const n = list[i];
        say({ text: i === 0 ? `${hi} ${n.text}` : n.text, url: n.url }, NUDGE_BUBBLE_MS);
      } else {
        say({ text: `${hi} Is there anything for me? Can I help you?` }, BUBBLE_MS);
      }
    };
    const first = setTimeout(greet, FIRST_GREET_MS);
    const every = setInterval(greet, GREET_EVERY_MS);
    return () => { clearTimeout(first); clearInterval(every); };
  }, [firstName, say]);

  // Something new arrived (new notification, new approval, ...) → tell right away.
  useEffect(() => {
    const counts: Record<string, number> = {};
    for (const n of nudges) counts[n.key] = n.count;
    const prev = prevCounts.current;
    prevCounts.current = counts;
    if (!prev) return; // first load: the regular greeting covers it
    const fresh = nudges.find((n) => n.count > (prev[n.key] ?? 0));
    if (fresh && !busy.current && !document.hidden && !welcoming.current) {
      say({ text: `${firstName ? `${firstName}, ` : ""}${fresh.text}`, url: fresh.url }, NUDGE_BUBBLE_MS);
    }
  }, [nudges, firstName, say]);

  const openNudge = (url: string) => {
    setBubble(null);
    setWaving(false);
    try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
    navigate(url === "home" ? getRoleHome(userRole || "") : url);
  };

  // Walk to another side of the screen now and then.
  useEffect(() => {
    if (reducedMotion()) return;
    let t: ReturnType<typeof setTimeout>;
    let stop: ReturnType<typeof setTimeout>;
    const schedule = () => {
      t = setTimeout(() => {
        if (!busy.current && !document.hidden && !welcoming.current && !sayingGoodbye.current) {
          const to = nextSpot(posRef.current);
          setFacingLeft(to.x < posRef.current.x);
          setBubble(null);
          setWaving(false);
          setWalking(true);
          setPos(to);
          stop = setTimeout(() => {
            setWalking(false);
            try { localStorage.setItem(POS_KEY, JSON.stringify(to)); } catch { /* storage unavailable */ }
          }, WALK_MS);
        }
        schedule();
      }, rand(WALK_EVERY_MIN, WALK_EVERY_MAX));
    };
    schedule();
    return () => { clearTimeout(t); clearTimeout(stop); };
  }, []);

  // Stop talking when the assistant opens.
  useEffect(() => {
    if (isOpen) {
      setBubble(null);
      setWaving(false);
      try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
    }
  }, [isOpen]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    drag.current = { startX: e.clientX, startY: e.clientY, origin: pos, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) < 5) return;
    d.moved = true;
    setWalking(false);
    setPos(clampPos({ x: d.origin.x + dx, y: d.origin.y + dy }));
  };
  const openAssistant = () => {
    setIsOpen((o) => !o);
    setHasOpenedOnce(true);
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    if (!d) return;
    if (d.moved) {
      try { localStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch { /* storage unavailable */ }
      return;
    }
    openAssistant();
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    try { localStorage.setItem(MUTE_KEY, next ? "1" : "0"); } catch { /* storage unavailable */ }
    if (next) { try { window.speechSynthesis?.cancel(); } catch { /* ignore */ } }
  };

  // Bubble sits above the robot (below it when the robot is near the top), aligned to the open side.
  const bubbleBelow = pos.y < 150;
  const alignRight = pos.x > window.innerWidth / 2;

  const buttonContent = (
    <>
      <style>{BOT_CSS}</style>
      <div
        className={`fixed select-none ${walking ? "drmbot-walking" : ""} ${waving ? "drmbot-waving" : ""}`}
        style={{
          left: pos.x,
          top: pos.y,
          width: W,
          height: H,
          zIndex: 9999,
          transition: walking ? `left ${WALK_MS}ms linear, top ${WALK_MS}ms linear` : "none",
        }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        {bubble && !isOpen && (
          <div
            className="drmbot-bubble absolute w-[230px] rounded-2xl border border-slate-200 bg-white px-3 py-2.5 text-[13px] font-medium text-slate-700 shadow-xl dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            style={{
              [bubbleBelow ? "top" : "bottom"]: H + 6,
              [alignRight ? "right" : "left"]: 0,
            } as React.CSSProperties}
            role="status"
          >
            <button type="button" className="block w-full pr-10 text-left hover:text-primary" onClick={openAssistant}>
              {bubble.text}
            </button>
            {bubble.url && (
              <button
                type="button"
                onClick={() => openNudge(bubble.url!)}
                className="mt-2 inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground hover:opacity-90"
              >
                Open <ArrowRight className="h-3 w-3" />
              </button>
            )}
            <div className="absolute right-1.5 top-1.5 flex gap-0.5">
              <button
                type="button"
                onClick={toggleMute}
                title={muted ? "Turn voice on" : "Mute voice"}
                aria-label={muted ? "Turn voice on" : "Mute voice"}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800"
              >
                {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => { setBubble(null); setWaving(false); try { window.speechSynthesis?.cancel(); } catch { /* ignore */ } }}
                title="Close"
                aria-label="Close"
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
        <div
          className="h-full w-full cursor-grab touch-none active:cursor-grabbing drop-shadow-lg"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => { drag.current = null; }}
          title="AI Assistant — click to chat, drag to move"
          aria-label="Open AI assistant"
          role="button"
          data-testid="button-open-ai-assistant"
          style={{ transform: facingLeft ? "scaleX(-1)" : undefined }}
        >
          <RobotSvg />
        </div>
      </div>

      {hasOpenedOnce && (
        <Suspense fallback={null}>
          <CopilotPanel isOpen={isOpen} onClose={() => setIsOpen(false)} />
        </Suspense>
      )}
    </>
  );

  return createPortal(buttonContent, document.body);
}
