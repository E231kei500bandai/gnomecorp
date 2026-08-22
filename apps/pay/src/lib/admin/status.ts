import "@/lib/server-guard";
import { prisma } from "@/lib/db";

/**
 * The ONE query pass behind the admin shell: layout, status bar and sidebar badges
 * all consume this so the actionable counts can never disagree with each other.
 */

/** The worker's high-cadence jobs; their JobRun heartbeats define worker liveness. */
export const HEARTBEAT_JOBS = ["ingestDeposits", "dispatchAdWithdrawals"] as const;

/** A 1-minute job that has not finished for 2 minutes means the worker is down or wedged. */
const STALE_MS = 120_000;

export interface AdminStatusData {
  workerStale: boolean;
  lastPollAt: string | null; // newest heartbeat finish, ISO
  buildId: string; // server build id, for the deploy-skew check
  pendingCampaigns: number; // PENDING_REVIEW
  pendingPublishers: number; // PENDING applications
  payoutsToAction: number; // PublisherPayout FAILED | NEEDS_RECONCILE
  adWithdrawalsToAction: number; // AdWithdrawal FAILED | NEEDS_RECONCILE
  openDeposits: number; // unmatched deposits awaiting resolution
  moneyOpsToAction: number; // MoneyOp NEEDS_RECONCILE | unacknowledged FAILED
  openConflicts: number; // identity conflicts awaiting review
  openQuarantine: number; // quarantined ingest postings awaiting resolution
}

export async function getAdminStatus(): Promise<AdminStatusData> {
  const [
    heartbeats,
    pendingCampaigns,
    pendingPublishers,
    payoutsToAction,
    adWithdrawalsToAction,
    openDeposits,
    moneyOpsToAction,
    openConflicts,
    openQuarantine,
  ] = await Promise.all([
    prisma.jobRun.findMany({ where: { name: { in: [...HEARTBEAT_JOBS] } }, select: { lastFinishedAt: true } }),
    prisma.campaign.count({ where: { status: "PENDING_REVIEW" } }),
    prisma.publisher.count({ where: { status: "PENDING" } }),
    prisma.publisherPayout.count({ where: { status: { in: ["FAILED", "NEEDS_RECONCILE"] } } }),
    prisma.adWithdrawal.count({ where: { status: { in: ["FAILED", "NEEDS_RECONCILE"] } } }),
    prisma.adUnmatchedDeposit.count({ where: { status: "OPEN" } }),
    prisma.moneyOp.count({
      where: { OR: [{ status: "NEEDS_RECONCILE" }, { status: "FAILED", acknowledgedAt: null }] },
    }),
    prisma.identityConflict.count({ where: { status: "OPEN" } }),
    prisma.adIngestQuarantine.count({ where: { resolvedAt: null } }),
  ]);

  let lastPoll: Date | null = null;
  for (const h of heartbeats) {
    if (h.lastFinishedAt && (!lastPoll || h.lastFinishedAt > lastPoll)) lastPoll = h.lastFinishedAt;
  }

  return {
    workerStale: !lastPoll || Date.now() - lastPoll.getTime() > STALE_MS,
    lastPollAt: lastPoll?.toISOString() ?? null,
    buildId: process.env.NEXT_PUBLIC_BUILD_ID ?? "dev",
    pendingCampaigns,
    pendingPublishers,
    payoutsToAction,
    adWithdrawalsToAction,
    openDeposits,
    moneyOpsToAction,
    openConflicts,
    openQuarantine,
  };
}
