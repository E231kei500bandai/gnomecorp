import "dotenv/config";
import { describe, expect, it } from "vitest";

import type { EndType } from "@/generated/prisma/enums";
import type { CategoryModel, RuleModel, StationModel } from "@/generated/prisma/models";

import {
  type Library,
  type LibraryTrack,
  makeRng,
  markScheduled,
  resolveRules,
  rngFor,
  seedFor,
  selectTrack,
  talkIsStale,
} from "./select";

const AT = new Date("2026-08-03T14:00:00.000Z");

function stationStub(over: Partial<StationModel> = {}): StationModel {
  return {
    id: "station-1",
    slug: "test",
    name: "Test",
    timezone: "UTC",
    status: "ACTIVE",
    epoch: 1,
    evergreenEpochMs: 0n,
    logHorizonHours: 6,
    talkoverChance: 0.3,
    talkStalenessDays: 30,
    artistSepMinutes: 60,
    titleSepMinutes: 240,
    lufsTarget: -16,
    truePeakDbtp: -1.5,
    createdAt: AT,
    updatedAt: AT,
    ...over,
  } as StationModel;
}

let n = 0;
function trackStub(over: Partial<LibraryTrack> = {}): LibraryTrack {
  n += 1;
  const id = over.id ?? `t${String(n).padStart(3, "0")}`;
  return {
    id,
    kind: "MUSIC",
    category: "A",
    poolTag: null,
    artistKey: `artist-${id}`,
    titleKey: `title-${id}`,
    title: id,
    creditName: id,
    artistId: null,
    energy: null,
    era: null,
    mood: [],
    weight: 100,
    durationMs: 180_000,
    introMs: 0,
    outroMs: null,
    cueOutMs: null,
    endType: "FADE" as EndType,
    daypartStart: null,
    daypartEnd: null,
    pairedTrackId: null,
    restUntil: null,
    requestable: false,
    createdAt: AT,
    airOpusKey: `air/${id}.opus`,
    airAacKey: null,
    lastPlayedMs: null,
    ...over,
  };
}

function libraryStub(tracks: LibraryTrack[], freshestTalkAt: Date | null = AT): Library {
  return {
    stationId: "station-1",
    asOf: AT,
    tracks,
    byId: new Map(tracks.map((t) => [t.id, t])),
    rev: 0,
    freshestTalkAt,
  };
}

function ctxFor(library: Library, over: Partial<Parameters<typeof selectTrack>[0]> = {}) {
  return {
    stationId: "station-1",
    hourKey: "2026-08-03T14",
    ordinal: 0,
    at: AT,
    stationHour: 14,
    library,
    rules: resolveRules(stationStub(), []),
    categoryByCode: new Map<string, CategoryModel>(),
    ...over,
  };
}

describe("the seeded PRNG", () => {
  it("is a pure function of station, hour and ordinal", () => {
    expect(seedFor("s", "2026-08-03T14", 3)).toBe(seedFor("s", "2026-08-03T14", 3));
    expect(seedFor("s", "2026-08-03T14", 3)).not.toBe(seedFor("s", "2026-08-03T14", 4));
    expect(seedFor("s", "2026-08-03T14", 3)).not.toBe(seedFor("s", "2026-08-03T15", 3));
    expect(seedFor("s", "2026-08-03T14", 3)).not.toBe(seedFor("t", "2026-08-03T14", 3));
  });

  it("keeps salted streams independent, so the talkover roll cannot move the song", () => {
    expect(seedFor("s", "2026-08-03T14", 3, "asset")).not.toBe(seedFor("s", "2026-08-03T14", 3, "talkover-roll"));
  });

  it("replays the same sequence from the same seed", () => {
    const a = makeRng(12345);
    const b = makeRng(12345);
    const left = [a(), a(), a(), a()];
    const right = [b(), b(), b(), b()];
    expect(left).toEqual(right);
    for (const v of left) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it("gives different ordinals different streams", () => {
    expect(rngFor("s", "2026-08-03T14", 0)()).not.toBe(rngFor("s", "2026-08-03T14", 1)());
  });
});

describe("rule resolution", () => {
  it("separates a station that has no rule rows at all", () => {
    const rules = resolveRules(stationStub({ artistSepMinutes: 45, titleSepMinutes: 200 }), []);
    const title = rules.find((r) => r.kind === "TITLE_SEPARATION");
    const artist = rules.find((r) => r.kind === "ARTIST_SEPARATION");
    expect(title).toEqual({ kind: "TITLE_SEPARATION", value: 200, scopeCategory: null, breakable: false });
    expect(artist).toEqual({ kind: "ARTIST_SEPARATION", value: 45, scopeCategory: null, breakable: true });
  });

  it("lets a row override the default for its kind", () => {
    const row = {
      id: "r1",
      stationId: "station-1",
      kind: "TITLE_SEPARATION",
      value: 10,
      scopeCategory: null,
      breakable: true,
      enabled: true,
      sortOrder: 0,
    } as RuleModel;
    const rules = resolveRules(stationStub(), [row]);
    expect(rules.filter((r) => r.kind === "TITLE_SEPARATION")).toHaveLength(1);
    expect(rules.find((r) => r.kind === "TITLE_SEPARATION")?.value).toBe(10);
  });

  it("drops a disabled row and falls back to the default", () => {
    const row = {
      id: "r1",
      stationId: "station-1",
      kind: "ARTIST_SEPARATION",
      value: 5,
      scopeCategory: null,
      breakable: true,
      enabled: false,
      sortOrder: 0,
    } as RuleModel;
    const rules = resolveRules(stationStub({ artistSepMinutes: 60 }), [row]);
    expect(rules.find((r) => r.kind === "ARTIST_SEPARATION")?.value).toBe(60);
  });
});

describe("hard gates", () => {
  it("refuses a track with no rendition, because scheduling it is scheduling silence", () => {
    const lib = libraryStub([trackStub({ id: "no-audio", airOpusKey: null, airAacKey: null })]);
    expect(selectTrack(ctxFor(lib), { category: "A" }).ok).toBe(false);
  });

  it("refuses a track that is still resting", () => {
    const lib = libraryStub([trackStub({ id: "resting", restUntil: new Date(AT.getTime() + 60_000) })]);
    expect(selectTrack(ctxFor(lib), { category: "A" }).ok).toBe(false);
  });

  it("names the empty pool rather than reaching into another category", () => {
    const lib = libraryStub([trackStub({ id: "a", category: "A" })]);
    const out = selectTrack(ctxFor(lib), { category: "GOLD" });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).toContain("GOLD");
  });
});

describe("separation", () => {
  it("blocks a track inside its own title window and says which rule did it", () => {
    const recent = trackStub({ id: "a", lastPlayedMs: AT.getTime() - 10 * 60_000 });
    const out = selectTrack(ctxFor(libraryStub([recent])), { category: "A" });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).toContain("TITLE_SEPARATION");
  });

  it("bends a breakable rule rather than leaving a hole", () => {
    // One candidate, inside the artist window. ARTIST_SEPARATION is breakable, so the
    // pick lands and reports what it bent.
    const lib = libraryStub([
      trackStub({ id: "a", artistKey: "same", titleKey: "one", lastPlayedMs: AT.getTime() - 500 * 60_000 }),
      trackStub({ id: "b", artistKey: "same", titleKey: "two", lastPlayedMs: AT.getTime() - 5 * 60_000 }),
    ]);
    const out = selectTrack(ctxFor(lib), { category: "A" });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.track.id).toBe("a");
      expect(out.relaxed).toContain("ARTIST_SEPARATION");
    }
  });

  it("counts an in-memory placement immediately, before anything reaches the database", () => {
    const lib = libraryStub([trackStub({ id: "a" }), trackStub({ id: "b" })]);
    const first = selectTrack(ctxFor(lib), { category: "A" });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    markScheduled(lib, first.track.id, AT);
    const second = selectTrack(ctxFor(lib, { ordinal: 1, at: new Date(AT.getTime() + 60_000) }), {
      category: "A",
    });
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.track.id).not.toBe(first.track.id);
  });

  it("enforces a declared daypart even with no DAYPART_RESTRICT row", () => {
    const lib = libraryStub([trackStub({ id: "overnight", daypartStart: 0, daypartEnd: 6 })]);
    const out = selectTrack(ctxFor(lib, { stationHour: 14 }), { category: "A" });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).toContain("DAYPART_RESTRICT");
    expect(selectTrack(ctxFor(lib, { stationHour: 3 }), { category: "A" }).ok).toBe(true);
  });
});

describe("determinism of the pick", () => {
  it("returns the same track for the same seed and the same history", () => {
    const build = () =>
      libraryStub(
        Array.from({ length: 12 }, (_, i) =>
          trackStub({ id: `d${i}`, artistKey: `a${i}`, titleKey: `t${i}`, lastPlayedMs: null }),
        ),
      );
    const a = selectTrack(ctxFor(build(), { ordinal: 7 }), { category: "A" });
    const b = selectTrack(ctxFor(build(), { ordinal: 7 }), { category: "A" });
    expect(a.ok && b.ok && a.track.id === b.track.id).toBe(true);
  });

  it("moves with the ordinal, so a clock does not play the same track in every slot", () => {
    const build = () =>
      libraryStub(
        Array.from({ length: 12 }, (_, i) =>
          trackStub({ id: `e${i}`, artistKey: `a${i}`, titleKey: `t${i}`, lastPlayedMs: null }),
        ),
      );
    const picks = new Set(
      [0, 1, 2, 3, 4, 5].map((ordinal) => {
        const out = selectTrack(ctxFor(build(), { ordinal }), { category: "A" });
        return out.ok ? out.track.id : "none";
      }),
    );
    expect(picks.size).toBeGreaterThan(1);
  });
});

describe("filler", () => {
  it("ignores every rule, because filler exists for the case where the rules produced nothing", () => {
    const lib = libraryStub([
      trackStub({ id: "ever", kind: "EVERGREEN", category: null, lastPlayedMs: AT.getTime() - 1000 }),
    ]);
    const out = selectTrack(ctxFor(lib), { kinds: ["EVERGREEN", "FILLER"], ignoreRules: true });
    expect(out.ok).toBe(true);
  });
});

describe("atrophy", () => {
  it("is stale when the newest talk asset is past the window", () => {
    const lib = libraryStub([], new Date(AT.getTime() - 40 * 86_400_000));
    expect(talkIsStale(lib, stationStub({ talkStalenessDays: 30 }), AT)).toBe(true);
  });

  it("is not stale inside the window", () => {
    const lib = libraryStub([], new Date(AT.getTime() - 3 * 86_400_000));
    expect(talkIsStale(lib, stationStub({ talkStalenessDays: 30 }), AT)).toBe(false);
  });

  it("treats an empty talk catalogue as stale", () => {
    expect(talkIsStale(libraryStub([], null), stationStub(), AT)).toBe(true);
  });
});
