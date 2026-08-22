/**
 * Waveform peaks without audiowaveform, which is not installed and is not in the
 * Railway nixpkgs snapshot the estate builds against.
 *
 * ffmpeg decodes to raw mono s16le on stdout and Node reduces it to one min/max pair
 * per bucket. At 8 kHz with 512-sample buckets that is 64 ms resolution and 1875 bytes
 * per minute, and the whole stage measured 16 MB peak working set and 0.19 s on a
 * 10-minute file, which makes it the cheapest thing in the pipeline.
 *
 * Cross-checked rather than assumed: on a file padded with 2.5 s of leading silence
 * the first non-zero bucket lands at 2496 ms against silencedetect's 2500 ms, which is
 * inside one bucket.
 */

import { writeFile } from "node:fs/promises";

import { type AudioResult, PEAKS_SPEED, failureFor, runFfmpeg, timeoutFor, withAudioSlot } from "./ffmpeg";

/** Decode rate and bucket size. Wall time barely moves with either, so pick on resolution. */
export const PEAKS_RATE = 8000;
export const PEAKS_BUCKET = 512;

export interface PeaksResult {
  /** Interleaved int8 [min, max] per bucket. */
  data: Uint8Array;
  buckets: number;
  bucketMs: number;
  sampleRate: number;
  samplesPerBucket: number;
  /** Derived from the decoded sample count, so it reflects what actually came out. */
  durationMs: number;
  /** Set when the caller asked for a file. */
  path?: string;
  bytes: number;
}

export interface PeaksOptions {
  sampleRate?: number;
  samplesPerBucket?: number;
  /** Write the buffer here as well as returning it. */
  outPath?: string;
  durationMsHint?: number;
  timeoutMs?: number;
}

class PeakReducer {
  private readonly mins: number[] = [];
  private readonly maxs: number[] = [];
  private bMin = 32767;
  private bMax = -32768;
  private inBucket = 0;
  private carry: Buffer | null = null;
  totalSamples = 0;

  constructor(private readonly bucket: number) {}

  push(chunk: Buffer): void {
    let buf = chunk;
    // A stdout chunk can split a 16-bit sample, so the odd trailing byte rides along
    // to the next chunk rather than being dropped or misread as a whole sample.
    if (this.carry) {
      buf = Buffer.concat([this.carry, chunk]);
      this.carry = null;
    }
    const usable = buf.length - (buf.length % 2);
    if (usable < buf.length) this.carry = Buffer.from(buf.subarray(usable));
    for (let i = 0; i < usable; i += 2) {
      const s = buf.readInt16LE(i);
      if (s < this.bMin) this.bMin = s;
      if (s > this.bMax) this.bMax = s;
      if (++this.inBucket === this.bucket) this.flush();
    }
    this.totalSamples += usable / 2;
  }

  private flush(): void {
    this.mins.push(Math.max(-128, Math.round(this.bMin / 256)));
    this.maxs.push(Math.min(127, Math.round(this.bMax / 256)));
    this.bMin = 32767;
    this.bMax = -32768;
    this.inBucket = 0;
  }

  finish(): Uint8Array {
    if (this.inBucket > 0) this.flush();
    const out = new Uint8Array(this.mins.length * 2);
    const view = new DataView(out.buffer);
    for (let i = 0; i < this.mins.length; i++) {
      view.setInt8(i * 2, this.mins[i]);
      view.setInt8(i * 2 + 1, this.maxs[i]);
    }
    return out;
  }

  get bucketCount(): number {
    return this.mins.length;
  }
}

export function renderPeaks(input: string, opts: PeaksOptions = {}): Promise<AudioResult<PeaksResult>> {
  return withAudioSlot(() => peaksInner(input, opts));
}

async function peaksInner(input: string, opts: PeaksOptions): Promise<AudioResult<PeaksResult>> {
  const rate = opts.sampleRate ?? PEAKS_RATE;
  const bucket = opts.samplesPerBucket ?? PEAKS_BUCKET;
  const timeoutMs = opts.timeoutMs ?? timeoutFor(opts.durationMsHint ?? 0, PEAKS_SPEED, 60_000);

  const reducer = new PeakReducer(bucket);
  // -map a:0 is load-bearing here: an MP3 with cover art probes as two streams and the
  // raw muxer would otherwise take the wrong one.
  const r = await runFfmpeg(
    [
      "-v",
      "error",
      "-i",
      input,
      "-map",
      "a:0",
      "-vn",
      "-ac",
      "1",
      "-ar",
      String(rate),
      "-f",
      "s16le",
      "-acodec",
      "pcm_s16le",
      "-",
    ],
    { timeoutMs, onStdout: (chunk) => reducer.push(chunk) },
  );
  if (!r.ok) return r;
  const fail = failureFor(r.value, "peaks");
  if (fail) return fail;

  const data = reducer.finish();
  if (opts.outPath) await writeFile(opts.outPath, data);

  return {
    ok: true,
    value: {
      data,
      buckets: reducer.bucketCount,
      bucketMs: (bucket / rate) * 1000,
      sampleRate: rate,
      samplesPerBucket: bucket,
      durationMs: Math.round((reducer.totalSamples / rate) * 1000),
      path: opts.outPath,
      bytes: data.byteLength,
    },
  };
}

/** First and last bucket carrying signal, in ms. The marker editor draws off these. */
export function audibleRange(data: Uint8Array, bucketMs: number): { firstMs: number; lastMs: number } | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const n = Math.floor(data.byteLength / 2);
  let first = -1;
  let last = -1;
  for (let i = 0; i < n; i++) {
    if (view.getInt8(i * 2) !== 0 || view.getInt8(i * 2 + 1) !== 0) {
      if (first < 0) first = i;
      last = i;
    }
  }
  if (first < 0) return null;
  return { firstMs: Math.round(first * bucketMs), lastMs: Math.round((last + 1) * bucketMs) };
}
