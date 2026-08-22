import { Decimal, floorMoney, money } from "@/lib/money";

/**
 * Flat per-member revenue split (pure + client-safe; depends only on money.ts).
 *
 * Each member receives `floor(net × pct/100)` (floored to cents). The FOUNDER
 * absorbs the RESIDUAL `net − Σ(member shares)`, which mops up every floored
 * sub-cent, so `founderShare + Σ memberShares == net` EXACTLY (the ledger requires
 * postings to sum to zero). `founderShare ≥ 0` holds iff `Σ pct ≤ 100`, which the
 * invite/update actions enforce, so a charge can never produce a negative posting.
 *
 * Members are sorted by userId first, so the split is deterministic regardless of
 * input order (and matches the ledger's deterministic row-lock ordering).
 */

export interface SplitMember {
  userId: string;
  pct: Decimal; // 0..100
}

export interface SplitResult {
  founderShare: Decimal;
  memberShares: { userId: string; amount: Decimal }[];
}

export function splitNet(net: Decimal, members: SplitMember[]): SplitResult {
  const sorted = [...members].sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
  let allocated = money("0");
  const memberShares = sorted.map((m) => {
    const amount = floorMoney(net.times(m.pct).div(100));
    allocated = allocated.plus(amount);
    return { userId: m.userId, amount };
  });
  const founderShare = net.minus(allocated);
  return { founderShare, memberShares };
}
