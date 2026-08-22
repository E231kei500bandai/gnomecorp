/**
 * XP and levels for the gamification system. Pure and client-safe (no imports),
 * so it's usable in server actions, server components, and the browser alike.
 *
 * XP is driven by net dollars spent supporting publications (subscriptions,
 * passes, and post unlocks): a purchase grants ~1 XP per $1 of net (what the
 * creator received), min 1 so every purchase counts. The level curve is a smooth
 * power curve: cheap early levels, progressively slower later.
 */

export const MAX_LEVEL = 75;
const CURVE_BASE = 100;
const CURVE_EXP = 1.6;

/** XP earned for a single purchase from its net amount. Min 1; 0 for non-positive. */
export function xpForSpend(net: number | string): number {
  const n = typeof net === "string" ? parseFloat(net) : net;
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(1, Math.round(n));
}

/**
 * Flat XP awards for author/creator actions. Separate from supporter spend XP:
 * these raise a user's level (the same `xp` pool) but never touch the spend-based
 * leaderboard totals (totalSupported / purchaseCount). Engagement awards exclude
 * the author's own actions on their own posts (enforced at the call sites).
 */
export const AUTHOR_XP = {
  publishPost: 25, // a post of theirs goes live (first time)
  likeReceived: 2, // a reader likes their post
  commentReceived: 3, // a reader comments on their post
  followerGained: 5, // a new free follower
  subscriberGained: 25, // a new paid subscriber
} as const;

/**
 * XP for a post crossing a lifetime view-count milestone. Awarded once, exactly
 * when viewCount lands on the threshold (counts increment by 1, so equality fires
 * a single time). Keeps raw views from being a per-hit XP faucet.
 */
export const VIEW_MILESTONES: { views: number; xp: number }[] = [
  { views: 100, xp: 15 },
  { views: 1_000, xp: 60 },
  { views: 10_000, xp: 200 },
  { views: 100_000, xp: 600 },
];

/** XP for a post whose view count just reached `newCount` (0 if not a milestone). */
export function viewMilestoneXp(newCount: number): number {
  return VIEW_MILESTONES.find((m) => m.views === newCount)?.xp ?? 0;
}

/** Cumulative XP required to REACH `level` (level 1 = 0). Monotonic increasing. */
export function xpForLevel(level: number): number {
  if (level <= 1) return 0;
  const capped = Math.min(level, MAX_LEVEL);
  return Math.round(CURVE_BASE * Math.pow(capped - 1, CURVE_EXP));
}

/** The level (1..MAX_LEVEL) for a given XP total. */
export function levelForXp(xp: number): number {
  const x = Number.isFinite(xp) ? Math.max(0, Math.floor(xp)) : 0;
  let level = 1;
  for (let l = 2; l <= MAX_LEVEL; l++) {
    if (xpForLevel(l) <= x) level = l;
    else break;
  }
  return level;
}

export interface LevelProgress {
  level: number;
  xp: number;
  isMax: boolean;
  currentLevelXp: number; // XP threshold for the current level
  nextLevelXp: number; // XP threshold for the next level (== currentLevelXp at max)
  intoLevel: number; // XP earned past the current level threshold
  neededForNext: number; // XP span of the current level (0 at max)
  pct: number; // 0..100 progress toward the next level (100 at max)
}

/** Full progress breakdown for rendering a level + XP bar. */
export function levelProgress(xp: number): LevelProgress {
  const x = Number.isFinite(xp) ? Math.max(0, Math.floor(xp)) : 0;
  const level = levelForXp(x);
  const isMax = level >= MAX_LEVEL;
  const currentLevelXp = xpForLevel(level);
  const nextLevelXp = isMax ? currentLevelXp : xpForLevel(level + 1);
  const intoLevel = x - currentLevelXp;
  const neededForNext = isMax ? 0 : nextLevelXp - currentLevelXp;
  const pct = isMax || neededForNext <= 0 ? 100 : Math.max(0, Math.min(100, Math.round((intoLevel / neededForNext) * 100)));
  return { level, xp: x, isMax, currentLevelXp, nextLevelXp, intoLevel, neededForNext, pct };
}
