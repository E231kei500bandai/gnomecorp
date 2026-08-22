import "dotenv/config";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/db";
import type { AssetKind, TrackState } from "@/generated/prisma/enums";

import {
  CLEARANCE_VERSION_KEY,
  assertAirable,
  bumpClearanceVersion,
  clearanceVersion,
  filterAirable,
  resetClearanceCache,
} from "./clearance";

const stations: string[] = [];

async function seedStation(): Promise<string> {
  const station = await prisma.station.create({
    data: { slug: `clr-${randomUUID().slice(0, 12)}`, name: "Clearance fixture", timezone: "UTC" },
    select: { id: true },
  });
  stations.push(station.id);
  return station.id;
}

async function seedTrack(stationId: string, state: TrackState, over: Record<string, unknown> = {}) {
  return prisma.track.create({
    data: {
      stationId,
      kind: "MUSIC" as AssetKind,
      state,
      title: state,
      airOpusKey: `air/${stationId}/${state}.opus`,
      durationMs: 1000,
      ...over,
    },
    select: { id: true },
  });
}

beforeEach(() => {
  resetClearanceCache();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetClearanceCache();
});

afterAll(async () => {
  if (stations.length) await prisma.station.deleteMany({ where: { id: { in: stations } } });
  await prisma.appSetting.deleteMany({ where: { key: CLEARANCE_VERSION_KEY } });
  await prisma.$disconnect();
});

describe("what may reach air", () => {
  it("clears READY and IN_ROTATION and nothing else", async () => {
    const stationId = await seedStation();
    const ready = await seedTrack(stationId, "READY");
    const rotating = await seedTrack(stationId, "IN_ROTATION");
    const held = await seedTrack(stationId, "RIGHTS_HOLD");
    const pulled = await seedTrack(stationId, "PULLED");
    const review = await seedTrack(stationId, "PENDING_REVIEW");

    expect(await assertAirable(stationId, ready.id)).toBe(true);
    expect(await assertAirable(stationId, rotating.id)).toBe(true);
    expect(await assertAirable(stationId, held.id)).toBe(false);
    expect(await assertAirable(stationId, pulled.id)).toBe(false);
    expect(await assertAirable(stationId, review.id)).toBe(false);
  });

  it("refuses a track id that does not exist, and a null one", async () => {
    const stationId = await seedStation();
    await seedTrack(stationId, "READY");
    expect(await assertAirable(stationId, "no-such-track")).toBe(false);
    expect(await assertAirable(stationId, null)).toBe(false);
    expect(await assertAirable(stationId, undefined)).toBe(false);
  });

  it("refuses a READY track carrying a pull timestamp", async () => {
    const stationId = await seedStation();
    const track = await seedTrack(stationId, "READY", { pulledAt: new Date(), pulledReason: "claim" });
    expect(await assertAirable(stationId, track.id)).toBe(false);
  });

  it("keeps stations apart, so one station cannot clear another's catalogue", async () => {
    const a = await seedStation();
    const b = await seedStation();
    const track = await seedTrack(a, "READY");
    expect(await assertAirable(a, track.id)).toBe(true);
    expect(await assertAirable(b, track.id)).toBe(false);
  });

  it("answers a batch with one read", async () => {
    const stationId = await seedStation();
    const ready = await seedTrack(stationId, "READY");
    const pulled = await seedTrack(stationId, "PULLED");
    const cleared = await filterAirable(stationId, [ready.id, pulled.id, "nope"]);
    expect([...cleared]).toEqual([ready.id]);
  });
});

describe("the version counter", () => {
  it("drops the cached set when it moves", async () => {
    const stationId = await seedStation();
    const track = await seedTrack(stationId, "READY");
    expect(await assertAirable(stationId, track.id)).toBe(true);

    // The state change alone is invisible while the set is still warm, which is the
    // whole reason the counter exists.
    await prisma.track.update({ where: { id: track.id }, data: { state: "PULLED", pulledAt: new Date() } });
    await bumpClearanceVersion();

    expect(await assertAirable(stationId, track.id)).toBe(false);
  });

  it("starts at zero rather than throwing when the row has never been written", async () => {
    await prisma.appSetting.deleteMany({ where: { key: CLEARANCE_VERSION_KEY } });
    resetClearanceCache();
    expect(await clearanceVersion()).toBe("0");
  });

  it("increments", async () => {
    await prisma.appSetting.deleteMany({ where: { key: CLEARANCE_VERSION_KEY } });
    resetClearanceCache();
    expect(await bumpClearanceVersion()).toBe("1");
    expect(await bumpClearanceVersion()).toBe("2");
    expect(await clearanceVersion()).toBe("2");
  });
});

describe("failing closed", () => {
  /**
   * The deliberate inverse of apps/pay/src/lib/settings.ts. There a read failure means
   * "not paused" so a broken table cannot take serving down. Here a read failure means
   * "do not start this element", because airing something we cannot clear costs more
   * than silence does.
   */
  it("refuses everything when the cleared set cannot be read", async () => {
    const stationId = await seedStation();
    const track = await seedTrack(stationId, "READY");
    expect(await assertAirable(stationId, track.id)).toBe(true);

    resetClearanceCache();
    vi.spyOn(prisma.track, "findMany").mockRejectedValue(new Error("connection reset"));
    expect(await assertAirable(stationId, track.id)).toBe(false);
    expect([...(await filterAirable(stationId, [track.id]))]).toEqual([]);
  });

  it("refuses everything when the version counter cannot be read", async () => {
    const stationId = await seedStation();
    const track = await seedTrack(stationId, "READY");
    resetClearanceCache();
    vi.spyOn(prisma.appSetting, "findUnique").mockRejectedValue(new Error("connection reset"));

    expect(await clearanceVersion()).toBeNull();
    expect(await assertAirable(stationId, track.id)).toBe(false);
  });

  it("stops trusting a warm set as soon as the counter poll fails", async () => {
    const stationId = await seedStation();
    const track = await seedTrack(stationId, "READY");
    expect(await assertAirable(stationId, track.id)).toBe(true);

    // Six seconds on: past the counter's poll interval, still well inside the set's
    // own ten second life. A counter that has stopped answering could be hiding a
    // pull, so the set it validated stops counting the moment the poll fails.
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 6_000);
    vi.spyOn(prisma.appSetting, "findUnique").mockRejectedValue(new Error("connection reset"));

    expect(await assertAirable(stationId, track.id)).toBe(false);
    vi.useRealTimers();
  });
});
