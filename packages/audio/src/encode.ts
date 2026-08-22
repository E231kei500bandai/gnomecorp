/**
 * Master archive, the two air renditions, and the render entry point.
 *
 * The master is kept UNNORMALIZED, at the artist's level. That is what makes the
 * station loudness target a config value rather than a re-upload campaign: changing it
 * writes new air objects from the masters and flips a column.
 *
 * The air renditions take pass one's measurements back as measured_* with linear=true,
 * which reduces loudnorm to a constant gain plus a true-peak limiter and leaves the
 * artist's dynamics alone. Three things make that harder than it reads:
 *
 * - Four measured_* values double as "unset" sentinels and silently force dynamic mode
 *   with no warning (measured_I=0, measured_LRA=0, measured_TP=99, measured_thresh=-70).
 *   Steady-state content legitimately measures LRA 0.00, so this fires on real music.
 * - A clipped file measures POSITIVE integrated loudness, which is outside measured_I's
 *   [-99, 0] range and is a hard ffmpeg failure rather than a warning.
 * - When linear falls back to dynamic on high-crest content the output can land far off
 *   target with exit code 0: a fixture asking for -16 LUFS rendered at -37.6. Reading
 *   normalization_type is not enough, so every rendition is re-measured and a miss is
 *   re-rendered without the measured values.
 *
 * -ar is mandatory on every pass two, because loudnorm in dynamic mode emits 192 kHz
 * and passes the input rate through in linear mode, so the output rate is otherwise
 * unpredictable.
 */

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";

import {
  DEFAULT_TARGET,
  type AnalyseResult,
  type LoudnessTarget,
  type MeasuredLoudness,
  analyse,
  measureLoudness,
} from "./analyse";
import {
  ENCODE_SPEED,
  type AudioResult,
  deterministic,
  failureFor,
  ffmpegVersion,
  runFfmpeg,
  timeoutFor,
  withAudioSlot,
} from "./ffmpeg";
import { type ProbeResult, checkDuration, probe } from "./probe";
import { renderPeaks, type PeaksResult } from "./peaks";

/** Bumped when the chain changes shape, so a re-render can be told from a first render. */
export const PIPELINE_VERSION = 1;

export const AIR_OPUS_BITRATE = "128k";
/** 160k rather than 128k: there is no libfdk_aac, and the native encoder needs the bits. */
export const AIR_AAC_BITRATE = "160k";
export const AIR_OPUS_RATE = 48000;
export const AIR_AAC_RATE = 44100;

/**
 * Cap on upward gain. A file measuring -60 LUFS is a broken export, and lifting it 44 dB
 * would put its noise floor on air. Attenuation is never clamped, because a master that
 * is too loud has to come down or it dominates the hour.
 */
export const MAX_PLAYOUT_BOOST_DB = 24;

/**
 * How far the rendered file may sit from target before the other loudnorm mode is
 * tried. Measured on real renders: wide-LRA content lands about 1.7 dB off in either
 * mode, and re-rendering it plain came out WORSE (3.2 dB off), so a tight trigger would
 * spend a second encode to lose ground. A miss past 2 dB is the symptom of the real
 * fault, which is a linear request silently falling back to dynamic and landing 20 dB
 * down.
 */
const RETRY_TOLERANCE_DB = 2.0;
/** Past this the file cannot go to air at all, in either mode. */
const UNAIRABLE_MISS_DB = 6.0;

export interface ClampedMeasured {
  measuredI: number;
  measuredLra: number;
  measuredTp: number;
  measuredThresh: number;
  offset: number;
  /** False when a value collides with an unset sentinel or sits outside its range. */
  linearPossible: boolean;
}

export function clampMeasured(m: MeasuredLoudness): ClampedMeasured {
  const i = Math.min(0, Math.max(-99, m.inputI));
  const lra = Math.min(99, Math.max(0.01, m.inputLra));
  const tp = Math.min(98.9, Math.max(-99, m.inputTp));
  const thresh = Math.min(0, Math.max(-99, m.inputThresh));
  return {
    measuredI: i,
    measuredLra: lra,
    measuredTp: tp,
    measuredThresh: thresh,
    offset: Math.min(99, Math.max(-99, m.targetOffset)),
    // inputI at or above 0 clamps onto the unset sentinel, and thresh of exactly -70 is
    // the sentinel outright. Either way linear cannot be asked for honestly.
    linearPossible: m.inputI < 0 && m.inputThresh !== -70 && Number.isFinite(m.inputI),
  };
}

export interface GainPlan {
  playoutGainDb: number;
  playoutGainClamped: boolean;
  /** The target actually rendered to, which differs from the station target when clamped. */
  effectiveTarget: LoudnessTarget;
}

export function planGain(measured: MeasuredLoudness, target: LoudnessTarget): GainPlan {
  const requested = target.lufs - measured.inputI;
  if (requested <= MAX_PLAYOUT_BOOST_DB) {
    return { playoutGainDb: round2(requested), playoutGainClamped: false, effectiveTarget: target };
  }
  // loudnorm only accepts an integrated target in [-70, -5].
  const lufs = Math.min(-5, Math.max(-70, measured.inputI + MAX_PLAYOUT_BOOST_DB));
  return {
    playoutGainDb: round2(lufs - measured.inputI),
    playoutGainClamped: true,
    effectiveTarget: { ...target, lufs: round2(lufs) },
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function loudnormFilter(target: LoudnessTarget, m: ClampedMeasured | null): string {
  const base = `loudnorm=I=${target.lufs}:TP=${target.truePeakDb}:LRA=${target.lra}`;
  if (!m) return `${base}:print_format=json`;
  return (
    `${base}:measured_I=${m.measuredI}:measured_LRA=${m.measuredLra}` +
    `:measured_TP=${m.measuredTp}:measured_thresh=${m.measuredThresh}` +
    `:offset=${m.offset}:linear=true:print_format=json`
  );
}

export interface MasterArchive {
  path: string;
  /** flac for a lossless source, verbatim for a lossy one. */
  mode: "flac" | "verbatim";
  bytes: number;
  sha256: string;
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    const s = createReadStream(file);
    s.on("data", (c) => hash.update(c));
    s.on("error", reject);
    s.on("end", () => resolve());
  });
  return hash.digest("hex");
}

function verbatimExt(codecName: string, input: string): string {
  switch (codecName) {
    case "mp3":
      return "mp3";
    case "aac":
      return "m4a";
    case "opus":
      return "opus";
    case "vorbis":
      return "ogg";
    default: {
      const ext = path.extname(input).replace(".", "");
      return ext || "bin";
    }
  }
}

/**
 * Lossless in becomes FLAC at compression level 8. Lossy in is kept byte for byte,
 * because FLAC of a 320 kbps MP3 is larger than the MP3 and recovers nothing.
 */
export async function archiveMaster(
  input: string,
  probed: ProbeResult,
  outDir: string,
  basename: string,
): Promise<AudioResult<MasterArchive>> {
  if (!probed.lossless) {
    const out = path.join(outDir, `${basename}.master.${verbatimExt(probed.codecName, input)}`);
    try {
      await copyFile(input, out);
    } catch (e) {
      return { ok: false, kind: "transient", code: "io_error", message: "Could not store the master file.", detail: String(e) };
    }
    const s = await stat(out);
    return { ok: true, value: { path: out, mode: "verbatim", bytes: s.size, sha256: await sha256File(out) } };
  }

  const out = path.join(outDir, `${basename}.flac`);
  const r = await runFfmpeg(
    [
      "-loglevel", "error",
      "-y",
      "-i", input,
      "-map", "a:0",
      "-vn",
      "-map_metadata", "-1",
      "-map_chapters", "-1",
      "-c:a", "flac",
      "-compression_level", "8",
      out,
    ],
    { timeoutMs: timeoutFor(probed.durationMs, ENCODE_SPEED, 120_000) },
  );
  if (!r.ok) return r;
  const fail = failureFor(r.value, "master archive");
  if (fail) return fail;
  const s = await stat(out);
  return { ok: true, value: { path: out, mode: "flac", bytes: s.size, sha256: await sha256File(out) } };
}

export interface AirRendition {
  path: string;
  codec: "opus" | "aac";
  bytes: number;
  sampleRate: number;
  bitrate: string;
  durationMs: number;
  /** What loudnorm decided, which is not always what it was asked for. */
  normalizationType: string;
  linearHeld: boolean;
  usedMeasured: boolean;
  /** Re-rendered without measured_* after the first attempt missed target. */
  retried: boolean;
  measuredAfter: MeasuredLoudness;
  offTargetDb: number;
}

export interface AirOptions {
  codec: "opus" | "aac";
  bitrate?: string;
  sampleRate?: number;
  durationMs: number;
  target: LoudnessTarget;
  measured: MeasuredLoudness;
  timeoutMs?: number;
}

interface AirEncodeShape {
  codec: "opus" | "aac";
  bitrate: string;
  sampleRate: number;
}

function airArgs(input: string, out: string, filter: string, o: AirEncodeShape): string[] {
  const common = [
    "-y",
    "-i", input,
    "-map", "a:0",
    "-map_metadata", "-1",
    "-map_chapters", "-1",
    "-vn",
    "-af", filter,
    "-ar", String(o.sampleRate),
    "-ac", "2",
  ];
  if (o.codec === "opus") {
    return [...common, "-c:a", "libopus", "-b:a", o.bitrate, "-vbr", "on", "-application", "audio", "-f", "ogg", out];
  }
  // -map_metadata -1 leaves the encoder tag behind in MP4; bitexact is what drops it.
  return [
    ...common,
    "-c:a", "aac",
    "-profile:a", "aac_low",
    "-b:a", o.bitrate,
    "-movflags", "+faststart",
    "-fflags", "+bitexact",
    "-flags:a", "+bitexact",
    "-f", "mp4",
    out,
  ];
}

export async function renderAir(input: string, out: string, o: AirOptions): Promise<AudioResult<AirRendition>> {
  const bitrate = o.bitrate ?? (o.codec === "opus" ? AIR_OPUS_BITRATE : AIR_AAC_BITRATE);
  const sampleRate = o.sampleRate ?? (o.codec === "opus" ? AIR_OPUS_RATE : AIR_AAC_RATE);
  const timeoutMs = o.timeoutMs ?? timeoutFor(o.durationMs, ENCODE_SPEED, 120_000);
  const clamped = clampMeasured(o.measured);

  const attempt = async (useMeasured: boolean, target: string): Promise<AudioResult<{ normalizationType: string }>> => {
    const filter = loudnormFilter(o.target, useMeasured ? clamped : null);
    // No -loglevel here: lowering it would suppress the JSON that reports whether
    // linear held, and the pass would come back silent with exit code 0.
    const r = await runFfmpeg(airArgs(input, target, filter, { codec: o.codec, bitrate, sampleRate }), { timeoutMs });
    if (!r.ok) return r;
    const fail = failureFor(r.value, `air ${o.codec}`);
    if (fail) return fail;
    const json = parseType(r.value.stderr);
    return { ok: true, value: { normalizationType: json } };
  };

  let usedMeasured = clamped.linearPossible;
  let render = await attempt(usedMeasured, out);
  if (!render.ok) return render;

  let after = await measureLoudness(out, o.target, timeoutMs);
  if (!after.ok) return after;
  let offTargetDb = round2(Math.abs(after.value.inputI - o.target.lufs));
  let retried = false;

  // Linear was asked for, dynamic was delivered, and the file landed nowhere near
  // target with exit code 0. The other mode is rendered beside it and the closer of the
  // two is kept, so a retry can never make the result worse than the first attempt.
  // linearPossible false means the first attempt was already the plain one and there is
  // no second mode to try, so a retry would re-encode the identical command.
  if (offTargetDb > RETRY_TOLERANCE_DB && clamped.linearPossible) {
    retried = true;
    // The alternative is the other mode: plain when the first pass fed measurements
    // back, measured when it could not.
    const altUsesMeasured = !usedMeasured;
    const alt = `${out}.alt`;
    const altRender = await attempt(altUsesMeasured, alt);
    if (altRender.ok) {
      const altAfter = await measureLoudness(alt, o.target, timeoutMs);
      if (altAfter.ok) {
        const altOff = round2(Math.abs(altAfter.value.inputI - o.target.lufs));
        if (altOff < offTargetDb) {
          await rename(alt, out);
          usedMeasured = altUsesMeasured;
          render = altRender;
          after = altAfter;
          offTargetDb = altOff;
        }
      }
    }
    await rm(alt, { force: true });
  }

  const probed = await probe(out);
  if (!probed.ok) return probed;
  const s = await stat(out);

  return {
    ok: true,
    value: {
      path: out,
      codec: o.codec,
      bytes: s.size,
      sampleRate,
      bitrate,
      durationMs: probed.value.durationMs,
      normalizationType: render.value.normalizationType,
      linearHeld: usedMeasured && render.value.normalizationType === "linear",
      usedMeasured,
      retried,
      measuredAfter: after.value,
      offTargetDb,
    },
  };
}

function parseType(stderr: string): string {
  const m = /"normalization_type"\s*:\s*"([a-z]+)"/.exec(stderr);
  return m ? m[1] : "";
}

export interface RenderOptions {
  /** AssetKind name. Only MUSIC gets the 12-minute cap. */
  kind: string;
  outDir: string;
  basename?: string;
  target?: LoudnessTarget;
  opusBitrate?: string;
  aacBitrate?: string;
}

export interface RenderedAsset {
  master: MasterArchive;
  airOpus: AirRendition;
  airAac: AirRendition;
  peaks: PeaksResult;

  sourceSha256: string;
  sourceBytes: number;

  /** The number the log schedules against. See the comment at the assignment. */
  durationMs: number;
  sourceDurationMs: number;
  cueInMs: number;
  cueOutMs: number;
  lufsIntegrated: number;
  truePeakDb: number;
  lra: number;
  playoutGainDb: number;
  playoutGainClamped: boolean;
  loudnormLinearHeld: boolean;
  clipped: boolean;
  renderToolVersion: string;

  probe: ProbeResult;
  analysis: AnalyseResult;
}

/**
 * Input path plus a target config to a full set of rendered files and every measured
 * value a Track row needs. Touches no database and no bucket, so it is testable on its
 * own and the worker owns all the I/O policy.
 */
export async function renderAsset(input: string, opts: RenderOptions): Promise<AudioResult<RenderedAsset>> {
  return withAudioSlot(() => renderInner(input, opts));
}

async function renderInner(input: string, opts: RenderOptions): Promise<AudioResult<RenderedAsset>> {
  const basename = opts.basename ?? "asset";
  const target = opts.target ?? DEFAULT_TARGET;

  try {
    await mkdir(opts.outDir, { recursive: true });
  } catch (e) {
    return { ok: false, kind: "transient", code: "io_error", message: "Could not open the render directory.", detail: String(e) };
  }

  const probed = await probe(input);
  if (!probed.ok) return probed;

  // Enforced on the probed duration, never on a byte count.
  const cap = checkDuration(opts.kind, probed.value.durationMs);
  if (!cap.ok) return cap;

  const analysis = await analyse(input, { durationMs: probed.value.durationMs, target });
  if (!analysis.ok) return analysis;
  if (analysis.value.allSilent) {
    return deterministic("silent", "That file is silent all the way through. Check the export and upload it again.");
  }

  const gain = planGain(analysis.value.measured, target);

  const master = await archiveMaster(input, probed.value, opts.outDir, basename);
  if (!master.ok) return master;

  const airOpus = await renderAir(input, path.join(opts.outDir, `${basename}.opus`), {
    codec: "opus",
    bitrate: opts.opusBitrate,
    durationMs: probed.value.durationMs,
    target: gain.effectiveTarget,
    measured: analysis.value.measured,
  });
  if (!airOpus.ok) return airOpus;

  const airAac = await renderAir(input, path.join(opts.outDir, `${basename}.m4a`), {
    codec: "aac",
    bitrate: opts.aacBitrate,
    durationMs: probed.value.durationMs,
    target: gain.effectiveTarget,
    measured: analysis.value.measured,
  });
  if (!airAac.ok) return airAac;

  const worstMiss = Math.max(airOpus.value.offTargetDb, airAac.value.offTargetDb);
  if (worstMiss > UNAIRABLE_MISS_DB) {
    return deterministic(
      "off_target",
      "We could not bring this file to the station loudness level. Re-export it with less limiting and upload it again.",
      `off target by ${worstMiss} dB after fallback`,
    );
  }

  const peaks = await renderPeaks(input, {
    outPath: path.join(opts.outDir, `${basename}.peaks`),
    durationMsHint: probed.value.durationMs,
  });
  if (!peaks.ok) return peaks;

  const sourceSha256 = await sha256File(input);
  const sourceStat = await stat(input);
  const ffmpeg = await ffmpegVersion();

  // A log item shorter than the file truncates audio at the boundary; one slightly
  // longer plays a few ms of silence. The renditions differ by single-digit ms from
  // the source (Opus carries pre-skip), so the longest is the safe one to schedule.
  const durationMs = Math.max(probed.value.durationMs, airOpus.value.durationMs, airAac.value.durationMs);

  return {
    ok: true,
    value: {
      master: master.value,
      airOpus: airOpus.value,
      airAac: airAac.value,
      peaks: peaks.value,
      sourceSha256,
      sourceBytes: sourceStat.size,
      durationMs,
      sourceDurationMs: probed.value.durationMs,
      cueInMs: analysis.value.cueInMs,
      cueOutMs: Math.min(analysis.value.cueOutMs, durationMs),
      lufsIntegrated: analysis.value.lufsIntegrated,
      truePeakDb: analysis.value.truePeakDb,
      lra: analysis.value.lra,
      playoutGainDb: gain.playoutGainDb,
      playoutGainClamped: gain.playoutGainClamped,
      loudnormLinearHeld: airOpus.value.linearHeld && airAac.value.linearHeld,
      clipped: analysis.value.clipped,
      renderToolVersion: `radio-audio/${PIPELINE_VERSION} ffmpeg/${ffmpeg}`,
      probe: probed.value,
      analysis: analysis.value,
    },
  };
}
