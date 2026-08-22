/**
 * ffprobe to a typed result.
 *
 * The sniffer in sniff.ts answers "is this a container we accept". This answers "what
 * is actually inside", and its codec_name is the authoritative one: it drives the
 * master-retention branch and the duration cap.
 *
 * Two probed facts are load-bearing and easy to get wrong. Opus in Ogg reports no
 * stream.bit_rate at all, only format.bit_rate, so code that reads the stream field
 * gets undefined. And an MP3 with an embedded cover frame probes as TWO streams, mp3
 * plus png, which is why every ffmpeg invocation downstream carries -map a:0.
 */

import {
  type AudioResult,
  PROBE_TIMEOUT_MS,
  deterministic,
  failureFor,
  runFfprobe,
  tail,
} from "./ffmpeg";
import { isLosslessCodec } from "./sniff";

export interface ProbeResult {
  formatName: string;
  durationMs: number;
  /** Nonzero on an MP3 round trip, from encoder delay padding. */
  startTimeMs: number;
  bytes: number;
  formatBitRate: number | null;

  codecName: string;
  profile: string | null;
  sampleRate: number;
  channels: number;
  sampleFmt: string | null;
  streamBitRate: number | null;

  /** True for pcm_*, flac, and alac: the archive branch re-encodes those to FLAC. */
  lossless: boolean;
  streamCount: number;
  /** Embedded cover art, which presents as a second (video) stream. */
  hasEmbeddedImage: boolean;

  tags: { title: string | null; artist: string | null; album: string | null };
}

interface RawStream {
  index?: number;
  codec_name?: string;
  codec_type?: string;
  profile?: string;
  sample_rate?: string;
  channels?: number;
  sample_fmt?: string;
  bit_rate?: string;
  duration?: string;
  tags?: Record<string, string>;
}

interface RawProbe {
  streams?: RawStream[];
  format?: {
    format_name?: string;
    duration?: string;
    start_time?: string;
    size?: string;
    bit_rate?: string;
    tags?: Record<string, string>;
  };
}

function num(v: string | number | undefined | null): number | null {
  if (v === undefined || v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Tag keys vary by container: FLAC gives TITLE, MP4 gives title. */
function lowerKeys(tags: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(tags ?? {})) out[k.toLowerCase()] = v;
  return out;
}

export async function probe(input: string): Promise<AudioResult<ProbeResult>> {
  // No -select_streams here: the extra streams are the signal that cover art is
  // present, and selecting a:0 would hide them.
  const r = await runFfprobe(
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", input],
    { timeoutMs: PROBE_TIMEOUT_MS, captureStdout: true },
  );
  if (!r.ok) return r;
  const fail = failureFor(r.value, "probe");
  if (fail) {
    return fail.kind === "transient"
      ? fail
      : deterministic(
          "unreadable",
          "We could not read this file as audio. Re-export it and upload it again.",
          fail.detail,
        );
  }

  let raw: RawProbe;
  try {
    raw = JSON.parse(r.value.stdout) as RawProbe;
  } catch (e) {
    return deterministic(
      "unreadable",
      "We could not read this file as audio. Re-export it and upload it again.",
      `probe json: ${String(e)} ${tail(r.value.stdout, 400)}`,
    );
  }

  const streams = raw.streams ?? [];
  const audio = streams.find((s) => s.codec_type === "audio");
  if (!audio || !audio.codec_name) {
    return deterministic(
      "no_audio_stream",
      "That file has no audio track in it. Export the audio and upload it again.",
    );
  }

  const formatTags = lowerKeys(raw.format?.tags);
  const streamTags = lowerKeys(audio.tags);
  const tagOf = (key: string) => formatTags[key] ?? streamTags[key] ?? null;

  const durationS = num(audio.duration) ?? num(raw.format?.duration);
  if (durationS === null || durationS <= 0) {
    return deterministic(
      "unreadable",
      "We could not work out how long that file is. Re-export it and upload it again.",
    );
  }

  const sampleRate = num(audio.sample_rate);
  const channels = audio.channels ?? 0;
  if (!sampleRate || channels < 1) {
    return deterministic(
      "unreadable",
      "That audio track is missing its sample rate or channel count. Re-export it and upload it again.",
    );
  }

  return {
    ok: true,
    value: {
      formatName: raw.format?.format_name ?? "",
      durationMs: Math.round(durationS * 1000),
      startTimeMs: Math.round((num(raw.format?.start_time) ?? 0) * 1000),
      bytes: num(raw.format?.size) ?? 0,
      formatBitRate: num(raw.format?.bit_rate),
      codecName: audio.codec_name,
      profile: audio.profile ?? null,
      sampleRate,
      channels,
      sampleFmt: audio.sample_fmt ?? null,
      streamBitRate: num(audio.bit_rate),
      lossless: isLosslessCodec(audio.codec_name),
      streamCount: streams.length,
      hasEmbeddedImage: streams.some((s) => s.codec_type === "video"),
      tags: { title: tagOf("title"), artist: tagOf("artist"), album: tagOf("album") },
    },
  };
}

export const MAX_MUSIC_MS = 12 * 60_000;
export const MAX_OTHER_MS = 4 * 60_000;

/** Caps are enforced after probing, never as a byte count. */
export function durationCapMs(kind: string): number {
  return kind === "MUSIC" ? MAX_MUSIC_MS : MAX_OTHER_MS;
}

export function checkDuration(kind: string, durationMs: number): AudioResult<true> {
  const cap = durationCapMs(kind);
  if (durationMs <= cap) return { ok: true, value: true };
  const capMinutes = Math.round(cap / 60_000);
  const gotMinutes = (durationMs / 60_000).toFixed(1);
  return deterministic(
    "too_long",
    `That file runs ${gotMinutes} minutes. The limit for this kind is ${capMinutes} minutes.`,
  );
}
