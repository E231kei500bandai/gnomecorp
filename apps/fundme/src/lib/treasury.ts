import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { WithdrawalStatus } from "@/generated/prisma/enums";
import { Decimal, money, toMoneyString } from "@/lib/money";

/**
 * Treasury report for the operator (read-only aggregation over the ledger).
 *
 * GnomeFundMe takes no platform fee and is not run for profit, so there is no
 * profit/earnings line: the report just shows the custodial position and float.
 *
 *   capitalInjected = OPERATING seeds (SEED) + unattributed deposits swept into
 *                     OPERATING (firm float, never income)
 *   capitalReturned = manual firm outflows + firm withdrawals drawn back out
 *   capital  = capitalInjected - capitalReturned        (net still parked as float)
 *
 *   escrow   = Σ CAMPAIGN balances (owed to campaigns, withdrawable by their creators)
 *   wallets  = Σ USER balances     (contributors' unspent funds)
 */

export interface TreasuryReport {
  capital: string;
  capitalInjected: string;
  capitalReturned: string;
  operating: string; // OPERATING balance
  escrow: string; // Σ CAMPAIGN
  wallets: string; // Σ USER
  unattributed: string;
  flows: {
    deposits: string;
    contributionsGross: string;
    contributionsNet: string;
    payouts: string; // creator payouts SENT
    withdrawals: string; // wallet withdrawals SENT
    ownerDraws: string; // firm fee/capital withdrawals + manual outflows
  };
  campaigns: { total: number; active: number; raisedGross: string; raisedNet: string };
}

const sumPosting = (v: { _sum: { amount: unknown } }) =>
  money(((v?._sum?.amount as { toString(): string } | null) ?? 0).toString());

export async function getTreasuryReport(): Promise<TreasuryReport> {
  const [byType, capitalAgg, sweepAgg, firmOutAgg, firmWithdrawalsAgg, depositsAgg, contribAgg, payoutsAgg, withdrawalsAgg, campTotals, activeCount] =
    await Promise.all([
      prisma.ledgerAccount.groupBy({ by: ["type"], _sum: { balance: true } }),
      prisma.ledgerPosting.aggregate({ _sum: { amount: true }, where: { amount: { gt: 0 }, txn: { type: "SEED" }, account: { type: "OPERATING" } } }),
      // Unattributed deposits swept into OPERATING: an ADJUSTMENT that credits
      // OPERATING and debits UNATTRIBUTED in the same txn. This is firm float, not
      // income, so it counts as injected capital (keeps net capital sane when such
      // a deposit is later returned).
      prisma.ledgerPosting.aggregate({ _sum: { amount: true }, where: { amount: { gt: 0 }, account: { type: "OPERATING" }, txn: { type: "ADJUSTMENT", postings: { some: { amount: { lt: 0 }, account: { type: "UNATTRIBUTED" } } } } } }),
      prisma.ledgerPosting.aggregate({ _sum: { amount: true }, where: { amount: { lt: 0 }, txn: { type: "ADJUSTMENT" }, account: { type: "OPERATING" } } }),
      prisma.firmWithdrawal.aggregate({ _sum: { amount: true }, where: { status: WithdrawalStatus.SENT } }),
      prisma.ledgerPosting.aggregate({ _sum: { amount: true }, where: { amount: { gt: 0 }, txn: { type: "DEPOSIT" }, account: { type: "USER" } } }),
      prisma.contribution.aggregate({ _sum: { gross: true, net: true } }),
      prisma.campaignPayout.aggregate({ _sum: { amount: true }, where: { status: WithdrawalStatus.SENT } }),
      prisma.withdrawal.aggregate({ _sum: { amount: true }, where: { status: WithdrawalStatus.SENT } }),
      prisma.campaign.aggregate({ _sum: { raisedGross: true, raisedNet: true }, _count: { _all: true } }),
      prisma.campaign.count({ where: { status: "ACTIVE" } }),
    ]);

  const bal: Record<string, Decimal> = {};
  for (const r of byType) bal[r.type] = money((r._sum.balance ?? 0).toString());
  const operating = bal.OPERATING ?? new Decimal(0);

  // Float parked in OPERATING that the firm did not earn: the seeded baseline plus
  // any deposit that could not be attributed and was swept in. Counting sweeps as
  // injected float keeps "net capital in" accurate when that pass-through money is
  // later returned (it nets to zero rather than reading as a loss).
  const capitalInjected = sumPosting(capitalAgg).plus(sumPosting(sweepAgg));
  const capitalReturned = sumPosting(firmOutAgg).abs().plus(money((firmWithdrawalsAgg._sum.amount ?? 0).toString()));
  const capital = capitalInjected.minus(capitalReturned);

  return {
    capital: toMoneyString(capital),
    capitalInjected: toMoneyString(capitalInjected),
    capitalReturned: toMoneyString(capitalReturned),
    operating: toMoneyString(operating),
    escrow: toMoneyString(bal.CAMPAIGN ?? new Decimal(0)),
    wallets: toMoneyString(bal.USER ?? new Decimal(0)),
    unattributed: toMoneyString(bal.UNATTRIBUTED ?? new Decimal(0)),
    flows: {
      deposits: toMoneyString(sumPosting(depositsAgg)),
      contributionsGross: toMoneyString(money((contribAgg._sum.gross ?? 0).toString())),
      contributionsNet: toMoneyString(money((contribAgg._sum.net ?? 0).toString())),
      payouts: toMoneyString(money((payoutsAgg._sum.amount ?? 0).toString())),
      withdrawals: toMoneyString(money((withdrawalsAgg._sum.amount ?? 0).toString())),
      ownerDraws: toMoneyString(capitalReturned),
    },
    campaigns: {
      total: campTotals._count._all,
      active: activeCount,
      raisedGross: toMoneyString(money((campTotals._sum.raisedGross ?? 0).toString())),
      raisedNet: toMoneyString(money((campTotals._sum.raisedNet ?? 0).toString())),
    },
  };
}
