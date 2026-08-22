"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { FallbackLoop, HourManifest, NowPatch, NowResponse, StationMode } from "@/lib/radio/manifest";
import {
  clampDelay,
  driftPlan,
  itemStartMs,
  loopPlacement,
  nextAfter,
  offsetFrom,
  pollDelayMs,
  preloadAtMs,
  pushSample,
  resolveAt,
  type ClockSample,
  type Placement,
} from "./clock";
import { Mixer } from "./mixer";

/**
 * The player engine.
 *
 * There is no stream. The station publishes a log of items with absolute start
 * instants, and every listener computes their own position against a shared wall
 * clock. Playing in sync is therefore arithmetic rather than buffering, and the
 * three things that can break it are all handled here: the listener's clock being
 * wrong (the offset handshake), their decoder running slightly fast or slow (the
 * drift bands), and the browser suspending timers in a background tab (every
 * position is recomputed from the clock, never accumulated from ticks).
 *
 * Everything that can be computed without a DOM lives in clock.ts and is tested.
 * What is left here is element wrangling, network, and scheduling.
 */

const FALLBACK_KEY = "gnomeradio.fallback.v1";
const CLIENT_KEY = "gnomeradio.client";

/** How often we compare the element against the wall clock. */
const DRIFT_INTERVAL_MS = 2000;
/** Consecutive poll failures before the evergreen loop takes over. */
const FAILURES_TO_FALLBACK = 3;
/** A second media error inside this window is a real fault, not an expired URL. */
const RECOVER_COOLDOWN_MS = 15_000;
/** Joining a talkover later than this skips it. The manifest carries the fragment's
 *  start but not its length, so late is indistinguishable from finished. */
const TALKOVER_JOIN_GRACE_MS = 1500;
/** Music level under a talkover when the log does not say. */
const DEFAULT_DUCK_PCT = 35;

let silentWavUrl: string | null = null;

/**
 * A tenth of a second of silence, played on every element inside the tune-in
 * gesture.
 *
 * Safari grants playback permission per element and only from a gesture, and the
 * handshake before real audio is three network round trips, by which point the
 * gesture is long gone. Calling play() on each element in the handler is what makes
 * the first real play() succeed on an iPhone.
 *
 * It carries real samples rather than being an empty 44-byte header, because a WAV
 * with a zero-length data chunk never reaches readyState 1 in Chrome and its play()
 * promise then stays pending forever. Anything awaiting that promise waits for the
 * rest of the session.
 */
function silentWav(): string {
  if (silentWavUrl) return silentWavUrl;
  const samples = 800; // 0.1 s at 8 kHz
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const tag = (text: string, at: number) => {
    for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i);
  };
  tag("RIFF", 0);
  view.setUint32(4, 36 + samples * 2, true);
  tag("WAVE", 8);
  tag("fmt ", 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 8000, true);
  view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag("data", 36);
  view.setUint32(40, samples * 2, true);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  silentWavUrl = `data:audio/wav;base64,${btoa(binary)}`;
  return silentWavUrl;
}

export type Phase = "idle" | "starting" | "on" | "blocked";
export type Source = "live" | "fallback" | "silence" | "off";

export interface Line {
  seq: string;
  kind: string;
  title: string | null;
  artist: string | null;
  trackId: string | null;
  startAtMs: number;
  durationMs: number;
}

export interface StationState {
  phase: Phase;
  source: Source;
  now: Line | null;
  next: Line | null;
  elapsedMs: number;
  listeners: number;
  level: number;
  canSetLevel: boolean;
  /** True once the clock handshake has landed at least one sample. */
  synced: boolean;
}

interface Cue extends Line {
  url?: string;
  talkoverUrl?: string;
  talkoverStartMs?: number;
  duckToPct?: number;
  source: Source;
  /** What follows, when the caller knows better than the held manifest does. The
   *  evergreen loop is not in any manifest, so it supplies its own. */
  nextLine?: Line | null;
}

interface Config {
  pollSeconds: number;
  preloadLeadSeconds: number;
  preloadJitterSeconds: number;
}

const DEFAULT_CONFIG: Config = { pollSeconds: 60, preloadLeadSeconds: 20, preloadJitterSeconds: 15 };

function clientId(): string {
  try {
    const held = sessionStorage.getItem(CLIENT_KEY);
    if (held) return held;
    const made = crypto.randomUUID();
    sessionStorage.setItem(CLIENT_KEY, made);
    return made;
  } catch {
    return Math.random().toString(36).slice(2);
  }
}

/** Set on every element, and under both vendor names, because a rate nudge with
 *  pitch preservation off is a third of a semitone of detune on a sustained note. */
function setPreservesPitch(el: HTMLAudioElement, on: boolean): void {
  const m = el as HTMLAudioElement & {
    preservesPitch?: boolean;
    mozPreservesPitch?: boolean;
    webkitPreservesPitch?: boolean;
  };
  m.preservesPitch = on;
  m.mozPreservesPitch = on;
  m.webkitPreservesPitch = on;
}

function lineOf(cue: Cue): Line {
  return {
    seq: cue.seq,
    kind: cue.kind,
    title: cue.title,
    artist: cue.artist,
    trackId: cue.trackId,
    startAtMs: cue.startAtMs,
    durationMs: cue.durationMs,
  };
}

export function useStation(stationName: string) {
  const [state, setState] = useState<StationState>({
    phase: "idle",
    source: "silence",
    now: null,
    next: null,
    elapsedMs: 0,
    listeners: 0,
    level: 1,
    canSetLevel: true,
    synced: false,
  });

  const elsRef = useRef<{ a: HTMLAudioElement; b: HTMLAudioElement; talk: HTMLAudioElement } | null>(null);
  const srcRef = useRef(new Map<HTMLAudioElement, string>());
  const mixerRef = useRef<Mixer | null>(null);

  const runningRef = useRef(false);
  const samplesRef = useRef<ClockSample[]>([]);
  const offsetRef = useRef(0);
  const configRef = useRef<Config>(DEFAULT_CONFIG);
  const modeRef = useRef<StationMode>("LIVE");
  const epochRef = useRef<number | null>(null);
  const manifestsRef = useRef(new Map<string, HourManifest>());
  const fetchedRef = useRef(new Set<string>());
  const patchesRef = useRef(new Map<string, NowPatch>());
  const loopRef = useRef<FallbackLoop | null>(null);
  const failuresRef = useRef(0);
  const shedRef = useRef(false);
  const lastRecoverRef = useRef(0);
  const levelRef = useRef(1);
  const duckedRef = useRef(false);

  const cueRef = useRef<Cue | null>(null);
  const cueElRef = useRef<HTMLAudioElement | null>(null);

  const boundaryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const preloadRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const talkRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const driftRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const idRef = useRef("");

  const serverNow = useCallback(() => Date.now() + offsetRef.current, []);

  // --- Element level ---

  const applyLevel = useCallback((el: HTMLAudioElement | null, rampMs = 0) => {
    if (!el) return;
    const duck = duckedRef.current ? (cueRef.current?.duckToPct ?? DEFAULT_DUCK_PCT) / 100 : 1;
    mixerRef.current?.setLevel(el, levelRef.current * duck, rampMs);
  }, []);

  const setLevel = useCallback(
    (value: number) => {
      levelRef.current = Math.min(1, Math.max(0, value));
      applyLevel(cueElRef.current);
      const talk = elsRef.current?.talk;
      if (talk) mixerRef.current?.setLevel(talk, levelRef.current);
      setState((s) => ({ ...s, level: levelRef.current }));
    },
    [applyLevel],
  );

  // --- Scheduling primitives ---

  const clearTimers = useCallback(() => {
    for (const ref of [boundaryRef, preloadRef, talkRef]) {
      if (ref.current) clearTimeout(ref.current);
      ref.current = null;
    }
  }, []);

  // Declared as a ref so the timers, the media-error handler and the visibility
  // handler can all reach the same function without a dependency cycle.
  const advanceRef = useRef<() => void>(() => undefined);

  // --- Playback ---

  const silence = useCallback((source: Source) => {
    const els = elsRef.current;
    if (els) {
      els.a.pause();
      els.b.pause();
      els.talk.pause();
    }
    cueRef.current = null;
    cueElRef.current = null;
    duckedRef.current = false;
    setState((s) => ({
      ...s,
      phase: runningRef.current ? "on" : s.phase,
      source,
      now: null,
      elapsedMs: 0,
    }));
  }, []);

  const startTalkover = useCallback(
    (cue: Cue, musicEl: HTMLAudioElement, offsetMs: number) => {
      const talk = elsRef.current?.talk;
      if (!talk || !cue.talkoverUrl) return;
      talk.src = cue.talkoverUrl;
      talk.currentTime = Math.max(0, offsetMs / 1000);
      duckedRef.current = true;
      applyLevel(musicEl, 250);
      mixerRef.current?.setLevel(talk, levelRef.current);
      void talk.play().catch(() => {
        // A talkover that will not start must not leave the music ducked.
        duckedRef.current = false;
        applyLevel(musicEl, 250);
      });
    },
    [applyLevel],
  );

  const armTalkover = useCallback(
    (cue: Cue, musicEl: HTMLAudioElement) => {
      if (talkRef.current) clearTimeout(talkRef.current);
      talkRef.current = null;
      duckedRef.current = false;
      if (!cue.talkoverUrl || cue.talkoverStartMs === undefined) return;

      const startsAt = cue.startAtMs + cue.talkoverStartMs;
      const delta = startsAt - serverNow();
      if (delta < -TALKOVER_JOIN_GRACE_MS) return;
      if (delta <= 0) {
        startTalkover(cue, musicEl, -delta);
        return;
      }
      talkRef.current = setTimeout(() => startTalkover(cue, musicEl, 0), clampDelay(delta));
    },
    [serverNow, startTalkover],
  );

  const armPreload = useCallback(() => {
    if (preloadRef.current) clearTimeout(preloadRef.current);
    preloadRef.current = null;

    const upcoming = nextAfter([...manifestsRef.current.values()], serverNow());
    if (!upcoming?.url) return;
    const url = upcoming.url;
    const startMs = itemStartMs(upcoming);
    const cfg = configRef.current;
    const at = preloadAtMs(startMs, cfg.preloadLeadSeconds, cfg.preloadJitterSeconds, Math.random());

    preloadRef.current = setTimeout(() => {
      const els = elsRef.current;
      if (!els) return;
      const idle = cueElRef.current === els.a ? els.b : els.a;
      if (srcRef.current.get(idle) === url) return;
      srcRef.current.set(idle, url);
      idle.preload = "auto";
      idle.src = url;
      idle.load();
    }, clampDelay(at - serverNow()));
  }, [serverNow]);

  const setMediaSession = useCallback(
    (cue: Cue) => {
      const ms = typeof navigator !== "undefined" ? navigator.mediaSession : undefined;
      if (!ms) return;
      try {
        if (typeof MediaMetadata !== "undefined") {
          ms.metadata = new MediaMetadata({
            title: cue.title ?? stationName,
            artist: cue.artist ?? stationName,
            album: stationName,
          });
        }
        ms.playbackState = "playing";
        // Nothing on a linear station is seekable, and leaving the handlers unset
        // gives a lock screen a scrubber that silently does nothing.
        for (const action of ["seekto", "seekforward", "seekbackward", "previoustrack", "nexttrack"] as const) {
          ms.setActionHandler(action, null);
        }
      } catch {
        // Media Session is decoration. A browser that rejects an action name must
        // not take the audio down with it.
      }
    },
    [stationName],
  );

  const play = useCallback(
    (cue: Cue) => {
      const els = elsRef.current;
      if (!els) return;

      const same = cueRef.current?.seq === cue.seq;
      cueRef.current = cue;

      if (!cue.url) {
        // A dropped item keeps its whole slot: silence until the clock says the next
        // item starts. Re-timing the log instead would put this listener alone on a
        // timeline nobody else is on.
        els.a.pause();
        els.b.pause();
        els.talk.pause();
        cueElRef.current = null;
        duckedRef.current = false;
      } else if (!same || !cueElRef.current) {
        const previous = cueElRef.current;
        const el = previous === els.a ? els.b : els.a;

        if (srcRef.current.get(el) !== cue.url) {
          srcRef.current.set(el, cue.url);
          el.preload = "auto";
          el.src = cue.url;
        }
        el.playbackRate = 1;
        setPreservesPitch(el, true);
        try {
          el.currentTime = Math.max(0, (serverNow() - cue.startAtMs) / 1000);
        } catch {
          // A source still loading rejects a seek; the drift tick sets it once the
          // element has a duration.
        }
        cueElRef.current = el;
        applyLevel(el);
        void el.play().catch((err: unknown) => {
          if ((err as DOMException)?.name === "NotAllowedError") {
            runningRef.current = false;
            setState((s) => ({ ...s, phase: "blocked" }));
          }
        });
        if (previous && previous !== el) previous.pause();
        els.talk.pause();
        armTalkover(cue, el);
      }

      // Only read the log for what is next while actually playing the log. On the
      // evergreen loop the manifest is still held but has nothing to do with what
      // this listener is about to hear.
      const upcoming =
        cue.source === "live" ? nextAfter([...manifestsRef.current.values()], cue.startAtMs + cue.durationMs - 1) : null;
      setState((s) => ({
        ...s,
        phase: "on",
        source: cue.source,
        now: lineOf(cue),
        elapsedMs: Math.max(0, serverNow() - cue.startAtMs),
        next:
          cue.nextLine ??
          (upcoming
            ? {
                seq: upcoming.seq,
                kind: upcoming.kind,
                title: upcoming.title ?? null,
                artist: upcoming.artist ?? null,
                trackId: upcoming.trackId ?? null,
                startAtMs: itemStartMs(upcoming),
                durationMs: upcoming.durationMs,
              }
            : null),
      }));

      setMediaSession(cue);
      armPreload();

      if (boundaryRef.current) clearTimeout(boundaryRef.current);
      boundaryRef.current = setTimeout(
        () => advanceRef.current(),
        clampDelay(cue.startAtMs + cue.durationMs - serverNow()),
      );
    },
    [applyLevel, armPreload, armTalkover, serverNow, setMediaSession],
  );

  // --- The main decision ---

  const cueFromPlacement = useCallback((p: Placement): Cue => {
    return {
      seq: p.seq,
      kind: p.kind,
      title: p.title ?? null,
      artist: p.artist ?? null,
      trackId: p.trackId ?? null,
      startAtMs: p.startAtMs,
      durationMs: p.durationMs,
      url: p.url,
      talkoverUrl: p.talkoverUrl,
      talkoverStartMs: p.talkoverStartMs,
      duckToPct: p.duckToPct,
      source: "live",
    };
  }, []);

  const advance = useCallback(() => {
    if (!runningRef.current) return;
    const t = serverNow();

    if (modeRef.current === "OFF") {
      silence("off");
      if (boundaryRef.current) clearTimeout(boundaryRef.current);
      boundaryRef.current = setTimeout(() => advanceRef.current(), 30_000);
      return;
    }

    const forced = shedRef.current || failuresRef.current >= FAILURES_TO_FALLBACK || modeRef.current === "FALLBACK";
    if (!forced) {
      const placement = resolveAt([...manifestsRef.current.values()], patchesRef.current, t);
      if (placement) {
        play(cueFromPlacement(placement));
        return;
      }
    }

    const lp = loopPlacement(loopRef.current, t);
    if (!lp) {
      silence("silence");
      if (boundaryRef.current) clearTimeout(boundaryRef.current);
      boundaryRef.current = setTimeout(() => advanceRef.current(), 15_000);
      return;
    }
    const loop = loopRef.current;
    const afterIndex = loop && loop.items.length > 1 ? (lp.index + 1) % loop.items.length : -1;
    const after = loop && afterIndex >= 0 ? loop.items[afterIndex] : null;
    play({
      seq: `loop:${lp.index}:${lp.startAtMs}`,
      kind: "EVERGREEN",
      title: lp.title ?? null,
      artist: lp.artist ?? null,
      trackId: null,
      startAtMs: lp.startAtMs,
      durationMs: lp.durationMs,
      url: lp.url,
      source: "fallback",
      nextLine: after
        ? {
            seq: `loop:${afterIndex}`,
            kind: "EVERGREEN",
            title: after.title ?? null,
            artist: after.artist ?? null,
            trackId: null,
            startAtMs: lp.startAtMs + lp.durationMs,
            durationMs: after.durationMs,
          }
        : null,
    });
  }, [cueFromPlacement, play, serverNow, silence]);

  advanceRef.current = advance;

  // --- Network ---

  const loadManifest = useCallback(async (url: string | null) => {
    if (!url || fetchedRef.current.has(url)) return;
    fetchedRef.current.add(url);
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(String(res.status));
      const manifest = (await res.json()) as HourManifest;
      if (!Array.isArray(manifest.items)) throw new Error("malformed manifest");
      manifestsRef.current.set(manifest.hourKey, manifest);
      // Two hours back is enough to keep the item that is on air. Anything older is
      // a growing map in a tab somebody leaves open all weekend.
      const cutoff = serverNow() - 2 * 3_600_000;
      for (const [key, held] of manifestsRef.current) {
        const last = held.items[held.items.length - 1];
        if (last && itemStartMs(last) + last.durationMs < cutoff) manifestsRef.current.delete(key);
      }
    } catch {
      fetchedRef.current.delete(url);
    }
  }, [serverNow]);

  const applyNow = useCallback(
    async (body: NowResponse) => {
      configRef.current = {
        pollSeconds: body.pollSeconds || DEFAULT_CONFIG.pollSeconds,
        preloadLeadSeconds: body.preloadLeadSeconds ?? DEFAULT_CONFIG.preloadLeadSeconds,
        preloadJitterSeconds: body.preloadJitterSeconds ?? DEFAULT_CONFIG.preloadJitterSeconds,
      };
      modeRef.current = body.mode;

      if (epochRef.current !== null && epochRef.current !== body.epoch) {
        // The station republished an hour. Everything held is suspect, including the
        // presigned URLs inside it.
        manifestsRef.current.clear();
        fetchedRef.current.clear();
      }
      epochRef.current = body.epoch;
      patchesRef.current = new Map(body.patch.map((p) => [p.seq, p]));

      setState((s) => ({ ...s, listeners: body.listeners, synced: true }));

      await Promise.all([loadManifest(body.currentManifestUrl), loadManifest(body.nextManifestUrl)]);
    },
    [loadManifest],
  );

  const probe = useCallback(async (): Promise<NowResponse | null> => {
    const t0 = Date.now();
    let res: Response;
    try {
      res = await fetch(`/api/now?c=${encodeURIComponent(idRef.current)}`, { cache: "no-store" });
    } catch {
      return null;
    }
    const t2 = Date.now();
    if (res.status === 503) {
      // The station is at its concurrency cap. This is a designed outcome, not an
      // error: the listener runs their local loop and keeps knocking.
      shedRef.current = true;
      return null;
    }
    if (!res.ok) return null;
    let body: NowResponse;
    try {
      body = (await res.json()) as NowResponse;
    } catch {
      return null;
    }
    shedRef.current = false;
    samplesRef.current = pushSample(samplesRef.current, { t0, t2, serverTime: body.serverTime });
    offsetRef.current = offsetFrom(samplesRef.current);
    return body;
  }, []);

  // Same latest-ref trick as advanceRef: the poll reschedules itself, so the two
  // functions refer to each other and neither may capture a stale copy.
  const pollOnceRef = useRef<() => Promise<void>>(async () => undefined);

  const schedulePoll = useCallback(() => {
    if (pollRef.current) clearTimeout(pollRef.current);
    const cfg = configRef.current;
    // Plus a random phase offset, so the audience does not poll in one burst.
    pollRef.current = setTimeout(() => void pollOnceRef.current(), pollDelayMs(cfg.pollSeconds, 5, Math.random()));
  }, []);

  const pollOnce = useCallback(async () => {
    if (!runningRef.current) return;
    const body = await probe();
    if (body) {
      failuresRef.current = 0;
      await applyNow(body);
    } else {
      failuresRef.current += 1;
    }
    advanceRef.current();
    schedulePoll();
  }, [applyNow, probe, schedulePoll]);

  pollOnceRef.current = pollOnce;

  const onMediaError = useCallback(async () => {
    if (!runningRef.current) return;
    const at = Date.now();
    if (at - lastRecoverRef.current < RECOVER_COOLDOWN_MS) {
      // Twice inside the cooldown is a real fault rather than a stale URL.
      failuresRef.current = FAILURES_TO_FALLBACK;
      advanceRef.current();
      return;
    }
    lastRecoverRef.current = at;

    // A presigned URL can expire while a tab sits paused, so re-resolve through
    // /api/now BEFORE deciding the station is unreachable.
    manifestsRef.current.clear();
    fetchedRef.current.clear();
    const body = await probe();
    if (body) await applyNow(body);
    else failuresRef.current += 1;
    advanceRef.current();
  }, [applyNow, probe]);

  // --- Fallback loop ---

  const loadLoop = useCallback(async () => {
    try {
      const held = localStorage.getItem(FALLBACK_KEY);
      if (held) loopRef.current = JSON.parse(held) as FallbackLoop;
    } catch {
      // A corrupt cache is not worth a crash; the fetch below replaces it.
    }
    try {
      const res = await fetch("/api/fallback");
      if (!res.ok) return;
      const loop = (await res.json()) as FallbackLoop;
      if (!Array.isArray(loop.items)) return;
      loopRef.current = loop;
      localStorage.setItem(FALLBACK_KEY, JSON.stringify(loop));
    } catch {
      // Offline with a cached loop is exactly the case this design is for.
    }
  }, []);

  // --- Lifecycle ---

  useEffect(() => {
    idRef.current = clientId();
    const mixer = new Mixer();
    mixerRef.current = mixer;

    const make = (): HTMLAudioElement => {
      const el = new Audio();
      el.preload = "none";
      // Required by createMediaElementSource; see mixer.ts. The bucket must send
      // Access-Control-Allow-Origin in production or nothing plays at all.
      el.crossOrigin = "anonymous";
      setPreservesPitch(el, true);
      return el;
    };
    const els = { a: make(), b: make(), talk: make() };
    elsRef.current = els;

    const onError = () => void onMediaError();
    els.a.addEventListener("error", onError);
    els.b.addEventListener("error", onError);
    const onTalkEnded = () => {
      duckedRef.current = false;
      applyLevel(cueElRef.current, 400);
    };
    els.talk.addEventListener("ended", onTalkEnded);
    els.talk.addEventListener("error", onTalkEnded);

    setState((s) => ({ ...s, canSetLevel: mixer.canControlLevel }));
    void loadLoop();

    return () => {
      els.a.removeEventListener("error", onError);
      els.b.removeEventListener("error", onError);
      els.talk.removeEventListener("ended", onTalkEnded);
      els.talk.removeEventListener("error", onTalkEnded);
      for (const el of [els.a, els.b, els.talk]) {
        el.pause();
        el.removeAttribute("src");
        el.load();
      }
      mixer.close();
      elsRef.current = null;
      mixerRef.current = null;
    };
  }, [applyLevel, loadLoop, onMediaError]);

  // Drift correction and the elapsed readout, on one 2 second tick.
  useEffect(() => {
    driftRef.current = setInterval(() => {
      if (!runningRef.current) return;
      const t = serverNow();
      const cue = cueRef.current;
      if (!cue) return;

      if (t >= cue.startAtMs + cue.durationMs) {
        advanceRef.current();
        return;
      }

      const el = cueElRef.current;
      if (el && cue.url && el.readyState > 0) {
        const target = (t - cue.startAtMs) / 1000;
        const plan = driftPlan(el.currentTime, target);
        if (plan.kind === "seek") {
          el.playbackRate = 1;
          try {
            el.currentTime = plan.to;
          } catch {
            // Ignore: a seek into a range the element has not loaded yet throws, and
            // the next tick tries again with more buffered.
          }
        } else if (plan.kind === "nudge") {
          setPreservesPitch(el, true);
          el.playbackRate = plan.playbackRate;
        } else if (el.playbackRate !== 1) {
          el.playbackRate = 1;
        }
      }

      setState((s) => ({ ...s, elapsedMs: Math.max(0, t - cue.startAtMs) }));
    }, DRIFT_INTERVAL_MS);

    return () => {
      if (driftRef.current) clearInterval(driftRef.current);
      driftRef.current = null;
    };
  }, [serverNow]);

  // A background tab gets its timers batched to about 1 Hz, so the position on
  // return is recomputed from the wall clock rather than trusted from ticks.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible" || !runningRef.current) return;
      advanceRef.current();
      const cue = cueRef.current;
      const el = cueElRef.current;
      if (!cue || !el || !cue.url) return;
      const target = (serverNow() - cue.startAtMs) / 1000;
      if (Math.abs(el.currentTime - target) > 0.5) {
        try {
          el.currentTime = target;
        } catch {
          // Same as the drift tick: retried on the next pass.
        }
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, [serverNow]);

  // --- Controls ---

  const tuneIn = useCallback(async () => {
    const els = elsRef.current;
    if (!els || runningRef.current) return;
    runningRef.current = true;
    setState((s) => ({ ...s, phase: "starting" }));

    // Everything up to the first await runs inside the gesture. Silence on each
    // element is what buys permission for the real play() three round trips later.
    // The play() promises are deliberately not awaited: what grants permission is
    // the CALL happening inside the gesture, and waiting on them would put a media
    // decode between the tap and the handshake.
    const silent = silentWav();
    for (const el of [els.a, els.b, els.talk]) {
      srcRef.current.set(el, silent);
      el.src = silent;
      void el
        .play()
        .then(() => {
          // Only if the real item has not already claimed this element.
          if (srcRef.current.get(el) === silent) el.pause();
        })
        .catch((err: unknown) => {
          if ((err as DOMException)?.name !== "NotAllowedError") return;
          runningRef.current = false;
          setState((s) => ({ ...s, phase: "blocked" }));
        });
    }

    await (mixerRef.current?.arm([els.a, els.b, els.talk]) ?? Promise.resolve());
    setState((s) => ({ ...s, canSetLevel: mixerRef.current?.canControlLevel ?? false }));

    // Three probes, then the median. One sample is the round trip; three is a
    // reading that survives a single stalled response.
    for (let i = 0; i < 3; i++) {
      const body = await probe();
      if (body) {
        failuresRef.current = 0;
        await applyNow(body);
      } else {
        failuresRef.current += 1;
      }
    }

    // The unlock may have reported a refused gesture while the handshake ran.
    if (!runningRef.current) return;
    advanceRef.current();
    schedulePoll();
  }, [applyNow, probe, schedulePoll]);

  const stop = useCallback(() => {
    runningRef.current = false;
    clearTimers();
    if (pollRef.current) clearTimeout(pollRef.current);
    pollRef.current = null;
    const els = elsRef.current;
    if (els) {
      els.a.pause();
      els.b.pause();
      els.talk.pause();
    }
    cueRef.current = null;
    cueElRef.current = null;
    duckedRef.current = false;
    if (typeof navigator !== "undefined" && navigator.mediaSession) navigator.mediaSession.playbackState = "paused";
    setState((s) => ({ ...s, phase: "idle", now: null, elapsedMs: 0 }));
  }, [clearTimers]);

  return { ...state, tuneIn, stop, setLevel };
}
