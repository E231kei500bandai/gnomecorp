import { describe, expect, it } from "vitest";
import { Decimal } from "@/lib/money";
import { splitShare, floorToCent, ceilToCent, centRemainder, isWholeCents } from "./money";
import { runAuction, matchesTargeting, type CandidateCampaign, type AuctionRequest } from "./auction";
import { hourInWindow, isValidTimeZone, localHourIn } from "./daypart";
import { sanitizeForMemo, formatPayoutMemo } from "./memo";

const FLOOR = new Decimal("0.02");

function candidate(over: Partial<CandidateCampaign> = {}): CandidateCampaign {
  return {
    id: "c1",
    maxBid: new Decimal("0.10"),
    zones: [],
    countries: [],
    daypartStart: null,
    daypartEnd: null,
    fixedStart: null,
    fixedEnd: null,
    fixedTz: null,
    ...over,
  };
}

function req(over: Partial<AuctionRequest> = {}): AuctionRequest {
  return {
    publisherSlug: "stats",
    zoneId: "stats.home.rail",
    country: "AU",
    viewerTz: "Australia/Sydney",
    now: new Date("2026-07-03T10:00:00Z"),
    ...over,
  };
}

describe("money: 50/50 split conserves exactly", () => {
  it("even cents split evenly", () => {
    const { publisher, platform } = splitShare(new Decimal("0.02"));
    expect(publisher.toString()).toBe("0.01");
    expect(platform.toString()).toBe("0.01");
  });

  it("odd cents give a half-cent publisher share and conserve", () => {
    const price = new Decimal("0.03");
    const { publisher, platform } = splitShare(price);
    expect(publisher.toString()).toBe("0.015");
    expect(publisher.plus(platform).eq(price)).toBe(true);
  });

  it("conserves across many odd prices", () => {
    for (const p of ["0.03", "0.05", "0.07", "0.99", "1.23"]) {
      const price = new Decimal(p);
      const { publisher, platform } = splitShare(price);
      expect(publisher.plus(platform).eq(price)).toBe(true);
    }
  });

  it("floor/ceil/remainder behave", () => {
    expect(floorToCent(new Decimal("0.015")).toString()).toBe("0.01");
    expect(ceilToCent(new Decimal("0.015")).toString()).toBe("0.02");
    expect(centRemainder(new Decimal("0.015")).toString()).toBe("0.005");
    expect(centRemainder(new Decimal("0.020")).toString()).toBe("0");
  });

  it("isWholeCents", () => {
    expect(isWholeCents(new Decimal("0.02"))).toBe(true);
    expect(isWholeCents(new Decimal("0.025"))).toBe(false);
    expect(isWholeCents(new Decimal("-0.02"))).toBe(false);
  });
});

describe("auction: second-price with floor", () => {
  it("solo bidder pays the floor, not its bid", () => {
    const r = runAuction([candidate({ maxBid: new Decimal("0.50") })], req(), FLOOR, 0);
    expect(r?.price.toString()).toBe("0.02");
  });

  it("winner pays second bid + $0.01", () => {
    const cs = [
      candidate({ id: "hi", maxBid: new Decimal("0.50") }),
      candidate({ id: "lo", maxBid: new Decimal("0.30") }),
    ];
    const r = runAuction(cs, req(), FLOOR, 0);
    expect(r?.campaignId).toBe("hi");
    expect(r?.price.toString()).toBe("0.31");
  });

  it("clearing price never exceeds the winner's bid", () => {
    const cs = [
      candidate({ id: "hi", maxBid: new Decimal("0.30") }),
      candidate({ id: "lo", maxBid: new Decimal("0.30") }), // tie => second+0.01 would be 0.31
    ];
    const r = runAuction(cs, req(), FLOOR, 0);
    expect(r?.price.lte(new Decimal("0.30"))).toBe(true);
    expect(r?.price.eq(new Decimal("0.30"))).toBe(true);
  });

  it("returns null when nothing is eligible", () => {
    const r = runAuction([candidate({ countries: ["US"] })], req({ country: "AU" }), FLOOR, 0);
    expect(r).toBeNull();
  });
});

describe("auction: targeting", () => {
  it("zone filter", () => {
    expect(matchesTargeting(candidate({ zones: ["stats.item.banner"] }), req())).toBe(false);
    expect(matchesTargeting(candidate({ zones: ["stats.home.rail"] }), req())).toBe(true);
  });

  it("country: unknown viewer country only matches untargeted", () => {
    expect(matchesTargeting(candidate({ countries: ["AU"] }), req({ country: null }))).toBe(false);
    expect(matchesTargeting(candidate({ countries: [] }), req({ country: null }))).toBe(true);
  });

  it("dayparting: unknown tz makes a windowed campaign ineligible", () => {
    const c = candidate({ daypartStart: 18, daypartEnd: 2 });
    expect(matchesTargeting(c, req({ viewerTz: null }))).toBe(false);
  });

  it("dayparting: viewer-local window respected", () => {
    // 20:00 UTC is 06:00 next day in Sydney (UTC+10, no DST in July) -> outside 18-02
    const c = candidate({ daypartStart: 18, daypartEnd: 2 });
    const morning = req({ now: new Date("2026-07-03T20:00:00Z") });
    expect(matchesTargeting(c, morning)).toBe(false);
    // 10:00 UTC is 20:00 Sydney -> inside 18-02
    expect(matchesTargeting(c, req({ now: new Date("2026-07-03T10:00:00Z") }))).toBe(true);
  });
});

describe("daypart helpers", () => {
  it("hourInWindow wraps past midnight", () => {
    expect(hourInWindow(23, 20, 2)).toBe(true);
    expect(hourInWindow(1, 20, 2)).toBe(true);
    expect(hourInWindow(2, 20, 2)).toBe(false); // end exclusive
    expect(hourInWindow(10, 20, 2)).toBe(false);
  });
  it("start==end never matches", () => {
    expect(hourInWindow(5, 5, 5)).toBe(false);
  });
  it("validates tz", () => {
    expect(isValidTimeZone("Australia/Sydney")).toBe(true);
    expect(isValidTimeZone("Not/AZone")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });
  it("localHourIn returns null on bad tz", () => {
    expect(localHourIn("Bad/Zone", new Date())).toBeNull();
  });
});

describe("memo", () => {
  it("strips control chars and caps campaign name", () => {
    const dirty = "My\nEvil\tShop " + "x".repeat(80);
    const memo = formatPayoutMemo({
      campaignName: dirty,
      campaignId: "abcdefgh1234",
      impressions: 37,
      hourKey: "2026-07-03T14",
      amount: new Decimal("0.56"),
    });
    expect(memo).not.toContain("\n");
    expect(memo).not.toContain("\t");
    expect(memo).toContain("(abcdefgh)");
    expect(memo).toContain("37 views");
    expect(memo).toContain("$0.56");
  });
  it("sanitizeForMemo hard-caps length with no ellipsis", () => {
    const out = sanitizeForMemo("x".repeat(50), 10);
    expect(out).toHaveLength(10);
    expect(out).not.toContain("...");
  });
});
