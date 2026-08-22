import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import type { AssetKind } from "@/generated/prisma/enums";
import type { ClockPositionModel, LogItemModel } from "@/generated/prisma/models";

import {
  FORCED_TALKOVER_KINDS,
  FILLER_KINDS,
  type LibraryTrack,
  type SelectionContext,
  type SelectionRequest,
  loadLibrary,
  markScheduled,
  resolveRules,
  rngFor,
  selectTrack,
  talkIsStale,
} from "./select";
import { loadStation, type StationContext } from "./station";
import { addHours, hourKeyOf, hourKeyStart, seqFor, stationDowHour } from "./time";

/**
 * The compiler: one hour of clock plus grid, turned into log items.
 *
 * HOURS ARE NOT FORCED TO LAND ON SIXTY MINUTES. The grid says which clock starts at
 * each hour boundary crossing; the compiler appends until the next start crosses the
 * boundary, then the next hour begins where the last item actually ends. Trimming or
 * stretching an hour to hit 60:00 exactly is what creates the whole family of drift
 * bugs: a fade shortened by four seconds, a spot pod padded with silence, a track cut
 * because it would not fit. Letting an hour run 61:12 and starting the next one at
 * 15:01:12 costs nothing, because every client positions itself from the absolute
 * startAt on each item and never from an offset into the hour.
 *
 * Everything else in here exists to make a recompile reproduce the same log. The
 * library snapshot is history strictly before the hour boundary, every pick is seeded
 * on (stationId, hourKey, ordinal), and seq comes from seqFor rather than a counter.
 */

/** Under SEQ_STRIDE, with room left over so a pathological clock trips this and not seqFor. */
const MAX_ORDINALS = 990;

/** How much air a hole covers when there is not even an evergreen to put in it. */
const DEFAULT_HOLE_MS = 30_000;

/** Where the music sits under a talkover. One number for now; per-asset ducking is a later problem. */
export const DUCK_TO_PCT = 35;

const HOUR_MS = 3_600_000;

interface DraftItem {
  ordinal: number;
  seq: bigint;
  startAt: Date;
  durationMs: number;
  kind: AssetKind;
  trackId: string | null;
  talkoverTrackId: string | null;
  talkoverStartMs: number | null;
  duckToPct: number | null;
  clockPositionId: string | null;
  spotUnitSeconds: number | null;
  spotOrdinalInPod: number | null;
  unscheduledReason: string | null;
  pinned: boolean;
  dropped: boolean;
  droppedReason: string | null;
}

export interface CompileHourResult {
  stationId: string;
  hourKey: string;
  clockName: string | null;
  itemCount: number;
  /** Positions no unbreakable rule could fill. The number the operator acts on. */
  holes: number;
  /** True when anything was written. False means the recompile was a no-op. */
  changed: boolean;
  startsAt: Date;
  /** Where the next hour picks up, which is usually past the hour boundary. */
  endsAt: Date;
  talkoverChance: number;
}

/** Content fields a client can hear. droppedAt and version are excluded on purpose. */
function sameContent(row: LogItemModel, draft: DraftItem): boolean {
  return (
    row.startAt.getTime() === draft.startAt.getTime() &&
    row.durationMs === draft.durationMs &&
    row.kind === draft.kind &&
    row.trackId === draft.trackId &&
    row.talkoverTrackId === draft.talkoverTrackId &&
    row.talkoverStartMs === draft.talkoverStartMs &&
    row.duckToPct === draft.duckToPct &&
    row.clockPositionId === draft.clockPositionId &&
    row.spotUnitSeconds === draft.spotUnitSeconds &&
    row.spotOrdinalInPod === draft.spotOrdinalInPod &&
    row.unscheduledReason === draft.unscheduledReason &&
    row.pinned === draft.pinned &&
    (row.droppedAt !== null) === draft.dropped
  );
}

type Fixture =
  | { at: number; sort: number; kind: "pinned"; row: LogItemModel }
  | { at: number; sort: number; kind: "position"; position: ClockPositionModel };

export async function compileHour(opts: {
  stationId?: string;
  slug?: string;
  hourKey: string;
  now?: Date;
}): Promise<CompileHourResult> {
  const ctx = await loadStation({ id: opts.stationId, slug: opts.slug });
  const station = ctx.station;
  const hourKey = opts.hourKey;
  const now = opts.now ?? new Date();
  const hourStart = hourKeyStart(hourKey);
  const hourEndMs = hourStart.getTime() + HOUR_MS;

  const { dow, hour } = stationDowHour(station.timezone, hourStart);

  const [slot, existing, previousItem] = await Promise.all([
    prisma.gridSlot.findUnique({
      where: { stationId_dow_hour: { stationId: station.id, dow, hour } },
      include: { clock: { include: { positions: { orderBy: { ordinal: "asc" } } } } },
    }),
    prisma.logItem.findMany({ where: { stationId: station.id, hourKey }, orderBy: { ordinal: "asc" } }),
    prisma.logItem.findFirst({
      where: { stationId: station.id, startAt: { lt: hourStart }, droppedAt: null },
      orderBy: { startAt: "desc" },
    }),
  ]);

  // The previous hour's last item usually runs past the boundary. Starting this hour
  // where that item actually ends is the whole reason hours are allowed to be long.
  const tailMs = previousItem ? previousItem.startAt.getTime() + previousItem.durationMs : hourStart.getTime();
  const startMs = Math.max(hourStart.getTime(), tailMs);

  const library = await loadLibrary(station.id, hourStart);
  const rules = resolveRules(station, ctx.rules);
  const stale = talkIsStale(library, station, hourStart);
  const talkoverChance = stale ? 0 : station.talkoverChance;

  const drafts: DraftItem[] = [];
  let cursor = startMs;
  let previousMusic: LibraryTrack | null = null;

  const push = (item: Omit<DraftItem, "ordinal" | "seq" | "startAt">, at: number): void => {
    const ordinal = drafts.length;
    drafts.push({ ...item, ordinal, seq: seqFor(hourKey, ordinal), startAt: new Date(at) });
  };

  const selectionContext = (ordinal: number, at: number, salt: string): SelectionContext => ({
    stationId: station.id,
    hourKey,
    ordinal,
    salt,
    at: new Date(at),
    stationHour: stationDowHour(station.timezone, new Date(at)).hour,
    library,
    rules,
    categoryByCode: ctx.categoryByCode,
    previous: previousMusic,
  });

  const pickFiller = (ordinal: number, at: number): LibraryTrack | null => {
    const chosen = selectTrack(selectionContext(ordinal, at, "filler"), {
      kinds: FILLER_KINDS,
      ignoreRules: true,
    });
    return chosen.ok ? chosen.track : null;
  };

  /**
   * Cover `ms` of air with evergreen. The filler's own length rarely matches the gap,
   * so the item carries the gap length and the client stops at the boundary; a gap is
   * by definition time the schedule did not want, and cutting an evergreen short is
   * the least interesting thing that can happen to it.
   */
  const emitGapFiller = (ms: number, reason: string): void => {
    const filler = pickFiller(drafts.length, cursor);
    if (filler) markScheduled(library, filler.id, new Date(cursor));
    push(
      {
        durationMs: ms,
        kind: "FILLER",
        trackId: filler?.id ?? null,
        talkoverTrackId: null,
        talkoverStartMs: null,
        duckToPct: null,
        clockPositionId: null,
        spotUnitSeconds: null,
        spotOrdinalInPod: null,
        unscheduledReason: filler ? null : reason,
        pinned: false,
        dropped: false,
        droppedReason: null,
      },
      cursor,
    );
    cursor += ms;
  };

  /**
   * A position no unbreakable rule could fill.
   *
   * Two rows come out of this. The first records the hole: trackId null, the blocking
   * rule in unscheduledReason, and droppedAt set so it never reaches a manifest. The
   * second is the evergreen that actually covers the air. Recording the hole is the
   * point of the exercise, because a compiler that quietly substitutes filler and
   * says nothing leaves the operator with a station that sounds thin and no way to
   * find out why.
   */
  const emitHole = (kind: AssetKind, positionId: string | null, reason: string): void => {
    const filler = pickFiller(drafts.length + 1, cursor);
    const ms = filler ? filler.durationMs : DEFAULT_HOLE_MS;
    push(
      {
        durationMs: ms,
        kind,
        trackId: null,
        talkoverTrackId: null,
        talkoverStartMs: null,
        duckToPct: null,
        clockPositionId: positionId,
        spotUnitSeconds: null,
        spotOrdinalInPod: null,
        unscheduledReason: reason,
        pinned: false,
        dropped: filler !== null,
        droppedReason: filler ? "covered by evergreen filler" : null,
      },
      cursor,
    );
    if (filler) {
      markScheduled(library, filler.id, new Date(cursor));
      push(
        {
          durationMs: ms,
          kind: "FILLER",
          trackId: filler.id,
          talkoverTrackId: null,
          talkoverStartMs: null,
          duckToPct: null,
          clockPositionId: positionId,
          spotUnitSeconds: null,
          spotOrdinalInPod: null,
          unscheduledReason: null,
          pinned: false,
          dropped: false,
          droppedReason: null,
        },
        cursor,
      );
    }
    cursor += ms;
  };

  // --- talkover ---

  /**
   * Pair a DJ fragment to a music item, right-aligned to the post.
   *
   * talkoverStartMs = introMs - fragmentDurationMs, so the voice finishes exactly as
   * the vocal comes in. introMs of 0 is a cold intro and simply has no ramp to talk
   * over; a third of the measured GTA corpus is cold, so that is a normal answer and
   * not a failure. A fragment longer than the ramp is dropped rather than truncated,
   * except for the two link kinds, which are forced because they carry the transition
   * into whatever comes next.
   */
  const planTalkover = (
    music: LibraryTrack,
    position: ClockPositionModel,
    next: ClockPositionModel | null,
    ordinal: number,
    at: number,
  ): { trackId: string; startMs: number } | null => {
    if (!position.allowTalkover) return null;
    if (music.introMs <= 0) return null;
    if (talkoverChance <= 0) return null;
    if (rngFor(station.id, hourKey, ordinal, "talkover-roll")() >= talkoverChance) return null;

    let kinds: AssetKind[];
    if (next?.sourceType === "BREAK") kinds = ["LINK_TO_BREAK"];
    else if (next?.kind === "NEWS") kinds = ["LINK_TO_NEWS"];
    else kinds = ["SONG_INTRO", "GENERAL_CHATTER", "TIME_OF_DAY"];

    let fragment: LibraryTrack | null = null;

    // A SONG_INTRO recorded for this exact track beats anything generic.
    if (kinds.includes("SONG_INTRO")) {
      const paired = library.tracks.filter(
        (t) =>
          t.kind === "SONG_INTRO" &&
          t.pairedTrackId === music.id &&
          t.durationMs > 0 &&
          (t.airOpusKey || t.airAacKey),
      );
      if (paired.length) {
        const chosen = selectTrack(selectionContext(ordinal, at, "talkover-paired"), {
          trackId: paired.sort((a, b) => (a.id < b.id ? -1 : 1))[0].id,
        });
        if (chosen.ok) fragment = chosen.track;
      }
    }

    if (!fragment) {
      const chosen = selectTrack(selectionContext(ordinal, at, "talkover-pick"), { kinds });
      if (chosen.ok) fragment = chosen.track;
    }
    if (!fragment) return null;

    const startMs = music.introMs - fragment.durationMs;
    if (startMs < 0 && !FORCED_TALKOVER_KINDS.includes(fragment.kind)) return null;

    markScheduled(library, fragment.id, new Date(at));
    return { trackId: fragment.id, startMs: Math.max(0, startMs) };
  };

  // --- positions ---

  // There is no listener-facing intake, so there are no request or voicemail queues to
  // drain here. Every position resolves out of the house library.

  interface Plan {
    items: Omit<DraftItem, "ordinal" | "seq" | "startAt">[];
    durationMs: number;
    hole: { kind: AssetKind; reason: string } | null;
    music: LibraryTrack | null;
  }

  const planPosition = (
    position: ClockPositionModel,
    next: ClockPositionModel | null,
    ordinal: number,
    at: number,
  ): Plan => {
    if (position.sourceType === "BREAK") {
      const avails = Math.max(1, position.avails ?? 2);
      const unit = Math.max(1, position.unitSeconds ?? 30);
      const items: Omit<DraftItem, "ordinal" | "seq" | "startAt">[] = [];
      let breakMs = 0;

      // Spots are resolved HERE, at compile time, from the house library.
      //
      // The alternative is resolving each slot per listener at the boundary, which is
      // what a real ad auction needs: budget is reserved by counting unconfirmed
      // decisions, so committing a campaign to a slot four hours early would mint
      // decisions it cannot fund. This station sells nothing and every break is a house
      // read, so per-listener resolution would buy an endpoint, a rate limit and a
      // desync risk in exchange for nothing. Everyone hears the same read, which is what
      // a linear station is.
      //
      // If paid inventory ever arrives, this is the seam: emit trackId null with a fill
      // marker again and resolve at the boundary against apps/pay/src/lib/ads/decide.ts.
      for (let i = 0; i < avails; i++) {
        const chosen = selectTrack(selectionContext(ordinal + i, at + breakMs, `spot-${i}`), {
          kinds: ["SPOT", "PROMO"] as AssetKind[],
        });
        if (!chosen.ok) break;
        const spot = chosen.track;
        markScheduled(library, spot.id, new Date(at + breakMs));
        items.push({
          durationMs: spot.durationMs,
          kind: spot.kind,
          trackId: spot.id,
          talkoverTrackId: null,
          talkoverStartMs: null,
          duckToPct: null,
          clockPositionId: position.id,
          spotUnitSeconds: unit,
          spotOrdinalInPod: i,
          unscheduledReason: null,
          pinned: false,
          dropped: false,
          droppedReason: null,
        });
        breakMs += spot.durationMs;
      }

      // An empty stopset is a hole like any other, so the operator sees that the house
      // promo pool is empty rather than hearing the station skip a break in silence.
      if (!items.length) {
        return {
          items: [],
          durationMs: 0,
          hole: { kind: "SPOT", reason: "no house promo available for the break" },
          music: null,
        };
      }
      return { items, durationMs: breakMs, hole: null, music: null };
    }

    let track: LibraryTrack | null = null;
    let reason = "";
    const fallbackKind: AssetKind = position.kind ?? "MUSIC";

    if (!track) {
      if (position.sourceType === "ASSET" && !position.trackId) {
        return {
          items: [],
          durationMs: 0,
          hole: { kind: fallbackKind, reason: "ASSET position with no asset pinned" },
          music: null,
        };
      }
      const req: SelectionRequest =
        position.sourceType === "ASSET"
          ? { trackId: position.trackId }
          : position.sourceType === "CATEGORY"
            ? { category: position.category, kinds: [position.kind ?? ("MUSIC" as AssetKind)] }
            : { poolTag: position.poolTag, kinds: position.kind ? [position.kind] : null };
      const chosen = selectTrack(selectionContext(ordinal, at, "asset"), req);
      if (chosen.ok) track = chosen.track;
      else reason = chosen.reason;
    }

    if (!track) return { items: [], durationMs: 0, hole: { kind: fallbackKind, reason }, music: null };

    const talkover =
      track.kind === "MUSIC" ? planTalkover(track, position, next, ordinal, at) : null;

    return {
      items: [
        {
          durationMs: track.durationMs,
          kind: track.kind,
          trackId: track.id,
          talkoverTrackId: talkover?.trackId ?? null,
          talkoverStartMs: talkover ? talkover.startMs : null,
          duckToPct: talkover ? DUCK_TO_PCT : null,
          clockPositionId: position.id,
          spotUnitSeconds: null,
          spotOrdinalInPod: null,
          unscheduledReason: null,
          pinned: false,
          dropped: false,
          droppedReason: null,
        },
      ],
      durationMs: track.durationMs,
      hole: null,
      music: track.kind === "MUSIC" ? track : null,
    };
  };

  // --- the loop ---

  const clock = slot?.clock ?? null;
  const positions = clock && clock.active ? clock.positions : [];
  const regular = positions.filter((p) => p.hardTimeMinute === null);
  const rotation = regular.length ? regular : positions;

  const fixtures: Fixture[] = [
    ...existing
      .filter((r) => r.pinned && r.droppedAt === null)
      .map((row): Fixture => ({ at: row.startAt.getTime(), sort: 0, kind: "pinned", row })),
    ...positions
      .filter((p) => p.hardTimeMinute !== null)
      .map((p): Fixture => ({
        at: hourStart.getTime() + (p.hardTimeMinute as number) * 60_000,
        sort: 1,
        kind: "position",
        position: p,
      })),
  ].sort((a, b) => a.at - b.at || a.sort - b.sort);

  let posIdx = 0;
  let fixIdx = 0;

  while (cursor < hourEndMs && drafts.length < MAX_ORDINALS) {
    const fixture = fixtures[fixIdx];

    if (fixture && cursor >= fixture.at) {
      fixIdx += 1;
      if (fixture.kind === "pinned") {
        const row = fixture.row;
        if (row.trackId) markScheduled(library, row.trackId, row.startAt);
        push(
          {
            durationMs: row.durationMs,
            kind: row.kind,
            trackId: row.trackId,
            talkoverTrackId: row.talkoverTrackId,
            talkoverStartMs: row.talkoverStartMs,
            duckToPct: row.duckToPct,
            clockPositionId: row.clockPositionId,
            spotUnitSeconds: row.spotUnitSeconds,
            spotOrdinalInPod: row.spotOrdinalInPod,
            unscheduledReason: row.unscheduledReason,
            pinned: true,
            dropped: false,
            droppedReason: null,
          },
          row.startAt.getTime(),
        );
        cursor = row.startAt.getTime() + row.durationMs;
      } else {
        const plan = planPosition(fixture.position, null, drafts.length, cursor);
        if (plan.hole) emitHole(plan.hole.kind, fixture.position.id, plan.hole.reason);
        else {
          for (const item of plan.items) push(item, cursor);
          if (plan.music) previousMusic = plan.music;
          if (plan.items[0]?.trackId) markScheduled(library, plan.items[0].trackId, new Date(cursor));
          cursor += plan.durationMs;
        }
      }
      continue;
    }

    if (!rotation.length) {
      // No clock on the grid for this hour. Cover the rest of it with evergreen and
      // say so on every row, because a silent hour and an unprogrammed hour look
      // identical from the outside and only one of them is an operator error.
      const target = fixture ? Math.min(fixture.at, hourEndMs) : hourEndMs;
      if (target <= cursor) break;
      emitGapFiller(target - cursor, "no clock on the grid for this hour");
      continue;
    }

    const position = rotation[posIdx % rotation.length];
    const next = rotation[(posIdx + 1) % rotation.length] ?? null;
    const plan = planPosition(position, next, drafts.length, cursor);

    if (plan.hole) {
      posIdx += 1;
      emitHole(plan.hole.kind, position.id, plan.hole.reason);
      continue;
    }

    // Never run over a hard-time item. Filling the gap in front of it is what every
    // station does with a news bulletin at :00.
    if (fixture && cursor + plan.durationMs > fixture.at) {
      emitGapFiller(fixture.at - cursor, "gap before a hard-time position");
      continue;
    }

    posIdx += 1;
    const placedAt = new Date(cursor);
    for (const item of plan.items) {
      push(item, cursor);
      cursor += item.durationMs;
    }
    if (plan.items[0]?.trackId) markScheduled(library, plan.items[0].trackId, placedAt);
    if (plan.music) previousMusic = plan.music;
  }

  // --- persist ---

  const byOrdinal = new Map(existing.map((r) => [r.ordinal, r]));
  const ops: Prisma.PrismaPromise<unknown>[] = [];
  let changed = false;

  for (const draft of drafts) {
    const row = byOrdinal.get(draft.ordinal);
    if (row && sameContent(row, draft)) continue;
    changed = true;
    const data = {
      hourKey,
      seq: draft.seq,
      ordinal: draft.ordinal,
      startAt: draft.startAt,
      durationMs: draft.durationMs,
      kind: draft.kind,
      trackId: draft.trackId,
      talkoverTrackId: draft.talkoverTrackId,
      talkoverStartMs: draft.talkoverStartMs,
      duckToPct: draft.duckToPct,
      clockPositionId: draft.clockPositionId,
      spotUnitSeconds: draft.spotUnitSeconds,
      spotOrdinalInPod: draft.spotOrdinalInPod,
      unscheduledReason: draft.unscheduledReason,
      pinned: draft.pinned,
      droppedAt: draft.dropped ? now : null,
      droppedReason: draft.droppedReason,
    };
    if (row) {
      ops.push(prisma.logItem.update({ where: { id: row.id }, data: { ...data, version: row.version + 1 } }));
    } else {
      ops.push(prisma.logItem.create({ data: { ...data, stationId: station.id, version: 1 } }));
    }
  }

  // Rows past the new tail. An unpublished one is deleted outright; a published one is
  // marked dropped instead, because a client may be holding its seq and a patch entry
  // is the only honest way to retract it.
  for (const row of existing) {
    if (row.ordinal < drafts.length) continue;
    changed = true;
    if (row.publishedVersion === null) ops.push(prisma.logItem.delete({ where: { id: row.id } }));
    else if (row.droppedAt === null) {
      ops.push(
        prisma.logItem.update({
          where: { id: row.id },
          data: { droppedAt: now, droppedReason: "removed by recompile", version: row.version + 1 },
        }),
      );
    }
  }

  // The other half of the separation contract. The in-memory snapshot constrained the
  // picks inside this pass; this column is what every later pass and every admin
  // surface reads. Guarded so a later hour compiled first cannot be walked backwards.
  const scheduled = new Map<string, Date>();
  for (const d of drafts) {
    for (const id of [d.trackId, d.talkoverTrackId]) {
      if (!id) continue;
      const prev = scheduled.get(id);
      if (!prev || d.startAt > prev) scheduled.set(id, d.startAt);
    }
  }
  for (const [id, at] of scheduled) {
    ops.push(
      prisma.track.updateMany({
        where: { id, OR: [{ lastScheduledAt: null }, { lastScheduledAt: { lt: at } }] },
        data: { lastScheduledAt: at },
      }),
    );
  }

  if (ops.length) await prisma.$transaction(ops);

  return {
    stationId: station.id,
    hourKey,
    clockName: clock?.name ?? null,
    itemCount: drafts.length,
    holes: drafts.filter((d) => d.unscheduledReason !== null).length,
    changed,
    startsAt: new Date(startMs),
    endsAt: new Date(cursor),
    talkoverChance,
  };
}

/**
 * Extend the log to the station's horizon, oldest hour first.
 *
 * Order matters: hour N+1 reads hour N's placements out of the log, so compiling
 * backwards would separate against a history that does not exist yet.
 */
export async function compileHorizon(opts: {
  stationId?: string;
  slug?: string;
  now?: Date;
  hours?: number;
}): Promise<CompileHourResult[]> {
  const ctx: StationContext = await loadStation({ id: opts.stationId, slug: opts.slug });
  const now = opts.now ?? new Date();
  const horizon = opts.hours ?? ctx.station.logHorizonHours;
  const first = hourKeyOf(now);

  const out: CompileHourResult[] = [];
  for (let i = 0; i < horizon; i++) {
    out.push(await compileHour({ stationId: ctx.station.id, hourKey: addHours(first, i), now }));
  }
  return out;
}
