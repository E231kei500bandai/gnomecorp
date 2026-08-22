import type { CSSProperties } from "react";

/**
 * Cover-image framing ("lens"): how a creator's image is positioned and zoomed
 * inside our fixed 16:9 frame when the source image isn't that shape.
 *
 * The model is deliberately resolution-independent so the editor preview and
 * every render site (campaign page, cards) can share ONE styling function and
 * stay pixel-faithful at any width:
 *   - x, y: focal point as a percent (0..100), applied via `object-position`.
 *           object-fit: cover guarantees no empty gaps, and object-position
 *           pans along whichever axis overflows. It is auto-clamped by the
 *           browser, so a focal point can never reveal a gap.
 *   - z:    zoom (>= 1), applied via `transform: scale()` with the origin at the
 *           same focal point, so zooming magnifies toward the chosen spot.
 *
 * Because everything is percent + scale (no absolute pixels), the same values
 * produce the same crop whether rendered in a 320px card or a 900px hero.
 */
export interface CoverPos {
  x: number; // 0..100
  y: number; // 0..100
  z: number; // COVER_ZOOM_MIN..COVER_ZOOM_MAX
}

export const DEFAULT_COVER_POS: CoverPos = { x: 50, y: 50, z: 1 };
export const COVER_ZOOM_MIN = 1;
export const COVER_ZOOM_MAX = 4;

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** Round to the precision we persist (keeps stored JSON small and stable). */
export function roundCoverPos(p: CoverPos): CoverPos {
  return {
    x: Math.round(clamp(p.x, 0, 100) * 10) / 10,
    y: Math.round(clamp(p.y, 0, 100) * 10) / 10,
    z: Math.round(clamp(p.z, COVER_ZOOM_MIN, COVER_ZOOM_MAX) * 1000) / 1000,
  };
}

export function isDefaultCoverPos(p: CoverPos): boolean {
  const r = roundCoverPos(p);
  return r.x === 50 && r.y === 50 && r.z === 1;
}

/**
 * Parse the stored value (JSON string or null) into a safe CoverPos. Never
 * trusts the input: any malformed / out-of-range value falls back to centered,
 * un-zoomed (which renders identically to a plain object-cover image).
 */
export function parseCoverPos(raw: string | null | undefined): CoverPos {
  if (!raw) return DEFAULT_COVER_POS;
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    const x = Number(o.x);
    const y = Number(o.y);
    const z = Number(o.z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return DEFAULT_COVER_POS;
    return roundCoverPos({ x, y, z });
  } catch {
    return DEFAULT_COVER_POS;
  }
}

/**
 * Serialize for storage. Returns null for the default framing so we don't store
 * noise (and so existing/centered images keep rendering as a plain cover).
 */
export function serializeCoverPos(p: CoverPos): string | null {
  if (isDefaultCoverPos(p)) return null;
  return JSON.stringify(roundCoverPos(p));
}

/**
 * The single source of truth for how a positioned cover image renders. The
 * element it's applied to must be `object-fit: cover` and live inside an
 * `overflow-hidden` frame. Used identically by the editor and all render sites.
 */
export function coverImageStyle(p: CoverPos): CSSProperties {
  const r = roundCoverPos(p);
  return {
    objectPosition: `${r.x}% ${r.y}%`,
    transformOrigin: `${r.x}% ${r.y}%`,
    transform: r.z !== 1 ? `scale(${r.z})` : undefined,
  };
}

/** A resized-variant URL for volume uploads (served by /uploads/[file]?w=);
 *  external URLs pass through untouched. Keep widths on the route's whitelist. */
export function sizedUpload(url: string, w: 320 | 640 | 960 | 1280): string {
  return url.startsWith("/uploads/") ? `${url}?w=${w}` : url;
}
