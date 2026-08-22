/**
 * Canonical status → tone map for every admin status pill (outflow/withdrawal/payout,
 * publication, and report statuses). Single source so a given status never renders one
 * colour on one page and a different colour on another - previously NEEDS_RECONCILE was
 * red on /admin/withdrawals but amber on the dashboard, and PENDING_REVIEW was amber on
 * /admin/publications but neutral on /admin/players. Locked by admin-status.test.ts.
 *
 *  - sent / active / resolved              → pos     (green)
 *  - failed / needs-reconcile / suspended  → neg     (red, needs attention)
 *  - pending / reserved / pending-review   → warn    (amber, in-flight)
 *  - archived / open / dismissed / unknown → neutral
 *
 * The status strings across the three domains do not collide, so one map is safe.
 */
export type StatusTone = "pos" | "neg" | "warn" | "neutral";

export function statusTone(status: string): StatusTone {
  switch (status) {
    case "SENT":
    case "ACTIVE":
    case "RESOLVED":
      return "pos";
    case "FAILED":
    case "NEEDS_RECONCILE":
    case "SUSPENDED":
    case "BANNED":
      return "neg";
    case "PENDING":
    case "RESERVED":
    case "PENDING_REVIEW":
      return "warn";
    default:
      return "neutral";
  }
}
