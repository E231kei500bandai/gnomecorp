import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { Decimal, apportion, money, sum, toMoneyString } from "@/lib/money";
import { fromDb } from "./money";
import { dcapi } from "@/lib/dcapi/client";
import type { TransactionItem } from "@/lib/dcapi/types";

/**
 * Weekly balance-tax apportionment for the GnomeAds float (GnomeBeacon account).
 *
 * The DemocracyCraft Treasury taxes the whole held balance. GnomePay does not run the double-entry
 * ledger for ads; it holds a single-entry pool: advertiser credit (Σ AdAccount.balance) + publisher
 * earnings (Σ PublisherEarning.accrued) + surplus (the platform's retained revenue = float minus
 * everything owed). We spread the tax pro-rata across those three so every held dollar bears the
 * same effective rate: advertiser credit and publisher earnings are decremented (advertiser also
 * gets an ADJUST ledger row so account-vs-ledger reconcile still ties), and surplus bears its own
 * share automatically because the real float already dropped by the tax. Authorized by ToS s6.
 */

// Bound the fan-out: a tax touching every advertiser + every accrual bucket would be an enormous
// transaction. If ever exceeded, we skip apportionment and let surplus absorb the whole tax (the
// float already dropped) rather than build an unbounded txn.
const MAX_HOLDERS = 2000;

export function isBalanceTaxMemo(memo: string | null): boolean {
  return (memo ?? "").toLowerCase().includes(env.balanceTaxMemo());
}

export interface TaxShareInput {
  tax: Decimal;
  adAccounts: { id: string; balance: string }[];
  publishers: { id: string; accrued: string }[];
  /** Platform retained revenue that should also bear its pro-rata share (not applied - surplus is derived). */
  surplusBasis: string;
}

export interface TaxShares {
  adShares: { id: string; share: string }[];
  publisherShares: { id: string; share: string }[];
  surplusShare: string;
  applied: string; // Σ adShares + publisherShares (what is actually deducted from stored balances)
}

/**
 * Pure pro-rata split of `tax` across advertiser accounts, publisher accruals, and a synthetic
 * "surplus" bucket. The surplus share is returned but NOT applied by the caller (surplus is the
 * float residual and drops on its own). Cents-exact via the shared apportion helper. Testable.
 */
export function computeTaxShares(input: TaxShareInput): TaxShares {
  const weights = [
    ...input.adAccounts.map((a) => ({ id: `ad:${a.id}`, weight: a.balance })),
    ...input.publishers.map((p) => ({ id: `pub:${p.id}`, weight: p.accrued })),
    { id: "surplus", weight: input.surplusBasis },
  ];
  const shares = apportion(input.tax, weights);
  const adShares: { id: string; share: string }[] = [];
  const publisherShares: { id: string; share: string }[] = [];
  let surplusShare = "0.00";
  for (const s of shares) {
    if (s.id === "surplus") surplusShare = s.share;
    else if (s.id.startsWith("ad:")) adShares.push({ id: s.id.slice(3), share: s.share });
    else if (s.id.startsWith("pub:")) publisherShares.push({ id: s.id.slice(4), share: s.share });
  }
  const applied = sum([...adShares.map((x) => x.share), ...publisherShares.map((x) => x.share)]);
  return { adShares, publisherShares, surplusShare, applied: toMoneyString(applied) };
}

/**
 * Apply the weekly balance tax to the ad float, idempotently (guarded by AdProcessedPosting on the
 * tax posting id). Reads the current held pools + the live float (to size surplus), splits the tax,
 * and deducts each advertiser/publisher share in one transaction. If the held-fund set is too large
 * or the float can't be read to size surplus, it records the posting processed WITHOUT deducting -
 * surplus then absorbs the whole tax (the platform eats it) rather than risk an unbounded txn or a
 * mis-sized deduction from user funds.
 */
export async function applyBalanceTax(item: TransactionItem, tax: Decimal): Promise<void> {
  const postingId = BigInt(item.postingId);
  if (await prisma.adProcessedPosting.findUnique({ where: { postingId } })) return;

  const [adAccounts, publishers] = await Promise.all([
    prisma.adAccount.findMany({ where: { balance: { gt: 0 } }, select: { id: true, balance: true }, take: MAX_HOLDERS + 1 }),
    prisma.publisherEarning.findMany({ where: { accrued: { gt: 0 } }, select: { id: true, accrued: true }, take: MAX_HOLDERS + 1 }),
  ]);

  let shares: TaxShares | null = null;
  if (adAccounts.length <= MAX_HOLDERS && publishers.length <= MAX_HOLDERS) {
    const surplusBasis = await computeSurplusBasis(adAccounts, publishers, tax);
    if (surplusBasis !== null) {
      shares = computeTaxShares({
        tax,
        adAccounts: adAccounts.map((a) => ({ id: a.id, balance: a.balance.toString() })),
        publishers: publishers.map((p) => ({ id: p.id, accrued: p.accrued.toString() })),
        surplusBasis,
      });
    }
  }

  await prisma.$transaction(async (tx) => {
    if (await tx.adProcessedPosting.findUnique({ where: { postingId } })) return; // idempotent
    if (shares) {
      for (const s of shares.adShares) {
        const acct = await tx.adAccount.findUnique({ where: { id: s.id }, select: { balance: true } });
        if (!acct) continue;
        const newBal = fromDb(acct.balance).minus(money(s.share));
        await tx.adAccount.update({ where: { id: s.id }, data: { balance: newBal.toFixed(2) } });
        await tx.adLedgerEntry.create({
          data: { accountId: s.id, kind: "ADJUST", amount: money(s.share).negated().toFixed(2), balanceAfter: newBal.toFixed(2), ref: `balance-tax:${postingId}` },
        });
      }
      for (const s of shares.publisherShares) {
        const pe = await tx.publisherEarning.findUnique({ where: { id: s.id }, select: { accrued: true } });
        if (!pe) continue;
        const newAccrued = fromDb(pe.accrued).minus(money(s.share));
        await tx.publisherEarning.update({ where: { id: s.id }, data: { accrued: newAccrued.toFixed(3) } });
      }
    }
    await tx.adProcessedPosting.create({ data: { postingId } });
  });

  console.log(
    shares
      ? `[ads:balance-tax] apportioned ${toMoneyString(tax)} across ${shares.adShares.length} advertiser(s) + ${shares.publisherShares.length} publisher(s); surplus bore ${shares.surplusShare} (posting ${postingId})`
      : `[ads:balance-tax] ${toMoneyString(tax)} absorbed by surplus (too many holders or float unreadable) (posting ${postingId})`,
  );
}

/**
 * Size the surplus (platform retained revenue) that should bear its share of the tax. The tax has
 * already left the float, so pre-tax float = current live float + tax; surplus = pre-tax float minus
 * everything owed (advertiser credit + publisher accrued + reserved-but-unsent payouts/withdrawals).
 * Returns null if the float can't be read (caller then lets surplus absorb the whole tax).
 */
async function computeSurplusBasis(
  adAccounts: { balance: { toString(): string } }[],
  publishers: { accrued: { toString(): string } }[],
  tax: Decimal,
): Promise<string | null> {
  try {
    const acctId = env.adsDepositAccountId();
    if (!acctId || acctId <= 0) return null;
    const { data: bal } = await dcapi.getBalance(acctId);
    const advertiserCredit = sum(adAccounts.map((a) => a.balance.toString()));
    const accrued = sum(publishers.map((p) => p.accrued.toString()));
    const [queuedAgg, withdrawalAgg] = await Promise.all([
      prisma.publisherPayout.aggregate({ _sum: { amount: true }, where: { status: { in: ["QUEUED", "NEEDS_RECONCILE"] } } }),
      prisma.adWithdrawal.aggregate({ _sum: { amount: true }, where: { status: { in: ["QUEUED", "NEEDS_RECONCILE"] } } }),
    ]);
    const reserved = money((queuedAgg._sum.amount ?? 0).toString()).plus(money((withdrawalAgg._sum.amount ?? 0).toString()));
    const preTaxFloat = money(bal.balance).plus(tax);
    const surplus = preTaxFloat.minus(advertiserCredit).minus(accrued).minus(reserved);
    return toMoneyString(Decimal.max(surplus, new Decimal(0)));
  } catch {
    return null;
  }
}
