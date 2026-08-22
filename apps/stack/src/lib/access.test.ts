import { describe, it, expect } from "vitest";
import { subscriptionGrants, canReadPost, type ViewerEntitlement, type AccessPost } from "@/lib/access";

const post = (over: Partial<AccessPost> = {}): AccessPost => ({
  id: "p",
  visibility: "PAID",
  minTierLevel: null,
  status: "PUBLISHED",
  unlockPrice: null,
  freeAfter: null,
  ...over,
});
const ent = (over: Partial<ViewerEntitlement> = {}): ViewerEntitlement => ({
  viewerId: "u",
  isOwner: false,
  isAdmin: false,
  subTierLevel: null,
  hasValidPass: false,
  ...over,
});

describe("subscriptionGrants", () => {
  it("ACTIVE always grants", () => {
    expect(subscriptionGrants({ status: "ACTIVE", currentPeriodEnd: new Date(0) })).toBe(true);
  });
  it("PAST_DUE grants within the grace window, not after (default grace 3d)", () => {
    const now = new Date("2025-06-10T00:00:00Z");
    const within = new Date("2025-06-08T00:00:00Z"); // 2 days past end
    const after = new Date("2025-06-05T00:00:00Z"); // 5 days past end
    expect(subscriptionGrants({ status: "PAST_DUE", currentPeriodEnd: within }, now)).toBe(true);
    expect(subscriptionGrants({ status: "PAST_DUE", currentPeriodEnd: after }, now)).toBe(false);
  });
  it("EXPIRED / CANCELED never grant", () => {
    expect(subscriptionGrants({ status: "EXPIRED", currentPeriodEnd: new Date() }, new Date())).toBe(false);
    expect(subscriptionGrants({ status: "CANCELED", currentPeriodEnd: new Date(Date.now() + 1e9) }, new Date())).toBe(false);
  });
});

describe("canReadPost", () => {
  it("a free published post is readable by anyone", () => {
    expect(canReadPost(ent(), post({ visibility: "FREE" }), false)).toBe(true);
  });
  it("owner and admin read anything, including drafts and high tiers", () => {
    expect(canReadPost(ent({ isOwner: true }), post({ status: "DRAFT" }), false)).toBe(true);
    expect(canReadPost(ent({ isAdmin: true }), post({ visibility: "TIER", minTierLevel: 9 }), false)).toBe(true);
  });
  it("a paid post is locked without any entitlement", () => {
    expect(canReadPost(ent(), post({ visibility: "PAID" }), false)).toBe(false);
  });
  it("a paid post unlocks via subscription, pass, or per-post unlock", () => {
    expect(canReadPost(ent({ subTierLevel: 0 }), post({ visibility: "PAID" }), false)).toBe(true);
    expect(canReadPost(ent({ hasValidPass: true }), post({ visibility: "PAID" }), false)).toBe(true);
    expect(canReadPost(ent(), post({ visibility: "PAID" }), true)).toBe(true);
  });
  it("a TIER post requires a sufficient tier level (or pass/unlock)", () => {
    expect(canReadPost(ent({ subTierLevel: 1 }), post({ visibility: "TIER", minTierLevel: 2 }), false)).toBe(false);
    expect(canReadPost(ent({ subTierLevel: 2 }), post({ visibility: "TIER", minTierLevel: 2 }), false)).toBe(true);
    expect(canReadPost(ent({ hasValidPass: true }), post({ visibility: "TIER", minTierLevel: 5 }), false)).toBe(true);
    expect(canReadPost(ent(), post({ visibility: "TIER", minTierLevel: 5 }), true)).toBe(true);
  });
  it("a draft is not readable by a non-owner even with a subscription", () => {
    expect(canReadPost(ent({ subTierLevel: 5 }), post({ status: "DRAFT" }), false)).toBe(false);
  });
  it("a paid post auto-frees for everyone once freeAfter has passed", () => {
    const now = new Date("2026-06-05T12:00:00Z");
    const past = new Date("2026-06-04T12:00:00Z");
    const future = new Date("2026-06-06T12:00:00Z");
    expect(canReadPost(ent(), post({ visibility: "PAID", freeAfter: past }), false, now)).toBe(true);
    expect(canReadPost(ent(), post({ visibility: "PAID", freeAfter: future }), false, now)).toBe(false);
    expect(canReadPost(ent(), post({ visibility: "TIER", minTierLevel: 5, freeAfter: past }), false, now)).toBe(true);
  });
});
