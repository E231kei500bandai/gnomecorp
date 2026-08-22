"use client";

import { useEffect, useRef, useState, type PointerEvent as RPointerEvent, type KeyboardEvent as RKeyboardEvent } from "react";
import {
  BANNER_ZOOM_MIN,
  BANNER_ZOOM_MAX,
  DEFAULT_BANNER_POS,
  UPSCALE_FLOOR,
  clamp,
  clamp01,
  drawRect,
  fitScale,
  isDefaultBannerPos,
  type BannerPos,
} from "@/lib/ads/banner-lens";
import { loadImage, rasterizeToTarget, type LoadedImage } from "@/lib/ads/rasterize";

const PREVIEW_MAX_W = 560;
const PREVIEW_MAX_H = 360;

/**
 * Fit an arbitrary image to an exact banner slot. Drag to pan, scroll/slider/pinch
 * to zoom, arrow keys to nudge. The preview canvas is drawn with the SAME drawRect
 * that rasterization uses, so what you see is exactly what gets stored. On save it
 * rasterizes to a target-sized File and hands it to the parent. The lens is editor
 * local and never persisted (we store the cropped bytes).
 */
export function BannerEditor({
  source,
  isAnimated = false,
  targetW,
  targetH,
  sizeKey,
  onCommit,
  onCancel,
}: {
  source: File | string;
  isAnimated?: boolean;
  targetW: number;
  targetH: number;
  sizeKey: string;
  onCommit: (file: File) => void;
  onCancel: () => void;
}) {
  const scale = Math.min(PREVIEW_MAX_W / targetW, PREVIEW_MAX_H / targetH, 4);
  const pw = Math.round(targetW * scale);
  const ph = Math.round(targetH * scale);

  const frameRef = useRef<HTMLCanvasElement>(null);
  const loadedRef = useRef<LoadedImage | null>(null);
  const pointers = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pan = useRef<{ downX: number; downY: number; startX: number; startY: number } | null>(null);
  const pinch = useRef<{ dist: number; z: number } | null>(null);

  const [pos, setPos] = useState<BannerPos>(DEFAULT_BANNER_POS);
  const [status, setStatus] = useState<"loading" | "ok" | "error">("loading");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [warn, setWarn] = useState<string | null>(null);

  // Reset framing state when the source or slot changes. This is a render-time reset
  // (React's recommended alternative to calling setState synchronously inside an
  // effect), so the load effect below only performs the async decode.
  const sourceKey = typeof source === "string" ? source : `${source.name}:${source.size}:${source.lastModified}`;
  const resetKey = `${sourceKey}|${targetW}x${targetH}`;
  const [prevKey, setPrevKey] = useState(resetKey);
  if (resetKey !== prevKey) {
    setPrevKey(resetKey);
    setStatus("loading");
    setErrorMsg(null);
    setWarn(null);
    setPos(DEFAULT_BANNER_POS);
  }

  // Load / decode the source when it changes; the render-time reset above has already
  // put the lens back to fresh framing.
  useEffect(() => {
    let cancelled = false;
    loadImage(source)
      .then((L) => {
        if (cancelled) return;
        loadedRef.current = L;
        setStatus("ok");
        if (fitScale(L.width, L.height, targetW, targetH) > UPSCALE_FLOOR) {
          setWarn("This image is smaller than the slot, so it may look soft.");
        }
      })
      .catch((e) => {
        if (cancelled) return;
        setErrorMsg(e instanceof Error ? e.message : "That image could not be loaded. Try a different file.");
        setStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, [source, targetW, targetH]);

  // Paint the preview whenever the lens or state changes, using the shared drawRect.
  useEffect(() => {
    const cv = frameRef.current;
    const L = loadedRef.current;
    if (!cv || status !== "ok" || !L) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, pw, ph);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    const r = drawRect(L.width, L.height, targetW, targetH, pos);
    ctx.drawImage(L.bitmap, r.dx * scale, r.dy * scale, r.dw * scale, r.dh * scale);
    if (dragging) {
      ctx.strokeStyle = "rgba(255,255,255,0.45)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pw / 3, 0); ctx.lineTo(pw / 3, ph);
      ctx.moveTo((pw * 2) / 3, 0); ctx.lineTo((pw * 2) / 3, ph);
      ctx.moveTo(0, ph / 3); ctx.lineTo(pw, ph / 3);
      ctx.moveTo(0, (ph * 2) / 3); ctx.lineTo(pw, (ph * 2) / 3);
      ctx.stroke();
    }
  }, [pos, status, dragging, pw, ph, scale, targetW, targetH]);

  // Wheel-to-zoom as a native non-passive listener so preventDefault works and it
  // only captures scroll over the frame. Re-attached on pos change (negligible).
  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (status !== "ok") return;
      e.preventDefault();
      setPos((p) => ({ ...p, z: clamp(p.z * (1 - e.deltaY * 0.0015), BANNER_ZOOM_MIN, BANNER_ZOOM_MAX) }));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [status]);

  // Escape closes the editor.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  // Focus the frame when it becomes editable.
  useEffect(() => {
    if (status === "ok") frameRef.current?.focus();
  }, [status]);

  function dist(a: { x: number; y: number }, b: { x: number; y: number }): number {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function onPointerDown(e: RPointerEvent<HTMLCanvasElement>) {
    if (status !== "ok") return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* capture unavailable */
    }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      pan.current = { downX: e.clientX, downY: e.clientY, startX: pos.x, startY: pos.y };
      setDragging(true);
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { dist: dist(a, b), z: pos.z };
      pan.current = null;
    }
  }

  function onPointerMove(e: RPointerEvent<HTMLCanvasElement>) {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const L = loadedRef.current;
    const frame = frameRef.current;
    if (!L || !frame) return;

    if (pointers.current.size >= 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const d = dist(a, b);
      if (pinch.current.dist > 0) {
        const z = clamp(pinch.current.z * (d / pinch.current.dist), BANNER_ZOOM_MIN, BANNER_ZOOM_MAX);
        setPos((p) => ({ ...p, z }));
      }
      return;
    }
    if (pan.current) {
      const rect = frame.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const r = drawRect(L.width, L.height, targetW, targetH, pos);
      const dwP = r.dw * (rect.width / targetW);
      const dhP = r.dh * (rect.height / targetH);
      const nx = dwP > 0 ? clamp01(pan.current.startX - (e.clientX - pan.current.downX) / dwP) : pos.x;
      const ny = dhP > 0 ? clamp01(pan.current.startY - (e.clientY - pan.current.downY) / dhP) : pos.y;
      setPos((p) => ({ ...p, x: nx, y: ny }));
    }
  }

  function endPointer(e: RPointerEvent<HTMLCanvasElement>) {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size === 0) {
      pan.current = null;
      setDragging(false);
    }
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
  }

  function onKeyDown(e: RKeyboardEvent<HTMLCanvasElement>) {
    if (status !== "ok") return;
    const step = e.shiftKey ? 0.1 : 0.02;
    if (e.key === "ArrowLeft") setPos((p) => ({ ...p, x: clamp01(p.x - step) }));
    else if (e.key === "ArrowRight") setPos((p) => ({ ...p, x: clamp01(p.x + step) }));
    else if (e.key === "ArrowUp") setPos((p) => ({ ...p, y: clamp01(p.y - step) }));
    else if (e.key === "ArrowDown") setPos((p) => ({ ...p, y: clamp01(p.y + step) }));
    else if (e.key === "+" || e.key === "=") setPos((p) => ({ ...p, z: clamp(p.z + 0.25, BANNER_ZOOM_MIN, BANNER_ZOOM_MAX) }));
    else if (e.key === "-" || e.key === "_") setPos((p) => ({ ...p, z: clamp(p.z - 0.25, BANNER_ZOOM_MIN, BANNER_ZOOM_MAX) }));
    else return;
    e.preventDefault();
  }

  async function save() {
    const L = loadedRef.current;
    if (!L || saving) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const { file } = await rasterizeToTarget(L, targetW, targetH, pos, sizeKey);
      onCommit(file);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Could not save the banner.");
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={onCancel}
      role="dialog"
      aria-modal="true"
      aria-labelledby="banner-editor-title"
    >
      <div
        className="gf-card w-full max-w-2xl p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 id="banner-editor-title" className="text-sm font-semibold">
            Fit your {targetW}x{targetH} banner
          </h2>
          <span className="text-xs text-[color:var(--gf-muted)]">Stored at exactly {targetW}x{targetH}</span>
        </div>

        <div className="flex justify-center">
          <div
            className="gf-inset relative overflow-hidden"
            style={{ width: pw, maxWidth: "100%" }}
          >
            <canvas
              ref={frameRef}
              width={pw}
              height={ph}
              role="group"
              aria-label="Adjust banner. Drag to pan, arrow keys to nudge, plus and minus to zoom."
              tabIndex={status === "ok" ? 0 : -1}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={endPointer}
              onPointerCancel={endPointer}
              onKeyDown={onKeyDown}
              style={{
                width: "100%",
                height: "auto",
                aspectRatio: `${targetW} / ${targetH}`,
                touchAction: "none",
                display: "block",
                cursor: status === "ok" ? (dragging ? "grabbing" : "grab") : "default",
              }}
              className="outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--gf-primary)]"
            />
            {status === "loading" && (
              <div className="absolute inset-0 flex items-center justify-center text-xs text-[color:var(--gf-muted)]">
                Loading image
              </div>
            )}
            {status === "error" && (
              <div className="absolute inset-0 flex items-center justify-center px-4 text-center text-xs text-[color:var(--gf-danger)]">
                {errorMsg ?? "That image could not be loaded. Try a different file."}
              </div>
            )}
          </div>
        </div>

        {status === "ok" && (
          <div className="mt-3 flex items-center gap-3">
            <span className="w-10 shrink-0 text-xs text-[color:var(--gf-muted)]">Zoom</span>
            <input
              type="range"
              min={BANNER_ZOOM_MIN}
              max={BANNER_ZOOM_MAX}
              step={0.01}
              value={pos.z}
              onChange={(e) => setPos((p) => ({ ...p, z: clamp(Number(e.target.value), BANNER_ZOOM_MIN, BANNER_ZOOM_MAX) }))}
              aria-label="Zoom"
              className="flex-1 accent-[color:var(--gf-primary)]"
            />
            <button
              type="button"
              onClick={() => setPos(DEFAULT_BANNER_POS)}
              disabled={isDefaultBannerPos(pos)}
              className="text-xs text-[color:var(--gf-primary)] hover:underline disabled:opacity-40 disabled:no-underline"
            >
              Reset
            </button>
          </div>
        )}

        <p className="mt-2 text-[11px] text-[color:var(--gf-muted)]">
          Drag to choose what shows. Scroll or use the slider to zoom.
          {isAnimated ? " This animated image will be saved as a single still frame." : ""}
        </p>
        {warn && <p className="mt-1 text-[11px] text-[color:var(--gf-warn)]">{warn}</p>}
        {status === "ok" && errorMsg && <p className="mt-1 text-[11px] text-[color:var(--gf-danger)]">{errorMsg}</p>}

        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="gf-btn gf-btn-sm"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={status !== "ok" || saving}
            className="gf-btn gf-btn-primary gf-btn-sm"
          >
            {saving ? "Saving" : "Use this banner"}
          </button>
        </div>
      </div>
    </div>
  );
}
