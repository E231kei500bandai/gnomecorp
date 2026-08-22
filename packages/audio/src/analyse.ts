/**
 * One decode pass, four analyses: astats, silencedetect, ebur128, loudnorm.
 *
 * Running them separately costs three extra decodes per ingest for nothing. Chained
 * they cost one, and the measured peak working set for the whole chain is 82 MB on a
 * 10-minute file regardless of length, because every filter here streams.
 *
 * Every trap in this file was paid for once already:
 *
 * - `-loglevel error` and `-loglevel warning` silently suppress the loudnorm JSON and
 *   all silencedetect output, with exit code 0 and an empty stderr. Analysis passes
 *   run at default loglevel. Only pure encodes may quieten.
 * - The loudnorm JSON is on stderr, preceded by a `[Parsed_loudnorm_N @ ...]` line and
 *   followed by more log lines, so stderr does not parse as JSON.
 * - In a chain the prefix is `Parsed_loudnorm_3`, not `_0`.
 * - Pass one keys are input_i / input_tp / input_lra / input_thresh / target_offset.
 *   measured_I and friends are the pass TWO parameter names and read undefined here.
 * - astats cannot see intersample clipping: a fixture sitting at -1.00 dBFS measured
 *   +2.6 dBTP. True peak comes from ebur128 or loudnorm, never from astats.
 * - silencedetect drops the final silence_end when the silence runs to EOF, so a
 *   dangling silence_start falls back to the probed duration.
 */

import {
  ANALYSIS_SPEED,
  type AudioResult,
  deterministic,
  failureFor,
  runFfmpeg,
  timeoutFor,
  withAudioSlot,
} from "./ffmpeg";
import { probe } from "./probe";

export interface LoudnessTarget {
  lufs: number;
  truePeakDb: number;
  lra: number;
}

/** Broadcast target. -16 LUFS is the web-audio convention the estate renders to. */
export const DEFAULT_TARGET: LoudnessTarget = { lufs: -16, truePeakDb: -1.5, lra: 11 };

/** What loudnorm pass one measured. These names match the JSON keys, deliberately. */
export interface MeasuredLoudness {
  inputI: number;
  inputTp: number;
  inputLra: number;
  inputThresh: number;
  targetOffset: number;
  /** "linear" or "dynamic", as loudnorm decided, not as it was asked. */
  normalizationType: string;
}

export interface SilenceSpan {
  startMs: number;
  /** Equals the file duration when the silence ran to EOF. */
  endMs: number;
}

export interface AnalyseResult {
  durationMs: number;
  measured: MeasuredLoudness;

  lufsIntegrated: number;
  /** The conservative reading of ebur128 and loudnorm, so the clip gate cannot be talked down. */
  truePeakDb: number;
  lra: number;

  samplePeakDb: number | null;
  flatFactor: number | null;
  absPeakCount: number | null;
  clipped: boolean;

  silences: SilenceSpan[];
  cueInMs: number;
  cueOutMs: number;
  allSilent: boolean;
}

const SILENCE_DB = -60;
const MIN_SILENCE_S = 0.25;
/** A lead-in silence has to start at the very top of the file to count as lead-in. */
const EDGE_TOL_S = 0.05;

/**
 * Clip gate. -0.1 dBTP rather than 0.0 because a true peak that close to the rail is
 * already reconstructing above it on most consumer DACs.
 */
const CLIP_TRUE_PEAK_DB = -0.1;

function numOrNull(v: string | undefined): number | null {
  if (v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * The loudnorm JSON block, anchored on its own log prefix. Keying on the last brace
 * happens to work today because ebur128's summary has no braces in it, but the anchor
 * survives another filter being added to the chain.
 */
export function parseLoudnormJson(stderr: string): Record<string, string> | null {
  const re = /\[Parsed_loudnorm[^\]]*\]\s*(\{[\s\S]*?\})/g;
  let last: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stderr)) !== null) last = m[1];
  if (!last) return null;
  try {
    return JSON.parse(last) as Record<string, string>;
  } catch {
    return null;
  }
}

export function toMeasured(json: Record<string, string>): MeasuredLoudness | null {
  const i = numOrNull(json.input_i);
  const tp = numOrNull(json.input_tp);
  const lra = numOrNull(json.input_lra);
  const thresh = numOrNull(json.input_thresh);
  const offset = numOrNull(json.target_offset);
  if (i === null || tp === null || lra === null || thresh === null || offset === null) return null;
  return {
    inputI: i,
    inputTp: tp,
    inputLra: lra,
    inputThresh: thresh,
    targetOffset: offset,
    normalizationType: json.normalization_type ?? "",
  };
}

export function parseSilences(stderr: string, durationMs: number): SilenceSpan[] {
  const spans: SilenceSpan[] = [];
  let openMs: number | null = null;
  const re = /silence_(start|end):\s*(-?\d+(?:\.\d+)?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stderr)) !== null) {
    const t = Math.round(Number(m[2]) * 1000);
    if (m[1] === "start") openMs = Math.max(0, t);
    else if (openMs !== null) {
      spans.push({ startMs: openMs, endMs: t });
      openMs = null;
    }
  }
  // A silence running to EOF never gets its end line, so close it at the file end.
  if (openMs !== null) spans.push({ startMs: openMs, endMs: durationMs });
  return spans;
}

export function cuesFrom(spans: SilenceSpan[], durationMs: number): { cueInMs: number; cueOutMs: number } {
  const tolMs = EDGE_TOL_S * 1000;
  let cueInMs = 0;
  let cueOutMs = durationMs;

  const first = spans[0];
  if (first && first.startMs <= tolMs) cueInMs = Math.min(first.endMs, durationMs);

  const last = spans[spans.length - 1];
  if (last && last.endMs >= durationMs - tolMs) cueOutMs = last.startMs;

  return { cueInMs, cueOutMs };
}

function parseAstats(stderr: string): {
  samplePeakDb: number | null;
  flatFactor: number | null;
  absPeakCount: number | null;
} {
  const grab = (label: string) => {
    const m = new RegExp(`${label}:\\s*(-?[\\d.]+|-?inf|nan)`).exec(stderr);
    return m ? numOrNull(m[1]) : null;
  };
  return {
    samplePeakDb: grab("Peak level dB"),
    flatFactor: grab("Flat factor"),
    absPeakCount: grab("Abs Peak count"),
  };
}

function parseEbur128TruePeak(stderr: string): number | null {
  const m = /True peak:\s*[\r\n]+\s*Peak:\s*(-?[\d.]+)\s*dBFS/.exec(stderr);
  return m ? numOrNull(m[1]) : null;
}

export interface AnalyseOptions {
  /** Probed duration. Analysis probes for itself when this is not supplied. */
  durationMs?: number;
  target?: LoudnessTarget;
  timeoutMs?: number;
}

/**
 * Gated on the process-wide slot. renderAsset() already holds it when it calls this,
 * and the slot is re-entrant, so the nested call passes straight through. probe() is
 * deliberately NOT gated: it is a sub-second metadata read and turning one away
 * because a render is running would be wrong.
 */
export function analyse(input: string, opts: AnalyseOptions = {}): Promise<AudioResult<AnalyseResult>> {
  return withAudioSlot(() => analyseInner(input, opts));
}

async function analyseInner(input: string, opts: AnalyseOptions): Promise<AudioResult<AnalyseResult>> {
  let durationMs = opts.durationMs;
  if (durationMs === undefined) {
    const p = await probe(input);
    if (!p.ok) return p;
    durationMs = p.value.durationMs;
  }
  const target = opts.target ?? DEFAULT_TARGET;
  const timeoutMs = opts.timeoutMs ?? timeoutFor(durationMs, ANALYSIS_SPEED, 60_000);

  const filters = [
    "astats=measure_perchannel=none:measure_overall=Peak_level+Abs_Peak_count+Flat_factor+Number_of_samples",
    `silencedetect=noise=${SILENCE_DB}dB:duration=${MIN_SILENCE_S}`,
    "ebur128=peak=true:framelog=quiet",
    `loudnorm=I=${target.lufs}:TP=${target.truePeakDb}:LRA=${target.lra}:print_format=json`,
  ].join(",");

  const r = await runFfmpeg(["-i", input, "-map", "a:0", "-af", filters, "-f", "null", "-"], { timeoutMs });
  if (!r.ok) return r;
  const fail = failureFor(r.value, "analysis");
  if (fail) return fail;
  if (r.value.stderrTruncated) {
    return deterministic("unreadable", "That file produced too much analysis output to read.");
  }

  const silences = parseSilences(r.value.stderr, durationMs);
  const { cueInMs, cueOutMs } = cuesFrom(silences, durationMs);

  const json = parseLoudnormJson(r.value.stderr);
  const measured = json ? toMeasured(json) : null;
  if (!measured) {
    // A file with nothing audible in it measures input_i "-inf", which is not a number
    // and not a loudness. Say what it actually is rather than blaming the export.
    if (cueOutMs <= cueInMs) {
      return deterministic("silent", "That file is silent all the way through. Check the export and upload it again.");
    }
    return deterministic(
      "decode_error",
      "We could not measure the loudness of this file. Re-export it and upload it again.",
      `no usable loudnorm json: ${JSON.stringify(json)}`,
    );
  }

  const astats = parseAstats(r.value.stderr);
  const eburTp = parseEbur128TruePeak(r.value.stderr);
  const truePeakDb = eburTp === null ? measured.inputTp : Math.max(eburTp, measured.inputTp);

  const clipped =
    truePeakDb >= CLIP_TRUE_PEAK_DB ||
    (astats.samplePeakDb !== null && astats.samplePeakDb >= -0.05 && (astats.flatFactor ?? 0) > 0);

  return {
    ok: true,
    value: {
      durationMs,
      measured,
      lufsIntegrated: measured.inputI,
      truePeakDb,
      lra: measured.inputLra,
      samplePeakDb: astats.samplePeakDb,
      flatFactor: astats.flatFactor,
      absPeakCount: astats.absPeakCount,
      clipped,
      silences,
      cueInMs,
      cueOutMs,
      allSilent: cueOutMs <= cueInMs,
    },
  };
}

/**
 * loudnorm pass one on its own. Used to re-measure a rendered file, which is the only
 * way to catch a linear render that fell back to dynamic and landed 20 dB off target
 * with exit code 0.
 */
export async function measureLoudness(
  input: string,
  target: LoudnessTarget = DEFAULT_TARGET,
  timeoutMs?: number,
): Promise<AudioResult<MeasuredLoudness>> {
  const r = await runFfmpeg(
    [
      "-i",
      input,
      "-map",
      "a:0",
      "-af",
      `loudnorm=I=${target.lufs}:TP=${target.truePeakDb}:LRA=${target.lra}:print_format=json`,
      "-f",
      "null",
      "-",
    ],
    { timeoutMs: timeoutMs ?? 120_000 },
  );
  if (!r.ok) return r;
  const fail = failureFor(r.value, "loudness measure");
  if (fail) return fail;
  const json = parseLoudnormJson(r.value.stderr);
  const measured = json ? toMeasured(json) : null;
  if (!measured) {
    return deterministic("decode_error", "We could not measure the loudness of the rendered file.");
  }
  return { ok: true, value: measured };
}
