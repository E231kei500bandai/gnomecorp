"use client";

import { useEffect, useRef, useState, type PointerEvent as RPointerEvent, type KeyboardEvent as RKeyboardEvent } from "react";
import {
  coverImageStyle,
  COVER_ZOOM_MIN,
  COVER_ZOOM_MAX,
  DEFAULT_COVER_POS,
  isDefaultCoverPos,
  type CoverPos,
} from "@/lib/cover";

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/**
 * Drag-to-reposition / scroll-or-slide-to-zoom editor for a campaign cover image.
 * The preview frame is the exact 16:9 the public site renders, and it styles the
 * image with the same `coverImageStyle()` the site uses, so what you place here
 * is what backers see at any screen size.
 */
export function CoverImagePositioner({
  url,
  value,
  onChange,
}: {
  url: string;
  value: CoverPos;
  onChange: (p: CoverPos) => void;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ px: number; py: number; sx: number; sy: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [status, setStatus] = useState<"loading" | "ok" | "error">("loading");

  // When the source URL changes, drop back to "loading" until the new image's
  // onLoad/onError fires. Done during render (the documented derived-state
  // pattern) rather than in an effect, so there's no extra commit.
  const [trackedUrl, setTrackedUrl] = useState(url);
  if (url !== trackedUrl) {
    setTrackedUrl(url);
    setStatus("loading");
  }

  // Wheel-to-zoom, attached as a native non-passive listener so preventDefault
  // works (React's synthetic onWheel is passive and can't block scroll) and only
  // over the frame, so it never hijacks normal page scrolling. Re-attached when
  // value/onChange/status change; an add+remove on one div is negligible.
  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (status !== "ok") return;
      e.preventDefault();
      const nz = clamp(value.z * (1 - e.deltaY * 0.0015), COVER_ZOOM_MIN, COVER_ZOOM_MAX);
      onChange({ ...value, z: nz });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [value, onChange, status]);

  function onPointerDown(e: RPointerEvent<HTMLDivElement>) {
    if (status !== "ok") return;
    drag.current = { px: value.x, py: value.y, sx: e.clientX, sy: e.clientY };
    setDragging(true);
    // Capture keeps the drag alive if the pointer leaves the frame; it's an
    // enhancement, so don't let a refusal abort the drag.
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* pointer capture unavailable */
    }
  }

  function onPointerMove(e: RPointerEvent<HTMLDivElement>) {
    const d = drag.current;
    const frame = frameRef.current;
    if (!d || !frame) return;
    const r = frame.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    // Drag the image WITH the cursor: pulling right reveals the left side, so
    // object-position decreases. Scale by 1/zoom for finer control when zoomed.
    const nx = clamp(d.px - ((e.clientX - d.sx) / r.width) * 100 / value.z, 0, 100);
    const ny = clamp(d.py - ((e.clientY - d.sy) / r.height) * 100 / value.z, 0, 100);
    onChange({ ...value, x: nx, y: ny });
  }

  function endDrag(e: RPointerEvent<HTMLDivElement>) {
    drag.current = null;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* pointer already released */
    }
  }

  function onKeyDown(e: RKeyboardEvent<HTMLDivElement>) {
    if (status !== "ok") return;
    const step = e.shiftKey ? 10 : 2;
    if (e.key === "ArrowLeft") onChange({ ...value, x: clamp(value.x - step, 0, 100) });
    else if (e.key === "ArrowRight") onChange({ ...value, x: clamp(value.x + step, 0, 100) });
    else if (e.key === "ArrowUp") onChange({ ...value, y: clamp(value.y - step, 0, 100) });
    else if (e.key === "ArrowDown") onChange({ ...value, y: clamp(value.y + step, 0, 100) });
    else if (e.key === "+" || e.key === "=") onChange({ ...value, z: clamp(value.z + 0.25, COVER_ZOOM_MIN, COVER_ZOOM_MAX) });
    else if (e.key === "-" || e.key === "_") onChange({ ...value, z: clamp(value.z - 0.25, COVER_ZOOM_MIN, COVER_ZOOM_MAX) });
    else return;
    e.preventDefault();
  }

  const canEdit = status === "ok";

  return (
    <div className="max-w-md space-y-2">
      <div
        ref={frameRef}
        role="group"
        aria-label="Reposition cover image. Drag to pan, arrow keys to nudge, plus and minus to zoom."
        tabIndex={canEdit ? 0 : -1}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={onKeyDown}
        style={{ touchAction: "none" }}
        className={`relative aspect-[16/9] rounded-lg overflow-hidden border border-[var(--gf-border)] bg-[var(--gf-surface-2)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--gf-primary)] ${
          canEdit ? (dragging ? "cursor-grabbing" : "cursor-grab") : "cursor-default"
        }`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={url}
          alt="Cover preview"
          draggable={false}
          onLoad={() => setStatus("ok")}
          onError={() => setStatus("error")}
          style={coverImageStyle(value)}
          className="w-full h-full object-cover select-none pointer-events-none"
        />

        {status === "loading" && (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-[var(--gf-muted)] bg-[var(--gf-surface-2)]">
            Loading image...
          </div>
        )}
        {status === "error" && (
          <div className="absolute inset-0 flex items-center justify-center text-center text-sm text-[var(--gf-muted)] bg-[var(--gf-surface-2)] px-4">
            That image could not be loaded. Check the URL is a direct link to an image.
          </div>
        )}

        {/* Rule-of-thirds guides while dragging, to help line up a focal point. */}
        {dragging && (
          <div className="absolute inset-0 pointer-events-none" aria-hidden>
            <div className="absolute top-0 bottom-0 left-1/3 w-px bg-white/40" />
            <div className="absolute top-0 bottom-0 left-2/3 w-px bg-white/40" />
            <div className="absolute left-0 right-0 top-1/3 h-px bg-white/40" />
            <div className="absolute left-0 right-0 top-2/3 h-px bg-white/40" />
          </div>
        )}
      </div>

      {canEdit && (
        <>
          <div className="flex items-center gap-3">
            <span className="text-xs text-[var(--gf-faint)] w-10 shrink-0">Zoom</span>
            <input
              type="range"
              min={COVER_ZOOM_MIN}
              max={COVER_ZOOM_MAX}
              step={0.01}
              value={value.z}
              onChange={(e) => onChange({ ...value, z: clamp(Number(e.target.value), COVER_ZOOM_MIN, COVER_ZOOM_MAX) })}
              aria-label="Zoom"
              className="flex-1 accent-[var(--gf-primary)]"
            />
            <button
              type="button"
              onClick={() => onChange({ ...DEFAULT_COVER_POS })}
              disabled={isDefaultCoverPos(value)}
              className="text-xs gf-link disabled:opacity-40 disabled:no-underline disabled:cursor-default"
            >
              Reset
            </button>
          </div>
          <p className="text-xs text-[var(--gf-faint)]">
            Drag the image to choose what shows in the frame. Scroll over it or use the slider to zoom.
          </p>
        </>
      )}
    </div>
  );
}
