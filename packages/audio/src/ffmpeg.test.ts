import { afterEach, describe, expect, it } from "vitest";

import { cuesFrom, parseLoudnormJson, parseSilences, toMeasured } from "./analyse";
import { clampMeasured, planGain } from "./encode";
import {
  type AudioResult,
  type RunResult,
  MAX_AUDIO_QUEUE,
  audioSlotDepth,
  failureFor,
  ffmpegPath,
  ffprobePath,
  runProcess,
  timeoutFor,
  withAudioSlot,
} from "./ffmpeg";
import { checkDuration, durationCapMs } from "./probe";

const okValue = <T>(r: AudioResult<T>): T => {
  if (!r.ok) throw new Error(`expected ok, got ${r.code}: ${r.message} ${r.detail ?? ""}`);
  return r.value;
};

describe("binary resolution", () => {
  const savedFfmpeg = process.env.FFMPEG_PATH;
  const savedFfprobe = process.env.FFPROBE_PATH;

  afterEach(() => {
    if (savedFfmpeg === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = savedFfmpeg;
    if (savedFfprobe === undefined) delete process.env.FFPROBE_PATH;
    else process.env.FFPROBE_PATH = savedFfprobe;
  });

  it("lets env override the resolved binary", () => {
    process.env.FFMPEG_PATH = "/opt/custom/ffmpeg";
    process.env.FFPROBE_PATH = "/opt/custom/ffprobe";
    expect(ffmpegPath()).toBe("/opt/custom/ffmpeg");
    expect(ffprobePath()).toBe("/opt/custom/ffprobe");
  });

  it("never resolves to the chocolatey shim directory", () => {
    delete process.env.FFMPEG_PATH;
    expect(ffmpegPath().toLowerCase()).not.toContain("chocolatey\\bin");
  });
});

describe("timeout sizing", () => {
  it("floors short files and scales long ones", () => {
    expect(timeoutFor(1000, 13, 60_000)).toBe(60_000);
    // 12 minutes at 13x realtime is about 55 s of work, times the safety margin.
    expect(timeoutFor(12 * 60_000, 13, 60_000)).toBe(Math.ceil(((12 * 60_000) / 13) * 4));
  });

  it("never exceeds the ceiling", () => {
    expect(timeoutFor(10 * 60 * 60_000, 1, 60_000)).toBe(20 * 60_000);
  });
});

describe("duration caps", () => {
  it("gives music 12 minutes and everything else 4", () => {
    expect(durationCapMs("MUSIC")).toBe(12 * 60_000);
    expect(durationCapMs("IDENT")).toBe(4 * 60_000);
    expect(durationCapMs("LISTENER_MAIL")).toBe(4 * 60_000);
  });

  it("rejects deterministically past the cap", () => {
    expect(checkDuration("MUSIC", 11 * 60_000).ok).toBe(true);
    const over = checkDuration("IDENT", 5 * 60_000);
    expect(over.ok).toBe(false);
    if (!over.ok) {
      expect(over.kind).toBe("deterministic");
      expect(over.code).toBe("too_long");
    }
  });
});

describe("failure classification", () => {
  const run = (over: Partial<RunResult>): RunResult => ({
    code: 0,
    signal: null,
    stdout: "",
    stderr: "",
    stderrTruncated: false,
    timedOut: false,
    wallMs: 1,
    ...over,
  });

  it("calls a timeout transient", () => {
    const f = failureFor(run({ timedOut: true, code: null }), "analysis");
    expect(f?.kind).toBe("transient");
    expect(f?.code).toBe("timeout");
  });

  it("calls a full disk transient", () => {
    const f = failureFor(run({ code: 1, stderr: "av_interleaved_write_frame(): No space left on device" }), "encode");
    expect(f?.kind).toBe("transient");
    expect(f?.code).toBe("no_space");
  });

  it("calls a decode failure deterministic", () => {
    const f = failureFor(run({ code: 1, stderr: "Invalid data found when processing input" }), "analysis");
    expect(f?.kind).toBe("deterministic");
    expect(f?.code).toBe("decode_error");
  });

  it("passes a clean exit through", () => {
    expect(failureFor(run({}), "analysis")).toBeNull();
  });
});

describe("loudnorm stderr parsing", () => {
  // Real shape: the filter index is not _0 in a chain, and log lines follow the JSON.
  const stderr = [
    "[silencedetect @ 000001cab4a4c540] silence_start: 0",
    "[silencedetect @ 000001cab4a4c540] silence_end: 2.5 | silence_duration: 2.5",
    "[Parsed_astats_0 @ 0000019] Peak level dB: -5.885667",
    "[Parsed_loudnorm_3 @ 000002daa4842940] ",
    "{",
    '\t"input_i" : "-16.23",',
    '\t"input_tp" : "-6.13",',
    '\t"input_lra" : "0.10",',
    '\t"input_thresh" : "-26.23",',
    '\t"output_i" : "-16.00",',
    '\t"normalization_type" : "linear",',
    '\t"target_offset" : "-0.00"',
    "}",
    "[out#0/null @ 0000] video:0KiB audio:22500KiB",
    "[silencedetect @ 000001cab4a4c540] silence_end: 36.75 | silence_duration: 4.25",
  ].join("\n");

  it("finds the block behind any filter index", () => {
    const json = parseLoudnormJson(stderr);
    expect(json).not.toBeNull();
    expect(json?.input_i).toBe("-16.23");
  });

  it("reads the pass-one key names, not the pass-two ones", () => {
    const m = toMeasured(parseLoudnormJson(stderr) ?? {});
    expect(m?.inputI).toBe(-16.23);
    expect(m?.inputThresh).toBe(-26.23);
    expect(m?.normalizationType).toBe("linear");
  });

  it("returns null rather than throwing on stderr with no JSON", () => {
    expect(parseLoudnormJson("[Parsed_loudnorm_0 @ x] no json here")).toBeNull();
  });
});

describe("silence parsing and cue points", () => {
  it("closes a silence that ran to EOF at the file duration", () => {
    const spans = parseSilences("silence_start: 32.5", 36750);
    expect(spans).toEqual([{ startMs: 32500, endMs: 36750 }]);
  });

  it("keeps internal spans and picks cues off the edges only", () => {
    const stderr = [
      "silence_start: 0",
      "silence_end: 2 | silence_duration: 2",
      "silence_start: 7",
      "silence_end: 10 | silence_duration: 3",
      "silence_start: 15",
      "silence_end: 17 | silence_duration: 2",
    ].join("\n");
    const spans = parseSilences(stderr, 17000);
    expect(spans).toHaveLength(3);
    expect(cuesFrom(spans, 17000)).toEqual({ cueInMs: 2000, cueOutMs: 15000 });
  });

  it("leaves cues at the file edges when nothing is silent", () => {
    expect(cuesFrom([], 30000)).toEqual({ cueInMs: 0, cueOutMs: 30000 });
  });

  it("collapses an entirely silent file", () => {
    const spans = parseSilences("silence_start: 0", 8000);
    const cues = cuesFrom(spans, 8000);
    expect(cues.cueOutMs).toBeLessThanOrEqual(cues.cueInMs);
  });
});

describe("measured value clamping", () => {
  const base = { inputI: -16.2, inputTp: -6.1, inputLra: 3, inputThresh: -26.2, targetOffset: -0.1, normalizationType: "" };

  it("keeps a healthy measurement intact and allows linear", () => {
    const c = clampMeasured(base);
    expect(c.measuredI).toBe(-16.2);
    expect(c.linearPossible).toBe(true);
  });

  it("lifts an LRA of zero off the unset sentinel", () => {
    // Steady-state content legitimately measures 0.00, and 0.00 silently means unset.
    expect(clampMeasured({ ...base, inputLra: 0 }).measuredLra).toBe(0.01);
  });

  it("clamps a clipped file's positive loudness and refuses linear", () => {
    const c = clampMeasured({ ...base, inputI: 1.95, inputTp: 0.15 });
    expect(c.measuredI).toBe(0);
    expect(c.linearPossible).toBe(false);
  });

  it("treats a threshold of exactly -70 as unset", () => {
    expect(clampMeasured({ ...base, inputThresh: -70 }).linearPossible).toBe(false);
  });
});

describe("gain planning", () => {
  const m = (i: number) => ({ inputI: i, inputTp: -6, inputLra: 3, inputThresh: -26, targetOffset: 0, normalizationType: "" });
  const target = { lufs: -16, truePeakDb: -1.5, lra: 11 };

  it("passes a normal boost through unclamped", () => {
    const p = planGain(m(-24), target);
    expect(p.playoutGainDb).toBe(8);
    expect(p.playoutGainClamped).toBe(false);
    expect(p.effectiveTarget.lufs).toBe(-16);
  });

  it("clamps a broken export rather than lifting its noise floor", () => {
    const p = planGain(m(-60), target);
    expect(p.playoutGainClamped).toBe(true);
    expect(p.playoutGainDb).toBe(24);
    expect(p.effectiveTarget.lufs).toBe(-36);
  });

  it("never clamps attenuation", () => {
    const p = planGain(m(-6), target);
    expect(p.playoutGainDb).toBe(-10);
    expect(p.playoutGainClamped).toBe(false);
  });
});

describe("the concurrency gate", () => {
  it("runs one job at a time and turns away a full queue", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let started = 0;

    const first = withAudioSlot(async () => {
      started++;
      await held;
      return { ok: true as const, value: "first" };
    });

    const queued = Array.from({ length: MAX_AUDIO_QUEUE }, () =>
      withAudioSlot(async () => {
        started++;
        return { ok: true as const, value: "queued" };
      }),
    );

    // The slot is taken synchronously; the body itself runs a microtask later.
    expect(audioSlotDepth()).toEqual({ busy: true, queued: MAX_AUDIO_QUEUE });
    await Promise.resolve();
    expect(started).toBe(1);

    const overflow = await withAudioSlot(async () => ({ ok: true as const, value: "overflow" }));
    expect(overflow.ok).toBe(false);
    if (!overflow.ok) {
      expect(overflow.kind).toBe("transient");
      expect(overflow.code).toBe("busy");
    }

    release();
    expect(okValue(await first)).toBe("first");
    for (const q of queued) expect(okValue(await q)).toBe("queued");
    expect(audioSlotDepth()).toEqual({ busy: false, queued: 0 });
  });

  it("is re-entrant, so a render can take the slot and still call the stages", async () => {
    const outer = await withAudioSlot(async () => {
      const inner = await withAudioSlot(async () => ({ ok: true as const, value: 2 }));
      return { ok: true as const, value: okValue(inner) + 1 };
    });
    expect(okValue(outer)).toBe(3);
  });

  it("turns a thrown error into a transient failure instead of an unhandled rejection", async () => {
    const r = await withAudioSlot<number>(async () => {
      throw new Error("boom");
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.kind).toBe("transient");
    expect(audioSlotDepth().busy).toBe(false);
  });
});

describe("process supervision", () => {
  it("kills a hung child and still resolves", async () => {
    const started = Date.now();
    const r = await runProcess(
      ffmpegPath(),
      // -re holds it to realtime, so the child is genuinely still running at the timeout.
      ["-nostdin", "-hide_banner", "-nostats", "-re", "-f", "lavfi", "-i", "sine=d=3600", "-f", "null", "-"],
      { timeoutMs: 700 },
    );
    const run = okValue(r);
    expect(run.timedOut).toBe(true);
    expect(run.code === 0).toBe(false);
    // The promise settles on close, not on the timer, so the slot is only released
    // once the native job is really gone.
    expect(Date.now() - started).toBeGreaterThanOrEqual(700);
  }, 30_000);

  it("reports a missing binary as transient", async () => {
    const r = await runProcess("gnomeradio-no-such-binary", ["-version"], { timeoutMs: 5_000 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.kind).toBe("transient");
      expect(r.code).toBe("spawn_failed");
    }
  });
});
