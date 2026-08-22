"use client";

/**
 * A tiny client-side store for the header's live status (wallet balance +
 * unread notifications). One fetch loop feeds every subscribed component via
 * useSyncExternalStore. Refreshes on: window focus, a 30s visible-tab
 * interval, and explicit pings after actions that move money or read
 * notifications (pingStatus()). Server-rendered initial values remain the
 * fallback until the first fetch lands.
 */

export interface LiveStatus {
  balance: string | null;
  unread: number | null;
}

const EMPTY: LiveStatus = { balance: null, unread: null };

let state: LiveStatus = EMPTY;
const subscribers = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let inFlight = false;

const POLL_MS = 30_000;

async function fetchStatus(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    const res = await fetch("/api/me/status", { cache: "no-store" });
    if (!res.ok) return; // signed out or transient error: keep showing server values
    const data = (await res.json()) as { balance?: string; unread?: number };
    if (typeof data.balance !== "string" || typeof data.unread !== "number") return;
    if (state.balance === data.balance && state.unread === data.unread) return;
    state = { balance: data.balance, unread: data.unread };
    subscribers.forEach((cb) => cb());
  } catch {
    // Network blip: the next focus/interval/ping retries.
  } finally {
    inFlight = false;
  }
}

/** Refresh the header status now (call after purchases, transfers, mark-read). */
export function pingStatus(): void {
  void fetchStatus();
}

function ensureLoop(): void {
  if (timer != null) return;
  timer = setInterval(() => {
    if (document.visibilityState === "visible") void fetchStatus();
  }, POLL_MS);
  window.addEventListener("focus", pingStatus);
}

export function subscribeStatus(cb: () => void): () => void {
  subscribers.add(cb);
  ensureLoop();
  return () => {
    subscribers.delete(cb);
  };
}

export function getStatus(): LiveStatus {
  return state;
}

export function getServerStatus(): LiveStatus {
  return EMPTY;
}
