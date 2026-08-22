import "dotenv/config";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";

import { prisma } from "@/lib/db";
import { hourKeyOf, seqFor } from "@/lib/radio/time";

import { asRunJob } from "./jobs/as-run";

/**
 * Runs against the real local Postgres. Each test builds its own station and deletes it
 * afterwards, so it is independent of the rest of the database.
 */

const MIN = 60_000;
const stations: string[] = [];

async function seedStation(): Promise<{ id: string; slug: string }> {
  const row = await prisma.station.create({
    data: { slug: `wk-${randomUUID().slice(0, 12)}`, name: "As-run fixture", timezone: "UTC" },
    select: { id: true, slug: true },
  });
  stations.push(row.id);
  return row;
}

async function seedTrack(stationId: string): Promise<string> {
  const row = await prisma.track.create({
    data: {
      stationId,
      kind: "MUSIC",
      state: "READY",
      title: "As-run fixture track",
      airOpusKey: `air/${stationId}/x.opus`,
      durationMs: 60_000,
    },
    select: { id: true },
  });
  return row.id;
}

async function seedItem(
  stationId: string,
  trackId: string | null,
  ordinal: number,
  startAt: Date,
  durationMs: number,
  createdAt: Date,
): Promise<void> {
  const hourKey = hourKeyOf(startAt);
  await prisma.logItem.create({
    data: {
      stationId,
      hourKey,
      seq: seqFor(hourKey, ordinal),
      ordinal,
      startAt,
      durationMs,
      kind: "MUSIC",
      trackId,
      createdAt,
    },
  });
}

afterAll(async () => {
  if (stations.length) await prisma.station.deleteMany({ where: { id: { in: stations } } });
  await prisma.$disconnect();
});

describe("asRunJob", () => {
  it("writes one spin per finished item and re-running writes none", async () => {
    const station = await seedStation();
    const trackId = await seedTrack(station.id);
    const now = new Date();
    const scheduledAt = new Date(now.getTime() - 30 * MIN);

    await seedItem(station.id, trackId, 0, new Date(now.getTime() - 20 * MIN), 60_000, scheduledAt);
    await seedItem(station.id, trackId, 1, new Date(now.getTime() - 10 * MIN), 60_000, scheduledAt);

    const first = await asRunJob({ slug: station.slug, now });
    expect(first.written).toBe(2);

    const spins = await prisma.spin.findMany({ where: { stationId: station.id } });
    expect(spins).toHaveLength(2);
    expect(spins.every((s) => s.source === "ROTATION")).toBe(true);
    expect(spins.every((s) => s.durationPlayedMs === 60_000)).toBe(true);

    const track = await prisma.track.findUniqueOrThrow({ where: { id: trackId } });
    expect(track.playCount).toBe(2);
    expect(track.lastAiredAt?.getTime()).toBe(now.getTime() - 10 * MIN);

    // Idempotent: the unique key on (stationId, seq) is what makes a recompiled hour
    // unable to mint a second spin for a position that already has one.
    const second = await asRunJob({ slug: station.slug, now });
    expect(second.written).toBe(0);
    expect(await prisma.spin.count({ where: { stationId: station.id } })).toBe(2);
    expect((await prisma.track.findUniqueOrThrow({ where: { id: trackId } })).playCount).toBe(2);
  });

  it("leaves an item that has not finished alone", async () => {
    const station = await seedStation();
    const trackId = await seedTrack(station.id);
    const now = new Date();

    await seedItem(
      station.id,
      trackId,
      0,
      new Date(now.getTime() - 20_000),
      60_000,
      new Date(now.getTime() - 5 * MIN),
    );

    const res = await asRunJob({ slug: station.slug, now });
    expect(res.written).toBe(0);
    expect(await prisma.spin.count({ where: { stationId: station.id } })).toBe(0);
  });

  it("does not count an item that was scheduled after its own air time", async () => {
    const station = await seedStation();
    const trackId = await seedTrack(station.id);
    const now = new Date();

    // The cold start: a station compiled at 10:17 writes the whole 10:00 hour, including
    // items whose air time is already past. Nothing played them.
    await seedItem(
      station.id,
      trackId,
      0,
      new Date(now.getTime() - 40 * MIN),
      60_000,
      new Date(now.getTime() - 5 * MIN),
    );

    const res = await asRunJob({ slug: station.slug, now });
    expect(res.written).toBe(0);
    expect((await prisma.track.findUniqueOrThrow({ where: { id: trackId } })).playCount).toBe(0);
  });

  it("attributes filler to the fallback source", async () => {
    const station = await seedStation();
    const now = new Date();
    const startAt = new Date(now.getTime() - 10 * MIN);
    const hourKey = hourKeyOf(startAt);

    await prisma.logItem.create({
      data: {
        stationId: station.id,
        hourKey,
        seq: seqFor(hourKey, 0),
        ordinal: 0,
        startAt,
        durationMs: 30_000,
        kind: "EVERGREEN",
        createdAt: new Date(now.getTime() - 30 * MIN),
      },
    });

    await asRunJob({ slug: station.slug, now });
    const spin = await prisma.spin.findFirstOrThrow({ where: { stationId: station.id } });
    expect(spin.source).toBe("FALLBACK");
    expect(spin.trackId).toBeNull();
  });
});
