"use client";

/**
 * Theme preference (light / dark / follow-system), shared via
 * useSyncExternalStore. Persisted per-browser in localStorage under the same
 * key the pre-paint script in app/layout.tsx reads, so a reload paints the
 * right theme before hydration. "system" stores nothing and tracks the OS.
 */

export type ThemePref = "system" | "light" | "dark";

const KEY = "gnomestack:theme";

let pref: ThemePref = "system";
let loaded = false;
let watchingSystem = false;
const subscribers = new Set<() => void>();

function loadOnce(): void {
  if (loaded) return;
  loaded = true;
  try {
    const v = localStorage.getItem(KEY);
    pref = v === "light" || v === "dark" ? v : "system";
  } catch {}
}

function apply(): void {
  const dark = pref === "dark" || (pref === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  if (dark) document.documentElement.dataset.theme = "dark";
  else delete document.documentElement.dataset.theme;
}

function watchSystemOnce(): void {
  if (watchingSystem) return;
  watchingSystem = true;
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (pref === "system") apply();
  });
}

export function setThemePref(next: ThemePref): void {
  loadOnce();
  pref = next;
  try {
    if (next === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, next);
  } catch {}
  apply();
  subscribers.forEach((cb) => cb());
}

export function subscribeTheme(cb: () => void): () => void {
  loadOnce();
  watchSystemOnce();
  subscribers.add(cb);
  return () => {
    subscribers.delete(cb);
  };
}

export function getThemePref(): ThemePref {
  loadOnce();
  return pref;
}

export function getServerThemePref(): ThemePref {
  return "system";
}
