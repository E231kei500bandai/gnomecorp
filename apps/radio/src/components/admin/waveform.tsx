"use client";

import { useActionState, useCallback, useEffect, useRef, useState } from "react";
import { AdmSubmit, Msg, type AdminAction, type AdminActionState } from "@/components/admin/forms";
import { timecode } from "@/components/admin/ui";

/**
 * The cue point editor.
 *
 * It draws the peaks file the render pipeline produced: interleaved int8 [min, max]
 * per bucket, mono, at whatever bucket length falls out of the file length against
 * the measured duration (8 kHz over 512 samples is 64 ms, but the bucket length is
 * derived rather than assumed, so a re-render at a different resolution still lines
 * up).
 *
 * Saving sets markersVerifiedAt. That column is the difference between "a detector
 * guessed this" and "someone watched the waveform and agreed", and the second is
 * what the compiler needs before it will right-align a talkover against the post.
 *
 * The peaks object is fetched straight from the bucket URL. Audio and peak bytes
 * never pass through a route handler, which is the rule the whole storage design
 * rests on.
 */

const MARKERS = [
  { key: "cueInMs", label: "Starts", colour: "var(--gf-accent)", hint: "Where playback starts. Usually 0." },
  { key: "introMs", label: "Vocals come in", colour: "var(--gf-onair)", hint: "The DJ can talk up to this point and no further. 0 means the song starts at full tilt." },
  { key: "outroMs", label: "Fade begins", colour: "var(--gf-warn)", hint: "Where the ending starts." },
  { key: "cueOutMs", label: "Ends", colour: "var(--gf-accent)", hint: "Where the track is over." },
] as const;

type MarkerKey = (typeof MARKERS)[number]["key"];

/**
 * Canvas colours, as design tokens plus a literal fallback.
 *
 * A 2D context cannot parse var(), and assigning an unparseable value to fillStyle
 * is silently ignored rather than throwing, so the previous colour stays and the
 * whole waveform draws in the default black. On a nearly black card that reads as a
 * broken editor. The tokens are read off the computed style, which resolves a token
 * defined as another token, and the literal is what paints if a token is ever
 * renamed out from under this file.
 */
const PALETTE: Record<string, [token: string, fallback: string]> = {
  wave: ["--adm-accent", "#f5a524"],
  axis: ["--adm-border-2", "#35353f"],
  head: ["--adm-text", "#ecedf1"],
  cueInMs: ["--gf-accent", "#7aa2ff"],
  introMs: ["--gf-onair", "#ff5145"],
  outroMs: ["--gf-warn", "#f5b73d"],
  cueOutMs: ["--gf-accent", "#7aa2ff"],
};

export interface MarkerValues {
  cueInMs: number;
  introMs: number;
  outroMs: number | null;
  cueOutMs: number | null;
}

const HEIGHT = 150;
const HIT_PX = 7;
const EMPTY: AdminActionState = {};

export function WaveformEditor({
  trackId,
  durationMs,
  peaksUrl,
  audioUrl,
  initial,
  endType,
  coldIntro,
  action,
  readOnly,
}: {
  trackId: string;
  durationMs: number;
  peaksUrl: string | null;
  audioUrl: string | null;
  initial: MarkerValues;
  endType: string;
  coldIntro: boolean;
  action: AdminAction;
  readOnly: boolean;
}) {
  const [state, formAction] = useActionState(action, EMPTY);
  const [values, setValues] = useState<MarkerValues>(initial);
  const [selected, setSelected] = useState<MarkerKey>("introMs");
  const [peaks, setPeaks] = useState<Int8Array | null>(null);
  const [peaksError, setPeaksError] = useState<string | null>(null);
  const [view, setView] = useState({ start: 0, span: Math.max(1000, durationMs) });
  const [playhead, setPlayhead] = useState<number | null>(null);
  const [ink, setInk] = useState<Record<string, string>>({});

  const canvas = useRef<HTMLCanvasElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const dragging = useRef<MarkerKey | null>(null);

  // --- peaks ---

  useEffect(() => {
    if (!peaksUrl) return;
    let live = true;
    fetch(peaksUrl)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`peaks ${r.status}`))))
      .then((buf) => live && setPeaks(new Int8Array(buf)))
      .catch((e: Error) => live && setPeaksError(e.message));
    return () => {
      live = false;
    };
  }, [peaksUrl]);

  // --- colours ---

  // Re-read on a scheme change, because the light palette is a different set of values.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const resolve = () => {
      const style = getComputedStyle(el);
      const out: Record<string, string> = {};
      for (const [key, [token, fallback]] of Object.entries(PALETTE)) {
        out[key] = style.getPropertyValue(token).trim() || fallback;
      }
      setInk(out);
    };
    resolve();
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", resolve);
    return () => mq.removeEventListener("change", resolve);
  }, []);

  // --- drawing ---

  const draw = useCallback(() => {
    const el = canvas.current;
    if (!el) return;
    const ctx = el.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = el.clientWidth;
    if (el.width !== Math.round(width * dpr) || el.height !== Math.round(HEIGHT * dpr)) {
      el.width = Math.round(width * dpr);
      el.height = Math.round(HEIGHT * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, HEIGHT);

    const paint = (key: string) => ink[key] ?? PALETTE[key][1];
    const mid = HEIGHT / 2;
    const msToX = (ms: number) => ((ms - view.start) / view.span) * width;

    ctx.strokeStyle = paint("axis");
    ctx.beginPath();
    ctx.moveTo(0, mid);
    ctx.lineTo(width, mid);
    ctx.stroke();

    if (peaks && peaks.length >= 2) {
      const buckets = Math.floor(peaks.length / 2);
      const bucketMs = durationMs / buckets;
      ctx.fillStyle = paint("wave");
      for (let x = 0; x < width; x++) {
        const fromMs = view.start + (x / width) * view.span;
        const toMs = view.start + ((x + 1) / width) * view.span;
        const from = Math.max(0, Math.floor(fromMs / bucketMs));
        const to = Math.min(buckets - 1, Math.max(from, Math.ceil(toMs / bucketMs) - 1));
        let lo = 127;
        let hi = -128;
        for (let b = from; b <= to; b++) {
          const min = peaks[b * 2];
          const max = peaks[b * 2 + 1];
          if (min < lo) lo = min;
          if (max > hi) hi = max;
        }
        if (hi < lo) continue;
        const top = mid - (hi / 127) * (mid - 2);
        const bottom = mid - (lo / 127) * (mid - 2);
        ctx.fillRect(x, top, 1, Math.max(1, bottom - top));
      }
    }

    // Markers over the waveform, each with its handle at the top.
    for (const m of MARKERS) {
      const value = values[m.key];
      if (value === null) continue;
      const x = msToX(value);
      if (x < -10 || x > width + 10) continue;
      ctx.strokeStyle = paint(m.key);
      ctx.lineWidth = m.key === selected ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, HEIGHT);
      ctx.stroke();
      ctx.fillStyle = paint(m.key);
      ctx.fillRect(x - 4, 0, 8, 8);
    }
    ctx.lineWidth = 1;

    if (playhead !== null) {
      const x = msToX(playhead);
      ctx.strokeStyle = paint("head");
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, HEIGHT);
      ctx.stroke();
    }
  }, [peaks, values, selected, view, playhead, durationMs, ink]);

  useEffect(() => {
    draw();
  }, [draw]);

  useEffect(() => {
    const onResize = () => draw();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [draw]);

  // --- pointer ---

  const xToMs = (clientX: number): number => {
    const el = canvas.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const ratio = (clientX - rect.left) / rect.width;
    return Math.round(Math.min(durationMs, Math.max(0, view.start + ratio * view.span)));
  };

  // The cast is the price of a computed key over a union: TypeScript widens the
  // spread result and stops recognising it as MarkerValues.
  const patch = (key: MarkerKey, value: number | null) =>
    setValues((v) => ({ ...v, [key]: value }) as MarkerValues);

  const setMarker = (key: MarkerKey, ms: number) => {
    patch(key, Math.round(Math.min(durationMs, Math.max(0, ms))));
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const el = canvas.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ms = xToMs(e.clientX);
    const msPerPx = view.span / rect.width;

    let hit: MarkerKey | null = null;
    let best = HIT_PX * msPerPx;
    for (const m of MARKERS) {
      const value = values[m.key];
      if (value === null) continue;
      const d = Math.abs(value - ms);
      if (d <= best) {
        best = d;
        hit = m.key;
      }
    }

    if (hit && !readOnly) {
      dragging.current = hit;
      setSelected(hit);
      el.setPointerCapture(e.pointerId);
      return;
    }
    // No marker under the cursor: treat it as a scrub.
    if (audio.current) {
      audio.current.currentTime = ms / 1000;
      setPlayhead(ms);
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragging.current) return;
    setMarker(dragging.current, xToMs(e.clientX));
  };

  const endDrag = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragging.current) return;
    dragging.current = null;
    canvas.current?.releasePointerCapture(e.pointerId);
  };

  /** Wheel zooms about the cursor; shift-wheel pans. A 12 minute track at 900px is
   *  800ms a pixel, which is not a cue point. */
  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const el = canvas.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (e.shiftKey) {
      const delta = (e.deltaY / rect.width) * view.span;
      setView((v) => ({ ...v, start: Math.min(durationMs - v.span, Math.max(0, v.start + delta)) }));
      return;
    }
    const anchor = xToMs(e.clientX);
    const factor = e.deltaY > 0 ? 1.25 : 0.8;
    const span = Math.min(durationMs, Math.max(500, view.span * factor));
    const ratio = (anchor - view.start) / view.span;
    setView({ span, start: Math.min(durationMs - span, Math.max(0, anchor - ratio * span)) });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (e.key === " ") {
      // Space is the transport, exactly like a DAW: play from the playhead, stop.
      e.preventDefault();
      const a = audio.current;
      if (!a) return;
      if (a.paused) void a.play();
      else a.pause();
      return;
    }
    if (readOnly) return;
    const step = e.shiftKey ? 100 : e.altKey ? 1 : 10;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const current = values[selected];
      if (current === null) return;
      setMarker(selected, current + (e.key === "ArrowRight" ? step : -step));
    }
  };

  /**
   * The verbs of marker work. Checking a marker is a listen at a specific spot:
   * the seconds before the post are where a talkover would sit, so "Post" plays
   * exactly that window into the vocal; "End" plays enough tail to judge whether
   * COLD or FADE is the truth. Scrubbing there by hand on every track is the
   * session's whole cost, so each listen is one button.
   */
  const auditionFrom = (ms: number | null) => {
    const a = audio.current;
    if (a === null || ms === null) return;
    a.currentTime = Math.max(0, ms) / 1000;
    setPlayhead(Math.max(0, ms));
    void a.play();
  };

  // --- playhead ---

  useEffect(() => {
    const el = audio.current;
    if (!el) return;
    let raf = 0;
    const tick = () => {
      setPlayhead(el.currentTime * 1000);
      raf = requestAnimationFrame(tick);
    };
    const start = () => {
      raf = requestAnimationFrame(tick);
    };
    const stop = () => cancelAnimationFrame(raf);
    el.addEventListener("play", start);
    el.addEventListener("pause", stop);
    el.addEventListener("ended", stop);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("play", start);
      el.removeEventListener("pause", stop);
      el.removeEventListener("ended", stop);
    };
  }, [audioUrl]);

  const zoomAll = () => setView({ start: 0, span: Math.max(1000, durationMs) });
  const zoomTo = (key: MarkerKey) => {
    const value = values[key];
    if (value === null) return;
    const span = Math.min(durationMs, Math.max(2000, durationMs / 40));
    setView({ start: Math.min(durationMs - span, Math.max(0, value - span / 2)), span });
    setSelected(key);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {audioUrl ? (
          <audio ref={audio} src={audioUrl} controls preload="none" className="h-8" />
        ) : (
          <span className="adm-neg">No processed audio yet.</span>
        )}
        <span className="adm-kpi-label">Check</span>
        <button
          type="button"
          className="adm-btn"
          disabled={!audioUrl}
          title="Play the opening."
          onClick={() => auditionFrom(Math.max(0, values.cueInMs - 1500))}
        >
          Opening
        </button>
        <button
          type="button"
          className="adm-btn"
          disabled={!audioUrl || values.introMs === 0}
          title="Play the last few seconds before the vocals: exactly where a DJ would talk."
          onClick={() => auditionFrom(Math.max(0, values.introMs - 3000))}
        >
          Vocal entry
        </button>
        <button
          type="button"
          className="adm-btn"
          disabled={!audioUrl || values.outroMs === null}
          title="Play from just before the fade."
          onClick={() => auditionFrom(values.outroMs === null ? null : Math.max(0, values.outroMs - 1500))}
        >
          Fade
        </button>
        <button
          type="button"
          className="adm-btn"
          disabled={!audioUrl}
          title="Play the last six seconds, to hear how it really ends."
          onClick={() => auditionFrom(Math.max(0, (values.cueOutMs ?? durationMs) - 6000))}
        >
          Ending
        </button>
        <span className="adm-faint adm-num ml-auto">
          {timecode(view.start)} to {timecode(view.start + view.span)}
        </span>
        <button type="button" className="adm-btn" onClick={zoomAll}>
          Whole track
        </button>
        <button type="button" className="adm-btn" onClick={() => zoomTo(selected)}>
          Zoom to marker
        </button>
      </div>

      <canvas
        ref={canvas}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onWheel={onWheel}
        onKeyDown={onKeyDown}
        style={{ width: "100%", height: HEIGHT, touchAction: "none", cursor: readOnly ? "default" : "col-resize" }}
        className="adm-card"
        title="Drag a marker. Wheel zooms, shift-wheel pans, arrows nudge the selected marker."
      />

      {peaksError && <span className="adm-neg text-xs">Peaks did not load: {peaksError}</span>}
      {!peaksUrl && <span className="adm-faint text-xs">No peaks file. Markers still save.</span>}

      <form action={formAction} className="flex flex-col gap-3">
        <input type="hidden" name="id" value={trackId} />
        <div className="flex flex-wrap items-end gap-3">
          {MARKERS.map((m) => (
            <label key={m.key} className="flex flex-col gap-1">
              <span className="adm-kpi-label" title={m.hint} style={{ color: m.colour }}>
                {m.label} ?
              </span>
              <div className="flex items-center gap-1">
                <input
                  name={m.key}
                  value={values[m.key] ?? ""}
                  readOnly={readOnly}
                  onFocus={() => setSelected(m.key)}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    const blank = m.key === "cueInMs" || m.key === "introMs" ? 0 : null;
                    patch(m.key, raw === "" ? blank : Number(raw));
                  }}
                  inputMode="numeric"
                  className="adm-input w-24 text-right"
                />
                <span className="adm-faint adm-num w-14 text-[0.66rem]">
                  {values[m.key] === null ? "unset" : timecode(values[m.key] as number)}
                </span>
              </div>
            </label>
          ))}

          <label className="flex flex-col gap-1">
            <span className="adm-kpi-label" title="A track that ends dead is never faded or mixed over.">
              How it ends
            </span>
            <select name="endType" defaultValue={endType} disabled={readOnly} className="adm-select">
              <option value="COLD">Ends dead</option>
              <option value="FADE">Fades out</option>
              <option value="SEGUE">Mixes into the next</option>
            </select>
          </label>

          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" name="coldIntro" defaultChecked={coldIntro} disabled={readOnly} />
            Starts at full tilt, no intro
          </label>
        </div>

        {!readOnly && (
          <div className="flex items-center gap-2">
            <AdmSubmit variant="primary" pendingLabel="Saving...">
              Save markers
            </AdmSubmit>
            <Msg state={state} />
          </div>
        )}
      </form>
    </div>
  );
}
