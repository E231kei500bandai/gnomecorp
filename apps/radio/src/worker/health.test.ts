import "dotenv/config";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";

import { prisma } from "@/lib/db";
import { hourKeyOf, seqFor } from "@/lib/radio/time";

import { healthJob } from "./jobs/health";

/**
 * The conditions here are all silent from the outside, which is the reason the job
 * exists. A two hour horizon sounds exactly like a six hour one right up until it runs
 * out, and a one second gap between two items is the difference between a station and a
 * cassette that keeps stopping.
 */

const MIN = 60_000;
const stations: string[] = [];

async function seedStation(): Promise<{ id: string; slug: string }> {
  const row = await prisma.station.create({
    data: { slug: `wk-${randomUUID().slice(0, 12)}`, name: "Health fixture", timezone: "UTC" },
    select: { id: true, slug: true },
  });
  stations.push(row.id);
  return row;
}

async function seedItem(
  stationId: string,
  ordinal: number,
  startAt: Date,
  durationMs: number,
  unscheduledReason: string | null = null,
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
      unscheduledReason,
    },
  });
}

afterAll(async () => {
  if (stations.length) await prisma.station.deleteMany({ where: { id: { in: stations } } });
  await prisma.$disconnect();
});

describe("healthJob", () => {
  it("measures log depth from the end of the last item and alerts under the floor", async () => {
    const station = await seedStation();
    const now = new Date();
    await seedItem(station.id, 0, now, 30 * MIN);
    await seedItem(station.id, 1, new Date(now.getTime() + 30 * MIN), 30 * MIN);

    const res = await healthJob({ slug: station.slug, now });
    expect(res.logDepthHours).toBe(1);
    expect(res.alerts.some((a) => a.includes("log depth"))).toBe(true);
  });

  it("finds a gap between two items and reports the worst one", async () => {
    const station = await seedStation();
    const now = new Date();
    await seedItem(station.id, 0, now, 60_000);
    // Five seconds of nothing between the two.
    await seedItem(station.id, 1, new Date(now.getTime() + 65_000), 3 * 3_600_000);

    const res = await healthJob({ slug: station.slug, now });
    expect(res.gaps).toBe(1);
    expect(res.worstGapMs).toBe(5_000);
    expect(res.alerts.some((a) => a.includes("gap"))).toBe(true);
  });

  it("stays quiet on a contiguous log with a full horizon", async () => {
    const station = await seedStation();
    const now = new Date();
    await seedItem(station.id, 0, now, 3 * 3_600_000);
    await seedItem(station.id, 1, new Date(now.getTime() + 3 * 3_600_000), 3 * 3_600_000);

    const res = await healthJob({ slug: station.slug, now });
    expect(res.gaps).toBe(0);
    expect(res.logDepthHours).toBe(6);
    expect(res.alerts).toEqual([]);
  });

  it("counts unfilled positions still ahead of now", async () => {
    const station = await seedStation();
    const now = new Date();
    await seedItem(station.id, 0, now, 6 * 3_600_000);
    for (let i = 1; i <= 12; i++) {
      await seedItem(station.id, i, new Date(now.getTime() + i * MIN), 0, "category A blocked by TITLE_SEPARATION");
    }

    const res = await healthJob({ slug: station.slug, now });
    expect(res.unscheduled).toBe(12);
    expect(res.alerts.some((a) => a.includes("unfilled"))).toBe(true);
  });
});
