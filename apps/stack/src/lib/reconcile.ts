import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { dcapi } from "@/lib/dcapi/client";
import { env } from "@/lib/env";
import { LedgerAccountType, WithdrawalStatus } from "@/generated/prisma/enums";
import { Decimal, money, toMoneyString } from "@/lib/money";
import { buildReconcileReport, type ReconcileReport } from "@gnomecorp/payments-core";

export type { ReconcileReport };

/**
 * The current OPERATING balance, signed. Negative means the firm's own float is in deficit - an
 * out-of-band clawback or the balance-tax residual drove it below zero at the zero buffer. A
 * deficit means user/publication claims are momentarily under-backed even though reconcile.ok can
 * still read true, so the worker surfaces it as an explicit alert.
 */
export async function getOperatingBalance(): Promise<Decimal> {
  const acct = await prisma.ledgerAccount.findUnique({ where: { key: "OPERATING" }, select: { balance: true } });
  return acct ? money(acct.balance.toString()) : new Decimal(0);
}

/**
 * The reconcile invariant (realFirmBalance == sum(CLAIM types) + inFlight) lives in
 * @gnomecorp/payments-core; this file fetches GnomeStack's figures (its firm-balance
 * read, ledger group-by, and its four in-flight outflow models - withdrawal,
 * publication payout, firm withdrawal, firm payout) and hands them to the shared
 * invariant. EXTERNAL is the mirror account and is excluded from the claim types.
 */

const CLAIM_TYPES: LedgerAccountType[] = [
  LedgerAccountType.USER,
  LedgerAccountType.PUBLICATION,
  LedgerAccountType.FEE,
  LedgerAccountType.OPERATING,
  LedgerAccountType.UNATTRIBUTED,
];

export async function reconcile(): Promise<ReconcileReport> {
  const firmAccountId = env.firmAccountId();
  const { data: bal } = await dcapi.getBalance(firmAccountId);

  const grouped = await prisma.ledgerAccount.groupBy({ by: ["type"], _sum: { balance: true } });

  // Player withdrawals, publication payouts, firm withdrawals, and firm payouts all
  // reserve internally (claims drop) before the real firm-side debit lands, so a
  // not-yet-SENT one is bridged by this term.
  const reservedWhere = { status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } };
  const [inflightAgg, inflightPayoutAgg, inflightFirmAgg, inflightFirmPayoutAgg] = await Promise.all([
    prisma.withdrawal.aggregate({ _sum: { amount: true }, where: reservedWhere }),
    prisma.publicationPayout.aggregate({ _sum: { amount: true }, where: reservedWhere }),
    prisma.firmWithdrawal.aggregate({ _sum: { amount: true }, where: reservedWhere }),
    prisma.firmPayout.aggregate({ _sum: { amount: true }, where: reservedWhere }),
  ]);
  const inFlightTotal = money((inflightAgg._sum.amount ?? 0).toString())
    .plus(money((inflightPayoutAgg._sum.amount ?? 0).toString()))
    .plus(money((inflightFirmAgg._sum.amount ?? 0).toString()))
    .plus(money((inflightFirmPayoutAgg._sum.amount ?? 0).toString()));

  return buildReconcileReport({
    realFirmBalance: toMoneyString(money(bal.balance)),
    claimsByType: grouped.map((g) => ({ type: g.type, balance: (g._sum.balance ?? 0).toString() })),
    inFlightTotal: toMoneyString(inFlightTotal),
    claimTypes: CLAIM_TYPES,
    checkedAt: new Date().toISOString(),
  });
}
