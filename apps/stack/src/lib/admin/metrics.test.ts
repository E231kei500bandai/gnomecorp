import { describe, it, expect } from "vitest";
import {
  RESERVED_OUTFLOW_STATUSES,
  reservedOutflow,
  pendingVerificationsWhere,
  isWorkerStale,
  WORKER_STALE_MS,
} from "@/lib/admin/metrics";

/**
 * Locks the canonical "needs attention" definitions that getAdminStatus (nav badges)
 * and getAdminOverview (dashboard) both derive from. If these change, the operator's
 * at-a-glance action counts shift panel-wide - so any change must be deliberate.
 */
describe("admin attention metrics (single source)", () => {
  it("reserved outflow = exactly PENDING + NEEDS_RECONCILE", () => {
    expect([...RESERVED_OUTFLOW_STATUSES]).toEqual(["PENDING", "NEEDS_RECONCILE"]);
    expect(reservedOutflow()).toEqual({ status: { in: ["PENDING", "NEEDS_RECONCILE"] } });
  });

  it("pending-verification where targets unexpired PENDING challenges, fresh against now", () => {
    const w = pendingVerificationsWhere();
    expect(w.status).toBe("PENDING");
    expect(w.expiresAt.gt).toBeInstanceOf(Date);
    expect(Math.abs(w.expiresAt.gt.getTime() - Date.now())).toBeLessThan(1000);
  });

  it("worker is stale only past the 60s window", () => {
    expect(WORKER_STALE_MS).toBe(60_000);
    expect(isWorkerStale(null)).toBe(true);
    expect(isWorkerStale(undefined)).toBe(true);
    expect(isWorkerStale(new Date())).toBe(false);
    expect(isWorkerStale(new Date(Date.now() - 30_000))).toBe(false);
    expect(isWorkerStale(new Date(Date.now() - 120_000))).toBe(true);
  });
});
