import { describe, it, expect } from "vitest";
import {
  freshness,
  trendingScore,
  coverMultiplier,
  rankCampaigns,
  COVER_BONUS,
  FRESH_WINDOW_DAYS,
  type RankSignals,
} from "@/lib/discovery";

const NOW = 1_700_000_000_000; // fixed epoch ms → deterministic tests
const days = (n: number) => n * 86_400_000;

function sig(over: Partial<RankSignals> = {}): RankSignals {
  return {
    id: "c",
    raisedGross: 0,
    backers: 0,
    coverImageUrl: null,
    featured: false,
    createdAtMs: NOW - days(60), // old by default → no freshness boost
    recentGross: 0,
    recentBackers: 0,
    ...over,
  };
}

describe("freshness", () => {
  it("is 1 when brand-new, decays linearly, and hits 0 past the window", () => {
    expect(freshness(NOW, NOW)).toBe(1);
    expect(freshness(NOW - days(FRESH_WINDOW_DAYS / 2), NOW)).toBeCloseTo(0.5, 5);
    expect(freshness(NOW - days(FRESH_WINDOW_DAYS), NOW)).toBe(0);
    expect(freshness(NOW - days(FRESH_WINDOW_DAYS + 30), NOW)).toBe(0);
  });
});

describe("coverMultiplier", () => {
  it("rewards a cover image on every sort except newest", () => {
    const withCover = sig({ coverImageUrl: "/uploads/x.png" });
    const noCover = sig({ coverImageUrl: null });
    expect(coverMultiplier(withCover, "trending")).toBeCloseTo(1 + COVER_BONUS);
    expect(coverMultiplier(withCover, "most-raised")).toBeCloseTo(1 + COVER_BONUS);
    expect(coverMultiplier(withCover, "newest")).toBe(1); // newest stays honest
    expect(coverMultiplier(noCover, "trending")).toBe(1);
  });
});

describe("trendingScore", () => {
  it("ranks recent momentum above lifetime traction above pure freshness", () => {
    const hot = sig({ id: "hot", recentBackers: 5, recentGross: 250, createdAtMs: NOW - days(10) });
    const oldBig = sig({ id: "oldBig", raisedGross: 5000, backers: 20, createdAtMs: NOW - days(90) });
    const brandNew = sig({ id: "new", createdAtMs: NOW }); // only the freshness boost
    const s = (x: RankSignals) => trendingScore(x, NOW);
    expect(s(hot)).toBeGreaterThan(s(oldBig));
    expect(s(oldBig)).toBeGreaterThan(s(brandNew));
    expect(s(brandNew)).toBeGreaterThan(0);
  });
});

describe("rankCampaigns", () => {
  it("newest is strictly chronological and ignores cover/score", () => {
    const newerNoCover = sig({ id: "newer", createdAtMs: NOW - days(1) });
    const olderCover = sig({ id: "older", createdAtMs: NOW - days(2), coverImageUrl: "/u/x.png", recentBackers: 99 });
    expect(rankCampaigns([olderCover, newerNoCover], "newest", NOW).map((s) => s.id)).toEqual(["newer", "older"]);
  });

  it("trending surfaces the actively-funded campaign over a stale big one", () => {
    const hot = sig({ id: "hot", recentBackers: 4, recentGross: 200, createdAtMs: NOW - days(8) });
    const stale = sig({ id: "stale", raisedGross: 3000, backers: 12, createdAtMs: NOW - days(120) });
    expect(rankCampaigns([stale, hot], "trending", NOW).map((s) => s.id)[0]).toBe("hot");
  });

  it("trending: the hidden cover bonus breaks near-ties in favour of a cover image", () => {
    const cover = sig({ id: "cover", recentBackers: 2, coverImageUrl: "/u/a.png", createdAtMs: NOW - days(5) });
    const plain = sig({ id: "plain", recentBackers: 2, coverImageUrl: null, createdAtMs: NOW - days(5) });
    expect(rankCampaigns([plain, cover], "trending", NOW).map((s) => s.id)).toEqual(["cover", "plain"]);
  });

  it("most-raised: a cover campaign can edge out a slightly-higher no-cover one", () => {
    const cover = sig({ id: "cover", raisedGross: 100, coverImageUrl: "/u/a.png" }); // effective 125
    const plain = sig({ id: "plain", raisedGross: 115, coverImageUrl: null }); // effective 115
    expect(rankCampaigns([plain, cover], "most-raised", NOW).map((s) => s.id)).toEqual(["cover", "plain"]);
  });

  it("most-raised: a big enough no-cover lead still wins (the bonus is a nudge, not a trump)", () => {
    const cover = sig({ id: "cover", raisedGross: 100, coverImageUrl: "/u/a.png" }); // effective 125
    const plain = sig({ id: "plain", raisedGross: 200, coverImageUrl: null }); // effective 200
    expect(rankCampaigns([cover, plain], "most-raised", NOW).map((s) => s.id)).toEqual(["plain", "cover"]);
  });

  it("featured campaigns are pinned to the top of non-chronological sorts", () => {
    const feat = sig({ id: "feat", featured: true, raisedGross: 1 });
    const big = sig({ id: "big", featured: false, raisedGross: 9999, coverImageUrl: "/u/x.png", recentBackers: 50 });
    expect(rankCampaigns([big, feat], "trending", NOW).map((s) => s.id)[0]).toBe("feat");
    expect(rankCampaigns([big, feat], "most-raised", NOW).map((s) => s.id)[0]).toBe("feat");
  });
});
