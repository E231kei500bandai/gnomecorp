import { describe, it, expect } from "vitest";
import { badgesFor, isBadgeEarned, type BadgeContext } from "@/lib/badges";

const base: BadgeContext = { level: 1, totalContributed: 0, contributionCount: 0, campaignsBacked: 0, rank: null };
const ids = (ctx: BadgeContext) => badgesFor(ctx).map((b) => b.id);

describe("badges", () => {
  it("earns nothing with no activity", () => {
    expect(badgesFor(base)).toEqual([]);
  });

  it("earns First Gift on the first contribution but not Generous below $100", () => {
    const got = ids({ ...base, contributionCount: 1, totalContributed: 5 });
    expect(got).toContain("first-gift");
    expect(got).not.toContain("generous");
  });

  it("stacks giving tiers", () => {
    const got = ids({ ...base, contributionCount: 4, totalContributed: 1000 });
    expect(got).toContain("generous");
    expect(got).toContain("philanthropist");
    expect(got).not.toContain("patron"); // needs $10k
  });

  it("earns Podium only inside the top 3", () => {
    expect(ids({ ...base, contributionCount: 1, rank: 3 })).toContain("podium");
    expect(ids({ ...base, contributionCount: 1, rank: 4 })).not.toContain("podium");
  });

  it("earns level milestones (legend now requires the max level, 100)", () => {
    const at50 = ids({ ...base, level: 50, contributionCount: 1 });
    expect(at50).toEqual(expect.arrayContaining(["seasoned", "veteran", "greybeard"]));
    expect(at50).not.toContain("legend");
    expect(ids({ ...base, level: 100, contributionCount: 1 })).toContain("legend");
  });

  it("earns the higher giving / breadth tiers at their thresholds", () => {
    expect(ids({ ...base, contributionCount: 1, totalContributed: 100000 })).toContain("oldgrowth");
    expect(ids({ ...base, contributionCount: 1, totalContributed: 99999 })).not.toContain("oldgrowth");
    expect(ids({ ...base, contributionCount: 1, campaignsBacked: 25 })).toContain("keystone");
    expect(ids({ ...base, contributionCount: 1, campaignsBacked: 24 })).not.toContain("keystone");
  });

  it("validates a featured badge is actually earned", () => {
    expect(isBadgeEarned("podium", { ...base, contributionCount: 1, rank: 2 })).toBe(true);
    expect(isBadgeEarned("patron", { ...base, totalContributed: 50 })).toBe(false);
    expect(isBadgeEarned(null, base)).toBe(false);
  });
});
