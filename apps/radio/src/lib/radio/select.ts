import "@/lib/server-guard";
import { createHash } from "node:crypto";

import { prisma } from "@/lib/db";
import type { AssetKind, EndType, RuleKind, TrackState } from "@/generated/prisma/enums";
import type { CategoryModel, RuleModel, StationModel } from "@/generated/prisma/models";

import { hourInWindow } from "./time";

/**
 * Candidate selection: which asset goes in this position.
 *
 * Three things here are load-bearing and each of them is a bug someone has shipped
 * before.
 *
 * SEPARATION READS max(lastAiredAt, lastScheduledAt). A compiler filling a six hour
 * horizon that only knows what has aired will happily schedule a track at 14:25 that
 * is already sitting in the log for 14:10, because at compile time neither has aired
 * yet. The library snapshot below carries a single lastPlayedAt that is the max of
 * both, and markScheduled() moves it as the compiler places items, so a placement
 * made ninety seconds ago in the same pass constrains the next one.
 *
 * EVERY PICK IS SEEDED on sha256(stationId, hourKey, ordinal). Recompiling an hour
 * against the same library and the same history reproduces the same log, which is
 * what makes a recompile safe to run at any time and what makes a bug reportable.
 *
 * AN UNSATISFIABLE UNBREAKABLE RULE RETURNS A FAILURE, never a random fallback. The
 * hole it leaves in the log is the operator's only signal that a category is too
 * small, and swallowing it turns a fixable rotation problem into an unexplained
 * repetitive station.
 */

/** Only these two states may be scheduled. Clearance re-checks at play time. */
const SCHEDULABLE_STATES: TrackState[] = ["READY", "IN_ROTATION"];

/** Talk assets, for atrophy measurement and talk separation. */
export const TALK_KINDS: AssetKind[] = [
  "SONG_INTRO",
  "GENERAL_CHATTER",
  "TIME_OF_DAY",
  "LINK_TO_BREAK",
  "LINK_TO_NEWS",
  "DJ_SOLO",
  "SKIT",
];

/** Fragments that may ride over a music intro. */
export const TALKOVER_KINDS: AssetKind[] = [
  "SONG_INTRO",
  "GENERAL_CHATTER",
  "TIME_OF_DAY",
  "LINK_TO_BREAK",
  "LINK_TO_NEWS",
];

/**
 * These two carry the transition into the next element, so they are placed even when
 * they overrun the available ramp. Everything else is dropped rather than truncated,
 * because a fragment cut mid-word is worse than no fragment.
 */
export const FORCED_TALKOVER_KINDS: AssetKind[] = ["LINK_TO_BREAK", "LINK_TO_NEWS"];

/** What covers a hole or a gap before a hard-time item. */
export const FILLER_KINDS: AssetKind[] = ["EVERGREEN", "FILLER"];

// --- the library snapshot ---

export interface LibraryTrack {
  id: string;
  kind: AssetKind;
  category: string | null;
  poolTag: string | null;
  artistKey: string;
  titleKey: string;
  title: string;
  creditName: string;
  artistId: string | null;
  energy: number | null;
  era: string | null;
  mood: string[];
  weight: number;
  durationMs: number;
  introMs: number;
  outroMs: number | null;
  cueOutMs: number | null;
  endType: EndType;
  daypartStart: number | null;
  daypartEnd: number | null;
  pairedTrackId: string | null;
  restUntil: Date | null;
  requestable: boolean;
  createdAt: Date;
  airOpusKey: string | null;
  airAacKey: string | null;
  /** max(lastAiredAt, lastScheduledAt) as of the compile boundary, in epoch ms. */
  lastPlayedMs: number | null;
}

export interface Library {
  stationId: string;
  /** Everything in the snapshot is history strictly before this instant. */
  asOf: Date;
  tracks: LibraryTrack[];
  byId: Map<string, LibraryTrack>;
  /** Bumped by markScheduled so the derived index knows to rebuild. */
  rev: number;
  /** Newest talk asset in the catalogue, for the atrophy check. */
  freshestTalkAt: Date | null;
}

/**
 * Load the schedulable catalogue with history as of `asOf`.
 *
 * History comes from the LOG rather than from Track.lastScheduledAt, and that is
 * what makes a recompile deterministic. Track.lastScheduledAt is a denormalised
 * cache of the newest placement anywhere, so recompiling 14:00 after 14:00 has
 * already been compiled would read that hour's own placements back as history and
 * produce a different log every run. Reading log rows that start strictly before the
 * boundary gives the same answer every time. The column is still consulted, clamped
 * to the boundary, so a placement made by something other than the log compiler
 * still constrains the pick.
 */
export async function loadLibrary(stationId: string, asOf: Date): Promise<Library> {
  const [rows, assetHistory, talkoverHistory, freshestTalk] = await Promise.all([
    prisma.track.findMany({
      where: { stationId, state: { in: SCHEDULABLE_STATES }, pulledAt: null },
      include: { artist: { select: { creditName: true } } },
    }),
    prisma.logItem.groupBy({
      by: ["trackId"],
      where: { stationId, startAt: { lt: asOf }, droppedAt: null, trackId: { not: null } },
      _max: { startAt: true },
    }),
    prisma.logItem.groupBy({
      by: ["talkoverTrackId"],
      where: { stationId, startAt: { lt: asOf }, droppedAt: null, talkoverTrackId: { not: null } },
      _max: { startAt: true },
    }),
    prisma.track.findFirst({
      where: { stationId, state: { in: SCHEDULABLE_STATES }, pulledAt: null, kind: { in: TALK_KINDS } },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
  ]);

  const logMax = new Map<string, number>();
  const note = (id: string | null, at: Date | null | undefined) => {
    if (!id || !at) return;
    const ms = at.getTime();
    const prev = logMax.get(id);
    if (prev === undefined || ms > prev) logMax.set(id, ms);
  };
  for (const r of assetHistory) note(r.trackId, r._max.startAt);
  for (const r of talkoverHistory) note(r.talkoverTrackId, r._max.startAt);

  const boundary = asOf.getTime();
  const tracks: LibraryTrack[] = rows.map((t) => {
    const aired = t.lastAiredAt ? t.lastAiredAt.getTime() : null;
    const scheduled = t.lastScheduledAt && t.lastScheduledAt.getTime() < boundary ? t.lastScheduledAt.getTime() : null;
    const fromLog = logMax.get(t.id) ?? null;
    const candidates = [aired, scheduled, fromLog].filter((v): v is number => v !== null);
    return {
      id: t.id,
      kind: t.kind,
      category: t.category,
      poolTag: t.poolTag,
      artistKey: t.separationArtistKey,
      titleKey: t.separationTitleKey,
      title: t.title,
      creditName: t.onAirCreditName || t.artist?.creditName || "",
      artistId: t.artistId,
      energy: t.energy,
      era: t.era,
      mood: t.mood,
      weight: t.weight,
      durationMs: t.durationMs ?? 0,
      introMs: t.introMs,
      outroMs: t.outroMs,
      cueOutMs: t.cueOutMs,
      endType: t.endType,
      daypartStart: t.daypartStart,
      daypartEnd: t.daypartEnd,
      pairedTrackId: t.pairedTrackId,
      restUntil: t.restUntil,
      requestable: t.requestable,
      createdAt: t.createdAt,
      airOpusKey: t.airOpusKey,
      airAacKey: t.airAacKey,
      lastPlayedMs: candidates.length ? Math.max(...candidates) : null,
    };
  });

  return {
    stationId,
    asOf,
    tracks,
    byId: new Map(tracks.map((t) => [t.id, t])),
    rev: 0,
    freshestTalkAt: freshestTalk?.createdAt ?? null,
  };
}

/**
 * Record a placement in the snapshot.
 *
 * This is the half of the separation contract that lives in memory. The other half
 * is Track.lastScheduledAt, which the compiler writes at the end of the pass; this
 * one has to move immediately, because the very next position is picked before any
 * of it reaches the database.
 */
export function markScheduled(library: Library, trackId: string, at: Date): void {
  const track = library.byId.get(trackId);
  if (!track) return;
  const ms = at.getTime();
  if (track.lastPlayedMs === null || ms > track.lastPlayedMs) track.lastPlayedMs = ms;
  library.rev += 1;
}

// --- rules ---

export interface ResolvedRule {
  kind: RuleKind;
  /** Minutes for the separation rules, steps for ENERGY_STEP. */
  value: number;
  scopeCategory: string | null;
  breakable: boolean;
}

/**
 * Rule rows override the station defaults for their kind entirely. The two defaults
 * exist so a station with no rule rows still separates: a fresh station with an empty
 * Rule table repeating a track four times an hour is the worst possible first
 * impression, and it is the state every station starts in.
 *
 * TITLE_SEPARATION defaults unbreakable and ARTIST_SEPARATION breakable, because the
 * same song twice in twenty minutes is the defect listeners name, and the same artist
 * twice is the one they forgive.
 */
export function resolveRules(station: StationModel, rows: RuleModel[]): ResolvedRule[] {
  const out: ResolvedRule[] = rows
    .filter((r) => r.enabled)
    .map((r) => ({
      kind: r.kind,
      value: r.value,
      scopeCategory: r.scopeCategory,
      breakable: r.breakable,
    }));
  const kinds = new Set(out.map((r) => r.kind));
  if (!kinds.has("ARTIST_SEPARATION")) {
    out.push({
      kind: "ARTIST_SEPARATION",
      value: station.artistSepMinutes,
      scopeCategory: null,
      breakable: true,
    });
  }
  if (!kinds.has("TITLE_SEPARATION")) {
    out.push({
      kind: "TITLE_SEPARATION",
      value: station.titleSepMinutes,
      scopeCategory: null,
      breakable: false,
    });
  }
  return out;
}

// --- the seeded PRNG ---

/**
 * sha256(stationId, hourKey, ordinal, salt) reduced to a uint32.
 *
 * The salt exists because one position can need more than one independent decision
 * (which track, then whether it gets a talkover, then which fragment) and reusing a
 * single stream would couple them: changing the talkover chance would change which
 * song plays.
 */
export function seedFor(stationId: string, hourKey: string, ordinal: number, salt = ""): number {
  const digest = createHash("sha256").update(`${stationId}|${hourKey}|${ordinal}|${salt}`).digest();
  return digest.readUInt32BE(0);
}

/** mulberry32. Small, fast, and identical on every platform, which is the whole requirement. */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function rngFor(stationId: string, hourKey: string, ordinal: number, salt = ""): () => number {
  return makeRng(seedFor(stationId, hourKey, ordinal, salt));
}

// --- the derived index ---

interface LibraryIndex {
  rev: number;
  latestByArtist: Map<string, number>;
  latestByTitle: Map<string, number>;
  latestByCategory: Map<string, number>;
  latestByMood: Map<string, number>;
  latestByEra: Map<string, number>;
  /** Track ids per category, most recently played first. Powers history depth. */
  recentByCategory: Map<string, string[]>;
}

const indexes = new WeakMap<Library, LibraryIndex>();

function indexOf(library: Library): LibraryIndex {
  const hit = indexes.get(library);
  if (hit && hit.rev === library.rev) return hit;

  const latestByArtist = new Map<string, number>();
  const latestByTitle = new Map<string, number>();
  const latestByCategory = new Map<string, number>();
  const latestByMood = new Map<string, number>();
  const latestByEra = new Map<string, number>();
  const perCategory = new Map<string, LibraryTrack[]>();

  const bump = (map: Map<string, number>, key: string | null, ms: number | null) => {
    if (!key || ms === null) return;
    const prev = map.get(key);
    if (prev === undefined || ms > prev) map.set(key, ms);
  };

  for (const t of library.tracks) {
    bump(latestByArtist, t.artistKey || null, t.lastPlayedMs);
    bump(latestByTitle, t.titleKey || null, t.lastPlayedMs);
    bump(latestByCategory, t.category, t.lastPlayedMs);
    bump(latestByEra, t.era, t.lastPlayedMs);
    for (const m of t.mood) bump(latestByMood, m, t.lastPlayedMs);
    if (t.category) {
      const list = perCategory.get(t.category);
      if (list) list.push(t);
      else perCategory.set(t.category, [t]);
    }
  }

  const recentByCategory = new Map<string, string[]>();
  for (const [code, list] of perCategory) {
    const played = list.filter((t) => t.lastPlayedMs !== null);
    played.sort((a, b) => (b.lastPlayedMs as number) - (a.lastPlayedMs as number) || (a.id < b.id ? -1 : 1));
    recentByCategory.set(
      code,
      played.map((t) => t.id),
    );
  }

  const built: LibraryIndex = {
    rev: library.rev,
    latestByArtist,
    latestByTitle,
    latestByCategory,
    latestByMood,
    latestByEra,
    recentByCategory,
  };
  indexes.set(library, built);
  return built;
}

// --- selection ---

export interface SelectionContext {
  stationId: string;
  hourKey: string;
  /** The ordinal of the item being placed. Seeds the pick. */
  ordinal: number;
  /** Salt for the seed, so several decisions in one position stay independent. */
  salt?: string;
  /** When the item airs. Every separation window is measured against this. */
  at: Date;
  /** Hour of the day in the station timezone, for daypart restriction. */
  stationHour: number;
  library: Library;
  rules: ResolvedRule[];
  categoryByCode: Map<string, CategoryModel>;
  /** The previous music item, for ENERGY_STEP. */
  previous?: LibraryTrack | null;
}

export interface SelectionRequest {
  category?: string | null;
  poolTag?: string | null;
  kinds?: AssetKind[] | null;
  /** Pin one exact asset. Still subject to the hard gates, never to the rules. */
  trackId?: string | null;
  /** Ids already used in this position, so a pod does not repeat itself. */
  exclude?: Set<string>;
  /** Ignore every rule. Used for filler, which must never fail. */
  ignoreRules?: boolean;
}

export type Selection =
  | { ok: true; track: LibraryTrack; relaxed: string[] }
  | { ok: false; reason: string };

/**
 * How much of the eligible pool a pick may draw from, least recently played first.
 *
 * Uniform weighted random over the whole pool clumps badly at catalogue sizes this
 * station will actually have: on 40 tracks it plays the same track twice within the
 * hour often enough to be the thing people mention. Restricting the draw to the
 * older half turns the category into a rotation that cycles while still varying the
 * order, and it is what makes the computed turnover figure on the categories screen
 * mean anything.
 */
const ROTATION_POOL_FRACTION = 0.5;

function candidateFilter(ctx: SelectionContext, req: SelectionRequest): LibraryTrack[] {
  const atMs = ctx.at.getTime();
  return ctx.library.tracks.filter((t) => {
    if (req.exclude?.has(t.id)) return false;
    if (req.trackId && t.id !== req.trackId) return false;
    if (req.kinds && req.kinds.length && !req.kinds.includes(t.kind)) return false;
    if (req.category && t.category !== req.category) return false;
    if (req.poolTag && t.poolTag !== req.poolTag) return false;
    if (t.durationMs <= 0) return false;
    // No rendition means no audio. Scheduling it produces silence at the exact moment
    // nobody is watching, so it is a hard gate rather than a rule.
    if (!t.airOpusKey && !t.airAacKey) return false;
    if (t.restUntil && t.restUntil.getTime() > atMs) return false;
    return true;
  });
}

function minutesSince(atMs: number, thenMs: number | null | undefined): number | null {
  if (thenMs === null || thenMs === undefined) return null;
  return (atMs - thenMs) / 60_000;
}

interface Assessment {
  track: LibraryTrack;
  hard: string[];
  soft: string[];
}

function assess(ctx: SelectionContext, track: LibraryTrack): Assessment {
  const idx = indexOf(ctx.library);
  const atMs = ctx.at.getTime();
  const hard: string[] = [];
  const soft: string[] = [];

  const record = (name: string, breakable: boolean) => (breakable ? soft : hard).push(name);

  for (const rule of ctx.rules) {
    if (rule.scopeCategory && rule.scopeCategory !== track.category) continue;

    switch (rule.kind) {
      case "ARTIST_SEPARATION": {
        const since = minutesSince(atMs, track.artistKey ? idx.latestByArtist.get(track.artistKey) : null);
        if (since !== null && since < rule.value) record(rule.kind, rule.breakable);
        break;
      }
      case "TITLE_SEPARATION": {
        const own = minutesSince(atMs, track.lastPlayedMs);
        const byTitle = minutesSince(atMs, track.titleKey ? idx.latestByTitle.get(track.titleKey) : null);
        const since = own === null ? byTitle : byTitle === null ? own : Math.min(own, byTitle);
        if (since !== null && since < rule.value) record(rule.kind, rule.breakable);
        break;
      }
      case "CATEGORY_REST": {
        const since = minutesSince(atMs, track.category ? idx.latestByCategory.get(track.category) : null);
        if (since !== null && since < rule.value) record(rule.kind, rule.breakable);
        break;
      }
      case "ENERGY_STEP": {
        const prev = ctx.previous;
        if (prev && prev.energy !== null && track.energy !== null) {
          if (Math.abs(track.energy - prev.energy) > rule.value) record(rule.kind, rule.breakable);
        }
        break;
      }
      case "MOOD_SEPARATION": {
        for (const m of track.mood) {
          const since = minutesSince(atMs, idx.latestByMood.get(m));
          if (since !== null && since < rule.value) {
            record(rule.kind, rule.breakable);
            break;
          }
        }
        break;
      }
      case "ERA_SEPARATION": {
        const since = minutesSince(atMs, track.era ? idx.latestByEra.get(track.era) : null);
        if (since !== null && since < rule.value) record(rule.kind, rule.breakable);
        break;
      }
      case "TALK_SEPARATION": {
        if (TALK_KINDS.includes(track.kind)) {
          const since = minutesSince(atMs, track.lastPlayedMs);
          if (since !== null && since < rule.value) record(rule.kind, rule.breakable);
        }
        break;
      }
      case "DAYPART_RESTRICT": {
        if (track.daypartStart !== null && track.daypartEnd !== null) {
          if (!hourInWindow(ctx.stationHour, track.daypartStart, track.daypartEnd)) {
            record(rule.kind, rule.breakable);
          }
        }
        break;
      }
    }
  }

  // A declared daypart is enforced even with no DAYPART_RESTRICT row. Setting a
  // window on an asset is the operator saying it must not air outside it, and
  // requiring a second row to make that true is a trap.
  if (
    track.daypartStart !== null &&
    track.daypartEnd !== null &&
    !ctx.rules.some((r) => r.kind === "DAYPART_RESTRICT") &&
    !hourInWindow(ctx.stationHour, track.daypartStart, track.daypartEnd)
  ) {
    hard.push("DAYPART_RESTRICT");
  }

  // Category history depth: the last N picks in a category are ineligible. Breakable,
  // because on a small category it is the constraint that would otherwise empty the
  // pool every time and turn rotation depth into holes.
  if (track.category) {
    const depth = ctx.categoryByCode.get(track.category)?.historyDepth ?? 0;
    if (depth > 0) {
      const recent = idx.recentByCategory.get(track.category);
      if (recent && recent.slice(0, depth).includes(track.id)) soft.push("HISTORY_DEPTH");
    }
  }

  return { track, hard, soft };
}

function describe(req: SelectionRequest): string {
  const parts: string[] = [];
  if (req.trackId) parts.push(`track ${req.trackId}`);
  if (req.category) parts.push(`category ${req.category}`);
  if (req.poolTag) parts.push(`pool ${req.poolTag}`);
  if (req.kinds?.length) parts.push(`kind ${req.kinds.join("/")}`);
  return parts.length ? parts.join(" ") : "any";
}

function weightedPick(rng: () => number, pool: LibraryTrack[]): LibraryTrack {
  let total = 0;
  for (const t of pool) total += Math.max(1, t.weight);
  let r = rng() * total;
  for (const t of pool) {
    r -= Math.max(1, t.weight);
    if (r < 0) return t;
  }
  return pool[pool.length - 1];
}

/**
 * Pick one asset, or say why nothing fits.
 *
 * Candidates carrying an unbreakable violation are removed outright. What remains is
 * tiered by how many breakable rules it bends, the least-bent tier is taken, and the
 * pick inside that tier is a seeded weighted draw from the least recently played
 * part of it. Returning a failure rather than reaching past an unbreakable rule is
 * the point: the hole in the log is the signal.
 */
export function selectTrack(ctx: SelectionContext, req: SelectionRequest): Selection {
  const candidates = candidateFilter(ctx, req);
  if (!candidates.length) return { ok: false, reason: `no candidate for ${describe(req)}` };

  if (req.ignoreRules || req.trackId) {
    // A pinned asset is the operator overriding the rotation, and filler exists
    // precisely to cover the case where the rules produced nothing.
    const sorted = [...candidates].sort((a, b) => (a.id < b.id ? -1 : 1));
    const rng = rngFor(ctx.stationId, ctx.hourKey, ctx.ordinal, ctx.salt ?? "");
    return { ok: true, track: weightedPick(rng, sorted), relaxed: [] };
  }

  const assessed = candidates.map((t) => assess(ctx, t));
  const eligible = assessed.filter((a) => a.hard.length === 0);
  if (!eligible.length) {
    const blocking = new Map<string, number>();
    for (const a of assessed) for (const h of a.hard) blocking.set(h, (blocking.get(h) ?? 0) + 1);
    const worst = [...blocking.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
    return { ok: false, reason: `${describe(req)} blocked by ${worst[0]}` };
  }

  const tier = Math.min(...eligible.map((a) => a.soft.length));
  const best = eligible.filter((a) => a.soft.length === tier);

  // Oldest first, id as the tie-break so two never-played tracks order the same way
  // on every run. A null lastPlayedMs sorts oldest, which is what gives a newly
  // approved track its first spin quickly.
  const ordered = [...best].sort((a, b) => {
    const am = a.track.lastPlayedMs ?? -1;
    const bm = b.track.lastPlayedMs ?? -1;
    if (am !== bm) return am - bm;
    return a.track.id < b.track.id ? -1 : 1;
  });
  const drawSize = Math.max(1, Math.ceil(ordered.length * ROTATION_POOL_FRACTION));
  const pool = ordered.slice(0, drawSize).map((a) => a.track);

  const rng = rngFor(ctx.stationId, ctx.hourKey, ctx.ordinal, ctx.salt ?? "");
  const track = weightedPick(rng, pool);
  const relaxed = best.find((a) => a.track.id === track.id)?.soft ?? [];
  return { ok: true, track, relaxed };
}

/** True when the newest talk asset is older than the station's staleness window. */
export function talkIsStale(library: Library, station: StationModel, at: Date): boolean {
  if (!library.freshestTalkAt) return true;
  const ageDays = (at.getTime() - library.freshestTalkAt.getTime()) / 86_400_000;
  return ageDays > station.talkStalenessDays;
}
