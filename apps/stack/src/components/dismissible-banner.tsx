"use client";

import { useCallback, useReducer, useSyncExternalStore } from "react";

/**
 * Client shell that lets a server-rendered banner be dismissed for the rest of
 * the browser session (sessionStorage, so it returns next visit - these banners
 * are onboarding nudges, not noise to silence forever). useSyncExternalStore
 * keeps the server render (never dismissed) and the client state in sync without
 * a hydration mismatch.
 */
export function DismissibleBanner({ storageKey, children }: { storageKey: string; children: React.ReactNode }) {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const subscribe = useCallback(() => () => {}, []);
  const dismissed = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return sessionStorage.getItem(storageKey) === "1";
      } catch {
        return false;
      }
    },
    () => false,
  );

  if (dismissed) return null;
  return (
    <div className="relative">
      {children}
      <button
        type="button"
        aria-label="Dismiss"
        title="Hide for this session"
        onClick={() => {
          try {
            sessionStorage.setItem(storageKey, "1");
          } catch {}
          bump();
        }}
        className="absolute top-1.5 right-2 text-[var(--gf-muted)] hover:text-[var(--gf-text)] text-sm leading-none px-1"
      >
        ✕
      </button>
    </div>
  );
}
