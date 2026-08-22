import "@/lib/server-guard";
import { prisma } from "@/lib/db";
import { reservedOutflow, pendingVerificationsWhere, isWorkerStale } from "@/lib/admin/metrics";

export interface AdminStatusData {
  workerStale: boolean;
  lastPolledAt: string | null;
  cursor: string | null;
  withdrawalsToAction: number;
  pendingVerifs: number;
  unattributed: number;
}

/** Top-bar status: outflow/verification action counts + worker freshness. Derives its
 *  "needs attention" math from lib/admin/metrics so it can't drift from the dashboard. */
export async function getAdminStatus(): Promise<AdminStatusData> {
  const [cursor, wAction, pAction, fwAction, verifs, unatt] = await Promise.all([
    prisma.ingestCursor.findUnique({ where: { id: 1 } }),
    prisma.withdrawal.count({ where: reservedOutflow() }),
    prisma.publicationPayout.count({ where: reservedOutflow() }),
    prisma.firmWithdrawal.count({ where: reservedOutflow() }),
    prisma.linkVerification.count({ where: pendingVerificationsWhere() }),
    prisma.processedPosting.count({ where: { kind: "UNATTRIBUTED", resolvedAt: null } }),
  ]);
  const lastPolledAt = cursor?.lastPolledAt ?? null;
  return {
    workerStale: isWorkerStale(lastPolledAt),
    lastPolledAt: lastPolledAt?.toISOString() ?? null,
    cursor: cursor?.lastPostingId?.toString() ?? null,
    withdrawalsToAction: wAction + pAction + fwAction,
    pendingVerifs: verifs,
    unattributed: unatt,
  };
}
