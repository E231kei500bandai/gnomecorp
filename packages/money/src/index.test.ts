import { describe, it, expect } from "vitest";
import { apportion, money, sum } from "./index";

/** Sum the shares of an apportion() result as a Decimal. */
function shareSum(rows: { id: string; share: string }[]) {
  return sum(rows.map((r) => r.share));
}

describe("apportion", () => {
  it("splits pro-rata by weight and sums exactly to total", () => {
    const r = apportion("100.00", [
      { id: "a", weight: "300" },
      { id: "b", weight: "100" },
    ]);
    expect(r).toEqual([
      { id: "a", share: "75.00" },
      { id: "b", share: "25.00" },
    ]);
    expect(shareSum(r).eq(money("100.00"))).toBe(true);
  });

  it("distributes the rounding cent by largest remainder, ties by input order", () => {
    const r = apportion("1.00", [
      { id: "a", weight: "1" },
      { id: "b", weight: "1" },
      { id: "c", weight: "1" },
    ]);
    // 0.3333.. each -> floor 0.33 each (0.99), one leftover cent to the first (tie by order).
    expect(r).toEqual([
      { id: "a", share: "0.34" },
      { id: "b", share: "0.33" },
      { id: "c", share: "0.33" },
    ]);
    expect(shareSum(r).eq(money("1.00"))).toBe(true);
  });

  it("never lets a share exceed its weight, and drops sub-cent (dust) buckets", () => {
    const r = apportion("100.00", [
      { id: "big", weight: "1000" },
      { id: "small", weight: "0.02" }, // its share rounds below a cent -> dropped
    ]);
    expect(r).toEqual([{ id: "big", share: "100.00" }]);
    expect(shareSum(r).eq(money("100.00"))).toBe(true);
  });

  it("when total exceeds summed weights, shares sum to the weights (caller bears the shortfall)", () => {
    const r = apportion("100.00", [
      { id: "a", weight: "30" },
      { id: "b", weight: "20" },
    ]);
    expect(r).toEqual([
      { id: "a", share: "30.00" },
      { id: "b", share: "20.00" },
    ]);
    expect(shareSum(r).eq(money("50.00"))).toBe(true); // == Σ weights, not total
  });

  it("omits zero and negative weights", () => {
    const r = apportion("10.00", [
      { id: "a", weight: "5" },
      { id: "z", weight: "0" },
      { id: "n", weight: "-3" },
    ]);
    expect(r).toEqual([{ id: "a", share: "5.00" }]);
  });

  it("returns [] for non-positive total or no positive weights", () => {
    expect(apportion("0", [{ id: "a", weight: "5" }])).toEqual([]);
    expect(apportion("-10", [{ id: "a", weight: "5" }])).toEqual([]);
    expect(apportion("10.00", [])).toEqual([]);
    expect(apportion("10.00", [{ id: "z", weight: "0" }])).toEqual([]);
  });

  it("handles a realistic tax split that sums exactly (property check over messy weights)", () => {
    const weights = [
      { id: "w1", weight: "1234.56" },
      { id: "w2", weight: "9876.54" },
      { id: "w3", weight: "0.77" },
      { id: "w4", weight: "5000.00" },
      { id: "w5", weight: "13.13" },
    ];
    const total = "412.90";
    const r = apportion(total, weights);
    expect(shareSum(r).eq(money(total))).toBe(true);
    // No share exceeds its weight.
    const byId = new Map(weights.map((w) => [w.id, money(w.weight)]));
    for (const row of r) expect(money(row.share).lte(byId.get(row.id)!)).toBe(true);
  });
});
