/**
 * Real ffmpeg over real fixtures. Nothing here is mocked, because every bug this
 * pipeline has had lived in ffmpeg's behaviour rather than in the glue.
 *
 * Fixture trap worth knowing before regenerating any of these: lavfi's `sine` source
 * peaks at -18 dBFS, not full scale, so a deliberately clipped fixture needs
 * volume=26dB. At 14dB it does not clip at all and the clipping test passes vacuously.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { analyse } from "./analyse";
import { renderAir, renderAsset } from "./encode";
import { type AudioResult, ffmpegPath, runProcess } from "./ffmpeg";
import { audibleRange, renderPeaks } from "./peaks";
import { probe } from "./probe";

const LONG = 180_000;

let dir: string;

const okValue = <T>(r: AudioResult<T>): T => {
  if (!r.ok) throw new Error(`expected ok, got ${r.code}: ${r.message} ${r.detail ?? ""}`);
  return r.value;
};

async function ffmpeg(args: string[]): Promise<void> {
  const r = await runProcess(ffmpegPath(), ["-nostdin", "-hide_banner", "-nostats", "-loglevel", "error", "-y", ...args], {
    timeoutMs: 120_000,
  });
  const run = okValue(r);
  if (run.code !== 0) throw new Error(`fixture build failed (${run.code}): ${run.stderr}`);
}

const f = (name: string) => path.join(dir, name);

/** A stereo tone of `seconds`, with `gainDb` applied and the given regions muted. */
async function tone(name: string, seconds: number, gainDb: number, muteExpr?: string): Promise<string> {
  const out = f(name);
  const chain = ["aformat=channel_layouts=stereo", `volume=${gainDb}dB`];
  if (muteExpr) chain.push(`volume=0:enable='${muteExpr}'`);
  await ffmpeg([
    "-f", "lavfi",
    "-i", `sine=frequency=440:sample_rate=48000:duration=${seconds}`,
    "-af", chain.join(","),
    "-c:a", "pcm_s16le",
    out,
  ]);
  return out;
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "gnomeradio-audio-"));

  // About -33 LUFS: needs a real boost to reach target, but well inside the gain clamp.
  await tone("quiet.wav", 6, -12);
  // Hard clipping, which measures POSITIVE integrated loudness and breaks a naive pass two.
  await tone("clipped.wav", 6, 26);
  // 1.5 s lead-in silence, 4 s of tone, 2 s tail.
  await tone("padded.wav", 7.5, 0, "lt(t,1.5)+gt(t,5.5)");
  // Silence 0 to 1, tone, a deliberate 3 s gap at 3 to 6, tone, silence 8 to 9.
  await tone("gap.wav", 9, 0, "lt(t,1)+between(t,3,6)+gt(t,8)");

  // A 16 s ramp from near-silence to full level: LRA 12.1, past the LRA=11 target, so
  // loudnorm refuses linear mode on it no matter what it is asked for.
  await ffmpeg([
    "-f", "lavfi",
    "-i", "sine=frequency=440:sample_rate=48000:duration=16",
    "-af", "aformat=channel_layouts=stereo,volume=18dB,volume='max(0.02,t/16)':eval=frame",
    "-c:a", "pcm_s16le",
    f("ramp.wav"),
  ]);

  await ffmpeg([
    "-f", "lavfi",
    "-i", "anullsrc=r=48000:cl=stereo:d=3",
    "-c:a", "pcm_s16le",
    f("dead.wav"),
  ]);

  // 250 s, past the 4-minute cap for non-music kinds. Opus keeps the fixture small.
  await ffmpeg([
    "-f", "lavfi",
    "-i", "sine=frequency=440:sample_rate=48000:duration=250",
    "-af", "aformat=channel_layouts=stereo",
    "-c:a", "libopus", "-b:a", "24k", "-f", "ogg",
    f("long.opus"),
  ]);

  // A lossy source carrying cover art, which probes as TWO streams. This is the case
  // -map a:0 exists for: without it the image rides into the output. The art has to be
  // a still file rather than a lavfi video input, which would cut the audio to its own
  // length.
  await ffmpeg(["-f", "lavfi", "-i", "color=c=red:s=64x64", "-frames:v", "1", f("cover.png")]);
  await ffmpeg([
    "-i", f("quiet.wav"),
    "-i", f("cover.png"),
    "-map", "0:a", "-map", "1:v",
    "-c:v", "copy", "-disposition:v", "attached_pic",
    "-c:a", "libmp3lame", "-b:a", "192k", "-id3v2_version", "3",
    f("cover.mp3"),
  ]);

  await writeFile(f("notaudio.txt"), "this is not audio\n");
}, LONG);

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("probe", () => {
  it("reads a wav", async () => {
    const p = okValue(await probe(f("quiet.wav")));
    expect(p.codecName).toBe("pcm_s16le");
    expect(p.sampleRate).toBe(48000);
    expect(p.channels).toBe(2);
    expect(p.lossless).toBe(true);
    expect(p.durationMs).toBe(6000);
    expect(p.hasEmbeddedImage).toBe(false);
  });

  it("rejects a non-audio file deterministically", async () => {
    const r = await probe(f("notaudio.txt"));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.kind).toBe("deterministic");
      expect(["unreadable", "no_audio_stream"]).toContain(r.code);
      expect(r.message.length).toBeGreaterThan(0);
    }
  });

  it("knows a lossy source is not worth archiving as FLAC", async () => {
    const p = okValue(await probe(f("long.opus")));
    expect(p.codecName).toBe("opus");
    expect(p.lossless).toBe(false);
    // Opus in Ogg carries no stream-level bit rate. Only the format one exists.
    expect(p.streamBitRate).toBeNull();
    expect(p.formatBitRate).not.toBeNull();
  });
});

describe("analysis", () => {
  it("finds the cue points on a padded file", async () => {
    const a = okValue(await analyse(f("padded.wav")));
    expect(a.cueInMs).toBeGreaterThan(1400);
    expect(a.cueInMs).toBeLessThan(1600);
    expect(a.cueOutMs).toBeGreaterThan(5400);
    expect(a.cueOutMs).toBeLessThan(5600);
    expect(a.allSilent).toBe(false);
    expect(a.clipped).toBe(false);
  }, LONG);

  it("keeps an internal gap out of the cue points", async () => {
    const a = okValue(await analyse(f("gap.wav")));
    expect(a.silences).toHaveLength(3);
    const middle = a.silences[1];
    expect(middle.startMs).toBeGreaterThan(2900);
    expect(middle.endMs).toBeLessThan(6100);
    expect(a.cueInMs).toBeLessThan(1100);
    expect(a.cueOutMs).toBeGreaterThan(7900);
  }, LONG);

  it("flags a clipped file on true peak", async () => {
    const a = okValue(await analyse(f("clipped.wav")));
    expect(a.clipped).toBe(true);
    expect(a.truePeakDb).toBeGreaterThan(-0.1);
    // Positive integrated loudness is exactly what breaks a pass two that feeds this
    // number back unclamped.
    expect(a.lufsIntegrated).toBeGreaterThan(0);
  }, LONG);

  it("does not call a merely quiet file silent", async () => {
    const a = okValue(await analyse(f("quiet.wav")));
    expect(a.allSilent).toBe(false);
    expect(a.lufsIntegrated).toBeLessThan(-25);
  }, LONG);
});

describe("peaks", () => {
  it("lines up with the silence boundaries", async () => {
    const a = okValue(await analyse(f("padded.wav")));
    const p = okValue(await renderPeaks(f("padded.wav"), { outPath: f("padded.peaks") }));
    expect(p.bucketMs).toBe(64);
    expect(p.durationMs).toBeGreaterThan(7400);

    const range = audibleRange(p.data, p.bucketMs);
    expect(range).not.toBeNull();
    // Agreement to within one bucket is the standard the design asks for.
    expect(Math.abs((range?.firstMs ?? 0) - a.cueInMs)).toBeLessThanOrEqual(128);
    expect(Math.abs((range?.lastMs ?? 0) - a.cueOutMs)).toBeLessThanOrEqual(128);
  }, LONG);

  it("survives a compressed source", async () => {
    const p = okValue(await renderPeaks(f("long.opus"), { durationMsHint: 250_000 }));
    expect(p.buckets).toBeGreaterThan(3800);
    expect(p.bytes).toBe(p.buckets * 2);
  }, LONG);
});

describe("renderAsset", () => {
  it("brings a quiet file up to target and keeps linear mode", async () => {
    const out = f("out-quiet");
    const r = okValue(await renderAsset(f("quiet.wav"), { kind: "MUSIC", outDir: out, basename: "t" }));

    expect(r.master.mode).toBe("flac");
    expect(r.master.bytes).toBeGreaterThan(0);
    expect(r.master.sha256).toHaveLength(64);

    expect(Math.abs(r.airOpus.measuredAfter.inputI + 16)).toBeLessThanOrEqual(1);
    expect(Math.abs(r.airAac.measuredAfter.inputI + 16)).toBeLessThanOrEqual(1);
    expect(r.airOpus.normalizationType).toBe("linear");
    expect(r.loudnormLinearHeld).toBe(true);
    expect(r.playoutGainClamped).toBe(false);
    expect(r.playoutGainDb).toBeGreaterThan(10);

    expect(r.airOpus.sampleRate).toBe(48000);
    expect(r.airAac.sampleRate).toBe(44100);
    expect(r.peaks.buckets).toBeGreaterThan(80);
    expect(r.durationMs).toBeGreaterThanOrEqual(6000);
    expect(r.renderToolVersion).toMatch(/^radio-audio\/\d+ ffmpeg\//);
    expect(r.clipped).toBe(false);
  }, LONG);

  it("renders a clipped file without crashing pass two", async () => {
    const out = f("out-clipped");
    const r = okValue(await renderAsset(f("clipped.wav"), { kind: "MUSIC", outDir: out, basename: "t" }));

    expect(r.clipped).toBe(true);
    expect(r.loudnormLinearHeld).toBe(false);
    expect(r.airOpus.usedMeasured).toBe(false);
    // Still has to land on target: dynamic mode is worse for the dynamics, not for the level.
    expect(r.airOpus.offTargetDb).toBeLessThanOrEqual(1);
    expect(r.airAac.offTargetDb).toBeLessThanOrEqual(1);
  }, LONG);

  it("keeps an internal gap in the rendered air file", async () => {
    const out = f("out-gap");
    const r = okValue(await renderAsset(f("gap.wav"), { kind: "MUSIC", outDir: out, basename: "t" }));

    // The gap is 3 of the 9 seconds. Anything near 6 s means it was trimmed out.
    expect(r.durationMs).toBeGreaterThanOrEqual(8900);
    expect(r.airOpus.durationMs).toBeGreaterThanOrEqual(8900);
    expect(r.airAac.durationMs).toBeGreaterThanOrEqual(8900);
    expect(r.cueInMs).toBeLessThan(1100);
    expect(r.cueOutMs).toBeGreaterThan(7900);
    expect(r.analysis.silences).toHaveLength(3);
  }, LONG);

  it("stores a lossy master verbatim and ignores embedded cover art", async () => {
    const p = okValue(await probe(f("cover.mp3")));
    expect(p.streamCount).toBe(2);
    expect(p.hasEmbeddedImage).toBe(true);

    const r = okValue(await renderAsset(f("cover.mp3"), { kind: "MUSIC", outDir: f("out-cover"), basename: "t" }));
    expect(r.master.mode).toBe("verbatim");
    expect(r.master.bytes).toBe(r.sourceBytes);
    expect(r.master.sha256).toBe(r.sourceSha256);
    expect(path.extname(r.master.path)).toBe(".mp3");

    // The renditions are audio only. A copied-in PNG would show up as a second stream.
    expect(okValue(await probe(r.airOpus.path)).streamCount).toBe(1);
    expect(okValue(await probe(r.airAac.path)).streamCount).toBe(1);
  }, LONG);

  it("rejects a dead file with a reason the artist can act on", async () => {
    const r = await renderAsset(f("dead.wav"), { kind: "MUSIC", outDir: f("out-dead"), basename: "t" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.kind).toBe("deterministic");
      expect(r.code).toBe("silent");
    }
  }, LONG);

  it("renders wide dynamic range content that loudnorm refuses to treat linearly", async () => {
    const r = okValue(await renderAsset(f("ramp.wav"), { kind: "MUSIC", outDir: f("out-ramp"), basename: "t" }));
    expect(r.lra).toBeGreaterThan(11);
    expect(r.airOpus.normalizationType).toBe("dynamic");
    expect(r.loudnormLinearHeld).toBe(false);
    // Dynamic mode on this material does not land dead on target, and that is recorded
    // rather than hidden. It still has to be close enough to air.
    expect(r.airOpus.offTargetDb).toBeLessThan(6);
  }, LONG);

  it("catches a render that missed target and keeps the closer of the two modes", async () => {
    // A linear pass applies a constant gain computed from the measurement it was given.
    // Handing it one 22 dB too loud makes it attenuate a quiet file, which is the same
    // shape as the real fault (a render landing 20 dB from target with exit code 0)
    // without needing pathological audio to trigger it.
    const analysis = okValue(await analyse(f("quiet.wav")));
    const out = f("retry.opus");
    const r = okValue(
      await renderAir(f("quiet.wav"), out, {
        codec: "opus",
        durationMs: 6000,
        target: { lufs: -16, truePeakDb: -1.5, lra: 11 },
        measured: { ...analysis.measured, inputI: analysis.measured.inputI + 22 },
      }),
    );
    expect(r.retried).toBe(true);
    expect(r.offTargetDb).toBeLessThanOrEqual(1);
    expect(r.linearHeld).toBe(false);
  }, LONG);

  it("enforces the duration cap by kind", async () => {
    const overCap = await renderAsset(f("long.opus"), { kind: "IDENT", outDir: f("out-cap"), basename: "t" });
    expect(overCap.ok).toBe(false);
    if (!overCap.ok) {
      expect(overCap.kind).toBe("deterministic");
      expect(overCap.code).toBe("too_long");
    }
  }, LONG);
});
