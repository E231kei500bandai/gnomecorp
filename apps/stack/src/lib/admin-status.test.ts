import { describe, it, expect } from "vitest";
import { statusTone } from "@/lib/admin-status";

/**
 * Locks the canonical admin status→tone map. This is the snapshot that guards the
 * Phase 2 unification: it pins the deliberate choices (stuck money is red everywhere,
 * pending-review is amber everywhere) so a future edit can't silently recolour a
 * money status on one page.
 */
describe("statusTone", () => {
  const cases: Record<string, ReturnType<typeof statusTone>> = {
    // Outflow / withdrawal / payout
    SENT: "pos",
    FAILED: "neg",
    NEEDS_RECONCILE: "neg",
    PENDING: "warn",
    RESERVED: "warn",
    // Publication
    ACTIVE: "pos",
    SUSPENDED: "neg",
    PENDING_REVIEW: "warn",
    ARCHIVED: "neutral",
    // Report
    RESOLVED: "pos",
    OPEN: "neutral",
    DISMISSED: "neutral",
  };

  it.each(Object.entries(cases))("%s → %s", (status, tone) => {
    expect(statusTone(status)).toBe(tone);
  });

  it("unknown statuses fall back to neutral", () => {
    expect(statusTone("WHATEVER")).toBe("neutral");
    expect(statusTone("")).toBe("neutral");
  });
});
