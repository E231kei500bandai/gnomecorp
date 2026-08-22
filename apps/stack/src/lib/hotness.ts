/**
 * Time-decayed "hotness" scoring for the trending surfaces. Pure and client-safe
 * (no imports), like src/lib/xp.ts, so it's usable from server reads and covered
 * by deterministic unit tests.
 *
 * The problem this fixes: trending used to rank by the lifetime `viewCount`
 * counter alone (then likes/comments as tie-breaks) inside a hard 30-day window,
 * so the single highest-view post pinned to the top of the home page until it
 * aged out - "trending always looks the same". Here a post's rank COMBINES its
 * engagement with how OLD it is, Hacker-News style: a fresh post with modest
 * engagement out-ranks a weeks-old view magnet, so the ordering churns over the
 * course of a day instead of being frozen.
 *
 * Every function takes `nowMs` explicitly (no Date.now() inside) so the order is
 * a pure function of its inputs: the server reads pass the request time and the
 * tests inject a fixed clock.
 *
 * NOTE on the signal we DON'T have: `viewCount` is a lifetime, monotonic counter
 * with no timestamps, and PostView rows only record a logged-in reader's FIRST
 * read - so true "views in the last N days" velocity is unrecoverable at read
 * time. This module therefore decays the lifetime counters by post age. The only
 * way to recover real recent-view velocity is a worker-maintained snapshot delta
 * (a future lever, deliberately not built here).
 */

// --- Tunables (exported so they're greppable + unit-testable; tune the FEEL of
//     trending HERE without touching any logic) ---

/** How fast a post cools. Higher = recency matters more (older posts fall off
 *  faster). 1.6 ≈ Hacker News. With the grace window below, two equally-engaged
 *  posts ~6-7h apart score ~2x apart, so the top of the home page reshuffles
 *  several times a day instead of being frozen on the all-time view leader. */
export const HOT_GRAVITY = 1.6;

/** Grace window (hours): age is measured as (realAge + this), so posts younger
 *  than ~a day are treated as roughly equally fresh and ranked mostly by their
 *  ENGAGEMENT, while older posts decay. This is the key guard against a
 *  just-published, near-zero-engagement post dividing by ~0 and spiking up the
 *  list - a new post has to actually accrue engagement to climb past a recent
 *  post that already has it (brand-new content surfaces via the separate "Fresh
 *  posts" rail, not trending). Raise it to weight engagement more / churn slower;
 *  lower it to favor raw freshness more / churn faster. */
export const HOT_AGE_OFFSET_HOURS = 18;

/** Per-engagement weights. A view is cheap + anonymous (and the dominant raw
 *  signal, so it's log-compressed below - it informs the rank, never dictates
 *  it); a like is a deliberate logged-in act; a comment costs more effort; an
 *  award costs real money and is the strongest quality signal. Dislikes are
 *  intentionally NOT scored: they're private to the creator/admins and counting
 *  them would just hand brigaders a bury button. */
export const W_VIEW = 1;
export const W_LIKE = 6;
export const W_COMMENT = 12;
export const W_AWARD = 25;

/** Trending only ever considers posts published within this window. */
export const TRENDING_WINDOW_DAYS = 30;
export const TRENDING_WINDOW_MS = TRENDING_WINDOW_DAYS * 86_400_000;

/** Upper bound on how many candidate posts to pull from the window before
 *  scoring them in JS. On a community-sized site the 30-day window is normally
 *  far smaller than this; the cap just guarantees bounded work as the catalog
 *  grows. Candidates are always fetched newest-first (index-backed), so the cap
 *  drops the OLDEST tail - never a fresh post the decay would have surfaced. */
export const CANDIDATE_CAP = 400;

export interface HotInputs {
  viewCount: number;
  likeCount: number;
  commentCount: number;
  awardCount: number;
  /** A Date (raw Prisma row) or ISO string (FeedItem); null falls back to now. */
  publishedAt: Date | string | null;
}

/** Weighted, always-non-negative engagement magnitude from the lifetime counters. */
export function engagementScore(p: {
  viewCount: number;
  likeCount: number;
  commentCount: number;
  awardCount: number;
}): number {
  return W_VIEW * p.viewCount + W_LIKE * p.likeCount + W_COMMENT * p.commentCount + W_AWARD * p.awardCount;
}

function publishedMs(publishedAt: Date | string | null, fallbackMs: number): number {
  if (publishedAt instanceof Date) return publishedAt.getTime();
  if (typeof publishedAt === "string") {
    const t = Date.parse(publishedAt);
    if (!Number.isNaN(t)) return t;
  }
  return fallbackMs;
}

/**
 * A post's hotness at `nowMs`: log-compressed engagement decayed by age. Higher
 * = hotter, always ≥ 0. The log10 compression is what dethrones the view magnet
 * - a 50k-view old post carries only ~3x the numerator of a 50-view fresh post,
 * which the age term easily overcomes.
 */
export function hotnessOf(p: HotInputs, nowMs: number): number {
  const ageHours = Math.max(0, (nowMs - publishedMs(p.publishedAt, nowMs)) / 3_600_000);
  const base = Math.log10(1 + engagementScore(p));
  return base / Math.pow(ageHours + HOT_AGE_OFFSET_HOURS, HOT_GRAVITY);
}

type Identified = HotInputs & { id?: string; postId?: string };

function idOf(p: Identified): string {
  return p.id ?? p.postId ?? "";
}

/**
 * Total-order comparator, hottest first. Ties break to the newer post, then to a
 * stable id - so paginating a ranked list never silently drops or repeats a row.
 */
export function compareHotness(a: Identified, b: Identified, nowMs: number): number {
  const d = hotnessOf(b, nowMs) - hotnessOf(a, nowMs);
  if (d !== 0) return d;
  const pb = publishedMs(b.publishedAt, nowMs);
  const pa = publishedMs(a.publishedAt, nowMs);
  if (pb !== pa) return pb - pa; // newer first
  const ia = idOf(a);
  const ib = idOf(b);
  return ia < ib ? -1 : ia > ib ? 1 : 0;
}

/** A sorted COPY of `posts`, hottest first (input is not mutated). */
export function rankByHotness<T extends Identified>(posts: readonly T[], nowMs: number): T[] {
  return [...posts].sort((a, b) => compareHotness(a, b, nowMs));
}

/**
 * Sum each publication's recent-post hotness → publications ranked by who's hot
 * RIGHT NOW. Powers the "Featured writer" fallback so it tracks momentum instead
 * of defaulting to the static all-time most-subscribed publication.
 */
export function momentumByPublication<T extends HotInputs & { publicationId: string }>(
  posts: readonly T[],
  nowMs: number,
): { publicationId: string; score: number }[] {
  const byPub = new Map<string, number>();
  for (const p of posts) {
    byPub.set(p.publicationId, (byPub.get(p.publicationId) ?? 0) + hotnessOf(p, nowMs));
  }
  return [...byPub.entries()]
    .map(([publicationId, score]) => ({ publicationId, score }))
    .sort((a, b) => b.score - a.score || (a.publicationId < b.publicationId ? -1 : a.publicationId > b.publicationId ? 1 : 0));
}
