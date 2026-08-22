import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { ChargeStatus, WithdrawalStatus } from "@/generated/prisma/enums";
import { Decimal, money, toMoneyString } from "@/lib/money";

/**
 * Treasury report for the operator (read-only aggregation over the ledger).
 *
 *   capitalInjected = OPERATING seeds (SEED -> OPERATING: the bootstrap baseline + top-ups)
 *   capitalReturned = manual firm outflows + firm withdrawals drawn to the owner
 *   capital  = capitalInjected - capitalReturned        (net still parked as float)
 *   feesEarned = lifetime platform fees (Σ positive FEE postings)
 *   profit   = (FEE balance + OPERATING balance) - capital  ≈ lifetime earned (draws don't dent it)
 *
 *   escrow   = Σ PUBLICATION balances (owed to creators, withdrawable by them)
 *   wallets  = Σ USER balances        (readers' unspent funds)
 *
 * Sales revenue is the sum of paid subscription charges, prepaid passes, and
 * per-post unlocks. Each carries gross / fee / net; net lands in the
 * publication's escrow, fee in FEE.
 */

export interface TreasuryReport {
  capital: string;
  capitalInjected: string;
  capitalReturned: string;
  fee: string; // undrawn fee revenue (FEE account balance)
  feesEarned: string; // lifetime fees taken
  operating: string; // OPERATING balance
  profit: string;
  escrow: string; // Σ PUBLICATION
  wallets: string; // Σ USER
  unattributed: string;
  flows: {
    deposits: string;
    revenueGross: string; // gross spent on subs + passes + unlocks
    revenueNet: string; // net delivered to creators
    payouts: string; // creator payouts SENT
    withdrawals: string; // wallet withdrawals SENT
    ownerDraws: string; // firm fee/capital withdrawals + manual outflows
  };
  revenue: {
    subscriptionsGross: string;
    passesGross: string;
    unlocksGross: string;
  };
  publications: { total: number; active: number; pendingReview: number };
  subscriptions: { active: number; pastDue: number; mrr: string };
}

const sumPosting = (v: { _sum: { amount: unknown } }) =>
  money(((v?._sum?.amount as { toString(): string } | null) ?? 0).toString());

const sumOf = (v: { toString(): string } | null | undefined) => money((v ?? 0).toString());

export async function getTreasuryReport(): Promise<TreasuryReport> {
  const [
    byType,
    capitalAgg,
    firmOutAgg,
    firmWithdrawalsAgg,
    depositsAgg,
    feesEarnedAgg,
    chargeAgg,
    passAgg,
    unlockAgg,
    payoutsAgg,
    withdrawalsAgg,
    pubTotal,
    activeCount,
    pendingReviewCount,
    subStatusGroups,
    activeSubs,
  ] = await Promise.all([
    prisma.ledgerAccount.groupBy({ by: ["type"], _sum: { balance: true } }),
    prisma.ledgerPosting.aggregate({ _sum: { amount: true }, where: { amount: { gt: 0 }, txn: { type: "SEED" }, account: { type: "OPERATING" } } }),
    prisma.ledgerPosting.aggregate({ _sum: { amount: true }, where: { amount: { lt: 0 }, txn: { type: "ADJUSTMENT" }, account: { type: "OPERATING" } } }),
    prisma.firmWithdrawal.aggregate({ _sum: { amount: true }, where: { status: WithdrawalStatus.SENT } }),
    prisma.ledgerPosting.aggregate({ _sum: { amount: true }, where: { amount: { gt: 0 }, txn: { type: "DEPOSIT" }, account: { type: "USER" } } }),
    prisma.ledgerPosting.aggregate({ _sum: { amount: true }, where: { amount: { gt: 0 }, account: { type: "FEE" } } }),
    prisma.subscriptionCharge.aggregate({ _sum: { gross: true, net: true }, where: { status: ChargeStatus.PAID } }),
    prisma.pass.aggregate({ _sum: { amountPaid: true, net: true } }),
    prisma.postUnlock.aggregate({ _sum: { amountPaid: true, net: true } }),
    prisma.publicationPayout.aggregate({ _sum: { amount: true }, where: { status: WithdrawalStatus.SENT } }),
    prisma.withdrawal.aggregate({ _sum: { amount: true }, where: { status: WithdrawalStatus.SENT } }),
    prisma.publication.count(),
    prisma.publication.count({ where: { status: "ACTIVE" } }),
    prisma.publication.count({ where: { status: "PENDING_REVIEW" } }),
    prisma.subscription.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.subscription.findMany({ where: { status: { in: ["ACTIVE", "PAST_DUE"] } }, select: { interval: true, priceAmount: true } }),
  ]);

  const bal: Record<string, Decimal> = {};
  for (const r of byType) bal[r.type] = money((r._sum.balance ?? 0).toString());
  const fee = bal.FEE ?? new Decimal(0);
  const operating = bal.OPERATING ?? new Decimal(0);

  const capitalInjected = sumPosting(capitalAgg);
  const capitalReturned = sumPosting(firmOutAgg).abs().plus(money((firmWithdrawalsAgg._sum.amount ?? 0).toString()));
  const capital = capitalInjected.minus(capitalReturned);
  const profit = fee.plus(operating).minus(capital);

  const subsGross = sumOf(chargeAgg._sum.gross);
  const passesGross = sumOf(passAgg._sum.amountPaid);
  const unlocksGross = sumOf(unlockAgg._sum.amountPaid);
  const revenueGross = subsGross.plus(passesGross).plus(unlocksGross);
  const revenueNet = sumOf(chargeAgg._sum.net).plus(sumOf(passAgg._sum.net)).plus(sumOf(unlockAgg._sum.net));

  // Monthly recurring revenue: normalize each active/past-due subscription to a
  // monthly figure (weekly × 52 / 12).
  let mrr = new Decimal(0);
  for (const s of activeSubs) {
    const price = money(s.priceAmount.toString());
    mrr = mrr.plus(s.interval === "WEEKLY" ? price.times(52).div(12) : price);
  }
  const subCount = (st: string) => subStatusGroups.find((g) => g.status === st)?._count._all ?? 0;

  return {
    capital: toMoneyString(capital),
    capitalInjected: toMoneyString(capitalInjected),
    capitalReturned: toMoneyString(capitalReturned),
    fee: toMoneyString(fee),
    feesEarned: toMoneyString(sumPosting(feesEarnedAgg)),
    operating: toMoneyString(operating),
    profit: toMoneyString(profit),
    escrow: toMoneyString(bal.PUBLICATION ?? new Decimal(0)),
    wallets: toMoneyString(bal.USER ?? new Decimal(0)),
    unattributed: toMoneyString(bal.UNATTRIBUTED ?? new Decimal(0)),
    flows: {
      deposits: toMoneyString(sumPosting(depositsAgg)),
      revenueGross: toMoneyString(revenueGross),
      revenueNet: toMoneyString(revenueNet),
      payouts: toMoneyString(money((payoutsAgg._sum.amount ?? 0).toString())),
      withdrawals: toMoneyString(money((withdrawalsAgg._sum.amount ?? 0).toString())),
      ownerDraws: toMoneyString(capitalReturned),
    },
    revenue: {
      subscriptionsGross: toMoneyString(subsGross),
      passesGross: toMoneyString(passesGross),
      unlocksGross: toMoneyString(unlocksGross),
    },
    publications: { total: pubTotal, active: activeCount, pendingReview: pendingReviewCount },
    subscriptions: { active: subCount("ACTIVE"), pastDue: subCount("PAST_DUE"), mrr: toMoneyString(mrr) },
  };
}
