import { describe, it, expect } from "vitest";
import { computeTaxShares } from "./balance-tax";
import { money } from "@/lib/money";

describe("computeTaxShares (ad-pool balance-tax apportionment)", () => {
  it("splits pro-rata across advertisers, publishers, and surplus; deducts everything but surplus", () => {
    const r = computeTaxShares({
      tax: money("100.00"),
      adAccounts: [{ id: "a1", balance: "100.00" }],
      publishers: [{ id: "p1", accrued: "100.000" }],
      surplusBasis: "200.00", // total weight 400 -> each 25%, surplus 50%
    });
    expect(r.adShares).toEqual([{ id: "a1", share: "25.00" }]);
    expect(r.publisherShares).toEqual([{ id: "p1", share: "25.00" }]);
    expect(r.surplusShare).toBe("50.00");
    // Applied = what we actually deduct from stored balances (not surplus, which self-adjusts).
    expect(r.applied).toBe("50.00");
    // Every dollar of the tax is accounted for: applied + surplus == tax.
    expect(money(r.applied).plus(money(r.surplusShare)).eq(money("100.00"))).toBe(true);
  });

  it("is cents-exact: applied + surplusShare always equals the tax", () => {
    const r = computeTaxShares({
      tax: money("412.90"),
      adAccounts: [
        { id: "a1", balance: "1234.56" },
        { id: "a2", balance: "77.77" },
      ],
      publishers: [
        { id: "p1", accrued: "9876.543" },
        { id: "p2", accrued: "0.010" },
      ],
      surplusBasis: "5000.00",
    });
    expect(money(r.applied).plus(money(r.surplusShare)).eq(money("412.90"))).toBe(true);
    // No advertiser/publisher share exceeds its held amount.
    expect(money(r.adShares.find((s) => s.id === "a1")!.share).lte(money("1234.56"))).toBe(true);
    expect(money(r.publisherShares.find((s) => s.id === "p1")!.share).lte(money("9876.543"))).toBe(true);
  });

  it("with no surplus, advertisers and publishers bear the whole tax", () => {
    const r = computeTaxShares({
      tax: money("10.00"),
      adAccounts: [{ id: "a1", balance: "100.00" }],
      publishers: [],
      surplusBasis: "0.00",
    });
    expect(r.adShares).toEqual([{ id: "a1", share: "10.00" }]);
    expect(r.surplusShare).toBe("0.00");
    expect(r.applied).toBe("10.00");
  });

  it("with only surplus (no held user funds), nothing is deducted", () => {
    const r = computeTaxShares({
      tax: money("10.00"),
      adAccounts: [],
      publishers: [],
      surplusBasis: "500.00",
    });
    expect(r.adShares).toEqual([]);
    expect(r.publisherShares).toEqual([]);
    expect(r.surplusShare).toBe("10.00");
    expect(r.applied).toBe("0.00");
  });
});
