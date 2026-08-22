import { describe, it, expect } from "vitest";
import {
  parsePositiveAmount,
  toMoneyString,
  formatMoney,
  group,
  floorMoney,
  roundMoney,
  sum,
  gte,
  eq,
  MoneyError,
} from "@/lib/money";

describe("money", () => {
  it("formats to exactly 2dp", () => {
    expect(toMoneyString("1")).toBe("1.00");
    expect(toMoneyString(275641)).toBe("275641.00");
    expect(toMoneyString("0.1")).toBe("0.10");
  });

  it("parses valid positive amounts", () => {
    expect(parsePositiveAmount("1").toString()).toBe("1");
    expect(parsePositiveAmount("0.05").toString()).toBe("0.05");
    expect(parsePositiveAmount(" 12.34 ").toString()).toBe("12.34");
  });

  it("rejects bad amounts", () => {
    for (const bad of ["0", "-1", "1.234", "abc", "", "1e3", "NaN", "."]) {
      expect(() => parsePositiveAmount(bad)).toThrow(MoneyError);
    }
  });

  it("floors fees down to the cent", () => {
    // 2.5% of a 2.00 pot = 0.05 exactly
    expect(toMoneyString(floorMoney("0.05"))).toBe("0.05");
    // 2.5% of a 3.00 pot = 0.075 -> floors to 0.07
    expect(toMoneyString(floorMoney("0.075"))).toBe("0.07");
  });

  it("rounds half up", () => {
    expect(toMoneyString(roundMoney("0.005"))).toBe("0.01");
    expect(toMoneyString(roundMoney("0.024"))).toBe("0.02");
  });

  it("sums precisely (no float drift)", () => {
    expect(toMoneyString(sum(["0.10", "0.20", "0.30"]))).toBe("0.60");
    expect(toMoneyString(sum(["0.1", "0.2"]))).toBe("0.30"); // the classic 0.1+0.2 case
  });

  it("compares correctly", () => {
    expect(gte("1.00", "1.00")).toBe(true);
    expect(gte("1.01", "1.00")).toBe(true);
    expect(gte("0.99", "1.00")).toBe(false);
    expect(eq("1.0", "1.00")).toBe(true);
  });

  it("formats money with thousands separators, always 2dp", () => {
    expect(formatMoney("0")).toBe("0.00");
    expect(formatMoney("50000")).toBe("50,000.00");
    expect(formatMoney("1234.5")).toBe("1,234.50");
    expect(formatMoney("999")).toBe("999.00");
    expect(formatMoney("1000")).toBe("1,000.00");
    expect(formatMoney(1234567.89)).toBe("1,234,567.89");
    expect(formatMoney("-12000")).toBe("-12,000.00");
  });

  it("formatMoney stays exact for very large figures (no float round-trip)", () => {
    // Past Number.MAX_SAFE_INTEGER: must not lose precision.
    expect(formatMoney("1000000000000.55")).toBe("1,000,000,000,000.55");
  });

  it("group separates thousands without forcing 2dp (integers and decimals alike)", () => {
    // Plain integer counts: no fractional part is appended (unlike formatMoney).
    expect(group(1234567)).toBe("1,234,567");
    expect(group("999")).toBe("999");
    expect(group(0)).toBe("0");
    // Fractional parts are passed through exactly as given.
    expect(group("1234567.89")).toBe("1,234,567.89");
    expect(group("-12000.5")).toBe("-12,000.5");
  });

  it("formatMoney is group(toMoneyString(value)) - the grouping is single-sourced", () => {
    for (const v of ["0", "50000", "1234.5", "-12000", "1000000000000.55"]) {
      expect(formatMoney(v)).toBe(group(toMoneyString(v)));
    }
  });
});
