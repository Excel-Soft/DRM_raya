// After a new deploy the old hashed chunks are deleted, so a tab that was open
// before the deploy fails on its next lazy page import ("Failed to fetch
// dynamically imported module"). Reloading picks up the new index.html and the
// new chunk names. Guarded so a genuinely broken chunk can't cause a reload loop.

const RELOAD_KEY = "drm:chunk-reload-at";
const MIN_INTERVAL_MS = 30_000;

export function isChunkLoadError(error: unknown): boolean {
  const msg = String((error as any)?.message ?? error ?? "");
  return (
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /error loading dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg) ||
    /Loading (CSS )?chunk [\w-]+ failed/i.test(msg) ||
    /Unable to preload CSS/i.test(msg)
  );
}

/** Reloads once per 30s window. Returns true when a reload was triggered. */
export function reloadForNewBuild(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last < MIN_INTERVAL_MS) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // storage unavailable — still reload once
  }
  window.location.reload();
  return true;
}

export function installChunkReloadHandler() {
  if (typeof window === "undefined") return;
  // Vite fires this when a dynamic import's preload fails.
  window.addEventListener("vite:preloadError", (event) => {
    if (reloadForNewBuild()) event.preventDefault();
  });
  window.addEventListener("unhandledrejection", (event) => {
    if (isChunkLoadError(event.reason)) reloadForNewBuild();
  });
}
