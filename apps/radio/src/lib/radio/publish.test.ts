import "dotenv/config";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";

import { getBucket } from "@gnomecorp/bucket";
import { prisma } from "@/lib/db";
import type { AssetKind, SourceType } from "@/generated/prisma/enums";

import { compileHour } from "./compile";
import { type HourManifest, manifestKey } from "./manifest";
import { publishHour } from "./publish";
import { seqFor } from "./time";

const HOUR = "2026-08-03T14";
const MIN = 60_000;

const stations: { id: string; slug: string }[] = [];

async function seedStation(): Promise<{ id: string; slug: string }> {
  const station = await prisma.station.create({
    data: {
      slug: `pub-${randomUUID().slice(0, 12)}`,
      name: "Publisher fixture",
      timezone: "UTC",
      talkoverChance: 0,
      talkStalenessDays: 3650,
      artistSepMinutes: 5,
      titleSepMinutes: 5,
      logHorizonHours: 1,
    },
    select: { id: true, slug: true },
  });
  stations.push(station);
  return station;
}

async function seedTrack(stationId: string, label: string, over: Record<string, unknown> = {}) {
  return prisma.track.create({
    data: {
      stationId,
      kind: "MUSIC" as AssetKind,
      state: "READY",
      title: label,
      onAirCreditName: `Credit ${label}`,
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

async function seedClock(
  stationId: string,
  positions: {
    ordinal: number;
    sourceType: SourceType;
    kind?: AssetKind | null;
    category?: string | null;
    allowTalkover?: boolean;
    avails?: number | null;
    unitSeconds?: number | null;
  }[],
): Promise<void> {
  const clock = await prisma.clock.create({
    data: { stationId, name: `clock-${randomUUID().slice(0, 8)}`, positions: { create: positions } },
    select: { id: true },
  });
  const slots: { stationId: string; dow: number; hour: number; clockId: string }[] = [];
  for (let dow = 0; dow < 7; dow++) {
    for (let hour = 0; hour < 24; hour++) slots.push({ stationId, dow, hour, clockId: clock.id });
  }
  await prisma.gridSlot.createMany({ data: slots });
}

async function readManifest(slug: string): Promise<HourManifest> {
  const bytes = await getBucket().getBytes(manifestKey(slug, HOUR));
  return JSON.parse(new TextDecoder().decode(bytes)) as HourManifest;
}

async function musicStation(): Promise<{ id: string; slug: string }> {
  const station = await seedStation();
  await seedClock(station.id, [
    { ordinal: 0, sourceType: "CATEGORY", kind: "MUSIC", category: "A" },
    { ordinal: 1, sourceType: "CATEGORY", kind: "MUSIC", category: "A" },
  ]);
  for (let i = 0; i < 16; i++) await seedTrack(station.id, `t${i}`);
  await compileHour({ stationId: station.id, hourKey: HOUR });
  return station;
}

afterAll(async () => {
  for (const s of stations) {
    await getBucket()
      .delete(manifestKey(s.slug, HOUR))
      .catch(() => undefined);
  }
  if (stations.length) await prisma.station.deleteMany({ where: { id: { in: stations.map((s) => s.id) } } });
  await prisma.$disconnect();
});

describe("rendering", () => {
  it("puts an hour in the bucket with absolute times and playable URLs", async () => {
    const station = await musicStation();
    const result = await publishHour({ stationId: station.id, hourKey: HOUR });

    expect(result.published).toBe(true);
    expect(result.reason).toBe("published");
    expect(result.epochBumped).toBe(false);
    expect(result.itemCount).toBeGreaterThan(0);

    const manifest = await readManifest(station.slug);
    expect(manifest.stationSlug).toBe(station.slug);
    expect(manifest.hourKey).toBe(HOUR);
    expect(manifest.items.length).toBe(result.itemCount);

    const first = manifest.items[0];
    expect(first.seq).toBe(seqFor(HOUR, 0).toString());
    expect(Date.parse(first.startAt)).toBe(Date.parse("2026-08-03T14:00:00.000Z"));
    expect(first.url).toContain("/media/air/");
    expect(first.artist).toMatch(/^Credit /);

    // Contiguous absolute time is the whole synchronisation model.
    for (let i = 1; i < manifest.items.length; i++) {
      const prev = manifest.items[i - 1];
      expect(Date.parse(manifest.items[i].startAt)).toBe(Date.parse(prev.startAt) + prev.durationMs);
    }
  });

  it("carries a break read to the wire like any other item", async () => {
    const station = await seedStation();
    await seedClock(station.id, [
      { ordinal: 0, sourceType: "CATEGORY", kind: "MUSIC", category: "A" },
      { ordinal: 1, sourceType: "BREAK", avails: 2, unitSeconds: 30 },
    ]);
    for (let i = 0; i < 16; i++) await seedTrack(station.id, `s${i}`);
    for (let i = 0; i < 3; i++) {
      await seedTrack(station.id, `promo${i}`, {
        kind: "PROMO" as AssetKind,
        category: null,
        durationMs: 30_000,
      });
    }
    await compileHour({ stationId: station.id, hourKey: HOUR });
    await publishHour({ stationId: station.id, hourKey: HOUR });

    const manifest = await readManifest(station.slug);
    const read = manifest.items.find((i) => i.kind === "PROMO" || i.kind === "SPOT");
    expect(read).toBeDefined();
    // Resolved at compile time, so it reaches the client with a real URL and needs no
    // second request at the boundary.
    expect(read?.url).toBeTruthy();
    expect(read?.fill).toBeFalsy();
    expect(read?.spotUnitSeconds).toBe(30);
    expect(manifest.items.every((i) => i.url || i.fill)).toBe(true);
  });

  it("carries the talkover pairing through to the wire", async () => {
    const station = await seedStation();
    await prisma.station.update({ where: { id: station.id }, data: { talkoverChance: 1 } });
    await seedClock(station.id, [
      { ordinal: 0, sourceType: "CATEGORY", kind: "MUSIC", category: "A", allowTalkover: true },
    ]);
    for (let i = 0; i < 16; i++) await seedTrack(station.id, `w${i}`, { introMs: 18_000 });
    await seedTrack(station.id, "chat", {
      kind: "GENERAL_CHATTER",
      category: null,
      durationMs: 6_000,
      airOpusKey: `air/${station.id}/chat.opus`,
    });
    await compileHour({ stationId: station.id, hourKey: HOUR });
    await publishHour({ stationId: station.id, hourKey: HOUR });

    const manifest = await readManifest(station.slug);
    const spoken = manifest.items.find((i) => i.talkoverUrl);
    expect(spoken).toBeDefined();
    expect(spoken?.talkoverStartMs).toBe(12_000);
    expect(spoken?.duckToPct).toBeGreaterThan(0);
  });

  it("omits a dropped item, so a hole never reaches a listener", async () => {
    const station = await seedStation();
    await seedClock(station.id, [{ ordinal: 0, sourceType: "CATEGORY", kind: "MUSIC", category: "A" }]);
    await seedTrack(station.id, "one");
    await seedTrack(station.id, "ever", { kind: "EVERGREEN", category: null, durationMs: 10 * MIN });
    await prisma.station.update({
      where: { id: station.id },
      data: { titleSepMinutes: 600, artistSepMinutes: 600 },
    });
    await compileHour({ stationId: station.id, hourKey: HOUR });
    await publishHour({ stationId: station.id, hourKey: HOUR });

    const dropped = await prisma.logItem.count({
      where: { stationId: station.id, hourKey: HOUR, droppedAt: { not: null } },
    });
    expect(dropped).toBeGreaterThan(0);

    const manifest = await readManifest(station.slug);
    const seqs = new Set(manifest.items.map((i) => i.seq));
    const droppedRows = await prisma.logItem.findMany({
      where: { stationId: station.id, hourKey: HOUR, droppedAt: { not: null } },
    });
    for (const row of droppedRows) expect(seqs.has(row.seq.toString())).toBe(false);
  });

  it("reports an hour with no log rather than publishing an empty manifest", async () => {
    const station = await seedStation();
    const result = await publishHour({ stationId: station.id, hourKey: HOUR });
    expect(result.reason).toBe("empty");
    expect(result.published).toBe(false);
    expect(await getBucket().head(manifestKey(station.slug, HOUR))).toBeNull();
  });
});

describe("idempotency", () => {
  it("does nothing on a second pass over an unchanged hour", async () => {
    const station = await musicStation();
    const first = await publishHour({ stationId: station.id, hourKey: HOUR });
    const second = await publishHour({ stationId: station.id, hourKey: HOUR });

    expect(first.published).toBe(true);
    expect(second.published).toBe(false);
    expect(second.reason).toBe("up-to-date");
    expect(second.epochBumped).toBe(false);

    const row = await prisma.station.findUniqueOrThrow({ where: { id: station.id } });
    expect(row.epoch).toBe(1);
  });

  it("stamps the bookkeeping without a PUT when only the version moved", async () => {
    const station = await musicStation();
    await publishHour({ stationId: station.id, hourKey: HOUR });

    // The content is identical, but the rows look republishable. This is what a
    // recompile that changed nothing audible leaves behind.
    await prisma.logItem.updateMany({
      where: { stationId: station.id, hourKey: HOUR },
      data: { publishedVersion: null },
    });

    const result = await publishHour({ stationId: station.id, hourKey: HOUR });
    expect(result.reason).toBe("unchanged");
    expect(result.published).toBe(false);
    expect(result.epochBumped).toBe(false);

    const behind = await prisma.logItem.count({
      where: { stationId: station.id, hourKey: HOUR, publishedVersion: null },
    });
    expect(behind).toBe(0);
  });

  it("republishes a changed hour and bumps the epoch so held clients refetch", async () => {
    const station = await musicStation();
    await publishHour({ stationId: station.id, hourKey: HOUR });

    const target = await prisma.logItem.findFirstOrThrow({
      where: { stationId: station.id, hourKey: HOUR },
      orderBy: { ordinal: "asc" },
    });
    await prisma.logItem.update({
      where: { id: target.id },
      data: { durationMs: target.durationMs + 1_000, version: target.version + 1 },
    });

    const result = await publishHour({ stationId: station.id, hourKey: HOUR });
    expect(result.published).toBe(true);
    expect(result.reason).toBe("republished");
    expect(result.epochBumped).toBe(true);

    const row = await prisma.station.findUniqueOrThrow({ where: { id: station.id } });
    expect(row.epoch).toBe(2);

    // The published object must never carry an epoch older than the station's, or a
    // client comparing the two refetches forever.
    const manifest = await readManifest(station.slug);
    expect(manifest.epoch).toBe(2);
    expect(manifest.items[0].durationMs).toBe(target.durationMs + 1_000);
  });
});
