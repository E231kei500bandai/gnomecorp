import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { dcapi } from "@/lib/dcapi/client";
import { money } from "@/lib/money";
import { fromDb } from "./money";
import { notify } from "./discord";

const TOLERANCE = money("0.01");

export interface AdsReconcileReport {
  checkedAt: string;
  /** AdAccounts whose stored balance disagrees with the sum of their ledger entries. */
  accountDrifts: { accountId: string; stored: string; ledger: string; drift: string }[];
  liveFloat: string | null;
  /** Owed to advertisers (Σ AdAccount balances). */
  advertiserCredit: string;
  /** Owed to publishers (Σ accrued earnings + Σ QUEUED payouts still sitting in the float). */
  publisherLiability: string;
  /** The same liability unrounded (accrued carries 3dp half-cents); the snapshot's split uses this. */
  publisherLiabilityExact: string;
  /** Advertiser withdrawals decremented from balance but not yet sent out of the float. */
  pendingWithdrawals: string;
  /** liveFloat - (advertiserCredit + publisherLiability + pendingWithdrawals); >= 0 is solvent (surplus = platform revenue). */
  surplus: string | null;
  /** The same surplus at 3dp, computed from the unrounded liability, so the persisted identity is exact. */
  surplusExact: string | null;
  solvent: boolean | null;
  ok: boolean;
}

/**
 * Ads-money reconcile (hourly worker job). Two invariants, both exact and independent
 * of how platform revenue is modelled:
 *   1. Every AdAccount.balance must equal the signed sum of its AdLedgerEntry rows,
 *      which catches a botched flush, a double-credit, or a lost spend.
 *   2. SOLVENCY: the live GnomeBeacon Treasury balance (121927) must be >= everything
 *      the float owes: advertiser credit (AdAccount balances) + publisher liability
 *      (accrued earnings + QUEUED-but-not-yet-sent payouts). A NEGATIVE surplus means
 *      the real float can't cover what it owes: a billing/payout leak. The surplus is
 *      the platform's retained revenue.
 * Any drift beyond a cent is Discord-alerted. This is the net that makes a regression
 * in the (weakly-gated) beacon or the billing path DETECTABLE instead of silent.
 */
export async function reconcileAds(): Promise<AdsReconcileReport> {
  const accounts = await prisma.adAccount.findMany({ select: { id: true, balance: true } });
  const ledgerSums = await prisma.adLedgerEntry.groupBy({ by: ["accountId"], _sum: { amount: true } });
  const byAcct = new Map(ledgerSums.map((g) => [g.accountId, g._sum.amount]));

  const accountDrifts: AdsReconcileReport["accountDrifts"] = [];
  let advertiserCredit = money(0);
  for (const a of accounts) {
    const stored = fromDb(a.balance);
    advertiserCredit = advertiserCredit.plus(stored);
    const raw = byAcct.get(a.id);
    const ledger = raw ? fromDb(raw) : money(0);
    const drift = stored.minus(ledger);
    if (drift.abs().gt(TOLERANCE)) {
      accountDrifts.push({ accountId: a.id, stored: stored.toFixed(2), ledger: ledger.toFixed(2), drift: drift.toFixed(2) });
    }
  }

  // Publisher liability still resident in the float: unpaid accrued earnings, plus any
  // QUEUED payout already snapshotted out of accrued but not yet SENT. (FAILED payouts
  // credit their amount back to accrued, so they are already counted there; SENT ones
  // have left the float.)
  // QUEUED and NEEDS_RECONCILE are both "reserved, money may still be in the float":
  // the outbox decremented the source but the send is not confirmed, so they are
  // liabilities exactly like a plain QUEUED payout. (SENT has left the float; FAILED
  // credited back to accrued/balance and is already counted there.)
  const [accruedAgg, queuedAgg, withdrawalAgg] = await Promise.all([
    prisma.publisherEarning.aggregate({ _sum: { accrued: true } }),
    prisma.publisherPayout.aggregate({ _sum: { amount: true }, where: { status: { in: ["QUEUED", "NEEDS_RECONCILE"] } } }),
    prisma.adWithdrawal.aggregate({ _sum: { amount: true }, where: { status: { in: ["QUEUED", "NEEDS_RECONCILE"] } } }),
  ]);
  const publisherLiability = money((accruedAgg._sum.accrued ?? 0).toString()).plus(
    money((queuedAgg._sum.amount ?? 0).toString()),
  );
  // A QUEUED withdrawal has already left AdAccount.balance (so it's out of advertiserCredit)
  // but is still sitting in the float until the worker sends it, so count it as a liability,
  // exactly like a QUEUED publisher payout, so the surplus stays exact.
  const pendingWithdrawals = money((withdrawalAgg._sum.amount ?? 0).toString());
  const totalLiability = advertiserCredit.plus(publisherLiability).plus(pendingWithdrawals);

  let liveFloat: string | null = null;
  let surplus: string | null = null;
  let surplusExact: string | null = null;
  let solvent: boolean | null = null;
  const acctId = env.adsDepositAccountId();
  if (acctId > 0) {
    try {
      const { data: bal } = await dcapi.getBalance(acctId);
      const live = money(bal.balance);
      const s = live.minus(totalLiability);
      liveFloat = live.toFixed(2);
      surplus = s.toFixed(2);
      surplusExact = s.toFixed(3);
      solvent = s.gte(TOLERANCE.negated());
    } catch {
      // Treasury unreadable: leave solvent null so a transient read error never alarms.
    }
  }

  const ok = accountDrifts.length === 0 && solvent !== false;
  if (!ok) {
    const parts: string[] = [];
    if (accountDrifts.length) {
      const d = accountDrifts[0];
      parts.push(
        `${accountDrifts.length} ad account(s) drift (e.g. ${d.accountId}: balance ${d.stored} vs ledger ${d.ledger}, Δ ${d.drift})`,
      );
    }
    if (solvent === false) {
      parts.push(
        `GnomeBeacon float ${liveFloat} < liabilities ${totalLiability.toFixed(2)} (advertisers ${advertiserCredit.toFixed(2)} + publishers ${publisherLiability.toFixed(2)} + withdrawals ${pendingWithdrawals.toFixed(2)}, short ${surplus})`,
      );
    }
    await notify(`🚨 Ads reconcile drift: ${parts.join("; ")}`);
  }

  return {
    checkedAt: new Date().toISOString(),
    accountDrifts,
    liveFloat,
    advertiserCredit: advertiserCredit.toFixed(2),
    publisherLiability: publisherLiability.toFixed(2),
    publisherLiabilityExact: publisherLiability.toFixed(3),
    pendingWithdrawals: pendingWithdrawals.toFixed(2),
    surplus,
    surplusExact,
    solvent,
    ok,
  };
}
