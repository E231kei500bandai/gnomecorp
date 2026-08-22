import "dotenv/config";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";

import { prisma } from "@/lib/db";
import type { AssetKind, SourceType } from "@/generated/prisma/enums";
import type { LogItemModel, StationModel } from "@/generated/prisma/models";

import { DUCK_TO_PCT, compileHorizon, compileHour } from "./compile";
import { hourKeyStart, seqFor } from "./time";

/**
 * These run against the real local Postgres. Every test builds its own station and
 * deletes it afterwards, so they are independent of each other and of whatever else
 * is in the database.
 */

const HOUR = "2026-08-03T14";
const HOUR_START = hourKeyStart(HOUR).getTime();
const MIN = 60_000;

const stations: string[] = [];

async function seedStation(over: Record<string, unknown> = {}): Promise<StationModel> {
  const station = await prisma.station.create({
    data: {
      slug: `test-${randomUUID().slice(0, 12)}`,
      name: "Compiler fixture",
      timezone: "UTC",
      talkoverChance: 0,
      // Far past any test's clock, so atrophy only fires in the test that wants it.
      talkStalenessDays: 3650,
      artistSepMinutes: 60,
      titleSepMinutes: 60,
      logHorizonHours: 2,
      ...over,
    },
  });
  stations.push(station.id);
  return station;
}

async function seedTrack(
  stationId: string,
  label: string,
  over: Record<string, unknown> = {},
): Promise<{ id: string }> {
  return prisma.track.create({
    data: {
      stationId,
      kind: "MUSIC" as AssetKind,
      state: "READY",
      title: label,
      onAirCreditName: label,
      airOpusKey: `air/${stationId}/${label}.opus`,
      durationMs: 5 * MIN,
      introMs: 0,
      separationArtistKey: `artist-${label}`,
      separationTitleKey: `title-${label}`,
      category: "A",
      ...over,
    },
    select: { id: true },
  });
}

type PositionSeed = {
  ordinal: number;
  sourceType: SourceType;
  kind?: AssetKind | null;
  category?: string | null;
  poolTag?: string | null;
  trackId?: string | null;
  allowTalkover?: boolean;
  avails?: number | null;
  unitSeconds?: number | null;
  hardTimeMinute?: number | null;
};

async function seedClock(stationId: string, positions: PositionSeed[]): Promise<string> {
  const clock = await prisma.clock.create({
    data: {
      stationId,
      name: `clock-${randomUUID().slice(0, 8)}`,
      positions: { create: positions },
    },
    select: { id: true },
  });
  const slots: { stationId: string; dow: number; hour: number; clockId: string }[] = [];
  for (let dow = 0; dow < 7; dow++) {
    for (let hour = 0; hour < 24; hour++) slots.push({ stationId, dow, hour, clockId: clock.id });
  }
  await prisma.gridSlot.createMany({ data: slots });
  return clock.id;
}

/** A rotation of N identical CATEGORY positions, which is what a plain music hour is. */
function musicPositions(count: number, over: Partial<PositionSeed> = {}): PositionSeed[] {
  return Array.from({ length: count }, (_, i) => ({
    ordinal: i,
    sourceType: "CATEGORY" as SourceType,
    kind: "MUSIC" as AssetKind,
    category: "A",
    ...over,
  }));
}

function logOf(stationId: string, hourKey = HOUR): Promise<LogItemModel[]> {
  return prisma.logItem.findMany({ where: { stationId, hourKey }, orderBy: { ordinal: "asc" } });
}

/** Minutes past the top of the compiled hour, which is how every assertion here reads. */
function minute(row: { startAt: Date }): number {
  return (row.startAt.getTime() - HOUR_START) / MIN;
}

afterAll(async () => {
  if (stations.length) await prisma.station.deleteMany({ where: { id: { in: stations } } });
  await prisma.$disconnect();
});

describe("seq and ordinals", () => {
  it("takes seq from seqFor, never from a counter", async () => {
    const station = await seedStation();
    await seedClock(station.id, musicPositions(6));
    for (let i = 0; i < 8; i++) await seedTrack(station.id, `s${i}`);

    await compileHour({ stationId: station.id, hourKey: HOUR });
    const rows = await logOf(station.id);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.seq).toBe(seqFor(HOUR, row.ordinal));
    }
    expect(rows.map((r) => r.ordinal)).toEqual(rows.map((_, i) => i));
  });
});

describe("separation across a compiled horizon", () => {
  /**
   * The defect this whole module exists to prevent.
   *
   * Two tracks, five minutes each, a twenty minute title window, and a clock that
   * wants a track every five minutes. A compiler that reads only lastAiredAt sees two
   * tracks that have never aired and places A, B, A, B: the track sitting in the log
   * at 14:00 goes back on at 14:10. Reading the placements made earlier in the same
   * pass leaves 14:10 and 14:15 unfilled and brings A back at 14:20, which is the
   * first legal moment.
   */
  it("does not reschedule a track that is already in the log for ten minutes earlier", async () => {
    const station = await seedStation({ titleSepMinutes: 20, artistSepMinutes: 20 });
    await seedClock(station.id, musicPositions(12));
    const a = await seedTrack(station.id, "alpha");
    const b = await seedTrack(station.id, "bravo");
    // Evergreen of the same length keeps the grid readable when a hole appears.
    await seedTrack(station.id, "ever", { kind: "EVERGREEN", category: null, durationMs: 5 * MIN });

    await compileHour({ stationId: station.id, hourKey: HOUR });
    const rows = await logOf(station.id);

    const music = rows.filter((r) => r.kind === "MUSIC" && r.trackId);
    const placements = new Map<string, number[]>();
    for (const row of music) {
      const list = placements.get(row.trackId as string) ?? [];
      list.push(minute(row));
      placements.set(row.trackId as string, list);
    }

    for (const [, minutes] of placements) {
      for (let i = 1; i < minutes.length; i++) {
        expect(minutes[i] - minutes[i - 1]).toBeGreaterThanOrEqual(20);
      }
    }

    // The exact shape, so a regression cannot pass by accidentally emptying the hour.
    const first = music[0].trackId as string;
    const second = music[1].trackId as string;
    expect(new Set([first, second])).toEqual(new Set([a.id, b.id]));
    expect(minute(music[0])).toBe(0);
    expect(minute(music[1])).toBe(5);
    expect(minute(music[2])).toBe(20);
    expect(music[2].trackId).toBe(first);

    // 14:10 and 14:15 are holes rather than repeats.
    const holes = rows.filter((r) => r.unscheduledReason !== null);
    expect(holes.map(minute)).toEqual([10, 15, 30, 35, 50, 55]);
    for (const hole of holes) expect(hole.unscheduledReason).toContain("TITLE_SEPARATION");
  });

  it("carries separation across the hour boundary", async () => {
    const station = await seedStation({ titleSepMinutes: 45, artistSepMinutes: 45, logHorizonHours: 2 });
    await seedClock(station.id, musicPositions(12));
    for (let i = 0; i < 6; i++) await seedTrack(station.id, `x${i}`, { durationMs: 6 * MIN });
    await seedTrack(station.id, "ever", { kind: "EVERGREEN", category: null, durationMs: 3 * MIN });

    await compileHour({ stationId: station.id, hourKey: HOUR });
    await compileHour({ stationId: station.id, hourKey: "2026-08-03T15" });

    const rows = await prisma.logItem.findMany({
      where: { stationId: station.id, kind: "MUSIC", trackId: { not: null } },
      orderBy: { startAt: "asc" },
    });
    const seen = new Map<string, number>();
    for (const row of rows) {
      const prev = seen.get(row.trackId as string);
      if (prev !== undefined) {
        expect((row.startAt.getTime() - prev) / MIN).toBeGreaterThanOrEqual(45);
      }
      seen.set(row.trackId as string, row.startAt.getTime());
    }
    // The boundary is only interesting if something actually crossed it.
    expect(rows.some((r) => r.startAt.getTime() >= HOUR_START + 60 * MIN)).toBe(true);
  });

  /**
   * Track.lastScheduledAt holds the newest placement anywhere, so it is useless the
   * moment hours are compiled out of order or a later hour is recompiled: clamped to
   * the boundary it reads as no history at all. The log rows are the real record, and
   * this is the case that proves the compiler reads them.
   */
  it("reads history from the log when the denormalised column points into the future", async () => {
    const station = await seedStation({ titleSepMinutes: 45, artistSepMinutes: 45 });
    await seedClock(station.id, musicPositions(12));
    for (let i = 0; i < 6; i++) await seedTrack(station.id, `y${i}`, { durationMs: 6 * MIN });
    await seedTrack(station.id, "ever", { kind: "EVERGREEN", category: null, durationMs: 3 * MIN });

    await compileHour({ stationId: station.id, hourKey: HOUR });
    const before = await prisma.logItem.findMany({
      where: { stationId: station.id, hourKey: HOUR, kind: "MUSIC", trackId: { not: null } },
    });

    // A later hour was compiled first, so every column now points past 15:00.
    await prisma.track.updateMany({
      where: { stationId: station.id },
      data: { lastScheduledAt: new Date("2026-08-03T16:30:00.000Z") },
    });

    await compileHour({ stationId: station.id, hourKey: "2026-08-03T15" });
    const after = await prisma.logItem.findMany({
      where: { stationId: station.id, hourKey: "2026-08-03T15", kind: "MUSIC", trackId: { not: null } },
      orderBy: { startAt: "asc" },
    });

    const lastIn14 = new Map<string, number>();
    for (const row of before) {
      const prev = lastIn14.get(row.trackId as string) ?? 0;
      lastIn14.set(row.trackId as string, Math.max(prev, row.startAt.getTime()));
    }
    expect(after.length).toBeGreaterThan(0);
    for (const row of after) {
      const prev = lastIn14.get(row.trackId as string);
      if (prev === undefined) continue;
      expect((row.startAt.getTime() - prev) / MIN).toBeGreaterThanOrEqual(45);
    }
  });
});

describe("determinism", () => {
  it("reproduces the same log when the same hour is recompiled", async () => {
    const station = await seedStation({ titleSepMinutes: 30 });
    await seedClock(station.id, musicPositions(10));
    for (let i = 0; i < 14; i++) await seedTrack(station.id, `d${i}`, { durationMs: 4 * MIN });

    const first = await compileHour({ stationId: station.id, hourKey: HOUR });
    const before = await logOf(station.id);

    const second = await compileHour({ stationId: station.id, hourKey: HOUR });
    const after = await logOf(station.id);

    expect(first.changed).toBe(true);
    expect(second.changed).toBe(false);
    expect(after.map((r) => [r.ordinal, r.seq, r.trackId, r.startAt.toISOString(), r.durationMs])).toEqual(
      before.map((r) => [r.ordinal, r.seq, r.trackId, r.startAt.toISOString(), r.durationMs]),
    );
    // Version numbers stay put too: an unchanged item must not look republishable.
    expect(after.map((r) => r.version)).toEqual(before.map((r) => r.version));
  });

  it("writes lastScheduledAt so every later pass and every admin screen agrees", async () => {
    const station = await seedStation();
    await seedClock(station.id, musicPositions(6));
    const t = await seedTrack(station.id, "one");
    for (let i = 0; i < 12; i++) await seedTrack(station.id, `f${i}`);

    await compileHour({ stationId: station.id, hourKey: HOUR });
    const placed = await prisma.logItem.findFirst({
      where: { stationId: station.id, trackId: t.id },
      orderBy: { startAt: "desc" },
    });
    const row = await prisma.track.findUniqueOrThrow({ where: { id: t.id } });
    if (placed) {
      expect(row.lastScheduledAt?.getTime()).toBe(placed.startAt.getTime());
    } else {
      expect(row.lastScheduledAt).toBeNull();
    }
  });
});

describe("holes", () => {
  it("records the blocking rule and covers the air with evergreen", async () => {
    const station = await seedStation({ titleSepMinutes: 600, artistSepMinutes: 600 });
    await seedClock(station.id, musicPositions(8));
    await seedTrack(station.id, "only");
    const ever = await seedTrack(station.id, "ever", {
      kind: "EVERGREEN",
      category: null,
      durationMs: 10 * MIN,
    });

    const result = await compileHour({ stationId: station.id, hourKey: HOUR });
    const rows = await logOf(station.id);

    expect(result.holes).toBeGreaterThan(0);
    const hole = rows.find((r) => r.unscheduledReason !== null);
    expect(hole).toBeDefined();
    expect(hole?.trackId).toBeNull();
    expect(hole?.unscheduledReason).toContain("TITLE_SEPARATION");
    // The hole row never airs; the evergreen next to it does, at the same instant.
    expect(hole?.droppedAt).not.toBeNull();
    const filler = rows[(hole?.ordinal ?? 0) + 1];
    expect(filler.kind).toBe("FILLER");
    expect(filler.trackId).toBe(ever.id);
    expect(filler.startAt.getTime()).toBe(hole?.startAt.getTime());
    expect(filler.droppedAt).toBeNull();
  });

  it("leaves the hole visible when there is not even an evergreen to put in it", async () => {
    const station = await seedStation({ titleSepMinutes: 600, artistSepMinutes: 600 });
    await seedClock(station.id, musicPositions(4));
    await seedTrack(station.id, "only");

    await compileHour({ stationId: station.id, hourKey: HOUR });
    const rows = await logOf(station.id);
    const hole = rows.find((r) => r.unscheduledReason !== null);
    expect(hole?.trackId).toBeNull();
    expect(hole?.droppedAt).toBeNull();
    expect(hole?.durationMs).toBeGreaterThan(0);
  });

  it("fills an hour with no clock on the grid rather than going silent", async () => {
    const station = await seedStation();
    await seedTrack(station.id, "ever", { kind: "EVERGREEN", category: null, durationMs: 20 * MIN });

    await compileHour({ stationId: station.id, hourKey: HOUR });
    const rows = await logOf(station.id);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.kind === "FILLER")).toBe(true);
    expect(rows.every((r) => r.trackId !== null)).toBe(true);
  });
});

describe("hour boundaries", () => {
  it("lets an hour run past sixty minutes and starts the next one where it ended", async () => {
    const station = await seedStation({ titleSepMinutes: 5, artistSepMinutes: 5 });
    await seedClock(station.id, musicPositions(12));
    for (let i = 0; i < 8; i++) await seedTrack(station.id, `b${i}`, { durationMs: 7 * MIN });

    const first = await compileHour({ stationId: station.id, hourKey: HOUR });
    expect(first.endsAt.getTime()).toBeGreaterThan(HOUR_START + 60 * MIN);

    const second = await compileHour({ stationId: station.id, hourKey: "2026-08-03T15" });
    expect(second.startsAt.getTime()).toBe(first.endsAt.getTime());

    const rows = await prisma.logItem.findMany({
      where: { stationId: station.id },
      orderBy: { startAt: "asc" },
    });
    // No gap and no overlap anywhere in the joined log, which is the property the
    // absolute-time contract rests on.
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i].startAt.getTime()).toBe(rows[i - 1].startAt.getTime() + rows[i - 1].durationMs);
    }
  });

  it("compiles a horizon in order", async () => {
    const station = await seedStation({ logHorizonHours: 3 });
    await seedClock(station.id, musicPositions(12));
    for (let i = 0; i < 20; i++) await seedTrack(station.id, `h${i}`, { durationMs: 4 * MIN });

    const out = await compileHorizon({ stationId: station.id, now: hourKeyStart(HOUR) });
    expect(out.map((r) => r.hourKey)).toEqual(["2026-08-03T14", "2026-08-03T15", "2026-08-03T16"]);
    for (let i = 1; i < out.length; i++) {
      expect(out[i].startsAt.getTime()).toBe(out[i - 1].endsAt.getTime());
    }
  });
});

describe("breaks", () => {
  it("fills a BREAK from the house promo pool at compile time", async () => {
    const station = await seedStation();
    await seedClock(station.id, [
      { ordinal: 0, sourceType: "CATEGORY", kind: "MUSIC", category: "A" },
      { ordinal: 1, sourceType: "BREAK", avails: 3, unitSeconds: 30 },
    ]);
    for (let i = 0; i < 20; i++) await seedTrack(station.id, `k${i}`, { durationMs: 4 * MIN });
    for (let i = 0; i < 4; i++) {
      await seedTrack(station.id, `promo${i}`, {
        kind: "PROMO" as AssetKind,
        category: null,
        durationMs: 30_000,
      });
    }

    await compileHour({ stationId: station.id, hourKey: HOUR });
    const reads = (await logOf(station.id)).filter((r) => r.kind === "PROMO" || r.kind === "SPOT");
    expect(reads.length).toBeGreaterThanOrEqual(3);

    const pod = reads.slice(0, 3);
    for (const read of pod) {
      // The station sells nothing, so a break is resolved here rather than per listener.
      // Everyone hears the same read, which is what makes it a linear station.
      expect(read.trackId).not.toBeNull();
      expect(read.durationMs).toBeGreaterThan(0);
      expect(read.spotUnitSeconds).toBe(30);
    }
    expect(pod.map((s) => s.spotOrdinalInPod)).toEqual([0, 1, 2]);
    // A pod that played the same promo three times would be worse than silence.
    expect(new Set(pod.map((s) => s.trackId)).size).toBe(3);
  });

  it("leaves a visible hole when the house promo pool is empty", async () => {
    const station = await seedStation();
    await seedClock(station.id, [
      { ordinal: 0, sourceType: "CATEGORY", kind: "MUSIC", category: "A" },
      { ordinal: 1, sourceType: "BREAK", avails: 2, unitSeconds: 30 },
    ]);
    for (let i = 0; i < 20; i++) await seedTrack(station.id, `k${i}`, { durationMs: 4 * MIN });

    await compileHour({ stationId: station.id, hourKey: HOUR });
    const log = await logOf(station.id);
    // Nothing gets aired in the stopset. A hole is itself written as a SPOT row, so the
    // assertion is on what it points at rather than on its kind.
    expect(log.filter((r) => r.kind === "PROMO" && r.trackId)).toHaveLength(0);
    expect(log.filter((r) => r.kind === "SPOT" && r.trackId)).toHaveLength(0);
    // The operator has to be able to see that the pool ran dry. Skipping the break in
    // silence would look identical to a break that simply was not scheduled.
    expect(log.some((r) => r.unscheduledReason?.includes("house promo"))).toBe(true);
  });
});

describe("talkover", () => {
  async function talkStation(over: Record<string, unknown> = {}) {
    const station = await seedStation({ talkoverChance: 1, ...over });
    await seedClock(station.id, [
      { ordinal: 0, sourceType: "CATEGORY", kind: "MUSIC", category: "A", allowTalkover: true },
    ]);
    return station;
  }

  it("right-aligns the fragment to the post", async () => {
    const station = await talkStation();
    for (let i = 0; i < 6; i++) await seedTrack(station.id, `m${i}`, { introMs: 20_000 });
    await seedTrack(station.id, "chatter", {
      kind: "GENERAL_CHATTER",
      category: null,
      poolTag: "chatter",
      durationMs: 6_000,
    });

    await compileHour({ stationId: station.id, hourKey: HOUR });
    const rows = (await logOf(station.id)).filter((r) => r.kind === "MUSIC");
    const withTalk = rows.filter((r) => r.talkoverTrackId !== null);
    expect(withTalk.length).toBeGreaterThan(0);
    for (const row of withTalk) {
      expect(row.talkoverStartMs).toBe(20_000 - 6_000);
      expect(row.duckToPct).toBe(DUCK_TO_PCT);
    }
  });

  it("skips a cold intro, which is a normal case and not an error", async () => {
    const station = await talkStation();
    for (let i = 0; i < 6; i++) await seedTrack(station.id, `c${i}`, { introMs: 0 });
    await seedTrack(station.id, "chatter", {
      kind: "GENERAL_CHATTER",
      category: null,
      durationMs: 4_000,
    });

    const result = await compileHour({ stationId: station.id, hourKey: HOUR });
    expect(result.talkoverChance).toBe(1);
    const rows = await logOf(station.id);
    expect(rows.every((r) => r.talkoverTrackId === null)).toBe(true);
  });

  it("drops a fragment longer than the ramp rather than truncating it", async () => {
    const station = await talkStation();
    for (let i = 0; i < 6; i++) await seedTrack(station.id, `l${i}`, { introMs: 8_000 });
    await seedTrack(station.id, "longwind", {
      kind: "GENERAL_CHATTER",
      category: null,
      durationMs: 30_000,
    });

    await compileHour({ stationId: station.id, hourKey: HOUR });
    const rows = await logOf(station.id);
    expect(rows.every((r) => r.talkoverTrackId === null)).toBe(true);
  });

  it("forces a link into a break even when it overruns, because it carries the transition", async () => {
    const station = await seedStation({ talkoverChance: 1 });
    await seedClock(station.id, [
      { ordinal: 0, sourceType: "CATEGORY", kind: "MUSIC", category: "A", allowTalkover: true },
      { ordinal: 1, sourceType: "BREAK", avails: 2, unitSeconds: 30 },
    ]);
    for (let i = 0; i < 6; i++) await seedTrack(station.id, `n${i}`, { introMs: 8_000 });
    const link = await seedTrack(station.id, "tobreak", {
      kind: "LINK_TO_BREAK",
      category: null,
      durationMs: 30_000,
    });

    await compileHour({ stationId: station.id, hourKey: HOUR });
    const rows = (await logOf(station.id)).filter((r) => r.talkoverTrackId !== null);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0].talkoverTrackId).toBe(link.id);
    expect(rows[0].talkoverStartMs).toBe(0);
  });

  it("prefers a SONG_INTRO recorded for the track it fronts", async () => {
    const station = await talkStation();
    const song = await seedTrack(station.id, "target", { introMs: 20_000 });
    await seedTrack(station.id, "generic", {
      kind: "GENERAL_CHATTER",
      category: null,
      durationMs: 5_000,
    });
    const intro = await seedTrack(station.id, "paired", {
      kind: "SONG_INTRO",
      category: null,
      durationMs: 7_000,
      pairedTrackId: song.id,
    });

    await compileHour({ stationId: station.id, hourKey: HOUR });
    const first = (await logOf(station.id)).find((r) => r.trackId === song.id);
    expect(first?.talkoverTrackId).toBe(intro.id);
    expect(first?.talkoverStartMs).toBe(20_000 - 7_000);
  });

  it("goes quiet when the newest talk asset is past the staleness window", async () => {
    const station = await talkStation({ talkStalenessDays: 7 });
    for (let i = 0; i < 6; i++) await seedTrack(station.id, `a${i}`, { introMs: 20_000 });
    await seedTrack(station.id, "old", {
      kind: "GENERAL_CHATTER",
      category: null,
      durationMs: 5_000,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });

    const result = await compileHour({ stationId: station.id, hourKey: HOUR });
    expect(result.talkoverChance).toBe(0);
    const rows = await logOf(station.id);
    expect(rows.every((r) => r.talkoverTrackId === null)).toBe(true);
  });
});

describe("hard-time positions", () => {
  it("starts a pinned-minute position on its minute and fills the run-up", async () => {
    const station = await seedStation();
    await seedClock(station.id, [
      { ordinal: 0, sourceType: "CATEGORY", kind: "MUSIC", category: "A" },
      { ordinal: 1, sourceType: "POOL", kind: "NEWS", poolTag: "news", hardTimeMinute: 30 },
    ]);
    for (let i = 0; i < 20; i++) await seedTrack(station.id, `p${i}`, { durationMs: 4 * MIN });
    const news = await seedTrack(station.id, "bulletin", {
      kind: "NEWS",
      category: null,
      poolTag: "news",
      durationMs: 2 * MIN,
    });
    await seedTrack(station.id, "ever", { kind: "EVERGREEN", category: null, durationMs: 3 * MIN });

    await compileHour({ stationId: station.id, hourKey: HOUR });
    const rows = await logOf(station.id);
    const bulletin = rows.find((r) => r.trackId === news.id);
    expect(bulletin).toBeDefined();
    expect(minute(bulletin as LogItemModel)).toBe(30);
    // Nothing is silent in front of it.
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i].startAt.getTime()).toBe(rows[i - 1].startAt.getTime() + rows[i - 1].durationMs);
    }
  });
});
