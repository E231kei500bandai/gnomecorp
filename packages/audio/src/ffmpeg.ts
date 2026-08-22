/**
 * Spawning ffmpeg and ffprobe.
 *
 * Three hazards this file exists to contain.
 *
 * The binary on PATH may be a launcher rather than the encoder. On the estate's
 * Windows box `ffmpeg` resolves to a 392 KB Chocolatey shim, and killing the pid that
 * spawn() hands back leaves the real 83 MB process running as an orphan (verified:
 * shim 14980 killed, real 15688 kept going). So resolve the real binary when we can
 * find it, let env override, and kill the whole process tree rather than one pid.
 *
 * A wall-clock timeout cannot cancel a native job. Same rule as
 * apps/pay/src/lib/ads/reencode.ts: the concurrency slot is held until the child truly
 * exits, so a timed-out render cannot let a second one start on top of it.
 *
 * Failures split two ways and the caller routes them differently. A deterministic
 * failure is the file's fault and retrying reproduces it, so the worker rejects the
 * track with `message` shown to the artist and zero retries. A transient failure is
 * the machine's fault and gets backed off. Nothing here throws an untyped Error.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export type DeterministicCode =
  | "no_audio_stream"
  | "unreadable"
  | "decode_error"
  | "too_long"
  | "silent"
  | "off_target"
  | "unsupported";

export type TransientCode = "timeout" | "busy" | "spawn_failed" | "no_space" | "io_error";

export interface AudioFailure {
  ok: false;
  /** deterministic: reject the upload. transient: back off and retry. */
  kind: "deterministic" | "transient";
  code: DeterministicCode | TransientCode;
  /** Artist-visible on a deterministic failure. */
  message: string;
  /** Operator-visible. Trimmed process output, never shown to an artist. */
  detail?: string;
}

export type AudioResult<T> = { ok: true; value: T } | AudioFailure;

export function deterministic(code: DeterministicCode, message: string, detail?: string): AudioFailure {
  return { ok: false, kind: "deterministic", code, message, detail };
}

export function transient(code: TransientCode, message: string, detail?: string): AudioFailure {
  return { ok: false, kind: "transient", code, message, detail };
}

export function isFailure<T>(r: AudioResult<T>): r is AudioFailure {
  return r.ok === false;
}

/** Chocolatey installs the real binaries here and puts a shim on PATH. */
const WINDOWS_REAL_BIN = "C:\\ProgramData\\chocolatey\\lib\\ffmpeg\\tools\\ffmpeg\\bin";

function resolveBinary(envName: string, exe: string): string {
  const fromEnv = process.env[envName];
  if (fromEnv) return fromEnv;
  if (process.platform === "win32") {
    const real = path.join(WINDOWS_REAL_BIN, `${exe}.exe`);
    if (existsSync(real)) return real;
  }
  return exe;
}

export function ffmpegPath(): string {
  return resolveBinary("FFMPEG_PATH", "ffmpeg");
}

export function ffprobePath(): string {
  return resolveBinary("FFPROBE_PATH", "ffprobe");
}

export interface RunOptions {
  timeoutMs: number;
  /** Streamed stdout, for the raw PCM pipe. Set this or captureStdout, not both. */
  onStdout?: (chunk: Buffer) => void;
  captureStdout?: boolean;
  cwd?: string;
}

export interface RunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  /** True when stderr hit the cap and parsing may be missing its tail. */
  stderrTruncated: boolean;
  timedOut: boolean;
  wallMs: number;
}

/**
 * Cap on captured stderr. An analysis pass over a 12-minute upload produces a few
 * hundred KB at most, so hitting this means something is wrong, and dropping the tail
 * silently would lose exactly the loudnorm JSON the caller needs. Truncation is
 * reported instead of hidden.
 */
const MAX_STDERR_BYTES = 16 * 1024 * 1024;

/** How long to wait after the first kill before sending a second one. */
const KILL_RETRY_MS = 5_000;

function killTree(pid: number): void {
  if (process.platform === "win32") {
    try {
      const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      killer.on("error", () => {});
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
    return;
  }
  try {
    // Negative pid signals the whole group, which spawn(detached) gave the child.
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

export function runProcess(bin: string, args: string[], opts: RunOptions): Promise<AudioResult<RunResult>> {
  const started = Date.now();
  return new Promise<AudioResult<RunResult>>((resolve) => {
    let settled = false;
    const done = (r: AudioResult<RunResult>) => {
      if (settled) return;
      settled = true;
      resolve(r);
    };

    let child;
    try {
      child = spawn(bin, args, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        // A process group is what makes a POSIX tree kill possible. On Windows the
        // same flag opens a console window, so taskkill /T does the job there.
        detached: process.platform !== "win32",
        cwd: opts.cwd,
      });
    } catch (e) {
      done(transient("spawn_failed", "The audio tools could not be started.", String(e)));
      return;
    }

    const stdoutParts: Buffer[] = [];
    let stderr = "";
    let stderrBytes = 0;
    let stderrTruncated = false;
    let timedOut = false;

    child.stdout.on("data", (chunk: Buffer) => {
      if (opts.onStdout) opts.onStdout(chunk);
      else if (opts.captureStdout) stdoutParts.push(chunk);
    });
    child.stdout.on("error", () => {});

    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrTruncated) return;
      if (stderrBytes + chunk.length > MAX_STDERR_BYTES) {
        stderrTruncated = true;
        return;
      }
      stderrBytes += chunk.length;
      stderr += chunk.toString("utf8");
    });
    child.stderr.on("error", () => {});

    let retryTimer: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) {
        killTree(child.pid);
        retryTimer = setTimeout(() => {
          if (child.pid !== undefined) killTree(child.pid);
        }, KILL_RETRY_MS);
      }
      // No resolve here on purpose. The promise settles on close, so the caller's
      // concurrency slot stays held until the native job is actually gone.
    }, opts.timeoutMs);

    child.on("error", (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (retryTimer) clearTimeout(retryTimer);
      done(transient("spawn_failed", "The audio tools could not be started.", `${e.code ?? ""} ${e.message}`));
    });

    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (retryTimer) clearTimeout(retryTimer);
      done({
        ok: true,
        value: {
          code,
          signal,
          stdout: opts.captureStdout ? Buffer.concat(stdoutParts).toString("utf8") : "",
          stderr,
          stderrTruncated,
          timedOut,
          wallMs: Date.now() - started,
        },
      });
    });
  });
}

export function runFfmpeg(args: string[], opts: RunOptions): Promise<AudioResult<RunResult>> {
  return runProcess(ffmpegPath(), ["-nostdin", "-hide_banner", "-nostats", ...args], opts);
}

export function runFfprobe(args: string[], opts: RunOptions): Promise<AudioResult<RunResult>> {
  return runProcess(ffprobePath(), args, opts);
}

/** Turn a finished run into a failure when it did not succeed, else null. */
export function failureFor(run: RunResult, what: string): AudioFailure | null {
  if (run.timedOut) {
    return transient("timeout", `${what} took too long.`, tail(run.stderr));
  }
  if (run.code === 0) return null;
  if (/no space left on device|ENOSPC/i.test(run.stderr)) {
    return transient("no_space", "The renderer ran out of disk space.", tail(run.stderr));
  }
  return deterministic(
    "decode_error",
    "We could not read this audio file. Re-export it and upload it again.",
    `${what} exit ${run.code}: ${tail(run.stderr)}`,
  );
}

export function tail(s: string, n = 2000): string {
  return s.length <= n ? s : s.slice(s.length - n);
}

/**
 * Timeouts sized off measured throughput. loudnorm pass one runs about 13x realtime
 * in steady state on this hardware and about 67x when the CPU is boosted, so the slow
 * figure is the one to size off. TIMEOUT_SAFETY is the margin on top.
 */
export const ANALYSIS_SPEED = 13;
export const ENCODE_SPEED = 60;
export const PEAKS_SPEED = 300;
const TIMEOUT_SAFETY = 4;
const TIMEOUT_CEILING_MS = 20 * 60_000;

export function timeoutFor(durationMs: number, speed: number, floorMs: number): number {
  const scaled = Math.ceil((durationMs / speed) * TIMEOUT_SAFETY);
  return Math.min(TIMEOUT_CEILING_MS, Math.max(floorMs, scaled));
}

export const PROBE_TIMEOUT_MS = 30_000;

/**
 * Process-wide gate: one native audio job at a time, with a bounded queue that turns
 * work away rather than piling up. Same discipline as the ad platform's image resizer.
 *
 * Re-entrant, because renderAsset() takes the slot once and then runs six ffmpeg
 * invocations inside it. Without the AsyncLocalStorage check the nested calls would
 * queue behind the slot they are already holding and deadlock.
 */
export const MAX_AUDIO_QUEUE = 4;

const slot = new AsyncLocalStorage<true>();
let slotBusy = false;
const slotQueue: Array<() => void> = [];

export function withAudioSlot<T>(fn: () => Promise<AudioResult<T>>): Promise<AudioResult<T>> {
  if (slot.getStore()) return Promise.resolve().then(fn);
  return new Promise<AudioResult<T>>((resolve) => {
    const release = () => {
      slotBusy = false;
      slotQueue.shift()?.();
    };
    const start = () => {
      slotBusy = true;
      // Dispatch through Promise.resolve so a synchronous throw inside fn still runs
      // the release instead of wedging the gate. Release runs BEFORE resolve, so a
      // caller that immediately queues more work never sees a slot that is already free
      // reported as busy.
      Promise.resolve()
        .then(() => slot.run(true, fn))
        .then(
          (v) => {
            release();
            resolve(v);
          },
          (e: unknown) => {
            release();
            resolve(transient("io_error", "The audio renderer failed unexpectedly.", String(e)));
          },
        );
    };
    if (!slotBusy) start();
    else if (slotQueue.length >= MAX_AUDIO_QUEUE) {
      resolve(transient("busy", "The audio renderer is busy right now. Try again in a moment."));
    } else slotQueue.push(start);
  });
}

/** Test and health seam. */
export function audioSlotDepth(): { busy: boolean; queued: number } {
  return { busy: slotBusy, queued: slotQueue.length };
}

let versionCache: string | null = null;

/** The `ffmpeg version <x>` token, memoized. Part of renderToolVersion on every row. */
export async function ffmpegVersion(): Promise<string> {
  if (versionCache) return versionCache;
  const r = await runProcess(ffmpegPath(), ["-hide_banner", "-version"], {
    timeoutMs: 10_000,
    captureStdout: true,
  });
  if (!r.ok || r.value.code !== 0) return "unknown";
  const m = /^ffmpeg version (\S+)/m.exec(r.value.stdout);
  versionCache = m ? m[1] : "unknown";
  return versionCache;
}
