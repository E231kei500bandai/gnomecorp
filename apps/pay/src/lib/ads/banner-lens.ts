/**
 * Pure, DOM-free lens math for the banner crop editor. A "lens" (BannerPos) frames
 * an arbitrary source image inside a fixed target slot (728x90 or 300x250). The
 * SAME drawRect() drives both the editor's live canvas preview and the final
 * rasterization, so what the advertiser sees is exactly what gets stored. No React,
 * no window/document, so it is safe to import anywhere and unit-test in isolation.
 *
 * Unlike GnomeStack's cover lens this is never persisted: GnomeBeacon stores the
 * cropped bytes, not the lens, so there is no untrusted-parse path.
 */

export interface BannerPos {
  x: number; // focal fraction 0..1 (which part of the source sits at the frame's x)
  y: number; // focal fraction 0..1
  z: number; // zoom, >= 1 (1 = cover-fit the frame)
}

export const DEFAULT_BANNER_POS: BannerPos = { x: 0.5, y: 0.5, z: 1 };
export const BANNER_ZOOM_MIN = 1;
export const BANNER_ZOOM_MAX = 6;
/** Above this cover-baseline magnification the source is upscaled enough to look soft. */
export const UPSCALE_FLOOR = 1.5;

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}
export function clamp01(n: number): number {
  return clamp(n, 0, 1);
}

export function roundBannerPos(p: BannerPos): BannerPos {
  return {
    x: Math.round(clamp01(p.x) * 1e4) / 1e4,
    y: Math.round(clamp01(p.y) * 1e4) / 1e4,
    z: Math.round(clamp(p.z, BANNER_ZOOM_MIN, BANNER_ZOOM_MAX) * 1e3) / 1e3,
  };
}

export function isDefaultBannerPos(p: BannerPos): boolean {
  const r = roundBannerPos(p);
  return r.x === 0.5 && r.y === 0.5 && r.z === 1;
}

/** Cover baseline: min target-px-per-source-px so the source fully covers the frame at z=1. */
export function fitScale(srcW: number, srcH: number, tW: number, tH: number): number {
  return Math.max(tW / srcW, tH / srcH);
}

export interface DrawRect {
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

/**
 * Where the FULL source image lands inside the target frame, in TARGET pixels. The
 * frame [0,tW] x [0,tH] crops it. Guarantees full coverage (dx<=0, dy<=0,
 * dx+dw>=tW, dy+dh>=tH) for any pos, so nothing ever letterboxes. Rasterization
 * draws at 1:1; the preview multiplies every field by its display scale k. No
 * aspect special-casing: fitScale picks the binding axis, so a square source into
 * 728x90 is height-bound (pans horizontally) and into 300x250 is width-bound (pans
 * vertically).
 */
export function drawRect(srcW: number, srcH: number, tW: number, tH: number, pos: BannerPos): DrawRect {
  const s = fitScale(srcW, srcH, tW, tH) * clamp(pos.z, BANNER_ZOOM_MIN, BANNER_ZOOM_MAX);
  const dw = srcW * s;
  const dh = srcH * s;
  // focal fraction pos.x of the source aligns to pos.x of the frame:
  let dx = pos.x * (tW - dw);
  let dy = pos.y * (tH - dh);
  // covering clamp: dw>=tW and dh>=tH (s>=fitScale, z>=1), so these ranges are non-empty.
  dx = clamp(dx, tW - dw, 0);
  dy = clamp(dy, tH - dh, 0);
  return { dx, dy, dw, dh };
}
