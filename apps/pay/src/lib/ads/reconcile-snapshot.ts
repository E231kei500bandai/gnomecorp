import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { money } from "@/lib/money";
import { reconcileAds, type AdsReconcileReport } from "./reconcile";

export interface AdsReconcileSnapshotResult extends AdsReconcileReport {
  /** False when the Treasury float was unreadable, so no snapshot row was written. */
  snapshotted: boolean;
}

/**
 * Run the ads reconcile pass and persist its output as an AdReconcileSnapshot row:
 * the admin overview's live-money KPIs plus the solvency/drift history. When the
 * float is unreadable (Treasury down, or ad money not configured) the report has
 * no solvency verdict, so nothing is written; a growing snapshot age on the
 * overview is the surfaced symptom.
 */
export async function runAdsReconcileSnapshot(): Promise<AdsReconcileSnapshotResult> {
  const report = await reconcileAds();
  if (report.liveFloat === null || report.surplusExact === null || report.solvent === null) {
    return { ...report, snapshotted: false };
  }

  // reconcileAds folds reserved payouts into publisherLiability; the snapshot stores
  // the two separately, so split the same aggregate back out. The split and the
  // stored surplus both come from the UNROUNDED (3dp) figures so the persisted
  // identity float == advertiserCredit + publisherLiability + pendingWithdrawals
  // + pendingPayouts + surplus holds exactly (never off by a rounding cent).
  const payoutAgg = await prisma.publisherPayout.aggregate({
    _sum: { amount: true },
    where: { status: { in: ["QUEUED", "NEEDS_RECONCILE"] } },
  });
  const pendingPayouts = money((payoutAgg._sum.amount ?? 0).toString());
  const publisherLiability = money(report.publisherLiabilityExact).minus(pendingPayouts);
  const surplus = money(report.liveFloat)
    .minus(money(report.advertiserCredit))
    .minus(money(report.publisherLiabilityExact))
    .minus(money(report.pendingWithdrawals));

  await prisma.adReconcileSnapshot.create({
    data: {
      solvent: report.solvent,
      driftCount: report.accountDrifts.length,
      float: report.liveFloat,
      advertiserCredit: report.advertiserCredit,
      publisherLiability: publisherLiability.toFixed(3),
      pendingWithdrawals: report.pendingWithdrawals,
      pendingPayouts: pendingPayouts.toFixed(3),
      surplus: surplus.toFixed(3),
      detail: report.accountDrifts.length ? { accountDrifts: report.accountDrifts } : undefined,
    },
  });

  return { ...report, snapshotted: true };
}
