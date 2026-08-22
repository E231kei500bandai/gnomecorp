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
 * deficit means user/campaign claims are momentarily under-backed even though reconcile.ok can
 * still read true (claims and the real balance dropped together), so the worker surfaces it as an
 * explicit alert. See src/worker/poller.ts and src/lib/firm-withdrawals.ts (FIRM_SWEEP_BUFFER).
 */
export async function getOperatingBalance(): Promise<Decimal> {
  const acct = await prisma.ledgerAccount.findUnique({ where: { key: "OPERATING" }, select: { balance: true } });
  return acct ? money(acct.balance.toString()) : new Decimal(0);
}

/**
 * The reconcile invariant (realFirmBalance == sum(CLAIM types) + inFlight) lives in
 * @gnomecorp/payments-core; this file fetches GnomeFundMe's figures (its firm-balance
 * read, ledger group-by, and its four in-flight outflow models - withdrawal, campaign
 * payout, firm withdrawal, firm payout) and hands them to the shared invariant.
 * EXTERNAL is the mirror account and is excluded from the claim types.
 */

const CLAIM_TYPES: LedgerAccountType[] = [
  LedgerAccountType.USER,
  LedgerAccountType.CAMPAIGN,
  LedgerAccountType.FEE,
  LedgerAccountType.OPERATING,
  LedgerAccountType.UNATTRIBUTED,
];

export async function reconcile(): Promise<ReconcileReport> {
  const firmAccountId = env.firmAccountId();
  const { data: bal } = await dcapi.getBalance(firmAccountId);

  const grouped = await prisma.ledgerAccount.groupBy({ by: ["type"], _sum: { balance: true } });

  const reservedWhere = { status: { in: [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] } };
  const [inflightAgg, inflightPayoutAgg, inflightFirmAgg, inflightFirmPayoutAgg] = await Promise.all([
    prisma.withdrawal.aggregate({ _sum: { amount: true }, where: reservedWhere }),
    prisma.campaignPayout.aggregate({ _sum: { amount: true }, where: reservedWhere }),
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

/**
 * Run a live reconcile and PERSIST it as an immutable snapshot. reconcile() reads
 * the live Treasury balance and the current in-flight outflows, neither of which
 * can be reconstructed for a past date, so a month-end reconciliation must be
 * captured at close time. `ok` is recorded honestly - a drift snapshot stays
 * ok=false; never doctor the series. Call from the month-end close job.
 */
export async function persistReconciliation(note?: string): Promise<ReconcileReport & { id: string }> {
  const r = await reconcile();
  const row = await prisma.reconciliation.create({
    data: {
      asOf: new Date(r.checkedAt),
      realFirmBalance: r.realFirmBalance,
      internalClaims: r.internalClaims,
      inFlight: r.inFlightWithdrawals,
      expected: r.expected,
      drift: r.drift,
      ok: r.ok,
      byType: r.byType,
      note: note ?? null,
    },
    select: { id: true },
  });
  return { ...r, id: row.id };
}

export interface ReconciliationSnapshot {
  id: string;
  asOf: string;
  realFirmBalance: string;
  internalClaims: string;
  inFlight: string;
  expected: string;
  drift: string;
  ok: boolean;
  note: string | null;
}

/** Past persisted reconciliations, newest first. */
export async function getReconciliationHistory(limit = 200): Promise<ReconciliationSnapshot[]> {
  const rows = await prisma.reconciliation.findMany({ orderBy: { asOf: "desc" }, take: limit });
  return rows.map((r) => ({
    id: r.id,
    asOf: r.asOf.toISOString(),
    realFirmBalance: r.realFirmBalance.toString(),
    internalClaims: r.internalClaims.toString(),
    inFlight: r.inFlight.toString(),
    expected: r.expected.toString(),
    drift: r.drift.toString(),
    ok: r.ok,
    note: r.note,
  }));
}

/** The most recent reconciliation snapshot at or before `before` (for report packs). */
export async function latestReconciliationBefore(before: Date | null): Promise<ReconciliationSnapshot | null> {
  const r = await prisma.reconciliation.findFirst({
    where: before ? { asOf: { lte: before } } : {},
    orderBy: { asOf: "desc" },
  });
  if (!r) return null;
  return {
    id: r.id,
    asOf: r.asOf.toISOString(),
    realFirmBalance: r.realFirmBalance.toString(),
    internalClaims: r.internalClaims.toString(),
    inFlight: r.inFlight.toString(),
    expected: r.expected.toString(),
    drift: r.drift.toString(),
    ok: r.ok,
    note: r.note,
  };
}
