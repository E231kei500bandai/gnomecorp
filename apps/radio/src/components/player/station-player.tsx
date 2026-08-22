"use client";

import { formatTimecode } from "@/components/ui";
import { useStation, type Line } from "./use-station";

/**
 * The station player, drawn as the radio it is: glass display, tuner band, one
 * knob, a grille. Everything on the glass is a readout of what the shared log says
 * is happening, so there is nothing here a listener has to decide beyond the knob.
 *
 * A title is text, never a link. The station publishes no track, artist or history
 * pages, so there is nowhere for a listener to go.
 */

function kindLabel(kind: string): string {
  return kind.toLowerCase().replace(/_/g, " ");
}

/** The needle position through the current item, clamped so a drifted clock can
 *  never park it off the end of the band. */
function needlePct(elapsedMs: number, durationMs: number): number {
  if (durationMs <= 0) return 0;
  return Math.min(100, Math.max(0, (elapsedMs / durationMs) * 100));
}

function GlassNow({ line, elapsedMs }: { line: Line; elapsedMs: number }) {
  const remainingMs = Math.max(0, line.durationMs - elapsedMs);
  return (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <span className="rf-glow-faint text-[0.62rem] uppercase tracking-widest">{kindLabel(line.kind)}</span>
        <span className="rf-glow-faint gf-timecode text-[0.68rem]">{formatTimecode(elapsedMs)}</span>
      </div>
      <div className="rf-glow mt-1 truncate text-lg leading-snug" title={line.title ?? undefined}>
        {line.title ?? kindLabel(line.kind)}
      </div>
      <div className="rf-glow-dim h-5 truncate text-sm">{line.artist ?? ""}</div>
      <div className="rf-band mt-2">
        <span className="rf-needle" style={{ left: `${needlePct(elapsedMs, line.durationMs)}%` }} />
      </div>
      <div className="mt-1 flex justify-end">
        <span className="rf-glow-faint gf-timecode text-[0.68rem]">-{formatTimecode(remainingMs)}</span>
      </div>
    </>
  );
}

/** The glass with nothing to read: station name and a resting band. */
function GlassIdle({ stationName, label, sweep }: { stationName: string; label: string; sweep?: boolean }) {
  return (
    <>
      <div className="rf-glow-dim truncate text-lg uppercase tracking-widest">{stationName}</div>
      <div className="rf-band mt-3">
        {sweep ? <span className="rf-needle rf-needle-sweep" /> : <span className="rf-needle" style={{ left: "8%" }} />}
      </div>
      <div className="rf-glow-faint mt-2 text-[0.68rem] uppercase tracking-widest">{label}</div>
    </>
  );
}

export function StationPlayer({
  stationName,
  variant = "full",
}: {
  stationName: string;
  variant?: "full" | "popout";
}) {
  const station = useStation(stationName);
  const { phase, source, now, next, elapsedMs, listeners, level, canSetLevel } = station;

  const running = phase === "on" || phase === "starting";
  const live = phase === "on" && source === "live" && Boolean(now);

  const toggle = () => {
    if (running) station.stop();
    else void station.tuneIn();
  };

  return (
    <section className={`rf-unit ${variant === "popout" ? "" : "sm:px-6"}`} aria-label={stationName}>
      <div className="flex items-center justify-between gap-3">
        <span className="rf-brand">{stationName}</span>
        <span className="flex items-center gap-2">
          <span className="rf-silk">on air</span>
          <span className={`gf-lamp ${live ? "gf-lamp-live" : ""}`} aria-hidden />
        </span>
      </div>

      <div className="rf-glass mt-3 px-4 pb-3 pt-3">
        {phase === "on" && now ? (
          <GlassNow line={now} elapsedMs={elapsedMs} />
        ) : phase === "on" && source === "off" ? (
          <GlassIdle stationName={stationName} label="off air" />
        ) : phase === "on" ? (
          <GlassIdle stationName={stationName} label="silence" />
        ) : phase === "starting" ? (
          <GlassIdle stationName={stationName} label="tuning" sweep />
        ) : phase === "blocked" ? (
          <GlassIdle stationName={stationName} label="blocked, press listen" />
        ) : (
          <GlassIdle stationName={stationName} label="standby" />
        )}

        <div className="mt-2 flex min-h-4 items-baseline justify-between gap-3 border-t border-[rgba(255,182,56,0.14)] pt-2">
          <span className="rf-glow-faint min-w-0 truncate text-[0.68rem]">
            {phase === "on" && source === "fallback" ? (
              <span className="uppercase tracking-widest">evergreen loop</span>
            ) : phase === "on" && next ? (
              <>
                <span className="uppercase tracking-widest">next </span>
                {next.title ?? kindLabel(next.kind)}
                {next.artist ? `, ${next.artist}` : ""}
              </>
            ) : null}
          </span>
          {phase === "on" && (
            <span className="rf-glow-faint gf-num shrink-0 text-[0.68rem]">{listeners} listening</span>
          )}
        </div>
      </div>

      <div className="mt-4 flex items-center gap-5">
        <div className="flex flex-col items-center gap-1.5">
          <button
            type="button"
            className="rf-knob"
            data-on={running}
            onClick={toggle}
            aria-pressed={running}
            aria-label={running ? "Stop" : "Listen"}
          >
            <span className="rf-knob-face">
              <span className="rf-knob-notch" />
            </span>
            <span className="rf-knob-dot" />
          </button>
          <span className="rf-silk">{running ? "stop" : "listen"}</span>
        </div>

        <div className="flex min-w-0 flex-1 flex-col justify-center gap-3 self-stretch">
          {canSetLevel && (
            <label className="flex items-center gap-3">
              <span className="rf-silk">level</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={level}
                onChange={(e) => station.setLevel(Number(e.target.value))}
                className="rf-fader"
                aria-label="Level"
              />
            </label>
          )}
          <div className="rf-grille min-h-9 flex-1" aria-hidden />
        </div>
      </div>
    </section>
  );
}
