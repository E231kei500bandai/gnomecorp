/**
 * Campaign discovery ranking for the home / discover grid.
 *
 * GnomeFundMe has no view tracking, so "trending" is built from the signal we DO
 * have - contribution activity over time. To resist gaming (one account stacking
 * many small gifts, or an owner funding their own campaign), every backer signal
 * counts DISTINCT contributors and excludes the owner's own gifts, so a single
 * person's repeated contributions count once. A campaign's score blends:
 *   - momentum: distinct recent backers + gross raised in the last MOMENTUM_WINDOW_DAYS,
 *   - traction: lifetime raised + distinct lifetime backers,
 *   - freshness: a decaying starter boost so brand-new campaigns surface before
 *     they have had time to earn activity.
 *
 * A HIDDEN cover-image bonus nudges well-presented campaigns up in every sort
 * EXCEPT "newest" (which stays strictly chronological, so launches stay honest).
 *
 * This module is PURE and client-safe (no prisma / no I/O) so the ranking can be
 * unit-tested and reasoned about in isolation; campaigns.ts feeds it the signals.
 */

export type CampaignSort = "trending" | "newest" | "most-raised";

/** Per-campaign signals the ranking needs: denormalized Campaign fields plus
 *  recent-contribution aggregates (from the Contribution table). */
export interface RankSignals {
  id: string;
  raisedGross: number; // lifetime gross raised (real money, including any self-funding)
  backers: number; // distinct lifetime backers, excluding the owner
  coverImageUrl: string | null;
  featured: boolean;
  createdAtMs: number; // Campaign.createdAt as epoch ms
  recentGross: number; // Σ gross of non-refunded, non-owner contributions within the window
  recentBackers: number; // distinct backers (excl. owner) who gave within the window
}

/** How far back momentum looks. */
export const MOMENTUM_WINDOW_DAYS = 14;

/** Hidden cover-image bonus: a present cover multiplies a campaign's rank value
 *  by (1 + COVER_BONUS) on every sort except "newest". */
export const COVER_BONUS = 0.25;

/** A new campaign's starter boost decays linearly to 0 over this many days. */
export const FRESH_WINDOW_DAYS = 21;

// Score weights (tunable). Momentum is weighted to dominate so trending reflects
// what is getting funded NOW, not just what is biggest or newest.
const W_RECENT_BACKERS = 12; // per distinct recent backer (was per contribution; now gaming-resistant)
const W_RECENT_GROSS = 4; // x log1p(recent gross)
const W_RAISED = 2.5; // x log1p(lifetime gross)
const W_BACKERS = 1.5; // per distinct lifetime backer
const W_FRESH = 9; // x freshness (0..1)

const DAY_MS = 86_400_000;
const log1p = (n: number) => Math.log1p(Math.max(0, n));

/** 1 for a brand-new campaign, decaying linearly to 0 at FRESH_WINDOW_DAYS old. */
export function freshness(createdAtMs: number, nowMs: number): number {
  const ageDays = (nowMs - createdAtMs) / DAY_MS;
  if (ageDays <= 0) return 1;
  return Math.max(0, 1 - ageDays / FRESH_WINDOW_DAYS);
}

/** Base trending score (before any cover bonus). Higher = hotter. */
export function trendingScore(s: RankSignals, nowMs: number): number {
  const momentum = W_RECENT_BACKERS * s.recentBackers + W_RECENT_GROSS * log1p(s.recentGross);
  const traction = W_RAISED * log1p(s.raisedGross) + W_BACKERS * s.backers;
  const fresh = W_FRESH * freshness(s.createdAtMs, nowMs);
  return momentum + traction + fresh;
}

/** The hidden cover multiplier for a sort: 1 on "newest", (1 + COVER_BONUS) for a
 *  campaign that has a cover image on any other sort, else 1. */
export function coverMultiplier(s: RankSignals, sort: CampaignSort): number {
  if (sort === "newest") return 1;
  return s.coverImageUrl ? 1 + COVER_BONUS : 1;
}

/** The value a campaign is sorted by for the given sort (cover bonus folded in). */
export function rankValue(s: RankSignals, sort: CampaignSort, nowMs: number): number {
  const base = sort === "most-raised" ? s.raisedGross : trendingScore(s, nowMs);
  return base * coverMultiplier(s, sort);
}

/**
 * Rank campaigns for the given sort, returning a new sorted array.
 *  - "newest": strictly by creation time (no score, no cover bonus).
 *  - "trending" / "most-raised": featured campaigns pinned on top, then by
 *    rankValue (which folds in the hidden cover bonus), with deterministic
 *    tie-breaks (more backers, then newer, then id) for stable ordering.
 */
export function rankCampaigns(rows: RankSignals[], sort: CampaignSort, nowMs: number): RankSignals[] {
  const out = [...rows];
  if (sort === "newest") {
    out.sort((a, b) => b.createdAtMs - a.createdAtMs || (a.id < b.id ? 1 : -1));
    return out;
  }
  out.sort((a, b) => {
    if (a.featured !== b.featured) return a.featured ? -1 : 1;
    const d = rankValue(b, sort, nowMs) - rankValue(a, sort, nowMs);
    if (Math.abs(d) > 1e-9) return d;
    if (b.backers !== a.backers) return b.backers - a.backers;
    if (b.createdAtMs !== a.createdAtMs) return b.createdAtMs - a.createdAtMs;
    return a.id < b.id ? -1 : 1;
  });
  return out;
}
