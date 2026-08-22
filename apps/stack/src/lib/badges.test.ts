import { describe, it, expect } from "vitest";
import { badgesFor, isBadgeEarned, type BadgeContext } from "@/lib/badges";

const base: BadgeContext = {
  level: 1,
  totalSupported: 0,
  purchaseCount: 0,
  publicationsSubscribed: 0,
  publicationsCreated: 0,
  postsPublished: 0,
  subscriberCount: 0,
  followerCount: 0,
  totalViews: 0,
  totalLikes: 0,
  rank: null,
};
const ids = (ctx: BadgeContext) => badgesFor(ctx).map((b) => b.id);

describe("badges", () => {
  it("earns nothing with no activity", () => {
    expect(badgesFor(base)).toEqual([]);
  });

  it("earns First Support on the first purchase but not Generous below $100", () => {
    const got = ids({ ...base, purchaseCount: 1, totalSupported: 5 });
    expect(got).toContain("first-support");
    expect(got).not.toContain("generous");
  });

  it("stacks supporter spend tiers", () => {
    const got = ids({ ...base, purchaseCount: 4, totalSupported: 1000 });
    expect(got).toContain("generous");
    expect(got).toContain("patron");
    expect(got).not.toContain("benefactor"); // needs $10k
  });

  it("earns creator badges", () => {
    const got = ids({ ...base, publicationsCreated: 1, postsPublished: 10, subscriberCount: 100 });
    expect(got).toEqual(expect.arrayContaining(["publisher", "prolific", "popular"]));
  });

  it("earns creator-milestone badges from audience + engagement", () => {
    const got = ids({ ...base, postsPublished: 50, followerCount: 100, subscriberCount: 1000, totalLikes: 500, totalViews: 10000 });
    expect(got).toEqual(expect.arrayContaining(["wordsmith", "magnetic", "luminary", "beloved", "viral"]));
    // Just below each threshold, the new milestone badges stay locked.
    expect(ids({ ...base, postsPublished: 49, followerCount: 99, subscriberCount: 999, totalLikes: 499, totalViews: 9999 })).toEqual(
      expect.not.arrayContaining(["wordsmith", "magnetic", "luminary", "beloved", "viral"]),
    );
  });

  it("earns the level-50 greybeard before max-level legend", () => {
    const at50 = ids({ ...base, level: 50, purchaseCount: 1 });
    expect(at50).toContain("greybeard");
    expect(at50).not.toContain("legend"); // max level is now 75
  });

  it("earns Podium only inside the top 3", () => {
    expect(ids({ ...base, purchaseCount: 1, rank: 3 })).toContain("podium");
    expect(ids({ ...base, purchaseCount: 1, rank: 4 })).not.toContain("podium");
  });

  it("earns level milestones", () => {
    const got = ids({ ...base, level: 75, purchaseCount: 1 });
    expect(got).toEqual(expect.arrayContaining(["seasoned", "veteran", "greybeard", "legend"]));
  });

  it("validates a featured badge is actually earned", () => {
    expect(isBadgeEarned("podium", { ...base, purchaseCount: 1, rank: 2 })).toBe(true);
    expect(isBadgeEarned("benefactor", { ...base, totalSupported: 50 })).toBe(false);
    expect(isBadgeEarned(null, base)).toBe(false);
  });
});
