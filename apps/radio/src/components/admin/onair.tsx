"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { timecode } from "@/components/admin/ui";

/**
 * Now playing and what comes next, ticking locally against the server clock.
 *
 * The counters never wait for the network: the offset against the browser clock
 * is taken once, the playhead is derived from the item list on every tick, and
 * router.refresh() follows an item boundary (plus a slow floor) only to fetch
 * fresh rows. An operator with a machine clock ninety seconds out still sees the
 * real remaining time, which is the number they act on.
 */

export interface AirItem {
  id: string;
  title: string;
  artist: string | null;
  /** Plain kind word from plain.ts, server-provided. */
  kindWord: string;
  startAtMs: number;
  durationMs: number;
}

const REFRESH_FLOOR_MS = 20_000;
const REFRESH_COOLDOWN_MS = 2_000;

export function OnAir({ serverNowMs, items }: { serverNowMs: number; items: AirItem[] }) {
  const router = useRouter();
  const [now, setNow] = useState(serverNowMs);
  const offset = useRef(0);
  const lastRefresh = useRef(serverNowMs);

  useEffect(() => {
    offset.current = serverNowMs - Date.now();
    lastRefresh.current = Date.now() + offset.current;
  }, [serverNowMs]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() + offset.current), 250);
    return () => clearInterval(id);
  }, []);

  const current = items.find((i) => i.startAtMs <= now && now < i.startAtMs + i.durationMs) ?? null;
  const upNext = items.filter((i) => i.startAtMs > now).slice(0, 5);

  useEffect(() => {
    const since = now - lastRefresh.current;
    const end = current ? current.startAtMs + current.durationMs : upNext[0]?.startAtMs ?? 0;
    const pastBoundary = end > 0 && now >= end;
    if ((pastBoundary && since > REFRESH_COOLDOWN_MS) || since > REFRESH_FLOOR_MS) {
      lastRefresh.current = now;
      router.refresh();
    }
  }, [now, current, upNext, router]);

  const remaining = current ? Math.max(0, current.startAtMs + current.durationMs - now) : 0;
  const pct =
    current && current.durationMs > 0
      ? Math.min(100, Math.max(0, ((now - current.startAtMs) / current.durationMs) * 100))
      : 0;

  /** "in 2 min", "in 40 s": how a person says it, never a timestamp. */
  const inWords = (startAtMs: number): string => {
    const ms = Math.max(0, startAtMs - now);
    if (ms < 90_000) return `in ${Math.max(1, Math.round(ms / 1000))} s`;
    return `in ${Math.round(ms / 60_000)} min`;
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="adm-card p-5">
        {current ? (
          <>
            <div className="adm-faint text-xs">{current.kindWord} playing now</div>
            <div className="mt-1 truncate text-3xl font-semibold">{current.title}</div>
            {current.artist && <div className="adm-dim truncate text-lg">{current.artist}</div>}
            <div className="mt-4 flex items-center gap-3">
              <div className="gf-meter flex-1">
                <div className="gf-meter-fill" style={{ width: `${pct}%` }} />
              </div>
              <span className="gf-timecode adm-dim shrink-0 text-sm">{timecode(remaining)} left</span>
            </div>
          </>
        ) : (
          <div className="py-4 text-center">
            <div className="adm-warn text-xl font-semibold">Nothing playing</div>
            <div className="adm-faint mt-1 text-sm">
              {upNext[0] ? `The next item starts ${inWords(upNext[0].startAtMs)}.` : "Nothing is scheduled ahead."}
            </div>
          </div>
        )}
      </div>

      {upNext.length > 0 && (
        <div className="adm-card">
          <div className="adm-panel-head">
            <span className="adm-section-title">Up next</span>
          </div>
          <div className="px-4 py-1">
            {upNext.map((i) => (
              <div key={i.id} className="adm-readout">
                <span className="min-w-0 truncate">
                  {i.title}
                  {i.artist && <span className="adm-dim"> · {i.artist}</span>}
                  <span className="adm-faint text-xs"> · {i.kindWord.toLowerCase()}</span>
                </span>
                <span className="adm-num adm-faint shrink-0 text-xs">{inWords(i.startAtMs)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
