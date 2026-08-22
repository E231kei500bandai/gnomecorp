import { VerificationStatus, WithdrawalStatus } from "@/generated/prisma/enums";

/**
 * Single source for the admin panel's "what needs operator attention" math.
 *
 * getAdminStatus (the top-bar badges, computed on every admin render) and
 * getAdminOverview (the dashboard) both answer "how many outflows / verifications
 * need action, and is the worker stale". They used to copy-paste these definitions
 * and could silently drift - the nav badge and the dashboard disagreeing mid-incident
 * is exactly when an operator makes an irreversible money decision (double-sweep,
 * double-retry). Both now derive from here. Locked by admin-metrics.test.ts.
 *
 * Pure on purpose (no prisma import) so it stays unit-testable and cheap.
 */

/** Outflow statuses that still need operator action: money is reserved but the
 *  transfer is neither confirmed-sent nor cleanly failed-and-refunded. */
export const RESERVED_OUTFLOW_STATUSES = [WithdrawalStatus.PENDING, WithdrawalStatus.NEEDS_RECONCILE] as const;

/** Prisma `where` selecting reserved (needs-action) outflows - shared by the
 *  withdrawal, publication-payout, and firm-withdrawal counts. Fresh object per call. */
export function reservedOutflow() {
  return { status: { in: [...RESERVED_OUTFLOW_STATUSES] } };
}

/** Pending link verifications still inside their challenge window. Built per call so
 *  the expiry always compares against "now", not a frozen module-load time. */
export function pendingVerificationsWhere() {
  return { status: VerificationStatus.PENDING, expiresAt: { gt: new Date() } };
}

/** The worker heartbeat is stale if it hasn't polled within this window. */
export const WORKER_STALE_MS = 60_000;

export function isWorkerStale(lastPolledAt: Date | null | undefined): boolean {
  return !lastPolledAt || Date.now() - lastPolledAt.getTime() > WORKER_STALE_MS;
}
