"use client";

import { useState, useSyncExternalStore } from "react";
import { auditionUrlAction } from "@/app/admin/actions";

/**
 * The studio audition channel: one shared element, one thing playing at a time,
 * startable from any row anywhere. A cart wall's first verb is hearing the cart,
 * so the button sits beside every title and stopping is the same key as starting.
 * Starting a second cart replaces the first, the way punching a new cart does.
 */

let el: HTMLAudioElement | null = null;
let playingId: string | null = null;
const subs = new Set<() => void>();

function emit() {
  for (const f of subs) f();
}
function subscribe(f: () => void) {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
}

function channel(): HTMLAudioElement {
  if (!el) {
    el = new Audio();
    el.preload = "none";
    const clear = () => {
      playingId = null;
      emit();
    };
    el.addEventListener("ended", clear);
    el.addEventListener("error", clear);
  }
  return el;
}

export function stopAudition() {
  el?.pause();
  playingId = null;
  emit();
}

export function AuditionButton({ trackId, disabled }: { trackId: string; disabled?: boolean }) {
  const active = useSyncExternalStore(
    subscribe,
    () => playingId === trackId,
    () => false,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = async () => {
    if (active) {
      stopAudition();
      return;
    }
    setBusy(true);
    setError(null);
    const res = await auditionUrlAction(trackId);
    setBusy(false);
    if ("error" in res) {
      setError(res.error);
      return;
    }
    const a = channel();
    a.src = res.url;
    playingId = trackId;
    emit();
    a.play().catch(() => stopAudition());
  };

  return (
    <button
      type="button"
      onClick={() => void toggle()}
      disabled={disabled || busy}
      aria-label={active ? "Stop" : "Play"}
      title={error ?? (active ? "Stop" : "Play")}
      className={`adm-btn px-2 py-0 leading-5 ${error ? "adm-neg" : active ? "adm-warn" : ""}`}
    >
      {busy ? ".." : active ? "■" : "▸"}
    </button>
  );
}
