import { useEffect, useRef } from "react";
import { toast } from "@/hooks/use-toast";

/**
 * Auto logout after 45 minutes without user activity (2026-12-22).
 * Only real input counts (mouse, keys, clicks, scroll, touch), not background API polling.
 * The last activity time is kept in localStorage, so every open tab shares it: work in
 * one tab keeps the others signed in, and a browser reopened after 45 idle minutes logs out.
 */
export const IDLE_LOGOUT_MS = 45 * 60 * 1000;
const WARN_BEFORE_MS = 60 * 1000;
const CHECK_EVERY_MS = 15 * 1000;
const WRITE_THROTTLE_MS = 10 * 1000;
export const LAST_ACTIVITY_KEY = "drmLastActivity";

/** Call on a fresh login so a stale time from an earlier visit does not log the user out. */
export function markUserActivity(): void {
  try {
    localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
  } catch {
    /* storage blocked: the in-memory time still works */
  }
}

function readLastActivity(fallback: number): number {
  try {
    const v = Number(localStorage.getItem(LAST_ACTIVITY_KEY));
    return Number.isFinite(v) && v > 0 ? Math.max(v, fallback) : fallback;
  } catch {
    return fallback;
  }
}

export function useIdleLogout(enabled: boolean, onIdle: () => void): void {
  const onIdleRef = useRef(onIdle);
  onIdleRef.current = onIdle;

  useEffect(() => {
    if (!enabled) return;
    let localLast = 0;
    let lastWrite = 0;
    let warned = false;
    let done = false;

    const markActive = () => {
      const now = Date.now();
      localLast = now;
      warned = false;
      if (now - lastWrite >= WRITE_THROTTLE_MS) {
        lastWrite = now;
        markUserActivity();
      }
    };

    const check = () => {
      if (done) return;
      const idle = Date.now() - readLastActivity(localLast);
      if (idle >= IDLE_LOGOUT_MS) {
        done = true;
        onIdleRef.current();
      } else if (idle >= IDLE_LOGOUT_MS - WARN_BEFORE_MS && !warned) {
        warned = true;
        toast({
          title: "You will be logged out in 1 minute",
          description: "No activity for 44 minutes. Move the mouse or press a key to stay signed in.",
        });
      }
    };

    // No time stored yet (first visit): start the clock now.
    if (!readLastActivity(0)) markActive();
    // Opened after a long gap (browser closed / laptop asleep): log out right away.
    check();
    if (done) return;

    const events: (keyof WindowEventMap)[] = ["mousemove", "mousedown", "keydown", "wheel", "scroll", "touchstart"];
    events.forEach((e) => window.addEventListener(e, markActive, { passive: true, capture: true }));
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(check, CHECK_EVERY_MS);

    return () => {
      done = true;
      events.forEach((e) => window.removeEventListener(e, markActive, { capture: true }));
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [enabled]);
}
