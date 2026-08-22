import "dotenv/config";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { getBucket } from "@gnomecorp/bucket";

import { prisma } from "@/lib/db";

import { airKeys, runAudioJobs } from "./jobs/audio-jobs";

/**
 * The render queue against the real database and the real bucket driver.
 *
 * The rendering itself is covered by the pipeline tests in packages/audio. What is
 * tested here is the queue discipline around it: the claim, the split between a
 * deterministic and a transient failure, and the recovery of a job whose worker died.
 */

const stations: string[] = [];
const keys: string[] = [];

async function seedStation(): Promise<{ id: string; slug: string }> {
  const row = await prisma.station.create({
    data: { slug: `wk-${randomUUID().slice(0, 12)}`, name: "Render fixture", timezone: "UTC" },
    select: { id: true, slug: true },
  });
  stations.push(row.id);
  return row;
}

async function seedTrack(stationId: string): Promise<string> {
  const row = await prisma.track.create({
    data: { stationId, kind: "MUSIC", state: "UPLOADED", title: "Render fixture track" },
    select: { id: true },
  });
  return row.id;
}

/** Upload a file that is not audio, so the pipeline rejects it deterministically. */
async function uploadJunk(): Promise<string> {
  const dir = path.join(tmpdir(), "gnomeradio-worker-test");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${randomUUID()}.wav`);
  await writeFile(file, "this is not audio, it is a text file with a wav extension\n");
  const key = `incoming/test/${path.basename(file)}`;
  await getBucket().putFile(key, file, "audio/wav");
  await rm(file, { force: true });
  keys.push(key);
  return key;
}

afterAll(async () => {
  if (stations.length) await prisma.station.deleteMany({ where: { id: { in: stations } } });
  for (const key of keys) await getBucket().delete(key).catch(() => {});
  await prisma.$disconnect();
});

describe("airKeys", () => {
  it("puts the transcode version in the air keys so a re-render never leaves a gap", () => {
    const a = airKeys("trk1", 1, "flac");
    const b = airKeys("trk1", 2, "flac");
    expect(a.airOpusKey).toBe("air/trk1/1.opus");
    expect(b.airOpusKey).toBe("air/trk1/2.opus");
    // The master is version free: it is the same archived file whatever the air
    // rendition was encoded from.
    expect(a.masterKey).toBe(b.masterKey);
  });
});

describe("runAudioJobs", () => {
  it("rejects a missing source object with zero retries", async () => {
    const station = await seedStation();
    const trackId = await seedTrack(station.id);
    const job = await prisma.audioJob.create({
      data: { kind: "RENDER", trackId, sourceKey: `incoming/test/${randomUUID()}.wav` },
      select: { id: true },
    });

    const res = await runAudioJobs({ budgetMs: 30_000 });
    expect(res.processed).toBeGreaterThanOrEqual(1);

    const after = await prisma.audioJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(after.state).toBe("FAILED");
    expect(after.deterministic).toBe(true);
    // One attempt and no more. Retrying cannot conjure bytes that were never uploaded.
    expect(after.attempts).toBe(1);

    const track = await prisma.track.findUniqueOrThrow({ where: { id: trackId } });
    expect(track.state).toBe("REJECTED");
    expect(track.qcNote).toBeTruthy();
  });

  it("rejects a file the decoder cannot read, with a message an artist can act on", async () => {
    const station = await seedStation();
    const trackId = await seedTrack(station.id);
    const sourceKey = await uploadJunk();
    const job = await prisma.audioJob.create({
      data: { kind: "RENDER", trackId, sourceKey },
      select: { id: true },
    });

    await runAudioJobs({ budgetMs: 60_000 });

    const after = await prisma.audioJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(after.state).toBe("FAILED");
    expect(after.deterministic).toBe(true);
    expect(after.attempts).toBe(1);
    expect(after.error).toBeTruthy();

    const track = await prisma.track.findUniqueOrThrow({ where: { id: trackId } });
    expect(track.state).toBe("REJECTED");
    expect(track.airOpusKey).toBeNull();
  });

  it("returns a job whose worker died to the queue with its attempts intact", async () => {
    const station = await seedStation();
    const trackId = await seedTrack(station.id);
    const job = await prisma.audioJob.create({
      data: {
        kind: "RENDER",
        trackId,
        sourceKey: `incoming/test/${randomUUID()}.wav`,
        state: "RUNNING",
        attempts: 2,
        lockedAt: new Date(Date.now() - 2 * 3_600_000),
        lockedBy: "a-worker-that-is-gone",
      },
      select: { id: true },
    });

    // Zero budget, so the pass reclaims and claims nothing. The reclaim has to happen
    // before the claim loop or a crashed worker's row is never picked up again.
    const res = await runAudioJobs({ budgetMs: 0 });
    expect(res.reclaimed).toBeGreaterThanOrEqual(1);

    const after = await prisma.audioJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(after.state).toBe("QUEUED");
    expect(after.attempts).toBe(2);
    expect(after.lockedBy).toBeNull();
  });

  it("claims a row once, so a second pass cannot take a job that is already running", async () => {
    const station = await seedStation();
    const trackId = await seedTrack(station.id);
    await prisma.audioJob.create({
      data: {
        kind: "RENDER",
        trackId,
        sourceKey: `incoming/test/${randomUUID()}.wav`,
        state: "RUNNING",
        lockedAt: new Date(),
        lockedBy: "another-worker",
      },
    });

    const res = await runAudioJobs({ budgetMs: 5_000 });
    const mine = await prisma.audioJob.findFirstOrThrow({ where: { trackId } });
    expect(mine.state).toBe("RUNNING");
    expect(mine.lockedBy).toBe("another-worker");
    expect(res.reclaimed).toBe(0);
  });
});
