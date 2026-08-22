import { describe, it, expect } from "vitest";
import {
  engagementScore,
  hotnessOf,
  compareHotness,
  rankByHotness,
  momentumByPublication,
  W_VIEW,
  W_LIKE,
  W_COMMENT,
  W_AWARD,
  type HotInputs,
} from "@/lib/hotness";

const NOW = Date.UTC(2026, 5, 30, 12, 0, 0); // fixed clock; scoring is pure in nowMs
const HOURS = 3_600_000;

/** A post published `ageHours` before NOW with the given counters. */
function post(
  ageHours: number,
  counts: { views?: number; likes?: number; comments?: number; awards?: number },
  id = "p",
  publicationId = "pub",
): HotInputs & { id: string; publicationId: string } {
  return {
    id,
    publicationId,
    viewCount: counts.views ?? 0,
    likeCount: counts.likes ?? 0,
    commentCount: counts.comments ?? 0,
    awardCount: counts.awards ?? 0,
    publishedAt: new Date(NOW - ageHours * HOURS),
  };
}

describe("engagementScore", () => {
  it("weights award > comment > like > view, per unit", () => {
    expect(W_AWARD).toBeGreaterThan(W_COMMENT);
    expect(W_COMMENT).toBeGreaterThan(W_LIKE);
    expect(W_LIKE).toBeGreaterThan(W_VIEW);
    const unit = { viewCount: 0, likeCount: 0, commentCount: 0, awardCount: 0 };
    expect(engagementScore({ ...unit, awardCount: 1 })).toBe(W_AWARD);
    expect(engagementScore({ ...unit, commentCount: 1 })).toBe(W_COMMENT);
    expect(engagementScore({ ...unit, likeCount: 1 })).toBe(W_LIKE);
    expect(engagementScore({ ...unit, viewCount: 1 })).toBe(W_VIEW);
  });

  it("is additive and non-negative (no dislike term to drive it below zero)", () => {
    expect(engagementScore({ viewCount: 10, likeCount: 2, commentCount: 1, awardCount: 1 })).toBe(
      10 * W_VIEW + 2 * W_LIKE + 1 * W_COMMENT + 1 * W_AWARD,
    );
    expect(engagementScore({ viewCount: 0, likeCount: 0, commentCount: 0, awardCount: 0 })).toBe(0);
  });
});

describe("hotnessOf", () => {
  it("a zero-engagement post scores 0 (it sinks; the Fresh rail surfaces brand-new content)", () => {
    expect(hotnessOf(post(0, {}), NOW)).toBe(0);
    expect(hotnessOf(post(1, {}), NOW)).toBe(0);
  });

  it("FIXES THE COMPLAINT: a fresh, modestly-engaged post outranks an old view magnet", () => {
    const freshModest = post(2, { views: 50, likes: 5, comments: 3 });
    const oldViewMagnet = post(24 * 7, { views: 50_000 });
    expect(hotnessOf(freshModest, NOW)).toBeGreaterThan(hotnessOf(oldViewMagnet, NOW));
  });

  it("the dominant view signal is compressed, not dictating: a 1000x view gap doesn't pin the old post on top", () => {
    // Same age, vastly different views - the log compression keeps the ratio modest.
    const huge = hotnessOf(post(10, { views: 50_000 }), NOW);
    const small = hotnessOf(post(10, { views: 50 }), NOW);
    expect(huge).toBeGreaterThan(small); // more engagement still ranks higher, all else equal
    expect(huge / small).toBeLessThan(4); // ...but only ~3x, easily overcome by recency
  });

  it("no brand-new spike: a just-published near-empty post does NOT top a genuinely-engaged 6h post", () => {
    const brandNewOneView = post(0, { views: 1 });
    const engagedSixHours = post(6, { views: 200, likes: 10, comments: 5 });
    expect(hotnessOf(engagedSixHours, NOW)).toBeGreaterThan(hotnessOf(brandNewOneView, NOW));
  });

  it("decays monotonically with age for equal engagement", () => {
    const counts = { views: 500, likes: 10 };
    const h2 = hotnessOf(post(2, counts), NOW);
    const h12 = hotnessOf(post(12, counts), NOW);
    const h72 = hotnessOf(post(72, counts), NOW);
    expect(h2).toBeGreaterThan(h12);
    expect(h12).toBeGreaterThan(h72);
  });

  it("accepts an ISO string publishedAt (FeedItem) the same as a Date (raw row)", () => {
    const asDate = post(5, { views: 100, likes: 2 });
    const asString: HotInputs = { ...asDate, publishedAt: (asDate.publishedAt as Date).toISOString() };
    expect(hotnessOf(asString, NOW)).toBeCloseTo(hotnessOf(asDate, NOW), 12);
  });

  it("a null publishedAt falls back to now (age 0) rather than crashing", () => {
    const n: HotInputs = { viewCount: 10, likeCount: 0, commentCount: 0, awardCount: 0, publishedAt: null };
    expect(Number.isFinite(hotnessOf(n, NOW))).toBe(true);
  });
});

describe("compareHotness / rankByHotness", () => {
  it("orders hottest first", () => {
    const a = post(2, { views: 50, likes: 5, comments: 3 }, "a");
    const b = post(24 * 7, { views: 50_000 }, "b");
    const c = post(0, {}, "c");
    const ranked = rankByHotness([b, c, a], NOW).map((p) => p.id);
    expect(ranked).toEqual(["a", "b", "c"]);
  });

  it("is a total order: equal hotness breaks to newer, then to stable id", () => {
    // Two zero-engagement posts (hotness 0) of different ages → newer first.
    const older = post(10, {}, "older");
    const newer = post(2, {}, "newer");
    expect(compareHotness(newer, older, NOW)).toBeLessThan(0);
    // Identical age + engagement → id ascending, deterministically.
    const x = post(3, { views: 5 }, "x");
    const y = post(3, { views: 5 }, "y");
    expect(compareHotness(x, y, NOW)).toBeLessThan(0);
    expect(compareHotness(y, x, NOW)).toBeGreaterThan(0);
  });

  it("returns a sorted copy without mutating the input", () => {
    const input = [post(2, { views: 1 }, "a"), post(1, { views: 999 }, "b")];
    const snapshot = input.map((p) => p.id);
    rankByHotness(input, NOW);
    expect(input.map((p) => p.id)).toEqual(snapshot);
  });
});

describe("momentumByPublication", () => {
  it("sums each publication's recent-post hotness and ranks publications by it", () => {
    const posts = [
      post(2, { views: 300, likes: 10, comments: 5 }, "p1", "hot-pub"),
      post(3, { views: 200, likes: 8 }, "p2", "hot-pub"),
      post(2, { views: 40 }, "p3", "quiet-pub"),
    ];
    const ranked = momentumByPublication(posts, NOW);
    expect(ranked[0].publicationId).toBe("hot-pub");
    expect(ranked[1].publicationId).toBe("quiet-pub");
    // hot-pub's score is the sum of its two posts' hotness.
    expect(ranked[0].score).toBeCloseTo(hotnessOf(posts[0], NOW) + hotnessOf(posts[1], NOW), 12);
  });

  it("is empty for no posts and deterministic on ties", () => {
    expect(momentumByPublication([], NOW)).toEqual([]);
    const tie = [post(2, { views: 10 }, "a", "pub-b"), post(2, { views: 10 }, "b", "pub-a")];
    expect(momentumByPublication(tie, NOW).map((r) => r.publicationId)).toEqual(["pub-a", "pub-b"]);
  });
});
