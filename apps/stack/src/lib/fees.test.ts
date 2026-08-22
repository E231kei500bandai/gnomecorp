import { describe, it, expect } from "vitest";
import { feeSplit, platformFee, PLATFORM_FEE_RATE, PLATFORM_FEE_PCT } from "@/lib/fees";
import { money } from "@/lib/money";

const AMOUNTS = ["1", "10", "25.50", "100", "333.33", "999.99", "12345.67"];

describe("platform fee", () => {
  it("rate is 0 (no platform fee)", () => {
    expect(PLATFORM_FEE_RATE.toFixed(4)).toBe("0.0000");
    expect(PLATFORM_FEE_PCT).toBe(0);
  });

  it("takes no fee from any amount", () => {
    for (const g of AMOUNTS) {
      expect(platformFee(g).toFixed(2)).toBe("0.00");
    }
  });

  it("splits gross into fee + net, and the three postings sum to zero", () => {
    for (const g of AMOUNTS) {
      const s = feeSplit(g);
      expect(s.gross.toFixed(2)).toBe(money(g).toFixed(2));
      expect(s.net.plus(s.fee).toFixed(2)).toBe(money(g).toFixed(2));
      // The purchase postings (USER -gross, PUBLICATION +net, FEE +fee) net to 0.
      const sum = s.gross.negated().plus(s.net).plus(s.fee);
      expect(sum.toFixed(2)).toBe("0.00");
    }
  });

  it("the publication nets the full gross (fee is 0)", () => {
    for (const g of AMOUNTS) {
      const s = feeSplit(g);
      expect(s.fee.toFixed(2)).toBe("0.00");
      expect(s.net.toFixed(2)).toBe(money(g).toFixed(2));
    }
  });
});
