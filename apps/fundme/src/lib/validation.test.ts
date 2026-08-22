import { describe, it, expect } from "vitest";
import { hasNoLink, profileSchema, createCampaignSchema, rewardTierSchema } from "./validation";

describe("hasNoLink", () => {
  it("rejects schemes, www, bare domains, and invites", () => {
    for (const s of [
      "https://pronkswap.io",
      "http://foo.bar",
      "check www.scam.com now",
      "pronkswap.io",
      "join discord.gg/abcd",
      "t.me/cryptochannel",
      "buy at mysite.shop",
    ]) {
      expect(hasNoLink(s)).toBe(false);
    }
  });

  it("allows ordinary text", () => {
    for (const s of ["sorry", "Help Grow PronkSwap", "Mr. Smith", "save the gnomes 3.50 each", "U.S.A"]) {
      expect(hasNoLink(s)).toBe(true);
    }
  });
});

describe("profileSchema", () => {
  it("blocks a link in the bio", () => {
    expect(profileSchema.safeParse({ bio: "find me at pronkswap.io" }).success).toBe(false);
  });
  it("accepts a plain bio", () => {
    expect(profileSchema.safeParse({ bio: "just a gnome who likes building" }).success).toBe(true);
  });
});

describe("createCampaignSchema", () => {
  const base = {
    title: "A real campaign",
    summary: "Raising for a good cause here",
    story: "This is the long story of the campaign and why it matters.",
    category: "Community",
    goalAmount: "",
    deadline: "",
    coverImageUrl: "",
    coverPos: "",
    beneficiaryType: "SELF",
  };
  it("rejects a link in the summary", () => {
    expect(createCampaignSchema.safeParse({ ...base, summary: "donate at pronkswap.io today" }).success).toBe(false);
  });

  it("rejects a goal that overflows the money column", () => {
    // Too many digits used to reach Postgres and 500 the request.
    expect(createCampaignSchema.safeParse({ ...base, goalAmount: "999999999999999999999" }).success).toBe(false);
  });

  it("accepts a normal goal and the column maximum", () => {
    expect(createCampaignSchema.safeParse({ ...base, goalAmount: "10000" }).success).toBe(true);
    expect(createCampaignSchema.safeParse({ ...base, goalAmount: "9999999999999999.99" }).success).toBe(true);
  });
});

describe("rewardTierSchema", () => {
  const base = { title: "Backer badge", description: "A shiny badge for supporters." };
  it("rejects a minAmount that overflows the money column", () => {
    expect(rewardTierSchema.safeParse({ ...base, minAmount: "99999999999999999999" }).success).toBe(false);
  });
  it("rejects a backer limit that overflows int4", () => {
    expect(rewardTierSchema.safeParse({ ...base, minAmount: "5", limit: "9999999999" }).success).toBe(false);
  });
  it("accepts a sane reward tier", () => {
    expect(rewardTierSchema.safeParse({ ...base, minAmount: "25", limit: "100" }).success).toBe(true);
  });
});
