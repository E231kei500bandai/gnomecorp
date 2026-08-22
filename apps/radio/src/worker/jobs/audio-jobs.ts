import "@/lib/server-guard";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { mkdir, rm, writeFile } from "node:fs/promises";

import { DEFAULT_TARGET, type AudioFailure, type RenderedAsset, renderAsset } from "@gnomecorp/audio";
import { PREFIX, getBucket } from "@gnomecorp/bucket";

import { prisma } from "@/lib/db";
import type { TrackState } from "@/generated/prisma/enums";
import type { StationModel, TrackModel } from "@/generated/prisma/models";
import { audit } from "@/lib/audit";
import { notifyOnce } from "@/lib/discord";
import { isRenderPaused } from "@/lib/settings";

/**
 * The render queue.
 *
 * Four rules hold this together, and each of them is a production incident somebody
 * else has already had.
 *
 * CLAIMING IS A GUARDED updateMany AND PROCEEDS ONLY ON count === 1. Read-then-write
 * lets two workers claim the same row and run two ffmpeg processes over the same audio.
 *
 * NO ROW LOCK IS HELD ACROSS THE CHILD PROCESS. A render is minutes of native work. A
 * transaction open for that long pins a connection, blocks vacuum and eventually takes
 * the pool with it, so the claim commits before anything is spawned and the state
 * transition is a separate write afterwards.
 *
 * DETERMINISTIC FAILURES GET ZERO RETRIES. A file with no audio stream, a file over the
 * duration cap and a decode error all fail identically on every attempt, so retrying is
 * pure cost and delays the artist-visible answer. Only transient failures back off, and
 * they land in QUARANTINED rather than retrying forever.
 *
 * A RUN IS BOUNDED BY WALL CLOCK. The scheduler gives this job a timeout; the budget
 * here is what makes the job yield of its own accord instead, so the timeout is the
 * backstop rather than the mechanism.
 */

/** Transient attempts before a job is parked for an operator. Mirrors AdIngestQuarantine. */
const MAX_ATTEMPTS = 5;

/** Work per call. The scheduler's timeout sits above this with room to finish an asset. */
const RUN_BUDGET_MS = 60_000;

/** A RUNNING row older than this belongs to a worker that is gone. */
const STUCK_MS = 30 * 60_000;

/** Backoff per attempt: 1, 4, 9, 16 minutes. */
function backoffMs(attempts: number): number {
  return Math.min(60, attempts * attempts) * 60_000;
}

const WORKER_ID = `${hostname()}:${process.pid}`;

export interface AudioJobsResult {
  skipped?: string;
  reclaimed: number;
  processed: number;
  done: number;
  failed: number;
  quarantined: number;
  retrying: number;
}

/**
 * Scratch space for renders.
 *
 * A Railway volume rather than /tmp, because it is undocumented whether Railway's /tmp
 * is RAM backed, and a RAM backed scratch directory would put a 600 MB master back in
 * memory after all the work done to keep it out.
 */
export function scratchDir(): string {
  return process.env.RADIO_SCRATCH_DIR || path.join(tmpdir(), "gnomeradio-render");
}

export interface AirKeys {
  masterKey: string;
  airOpusKey: string;
  airAacKey: string;
  peaksKey: string;
}

/**
 * Where a rendered asset lives.
 *
 * The air keys carry transcodeVersion, so re-rendering the catalogue at a new loudness
 * target writes new objects beside the old ones and flips a column. There is no window
 * in which a track has no playable asset, and the previous rendition stays reachable
 * for as long as a client is holding its URL.
 */
export function airKeys(trackId: string, transcodeVersion: number, masterExt: string): AirKeys {
  return {
    masterKey: `${PREFIX.master}/${trackId}.${masterExt}`,
    airOpusKey: `${PREFIX.air}/${trackId}/${transcodeVersion}.opus`,
    airAacKey: `${PREFIX.air}/${trackId}/${transcodeVersion}.m4a`,
    peaksKey: `${PREFIX.peaks}/${trackId}/${transcodeVersion}.dat`,
  };
}

const CONTENT_TYPES: Record<string, string> = {
  opus: "audio/ogg",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  mp4: "audio/mp4",
  flac: "audio/flac",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  dat: "application/octet-stream",
};

function contentTypeFor(file: string): string {
  return CONTENT_TYPES[path.extname(file).replace(".", "").toLowerCase()] ?? "application/octet-stream";
}

/** Upload the four rendered objects and return the keys they landed on. */
export async function storeRendered(
  trackId: string,
  transcodeVersion: number,
  rendered: RenderedAsset,
): Promise<AirKeys> {
  const bucket = getBucket();
  const masterExt = path.extname(rendered.master.path).replace(".", "") || "bin";
  const keys = airKeys(trackId, transcodeVersion, masterExt);

  await bucket.putFile(keys.masterKey, rendered.master.path, contentTypeFor(rendered.master.path));
  await bucket.putFile(keys.airOpusKey, rendered.airOpus.path, "audio/ogg");
  await bucket.putFile(keys.airAacKey, rendered.airAac.path, "audio/mp4");
  if (rendered.peaks.path) {
    await bucket.putFile(keys.peaksKey, rendered.peaks.path, "application/octet-stream");
  } else {
    await bucket.put(keys.peaksKey, rendered.peaks.data, "application/octet-stream");
  }

  return keys;
}

/**
 * Every Track column the render measured. Nothing here is typed by a human, which is
 * the point: markersVerifiedAt stays untouched, so an unedited row reads as detector
 * output rather than as a reviewed one.
 */
export function trackFieldsFromRender(rendered: RenderedAsset, keys: AirKeys) {
  return {
    ...keys,
    durationMs: rendered.durationMs,
    cueInMs: rendered.cueInMs,
    cueOutMs: rendered.cueOutMs,
    lufsIntegrated: rendered.lufsIntegrated,
    truePeakDb: rendered.truePeakDb,
    lra: rendered.lra,
    playoutGainDb: rendered.playoutGainDb,
    playoutGainClamped: rendered.playoutGainClamped,
    loudnormLinearHeld: rendered.loudnormLinearHeld,
    clipped: rendered.clipped,
    renderToolVersion: rendered.renderToolVersion,
    sourceCodec: rendered.probe.codecName,
    sourceContainer: rendered.probe.formatName,
    sha256: rendered.sourceSha256,
    bytes: rendered.sourceBytes,
  };
}

/** States a render may advance out of on its own. Anything else is a reviewer's call. */
const PRE_REVIEW: TrackState[] = ["DRAFT", "UPLOADING", "UPLOADED", "SCANNING"];

interface RenderSpec {
  /** Overrides the post-render state. House imaging goes straight to READY. */
  nextState?: TrackState;
}

function readSpec(value: unknown): RenderSpec {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const next = (value as Record<string, unknown>).nextState;
  return typeof next === "string" ? { nextState: next as TrackState } : {};
}

export async function runAudioJobs(opts: { now?: Date; budgetMs?: number } = {}): Promise<AudioJobsResult> {
  const out: AudioJobsResult = {
    reclaimed: 0,
    processed: 0,
    done: 0,
    failed: 0,
    quarantined: 0,
    retrying: 0,
  };
  if (await isRenderPaused()) return { ...out, skipped: "render_paused" };

  const now = opts.now ?? new Date();
  const budgetMs = opts.budgetMs ?? RUN_BUDGET_MS;
  const startedAt = Date.now();

  // A worker killed mid-render leaves a RUNNING row nobody will ever finish. Returning
  // it to QUEUED with attempts intact means a crash recovers without an operator, and
  // the attempt counter still walks it to QUARANTINED if the file is the problem.
  const reclaimed = await prisma.audioJob.updateMany({
    where: { state: "RUNNING", lockedAt: { lt: new Date(now.getTime() - STUCK_MS) } },
    data: { state: "QUEUED", lockedAt: null, lockedBy: null },
  });
  out.reclaimed = reclaimed.count;

  while (Date.now() - startedAt < budgetMs) {
    const candidate = await prisma.audioJob.findFirst({
      where: {
        state: "QUEUED",
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }],
      },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    if (!candidate) break;

    const claim = await prisma.audioJob.updateMany({
      where: { id: candidate.id, state: "QUEUED" },
      data: {
        state: "RUNNING",
        lockedAt: new Date(),
        lockedBy: WORKER_ID,
        attempts: { increment: 1 },
      },
    });
    // Somebody else took it between the read and the write. Look for another.
    if (claim.count !== 1) continue;

    out.processed += 1;
    const outcome = await runOne(candidate.id);
    out[outcome] += 1;
  }

  return out;
}

type Outcome = "done" | "failed" | "quarantined" | "retrying";

async function runOne(jobId: string): Promise<Outcome> {
  const job = await prisma.audioJob.findUnique({
    where: { id: jobId },
    include: { track: true },
  });
  if (!job) return "failed";

  const track = job.track;
  if (!track) {
    return finishDeterministic(jobId, null, "This job has no track attached.", "job has no trackId");
  }
  if (!job.sourceKey) {
    return finishDeterministic(jobId, track, "No uploaded file is attached to this track.", "job has no sourceKey");
  }

  const station = await prisma.station.findUnique({ where: { id: track.stationId } });
  if (!station) {
    return finishDeterministic(jobId, track, "This track is not attached to a station.", "station missing");
  }

  const workDir = path.join(scratchDir(), jobId);
  try {
    return await renderInto(workDir, job.id, job.attempts, job.sourceKey, track, station, readSpec(job.spec));
  } catch (err) {
    // An unexpected throw is the machine's fault until proven otherwise, so it backs
    // off rather than rejecting an artist's upload on a bug in this file.
    return finishTransient(jobId, job.attempts, String(err).slice(0, 500));
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function renderInto(
  workDir: string,
  jobId: string,
  attempts: number,
  sourceKey: string,
  track: TrackModel,
  station: StationModel,
  spec: RenderSpec,
): Promise<Outcome> {
  const bucket = getBucket();

  const head = await bucket.head(sourceKey);
  if (!head) {
    // A missing object is not transient. The upload never completed, and no number of
    // retries will conjure the bytes; the artist has to upload again.
    return finishDeterministic(
      jobId,
      track,
      "The uploaded file could not be found. Upload it again.",
      `missing object ${sourceKey}`,
    );
  }

  await mkdir(workDir, { recursive: true });
  const input = path.join(workDir, `source${path.extname(sourceKey) || ".bin"}`);
  // BucketDriver has no streaming read, so this is one buffer of the whole source. It
  // is the one place in the render path that scales with file size, and it is worth a
  // streaming getObject on the driver before the 600 MB cap is ever exercised.
  await writeFile(input, await bucket.getBytes(sourceKey));

  const rendered = await renderAsset(input, {
    kind: track.kind,
    outDir: workDir,
    basename: track.id,
    target: {
      lufs: station.lufsTarget,
      truePeakDb: station.truePeakDbtp,
      lra: DEFAULT_TARGET.lra,
    },
  });

  if (!rendered.ok) {
    return rendered.kind === "deterministic"
      ? finishDeterministic(jobId, track, rendered.message, failureDetail(rendered))
      : finishTransient(jobId, attempts, failureDetail(rendered));
  }

  const keys = await storeRendered(track.id, track.transcodeVersion, rendered.value);
  const nextState = spec.nextState ?? (PRE_REVIEW.includes(track.state) ? "PENDING_REVIEW" : track.state);

  await prisma.$transaction([
    prisma.track.update({
      where: { id: track.id },
      data: { ...trackFieldsFromRender(rendered.value, keys), state: nextState },
    }),
    prisma.audioJob.updateMany({
      where: { id: jobId, state: "RUNNING" },
      data: { state: "DONE", finishedAt: new Date(), error: null, lockedAt: null, lockedBy: null },
    }),
  ]);

  await audit("service:worker", "radio.track.rendered", {
    trackId: track.id,
    jobId,
    lufs: rendered.value.lufsIntegrated,
    durationMs: rendered.value.durationMs,
    linearHeld: rendered.value.loudnormLinearHeld,
  });

  // The archived master supersedes the upload, and the upload's sha256 and byte length
  // are on the row, so the original is redundant the moment the state above commits.
  // Keeping it would roughly double the storage bill for nothing: a 96 kHz WAV is an
  // order of magnitude larger than the FLAC that replaces it. Guarded on the prefix so a
  // re-render, whose source IS the master, can never delete the only copy of anything.
  if (sourceKey.startsWith(`${PREFIX.incoming}/`)) {
    await bucket.delete(sourceKey).catch((err) => {
      console.warn("[radio:render] could not remove the source object", sourceKey, err);
    });
  }

  return "done";
}

function failureDetail(f: AudioFailure): string {
  return `${f.code}: ${f.detail ?? f.message}`.slice(0, 500);
}

/**
 * The file is the problem. FAILED, no retry, and the message goes on the track where
 * the artist can read it. `updateMany` guarded on RUNNING so a reclaim that raced this
 * write cannot resurrect a terminal row.
 */
async function finishDeterministic(
  jobId: string,
  track: TrackModel | null,
  message: string,
  detail: string,
): Promise<Outcome> {
  await prisma.audioJob.updateMany({
    where: { id: jobId, state: "RUNNING" },
    data: {
      state: "FAILED",
      deterministic: true,
      error: `${message} (${detail})`.slice(0, 1000),
      finishedAt: new Date(),
      lockedAt: null,
      lockedBy: null,
    },
  });
  if (track) {
    await prisma.track.update({
      where: { id: track.id },
      data: { state: "REJECTED", qcNote: message.slice(0, 500) },
    });
    await audit("service:worker", "radio.track.render_rejected", { trackId: track.id, jobId, detail });
  }
  return "failed";
}

/** The machine is the problem. Back off, and park it for an operator at the cap. */
async function finishTransient(jobId: string, attempts: number, detail: string): Promise<Outcome> {
  const spent = attempts + 1;
  if (spent >= MAX_ATTEMPTS) {
    await prisma.audioJob.updateMany({
      where: { id: jobId, state: "RUNNING" },
      data: {
        state: "QUARANTINED",
        error: detail,
        finishedAt: new Date(),
        lockedAt: null,
        lockedBy: null,
      },
    });
    await notifyOnce(
      `audio-quarantine:${jobId}`,
      `Radio render job ${jobId} quarantined after ${spent} attempts: ${detail.slice(0, 200)}`,
      6 * 3_600_000,
    );
    return "quarantined";
  }

  await prisma.audioJob.updateMany({
    where: { id: jobId, state: "RUNNING" },
    data: {
      state: "QUEUED",
      error: detail,
      nextAttemptAt: new Date(Date.now() + backoffMs(spent)),
      lockedAt: null,
      lockedBy: null,
    },
  });
  return "retrying";
}
