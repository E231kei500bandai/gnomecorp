import {
  fallbackPosition,
  itemAt,
  type FallbackLoop,
  type HourManifest,
  type ManifestItem,
  type NowPatch,
} from "@/lib/radio/manifest";

/**
 * The player's arithmetic, with the DOM taken out.
 *
 * Synchronisation here is one identity: a listener's position in an item is the
 * wall clock minus that item's absolute start. Everything else (the offset
 * handshake, the drift bands, the preload lead, the fallback loop) is a function
 * of that identity and an instant passed in. Nothing in this file may call
 * Date.now(), because a function that reads the clock itself cannot be run at an
 * arbitrary instant in a test, and these are exactly the calculations that are
 * impossible to check by ear.
 */

// --- Clock offset ---

/**
 * One round trip against /api/now. `t0` is taken before the request goes out and
 * `t2` when the response headers land, so `(t0 + t2) / 2` is the local instant
 * that best corresponds to the server's `serverTime`.
 */
export interface ClockSample {
  t0: number;
  t2: number;
  serverTime: number;
}

export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** How far a sample says the local clock is behind the server's. */
export function sampleOffset(s: ClockSample): number {
  return s.serverTime - (s.t0 + s.t2) / 2;
}

/**
 * The offset to add to Date.now() to get station time.
 *
 * Median rather than mean: one sample that queued behind a slow response skews a
 * mean by its whole excess, and a listener whose first poll landed during a garbage
 * collection would then sit permanently off the beat.
 */
export function offsetFrom(samples: ClockSample[]): number {
  return median(samples.map(sampleOffset));
}

/** How many samples the rolling offset keeps. Three at tune-in, then one per poll. */
export const OFFSET_WINDOW = 5;

export function pushSample(window: ClockSample[], s: ClockSample): ClockSample[] {
  const next = [...window, s];
  return next.length > OFFSET_WINDOW ? next.slice(next.length - OFFSET_WINDOW) : next;
}

// --- Drift ---

/** Under this, leave it alone. Correcting inaudible error is audible. */
export const DRIFT_IGNORE_S = 0.5;
/** Past this, a rate nudge would take minutes to converge, so seek. */
export const DRIFT_SEEK_S = 2;

/**
 * 1.005 and 0.995, not 1.02.
 *
 * A 2 percent rate change is about 34 cents of pitch shift, which is a third of a
 * semitone and plainly audible on any sustained tone. Half a percent is about 8.6
 * cents and closes a 2 second error in under seven minutes, which is well inside
 * the time a listener stays on one item.
 */
export const NUDGE_SLOW = 0.995;
export const NUDGE_FAST = 1.005;

export type DriftAction =
  | { kind: "hold" }
  | { kind: "nudge"; playbackRate: number }
  | { kind: "seek"; to: number };

/**
 * `actualS` is the element's currentTime, `targetS` is where the wall clock says it
 * should be. Positive drift means the listener is ahead and has to slow down.
 */
export function driftPlan(actualS: number, targetS: number): DriftAction {
  const drift = actualS - targetS;
  const size = Math.abs(drift);
  if (size > DRIFT_SEEK_S) return { kind: "seek", to: targetS };
  if (size < DRIFT_IGNORE_S) return { kind: "hold" };
  return { kind: "nudge", playbackRate: drift > 0 ? NUDGE_SLOW : NUDGE_FAST };
}

// --- Placement in the log ---

export interface Placement {
  seq: string;
  kind: string;
  startAtMs: number;
  durationMs: number;
  offsetMs: number;
  url?: string;
  title?: string;
  artist?: string;
  trackId?: string;
  talkoverUrl?: string;
  talkoverStartMs?: number;
  duckToPct?: number;
  /**
   * A patch dropped this item after publication. The slot still occupies its full
   * duration: filler plays and the rest is silence. Re-timing the log instead would
   * shift every later item and put this listener alone on their own timeline.
   */
  dropped: boolean;
  /** The client must resolve a sponsor read for this slot at the boundary. */
  fill: boolean;
}

export function itemStartMs(item: ManifestItem): number {
  return Date.parse(item.startAt);
}

function place(item: ManifestItem, offsetMs: number, patch: NowPatch | undefined): Placement {
  const dropped = Boolean(patch?.drop);
  return {
    seq: item.seq,
    kind: item.kind,
    startAtMs: itemStartMs(item),
    durationMs: item.durationMs,
    offsetMs,
    url: dropped ? undefined : (patch?.url ?? item.url),
    title: dropped ? undefined : (patch?.title ?? item.title),
    artist: dropped ? undefined : (patch?.artist ?? item.artist),
    trackId: item.trackId,
    talkoverUrl: dropped ? undefined : item.talkoverUrl,
    talkoverStartMs: item.talkoverStartMs,
    duckToPct: item.duckToPct,
    dropped,
    fill: Boolean(item.fill) && !dropped,
  };
}

/** The item covering an instant, across every manifest the client is holding. */
export function resolveAt(
  manifests: HourManifest[],
  patches: Map<string, NowPatch>,
  atMs: number,
): Placement | null {
  for (const manifest of manifests) {
    const hit = itemAt(manifest, atMs);
    if (hit) return place(hit.item, hit.offsetMs, patches.get(hit.item.seq));
  }
  return null;
}

/**
 * The item that starts next. Used to arm the preload and to draw the "up next"
 * line, both of which have to look past the end of the current hour's manifest.
 */
export function nextAfter(manifests: HourManifest[], atMs: number): ManifestItem | null {
  let best: ManifestItem | null = null;
  let bestStart = Infinity;
  for (const manifest of manifests) {
    for (const item of manifest.items) {
      const start = itemStartMs(item);
      if (start > atMs && start < bestStart) {
        best = item;
        bestStart = start;
      }
    }
  }
  return best;
}

// --- Scheduling ---

/**
 * When to arm the next item, as an absolute instant.
 *
 * The jitter is not a nicety. Every listener computes the same boundary from the
 * same absolute start, so without a random spread they all issue the same Range
 * request for the same object in the same millisecond, by construction. `rnd` is a
 * 0-to-1 draw, taken once per item rather than once per session so a listener does
 * not sit in the same slot of the herd all hour.
 */
export function preloadAtMs(
  nextStartMs: number,
  leadSeconds: number,
  jitterSeconds: number,
  rnd: number,
): number {
  const spread = Math.max(0, jitterSeconds) * Math.min(1, Math.max(0, rnd));
  return nextStartMs - (Math.max(0, leadSeconds) + spread) * 1000;
}

/** Poll interval plus a random phase offset, for the same herd reason. */
export function pollDelayMs(pollSeconds: number, phaseSeconds: number, rnd: number): number {
  const spread = Math.max(0, phaseSeconds) * Math.min(1, Math.max(0, rnd));
  return Math.max(1000, (pollSeconds + spread) * 1000);
}

/**
 * setTimeout clamps a negative delay to zero and saturates past about 24.8 days.
 * A boundary computed against a wall clock that has just jumped can be either, and
 * a saturated timer fires immediately and spins.
 */
export const MAX_TIMER_MS = 2_000_000_000;

export function clampDelay(ms: number): number {
  if (!Number.isFinite(ms)) return MAX_TIMER_MS;
  return Math.min(MAX_TIMER_MS, Math.max(0, ms));
}

// --- Evergreen fallback ---

export interface LoopPlacement {
  index: number;
  offsetMs: number;
  startAtMs: number;
  durationMs: number;
  url: string;
  title?: string;
  artist?: string;
}

/**
 * Where the evergreen loop is at an instant. A pure function of wall clock, which
 * is what lets it keep playing with the application entirely down.
 */
export function loopPlacement(loop: FallbackLoop | null, atMs: number): LoopPlacement | null {
  if (!loop) return null;
  const pos = fallbackPosition(loop, atMs);
  if (!pos) return null;
  const item = loop.items[pos.index];
  return {
    index: pos.index,
    offsetMs: pos.offsetMs,
    startAtMs: atMs - pos.offsetMs,
    durationMs: item.durationMs,
    url: item.url,
    title: item.title,
    artist: item.artist,
  };
}
