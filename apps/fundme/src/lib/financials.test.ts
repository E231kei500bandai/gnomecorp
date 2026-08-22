// Invariant suite for the financial reporting engine. These are the real
// correctness guard: they assert the ledger's self-proving identities hold for
// WHATEVER data is in the DB, and that the SQL as-of reconstruction matches an
// independent in-JS reconstruction. Requires the local dev DB (loads .env).
import "dotenv/config";
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/lib/db";
import { Decimal, money, toMoneyString } from "@/lib/money";
import { balancesAsOf, getBalanceSheet, getTrialBalance, getCashFlows, getActivityStatement } from "@/lib/financials";
import { allPeriod, currentMonthKey, monthPeriod } from "@/lib/period";

const TYPES = ["USER", "CAMPAIGN", "FEE", "OPERATING", "EXTERNAL", "UNATTRIBUTED"] as const;
type T = (typeof TYPES)[number];

interface P { accountId: string; createdAt: Date; seq: bigint; amount: Decimal; balanceAfter: Decimal }

let postings: P[] = [];
let typeById = new Map<string, T>();
let cutpoints: (Date | null)[] = [];

beforeAll(async () => {
  const raw = await prisma.ledgerPosting.findMany({ select: { accountId: true, createdAt: true, seq: true, amount: true, balanceAfter: true } });
  postings = raw.map((p) => ({ accountId: p.accountId, createdAt: p.createdAt, seq: p.seq, amount: money(p.amount.toString()), balanceAfter: money(p.balanceAfter.toString()) }));
  const accts = await prisma.ledgerAccount.findMany({ select: { id: true, type: true } });
  typeById = new Map(accts.map((a) => [a.id, a.type as T]));
  // Cut points: epoch (empty), every distinct posting instant, and the future.
  const instants = [...new Set(postings.map((p) => p.createdAt.getTime()))].sort((a, b) => a - b);
  cutpoints = [new Date(0), ...instants.map((t) => new Date(t)), ...instants.map((t) => new Date(t + 1)), new Date(Date.now() + 86_400_000), null];
});

/** Independent JS reconstruction of per-type balances as of `before` (exclusive). */
function reconstruct(before: Date | null): Record<T, Decimal> {
  const latest = new Map<string, P>();
  for (const p of postings) {
    if (before && p.createdAt.getTime() >= before.getTime()) continue;
    const cur = latest.get(p.accountId);
    const newer = !cur || p.createdAt.getTime() > cur.createdAt.getTime() || (p.createdAt.getTime() === cur.createdAt.getTime() && p.seq > cur.seq);
    if (newer) latest.set(p.accountId, p);
  }
  const byType = Object.fromEntries(TYPES.map((t) => [t, money(0)])) as Record<T, Decimal>;
  for (const [acctId, p] of latest) {
    const ty = typeById.get(acctId)!;
    byType[ty] = byType[ty].plus(p.balanceAfter);
  }
  return byType;
}

describe("financials invariants", () => {
  it("(a) balancesAsOf(now) equals the cached account balances", async () => {
    const cache = await prisma.ledgerAccount.groupBy({ by: ["type"], _sum: { balance: true } });
    const cacheMap = Object.fromEntries(TYPES.map((t) => [t, money(0)])) as Record<T, Decimal>;
    for (const r of cache) cacheMap[r.type as T] = money((r._sum.balance ?? 0).toString());
    const now = await balancesAsOf(null);
    for (const t of TYPES) expect(toMoneyString(now[t])).toBe(toMoneyString(cacheMap[t]));
  });

  it("(b) SQL as-of reconstruction matches independent JS reconstruction at every cut point", async () => {
    for (const cp of cutpoints) {
      const sql = await balancesAsOf(cp);
      const js = reconstruct(cp);
      for (const t of TYPES) expect(`${t}:${toMoneyString(sql[t])}`).toBe(`${t}:${toMoneyString(js[t])}`);
    }
  });

  it("(c) the ledger sums to zero (incl EXTERNAL) at every point in time", async () => {
    for (const cp of cutpoints) {
      const b = await balancesAsOf(cp);
      const total = TYPES.reduce((a, t) => a.plus(b[t]), money(0));
      expect(toMoneyString(total)).toBe("0.00");
    }
  });

  it("(d) balanceAfter integrity: per account, Σ(amounts ≤ T) == latest balanceAfter ≤ T", async () => {
    const accts = await prisma.ledgerAccount.findMany({ select: { id: true, balance: true } });
    for (const a of accts) {
      const ps = postings.filter((p) => p.accountId === a.id).sort((x, y) => (x.seq < y.seq ? -1 : 1));
      const sum = ps.reduce((acc, p) => acc.plus(p.amount), money(0));
      expect(toMoneyString(sum)).toBe(toMoneyString(money(a.balance.toString())));
      if (ps.length) expect(toMoneyString(ps[ps.length - 1].balanceAfter)).toBe(toMoneyString(sum));
    }
  });

  it("(e) balance sheet & trial balance prove out for all-time and current month", async () => {
    for (const period of [allPeriod(), monthPeriod(currentMonthKey())]) {
      const bs = await getBalanceSheet(period);
      expect(bs.proof).toBe("0.00");
      expect(bs.balanced).toBe(true);
      const tb = await getTrialBalance(period);
      expect(tb.balanced).toBe(true);
      expect(tb.rawZero).toBe("0.00");
      expect(tb.totalDebits).toBe(tb.totalCredits);
    }
  });

  it("(f) cash-flow statement ties to the booked ledger position (no unclassified EXTERNAL movement)", async () => {
    for (const period of [allPeriod(), monthPeriod(currentMonthKey())]) {
      const cf = await getCashFlows(period);
      expect(cf.otherUnclassified).toBe("0.00");
      expect(cf.ties).toBe(true);
      expect(toMoneyString(money(cf.closingCash).minus(money(cf.openingCash)))).toBe(cf.netChange);
    }
  });

  it("(g) activity: change in net assets decomposes fully and disclosure ties to contributions", async () => {
    const act = await getActivityStatement(allPeriod());
    expect(act.expenses).toBe("0.00");
    // revenue = historical platform fee + firm income; may be nonzero for periods
    // that include the pre-abolition fee era, so it is not asserted to be 0 here.
    expect(act.componentsTie).toBe(true);
    expect(toMoneyString(money(act.closingNetAssets).minus(money(act.openingNetAssets)))).toBe(act.changeInNetAssets);
    // "Contributions moved" must equal the ledger's own CONTRIBUTION credits to
    // CAMPAIGN escrow (independent query). In prod this also equals Σ
    // Contribution.net, since every contribution posts USER -> CAMPAIGN(net); that
    // domain tie is a data-quality check, not asserted here (dev DBs may be seeded
    // with ledger/domain rows that don't correspond).
    const led = await prisma.$queryRaw<{ total: string }[]>`
      SELECT COALESCE(SUM(p.amount), 0)::text AS total FROM "LedgerPosting" p
      JOIN "LedgerTxn" t ON t.id = p."txnId"
      JOIN "LedgerAccount" la ON la.id = p."accountId"
      WHERE t.type = 'CONTRIBUTION' AND la.type = 'CAMPAIGN' AND p.amount > 0`;
    expect(act.disclosure.contributionsMoved).toBe(toMoneyString(money(led[0].total)));
  });
});
