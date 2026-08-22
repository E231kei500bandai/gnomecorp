import { describe, expect, it } from "vitest";

import type { FallbackLoop, HourManifest, ManifestItem, NowPatch } from "@/lib/radio/manifest";
import {
  DRIFT_IGNORE_S,
  DRIFT_SEEK_S,
  MAX_TIMER_MS,
  NUDGE_FAST,
  NUDGE_SLOW,
  OFFSET_WINDOW,
  clampDelay,
  driftPlan,
  itemStartMs,
  loopPlacement,
  median,
  nextAfter,
  offsetFrom,
  pollDelayMs,
  preloadAtMs,
  pushSample,
  resolveAt,
  sampleOffset,
} from "./clock";

const HOUR = "2026-08-03T14";
const T0 = Date.parse(`${HOUR}:00:00.000Z`);

function item(over: Partial<ManifestItem> & { ordinal: number; startAtMs: number; durationMs: number }): ManifestItem {
  const { startAtMs, ...rest } = over;
  return {
    seq: String(1000 + over.ordinal),
    kind: "MUSIC",
    startAt: new Date(startAtMs).toISOString(),
    ...rest,
  };
}

function manifest(items: ManifestItem[], hourKey = HOUR): HourManifest {
  return {
    v: 1,
    stationSlug: "gnomeradio",
    hourKey,
    epoch: 1,
    version: 1,
    publishedAt: new Date(T0).toISOString(),
    items,
  };
}

const three = manifest([
  item({ ordinal: 0, startAtMs: T0, durationMs: 30_000, kind: "IDENT", url: "u/ident", title: "Top of hour" }),
  item({
    ordinal: 1,
    startAtMs: T0 + 30_000,
    durationMs: 180_000,
    url: "u/song",
    title: "Song",
    artist: "Someone",
    trackId: "trk1",
    talkoverUrl: "u/talk",
    talkoverStartMs: 4_000,
    duckToPct: 35,
  }),
  item({ ordinal: 2, startAtMs: T0 + 210_000, durationMs: 30_000, kind: "SPOT", fill: true, spotUnitSeconds: 30 }),
]);

const noPatch = new Map<string, NowPatch>();

describe("clock offset", () => {
  it("takes the local midpoint of the round trip", () => {
    // 200 ms round trip, server 5 s ahead of this machine.
    expect(sampleOffset({ t0: 1000, t2: 1200, serverTime: 6100 })).toBe(5000);
  });

  it("medians an even and an odd window", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBe(0);
  });

  it("rejects one slow round trip rather than averaging it in", () => {
    const good = { t0: 0, t2: 100, serverTime: 5050 };
    const alsoGood = { t0: 1000, t2: 1100, serverTime: 6050 };
    // A response that queued for two seconds reports the offset two seconds late.
    const stalled = { t0: 2000, t2: 6000, serverTime: 9000 };
    expect(offsetFrom([good, alsoGood, stalled])).toBe(5000);
  });

  it("keeps the window bounded and ordered oldest first", () => {
    let w: ReturnType<typeof pushSample> = [];
    for (let i = 0; i < OFFSET_WINDOW + 3; i++) w = pushSample(w, { t0: i, t2: i, serverTime: i });
    expect(w).toHaveLength(OFFSET_WINDOW);
    expect(w[0].t0).toBe(3);
  });
});

describe("driftPlan", () => {
  it("ignores error under half a second in either direction", () => {
    expect(driftPlan(10, 10)).toEqual({ kind: "hold" });
    expect(driftPlan(10.49, 10)).toEqual({ kind: "hold" });
    expect(driftPlan(9.51, 10)).toEqual({ kind: "hold" });
  });

  it("slows down when ahead and speeds up when behind", () => {
    expect(driftPlan(11, 10)).toEqual({ kind: "nudge", playbackRate: NUDGE_SLOW });
    expect(driftPlan(9, 10)).toEqual({ kind: "nudge", playbackRate: NUDGE_FAST });
  });

  it("nudges at the band edges rather than seeking", () => {
    expect(driftPlan(10 + DRIFT_IGNORE_S, 10).kind).toBe("nudge");
    expect(driftPlan(10 + DRIFT_SEEK_S, 10).kind).toBe("nudge");
  });

  it("seeks past two seconds, to the wall-clock position and not to the midpoint", () => {
    expect(driftPlan(40, 10)).toEqual({ kind: "seek", to: 10 });
    expect(driftPlan(1, 10)).toEqual({ kind: "seek", to: 10 });
  });
});

describe("resolveAt", () => {
  it("finds the item covering an instant and how far into it we are", () => {
    const p = resolveAt([three], noPatch, T0 + 90_000);
    expect(p?.seq).toBe("1001");
    expect(p?.offsetMs).toBe(60_000);
    expect(p?.url).toBe("u/song");
    expect(p?.talkoverStartMs).toBe(4_000);
  });

  it("is half open at both ends, so a boundary instant belongs to the later item", () => {
    expect(resolveAt([three], noPatch, T0 + 30_000)?.seq).toBe("1001");
    expect(resolveAt([three], noPatch, T0 + 29_999)?.seq).toBe("1000");
  });

  it("returns null outside every held manifest", () => {
    expect(resolveAt([three], noPatch, T0 - 1)).toBeNull();
    expect(resolveAt([three], noPatch, T0 + 240_000)).toBeNull();
    expect(resolveAt([], noPatch, T0)).toBeNull();
  });

  it("searches the next hour's manifest too", () => {
    const later = manifest(
      [item({ ordinal: 0, startAtMs: T0 + 3_600_000, durationMs: 60_000, url: "u/next" })],
      "2026-08-03T15",
    );
    expect(resolveAt([three, later], noPatch, T0 + 3_600_001)?.url).toBe("u/next");
  });

  it("keeps a dropped item's slot and takes its audio away", () => {
    const patches = new Map<string, NowPatch>([["1001", { seq: "1001", drop: true }]]);
    const p = resolveAt([three], patches, T0 + 90_000);
    expect(p?.dropped).toBe(true);
    expect(p?.url).toBeUndefined();
    expect(p?.talkoverUrl).toBeUndefined();
    // The slot is untouched: the log is never re-timed by a pull.
    expect(p?.startAtMs).toBe(T0 + 30_000);
    expect(p?.durationMs).toBe(180_000);
  });

  it("takes a patched url and title over the published ones", () => {
    const patches = new Map<string, NowPatch>([
      ["1001", { seq: "1001", url: "u/fresh", title: "Retitled" }],
    ]);
    const p = resolveAt([three], patches, T0 + 90_000);
    expect(p?.url).toBe("u/fresh");
    expect(p?.title).toBe("Retitled");
    expect(p?.artist).toBe("Someone");
  });

  it("flags a spot the client has to fill, and unflags it when dropped", () => {
    expect(resolveAt([three], noPatch, T0 + 215_000)?.fill).toBe(true);
    const patches = new Map<string, NowPatch>([["1002", { seq: "1002", drop: true }]]);
    expect(resolveAt([three], patches, T0 + 215_000)?.fill).toBe(false);
  });
});

describe("nextAfter", () => {
  it("takes the earliest start strictly after the instant", () => {
    expect(nextAfter([three], T0 + 90_000)?.seq).toBe("1002");
    expect(nextAfter([three], T0)?.seq).toBe("1001");
  });

  it("crosses the hour boundary into a second manifest", () => {
    const later = manifest(
      [item({ ordinal: 0, startAtMs: T0 + 3_600_000, durationMs: 60_000 })],
      "2026-08-03T15",
    );
    expect(itemStartMs(nextAfter([three, later], T0 + 215_000)!)).toBe(T0 + 3_600_000);
  });

  it("returns null at the end of the horizon", () => {
    expect(nextAfter([three], T0 + 3_600_000)).toBeNull();
  });
});

describe("scheduling", () => {
  it("arms the next item a lead plus a jittered spread before it starts", () => {
    expect(preloadAtMs(T0 + 100_000, 20, 15, 0)).toBe(T0 + 80_000);
    expect(preloadAtMs(T0 + 100_000, 20, 15, 1)).toBe(T0 + 65_000);
    expect(preloadAtMs(T0 + 100_000, 20, 15, 0.5)).toBe(T0 + 72_500);
  });

  it("spreads listeners rather than stacking them on one instant", () => {
    const at = (rnd: number) => preloadAtMs(T0 + 100_000, 20, 15, rnd);
    expect(new Set([at(0.1), at(0.4), at(0.9)]).size).toBe(3);
  });

  it("clamps an out-of-range jitter draw instead of arming in the past", () => {
    expect(preloadAtMs(T0, 20, 15, 4)).toBe(T0 - 35_000);
    expect(preloadAtMs(T0, 20, -5, 0.5)).toBe(T0 - 20_000);
  });

  it("phases the poll and never polls faster than once a second", () => {
    expect(pollDelayMs(60, 5, 0)).toBe(60_000);
    expect(pollDelayMs(60, 5, 1)).toBe(65_000);
    expect(pollDelayMs(0, 0, 0)).toBe(1000);
  });

  it("clamps a timer delay to something setTimeout will actually honour", () => {
    expect(clampDelay(-5000)).toBe(0);
    expect(clampDelay(1500)).toBe(1500);
    expect(clampDelay(Number.POSITIVE_INFINITY)).toBe(MAX_TIMER_MS);
    expect(clampDelay(Number.NaN)).toBe(MAX_TIMER_MS);
    expect(clampDelay(9e12)).toBe(MAX_TIMER_MS);
  });
});

describe("loopPlacement", () => {
  const loop: FallbackLoop = {
    v: 1,
    epochMs: 1_000_000,
    totalMs: 300_000,
    items: [
      { url: "u/a", durationMs: 100_000, title: "A" },
      { url: "u/b", durationMs: 200_000, title: "B" },
    ],
  };

  it("positions inside the first pass", () => {
    const p = loopPlacement(loop, 1_000_000 + 150_000);
    expect(p?.index).toBe(1);
    expect(p?.offsetMs).toBe(50_000);
    expect(p?.url).toBe("u/b");
    expect(p?.startAtMs).toBe(1_000_000 + 100_000);
  });

  it("wraps, which is the whole point of a loop", () => {
    const p = loopPlacement(loop, 1_000_000 + 300_000 * 7 + 40_000);
    expect(p?.index).toBe(0);
    expect(p?.offsetMs).toBe(40_000);
  });

  it("handles an instant before the loop epoch without going negative", () => {
    const p = loopPlacement(loop, 1_000_000 - 40_000);
    expect(p?.index).toBe(1);
    expect(p?.offsetMs).toBe(160_000);
  });

  it("returns null with no loop and with an empty loop", () => {
    expect(loopPlacement(null, 0)).toBeNull();
    expect(loopPlacement({ ...loop, items: [], totalMs: 0 }, 0)).toBeNull();
  });
});
