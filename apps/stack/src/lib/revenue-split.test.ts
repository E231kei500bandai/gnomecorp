import { describe, it, expect } from "vitest";
import { splitNet, type SplitMember } from "@/lib/revenue-split";
import { money, toMoneyString, type Decimal } from "@/lib/money";

function members(...pairs: [string, string][]): SplitMember[] {
  return pairs.map(([userId, pct]) => ({ userId, pct: money(pct) }));
}

function sumOf(founderShare: Decimal, shares: { amount: Decimal }[]): Decimal {
  return shares.reduce((acc, s) => acc.plus(s.amount), founderShare);
}

describe("splitNet", () => {
  const nets = ["0.01", "0.03", "1", "9.80", "10", "333.33", "999.99", "12345.67"];
  const vectors: [string, string][][] = [
    [],
    [["a", "50"]],
    [["a", "33.33"], ["b", "33.33"], ["c", "33.34"]], // sums to exactly 100
    [["a", "10"], ["b", "20"], ["c", "30"]],
    [["a", "100"]],
    [["a", "0"], ["b", "50"]],
    [["a", "99.99"]],
  ];

  it("conserves the net EXACTLY and never goes negative, across all net × pct combinations", () => {
    for (const n of nets) {
      for (const v of vectors) {
        const net = money(n);
        const { founderShare, memberShares } = splitNet(net, members(...v));
        // Σ(founder + members) == net to the cent.
        expect(toMoneyString(sumOf(founderShare, memberShares))).toBe(toMoneyString(net));
        // No negative postings would ever be produced.
        expect(founderShare.isNegative()).toBe(false);
        for (const s of memberShares) expect(s.amount.isNegative()).toBe(false);
      }
    }
  });

  it("no members → the founder takes the whole net", () => {
    const { founderShare, memberShares } = splitNet(money("10.00"), []);
    expect(memberShares).toHaveLength(0);
    expect(toMoneyString(founderShare)).toBe("10.00");
  });

  it("floors member shares and hands the remainder to the founder", () => {
    // net 10, three equal 33.33% → 3.33 each (9.99), founder gets the leftover 0.01.
    const { founderShare, memberShares } = splitNet(money("10.00"), members(["a", "33.33"], ["b", "33.33"], ["c", "33.33"]));
    expect(memberShares.map((s) => toMoneyString(s.amount))).toEqual(["3.33", "3.33", "3.33"]);
    expect(toMoneyString(founderShare)).toBe("0.01");
  });

  it("a 70% override leaves the founder 30% of that post's net", () => {
    const { founderShare, memberShares } = splitNet(money("10.00"), members(["author", "70"]));
    expect(toMoneyString(memberShares[0].amount)).toBe("7.00");
    expect(toMoneyString(founderShare)).toBe("3.00");
  });

  it("100% to one member leaves the founder nothing", () => {
    const { founderShare, memberShares } = splitNet(money("9.80"), members(["a", "100"]));
    expect(toMoneyString(memberShares[0].amount)).toBe("9.80");
    expect(toMoneyString(founderShare)).toBe("0.00");
  });

  it("is deterministic regardless of member order (sorted by userId)", () => {
    const a = splitNet(money("10"), members(["b", "20"], ["a", "10"]));
    const b = splitNet(money("10"), members(["a", "10"], ["b", "20"]));
    expect(a.memberShares).toEqual(b.memberShares);
    expect(a.memberShares[0].userId).toBe("a");
  });
});
