import { describe, it, expect } from "vitest";
import { money } from "@/lib/money";
import { addInterval, prorateUpgradeCharge } from "@/lib/purchases";

describe("addInterval", () => {
  it("adds one calendar month", () => {
    const d = addInterval(new Date(2025, 5, 15), "MONTHLY"); // Jun 15 -> Jul 15
    expect(d.getFullYear()).toBe(2025);
    expect(d.getMonth()).toBe(6);
    expect(d.getDate()).toBe(15);
  });

  it("adds seven days for weekly", () => {
    const d = addInterval(new Date(2025, 5, 15), "WEEKLY"); // Jun 15 -> Jun 22
    expect(d.getFullYear()).toBe(2025);
    expect(d.getMonth()).toBe(5);
    expect(d.getDate()).toBe(22);
  });

  it("rolls a weekly period into the next month", () => {
    const d = addInterval(new Date(2025, 5, 28), "WEEKLY"); // Jun 28 -> Jul 5
    expect(d.getMonth()).toBe(6);
    expect(d.getDate()).toBe(5);
  });

  it("rolls the year over across December", () => {
    const d = addInterval(new Date(2025, 11, 10), "MONTHLY"); // Dec 2025 -> Jan 2026
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(0);
  });

  it("does not mutate the input date", () => {
    const input = new Date(2025, 0, 1);
    addInterval(input, "MONTHLY");
    expect(input.getMonth()).toBe(0);
    expect(input.getFullYear()).toBe(2025);
  });
});

describe("prorateUpgradeCharge", () => {
  const d = (s: string) => new Date(s);
  const start = d("2026-06-01T00:00:00Z");
  const end = d("2026-07-01T00:00:00Z");

  it("charges the full gap at the very start of the period", () => {
    const out = prorateUpgradeCharge(money("5.00"), money("15.00"), start, end, start);
    expect(out.toFixed(2)).toBe("10.00");
  });

  it("charges half the gap halfway through", () => {
    const mid = new Date((start.getTime() + end.getTime()) / 2);
    const out = prorateUpgradeCharge(money("5.00"), money("15.00"), start, end, mid);
    expect(out.toFixed(2)).toBe("5.00");
  });

  it("rounds the fractional charge to cents", () => {
    // 10.00 gap with exactly 1/3 of the period left -> 3.33
    const oneThirdLeft = new Date(start.getTime() + (2 / 3) * (end.getTime() - start.getTime()));
    const out = prorateUpgradeCharge(money("0.00"), money("10.00"), start, end, oneThirdLeft);
    expect(out.toFixed(2)).toBe("3.33");
  });

  it("charges nothing once the period has ended", () => {
    const out = prorateUpgradeCharge(money("5.00"), money("15.00"), start, end, d("2026-07-02T00:00:00Z"));
    expect(out.isZero()).toBe(true);
  });

  it("charges nothing when the new price is not higher", () => {
    expect(prorateUpgradeCharge(money("15.00"), money("15.00"), start, end, start).isZero()).toBe(true);
    expect(prorateUpgradeCharge(money("15.00"), money("5.00"), start, end, start).isZero()).toBe(true);
  });

  it("charges nothing on a degenerate zero-length period", () => {
    expect(prorateUpgradeCharge(money("5.00"), money("15.00"), start, start, start).isZero()).toBe(true);
  });

  it("clamps a now before the period start to the full gap, never more", () => {
    const out = prorateUpgradeCharge(money("5.00"), money("15.00"), start, end, d("2026-05-20T00:00:00Z"));
    expect(out.toFixed(2)).toBe("10.00");
  });
});
