/**
 * First-party publisher catalog. Each publisher offers the four standard ad units
 * (see placements.ts). Adding a future site is a new entry here plus running the
 * seed. Payout accounts come from env at seed time (a publisher stays PENDING
 * until it has one).
 */

export interface SeedPublisher {
  slug: string;
  name: string;
  baseUrl: string; // canonical site origin; locks the ad-unit iframe's frame-ancestors
  payoutRef: string;
  payoutAccountEnv: string; // env var holding the resolved DCAPI account id
}

export const FIRST_PARTY_PUBLISHERS: SeedPublisher[] = [
  { slug: "stats", name: "GnomeStats", baseUrl: "https://www.gnomestats.com", payoutRef: "GnomeStats", payoutAccountEnv: "STATS_PAYOUT_ACCOUNT_ID" },
  { slug: "stack", name: "GnomeStack", baseUrl: "https://gnomestack.com", payoutRef: "GnomeStack", payoutAccountEnv: "STACK_PAYOUT_ACCOUNT_ID" },
];
