/**
 * The wire contract between the station and every client.
 *
 * Three clients consume it and they must all agree: the browser player, the future
 * Discord relay, and the aircheck page replaying a past hour. It is deliberately a
 * plain data shape with absolute times and no relative offsets, because the whole
 * synchronisation model is "everyone does the same arithmetic against the same wall
 * clock". A relative offset anywhere in here would make a client's position depend on
 * when it happened to fetch, which is precisely the bug this design exists to avoid.
 *
 * Manifests are immutable once published. A change republishes the hour with a higher
 * version and bumps the station epoch, which is the signal for held clients to
 * refetch.
 */

export const MANIFEST_VERSION = 1;

export type ItemKind = string;

export interface ManifestItem {
  /** Pure function of (hourKey, ordinal). Stable across recompiles. */
  seq: string;
  ordinal: number;
  /** Absolute UTC ISO instant this item begins. */
  startAt: string;
  durationMs: number;
  kind: ItemKind;

  /** Absent for a hole or for a spot the client resolves at the boundary. */
  url?: string;
  title?: string;
  artist?: string;
  trackId?: string;

  /**
   * A DJ fragment played on a second element over the top of this item. Right-aligned
   * to the post, so the voice lands as the vocal comes in.
   */
  talkoverUrl?: string;
  talkoverStartMs?: number;
  duckToPct?: number;

  /** Set when the client must call the fill endpoint for this slot. */
  fill?: boolean;
  spotUnitSeconds?: number;
}

export interface HourManifest {
  v: number;
  stationSlug: string;
  hourKey: string;
  /** Bumped on republish. A client comparing epochs knows to discard what it holds. */
  epoch: number;
  version: number;
  publishedAt: string;
  items: ManifestItem[];
}

export type StationMode = "LIVE" | "FALLBACK" | "OFF";

/**
 * A patch entry corrects an already-published item without re-timing the log. A
 * dropped item plays filler of the same duration and holds silence for any remainder,
 * so the absolute clock survives a pull mid-hour.
 */
export interface NowPatch {
  seq: string;
  drop?: boolean;
  url?: string;
  title?: string;
  artist?: string;
}

/**
 * The only route on the billed path in production, so it stays small. It also carries
 * the listener heartbeat, which is why the client polls it rather than pinging a
 * separate endpoint.
 */
export interface NowResponse {
  /** Server time in epoch ms. The client offsets its own clock against this. */
  serverTime: number;
  stationSlug: string;
  mode: StationMode;
  epoch: number;
  pollSeconds: number;
  preloadLeadSeconds: number;
  preloadJitterSeconds: number;
  /** Manifest URLs for the current hour and the next, both directly fetchable. */
  currentManifestUrl: string | null;
  nextManifestUrl: string | null;
  /** Corrections covering roughly the next 20 minutes. */
  patch: NowPatch[];
  /** What is on air right now, for the now-playing card. */
  nowPlaying: {
    seq: string;
    kind: ItemKind;
    title: string | null;
    artist: string | null;
    trackId: string | null;
    startAt: string;
    durationMs: number;
  } | null;
  listeners: number;
}

/** The evergreen loop: a pure function of wall clock, cached client-side. */
export interface FallbackLoop {
  v: number;
  epochMs: number;
  totalMs: number;
  items: { url: string; durationMs: number; title?: string; artist?: string }[];
}

/**
 * Position within a fallback loop at an instant. Used by the client when the server is
 * unreachable, so it needs no network and no state beyond what localStorage holds.
 */
export function fallbackPosition(
  loop: FallbackLoop,
  atMs: number,
): { index: number; offsetMs: number } | null {
  if (!loop.items.length || loop.totalMs <= 0) return null;
  let rem = (atMs - loop.epochMs) % loop.totalMs;
  if (rem < 0) rem += loop.totalMs;
  for (let i = 0; i < loop.items.length; i++) {
    const d = loop.items[i].durationMs;
    if (rem < d) return { index: i, offsetMs: rem };
    rem -= d;
  }
  // Only reachable if totalMs disagrees with the item durations, which would be a
  // publisher bug. Land on the last item rather than returning null and going silent.
  return { index: loop.items.length - 1, offsetMs: 0 };
}

/** The item covering an instant, and how far into it we are. */
export function itemAt(manifest: HourManifest, atMs: number): { item: ManifestItem; offsetMs: number } | null {
  for (const item of manifest.items) {
    const start = Date.parse(item.startAt);
    if (atMs >= start && atMs < start + item.durationMs) {
      return { item, offsetMs: atMs - start };
    }
  }
  return null;
}

/** Manifest object key for an hour. Shared by the publisher and every reader. */
export function manifestKey(stationSlug: string, hourKey: string): string {
  return `manifest/${stationSlug}/${hourKey}.json`;
}
